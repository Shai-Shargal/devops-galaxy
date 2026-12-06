/**
 * ServicePlanet Component
 *
 * A single service represented as a small colored dot (planet).
 * Displays the service status visually and responds to user interactions.
 *
 * Position is managed by the parent Services component.
 * This component only handles rendering and user events.
 */

import React, { FC, CSSProperties } from 'react'
import type { Service } from '../../types'
import { buttonKeyAction } from '../../utils/keyboard'
import type { PlanetKind, PlanetState } from '../../utils/planetState'

/**
 * Status to color mapping
 */
const STATUS_COLORS: Record<string, string> = {
  green: '#10b981',   // Healthy
  orange: '#f59e0b',  // Running
  red: '#ef4444'      // Failed
}

/**
 * A small badge on the planet for the states its colour cannot say. Decorative (aria-hidden): the
 * words are in the accessible name, the tooltip and the detail panel. The text-presentation
 * selector (U+FE0E) keeps a platform from swapping the glyph for a colour emoji.
 */
const BADGES: Partial<Record<PlanetKind, string>> = {
  stale: '\u21BB', // the last refresh failed
  stuck: '\u23F1\uFE0E', // an unfinished run that has gone on too long
  waiting: '\u23F8\uFE0E', // waiting for approval
  unreachable: '\u2715' // the upstream could not be read
}

/**
 * Props for ServicePlanet component
 */
interface ServicePlanetProps {
  service: Service
  isSelected: boolean
  /** Its data is older than expected: drawn dimmed, and said so in words */
  overdue: boolean
  /** What it says beyond its colour: not asked yet, no runs, unreachable, stale, stuck, waiting for approval */
  state: PlanetState
  /** The one planet Tab lands on; the others are reached with the arrow keys (see utils/roving.ts) */
  isTabStop: boolean
  onSelect: (serviceId: string) => void
  /** This planet received focus (by Tab, an arrow key or a click): it becomes the Tab stop */
  onFocusPlanet: (serviceId: string) => void
  planetRef: React.Ref<HTMLDivElement>
}

/**
 * ServicePlanet - Individual service dot in the galaxy
 *
 * Renders a small colored dot representing a service with status indication
 */
const ServicePlanet: FC<ServicePlanetProps> = ({ service, isSelected, overdue, state, isTabStop, onSelect, onFocusPlanet, planetRef }) => {
  const statusColor = STATUS_COLORS[service.status] || '#64748b'

  const badge = BADGES[state.kind]
  const overdueTitle = 'This status is out of date: refreshing from the CI system may have stopped working'
  const title = [state.detail, overdue ? overdueTitle : ''].filter(Boolean).join(' ') || undefined

  const handleClick = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.stopPropagation()
    onSelect(service.id)
  }

  // role="button" gives no keyboard behaviour by itself: Enter and Space must do what a click does
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return
    const action = buttonKeyAction('keydown', e.key)
    if (action === 'ignore') return
    e.preventDefault() // Space would otherwise scroll the page
    if (action === 'activate') onSelect(service.id)
  }

  const handleKeyUp = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.target !== e.currentTarget) return
    if (buttonKeyAction('keyup', e.key) === 'activate') {
      e.preventDefault()
      onSelect(service.id)
    }
  }

  const handleFocus = (e: React.FocusEvent<HTMLDivElement>): void => {
    if (e.target === e.currentTarget) onFocusPlanet(service.id)
  }

  const handleMouseEnter = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.currentTarget.classList.add('hovered')
  }

  const handleMouseLeave = (e: React.MouseEvent<HTMLDivElement>): void => {
    e.currentTarget.classList.remove('hovered')
  }

  const styles: CSSProperties = {
    left: '0px',
    top: '0px',
    '--status-color': statusColor
  } as CSSProperties

  return (
    <div
      ref={planetRef}
      className={`service-planet ${service.status} state-${state.kind} ${isSelected ? 'selected' : ''} ${overdue ? 'overdue' : ''}`}
      style={styles}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onFocus={handleFocus}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      role="button"
      tabIndex={isTabStop ? 0 : -1}
      data-service-id={service.id}
      aria-label={`${service.name} - Status: ${service.status}${state.label ? `, ${state.label}` : ''}${overdue ? ' (data overdue)' : ''}`}
      title={title}
    >
      <div className="planet-glow" />
      <div className="planet-circle" />
      <div className="planet-icon" />
      {badge && (
        <div className="planet-badge" aria-hidden="true">
          {badge}
        </div>
      )}
      <div className="planet-label">{service.name}</div>
    </div>
  )
}

export default ServicePlanet
