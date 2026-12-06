/**
 * useOverdueServices
 *
 * Which services' data is overdue right now. Re-checked once a second because data goes
 * overdue just by time passing, but it only changes state (and so only re-renders the
 * planets) when the set actually changes, which is rare.
 */

import { useEffect, useMemo, useState } from 'react'
import { overdueServiceIds } from '../utils/freshness'
import type { FreshnessSnapshot } from '../types'

const NONE: ReadonlySet<string> = new Set()

export function useOverdueServices(freshness: FreshnessSnapshot | null): ReadonlySet<string> {
  const [ids, setIds] = useState<string[]>([])

  useEffect(() => {
    const update = (): void => {
      const next = freshness ? overdueServiceIds(freshness, performance.now() - freshness.receivedAt) : []
      // Same ids as before: keep the old array so React does nothing
      setIds((prev) => (prev.length === next.length && prev.every((id, i) => id === next[i]) ? prev : next))
    }
    update()
    const timer = setInterval(update, 1000)
    return () => clearInterval(timer)
  }, [freshness])

  return useMemo(() => (ids.length === 0 ? NONE : new Set(ids)), [ids])
}
