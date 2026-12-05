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
    supportedSources: () => [...byId.keys()],
    /** Upstream stats from the adapters that report them, keyed by adapter id. */
    stats: () =>
      Object.fromEntries(
        adapters.filter((adapter) => typeof adapter.stats === 'function').map((adapter) => [adapter.id, adapter.stats()])
      )
  }
}
