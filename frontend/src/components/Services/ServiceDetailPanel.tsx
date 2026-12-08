/**
 * ServiceDetailPanel Component
 *
 * Displays detailed information about a selected service.
 * Supports both read-only view and edit mode for pipeline data.
 *
 * Features:
 * - View service overview, team, repository
 * - View/edit pipeline status and stages
 * - View/edit commit information
 * - View service dependencies
 * - Toggle edit mode
 */

import { useEffect, useRef, useState, FC, Dispatch, KeyboardEvent, SetStateAction } from 'react'
import { getUserMessage } from '../../errors'
import { sourceLabel } from '../../utils/sourceLabel'
import { stageNote, isBlankForJenkins, showsCommit } from '../../utils/detailRows'
import type { PlanetState } from '../../utils/planetState'
import type {
  Service,
  ServiceStatus,
  StageStatus,
  Stages,
  PipelineStage,
  LatestRun,
  LastCommit
} from '../../types'

/**
 * Status text mapping
 */
const STATUS_TEXT: Record<string, string> = {
  green: 'Healthy',
  orange: 'Running',
  red: 'Failed',
  unknown: 'Unknown'
}

/**
 * Service health implied by the result of the latest pipeline run
 */
const SERVICE_STATUS_BY_RUN: Record<StageStatus, ServiceStatus> = {
  passed: 'green',
  running: 'orange',
  failed: 'red',
  skipped: 'green'
}

/**
 * Working copy of the pipeline fields while the user is editing
 */
interface EditData {
  branch: string
  status: StageStatus
  commitMessage: string
  stages: Stages
}

type EditDataSetter = Dispatch<SetStateAction<EditData | null>>

/**
 * Human-readable duration: 24 -> "24s", 121 -> "2m 1s", 300 -> "5m"
 */
function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const rest = seconds % 60
  return rest === 0 ? `${minutes}m` : `${minutes}m ${rest}s`
}

/**
 * Props for ServiceDetailPanel component
 */
interface ServiceDetailPanelProps {
  service: Service
  dependencies: Service[]
  dependents: Service[]
  readOnly: boolean
  /** This service's data is older than expected */
  overdue: boolean
  /** What this service says beyond its colour (see utils/planetState.ts) */
  state: PlanetState
  onClose: () => void
  onUpdateService: (serviceId: string, updates: Partial<Service>) => Promise<void>
}

/**
 * ServiceDetailPanel - Detail view of a selected service
 *
 * Displays comprehensive service information and allows editing
 */
const ServiceDetailPanel: FC<ServiceDetailPanelProps> = ({
  service,
  dependencies,
  dependents,
  readOnly,
  overdue,
  state,
  onClose,
  onUpdateService
}) => {
  const [isEditMode, setIsEditMode] = useState<boolean>(false)
  const [editData, setEditData] = useState<EditData | null>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const [saving, setSaving] = useState<boolean>(false)
  const [saveError, setSaveError] = useState<string | null>(null)

  const statusText = STATUS_TEXT[service.status] || 'Unknown'
  const latestRun = service.pipeline?.latestRun
  const lastCommit = service.pipeline?.lastCommit

  // Initialize edit mode with current data
  const initEditMode = () => {
    setEditData({
      branch: latestRun?.branch || 'main',
      status: latestRun?.status || 'passed',
      commitMessage: lastCommit?.message || '',
      // Deep copy: edits must not touch the live service until saved
      stages: latestRun?.stages
        ? structuredClone(latestRun.stages)
        : {
            build: { status: 'passed', duration: 300 },
            test: { status: 'passed', duration: 600 },
            deploy: { status: 'passed', duration: 300 }
          }
    })
    setIsEditMode(true)
  }

  const cancelEdit = () => {
    setEditData(null)
    setSaveError(null)
    setIsEditMode(false)
  }

  const saveEdit = async () => {
    if (!editData || !service.pipeline) return

    const updates: Partial<Service> = {
      pipeline: {
        ...service.pipeline,
        latestRun: {
          ...service.pipeline.latestRun,
          branch: editData.branch,
          status: editData.status,
          stages: editData.stages
        },
        lastCommit: {
          ...service.pipeline.lastCommit,
          message: editData.commitMessage
        }
      },
      // Update service status based on pipeline result
      status: SERVICE_STATUS_BY_RUN[editData.status],
      lastUpdate: new Date().toISOString()
    }

    setSaving(true)
    setSaveError(null)
    try {
      await onUpdateService(service.id, updates)
    } catch (err) {
      // Stay in edit mode so the user's changes aren't lost
      setSaveError(getUserMessage(err instanceof Error ? err : new Error(String(err))))
      setSaving(false)
      return
    }
    setSaving(false)
    setEditData(null)
    setIsEditMode(false)
  }

  // Move keyboard focus into the panel when a service is opened, so a keyboard user does not
  // have to Tab through every remaining planet to reach it. Keyed on the id, not the service
  // object: a background refresh replaces the object and must not steal focus again.
  useEffect(() => {
    panelRef.current?.focus({ preventScroll: true })
  }, [service.id])

  // The Edit button (and later the Save/Cancel buttons) is removed from the page as the mode
  // changes, and focus on a removed element falls back to <body>, outside the panel, where
  // Escape would close the whole panel and lose the edit. So keep focus inside the panel:
  // into the first field when editing starts, back onto Edit when it ends.
  const wasEditing = useRef(false)
  useEffect(() => {
    if (isEditMode) {
      panelRef.current?.querySelector<HTMLElement>('.edit-mode select, .edit-mode input, .edit-mode textarea')?.focus()
    } else if (wasEditing.current) {
      panelRef.current?.querySelector<HTMLElement>('.btn-edit')?.focus()
    }
    wasEditing.current = isEditMode
  }, [isEditMode])

  // While editing, Escape cancels the edit first, so closing the panel cannot silently throw
  // the changes away. Otherwise it falls through to the document-level handler, which closes.
  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape' && isEditMode) {
      e.preventDefault()
      e.stopPropagation()
      cancelEdit()
    }
  }

  return (
    <div
      ref={panelRef}
      className="service-detail-panel"
      role="dialog"
      aria-label={`${service.name} details`}
      tabIndex={-1}
      onKeyDown={handleKeyDown}
    >
      {/* Header */}
      <div className="detail-header">
        <div className="detail-title">
          <div className="status-badge" data-status={service.status} />
          <h2>{service.name}</h2>
        </div>
        <div className="detail-actions">
          {!isEditMode && !readOnly && (
            <button className="btn-edit" onClick={initEditMode} title="Edit pipeline data">
              ✎ Edit
            </button>
          )}
          <button className="close-button" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
      </div>

      {/* Content */}
      <div className="detail-content">
        {/* Overview Section */}
        <section className="detail-section">
          <h3>Overview</h3>
          <div className="detail-row">
            <span className="label">Status:</span>
            <span className="value">{statusText}</span>
          </div>
          {state.detail && (
            <div className={`detail-warning detail-state-${state.kind}`} role="status">
              {state.detail}
            </div>
          )}
          {!state.detail && service.error && (
            <div className="detail-warning" role="status">
              {service.pipeline ? 'Data may be out of date: ' : 'No pipeline data: '}
              {service.error}
            </div>
          )}
          <div className="detail-row">
            <span className="label">Team:</span>
            <span className="value">{service.team}</span>
          </div>
          {service.repository && (
            <div className="detail-row">
              <span className="label">Repository:</span>
              <a href={service.repository} target="_blank" rel="noopener noreferrer">
                {service.repository.split('/').pop()}
              </a>
            </div>
          )}
          {service.description && (
            <div className="detail-row">
              <span className="label">Description:</span>
              <span className="value">{service.description}</span>
            </div>
          )}
        </section>

        {/* Pipeline Section */}
        {latestRun && (
          <PipelineSection
            isEditMode={isEditMode}
            editData={editData}
            setEditData={setEditData}
            latestRun={latestRun}
            source={service.dataSource}
          />
        )}

        {/* Commit Section */}
        {lastCommit && !isEditMode && showsCommit(service.dataSource, lastCommit) && (
          <CommitSection lastCommit={lastCommit} source={service.dataSource} />
        )}

        {/* Commit Edit Section */}
        {isEditMode && editData && (
          <section className="detail-section">
            <h3>Commit Message</h3>
            <div className="form-group">
              <label>Message</label>
              <textarea
                value={editData.commitMessage}
                onChange={(e) => setEditData({ ...editData, commitMessage: e.target.value })}
                rows={3}
              />
            </div>
          </section>
        )}

        {/* Dependencies Section */}
        {(dependencies.length > 0 || dependents.length > 0) && (
          <section className="detail-section">
            <h3>Dependencies</h3>
            {dependencies.length > 0 && (
              <div className="dependency-list">
                <h4>Depends on:</h4>
                {dependencies.map((dep) => (
                  <div key={dep.id} className="dependency-item">
                    <span className="arrow">→</span>
                    <span>{dep.name}</span>
                  </div>
                ))}
              </div>
            )}
            {dependents.length > 0 && (
              <div className="dependency-list">
                <h4>Depended on by:</h4>
                {dependents.map((dependent) => (
                  <div key={dependent.id} className="dependency-item">
                    <span className="arrow">←</span>
                    <span>{dependent.name}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        )}

        {/* Last Updated */}
        <div className="detail-footer">
          <small>
            Last updated: {service.lastUpdate ? new Date(service.lastUpdate).toLocaleString() : 'never'}
          </small>
          {overdue && (
            <small className="detail-overdue">
              Data overdue: this status is older than expected, so refreshing from the CI system may have stopped working
            </small>
          )}
        </div>
      </div>

      {/* Edit Actions */}
      {isEditMode && (
        <div className="edit-actions">
          {saveError && <span className="save-error">{saveError}</span>}
          <button className="btn-save" onClick={saveEdit} disabled={saving}>
            {saving ? 'Saving…' : 'Save Changes'}
          </button>
          <button className="btn-cancel" onClick={cancelEdit} disabled={saving}>
            Cancel
          </button>
        </div>
      )}
    </div>
  )
}

/**
 * PipelineSection - Read or edit view of pipeline
 */
interface PipelineSectionProps {
  isEditMode: boolean
  editData: EditData | null
  setEditData: EditDataSetter
  latestRun: LatestRun
  source: string
}

function PipelineSection({ isEditMode, editData, setEditData, latestRun, source }: PipelineSectionProps) {
  const note = stageNote(source, Object.keys(latestRun.stages).length, latestRun.runState)

  const updateStage = (name: keyof Stages, patch: Partial<PipelineStage>): void => {
    setEditData((prev) =>
      prev
        ? { ...prev, stages: { ...prev.stages, [name]: { ...prev.stages[name], ...patch } } }
        : prev
    )
  }

  return (
    <section className="detail-section">
      <h3>Latest Pipeline {isEditMode && <span className="edit-badge">Editing</span>}</h3>

      {isEditMode && editData ? (
        <div className="edit-mode">
          <div className="form-group">
            <label>Pipeline Result</label>
            <select
              value={editData.status}
              onChange={(e) => setEditData({ ...editData, status: e.target.value as StageStatus })}
            >
              <option value="passed">✓ Passed</option>
              <option value="running">⏳ Running</option>
              <option value="failed">✕ Failed</option>
            </select>
          </div>

          <div className="form-group">
            <label>Branch</label>
            <input
              type="text"
              value={editData.branch}
              onChange={(e) => setEditData({ ...editData, branch: e.target.value })}
            />
          </div>

          <div className="form-group">
            <label>Stages</label>
            {(Object.entries(editData.stages) as [keyof Stages, PipelineStage][]).map(([stageName, stageData]) => (
              <div key={stageName} className="stage-edit">
                <span className="stage-name">{stageName.charAt(0).toUpperCase() + stageName.slice(1)}</span>
                <select
                  value={stageData.status}
                  onChange={(e) => updateStage(stageName, { status: e.target.value as StageStatus })}
                >
                  <option value="passed">✓ Passed</option>
                  <option value="failed">✕ Failed</option>
                  <option value="running">⏳ Running</option>
                  <option value="skipped">⊘ Skipped</option>
                </select>
                <div className="duration-input">
                  <input
                    type="number"
                    min="0"
                    value={stageData.duration}
                    onChange={(e) =>
                      updateStage(stageName, { duration: Math.max(0, Number.parseInt(e.target.value, 10) || 0) })
                    }
                  />
                  <span>seconds</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <>
          {!isBlankForJenkins(source, latestRun.number) && (
            <div className="detail-row">
              <span className="label">Run:</span>
              <span className="value">#{latestRun.number}</span>
            </div>
          )}
          {!isBlankForJenkins(source, latestRun.branch) && (
            <div className="detail-row">
              <span className="label">Branch:</span>
              <span className="value">{latestRun.branch}</span>
            </div>
          )}
          <div className="detail-row">
            <span className="label">Status:</span>
            <span className="value">{latestRun.status.charAt(0).toUpperCase() + latestRun.status.slice(1)}</span>
          </div>

          <div className="stages">
            <h4>Stages:</h4>
            {note && <p className="stages-note">{note}</p>}
            {Object.entries(latestRun.stages).map(([stageName, stageData]) => (
              <div key={stageName} className="stage">
                <span className="stage-name">{stageName.charAt(0).toUpperCase() + stageName.slice(1)}</span>
                <span className={`stage-status ${stageData.status}`}>
                  {stageData.status === 'passed' && '✓'}
                  {stageData.status === 'failed' && '✕'}
                  {stageData.status === 'running' && '⏳'}
                  {stageData.status === 'skipped' && '⊘'}
                </span>
                <span className="stage-duration">({formatDuration(stageData.duration)})</span>
              </div>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

/**
 * CommitSection - Display last commit info
 */
function CommitSection({ lastCommit, source }: { lastCommit: LastCommit; source: string }) {
  return (
    <section className="detail-section">
      <h3>Last Commit</h3>
      {!isBlankForJenkins(source, lastCommit.hash) && (
        <div className="detail-row">
          <span className="label">Hash:</span>
          <span className="value monospace">{lastCommit.hash.substring(0, 8)}</span>
        </div>
      )}
      {!isBlankForJenkins(source, lastCommit.message) && (
        <div className="detail-row">
          <span className="label">Message:</span>
          <span className="value">{lastCommit.message}</span>
        </div>
      )}
      {!isBlankForJenkins(source, lastCommit.author) && (
        <div className="detail-row">
          <span className="label">Author:</span>
          <span className="value">{lastCommit.author}</span>
        </div>
      )}
      {lastCommit.url && (
        <div className="detail-row">
          <a href={lastCommit.url} target="_blank" rel="noopener noreferrer">
            View on {sourceLabel(source)}
          </a>
        </div>
      )}
    </section>
  )
}

export default ServiceDetailPanel
