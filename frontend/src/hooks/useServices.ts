/**
 * useServices Hook
 *
 * Manages DevOps Galaxy service state.
 *
 * Uses data layer abstraction for:
 * - Development: mock data (in-memory)
 * - Production: real API backend
 *
 * Architecture:
 * - Data source abstraction via serviceRepository
 * - Service state management
 * - CRUD operations with proper error handling
 * - Can be swapped between mock/real without changing component code
 */

import { useState, useEffect, useCallback } from 'react'
import { serviceRepository } from '@services'
import { handleErrorWithMessage } from '@errors'
import { SPIRAL_CONFIG } from '@config'
import { capServices } from '@utils/spiralLayout'
import { pickPollInterval } from '@utils/pollInterval'
import type { Service, NewServiceInput, Pipeline, UseServicesReturn, ServiceStats, FreshnessSnapshot } from '@types'

/**
 * Fill in mock defaults for a new service.
 * The repository owns identity (id) and placement (position, lastUpdate).
 */
function buildServiceData(
  input: NewServiceInput
): Omit<Service, 'id' | 'position' | 'lastUpdate'> {
  const { status } = input
  const now = new Date().toISOString()

  const defaultPipeline: Pipeline = {
    latestRun: {
      number: Math.floor(Math.random() * 300) + 1,
      branch: 'main',
      status: status === 'green' ? 'passed' : status === 'red' ? 'failed' : 'running',
      triggeredBy: 'Demo User',
      triggeredAt: now,
      completedAt: status === 'orange' ? null : now,
      duration: status === 'orange' ? null : Math.floor(Math.random() * 1500) + 600,
      stages: {
        build: { status: 'passed', duration: Math.floor(Math.random() * 400) + 250 },
        test: {
          status: status === 'red' ? 'failed' : 'passed',
          duration: Math.floor(Math.random() * 700) + 400
        },
        deploy: {
          status: status === 'red' ? 'skipped' : 'passed',
          duration: status === 'red' ? 0 : Math.floor(Math.random() * 600) + 300
        }
      }
    },
    lastCommit: {
      hash: Math.random().toString(36).substring(2, 14),
      message: 'Initial mock service commit',
      author: 'Demo User',
      authorEmail: 'demo@company.com',
      url: '#',
      pushedAt: now
    }
  }

  return {
    name: input.name || 'Untitled Service',
    description: input.description || 'Mock service created for demonstration',
    team: input.team || 'Demo Team',
    repository: input.repository || '#',
    dataSource: 'github',
    dependencies: input.dependencies || [],
    status: status || 'orange',
    pipeline: input.pipeline || defaultPipeline
  }
}

/**
 * Log a failed data-layer call, then re-throw so the caller can show feedback
 * for that one action without blanking the whole galaxy the way the
 * load-time `error` state does.
 */
function reportAndRethrow(err: unknown, context: string): never {
  handleErrorWithMessage(err instanceof Error ? err : new Error(String(err)), context)
  throw err
}

/**
 * Freshness of the data the repository just returned, stamped with the browser's monotonic
 * clock so the age can keep counting up. null when the data source does not report freshness.
 */
function snapshotFreshness(): FreshnessSnapshot | null {
  const freshness = serviceRepository.getFreshness()
  return freshness && { ...freshness, receivedAt: performance.now() }
}

/**
 * Custom hook for services state and operations
 *
 * Returns:
 * - services: Array of service objects
 * - selectedService: Currently selected service (for detail panel)
 * - selectService: Function to select a service
 * - clearSelection: Function to clear selection
 * - updateService: Function to update a service
 * - addService: Function to add a service
 * - deleteService: Function to delete a service
 * - loading: Loading state
 * - error: Error state
 */
export function useServices(): UseServicesReturn {
  const [services, setServices] = useState<Service[]>([])
  const [selectedService, setSelectedService] = useState<Service | null>(null)
  const [loading, setLoading] = useState<boolean>(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshError, setRefreshError] = useState<string | null>(null)
  const [hiddenServices, setHiddenServices] = useState<number>(0)
  const [freshness, setFreshness] = useState<FreshnessSnapshot | null>(null)
  const { readOnly, pollIntervalMs: fallbackPollMs } = serviceRepository.capabilities
  // Follow the backend's own refresh interval once it has told us; until then (and if it never
  // does) use the repository's default. null means this data source is not polled at all.
  const pollIntervalMs = fallbackPollMs
    ? pickPollInterval(freshness?.refreshIntervalMs, fallbackPollMs, freshness?.warmingUp === true)
    : null

  // Initialize services from data layer
  useEffect(() => {
    const loadServices = async (): Promise<void> => {
      try {
        setLoading(true)
        // The layout has room for MAX_SERVICES planets; more would pile up on each other
        const { shown, hidden } = capServices(await serviceRepository.getServices(), SPIRAL_CONFIG.MAX_SERVICES)
        setServices(shown)
        setHiddenServices(hidden)
        setFreshness(snapshotFreshness())
        setError(null)
      } catch (err) {
        const errorMessage = handleErrorWithMessage(
          err instanceof Error ? err : new Error(String(err)),
          'useServices:loadServices'
        )
        setError(errorMessage)
      } finally {
        setLoading(false)
      }
    }

    loadServices()
  }, [])

  // Live data sources change on their own, so re-fetch periodically.
  // On failure keep showing the last known state and say so (refreshError),
  // rather than blanking the galaxy or silently showing stale health.
  useEffect(() => {
    if (!pollIntervalMs) return

    let cancelled = false
    let inFlight = false

    const refresh = async (): Promise<void> => {
      if (inFlight || document.hidden) return
      inFlight = true
      try {
        const { shown, hidden } = capServices(await serviceRepository.getServices(), SPIRAL_CONFIG.MAX_SERVICES)
        if (cancelled) return
        // Keep the same array when nothing changed, to avoid pointless re-renders
        setServices((prev) => (JSON.stringify(prev) === JSON.stringify(shown) ? prev : shown))
        setSelectedService((prev) => (prev ? (shown.find((s) => s.id === prev.id) ?? null) : prev))
        setHiddenServices(hidden)
        setFreshness(snapshotFreshness())
        setRefreshError(null)
      } catch (err) {
        if (cancelled) return
        setRefreshError(
          handleErrorWithMessage(
            err instanceof Error ? err : new Error(String(err)),
            'useServices:refresh'
          )
        )
      } finally {
        inFlight = false
      }
    }

    const timer = setInterval(refresh, pollIntervalMs)
    // Catch up straight away when the tab becomes visible again
    const onVisibilityChange = (): void => {
      if (!document.hidden) void refresh()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)

    return () => {
      cancelled = true
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [pollIntervalMs])

  // Select a service for detail view
  const selectService = useCallback((serviceId: string): void => {
    const service = services.find((s) => s.id === serviceId)
    setSelectedService(service || null)
  }, [services])

  // Clear service selection
  const clearSelection = useCallback((): void => {
    setSelectedService(null)
  }, [])

  // Update a service via the data layer
  const updateService = useCallback(
    async (serviceId: string, updates: Partial<Service>): Promise<void> => {
      try {
        const updated = await serviceRepository.updateService(serviceId, updates)
        setServices((prev) => prev.map((s) => (s.id === serviceId ? updated : s)))
        // Keep the open detail panel in sync with the saved service
        setSelectedService((prev) => (prev?.id === serviceId ? updated : prev))
      } catch (err) {
        reportAndRethrow(err, 'useServices:updateService')
      }
    },
    []
  )

  // Add a new service via the data layer (repository assigns id + position)
  const addService = useCallback(async (newService: NewServiceInput): Promise<void> => {
    try {
      const created = await serviceRepository.addService(buildServiceData(newService))
      setServices((prev) => [...prev, created])
    } catch (err) {
      reportAndRethrow(err, 'useServices:addService')
    }
  }, [])

  // Delete a service via the data layer
  const deleteService = useCallback(async (serviceId: string): Promise<void> => {
    try {
      await serviceRepository.deleteService(serviceId)
      setServices((prev) => prev.filter((s) => s.id !== serviceId))
      setSelectedService((prev) => (prev?.id === serviceId ? null : prev))
    } catch (err) {
      reportAndRethrow(err, 'useServices:deleteService')
    }
  }, [])

  // Get service by ID
  const getServiceById = useCallback(
    (serviceId: string): Service | undefined => {
      return services.find((s) => s.id === serviceId)
    },
    [services]
  )

  // Get dependencies for a service
  const getDependencies = useCallback(
    (serviceId: string): Service[] => {
      const service = getServiceById(serviceId)
      if (!service) return []
      return service.dependencies
        .map((depId) => getServiceById(depId))
        .filter((service): service is Service => service !== undefined)
    },
    [getServiceById]
  )

  // Get dependents (services that depend on this one)
  const getDependents = useCallback(
    (serviceId: string): Service[] => {
      return services.filter((s) => s.dependencies.includes(serviceId))
    },
    [services]
  )

  return {
    // State
    services,
    selectedService,
    loading,
    error,
    readOnly,
    refreshError,
    hiddenServices,
    freshness,

    // Selection methods
    selectService,
    clearSelection,

    // CRUD methods
    updateService,
    addService,
    deleteService,

    // Query methods
    getServiceById,
    getDependencies,
    getDependents
  }
}

/**
 * Hook for getting service statistics
 */
export function useServiceStats(services: Service[]): ServiceStats {
  return {
    total: services.length,
    healthy: services.filter(s => s.status === 'green').length,
    running: services.filter(s => s.status === 'orange').length,
    failed: services.filter(s => s.status === 'red').length,
    unknown: services.filter(s => s.status === 'unknown').length
  }
}
