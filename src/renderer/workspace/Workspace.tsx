import { projectRevision } from '../../core/ai/context'
import { useEffect, useMemo, useState } from 'react'
import { ZodError } from 'zod'
import { gearboxDemo } from '../../projects/assembly'
import { catalog } from '../../core/components/catalog'
import { useModelImport } from './useModelImport'
import { useProjectPersistence, type DemoKind } from './useProjectPersistence'
import {
  editor,
  execute,
  select,
  undo,
  redo,
  type Command,
  type EditorState,
} from '../../editor/commands'
import { solveNetwork, type NetworkAnalysis } from '../../simulation/mechanical/network'
import type { EngineeringProject } from '../../core/schemas/assembly'
import { meshSpacing } from '../../core/connections/assembly'
import { playbackRate } from '../../simulation/mechanical/solve'
import { Inspector } from '../inspector/Inspector'
import { Viewport } from '../viewport/Viewport'
import { componentThumbnailSvg } from '../viewport/thumbnails'
import type { Mode, Space } from '../viewport/scene'
import { Connections } from './Connections'
import { AiPanel, type AiLaunchIntent } from '../ai/AiPanel'
import { applyProposal } from '../../core/ai/proposals'
import { BrandMark } from '../components/BrandMark'
import { AboutModal } from './AboutModal'

const modes: [Mode, string, string][] = [
  ['select', 'Select', 'Q'],
  ['translate', 'Move', 'W'],
  ['rotate', 'Rotate', 'E'],
  ['connect', 'Connect', 'C'],
]

function supportMeta(support: string): {
  label: string
  tone: 'info' | 'ok' | 'drive' | 'muted'
} {
  switch (support) {
    case 'Mesh solver':
      return { label: 'Mesh solver', tone: 'info' }
    case 'Rigid rotation':
      return { label: 'Rigid rotation', tone: 'info' }
    case 'Support fit':
      return { label: 'Support fit', tone: 'ok' }
    case 'Drive solver':
      return { label: 'Drive solver', tone: 'drive' }
    case 'Structural geometry':
      return { label: 'Structural', tone: 'muted' }
    default:
      return { label: support, tone: 'muted' }
  }
}

function outputDirection(rpm: number): string {
  if (rpm > 0) return 'CCW (+)'
  if (rpm < 0) return 'CW (-)'
  return 'Stopped'
}

function Splitter({ side, resize }: { side: 'left' | 'right'; resize: (n: number) => void }) {
  return (
    <div
      className="splitter"
      title={'Resize ' + side + ' panel'}
      onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          resize(
            Math.max(
              170,
              Math.min(
                Math.max(220, window.innerWidth * 0.3),
                side === 'left' ? e.clientX : window.innerWidth - e.clientX,
              ),
            ),
          )
      }}
    />
  )
}

export function Workspace() {
  const [state, setState] = useState(() => editor(gearboxDemo())),
    [mode, setMode] = useState<Mode>('select')
  const [space, setSpace] = useState<Space>('world'),
    [snap, setSnap] = useState(false),
    [query, search] = useState('')
  const [running, play] = useState(false),
    [reset, rewind] = useState(0),
    [focus, setFocus] = useState(0),
    [fit, setFit] = useState(0)
  const [tab, setTab] = useState<'results' | 'connections'>('results'),
    [error, setError] = useState('')
  const [leftOpen, setLeftOpen] = useState(true),
    [rightOpen, setRightOpen] = useState(true),
    [left, setLeft] = useState(224),
    [right, setRight] = useState(260),
    [winWidth, setWinWidth] = useState(() =>
      typeof window !== 'undefined' ? window.innerWidth : 1280,
    )
  const [aiOpen, setAiOpen] = useState(false),
    [aiSettingsView, setAiSettingsView] = useState(false),
    [aiLaunchIntent, setAiLaunchIntent] = useState<AiLaunchIntent | null>(null),
    [aboutOpen, setAboutOpen] = useState(false),
    [proposalPreview, setProposalPreview] = useState<{
      project: EngineeringProject
      analysis: NetworkAnalysis
    } | null>(null)
  const [titleDraft, setTitleDraft] = useState<string | null>(null)
  const { project: p, selection } = state,
    part = p.instances.find((i) => i.id === selection)
  const { busy: importBusy, importModel } = useModelImport(state, apply, setError)
  const {
    fileName,
    dirty,
    projectBusy,
    pending,
    saveProject,
    requestNew,
    requestOpen,
    requestDemo,
    resolvePending,
  } = useProjectPersistence(p, importBusy, replaceProject, setError)
  const anyBusy = importBusy || Boolean(projectBusy)
  const [category, setCategory] = useState('All categories')
  const entries = useMemo(catalog, [])
  const thumbnails = useMemo(
    () =>
      new Map(
        entries.map((d) => [
          d.id,
          'data:image/svg+xml;utf8,' +
            encodeURIComponent(componentThumbnailSvg(d.definitionId, d.properties)),
        ]),
      ),
    [entries],
  )
  const filteredEntries = useMemo(() => {
    const q = query.trim().toLowerCase()
    return entries.filter(
      (d) =>
        (category === 'All categories' || category === d.category) &&
        (!q || [d.name, d.category, d.description, d.support].join(' ').toLowerCase().includes(q)),
    )
  }, [entries, category, query])
  const [rate, setRate] = useState(playbackRate)
  const analysis = useMemo(() => solveNetwork(p), [p]),
    r = analysis.result
  const message =
    analysis.issues.map((i) => i.message).join(' · ') ||
    (analysis.status === 'empty' ? 'Empty assembly' : 'Transmission ready')
  const firstMesh = p.connections.find((c) => c.id === analysis.stages[0]?.connectionId)
  const incident = p.connections.filter(
    (c) => c.driver.instanceId === selection || c.driven.instanceId === selection,
  )
  const issues = analysis.issues
    .filter((i) => i.path === selection || incident.some((c) => c.id === i.path))
    .map((i) => i.message)

  function apply(next: EditorState) {
    play(false)
    rewind((n) => n + 1)
    setProposalPreview(null)
    setState(next)
    setError('')
  }
  function replaceProject(next: EngineeringProject) {
    play(false)
    rewind((n) => n + 1)
    setProposalPreview(null)
    setState(editor(next))
    setTitleDraft(null)
    setError('')
    choose('select')
    setTab('results')
    setFit((n) => n + 1)
  }
  function command(c: Command) {
    try {
      apply(execute(state, c))
    } catch (err) {
      play(false)
      setError(
        err instanceof ZodError
          ? err.issues.map((v) => v.path.join('.') + ' ' + v.message).join(' · ')
          : String(err),
      )
    }
  }
  function choose(m: Mode) {
    setMode(m)
    if (m === 'connect') setTab('connections')
  }
  function openAi(tab: 'assistant' | 'settings') {
    setAiSettingsView(tab === 'settings')
    setAiLaunchIntent({ key: Date.now(), tab })
    setAiOpen(true)
  }
  useEffect(
    () =>
      window.blueprint?.ai?.onMenu?.((action) => {
        if (action === 'designer') openAiDesigner()
        else if (action === 'assistant' || action === 'settings') openAi(action)
      }),
    [],
  )

  function openAiDesigner() {
    setAiLaunchIntent({
      key: Date.now(),
      tab: 'assistant',
      mode: 'design',
      openDesigner: true,
    })
    setAiOpen(true)
  }

  useEffect(() => {
    const onResize = () => setWinWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  const gridTemplateColumns = useMemo(() => {
    const dockedAi = aiOpen && !aiSettingsView
    const aiWidth = dockedAi ? Math.max(302, Math.min(440, Math.round(winWidth * 0.34))) : 0
    const splitterCount = (leftOpen ? 1 : 0) + (rightOpen ? 1 : 0)
    const avail = Math.max(320, winWidth - aiWidth - splitterCount * 4)
    const minCanvas = Math.max(320, Math.round(winWidth * 0.4))
    const maxSideBudget = Math.max(0, avail - minCanvas)
    let effLeft = leftOpen ? Math.max(170, Math.min(left, Math.round(winWidth * 0.28))) : 0
    let effRight = rightOpen ? Math.max(190, Math.min(right, Math.round(winWidth * 0.3))) : 0
    if (effLeft + effRight > maxSideBudget && effLeft + effRight > 0) {
      const scale = maxSideBudget / (effLeft + effRight)
      effLeft = leftOpen ? Math.max(130, Math.floor(effLeft * scale)) : 0
      effRight = rightOpen ? Math.max(145, Math.floor(effRight * scale)) : 0
    }
    const cols: string[] = []
    if (leftOpen) cols.push(`${effLeft}px`, '4px')
    cols.push('minmax(0,1fr)')
    if (rightOpen) cols.push('4px', `${effRight}px`)
    if (dockedAi) cols.push(`${aiWidth}px`)
    return cols.join(' ')
  }, [winWidth, leftOpen, rightOpen, left, right, aiOpen, aiSettingsView])

  useEffect(() => {
    document.title = `${dirty ? '* ' : ''}${p.name} — Blueprint`
  }, [dirty, p.name])

  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (aboutOpen) {
        if (e.key === 'Escape') {
          e.preventDefault()
          setAboutOpen(false)
        }
        return
      }
      if (pending) {
        if (e.key === 'Escape') {
          e.preventDefault()
          void resolvePending('cancel')
        }
        return
      }
      const k = e.key.toLowerCase(),
        ctrl = e.ctrlKey || e.metaKey
      if (ctrl && !e.altKey && k === 'n') {
        e.preventDefault()
        requestNew()
        return
      }
      if (ctrl && !e.altKey && k === 'o') {
        e.preventDefault()
        requestOpen()
        return
      }
      if (ctrl && !e.altKey && k === 's') {
        e.preventDefault()
        void saveProject(e.shiftKey)
        return
      }
      if (
        e.target instanceof HTMLElement &&
        e.target.closest('input,select,textarea,[contenteditable=true]')
      )
        return
      if (!ctrl && !e.altKey && (e.key === '?' || e.key === 'F1')) {
        e.preventDefault()
        setAboutOpen(true)
        return
      }
      if (ctrl && k === 'z') apply(e.shiftKey ? redo(state) : undo(state))
      else if (ctrl && k === 'y') apply(redo(state))
      else if (ctrl && k === 'd' && part) command({ type: 'duplicate', id: part.id })
      else if (!ctrl && k === 'delete' && part) command({ type: 'remove', id: part.id })
      else if (!ctrl && k === 'f') setFocus((n) => n + 1)
      else if (!ctrl && k === 'r')
        setError('Scale is locked. Edit engineering dimensions in the inspector.')
      else if (!ctrl && modes.some((m) => m[2].toLowerCase() === k))
        choose(modes.find((m) => m[2].toLowerCase() === k)![0])
      else return
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  const metrics = [
    ['Gear ratio', r?.ratio, ':1'],
    ['Output speed', r?.outputRpm, 'rpm'],
    ['Output torque', r?.outputTorqueNm, 'N·m'],
    ['Input power', r?.inputPowerW, 'W'],
    ['Output power', r?.outputPowerW, 'W'],
    ['Loss', r?.lossW, 'W'],
  ] as const

  const statusBadge = {
    solved: { label: 'Solved', tone: 'ok' },
    empty: { label: 'Empty', tone: 'muted' },
    invalid: { label: 'Invalid', tone: 'bad' },
    unsupported: { label: 'Unsupported', tone: 'warn' },
  }[analysis.status]

  const maxStageRpm = useMemo(
    () => Math.max(...analysis.stages.map((s) => Math.abs(s.outputRpm)), 1e-9),
    [analysis.stages],
  )
  const maxStageTorque = useMemo(
    () => Math.max(...analysis.stages.map((s) => Math.abs(s.outputTorqueNm)), 1e-9),
    [analysis.stages],
  )

  const statusLabel =
    projectBusy === 'opening'
      ? 'Opening…'
      : projectBusy === 'saving'
        ? 'Saving…'
        : fileName
          ? dirty
            ? `${fileName} · Unsaved`
            : `${fileName} · Saved`
          : dirty
            ? 'Unsaved project · Modified'
            : 'Unsaved project'

  return (
    <div className="workspace">
      <header>
        <div className="brand">
          <BrandMark size={20} className="brand-mark" />
          <span>Blueprint</span>
        </div>
        <span className="separator">/</span>
        <input
          className="project-title"
          aria-label="Workspace project name"
          title="Rename project"
          value={titleDraft ?? p.name}
          onChange={(e) => setTitleDraft(e.target.value)}
          onBlur={(e) => {
            if (titleDraft !== null && titleDraft !== p.name) {
              command({ type: 'projectName', name: e.currentTarget.value })
            }
            setTitleDraft(null)
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.currentTarget.blur()
            if (e.key === 'Escape') {
              setTitleDraft(null)
              e.preventDefault()
            }
          }}
        />
        <span className={'file-status' + (dirty ? ' dirty' : '')} title={statusLabel}>
          <b className={dirty ? 'bad' : 'ok'}>●</b>
          <span className="file-status-label">{statusLabel}</span>
        </span>
        <button disabled={anyBusy} onClick={requestNew} title="New project (Ctrl+N)">
          New project
        </button>
        <button disabled={anyBusy} onClick={requestOpen} title="Open project (Ctrl+O)">
          Open…
        </button>
        <button
          disabled={anyBusy}
          onClick={() => void saveProject(false)}
          title="Save project (Ctrl+S)"
        >
          Save
        </button>
        <button
          disabled={anyBusy}
          onClick={() => void saveProject(true)}
          title="Save project as… (Ctrl+Shift+S)"
        >
          Save As…
        </button>
        <select
          aria-label="Open demonstration"
          disabled={anyBusy}
          value=""
          onChange={(e) => requestDemo(e.target.value as DemoKind)}
        >
          <option value="" disabled>
            Open demo…
          </option>
          <option value="pair">Spur gear pair</option>
          <option value="idler">Three-gear idler</option>
          <option value="compound">Compound gearbox</option>
        </select>
        <div className="transport">
          <select
            aria-label="Playback speed"
            value={rate}
            onChange={(e) => setRate(Number(e.target.value))}
          >
            {[0.01, 0.025, 0.1, 1].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
          <button className="primary" disabled={!r} onClick={() => play(!running)}>
            {running ? 'Ⅱ Pause' : '▶ Start'}
          </button>
          <button
            onClick={() => {
              play(false)
              rewind((n) => n + 1)
            }}
          >
            Reset
          </button>
        </div>
      </header>
      <nav className="toolbar">
        <button
          disabled={!state.past.length}
          onClick={() => apply(undo(state))}
          title="Undo (Ctrl+Z)"
        >
          Undo
        </button>
        <button
          disabled={!state.future.length}
          onClick={() => apply(redo(state))}
          title="Redo (Ctrl+Y)"
        >
          Redo
        </button>
        <i />
        {modes.map(([m, label, k]) => (
          <button
            key={m}
            aria-pressed={mode === m}
            onClick={() => choose(m)}
            title={label + ' (' + k + ')'}
          >
            {label}
          </button>
        ))}
        <button disabled title="Scale is locked to engineering dimensions">
          Scale
        </button>
        <i />
        <select
          aria-label="Transform space"
          value={space}
          onChange={(e) => setSpace(e.target.value as Space)}
        >
          <option value="world">World</option>
          <option value="local">Local</option>
        </select>
        <label title="Snap movement to 1 mm and rotation to 5°">
          <input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap
        </label>
        <button
          disabled={!part?.visible}
          onClick={() => setFocus((n) => n + 1)}
          title="Focus selected (F)"
        >
          Focus
        </button>
        <i />
        <button
          type="button"
          aria-pressed={leftOpen}
          onClick={() => setLeftOpen((v) => !v)}
          title="Toggle Assembly & Component library panel"
        >
          Library
        </button>
        <button
          type="button"
          aria-pressed={rightOpen}
          onClick={() => setRightOpen((v) => !v)}
          title="Toggle Inspector panel"
        >
          Inspector
        </button>
        <button
          className="ai-toggle"
          aria-pressed={aiOpen}
          onClick={() => openAi('assistant')}
          title="Open AI Assistant (Ctrl+Shift+A)"
        >
          <span aria-hidden="true">✦</span> AI Assistant
        </button>
        <button title="Configure AI providers" onClick={() => openAi('settings')}>
          AI Providers
        </button>
        <div className="toolbar-right">
          <button
            type="button"
            className="about-btn"
            aria-label="About Blueprint and shortcuts"
            title="About Blueprint v0.1.0 & Keyboard Shortcuts (? / F1)"
            onClick={() => setAboutOpen(true)}
          >
            v0.1.0 · ?
          </button>
        </div>
      </nav>
      <div className="columns" style={{ gridTemplateColumns }}>
        {leftOpen && (
          <aside className="tree">
            <h2>
              Assembly <small>{p.instances.length}</small>
            </h2>
            <div className="parts">
              {p.instances.map((i) => (
                <div className="treerow" key={i.id}>
                  <button
                    className={'node ' + (selection === i.id ? 'active' : '')}
                    onClick={() => setState(select(state, i.id))}
                    onDoubleClick={() => setFocus((n) => n + 1)}
                  >
                    <span>◇</span>
                    {i.name}
                  </button>
                  <button
                    aria-label={(i.visible ? 'Hide ' : 'Show ') + i.name}
                    title={i.visible ? 'Hide component' : 'Show component'}
                    onClick={() => command({ type: 'visibility', id: i.id })}
                  >
                    {i.visible ? '◉' : '○'}
                  </button>
                </div>
              ))}
              {!p.instances.length && (
                <p className="muted">No components yet. Add a part below or pick a starter.</p>
              )}
            </div>
            <div className="treeactions">
              <button
                disabled={!part}
                onClick={() => part && command({ type: 'duplicate', id: part.id })}
                title="Duplicate (Ctrl+D)"
              >
                Duplicate
              </button>
              <button
                disabled={!part}
                onClick={() => part && command({ type: 'remove', id: part.id })}
                title="Remove (Delete)"
              >
                Remove
              </button>
            </div>
            <div className="library">
              <h2>Component library</h2>
              <button
                className="import-model"
                disabled={anyBusy}
                onClick={() => void importModel()}
              >
                {importBusy ? 'Importing…' : 'Import GLB…'}
              </button>
              <select
                aria-label="Library category"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              >
                {['All categories', ...new Set(entries.map((d) => d.category))].map((s) => (
                  <option key={s}>{s}</option>
                ))}
              </select>
              <input
                aria-label="Search library"
                placeholder="Search components…"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              {filteredEntries.map((d) => {
                const pill = supportMeta(d.support)
                return (
                  <button
                    key={d.id}
                    className="lib-item"
                    aria-label={'Add ' + d.name}
                    title={d.description + ' · ' + d.support}
                    onClick={() =>
                      command({ type: 'add', definitionId: d.definitionId, presetId: d.id })
                    }
                  >
                    <img
                      className="lib-thumb"
                      src={thumbnails.get(d.id)}
                      alt=""
                      width={34}
                      height={34}
                    />
                    <span className="lib-meta">
                      <span className="lib-name">{d.name}</span>
                      <span className={'support-pill ' + pill.tone}>{pill.label}</span>
                    </span>
                    <b>＋</b>
                  </button>
                )
              })}
              {!filteredEntries.length && (
                <div className="lib-empty">
                  <p className="muted">
                    No components match {query.trim() ? `"${query.trim()}"` : category}.
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      search('')
                      setCategory('All categories')
                    }}
                  >
                    Reset filter
                  </button>
                </div>
              )}
            </div>
          </aside>
        )}
        {leftOpen && <Splitter side="left" resize={setLeft} />}
        <Viewport
          project={proposalPreview?.project ?? p}
          result={proposalPreview?.analysis ?? analysis}
          rate={rate}
          selection={selection}
          select={(id) => setState(select(state, id))}
          transform={(id, pose) => command({ type: 'pose', id, pose })}
          previewMode={Boolean(proposalPreview)}
          {...{ mode, space, snap, running, reset, focus, fit }}
        />
        {rightOpen && <Splitter side="right" resize={setRight} />}
        {rightOpen && (
          <Inspector
            busy={anyBusy}
            importAppearance={(id) => void importModel(id)}
            project={p}
            part={part}
            command={command}
            issues={issues}
            motion={analysis.components.find((c) => c.instanceId === selection)}
          />
        )}
        {aiOpen && (
          <AiPanel
            project={p}
            analysis={analysis}
            selection={selection}
            previewActive={Boolean(proposalPreview)}
            launchIntent={aiLaunchIntent}
            onSettingsView={setAiSettingsView}
            onPreviewProject={setProposalPreview}
            onApplyProposal={(proposal) => {
              try {
                setProposalPreview(null)
                const next = applyProposal(state, proposal)
                apply(next)
                setFit((n) => n + 1)
                return projectRevision(next.project)
              } catch (err) {
                setError(err instanceof Error ? err.message : String(err))
                return null
              }
            }}
            onClose={() => {
              setProposalPreview(null)
              setAiLaunchIntent(null)
              setAiOpen(false)
            }}
          />
        )}
      </div>
      <section className="results">
        <div className="tabs">
          <button
            aria-pressed={tab === 'results'}
            onClick={() => {
              setTab('results')
              if (mode === 'connect') choose('select')
            }}
          >
            Analysis
          </button>
          <button aria-pressed={tab === 'connections'} onClick={() => choose('connect')}>
            Connections · {p.connections.length}
          </button>
          <span className={'status-pill ' + statusBadge.tone}>{statusBadge.label}</span>
          {r && firstMesh && (
            <small>
              {analysis.stages.length} mesh stage(s) · First centres {meshSpacing(p, firstMesh)} mm
              · Efficiency {Number((100 * r.efficiency).toFixed(3))}%
            </small>
          )}
        </div>
        {tab === 'results' ? (
          r ? (
            <>
              <div className="metrics">
                {metrics.map(([label, n, unit]) => (
                  <div key={label}>
                    <label>{label}</label>
                    <strong>
                      {Number(n!.toFixed(6))} <small>{unit}</small>
                    </strong>
                    {label === 'Output speed' && (
                      <span className="dir-pill">{outputDirection(r.outputRpm)}</span>
                    )}
                  </div>
                ))}
              </div>
              {analysis.stages.length > 0 && (
                <div className="stage-list">
                  {analysis.stages.map((s, i) => {
                    const rpmPct = Math.min(100, (Math.abs(s.outputRpm) / maxStageRpm) * 100)
                    const torquePct = Math.min(
                      100,
                      (Math.abs(s.outputTorqueNm) / maxStageTorque) * 100,
                    )
                    return (
                      <div className="stage-item" key={s.connectionId}>
                        <div className="stage-head">
                          {i + 1}. {p.instances.find((v) => v.id === s.toId)?.name} ·{' '}
                          {Number(s.ratio.toFixed(3))}:1 · {Number(s.outputRpm.toFixed(3))} rpm (
                          {outputDirection(s.outputRpm)}) · {Number(s.outputTorqueNm.toFixed(3))}{' '}
                          N·m
                        </div>
                        <div className="stage-bars" aria-hidden="true">
                          <span
                            className="stage-bar-track"
                            title={`Speed: ${Number(s.outputRpm.toFixed(3))} rpm`}
                          >
                            <i className="stage-bar-speed" style={{ width: `${rpmPct}%` }} />
                          </span>
                          <span
                            className="stage-bar-track"
                            title={`Torque: ${Number(s.outputTorqueNm.toFixed(3))} N·m`}
                          >
                            <i className="stage-bar-torque" style={{ width: `${torquePct}%` }} />
                          </span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          ) : !p.instances.length ? (
            <div className="onboarding-card">
              <div className="onboarding-copy">
                <strong>Empty assembly</strong>
                <span>
                  Add a component, open a project, load a demonstration, or synthesize a spur
                  gearbox.
                </span>
              </div>
              <div className="onboarding-actions">
                <button
                  type="button"
                  onClick={() =>
                    command({ type: 'add', definitionId: 'spur.v1', presetId: 'spur.v1' })
                  }
                >
                  Add Spur gear
                </button>
                <button type="button" disabled={anyBusy} onClick={requestOpen}>
                  Open project…
                </button>
                <button type="button" disabled={anyBusy} onClick={() => requestDemo('pair')}>
                  Spur gear pair
                </button>
                <button type="button" disabled={anyBusy} onClick={() => requestDemo('compound')}>
                  Compound gearbox
                </button>
                <button type="button" onClick={openAiDesigner}>
                  AI Designer
                </button>
              </div>
            </div>
          ) : (
            <p className="analysis">{message}</p>
          )
        ) : (
          <Connections key={p.id} p={p} command={command} />
        )}
      </section>
      <footer aria-live="polite">
        <b className={error ? 'bad' : 'ok'}>●</b>
        {error ||
          (projectBusy === 'opening'
            ? 'Opening project…'
            : projectBusy === 'saving'
              ? 'Saving project…'
              : running
                ? 'Playback running'
                : message)}
        <em>
          {p.instances.length} components · {p.connections.length} connections
        </em>
      </footer>
      <AboutModal open={aboutOpen} onClose={() => setAboutOpen(false)} />
      {pending && (
        <div className="modal-backdrop" role="presentation">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="unsaved-title">
            <h3 id="unsaved-title">Unsaved changes</h3>
            <p>
              Save changes to <strong>{p.name}</strong> before{' '}
              {pending.kind === 'close'
                ? 'closing Blueprint'
                : pending.kind === 'open'
                  ? 'opening another project'
                  : pending.kind === 'demo'
                    ? 'switching demonstrations'
                    : 'starting a new project'}
              ?
            </p>
            <div className="modal-actions">
              <button
                className="primary"
                disabled={anyBusy}
                onClick={() => void resolvePending('save')}
              >
                Save
              </button>
              <button disabled={anyBusy} onClick={() => void resolvePending('discard')}>
                Discard
              </button>
              <button disabled={anyBusy} onClick={() => void resolvePending('cancel')}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
