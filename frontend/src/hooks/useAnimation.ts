/**
 * useAnimation Hook
 *
 * Manages the continuous animation loop for service planets.
 * Handles:
 * - Smooth requestAnimationFrame loop
 * - Rotation state management
 * - Position calculations and DOM updates (planets and dependency lines)
 * - Pause/resume on detail panel open/close
 *
 * This hook is completely independent from React state updates,
 * ensuring smooth 60fps animation without interference.
 */

import { useEffect, useRef } from 'react'
import { ANIMATION_CONFIG, UI_CONFIG } from '@config'
import type { Service } from '@types'
import { getSpirralPosition, getContainerCenter, getFitScale } from '@utils/spiralMath'
import { shortenSegment } from '@utils/edgeGeometry'
import type { DependencyEdge } from '@utils/dependencyEdges'
import { prefersReducedMotion, subscribeReducedMotion, rotationStep } from '@utils/motion'
import { getReducedMotionQuery } from './useReducedMotion'

interface AnimationRefs {
  rotationRef: React.MutableRefObject<number>
  animationIdRef: React.MutableRefObject<number | null>
}

type PlanetPositions = Map<string, { x: number; y: number }>

/**
 * Point each dependency line at its two planets for this frame.
 * A line whose planets are missing, or too close for any visible length,
 * is hidden rather than drawn backwards.
 */
function updateDependencyLines(
  edges: DependencyEdge[],
  lines: Record<string, SVGLineElement>,
  positions: PlanetPositions
): void {
  const { START_GAP_PX, END_GAP_PX } = UI_CONFIG.DEPENDENCY_LINES

  for (const edge of edges) {
    const line = lines[edge.key]
    if (!line?.isConnected) continue

    const from = positions.get(edge.from)
    const to = positions.get(edge.to)
    const segment = from && to ? shortenSegment(from.x, from.y, to.x, to.y, START_GAP_PX, END_GAP_PX) : null

    if (!segment) {
      line.setAttribute('visibility', 'hidden')
      continue
    }

    line.setAttribute('x1', segment.x1.toFixed(1))
    line.setAttribute('y1', segment.y1.toFixed(1))
    line.setAttribute('x2', segment.x2.toFixed(1))
    line.setAttribute('y2', segment.y2.toFixed(1))
    line.setAttribute('visibility', 'visible')
  }
}

/**
 * Hook for managing planet animation
 *
 * @param containerRef - Container element reference
 * @param servicesRef - Services array reference
 * @param selectedServiceRef - Selected service reference
 * @param planetsRef - Planet DOM elements reference
 * @param edgesRef - Dependency edges to draw
 * @param linesRef - Dependency line SVG elements, by edge key
 */
export function useAnimation(
  containerRef: React.RefObject<HTMLDivElement | null>,
  servicesRef: React.MutableRefObject<Service[]>,
  selectedServiceRef: React.MutableRefObject<Service | null>,
  planetsRef: React.MutableRefObject<Record<string, HTMLElement>>,
  edgesRef: React.MutableRefObject<DependencyEdge[]>,
  linesRef: React.MutableRefObject<Record<string, SVGLineElement>>
): AnimationRefs {
  const rotationRef = useRef<number>(0)
  const animationIdRef = useRef<number | null>(null)
  // Reused every frame so the loop does not allocate a new Map 60 times a second
  const positionsRef = useRef<PlanetPositions>(new Map())

  useEffect(() => {
    // Reduced motion is followed through a plain variable, not React state: the loop must not
    // depend on renders. It changes only when the user flips the setting.
    const motionQuery = getReducedMotionQuery()
    let reducedMotion = prefersReducedMotion(motionQuery)
    const stopWatchingMotion = subscribeReducedMotion(motionQuery, (reduced) => {
      reducedMotion = reduced
    })

    /**
     * Main animation loop
     * Runs every requestAnimationFrame (~60fps)
     * No React state updates - pure DOM manipulation
     */
    const animate = () => {
      // Hold still while the detail panel is open, and while a planet has KEYBOARD focus so
      // its focus ring is not a moving target. (:focus-visible is false after a mouse click.)
      // With reduced motion the galaxy never turns; planets are still placed, sized and linked
      // every frame, so resizing, data updates and interactions all keep working.
      const keyboardFocus = document.activeElement?.matches('.service-planet:focus-visible') ?? false
      rotationRef.current += rotationStep(ANIMATION_CONFIG.ROTATION_SPEED, {
        reducedMotion,
        selected: Boolean(selectedServiceRef.current),
        keyboardFocus
      })

      // Get current container center (recalculated every frame)
      const center = getContainerCenter(containerRef.current)
      // ...and how much to shrink the galaxy to fit the window as it is right now
      const scale = getFitScale(containerRef.current)

      // Where each planet is this frame; the dependency lines attach to these
      const positions = positionsRef.current
      positions.clear()

      // Update planet positions if we have valid data
      if (center && servicesRef.current.length > 0) {
        servicesRef.current.forEach(service => {
          const planetElement = planetsRef.current[service.id]

          // Only update if element exists and is in DOM
          if (planetElement?.isConnected) {
            // Calculate position on spiral
            const theta = service.position.theta
            const pos = getSpirralPosition(
              theta,
              rotationRef.current,
              center.x,
              center.y,
              scale
            )

            // Round to whole pixels (eliminates sub-pixel rendering artifacts)
            const x = Math.round(pos.x)
            const y = Math.round(pos.y)

            // Use CSS transforms (hardware-accelerated, no jitter)
            // translate3d triggers GPU acceleration, translate(-50%, -50%) centers the dot
            planetElement.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`
            positions.set(service.id, { x, y })
          }
        })

        updateDependencyLines(edgesRef.current, linesRef.current, positions)
      }

      // Continue the animation loop
      animationIdRef.current = requestAnimationFrame(animate)
    }

    // Start animation on mount
    animationIdRef.current = requestAnimationFrame(animate)

    // Cleanup on unmount
    return () => {
      stopWatchingMotion()
      if (animationIdRef.current) {
        cancelAnimationFrame(animationIdRef.current)
      }
    }
  }, [containerRef, servicesRef, selectedServiceRef, planetsRef, edgesRef, linesRef])

  // Return refs for external access if needed
  return {
    rotationRef,
    animationIdRef
  }
}
