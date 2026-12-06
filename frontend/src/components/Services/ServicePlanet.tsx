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

/**
 * Status to color mapping
 */
const STATUS_COLORS: Record<string, string> = {
  green: '#10b981',   // Healthy
  orange: '#f59e0b',  // Running
  red: '#ef4444'      // Failed
}

/**
 * Props for ServicePlanet component
 */
interface ServicePlanetProps {
  service: Service
  isSelected: boolean
  /** Its data is older than expected: drawn dimmed, and said so in words */
  overdue: boolean
  onSelect: (serviceId: string) => void
  planetRef: React.Ref<HTMLDivElement>
}

/**
 * ServicePlanet - Individual service dot in the galaxy
 *
 * Renders a small colored dot representing a service with status indication
 */
const ServicePlanet: FC<ServicePlanetProps> = ({ service, isSelected, overdue, onSelect, planetRef }) => {
  const statusColor = STATUS_COLORS[service.status] || '#64748b'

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
      className={`service-planet ${service.status} ${isSelected ? 'selected' : ''} ${overdue ? 'overdue' : ''}`}
      style={styles}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onMouseEnter={handleMouseEnter}
      onMouseLeave={handleMouseLeave}
      role="button"
      tabIndex={0}
      aria-label={`${service.name} - Status: ${service.status}${overdue ? ' (data overdue)' : ''}`}
      title={overdue ? 'This status is out of date: refreshing from the CI system may have stopped working' : undefined}
    >
      <div className="planet-glow" />
      <div className="planet-circle" />
      <div className="planet-icon" />
      <div className="planet-label">{service.name}</div>
    </div>
  )
}

export default ServicePlanet
