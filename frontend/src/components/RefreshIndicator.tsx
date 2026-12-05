/**
 * RefreshIndicator
 *
 * "Updated 12s ago": how old the data on screen is, counting up between refreshes.
 * It reports the age of the DATA (when the backend last confirmed it against the CI
 * system), not when the browser last asked, so it grows when the backend is failing to
 * refresh. Turns amber with "overdue" when refreshing has stopped keeping up.
 * Shows nothing for data sources with no notion of freshness (mock data).
 */

import { useEffect, useState, FC } from 'react'
import type { FreshnessSnapshot } from '../types'
import { describeFreshness, formatInterval } from '../utils/freshness'

interface RefreshIndicatorProps {
  freshness: FreshnessSnapshot | null
}

const RefreshIndicator: FC<RefreshIndicatorProps> = ({ freshness }) => {
  // Re-render once a second so the age keeps counting up between refreshes
  const [, setTick] = useState(0)
  const active = freshness !== null
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setTick((n) => n + 1), 1000)
    return () => clearInterval(timer)
  }, [active])

  if (!freshness) return null
  const display = describeFreshness(freshness, performance.now() - freshness.receivedAt)
  if (!display) return null

  const { refreshIntervalMs } = freshness
  const title = display.overdue
    ? 'This data is older than expected: refreshing from the CI system may have stopped working'
    : refreshIntervalMs !== null
      ? `The backend refreshes this data every ${formatInterval(refreshIntervalMs)}`
      : undefined

  // Not colour alone: "overdue" is also in the text
  return (
    <span className={`refresh-indicator${display.overdue ? ' overdue' : ''}`} title={title}>
      {display.text}
      {display.overdue && ' · overdue'}
    </span>
  )
}

export default RefreshIndicator
