import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { Redis } from 'ioredis'

const appUrl = process.env.APPLICATIONS_URL || 'http://127.0.0.1:3101'
const paymentUrl = process.env.PAYMENTS_URL || 'http://127.0.0.1:3102'
const examUrl = process.env.EXAM_URL || 'http://127.0.0.1:3103'
const scannerUrl = process.env.SCANNING_HUB_URL || 'http://127.0.0.1:3104'

async function request<T = Record<string, unknown>>(
  base: string,
  route: string,
  method = 'GET',
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: T }> {
  const response = await fetch(`${base}${route}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await response.text()
  let payload: T
  try {
    payload = (text ? JSON.parse(text) : {}) as T
  } catch {
    throw new Error(`${method} ${route} returned invalid JSON (${response.status}): ${text.slice(0, 200)}`)
  }
  return { status: response.status, body: payload }
}

async function waitFor<T>(
  description: string,
  check: () => Promise<T | null | false>,
  timeoutMs = 10 * 60 * 1000,
): Promise<T> {
  const started = Date.now()
  let lastError: unknown
  while (Date.now() - started < timeoutMs) {
    try {
      const result = await check()
      if (result !== null && result !== false) return result as T
    } catch (error) {
      lastError = error
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error(`Timed out waiting for ${description}.${lastError ? ` Last error: ${String(lastError)}` : ''}`)
}

async function assertHealthy(): Promise<void> {
  for (const [label, url] of [
    ['applications', appUrl],
    ['payments', paymentUrl],
    ['exam', examUrl],
    ['scanning hub', scannerUrl],
  ] as const) {
    const result = await request<{ status: string }>(url, '/health')
    assert.equal(result.status, 200, `${label} service is not ready`)
    assert.equal(result.body.status, 'ok')
  }
}

async function runPaymentTimeoutScenario(): Promise<void> {
  const id = `scenario-payment-${crypto.randomUUID()}`
  const creation = await request<{ application: { id: string } }>(appUrl, '/applications', 'POST', {
    id,
    candidateName: 'Scenario One Candidate',
    email: `${id}@example.test`,
    phone: '+911234567890',
    dateOfBirth: '1998-01-01',
    districts: ['District 01', 'District 02', 'District 03'],
  })
  assert.equal(creation.status, 201)

  const firstAttempt = await request(appUrl, `/applications/${id}/pay`, 'POST', {
    callbackOutcome: 'success',
    statusOutcome: 'success',
    callbackCopies: 2,
    callbackDelayMs: 300,
    simulateTimeout: true,
  })
  assert.equal(firstAttempt.status, 504, 'gateway should simulate a timeout after accepting the charge')

  const retry = await request(appUrl, `/applications/${id}/pay`, 'POST', {
    callbackOutcome: 'success',
    statusOutcome: 'success',
  })
  assert.equal(retry.status, 202)
  const settled = await waitFor('both payment confirmations to reconcile', async () => {
    const result = await request<{ application: Record<string, unknown> }>(appUrl, `/applications/${id}`)
    if (result.body.application.payment_status !== 'success') return null
    return result.body.application
  })
  assert.equal(settled.fee_amount, 500)
  assert.match(String(settled.roll_number), /^\d{10}$/)

  const charge = await request<{ charge: Record<string, unknown> }>(paymentUrl, `/charges/${id}`)
  assert.equal(charge.status, 200)
  assert.equal(charge.body.charge.amount, 500)
  console.log('Scenario 1 passed: timeout + repeated callback settled one idempotent ₹500 charge.')
}

async function runAllocationScenario(): Promise<void> {
  const count = Math.max(10, Math.min(900000, Number(process.env.SCENARIO_CANDIDATES) || 900000))
  const seeded = await request<{ seeded: number }>(examUrl, '/__scenario/seed-candidates', 'POST', { count })
  assert.equal(seeded.status, 201)

  const allocate = async () => {
    const started = await request<{ runId: string }>(examUrl, '/allocations/run', 'POST', {})
    assert.equal(started.status, 202)
    return waitFor('deterministic allocation run', async () => {
      const status = await request<{ run: { status: string; allocated_count: number } }>(
        examUrl,
        `/allocations/runs/${started.body.runId}`,
      )
      if (status.body.run?.status !== 'completed') return null
      return status.body.run
    }, 30 * 60 * 1000)
  }

  const first = await allocate()
  const firstSummary = await request<Record<string, number | string>>(examUrl, '/__scenario/allocation-summary')
  assert.equal(firstSummary.body.allocated, count)
  assert.equal(firstSummary.body.accessibility_violations, 0)
  assert.equal(firstSummary.body.overfilledShifts, 0)
  assert.equal(firstSummary.body.overfilledCentres, 0)
  assert.equal(first.allocated_count, count)

  const second = await allocate()
  const secondSummary = await request<Record<string, number | string>>(examUrl, '/__scenario/allocation-summary')
  assert.equal(second.allocated_count, count)
  assert.equal(secondSummary.body.assignmentHash, firstSummary.body.assignmentHash)
  console.log(`Scenario 2 passed: ${count.toLocaleString()} candidates allocated twice, no overfills, identical assignments.`)
}

async function ensureAllocatedCandidates(): Promise<Array<{ id: string; shift_id: string }>> {
  let candidates = await getLoadCandidates(2)
  if (candidates.length < 2) {
    await request(examUrl, '/__scenario/seed-candidates', 'POST', { count: 10 })
    const run = await request<{ runId: string }>(examUrl, '/allocations/run', 'POST', {})
    await waitFor('small allocation run', async () => {
      const result = await request<{ run: { status: string } }>(examUrl, `/allocations/runs/${run.body.runId}`)
      return result.body.run.status === 'completed' ? true : null
    })
    candidates = await getLoadCandidates(2)
  }
  assert.equal(candidates.length, 2)
  return candidates
}

async function getLoadCandidates(limit: number): Promise<Array<{ id: string; shift_id: string }>> {
  const result = await request<{ candidates: Array<{ id: string; shift_id: string }> }>(
    examUrl,
    `/__scenario/allocated-candidates?limit=${limit}`,
  )
  return result.body.candidates || []
}

async function runAdmitCardRecoveryScenario(): Promise<void> {
  await ensureAllocatedCandidates()
  const redis = new Redis(process.env.HOST_REDIS_URL || 'redis://127.0.0.1:6379')
  await redis.set('scenario:crash-admit-once', '1')
  const workerScale = Math.max(1, Math.min(16, Number(process.env.ADMIT_WORKER_SCALE) || 8))
  try {
    execFileSync('docker', [
      'compose', '-f', 'platform/compose.yaml', 'up', '-d',
      '--scale', `admit-card-worker=${workerScale}`, 'admit-card-worker',
    ], { stdio: 'inherit' })
    const queued = await request<{ queued: number }>(examUrl, '/admit-cards/generate', 'POST', {})
    assert.equal(queued.status, 202)
    const complete = await waitFor('all admit-card jobs to finish after a worker crash', async () => {
      const result = await request<{
        eligible: number; completed_jobs: number; valid_cards: number; failed_jobs: number
      }>(examUrl, '/__scenario/card-summary')
      if (result.body.completed_jobs !== result.body.eligible) return null
      return result.body
    }, 60 * 60 * 1000)
    assert.equal(complete.valid_cards, complete.eligible)
    assert.equal(complete.failed_jobs, 0)
    const candidates = await getLoadCandidates(1)
    const card = await request<{
      admitCard: { job_status: string; card_version: number; qr_token: string; valid: boolean }
    }>(examUrl, `/admit-cards/jobs/${candidates[0].id}`)
    assert.equal(card.body.admitCard.job_status, 'completed')
    assert.equal(card.body.admitCard.valid, true)
    const verified = await request<{ valid: boolean }>(examUrl, `/verify/${card.body.admitCard.qr_token}`)
    assert.equal(verified.body.valid, true)
    console.log(`Scenario 4 passed: ${complete.valid_cards.toLocaleString()} cards completed with one injected worker crash and no gaps.`)
  } finally {
    await redis.quit()
    execFileSync('docker', [
      'compose', '-f', 'platform/compose.yaml', 'up', '-d',
      '--scale', 'admit-card-worker=1', 'admit-card-worker',
    ], { stdio: 'inherit' })
  }
}

async function makeAnswerSheets(candidates: Array<{ id: string; shift_id: string }>, suffix: string) {
  return candidates.map((candidate, index) => {
    const png = Buffer.concat([
      Buffer.from('89504e470d0a1a0a', 'hex'),
      Buffer.from(`${suffix}-${index}`),
    ])
    return {
      candidateId: candidate.id,
      shiftId: candidate.shift_id,
      answers: index === 0 ? { '1': 'A' } : { '1': 'B' },
      imageBase64: png.toString('base64'),
      attendanceStatus: 'present',
    }
  })
}

async function submitSheets(
  candidates: Array<{ id: string; shift_id: string }>,
  batchId = `scenario-scan-${crypto.randomUUID()}`,
): Promise<string> {
  const sheets = await makeAnswerSheets(candidates, batchId)
  const uploaded = await request<{ batchId: string }>(scannerUrl, '/upload', 'POST', {
    batchId,
    sheets,
    chunkBytes: 256,
  })
  assert.equal(uploaded.status, 202)
  const batch = await waitFor('scan batch to process', async () => {
    const result = await request<{ batch: { status: string } }>(examUrl, `/scan-batches/${batchId}`)
    return result.body.batch?.status === 'completed' ? result.body.batch : null
  })
  assert.equal(batch.status, 'completed')
  return batchId
}

async function runResumableScanScenario(): Promise<void> {
  const candidates = await ensureAllocatedCandidates()
  const batchId = `scenario-retry-${crypto.randomUUID()}`
  const sheets = await makeAnswerSheets(candidates, batchId)
  const first = await request<{ chunks: Array<{ duplicate: boolean }> }>(scannerUrl, '/upload', 'POST', {
    batchId, sheets, chunkBytes: 256,
  })
  assert.equal(first.status, 202)
  const retry = await request<{ chunks: Array<{ duplicate: boolean }> }>(scannerUrl, '/upload', 'POST', {
    batchId, sheets, chunkBytes: 256,
  })
  assert.equal(retry.status, 202)
  assert.ok(retry.body.chunks.every((chunk) => chunk.duplicate), 'same batch retry must reuse uploaded chunks')
  await waitFor('scan worker to ingest the batch', async () => {
    const result = await request<{ batch: { status: string } }>(examUrl, `/scan-batches/${batchId}`)
    return result.body.batch?.status === 'completed' ? true : null
  })
  const summary = await request<{ sheets: number; unique_sheets: number }>(
    examUrl,
    `/__scenario/scan-summary/${batchId}`,
  )
  assert.equal(summary.body.sheets, candidates.length)
  assert.equal(summary.body.unique_sheets, candidates.length)
  console.log('Scenario 7 passed: repeated chunk upload resumed idempotently and ingested each sheet once.')
}

async function runAnswerKeyRevisionScenario(): Promise<void> {
  const candidates = await ensureAllocatedCandidates()
  assert.equal(candidates[0].shift_id, candidates[1].shift_id, 'scenario candidates should share a shift')
  const shiftId = candidates[0].shift_id
  await submitSheets(candidates, `scenario-rescore-${crypto.randomUUID()}`)

  const baseKey = Object.fromEntries(Array.from({ length: 150 }, (_, index) => [String(index + 1), 'A']))
  const revisedKey = { ...baseKey, '1': 'B' }
  const firstKey = await request<{ keyVersion: number; scoringRunId: string }>(
    examUrl,
    `/answer-keys/${shiftId}`,
    'POST',
    { answers: baseKey, droppedQuestions: [] },
  )
  assert.equal(firstKey.status, 201)
  await waitFor('initial scoring to finish', async () => {
    const result = await request<{ run: { status: string } }>(examUrl, `/scoring-runs/${firstKey.body.scoringRunId}`)
    return result.body.run.status === 'completed' ? true : null
  })
  const revised = await request<{ keyVersion: number; scoringRunId: string }>(
    examUrl,
    `/answer-keys/${shiftId}`,
    'POST',
    { answers: revisedKey, droppedQuestions: [2] },
  )
  assert.equal(revised.status, 201)
  assert.equal(revised.body.keyVersion, firstKey.body.keyVersion + 1)
  await waitFor('revised-key rescoring and normalisation to finish', async () => {
    const result = await request<{ run: { status: string } }>(examUrl, `/scoring-runs/${revised.body.scoringRunId}`)
    return result.body.run.status === 'completed' ? true : null
  })

  const scoreRows = await Promise.all(candidates.map(async (candidate) => {
    const result = await request<{ scores: Array<Record<string, unknown>> }>(examUrl, `/scores/${candidate.id}`)
    return result.body.scores.find((score) => score.key_version === revised.body.keyVersion)
  }))
  assert.ok(scoreRows.every(Boolean), 'every ingested sheet must have a score for the revised key')
  assert.deepEqual(scoreRows.map((score) => Number(score?.raw_score)), [0.75, 2])
  assert.ok(scoreRows.every((score) => Number(score?.normalization_version) > 0))
  console.log('Scenario 10 passed: revised key rescored every sheet and produced versioned normalised marks.')
}

const scenarios: Record<string, () => Promise<void>> = {
  '1': runPaymentTimeoutScenario,
  '2': runAllocationScenario,
  '4': runAdmitCardRecoveryScenario,
  '7': runResumableScanScenario,
  '10': runAnswerKeyRevisionScenario,
}

async function main(): Promise<void> {
  await assertHealthy()
  const requested = process.argv[2] || 'all'
  const selected = requested === 'all' ? ['1', '2', '4', '7', '10'] : [requested]
  for (const scenario of selected) {
    const run = scenarios[scenario]
    if (!run) throw new Error(`Unknown scenario ${scenario}; choose 1, 2, 4, 7, 10, or all.`)
    console.log(`Running required scenario ${scenario}...`)
    await run()
  }
  console.log('All selected live scenarios passed.')
}

void main().catch((error: unknown) => {
  console.error('Scenario runner failed:', error)
  process.exitCode = 1
})
