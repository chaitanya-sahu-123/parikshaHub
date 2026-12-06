import { sql } from 'drizzle-orm'
import { consumeWithRetry, createBroker, createDatabase, event, parseMessage, startOutboxPublisher } from '../shared.js'
import type { EventEnvelope } from '../shared.js'

type AllocationRow = {
  id: string
  districts: string[]
  accessibility_required: boolean
  submitted_at: string
}
type Centre = { id: string; district: string; accessible: boolean; capacity: number }
type Shift = { id: string; centre_id: string; exam_day: number; shift_number: number; capacity: number }

async function main(): Promise<void> {
  const { pool, db } = await createDatabase('exams.sql')
  const { connection, channel } = await createBroker()
  await startOutboxPublisher(db, channel, 'outbox')
  await consumeWithRetry(channel, 'exam.allocation', ['allocation.run'], async (message) => {
      const envelope = parseMessage<{ runId: string }>(message)
      await runAllocation(envelope)
    })
  console.log('Allocation worker ready.')
  process.on('SIGTERM', () => { void connection.close(); void pool.end() })

  async function runAllocation(envelope: EventEnvelope<{ runId: string }>): Promise<void> {
    const { runId } = envelope.data
    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(481902001)`)
      const run = await tx.execute(sql`
        UPDATE allocation_runs SET status = 'running', error = NULL
        WHERE id = ${runId} AND status != 'completed'
        RETURNING id
      `)
      if (!run.rows.length) return

      const [candidateResult, centreResult, shiftResult, oldResult] = await Promise.all([
        tx.execute(sql`
          SELECT id, districts, accessibility_required, submitted_at
          FROM candidates WHERE payment_status = 'success'
          ORDER BY submitted_at, id
        `),
        tx.execute(sql`SELECT id, district, accessible, capacity FROM centres ORDER BY district, id`),
        tx.execute(sql`SELECT id, centre_id, exam_day, shift_number, capacity FROM shifts ORDER BY exam_day, shift_number, id`),
        tx.execute(sql`SELECT candidate_id, centre_id, shift_id FROM allocations`),
      ])
      const candidates = candidateResult.rows as AllocationRow[]
      const centres = centreResult.rows as Centre[]
      const shifts = shiftResult.rows as Shift[]
      const oldAssignments = new Map((oldResult.rows as Array<{ candidate_id: string; centre_id: string; shift_id: string }>)
        .map((row) => [row.candidate_id, `${row.centre_id}:${row.shift_id}`]))
      const centreByDistrict = new Map<string, Centre[]>()
      for (const centre of centres) {
        const group = centreByDistrict.get(centre.district) || []
        group.push(centre)
        centreByDistrict.set(centre.district, group)
      }
      const shiftsByCentre = new Map<string, Shift[]>()
      for (const shift of shifts) {
        const group = shiftsByCentre.get(shift.centre_id) || []
        group.push(shift)
        shiftsByCentre.set(shift.centre_id, group)
      }
      const centreShiftBookings = new Map<string, number>()
      const shiftBookings = new Map<string, number>()
      const assignments: Array<{ candidateId: string; centreId: string; shiftId: string }> = []
      for (const candidate of candidates) {
        let allocation: { candidateId: string; centreId: string; shiftId: string } | undefined
        for (const district of candidate.districts) {
          const matching = centreByDistrict.get(district) || []
          for (const centre of matching) {
            if (candidate.accessibility_required && !centre.accessible) continue
            const availableShift = (shiftsByCentre.get(centre.id) || []).find((shift) =>
              (centreShiftBookings.get(`${centre.id}:${shift.id}`) || 0) < centre.capacity
                && (shiftBookings.get(shift.id) || 0) < shift.capacity,
            )
            if (availableShift) {
              allocation = { candidateId: candidate.id, centreId: centre.id, shiftId: availableShift.id }
              const centreShiftKey = `${centre.id}:${availableShift.id}`
              centreShiftBookings.set(centreShiftKey, (centreShiftBookings.get(centreShiftKey) || 0) + 1)
              shiftBookings.set(availableShift.id, (shiftBookings.get(availableShift.id) || 0) + 1)
              break
            }
          }
          if (allocation) break
        }
        if (allocation) assignments.push(allocation)
      }

      const changed = assignments.some((assignment) =>
        oldAssignments.get(assignment.candidateId) !== `${assignment.centreId}:${assignment.shiftId}`,
      ) || oldAssignments.size !== assignments.length
      if (changed) {
        await tx.execute(sql`UPDATE admit_cards SET valid = false WHERE valid = true`)
        await tx.execute(sql`DELETE FROM allocations`)
        const batchSize = 1000
        for (let offset = 0; offset < assignments.length; offset += batchSize) {
          const batch = assignments.slice(offset, offset + batchSize)
          const values = batch.map((assignment) =>
            `(${quote(assignment.candidateId)}, ${quote(assignment.centreId)}, ${quote(assignment.shiftId)})`,
          ).join(',')
          await tx.execute(sql.raw(`
            INSERT INTO allocations (candidate_id, centre_id, shift_id)
            VALUES ${values}
          `))
        }
      }
      await tx.execute(sql`
        UPDATE allocation_runs SET status = 'completed', allocated_count = ${assignments.length},
          completed_at = now(), error = NULL WHERE id = ${runId}
      `)
      if (changed) {
        const complete = event('allocation.completed', {
          runId,
          candidateCount: candidates.length,
          allocatedCount: assignments.length,
        }, runId)
        await tx.execute(sql`
          INSERT INTO outbox (id, event_type, payload) VALUES
          (${complete.id}, ${complete.type}, ${JSON.stringify(complete)}::jsonb)
        `)
      }
    })
  }
}

function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

void main().catch((error: unknown) => {
  console.error('Allocation worker failed to start:', error)
  process.exitCode = 1
})
