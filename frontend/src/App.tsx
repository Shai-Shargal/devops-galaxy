import { useState, FC } from 'react'
import Galaxy from './components/Galaxy'
import Services from './components/Services/Services'
import AddServiceModal from './components/AddServiceModal'
import RefreshIndicator from './components/RefreshIndicator'
import { useServices, useServiceStats } from './hooks/useServices'
import { useOverdueServices } from './hooks/useOverdueServices'
import type { NewServiceInput } from './types'
import { SPIRAL_CONFIG } from './config'
import './App.css'

/**
 * App - Main application component
 *
 * Manages:
 * - Global service state (via useServices hook)
 * - Add service modal state
 * - Service stats calculation
 * - Main layout and header/footer
 */
const App: FC = () => {
  const {
    services,
    loading,
    error,
    readOnly,
    refreshError,
    hiddenServices,
    freshness,
    addService,
    selectedService,
    selectService,
    clearSelection,
    updateService,
    getDependencies,
    getDependents
  } = useServices()
  const stats = useServiceStats(services)
  const overdueIds = useOverdueServices(freshness)
  // The backend has not finished its first refresh: no planet has a status yet, which is not the same as "unknown"
  const warmingUp = freshness?.warmingUp === true
  const atServiceLimit = services.length >= SPIRAL_CONFIG.MAX_SERVICES
  const [isAddServiceModalOpen, setIsAddServiceModalOpen] = useState<boolean>(false)

  /**
   * Handle adding a new service from the modal
   */
  const handleAddService = async (newService: NewServiceInput): Promise<void> => {
    // Rejects on failure; the modal stays open and shows the error
    await addService(newService)
    setIsAddServiceModalOpen(false)
  }

  return (
    <div className="app">
      <header className="header">
        <div className="header-content">
          <div className="header-title">
            <h1>DevOps Galaxy</h1>
            <RefreshIndicator freshness={freshness} />
            <p>Interactive DevOps Pipeline Visualization</p>
          </div>

          {!loading && !error && (
            <>
              <div className="header-stats">
                <div className="stat-item green">
                  <span className="stat-count">{warmingUp ? '–' : stats.healthy}</span>
                  <span className="stat-label">Healthy</span>
                </div>
                <div className="stat-item orange">
                  <span className="stat-count">{warmingUp ? '–' : stats.running}</span>
                  <span className="stat-label">Running</span>
                </div>
                <div className="stat-item red">
                  <span className="stat-count">{warmingUp ? '–' : stats.failed}</span>
                  <span className="stat-label">Failed</span>
                </div>
                {!warmingUp && stats.unknown > 0 && (
                  <div className="stat-item unknown">
                    <span className="stat-count">{stats.unknown}</span>
                    <span className="stat-label">Unknown</span>
                  </div>
                )}
                <div className="stat-item">
                  <span className="stat-count">{stats.total}</span>
                  <span className="stat-label">Total</span>
                </div>
              </div>

              {!readOnly && (
                <button
                  className="btn-add-service"
                  onClick={() => setIsAddServiceModalOpen(true)}
                  disabled={atServiceLimit}
                  title={
                    atServiceLimit
                      ? `Service limit reached (${SPIRAL_CONFIG.MAX_SERVICES}): remove one to add another`
                      : 'Create a new mock service'
                  }
                >
                  + Add Service
                </button>
              )}
            </>
          )}
        </div>
      </header>

      <main className="main">
        <Galaxy />
        {(hiddenServices > 0 || refreshError) && (
          <div className="status-stack">
            {hiddenServices > 0 && (
              <div className="limit-notice" role="status">
                Showing the first {SPIRAL_CONFIG.MAX_SERVICES} of {SPIRAL_CONFIG.MAX_SERVICES + hiddenServices} services:
                the galaxy has room for {SPIRAL_CONFIG.MAX_SERVICES}.
              </div>
            )}
            {refreshError && (
              <div className="refresh-banner" role="alert">
                Live data unavailable, showing the last known state. {refreshError}
              </div>
            )}
          </div>
        )}
        {!loading && !error && (
          <Services
            services={services}
            selectedService={selectedService}
            readOnly={readOnly}
            overdueIds={overdueIds}
            warmingUp={warmingUp}
            selectService={selectService}
            clearSelection={clearSelection}
            updateService={updateService}
            getDependencies={getDependencies}
            getDependents={getDependents}
          />
        )}
        {loading && <div className="loading">Loading services...</div>}
        {error && <div className="error">Error loading services: {error}</div>}
      </main>

      <footer className="footer"></footer>

      <AddServiceModal
        isOpen={isAddServiceModalOpen}
        onClose={() => setIsAddServiceModalOpen(false)}
        onAddService={handleAddService}
      />
    </div>
  )
}

export default App
