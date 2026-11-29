import { useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { sessionModel } from '../viewport/importedGeometry'
import {
  acceptsAppearance,
  Instance,
  Pose,
  VisualAlignment,
  type EngineeringProject,
} from '../../core/schemas/assembly'
import { SimulationInput } from '../../core/schemas/model'
import { library, type Definition } from '../../core/components/registry'
import { dimensions } from '../../core/components/spur'
import type { Command } from '../../editor/commands'
import type { ComponentMotion } from '../../simulation/mechanical/network'

type BadgeTone = 'ok' | 'warn' | 'info' | 'muted'

const badgeStyles: Record<BadgeTone, { background: string; border: string; color: string }> = {
  ok: { background: '#1e332a', border: '1px solid #3c6954', color: '#9dcbb7' },
  warn: { background: '#36291d', border: '1px solid #6b543a', color: '#f2ba83' },
  info: { background: '#223344', border: '1px solid #4a657c', color: '#badcff' },
  muted: { background: '#1a2027', border: '1px solid #35404b', color: '#a5b1be' },
}

function Badge({ label, tone = 'muted' }: { label: string; tone?: BadgeTone }) {
  const s = badgeStyles[tone]
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        padding: '1px 6px',
        borderRadius: 3,
        fontSize: 10,
        fontFamily: 'Consolas, monospace',
        whiteSpace: 'nowrap',
        ...s,
      }}
    >
      {label}
    </span>
  )
}

function simulationSupport(d: Definition): { label: string; tone: BadgeTone } {
  switch (d.simulation) {
    case 'gear-pair':
      return { label: 'Mesh solver', tone: 'info' }
    case 'rigid':
      return { label: 'Rigid rotation', tone: 'info' }
    case 'support':
      return { label: 'Support fit', tone: 'ok' }
    case 'prescribed':
      return { label: 'Drive solver', tone: 'info' }
    case 'metadata':
      return ['plate', 'bracket', 'block', 'housing'].includes(d.geometry)
        ? { label: 'Structural geometry', tone: 'muted' }
        : { label: 'Visual only', tone: 'muted' }
  }
}

function directionHint(rpm: number): string {
  if (rpm > 0) return 'CCW (+)'
  if (rpm < 0) return 'CW (-)'
  return 'Stopped (0)'
}

function Section({
  title,
  defaultOpen = true,
  badge,
  children,
}: {
  title: string
  defaultOpen?: boolean
  badge?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 6,
          marginBottom: open ? 7 : 0,
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
          <h4 style={{ margin: 0 }}>{title}</h4>
          {badge}
        </div>
        <button
          type="button"
          aria-expanded={open}
          aria-label={'Toggle ' + title}
          onClick={() => setOpen((v) => !v)}
          style={{
            background: 'transparent',
            border: '1px solid #39434e',
            borderRadius: 2,
            padding: '1px 5px',
            fontSize: 10,
            lineHeight: 1.2,
            color: '#9aacbf',
          }}
        >
          {open ? '▾' : '▸'}
        </button>
      </div>
      {open && children}
    </section>
  )
}

function Field({
  label,
  value,
  unit = '',
  error,
  hasError,
  onClearError,
  commit,
}: {
  label: string
  value: number | string
  unit?: string
  error?: string
  hasError?: boolean
  onClearError?: () => void
  commit: (text: string) => void
}) {
  const [draft, setDraft] = useState<string | null>(null)
  const invalid = Boolean(error || hasError)
  return (
    <div>
      <label className="field">
        <span>{label}</span>
        <span
          className="entry"
          style={invalid ? { borderColor: '#b56e45' } : undefined}
        >
          <input
            aria-label={label}
            aria-invalid={invalid || undefined}
            type={typeof value === 'number' ? 'number' : 'text'}
            step="any"
            value={draft ?? value}
            onChange={(e) => {
              setDraft(e.target.value)
              onClearError?.()
            }}
            onBlur={(e) => {
              if (draft !== null && draft !== String(value)) commit(e.currentTarget.value)
              setDraft(null)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
              if (e.key === 'Escape') {
                setDraft(null)
                onClearError?.()
                e.preventDefault()
              }
            }}
          />
          {unit && <small>{unit}</small>}
        </span>
      </label>
      {error && (
        <div
          className="warning"
          role="alert"
          style={{ margin: '2px 0 4px', fontSize: 10, textAlign: 'right' }}
        >
          {error}
        </div>
      )}
    </div>
  )
}

function setFieldError(
  setter: Dispatch<SetStateAction<Record<string, string>>>,
  key: string,
  message: string | null,
) {
  setter((prev) => {
    if (message === null) {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    }
    return { ...prev, [key]: message }
  })
}

function AxisErrorList({ errors, prefix }: { errors: Record<string, string>; prefix: string }) {
  return (
    <>
      {['X', 'Y', 'Z'].map((axis) => {
        const msg = errors[`${prefix}.${axis}`]
        return msg ? (
          <div key={axis} className="warning" role="alert" style={{ margin: '3px 0 0', fontSize: 10 }}>
            {msg}
          </div>
        ) : null
      })}
    </>
  )
}

function PartInspector({
  motion,
  importAppearance,
  busy,
  project,
  part,
  command,
  issues,
}: {
  importAppearance: (id: string) => void
  busy: boolean
  project: EngineeringProject
  part: Instance
  command: (c: Command) => void
  motion?: ComponentMotion
  issues: string[]
}) {
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const d = library.get(part.definitionId)
  const support = simulationSupport(d)
  const number = (s: string) => (s.trim() ? Number(s) : NaN)
  const asset = project.assets.find((a) => a.assetId === part.visualAssetId)
  const alignment: VisualAlignment = part.visualAlignment ?? {
    scale: 1,
    rotation: [0, 0, 0],
    offsetMm: [0, 0, 0],
  }
  const setError = (key: string, message: string | null) =>
    setFieldError(setFieldErrors, key, message)

  const gearDims =
    d.geometry === 'spur'
      ? (() => {
          try {
            return dimensions(part.properties as Parameters<typeof dimensions>[0])
          } catch {
            return null
          }
        })()
      : null

  const motionBadge =
    motion?.state === 'support'
      ? { label: 'Stationary support', tone: 'ok' as const }
      : motion?.state === 'rotating'
        ? { label: 'Rotating', tone: 'info' as const }
        : { label: 'Unsimulated', tone: 'muted' as const }

  return (
    <div>
      <section>
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
          }}
        >
          <div className="eyebrow">{d.name.toUpperCase()}</div>
          <Badge label={support.label} tone={support.tone} />
        </div>
        <h3>{part.name}</h3>
        <Field
          label="Name"
          value={part.name}
          error={fieldErrors.name}
          onClearError={() => setError('name', null)}
          commit={(name) => {
            const parsed = Instance.shape.name.safeParse(name)
            setError('name', parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid name'))
            command({ type: 'rename', id: part.id, name })
          }}
        />
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 6,
            flexWrap: 'wrap',
            marginTop: 4,
          }}
        >
          <code>{d.id}</code>
          {part.definitionId === 'imported.v1' && (
            <Badge label="Visual only · no engineering ports" tone="warn" />
          )}
        </div>
      </section>

      <Section title="Transform">
        {(['position', 'rotation'] as const).map((key) => (
          <div key={key}>
            <div className="subhead">
              {key === 'position' ? 'Position · mm' : 'Rotation · degrees (Euler XYZ)'}
            </div>
            <div className="axes">
              {['X', 'Y', 'Z'].map((axis, n) => {
                const fieldKey = `${key}.${axis}`
                return (
                  <div key={axis}>
                    <Field
                      label={key + ' ' + axis}
                      value={Number(part.pose[key][n].toFixed(6))}
                      hasError={Boolean(fieldErrors[fieldKey])}
                      onClearError={() => setError(fieldKey, null)}
                      commit={(s) => {
                        const val = number(s)
                        const pose = structuredClone(part.pose)
                        pose[key][n] = val
                        const parsed = Number.isFinite(val) ? Pose.safeParse(pose) : null
                        if (!parsed || !parsed.success) {
                          setError(
                            fieldKey,
                            `${key} ${axis}: ${parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Invalid value') : 'Enter a finite number.'}`,
                          )
                        } else {
                          setError(fieldKey, null)
                        }
                        command({ type: 'pose', id: part.id, pose })
                      }}
                    />
                  </div>
                )
              })}
            </div>
            <AxisErrorList errors={fieldErrors} prefix={key} />
          </div>
        ))}
      </Section>

      {Object.keys(d.fields).length > 0 && (
        <Section
          title={d.simulation === 'prescribed' ? 'Operating parameters' : 'Engineering dimensions'}
        >
          {Object.entries(d.fields).map(([key, [label, unit]]) => (
            <div key={key}>
              <Field
                label={label}
                unit={unit}
                value={part.properties[key]}
                error={fieldErrors[`prop.${key}`]}
                onClearError={() => setError(`prop.${key}`, null)}
                commit={(s) => {
                  const val = number(s)
                  const nextProps = { ...part.properties, [key]: val }
                  const parsed = Number.isFinite(val) ? d.schema.safeParse(nextProps) : null
                  if (!parsed || !parsed.success) {
                    setError(
                      `prop.${key}`,
                      parsed && !parsed.success
                        ? (parsed.error.issues[0]?.message ?? 'Invalid value')
                        : 'Enter a finite number.',
                    )
                  } else {
                    setError(`prop.${key}`, null)
                  }
                  command({
                    type: 'properties',
                    id: part.id,
                    properties: nextProps,
                  })
                }}
              />
              {key === 'speedRpm' && Number.isFinite(part.properties[key]) && (
                <div className="muted" style={{ marginTop: 2, textAlign: 'right' }}>
                  Direction about +Z: <b>{directionHint(part.properties[key])}</b>
                </div>
              )}
            </div>
          ))}
          {d.geometry === 'spur' && (
            <div className="muted">
              {gearDims ? `Pitch Ø ${Number(gearDims.pitchMm.toFixed(3))} mm · ` : ''}
              20° pressure angle · zero profile shift
            </div>
          )}
        </Section>
      )}

      <Section
        title="Functional ports & Simulation results"
        badge={<Badge label={motionBadge.label} tone={motionBadge.tone} />}
      >
        <div className="portlist">
          {d.ports.map((p) => {
            const dia =
              p.diameterKey && Number.isFinite(part.properties[p.diameterKey])
                ? ` · Ø${part.properties[p.diameterKey]} mm`
                : ''
            return (
              <code key={p.id}>
                {p.id} · {p.kind}
                {dia}
              </code>
            )
          })}
          {!d.ports.length &&
            (part.definitionId === 'imported.v1'
              ? 'Visual only · no engineering ports'
              : 'No functional ports')}
        </div>
        <p className="muted">
          {motion?.state === 'support'
            ? 'Structural support · stationary'
            : motion?.state === 'rotating'
              ? 'Rotational analysis · active transmission'
              : 'Unsimulated · excluded from active drive path'}
        </p>
        {motion?.ports.length ? (
          <div className="motion">
            {motion.ports.map((port) => (
              <div key={port.portId}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <b>{port.portId}</b>
                  <Badge
                    label={directionHint(port.speedRpm)}
                    tone={port.speedRpm === 0 ? 'muted' : 'info'}
                  />
                  <span>
                    {Number(port.speedRpm.toFixed(4))} rpm ·{' '}
                    {Number(port.angularVelocityRadPerSec.toFixed(3))} rad/s
                  </span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  {port.torqueNm === null ? (
                    <>
                      <span>Torque undetermined</span>
                      <Badge label="Undetermined" tone="muted" />
                    </>
                  ) : (
                    <span>{Number(port.torqueNm.toFixed(4))} N·m</span>
                  )}
                  <span>·</span>
                  {port.powerW === null ? (
                    <span>Power undetermined</span>
                  ) : (
                    <span>{Number(port.powerW.toFixed(3))} W</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        ) : null}
        {issues.map((s, i) => (
          <p className="warning" key={i}>
            {s}
          </p>
        ))}
      </Section>

      {(asset || acceptsAppearance(part.definitionId)) && (
        <Section title="Appearance">
          {part.definitionId === 'imported.v1' && (
            <p className="muted">Visual only · no engineering ports</p>
          )}
          {asset && (
            <>
              <p className="asset-info">
                {asset.name} · {asset.meshes} mesh nodes · {asset.triangles.toLocaleString()}{' '}
                triangles
                <br />
                {asset.sizeMm.map((v) => Number(v.toFixed(3))).join(' × ')} mm ·{' '}
                {(asset.byteLength / 1024).toFixed(1)} KiB
              </p>
              <code title={asset.relativePath}>{asset.assetId}</code>
              {!sessionModel(asset.assetId) && (
                <p className="warning">
                  Model bytes missing for this session. Displaying a fallback.
                </p>
              )}
              <Field
                label="Visual scale"
                value={alignment.scale}
                unit="×"
                error={fieldErrors['align.scale']}
                onClearError={() => setError('align.scale', null)}
                commit={(s) => {
                  const val = number(s)
                  const next = { ...alignment, scale: val }
                  const parsed = Number.isFinite(val) ? VisualAlignment.safeParse(next) : null
                  setError(
                    'align.scale',
                    !parsed || !parsed.success
                      ? parsed && !parsed.success
                        ? (parsed.error.issues[0]?.message ?? 'Invalid scale')
                        : 'Enter a finite number.'
                      : null,
                  )
                  command({
                    type: 'alignment',
                    id: part.id,
                    alignment: next,
                  })
                }}
              />
              {(['offsetMm', 'rotation'] as const).map((key) => (
                <div key={key}>
                  <small>
                    {key === 'rotation' ? 'Visual rotation · degrees' : 'Visual offset · mm'}
                  </small>
                  <div className="axes">
                    {['X', 'Y', 'Z'].map((axis, n) => {
                      const fieldKey = `align.${key}.${axis}`
                      return (
                        <div key={axis}>
                          <Field
                            label={'Visual ' + key + ' ' + axis}
                            value={alignment[key][n]}
                            hasError={Boolean(fieldErrors[fieldKey])}
                            onClearError={() => setError(fieldKey, null)}
                            commit={(s) => {
                              const val = number(s)
                              const next = structuredClone(alignment)
                              next[key][n] = val
                              const parsed = Number.isFinite(val)
                                ? VisualAlignment.safeParse(next)
                                : null
                              setError(
                                fieldKey,
                                !parsed || !parsed.success
                                  ? `${key} ${axis}: ${parsed && !parsed.success ? (parsed.error.issues[0]?.message ?? 'Invalid value') : 'Enter a finite number.'}`
                                  : null,
                              )
                              command({ type: 'alignment', id: part.id, alignment: next })
                            }}
                          />
                        </div>
                      )
                    })}
                  </div>
                  <AxisErrorList errors={fieldErrors} prefix={`align.${key}`} />
                </div>
              ))}
            </>
          )}
          {acceptsAppearance(part.definitionId) && (
            <>
              {project.assets.some((a) => a.assetId !== part.visualAssetId) && (
                <select
                  aria-label="Use assembly appearance"
                  value=""
                  onChange={(e) =>
                    command({ type: 'setAppearance', id: part.id, assetId: e.target.value })
                  }
                >
                  <option value="" disabled>
                    Use assembly asset…
                  </option>
                  {project.assets
                    .filter((a) => a.assetId !== part.visualAssetId)
                    .map((a) => (
                      <option key={a.assetId} value={a.assetId}>
                        {a.name}
                      </option>
                    ))}
                </select>
              )}
              <button disabled={busy} onClick={() => importAppearance(part.id)}>
                Import GLB appearance…
              </button>
              {asset && (
                <>
                  <button onClick={() => command({ type: 'setAppearance', id: part.id })}>
                    Restore native appearance
                  </button>
                  <p className="warning">
                    Align the mesh to the native origin and ports. Verify dimensions in Engineering
                    properties.
                  </p>
                </>
              )}
            </>
          )}
        </Section>
      )}
    </div>
  )
}

function ProjectSettings({
  project,
  command,
}: {
  project: EngineeringProject
  command: (c: Command) => void
}) {
  const [errors, setErrors] = useState<Record<string, string>>({})
  const number = (s: string) => (s.trim() ? Number(s) : NaN)
  const hasDrive = project.instances.some((i) => i.definitionId === 'drive.v1')
  const setError = (key: string, message: string | null) => setFieldError(setErrors, key, message)

  return (
    <>
      <Section title="Assembly">
        <Field
          label="Project name"
          value={project.name}
          error={errors.projectName}
          onClearError={() => setError('projectName', null)}
          commit={(name) => {
            const parsed = Instance.shape.name.safeParse(name)
            setError(
              'projectName',
              parsed.success ? null : (parsed.error.issues[0]?.message ?? 'Invalid project name'),
            )
            command({ type: 'projectName', name })
          }}
        />
      </Section>
      <Section title={hasDrive ? 'Default mesh efficiency' : 'Pair operating condition'}>
        {(['inputRpm', 'torqueNm', 'efficiency'] as const).map((key, i) => {
          if (key !== 'efficiency' && hasDrive) return null
          const label = ['Motor speed', 'Input torque', 'Efficiency'][i]
          const unit = ['rpm', 'N·m', '%'][i]
          const scale = i === 2 ? 100 : 1
          return (
            <div key={key}>
              <Field
                label={label}
                unit={unit}
                value={project.input[key] * scale}
                error={errors[key]}
                onClearError={() => setError(key, null)}
                commit={(s) => {
                  const raw = number(s)
                  const nextInput = { ...project.input, [key]: raw / scale }
                  const parsed = Number.isFinite(raw) ? SimulationInput.safeParse(nextInput) : null
                  if (!parsed || !parsed.success) {
                    setError(
                      key,
                      key === 'efficiency'
                        ? 'Efficiency must be between 0% and 100%.'
                        : parsed && !parsed.success
                          ? (parsed.error.issues[0]?.message ?? 'Invalid value')
                          : 'Enter a finite number.',
                    )
                  } else {
                    setError(key, null)
                  }
                  command({ type: 'input', input: nextInput })
                }}
              />
              {key === 'inputRpm' && (
                <div className="muted" style={{ marginTop: 2, textAlign: 'right' }}>
                  Direction about +Z: <b>{directionHint(project.input.inputRpm)}</b>
                </div>
              )}
            </div>
          )
        })}
      </Section>
    </>
  )
}

export function Inspector({
  motion,
  importAppearance,
  busy,
  project,
  part,
  command,
  issues,
}: {
  importAppearance: (id: string) => void
  busy: boolean
  project: EngineeringProject
  part?: Instance
  command: (c: Command) => void
  motion?: ComponentMotion
  issues: string[]
}) {
  return (
    <aside className="inspector">
      <h2>Inspector</h2>
      {part ? (
        <PartInspector
          key={part.id}
          motion={motion}
          importAppearance={importAppearance}
          busy={busy}
          project={project}
          part={part}
          command={command}
          issues={issues}
        />
      ) : (
        <section className="muted">Select a component to inspect its properties.</section>
      )}
      <ProjectSettings key={project.id} project={project} command={command} />
    </aside>
  )
}
