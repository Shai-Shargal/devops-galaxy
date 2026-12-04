import { test, describe } from 'node:test'
import assert from 'node:assert/strict'
import { createScheduler } from '../src/services/dataRefresh.js'
import { silentLogger } from './helpers.js'

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

describe('createScheduler', () => {
  test('refreshes immediately on start, then on every interval, until stopped', async () => {
    let count = 0
    const scheduler = createScheduler({ refresh: async () => count++, intervalMs: 20, logger: silentLogger })
    scheduler.start()
    assert.equal(count, 0, 'the immediate refresh is deferred, so start() never throws or blocks')
    await sleep(70)
    scheduler.stop()
    const atStop = count
    assert.ok(atStop >= 3, `expected >= 3 refreshes, got ${atStop}`)
    await sleep(50)
    assert.equal(count, atStop, 'no refreshes after stop()')
  })

  test('a failing refresh is logged and does not stop the schedule', async () => {
    let count = 0
    const errors = []
    const scheduler = createScheduler({
      refresh: async () => {
        count++
        throw new Error('boom')
      },
      intervalMs: 15,
      logger: { ...silentLogger, error: (...a) => errors.push(a) }
    })
    scheduler.start()
    await sleep(60)
    scheduler.stop()
    assert.ok(count >= 2)
    assert.equal(errors.length, count)
  })

  test('a synchronously throwing refresh is also contained', async () => {
    const errors = []
    const scheduler = createScheduler({
      refresh: () => {
        throw new Error('sync boom')
      },
      intervalMs: 1000,
      logger: { ...silentLogger, error: (...a) => errors.push(a) }
    })
    scheduler.start()
    await sleep(20)
    scheduler.stop()
    assert.equal(errors.length, 1)
  })

  test('start() twice does not create two timers', async () => {
    let count = 0
    const scheduler = createScheduler({ refresh: async () => count++, intervalMs: 1000, logger: silentLogger })
    scheduler.start()
    scheduler.start()
    await sleep(20)
    scheduler.stop()
    assert.equal(count, 1)
  })
})
