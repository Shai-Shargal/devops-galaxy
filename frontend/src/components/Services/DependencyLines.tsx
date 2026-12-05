/**
 * DependencyLines Component
 *
 * Draws an arrow from each service to the services it depends on
 * (requirement FR2). "A -> B" means A depends on B; the arrowhead is at B.
 *
 * This component only renders the (empty) <line> elements. Their endpoints
 * are written directly into the DOM by the animation loop (useAnimation),
 * every frame, so they stay glued to the rotating planets without React
 * re-rendering 60 times a second. Deliberately no x1/y1/x2/y2 props: React
 * never touches those attributes, so it cannot overwrite the loop's values.
 */

import { FC } from 'react'
import type { DependencyEdge } from '../../utils/dependencyEdges'

/**
 * - risk:    the dependency is failing, so the service depending on it is affected
 * - neutral: everything else
 */
export type EdgeTone = 'neutral' | 'risk'

export interface RenderedEdge extends DependencyEdge {
  tone: EdgeTone
  /** Touches the currently selected service */
  active: boolean
}

interface DependencyLinesProps {
  edges: RenderedEdge[]
  setLineRef: (edgeKey: string, element: SVGLineElement | null) => void
}

const TONES: readonly EdgeTone[] = ['neutral', 'risk']

const DependencyLines: FC<DependencyLinesProps> = ({ edges, setLineRef }) => {
  if (edges.length === 0) return null

  return (
    // Decorative: the same relationships are listed as text in the detail panel
    <svg className="dependency-lines" aria-hidden="true" focusable="false">
      <defs>
        {/* One arrowhead per colour: a marker cannot inherit its line's stroke colour */}
        {TONES.map((tone) => (
          <marker
            key={tone}
            id={`dependency-arrow-${tone}`}
            className={`dependency-arrow ${tone}`}
            viewBox="0 0 8 8"
            refX="7"
            refY="4"
            markerWidth="8"
            markerHeight="8"
            markerUnits="userSpaceOnUse"
            orient="auto"
          >
            <path d="M0,0 L8,4 L0,8 z" />
          </marker>
        ))}
      </defs>

      {edges.map((edge) => (
        <line
          key={edge.key}
          ref={(element) => setLineRef(edge.key, element)}
          className={`dependency-line ${edge.tone}${edge.active ? ' active' : ''}`}
          markerEnd={`url(#dependency-arrow-${edge.tone})`}
          // Hidden until the animation loop gives it real coordinates;
          // otherwise its arrowhead flashes at the top-left corner.
          visibility="hidden"
        />
      ))}
    </svg>
  )
}

export default DependencyLines
