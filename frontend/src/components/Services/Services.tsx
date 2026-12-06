/**
 * Services Container Component
 *
 * Manages the service planets visualization.
 * Orchestrates:
 * - Service rendering (ServicePlanet components)
 * - Dependency lines between planets (DependencyLines)
 * - Animation loop (useAnimation hook)
 * - Detail panel (ServiceDetailPanel component)
 * - Service selection and updates
 */

import { useCallback, useRef, useState, FC, useMemo, useEffect, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import type { Service } from '../../types'
import { useAnimation } from '../../hooks/useAnimation'
import ServicePlanet from './ServicePlanet'
import ServiceDetailPanel from './ServiceDetailPanel'
import { planetStateFor } from '../../utils/planetState'
import DependencyLines, { type RenderedEdge } from './DependencyLines'
import { buildDependencyEdges, type DependencyEdge } from '../../utils/dependencyEdges'
import { rovingKeyAction, pickTabStop } from '../../utils/roving'
import '../Services.css'

/**
 * Props for Services component
 */
interface ServicesProps {
  services: Service[]
  selectedService: Service | null
  readOnly: boolean
  /** Ids of services whose data is overdue */
  overdueIds: ReadonlySet<string>
  /** The backend has not finished its first refresh: planets without a status are loading, not unknown */
  warmingUp: boolean
  selectService: (serviceId: string) => void
  clearSelection: () => void
  updateService: (serviceId: string, updates: Partial<Service>) => Promise<void>
  getDependencies: (serviceId: string) => Service[]
  getDependents: (serviceId: string) => Service[]
}

/**
 * Services - Main container for service planets
 *
 * Receives all state and methods as props from App component
 * Manages animation loop and service planet rendering
 */
const Services: FC<ServicesProps> = ({
  services,
  selectedService,
  readOnly,
  overdueIds,
  warmingUp,
  selectService,
  clearSelection,
  updateService,
  getDependencies,
  getDependents
}) => {
  const containerRef = useRef<HTMLDivElement>(null)
  const selectedServiceRef = useRef<Service | null>(null)
  const servicesRef = useRef<Service[]>([])
  const planetsRef = useRef<Record<string, HTMLElement>>({})
  const edgesRef = useRef<DependencyEdge[]>([])
  const linesRef = useRef<Record<string, SVGLineElement>>({})

  // Arrow-key movement: only the planet focused last is a Tab stop, the arrow keys move between
  // the others (utils/roving.ts). This state changes when focus moves, never per frame.
  const [lastFocusedId, setLastFocusedId] = useState<string | null>(null)
  const tabStopId = pickTabStop(services.map((s) => s.id), lastFocusedId)

  // Setup animation loop
  useAnimation(containerRef, servicesRef, selectedServiceRef, planetsRef, edgesRef, linesRef)

  // Which lines to draw: derived from the services, so it only changes when they do
  const edges = useMemo(() => buildDependencyEdges(services), [services])

  // Keep edges ref in sync (the animation loop reads it)
  useEffect(() => {
    edgesRef.current = edges
  }, [edges])

  // Style each line: red when its dependency is failing, bright when it touches the selection
  const renderedEdges = useMemo((): RenderedEdge[] => {
    const statusById = new Map(services.map((s) => [s.id, s.status]))
    const selectedId = selectedService?.id
    return edges.map((edge) => ({
      ...edge,
      tone: statusById.get(edge.to) === 'red' ? 'risk' : 'neutral',
      active: edge.from === selectedId || edge.to === selectedId
    }))
  }, [edges, services, selectedService])

  // Keep services ref in sync
  useEffect(() => {
    servicesRef.current = services
  }, [services])

  // Keep selected service ref in sync
  useEffect(() => {
    selectedServiceRef.current = selectedService
  }, [selectedService])

  // Get dependencies for selected service
  const selectedDependencies = useMemo((): Service[] => {
    if (!selectedService) return []
    return getDependencies(selectedService.id)
  }, [selectedService, getDependencies])

  const selectedDependents = useMemo((): Service[] => {
    if (!selectedService) return []
    return getDependents(selectedService.id)
  }, [selectedService, getDependents])

  // Close the panel from the keyboard or its X button, and give keyboard focus back to the
  // planet that opened it: the panel (which has focus) is about to disappear.
  const closeSelected = useCallback((): void => {
    const id = selectedServiceRef.current?.id
    clearSelection()
    if (id) planetsRef.current[id]?.focus({ preventScroll: true })
  }, [clearSelection])

  // Escape closes the panel wherever the focus is. A handler that already used the key
  // (cancelling an edit) calls preventDefault, which is how it says "not this time".
  useEffect(() => {
    if (!selectedService) return

    const handleEscape = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !event.defaultPrevented) closeSelected()
    }

    document.addEventListener('keydown', handleEscape)
    return () => document.removeEventListener('keydown', handleEscape)
  }, [selectedService, closeSelected])

  // Clicking empty space clears the selection. This needs a document-level
  // listener: the container is pointer-events:none (so the galaxy canvas stays
  // interactive), which means empty-space clicks land on the canvas and never
  // reach a handler on the container.
  useEffect(() => {
    if (!selectedService) return

    const handleDocumentClick = (event: MouseEvent): void => {
      // composedPath() is fixed when the event is dispatched. event.target.closest()
      // is not safe here: a click that makes React remove its own button (Edit,
      // Cancel...) reaches this listener with the target already detached from the
      // panel, which would look like a click outside it.
      const insideSelectionUi = event
        .composedPath()
        .some((node) => node instanceof Element && node.matches('.service-planet, .service-detail-panel'))
      if (!insideSelectionUi) clearSelection()
    }

    document.addEventListener('click', handleDocumentClick)
    return () => document.removeEventListener('click', handleDocumentClick)
  }, [selectedService, clearSelection])

  // Arrow keys, Home, End, PageUp and PageDown move focus between planets. Only a key pressed ON a
  // planet counts: keys typed in the detail panel (which is inside this container) are not ours.
  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      const target = event.target
      if (!(target instanceof HTMLElement) || !target.matches('.service-planet')) return

      const ids = services.map((s) => s.id)
      const action = rovingKeyAction(event.key, ids.indexOf(target.dataset.serviceId ?? ''), ids.length, {
        shift: event.shiftKey,
        ctrl: event.ctrlKey,
        alt: event.altKey,
        meta: event.metaKey
      })
      if (action.kind === 'ignore') return

      event.preventDefault() // the arrow would otherwise scroll the page
      planetsRef.current[ids[action.index]]?.focus({ preventScroll: true })
    },
    [services]
  )

  // Store dependency line element refs
  const setLineRef = useCallback((edgeKey: string, element: SVGLineElement | null): void => {
    if (element) {
      linesRef.current[edgeKey] = element
    } else {
      delete linesRef.current[edgeKey]
    }
  }, [])

  // Store planet element refs
  const setPlanetRef = useCallback((serviceId: string, element: HTMLElement | null): void => {
    if (element) {
      planetsRef.current[serviceId] = element
    } else {
      delete planetsRef.current[serviceId]
    }
  }, [])

  return (
    <div
      ref={containerRef}
      className="services-container"
      role="group"
      aria-label="Services. Use the arrow keys to move between them."
      onKeyDown={handleKeyDown}
    >
      {/* Dependency lines first, so planets are painted on top of them */}
      <DependencyLines edges={renderedEdges} setLineRef={setLineRef} />

      {/* Render all service planets */}
      {services.map((service) => (
        <ServicePlanet
          key={service.id}
          service={service}
          isSelected={selectedService?.id === service.id}
          overdue={overdueIds.has(service.id)}
          state={planetStateFor(service, { warmingUp, overdue: overdueIds.has(service.id) })}
          isTabStop={service.id === tabStopId}
          onFocusPlanet={setLastFocusedId}
          onSelect={selectService}
          planetRef={(el) => setPlanetRef(service.id, el)}
        />
      ))}

      {/* Detail panel for selected service */}
      {selectedService && (
        <ServiceDetailPanel
          service={selectedService}
          dependencies={selectedDependencies}
          dependents={selectedDependents}
          readOnly={readOnly}
          overdue={selectedService ? overdueIds.has(selectedService.id) : false}
          state={planetStateFor(selectedService, { warmingUp, overdue: overdueIds.has(selectedService.id) })}
          onClose={closeSelected}
          onUpdateService={updateService}
        />
      )}
    </div>
  )
}

export default Services
