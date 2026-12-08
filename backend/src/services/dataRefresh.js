/**
 * Data refresh scheduler — calls `refresh` immediately, then every `intervalMs`.
 *
 * The timer is unref'd so it never keeps the process alive on its own, and the
 * aggregator coalesces overlapping refreshes of each CI system, so a slow upstream can't pile up
 * (and does not keep the others from being refreshed on the next tick).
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
