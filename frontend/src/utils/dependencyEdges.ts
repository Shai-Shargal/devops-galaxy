/**
 * Dependency edges
 *
 * Turns each service's `dependencies` list into the connections drawn
 * between planets (requirement FR2). Pure, with type-only imports, so it is
 * unit-testable directly with Node.
 *
 * Direction: an edge goes FROM the service that depends on something TO the
 * thing it depends on ("frontend -> api" reads "frontend depends on api"),
 * and the arrowhead is drawn at the `to` end.
 */

import type { Service } from '../types'

export interface DependencyEdge {
  /** Unique and stable, e.g. "frontend->api"; used as the React key and line lookup */
  key: string
  /** The dependent service id */
  from: string
  /** The dependency's service id */
  to: string
}

/**
 * Build the edge list. Skips dependencies on services that are not in
 * `services`, self-dependencies, and duplicates, so every returned edge
 * connects two planets that exist. Order follows the services, then each
 * service's dependency order, so it is stable between renders.
 */
export function buildDependencyEdges(services: Service[]): DependencyEdge[] {
  const ids = new Set(services.map((s) => s.id))
  const seen = new Set<string>()
  const edges: DependencyEdge[] = []

  for (const service of services) {
    for (const dependencyId of service.dependencies ?? []) {
      if (dependencyId === service.id || !ids.has(dependencyId)) continue

      const key = `${service.id}->${dependencyId}`
      if (seen.has(key)) continue
      seen.add(key)

      edges.push({ key, from: service.id, to: dependencyId })
    }
  }

  return edges
}
