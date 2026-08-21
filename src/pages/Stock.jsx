import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import CentralStock from './CentralStock'
import Allot from './Allot'

// ============================================================================
// Stock (admin) — single home for the two halves of central inventory:
//   • Stock:   create / edit production stock entries with their shelf-life clock.
//   • Assign:  hand non-expired central units to a sales agent.
// Internal tab ids ('batches','allot') and URL param `?tab=allot` are kept
// as-is for URL backward compatibility; only display labels changed.
// ============================================================================

const TABS = [
  { id: 'batches', label: 'Stock' },
  { id: 'allot', label: 'Assign' },
]

export default function Stock() {
  const [params] = useSearchParams()
  const initial = params.get('tab') === 'allot' ? 'allot' : 'batches'
  const [tab, setTab] = useState(initial)

  return (
    <div className="dashboard-page">
      <div className="dashboard-page-header">
        <div className="min-w-0">
          <h1 className="dashboard-title">Stock</h1>
          <p className="dashboard-subtitle hidden truncate sm:block">
            Manage production stock and assign central units to your agents.
          </p>
        </div>
      </div>

      <div className="mb-6 flex gap-2">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={`rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${
              tab === t.id ? 'bg-emerald-600 text-[#fbf3d4]' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'batches' ? <CentralStock embedded /> : <Allot embedded />}
    </div>
  )
}
