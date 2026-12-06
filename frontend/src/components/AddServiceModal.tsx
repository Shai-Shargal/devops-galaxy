/**
 * Add Service Modal
 *
 * Allows users to create new mock services to experiment with.
 * Services are added to the galaxy immediately and can be edited.
 *
 * Level 1 (Mock):
 * - Create service name, team, status
 * - Service appears in galaxy with mock pipeline data
 *
 * Level 2 (Backend):
 * - Will validate against real integrations
 * - Will save to database
 */

import { useState, useRef, FC, ChangeEvent, FormEvent } from 'react'
import type { NewServiceInput, HealthStatus } from '../types'
import { getUserMessage } from '../errors'
import { useModalDialog } from '../hooks/useModalDialog'
import './AddServiceModal.css'

/**
 * Form data structure for new service creation
 */
interface FormData {
  name: string
  team: string
  status: HealthStatus
}

/**
 * Form validation errors
 */
interface FormErrors {
  [key: string]: string
}

/**
 * Props for AddServiceModal component
 */
interface AddServiceModalProps {
  isOpen: boolean
  onClose: () => void
  onAddService: (service: NewServiceInput) => Promise<void>
}

/**
 * AddServiceModal - Modal form for creating new services
 *
 * Provides form validation and handles service creation
 */
const AddServiceModal: FC<AddServiceModalProps> = ({ isOpen, onClose, onAddService }) => {
  const [formData, setFormData] = useState<FormData>({
    name: '',
    team: '',
    status: 'green'
  })

  const [errors, setErrors] = useState<FormErrors>({})
  const [submitting, setSubmitting] = useState<boolean>(false)
  const dialogRef = useRef<HTMLDivElement>(null)

  const handleChange = (e: ChangeEvent<HTMLInputElement | HTMLSelectElement>): void => {
    const { name, value } = e.target
    setFormData(prev => ({
      ...prev,
      [name]: value
    }))
    // Clear field error (and any stale submit error) when user starts typing
    if (errors[name] || errors.submit) {
      setErrors(prev => {
        const newErrors = { ...prev }
        delete newErrors[name]
        delete newErrors.submit
        return newErrors
      })
    }
  }

  const validateForm = (): FormErrors => {
    const newErrors: FormErrors = {}

    if (!formData.name.trim()) {
      newErrors.name = 'Service name is required'
    }
    if (formData.name.trim().length < 2) {
      newErrors.name = 'Service name must be at least 2 characters'
    }
    if (formData.name.trim().length > 50) {
      newErrors.name = 'Service name must be less than 50 characters'
    }

    if (!formData.team.trim()) {
      newErrors.team = 'Team name is required'
    }
    if (formData.team.trim().length < 2) {
      newErrors.team = 'Team name must be at least 2 characters'
    }

    return newErrors
  }

  const handleSubmit = async (e: FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault()

    const newErrors = validateForm()
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors)
      return
    }

    setSubmitting(true)
    try {
      await onAddService({
        name: formData.name.trim(),
        team: formData.team.trim(),
        status: formData.status
      })
    } catch (err) {
      // Keep the form open so the user can fix the problem (e.g. duplicate name)
      setErrors({ submit: getUserMessage(err instanceof Error ? err : new Error(String(err))) })
      setSubmitting(false)
      return
    }

    // Reset form and close
    setFormData({ name: '', team: '', status: 'green' })
    setErrors({})
    setSubmitting(false)
    onClose()
  }

  const handleCancel = (): void => {
    setFormData({ name: '', team: '', status: 'green' })
    setErrors({})
    onClose()
  }

  // Escape to close, Tab kept inside, focus back on the opener (hooks run before the early return)
  useModalDialog({ isOpen, containerRef: dialogRef, onClose: handleCancel, saving: submitting })

  if (!isOpen) return null

  return (
    <>
      {/* Backdrop */}
      <div className="modal-backdrop" onClick={handleCancel} />

      {/* Modal */}
      <div
        ref={dialogRef}
        className="modal-content"
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-service-title"
        tabIndex={-1}
      >
        <div className="modal-header">
          <h2 id="add-service-title">Create New Service</h2>
          <button type="button" className="modal-close" onClick={handleCancel} aria-label="Close dialog">✕</button>
        </div>

        <form onSubmit={handleSubmit} className="modal-form">
          {/* Service Name */}
          <div className="form-group">
            <label htmlFor="name">Service Name *</label>
            <input
              type="text"
              id="name"
              name="name"
              placeholder="e.g., user-service, recommendation-service"
              value={formData.name}
              onChange={handleChange}
              className={errors.name ? 'error' : ''}
              autoFocus
            />
            {errors.name && <span className="error-message">{errors.name}</span>}
          </div>

          {/* Team Name */}
          <div className="form-group">
            <label htmlFor="team">Team Name *</label>
            <input
              type="text"
              id="team"
              name="team"
              placeholder="e.g., Backend Team, ML Team"
              value={formData.team}
              onChange={handleChange}
              className={errors.team ? 'error' : ''}
            />
            {errors.team && <span className="error-message">{errors.team}</span>}
          </div>

          {/* Status */}
          <div className="form-group">
            <label htmlFor="status">Initial Status</label>
            <select
              id="status"
              name="status"
              value={formData.status}
              onChange={handleChange}
            >
              <option value="green">✓ Healthy (All passed)</option>
              <option value="orange">⏳ Running (Tests in progress)</option>
              <option value="red">✕ Failed (Tests failed)</option>
            </select>
            <small>You can change the status and edit pipeline data after creation</small>
          </div>

          {errors.submit && <span className="error-message">{errors.submit}</span>}

          {/* Form Actions */}
          <div className="modal-actions">
            <button type="button" className="btn-cancel" onClick={handleCancel}>
              Cancel
            </button>
            <button type="submit" className="btn-submit" disabled={submitting}>
              {submitting ? 'Creating…' : 'Create Service'}
            </button>
          </div>
        </form>

        <div className="modal-info">
          <p>✨ New services appear in the galaxy immediately with mock pipeline data.</p>
          <p>Click the service to edit its pipeline details and dependencies.</p>
        </div>
      </div>
    </>
  )
}

export default AddServiceModal
