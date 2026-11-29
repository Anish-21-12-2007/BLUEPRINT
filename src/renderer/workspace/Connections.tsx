import { useState } from 'react'
import { library, type Port } from '../../core/components/registry'
import {
  assess,
  connectionProblem,
  endpoint,
  meshSpacing,
} from '../../core/connections/assembly'
import { relativePorts } from '../../core/connections/frames'
import type {
  Connection,
  Endpoint,
  EngineeringProject,
  Instance,
} from '../../core/schemas/assembly'
import type { Command } from '../../editor/commands'

function formatNum(value: number, digits = 3): string {
  return String(Number(value.toFixed(digits)))
}

function portSpec(part: Instance, port: Port): string {
  if (port.kind === 'mesh') {
    return `mesh · ${part.properties.teeth}T · m=${part.properties.moduleMm} mm · ${part.properties.pressureAngleDeg}° · b=${part.properties.faceWidthMm} mm`
  }
  const dia = port.diameterKey ? part.properties[port.diameterKey] : undefined
  const length = port.id === 'output' ? part.properties.diameterMm : part.properties.lengthMm
  return `${port.kind} · Ø${dia ?? '?'} mm · L=${length ?? '?'} mm`
}

function connectionGuidance(
  p: EngineeringProject,
  c: Connection,
  code: string,
): string | null {
  const a = endpoint(p, c.driver)
  const b = endpoint(p, c.driven)
  switch (code) {
    case 'connection.endpoint':
      return 'Choose ports on two different components.'
    case 'fit.efficiency':
      return 'Clear Stage efficiency override or switch to External gear mesh.'
    case 'fit.ports':
      return 'Select one shaft/output port and one bore port, or use External gear mesh.'
    case 'fit.diameter': {
      if (!a || !b) return 'Match nominal shaft and bore diameters in the Inspector.'
      const dA = a.port.diameterKey ? a.part.properties[a.port.diameterKey] : '?'
      const dB = b.port.diameterKey ? b.part.properties[b.port.diameterKey] : '?'
      return `Match shaft and bore diameters in the Inspector (${a.part.name}: Ø${dA} mm, ${b.part.name}: Ø${dB} mm).`
    }
    case 'mesh.ports':
      return 'Select two gear mesh ports, or switch to Shaft / bore fit.'
    case 'mesh.pressure':
      return 'Use gears with identical pressure angles.'
    case 'mesh.module': {
      if (!a || !b) return 'Set both gear modules to match in the Inspector.'
      return `Set both gear modules to match (${a.part.name}: ${a.part.properties.moduleMm} mm, ${b.part.name}: ${b.part.properties.moduleMm} mm).`
    }
    case 'connection.axes':
      return 'Rotate one component in the Inspector so rotational +Z axes are parallel or anti-parallel.'
    case 'mesh.distance': {
      const spacing = meshSpacing(p, c)
      if (spacing === undefined) return 'Check gear tooth count and module.'
      if (!a || !b) return `Set center distance to ${spacing} mm.`
      const g = relativePorts(a.part, a.port.id, b.part, b.port.id)
      return `Set center distance to ${spacing} mm (current: ${formatNum(g.radial)} mm).`
    }
    case 'fit.coaxial': {
      if (!a || !b) return 'Align X/Y positions so shaft and bore axes are coaxial.'
      const g = relativePorts(a.part, a.port.id, b.part, b.port.id)
      return `Align X/Y positions to 0 mm radial offset (current: ${formatNum(g.radial)} mm).`
    }
    case 'mesh.overlap':
    case 'fit.overlap': {
      if (!a || !b) return 'Move along Z or increase face width/length so axial spans overlap.'
      const g = relativePorts(a.part, a.port.id, b.part, b.port.id)
      return `Adjust Z position or axial span so ports overlap (current overlap: ${formatNum(g.overlap)} mm).`
    }
    default:
      return null
  }
}

export function Connections({
  p,
  command,
}: {
  p: EngineeringProject
  command: (c: Command) => void
}) {
  const [first, setFirst] = useState('')
  const [second, setSecond] = useState('')
  const [kind, setKind] = useState<Connection['kind']>('external-mesh')
  const [percent, setPercent] = useState('')
  const override =
    kind === 'external-mesh' && percent !== '' ? { efficiency: Number(percent) / 100 } : {}
  const ports = p.instances.flatMap((part) =>
    library.get(part.definitionId).ports.map((port) => ({
      key: JSON.stringify([part.id, port.id]),
      endpoint: { instanceId: part.id, portId: port.id },
      part,
      port,
      label: part.name + ' / ' + port.id,
    })),
  )
  const a = ports.find((o) => o.key === first)
  const b = ports.find((o) => o.key === second)
  const draft: Connection | null =
    a && b ? { id: 'preview', kind, ...override, driver: a.endpoint, driven: b.endpoint } : null
  const effInvalid =
    override.efficiency !== undefined &&
    (!Number.isFinite(override.efficiency) || override.efficiency < 0 || override.efficiency > 1)
  const draftIssue = !effInvalid && draft ? connectionProblem(p, draft) : null
  const error = effInvalid ? 'Efficiency must be 0–100%.' : (draftIssue?.message ?? null)
  const draftGuidance = effInvalid
    ? 'Enter a stage efficiency between 0 and 100, or clear the field to use the project default.'
    : draft && draftIssue
      ? connectionGuidance(p, draft, draftIssue.code)
      : null
  const draftDuplicate =
    draft &&
    p.connections.some((c) => {
      const pairKey = (conn: Connection) =>
        JSON.stringify([conn.driver, conn.driven].map((e) => [e.instanceId, e.portId]).sort())
      return pairKey(c) === pairKey(draft)
    })

  const draftSpacing = draft?.kind === 'external-mesh' ? meshSpacing(p, draft) : undefined
  const draftGeometry =
    a && b && a.part.id !== b.part.id
      ? relativePorts(a.part, a.port.id, b.part, b.port.id)
      : null

  const name = (e: Endpoint) =>
    ports.find((o) => o.endpoint.instanceId === e.instanceId && o.endpoint.portId === e.portId)
      ?.label
  const selector = (title: string, value: string, set: (s: string) => void) => (
    <label>
      {title}
      <select aria-label={title} value={value} onChange={(e) => set(e.target.value)}>
        <option value="">Choose port…</option>
        {ports.map((o) => (
          <option key={o.key} value={o.key}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  )
  return (
    <div className="connections">
      <div className="connectionform">
        <label>
          Connection type
          <select
            aria-label="Connection type"
            value={kind}
            onChange={(e) => setKind(e.target.value as typeof kind)}
          >
            <option value="external-mesh">External gear mesh</option>
            <option value="shaft-bore">Shaft / bore fit</option>
          </select>
        </label>
        {kind === 'external-mesh' && (
          <label>
            Stage efficiency (%)
            <input
              aria-label="Stage efficiency override"
              type="number"
              step="any"
              placeholder="Project default"
              value={percent}
              onChange={(e) => setPercent(e.target.value)}
            />
          </label>
        )}
        {selector('From / driver', first, setFirst)}
        {selector('To / driven', second, setSecond)}
        <button
          disabled={!draft || !!error}
          onClick={() =>
            draft && command({ type: 'connect', connection: { ...draft, id: crypto.randomUUID() } })
          }
        >
          Create connection
        </button>
      </div>
      {(a || b) && (
        <div
          style={{
            marginTop: 6,
            padding: '5px 8px',
            background: '#1a2027',
            border: '1px solid #35404b',
            borderRadius: 3,
            fontSize: 11,
            display: 'grid',
            gap: 2,
          }}
        >
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px', color: '#c5d3df' }}>
            {a && (
              <span>
                <b>From:</b> {portSpec(a.part, a.port)}
              </span>
            )}
            {b && (
              <span>
                <b>To:</b> {portSpec(b.part, b.port)}
              </span>
            )}
          </div>
          {draft && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 14px' }}>
              {draft.kind === 'external-mesh' ? (
                <>
                  {a && b && a.port.kind === 'mesh' && b.port.kind === 'mesh' && (
                    <span
                      className={
                        Math.abs(a.part.properties.moduleMm - b.part.properties.moduleMm) <= 1e-9
                          ? 'ok'
                          : 'warning'
                      }
                    >
                      Module:{' '}
                      {Math.abs(a.part.properties.moduleMm - b.part.properties.moduleMm) <= 1e-9
                        ? `match (${a.part.properties.moduleMm} mm)`
                        : `mismatch (${a.part.properties.moduleMm} mm vs ${b.part.properties.moduleMm} mm)`}
                    </span>
                  )}
                  {draftSpacing !== undefined && (
                    <span className="muted" style={{ margin: 0 }}>
                      Required center distance: <b>{draftSpacing} mm</b>
                    </span>
                  )}
                  {draftGeometry && (
                    <span className="muted" style={{ margin: 0 }}>
                      Current spacing: {formatNum(draftGeometry.radial)} mm · Axial overlap:{' '}
                      {formatNum(draftGeometry.overlap)} mm
                    </span>
                  )}
                </>
              ) : (
                <>
                  {a && b && (
                    <span
                      className={
                        a.port.diameterKey &&
                        b.port.diameterKey &&
                        Math.abs(
                          a.part.properties[a.port.diameterKey] -
                            b.part.properties[b.port.diameterKey],
                        ) <= 1e-6
                          ? 'ok'
                          : 'warning'
                      }
                    >
                      Nominal diameters:{' '}
                      {a.port.diameterKey ? `Ø${a.part.properties[a.port.diameterKey]} mm` : '—'} ↔{' '}
                      {b.port.diameterKey ? `Ø${b.part.properties[b.port.diameterKey]} mm` : '—'}
                    </span>
                  )}
                  {draftGeometry && (
                    <span className="muted" style={{ margin: 0 }}>
                      Radial offset: {formatNum(draftGeometry.radial)} mm · Axial overlap:{' '}
                      {formatNum(draftGeometry.overlap)} mm
                    </span>
                  )}
                </>
              )}
              {!error && !draftDuplicate && <span className="ok">Ready to connect</span>}
              {!error && draftDuplicate && (
                <span className="warning" style={{ margin: 0 }}>
                  Connection between these ports already exists.
                </span>
              )}
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="warning">
          {error}
          {draft?.kind === 'external-mesh' && draftSpacing !== undefined
            ? ' Nominal spacing ' + draftSpacing + ' mm.'
            : ''}
          {draftGuidance ? ' ' + draftGuidance : ''}
        </p>
      )}
      {!p.connections.length && <p className="muted">No connections in this assembly.</p>}
      {p.connections.map((c) => {
        const issue = connectionProblem(p, c)
        const problem = issue?.message ?? assess(p, c)
        const guidance = issue ? connectionGuidance(p, c, issue.code) : null
        const undercut =
          c.kind === 'external-mesh' &&
          p.instances.some(
            (part) =>
              (part.id === c.driver.instanceId || part.id === c.driven.instanceId) &&
              part.properties.teeth < 17,
          )
        return (
          <div className="linkrow" key={c.id}>
            <b>
              {name(c.driver)} → {name(c.driven)}
            </b>
            <code>
              {c.kind}
              {c.kind === 'external-mesh'
                ? ' · ' + (c.efficiency ?? p.input.efficiency) * 100 + '%'
                : ''}
            </code>
            <span className={problem ? 'warning' : 'ok'}>
              {problem ? (
                <>
                  {problem}
                  {guidance ? ` (${guidance})` : ''}
                </>
              ) : c.kind === 'shaft-bore' ? (
                'Coaxial fit'
              ) : (
                'Compatible'
              )}
            </span>
            {undercut && <span className="warning">Undercut risk below 17 teeth</span>}
            <button
              aria-label="Remove connection"
              onClick={() => command({ type: 'disconnect', id: c.id })}
            >
              Remove
            </button>
          </div>
        )
      })}
    </div>
  )
}
