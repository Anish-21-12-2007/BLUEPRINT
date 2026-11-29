import { BrandMark } from '../components/BrandMark'

const shortcutGroups: ReadonlyArray<{
  group: string
  items: ReadonlyArray<readonly [keys: string, action: string]>
}> = [
  {
    group: 'Project & Edit',
    items: [
      ['Ctrl+N', 'New project'],
      ['Ctrl+O', 'Open .blueprint project'],
      ['Ctrl+S', 'Save project'],
      ['Ctrl+Shift+S', 'Save project as'],
      ['Ctrl+Z', 'Undo last command'],
      ['Ctrl+Y / Ctrl+Shift+Z', 'Redo command'],
      ['Ctrl+D', 'Duplicate selected part'],
      ['Delete', 'Remove selected part'],
    ],
  },
  {
    group: 'Tools & 3D Viewport',
    items: [
      ['Q', 'Select mode'],
      ['W', 'Move gizmo'],
      ['E', 'Rotate gizmo'],
      ['C', 'Connect mode'],
      ['F', 'Focus selected component'],
      ['1', 'Isometric view'],
      ['2', 'Top view'],
      ['3', 'Front view'],
      ['4', 'Right view'],
      ['5', 'Toggle Perspective / Ortho'],
      ['? / F1', 'Open About & Shortcuts'],
    ],
  },
]

export function AboutModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  if (!open) return null

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        className="modal about-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="about-title"
      >
        <div className="about-head">
          <div className="about-brand">
            <BrandMark size={32} />
            <div>
              <div className="about-title-row">
                <h3 id="about-title">Blueprint</h3>
                <span className="about-version">v0.1.0</span>
              </div>
              <div className="about-subtitle">
                Deterministic mechanical assembly &amp; spur transmission CAD workspace
              </div>
            </div>
          </div>
          <button type="button" aria-label="Close About dialog" onClick={onClose}>
            ✕
          </button>
        </div>

        <div className="about-note">
          <strong>Offline-first deterministic design:</strong> Procedural 3D geometry, assembly
          validation, the mechanical network solver, local spur-gearbox synthesis, GLB appearance
          imports, and portable <code>.blueprint</code> persistence operate completely offline with
          deterministic units (mm, deg, rpm, N·m, W). Optional external AI providers require
          explicit opt-in consent and proposal approval before any assembly change is applied.
        </div>

        <div className="about-shortcuts">
          {shortcutGroups.map((group) => (
            <div className="about-shortcut-group" key={group.group}>
              <h4>{group.group}</h4>
              <ul>
                {group.items.map(([keys, action]) => (
                  <li key={keys}>
                    <kbd>{keys}</kbd>
                    <span>{action}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
