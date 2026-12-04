/**
 * Routes a service's `dataSource` ("github", later "jenkins") to its adapter.
 */

export function createAdapterRegistry(adapters) {
  const byId = new Map(adapters.map((adapter) => [adapter.id, adapter]))
  return {
    get(dataSource) {
      const adapter = byId.get(dataSource)
      if (!adapter) throw new Error(`No adapter registered for dataSource "${dataSource}"`)
      return adapter
    },
    /** dataSource values that can be tracked (used to validate services.json). */
    supportedSources: () => [...byId.keys()]
  }
}
