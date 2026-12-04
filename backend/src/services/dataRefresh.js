/**
 * Data refresh scheduler — calls `refresh` immediately, then every `intervalMs`.
 *
 * The timer is unref'd so it never keeps the process alive on its own, and the
 * aggregator coalesces overlapping refreshes, so a slow upstream can't pile up.
 */

export function createScheduler({ refresh, intervalMs, logger = console }) {
  let timer = null

  const tick = () => {
    Promise.resolve()
      .then(refresh)
      .catch((err) => logger.error('[refresh] failed:', err))
  }

  return {
    start() {
      if (timer) return
      tick()
      timer = setInterval(tick, intervalMs)
      timer.unref()
    },
    stop() {
      if (timer) clearInterval(timer)
      timer = null
    }
  }
}
