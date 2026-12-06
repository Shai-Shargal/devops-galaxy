import { useEffect, useRef, FC } from 'react'
import { useReducedMotion } from '../hooks/useReducedMotion'
import './Galaxy.css'

/** The parts of a GalaxyJS instance we use */
interface GalaxyInstance {
  resume?: () => unknown
  pause?: () => unknown
  destroy?: () => unknown
}

/**
 * Show the stars as a still picture: let GalaxyJS draw a frame, then stop it two frames later.
 * Needed because GalaxyJS only reads the user's motion setting once, when its script loads: a
 * page opened normally keeps animating if the setting is switched on later, and a page opened with
 * reduced motion draws one frame at start-up that any resize then erases. This works either way.
 */
function showStill(galaxy: GalaxyInstance, isDisposed: () => boolean): void {
  galaxy.resume?.()
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      if (!isDisposed()) galaxy.pause?.()
    })
  )
}

declare global {
  interface Window {
    Galaxy: {
      create: (type: string, container: HTMLElement, config: Record<string, unknown>) => unknown
      /** What GalaxyJS saw when its script loaded; it never re-reads it */
      prefersReducedMotion?: boolean
    }
    galaxyInstance: unknown
  }
}

/**
 * Galaxy Component
 *
 * Wraps the GalaxyJS library to render an interactive starcluster galaxy.
 * This component handles:
 * - Rendering the galaxy visualization
 * - Initializing GalaxyJS with appropriate settings
 * - Providing a container for the canvas
 *
 * The galaxy itself is purely visual/environmental.
 * Services have their own animation loop synchronized to the same speed.
 */
const Galaxy: FC = () => {
  const containerRef = useRef<HTMLDivElement>(null)
  // Changing this setting rebuilds the stars: a running starfield cannot be told to stop for good
  const reducedMotion = useReducedMotion()

  useEffect(() => {
    // Initialize GalaxyJS when component mounts
    if (containerRef.current && window.Galaxy) {
      // Create a star cluster galaxy (globe-like rotation)
      // Rotates right-to-left like a globe, easier to synchronize with service planets
      const galaxy = window.Galaxy.create('starcluster', containerRef.current, {
        speed: 0.15,          // Rotation speed (matched to service animation speed)
        stars: 600,          // Number of particles/stars in cluster
        colors: [             // Particle colors
          '#ffffff',          // White
          '#9bd0ff',          // Light blue
          '#c9b8ff'           // Light purple
        ],
        size: 2,              // Particle size
        count: 1000          // Total particles in field (background stars)
      }) as GalaxyInstance

      console.log(reducedMotion ? '✨ GalaxyJS initialized (still: reduced motion)' : '✨ GalaxyJS initialized')

      // Expose to window for debugging
      window.galaxyInstance = galaxy

      // Reduced motion (or a library that was loaded under it and so can no longer animate):
      // the stars are a still picture, redrawn after each resize because a resize erases it.
      let disposed = false
      let stopKeepingStill = (): void => {}
      if (reducedMotion || window.Galaxy.prefersReducedMotion) {
        const paintStill = (): void => showStill(galaxy, () => disposed)
        paintStill()
        const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(paintStill) : null
        resizeObserver?.observe(containerRef.current)
        stopKeepingStill = () => resizeObserver?.disconnect()
      }

      // Handle window resize
      const handleResize = (): void => {
        console.log('Window resized - GalaxyJS handles it automatically')
      }

      window.addEventListener('resize', handleResize)

      return () => {
        window.removeEventListener('resize', handleResize)
        disposed = true
        stopKeepingStill()
        galaxy.destroy?.()
      }
    }
  }, [reducedMotion])

  return (
    <div className="galaxy-container">
      <div ref={containerRef} className="galaxy-canvas" id="stage"></div>
    </div>
  )
}

export default Galaxy
