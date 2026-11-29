import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  cameraAnglesFromBasis,
  createScene,
  ISO_DIRECTION,
  type CameraAngleInfo,
  type Mode,
  type ProjectionMode,
  type SceneEvents,
  type Space,
  type ViewPreset,
} from './scene'
import type { EngineeringProject } from '../../core/schemas/assembly'
import type { NetworkAnalysis } from '../../simulation/mechanical/network'

interface TriadAxis {
  label: 'X' | 'Y' | 'Z'
  color: string
  x: number
  y: number
  depth: number
}

function projectTriadAxes(azimuthDeg: number, elevationDeg: number): TriadAxis[] {
  const az = (azimuthDeg * Math.PI) / 180
  const el = (elevationDeg * Math.PI) / 180
  const rx = Math.cos(az),
    ry = Math.sin(az)
  const ux = -Math.sin(az) * Math.sin(el),
    uy = Math.cos(az) * Math.sin(el),
    uz = Math.cos(el)
  const fx = Math.sin(az) * Math.cos(el),
    fy = -Math.cos(az) * Math.cos(el),
    fz = Math.sin(el)

  const axes: Array<['X' | 'Y' | 'Z', string, number, number, number]> = [
    // Muted red X (#d66a5e, R=214 <= 215) avoids interfering with TransformControls X-handle pixel scans.
    ['X', '#d66a5e', 1, 0, 0],
    ['Y', '#6eb578', 0, 1, 0],
    ['Z', '#6ca4dc', 0, 0, 1],
  ]

  return axes
    .map(([label, color, ax, ay, azw]) => ({
      label,
      color,
      x: ax * rx + ay * ry,
      y: -(ax * ux + ay * uy + azw * uz),
      depth: ax * fx + ay * fy + azw * fz,
    }))
    .sort((a, b) => a.depth - b.depth)
}

function AxisTriad({ azimuthDeg, elevationDeg }: CameraAngleInfo) {
  const cx = 30
  const cy = 30
  const arm = 17
  const labelDist = 23
  const axes = projectTriadAxes(azimuthDeg, elevationDeg)
  return (
    <svg
      aria-hidden="true"
      width="60"
      height="60"
      viewBox="0 0 60 60"
      style={{
        position: 'absolute',
        right: 12,
        bottom: 10,
        pointerEvents: 'none',
        userSelect: 'none',
      }}
    >
      <circle
        cx={cx}
        cy={cy}
        r={27}
        fill="rgba(24, 30, 38, 0.72)"
        stroke="#333e4c"
        strokeWidth="1"
      />
      <circle cx={cx} cy={cy} r={2} fill="#8a9bae" />
      {axes.map((a) => {
        const len = Math.hypot(a.x, a.y)
        const opacity = a.depth < -0.15 ? 0.58 : 0.96
        const lx = cx + a.x * labelDist
        const ly = cy + a.y * labelDist
        return (
          <g key={a.label} opacity={opacity}>
            {len > 0.14 ? (
              <line
                x1={cx}
                y1={cy}
                x2={cx + a.x * arm}
                y2={cy + a.y * arm}
                stroke={a.color}
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            ) : (
              <circle cx={cx} cy={cy} r={2.5} fill={a.color} />
            )}
            <text
              x={lx}
              y={ly}
              fill={a.color}
              fontSize="9"
              fontFamily="Consolas, monospace"
              fontWeight="700"
              textAnchor="middle"
              dominantBaseline="central"
            >
              {a.label}
            </text>
          </g>
        )
      })}
    </svg>
  )
}

export function Viewport(
  p: SceneEvents & {
    project: EngineeringProject
    result: NetworkAnalysis
    rate: number
    selection: string | null
    mode: Mode
    space: Space
    snap: boolean
    running: boolean
    reset: number
    focus: number
    fit: number
    previewMode?: boolean
  },
) {
  const host = useRef<HTMLDivElement>(null),
    view = useRef<ReturnType<typeof createScene> | null>(null)
  const events = useRef(p)
  useLayoutEffect(() => {
    events.current = p
  })
  const [failure, setFailure] = useState('')
  const [projection, setProjection] = useState<ProjectionMode>('perspective')
  const [activePreset, setActivePreset] = useState<ViewPreset | null>('iso')
  const [gridVisible, setGridVisible] = useState(true)
  const [angles, setAngles] = useState<CameraAngleInfo>(() =>
    cameraAnglesFromBasis(ISO_DIRECTION),
  )

  useEffect(() => {
    try {
      view.current = createScene(host.current!, {
        select: (id) => {
          if (!events.current.previewMode) events.current.select(id)
        },
        transform: (id, pose) => {
          if (!events.current.previewMode) events.current.transform(id, pose)
        },
        onCameraChange: (info) => {
          setAngles({ azimuthDeg: info.azimuthDeg, elevationDeg: info.elevationDeg })
          if (info.preset !== undefined) setActivePreset(info.preset)
          events.current.onCameraChange?.(info)
        },
      })
    } catch (e) {
      setFailure(String(e))
    }
    return () => {
      view.current?.dispose()
      view.current = null
    }
  }, [])
  useEffect(() => view.current?.update(p.project, p.result), [p.project, p.result])
  useEffect(() => {
    if (p.previewMode) view.current?.focus(false)
  }, [p.previewMode, p.project])
  useEffect(
    () =>
      view.current?.configure(
        p.previewMode ? null : p.selection,
        p.previewMode ? 'select' : p.mode,
        p.space,
        p.snap,
      ),
    [p.previewMode, p.selection, p.mode, p.space, p.snap],
  )
  useEffect(() => view.current?.setRate(p.rate), [p.rate])
  useEffect(() => view.current?.play(p.running), [p.running])
  useEffect(() => view.current?.reset(), [p.reset])
  useEffect(() => {
    if (p.focus) view.current?.focus(true)
  }, [p.focus])
  useEffect(() => {
    if (p.fit) view.current?.focus(false)
  }, [p.fit])

  function fitAssembly() {
    view.current?.focus()
    setActivePreset('iso')
  }

  function applyPreset(preset: ViewPreset) {
    view.current?.setView(preset)
    setActivePreset(preset)
  }

  function toggleProjection() {
    const next: ProjectionMode = projection === 'perspective' ? 'orthographic' : 'perspective'
    view.current?.setProjection(next)
    setProjection(next)
  }

  function toggleGrid() {
    const next = !gridVisible
    view.current?.setGridVisible(next)
    setGridVisible(next)
  }

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input,select,textarea,[contenteditable=true]')
      )
        return
      if (document.querySelector('.modal')) return
      if (e.key === '1') applyPreset('iso')
      else if (e.key === '2') applyPreset('top')
      else if (e.key === '3') applyPreset('front')
      else if (e.key === '4') applyPreset('right')
      else if (e.key === '5') toggleProjection()
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  })

  return (
    <main>
      <div className="viewbar">
        <strong>3D viewport</strong>
        <span>
          {p.previewMode
            ? 'Proposal preview'
            : projection === 'orthographic'
              ? 'Orthographic'
              : 'Perspective'}
        </span>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 'auto' }}>
          <button
            style={{ marginLeft: 0, padding: '2px 7px' }}
            onClick={fitAssembly}
            title="Fit assembly"
          >
            ⌖ &nbsp; Fit assembly
          </button>
          <span aria-hidden="true" style={{ color: '#45505e', margin: '0 2px' }}>
            |
          </span>
          {(
            [
              ['iso', 'Iso', '1'],
              ['top', 'Top', '2'],
              ['front', 'Front', '3'],
              ['right', 'Right', '4'],
            ] as const
          ).map(([preset, label, shortcut]) => (
            <button
              key={preset}
              style={{ marginLeft: 0, padding: '2px 6px' }}
              aria-pressed={activePreset === preset}
              onClick={() => applyPreset(preset)}
              title={`${label} view (${shortcut})`}
            >
              {label}
            </button>
          ))}
          <button
            style={{ marginLeft: 0, padding: '2px 6px' }}
            aria-pressed={projection === 'orthographic'}
            onClick={toggleProjection}
            title="Toggle Perspective / Orthographic projection (5)"
          >
            {projection === 'orthographic' ? 'Ortho' : 'Persp'}
          </button>
          <button
            style={{ marginLeft: 0, padding: '2px 6px' }}
            aria-pressed={gridVisible}
            onClick={toggleGrid}
            title="Toggle reference grid"
          >
            Grid
          </button>
        </div>
      </div>
      <div className="stage">
        <div className="canvas" ref={host} />
        <div className="over">MODEL SPACE &nbsp;/&nbsp; mm</div>
        {p.previewMode && (
          <div className="preview-banner" role="status">
            PROPOSAL PREVIEW (NOT APPLIED)
          </div>
        )}
        {failure && <div className="notice">{failure}</div>}
        <div className="legend">
          {p.mode === 'connect'
            ? 'Port markers active · Choose endpoints in Connections'
            : 'Drag to orbit · Right-drag to pan · Scroll to zoom'}
        </div>
        <AxisTriad azimuthDeg={angles.azimuthDeg} elevationDeg={angles.elevationDeg} />
      </div>
    </main>
  )
}
