import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import amqp, { type ConfirmChannel, type ConsumeMessage } from 'amqplib'
import { CreateBucketCommand, S3Client } from '@aws-sdk/client-s3'
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import { Pool } from 'pg'
import { Redis } from 'ioredis'

export type Db = NodePgDatabase<Record<string, never>>
export type EventEnvelope<T = Record<string, unknown>> = {
  id: string
  type: string
  version: 1
  occurredAt: string
  correlationId: string
  data: T
}

export function newId(): string {
  return crypto.randomUUID()
}

export function event<T>(type: string, data: T, correlationId = newId()): EventEnvelope<T> {
  return { id: newId(), type, version: 1, occurredAt: new Date().toISOString(), correlationId, data }
}

export async function createDatabase(migrationFile: string): Promise<{ pool: Pool; db: Db }> {
  const pool = new Pool({ connectionString: requiredEnv('DATABASE_URL'), max: 20 })
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await pool.query('SELECT 1')
      break
    } catch (error) {
      if (attempt === 59) throw error
      await delay(1000)
    }
  }
  const migration = await fs.readFile(path.resolve(process.cwd(), 'migrations', migrationFile), 'utf8')
  const client = await pool.connect()
  try {
    await client.query('SELECT pg_advisory_lock(481902000)')
    await client.query(`
      CREATE TABLE IF NOT EXISTS platform_migrations (
        migration_name text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `)
    const applied = await client.query(
      'SELECT migration_name FROM platform_migrations WHERE migration_name = $1',
      [migrationFile],
    )
    if (applied.rowCount === 0) {
      await client.query('BEGIN')
      await client.query(migration)
      await client.query('INSERT INTO platform_migrations (migration_name) VALUES ($1)', [migrationFile])
      await client.query('COMMIT')
    }
  } catch (error) {
    await client.query('ROLLBACK')
    throw error
  } finally {
    await client.query('SELECT pg_advisory_unlock(481902000)')
    client.release()
  }
  return { pool, db: drizzle(pool) }
}

export async function createBroker(): Promise<{ connection: Awaited<ReturnType<typeof amqp.connect>>; channel: ConfirmChannel }> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      const connection = await amqp.connect(requiredEnv('RABBITMQ_URL'))
      const channel = await connection.createConfirmChannel()
      await channel.assertExchange('pariksha.events', 'topic', { durable: true })
      return { connection, channel }
    } catch (error) {
      if (attempt === 59) throw error
      await delay(1000)
    }
  }
  throw new Error('Could not connect to RabbitMQ.')
}

export async function publish(channel: ConfirmChannel, exchange: string, routingKey: string, message: unknown): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    channel.publish(
      exchange,
      routingKey,
      Buffer.from(JSON.stringify(message)),
      {
        persistent: true,
        contentType: 'application/json',
        messageId: (message as EventEnvelope).id,
        priority: Number((message as EventEnvelope<{ priority?: number }>).data?.priority) || 0,
      },
      (error) => error ? reject(error) : resolve(),
    )
  })
}

export async function consume(
  channel: ConfirmChannel,
  queue: string,
  routingKeys: string[],
  handler: (message: ConsumeMessage) => Promise<void>,
): Promise<void> {
  await channel.assertQueue(queue, { durable: true, arguments: { 'x-queue-type': 'quorum' } })
  for (const key of routingKeys) await channel.bindQueue(queue, 'pariksha.events', key)
  await channel.prefetch(1)
  await channel.consume(queue, async (message) => {
    if (!message) return
    try {
      await handler(message)
      channel.ack(message)
    } catch (error) {
      console.error(`Queue handler failed for ${queue}:`, error)
      channel.nack(message, false, true)
      await delay(1000)
    }
  }, { noAck: false })
}

export async function consumeWithRetry(
  channel: ConfirmChannel,
  queue: string,
  routingKeys: string[],
  handler: (message: ConsumeMessage) => Promise<void>,
  options: { prefetch?: number; arguments?: Record<string, unknown> } = {},
): Promise<void> {
  await channel.assertExchange('pariksha.dead', 'direct', { durable: true })
  await channel.assertQueue('pariksha.dead', { durable: true })
  await channel.bindQueue('pariksha.dead', 'pariksha.dead', '')
  await channel.assertQueue(queue, {
    durable: true,
    arguments: { 'x-queue-type': 'quorum', ...options.arguments },
  })
  for (const key of routingKeys) await channel.bindQueue(queue, 'pariksha.events', key)
  await channel.prefetch(options.prefetch || 1)
  await channel.consume(queue, async (message) => {
    if (!message) return
    try {
      await handler(message)
      channel.ack(message)
    } catch (error) {
      console.error(`Queue handler failed for ${queue}:`, error)
      const retries = Number(message.properties.headers?.['x-retry-count']) || 0
      try {
        if (retries >= 5) {
          await new Promise<void>((resolve, reject) => {
            channel.publish(
              'pariksha.dead',
              '',
              message.content,
              { persistent: true, contentType: message.properties.contentType, headers: message.properties.headers },
              (publishError) => publishError ? reject(publishError) : resolve(),
            )
          })
        } else {
          const delay = [1000, 5000, 15000, 30000, 60000][retries]
          const retryQueue = `${queue}.retry.${delay}`
          await channel.assertQueue(retryQueue, {
            durable: true,
            arguments: {
              'x-message-ttl': delay,
              'x-dead-letter-exchange': 'pariksha.events',
              'x-dead-letter-routing-key': message.fields.routingKey,
            },
          })
          await new Promise<void>((resolve, reject) => {
            channel.sendToQueue(
              retryQueue,
              message.content,
              {
                persistent: true,
                contentType: message.properties.contentType,
                messageId: message.properties.messageId,
                headers: { ...message.properties.headers, 'x-retry-count': retries + 1 },
              },
              (publishError) => publishError ? reject(publishError) : resolve(),
            )
          })
        }
        channel.ack(message)
      } catch (publishError) {
        console.error(`Unable to schedule retry for ${queue}:`, publishError)
        channel.nack(message, false, true)
      }
    }
  }, { noAck: false })
}

export async function startOutboxPublisher(db: Db, channel: ConfirmChannel, tableName: 'outbox'): Promise<void> {
  const allowedTable = tableName
  const publishBatch = async () => {
    await db.transaction(async (tx) => {
      const pending = await tx.execute(sql.raw(`
        SELECT id, event_type, payload
        FROM ${allowedTable}
        WHERE published_at IS NULL
        ORDER BY created_at, id
        LIMIT 50
        FOR UPDATE SKIP LOCKED
      `))
      for (const row of pending.rows as Array<{ id: string; event_type: string; payload: Record<string, unknown> }>) {
        await publish(channel, 'pariksha.events', row.event_type, row.payload)
        await tx.execute(sql`UPDATE outbox SET published_at = now() WHERE id = ${row.id}`)
      }
    })
  }
  const poll = async () => {
    try {
      await publishBatch()
    } catch (error) {
      console.error('Outbox publishing failed:', error)
    }
    setTimeout(() => { void poll() }, 100)
  }
  void poll()
}

export function createRedis(): Redis {
  return new Redis(requiredEnv('REDIS_URL'), { maxRetriesPerRequest: null })
}

export function createObjectStore(): S3Client {
  return new S3Client({
    endpoint: requiredEnv('S3_ENDPOINT'),
    region: 'us-east-1',
    forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    credentials: {
      accessKeyId: requiredEnv('S3_ACCESS_KEY'),
      secretAccessKey: requiredEnv('S3_SECRET_KEY'),
    },
  })
}

export async function ensureBucket(client: S3Client, bucket: string): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      await client.send(new CreateBucketCommand({ Bucket: bucket }))
      return
    } catch (error) {
      const code = error instanceof Error ? error.name : ''
      if (code === 'BucketAlreadyOwnedByYou' || code === 'BucketAlreadyExists') return
      if (attempt === 59) throw error
      await delay(1000)
    }
  }
}

export function requiredEnv(name: string): string {
  const value = process.env[name]
  if (!value) throw new Error(`Missing required environment variable: ${name}`)
  return value
}

export function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function parseMessage<T>(message: ConsumeMessage): EventEnvelope<T> {
  return JSON.parse(message.content.toString()) as EventEnvelope<T>
}

export function startHttp(port: number, app: import('express').Express): void {
  app.listen(port, '0.0.0.0', () => console.log(`Service listening on ${port}`))
}
