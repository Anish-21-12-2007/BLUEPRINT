import { library } from '../components/registry'
import type { EngineeringProject, Endpoint, Connection } from '../schemas/assembly'
import { GearProperties } from '../schemas/model'
import { solve } from '../../simulation/mechanical/solve'
import { relativePorts } from './frames'

export function endpoint(p: EngineeringProject, e: Endpoint) {
  const part = p.instances.find((i) => i.id === e.instanceId)
  const port = part && library.get(part.definitionId).ports.find((v) => v.id === e.portId)
  return part && port ? { part, port } : null
}
export function connectionProblem(p: EngineeringProject, c: Connection) {
  const a = endpoint(p, c.driver),
    b = endpoint(p, c.driven)
  const issue = (code: string, message: string) => ({ code, message })
  if (!a || !b || a.part.id === b.part.id)
    return issue('connection.endpoint', 'Choose ports on two different components.')
  const g = relativePorts(a.part, a.port.id, b.part, b.port.id)
  if (c.kind === 'shaft-bore') {
    if (c.efficiency !== undefined)
      return issue('fit.efficiency', 'Only a mesh stage can specify efficiency.')
    const pair = [a, b],
      shaft = pair.find((x) => x.port.kind === 'shaft'),
      bore = pair.find((x) => x.port.kind === 'bore')
    if (!shaft || !bore) return issue('fit.ports', 'A rigid fit needs one shaft and one bore.')
    if (
      Math.abs(
        shaft.part.properties[shaft.port.diameterKey!] -
          bore.part.properties[bore.port.diameterKey!],
      ) > 1e-6
    )
      return issue('fit.diameter', 'Shaft and bore nominal diameters must match.')
  } else {
    if (a.port.kind !== 'mesh' || b.port.kind !== 'mesh')
      return issue('mesh.ports', 'External mesh requires two gear mesh ports.')
    if (a.part.properties.pressureAngleDeg !== b.part.properties.pressureAngleDeg)
      return issue('mesh.pressure', 'Gear pressure angles must match.')
    if (Math.abs(a.part.properties.moduleMm - b.part.properties.moduleMm) > 1e-9)
      return issue('mesh.module', 'Both gear modules must match.')
  }
  if (1 - Math.abs(g.alignment) > 1e-10)
    return issue('connection.axes', 'Rotational axes must be parallel or anti-parallel.')
  const mesh = c.kind === 'external-mesh'
  const distance = mesh ? meshSpacing(p, c)! : 0
  if (!Number.isFinite(g.radial) || Math.abs(g.radial - distance) > 1e-6)
    return mesh
      ? issue('mesh.distance', 'Required centre distance is ' + distance + ' mm.')
      : issue('fit.coaxial', 'Shaft and bore axes must be coaxial.')
  if (!(g.overlap > 1e-6))
    return issue(
      mesh ? 'mesh.overlap' : 'fit.overlap',
      'Axial spans require overlap beyond a single contact plane.',
    )
  return null
}
export function assess(p: EngineeringProject, c: Connection) {
  return connectionProblem(p, c)?.message ?? null
}
export function pairAnalysis(p: EngineeringProject, c: Connection) {
  const parts = [endpoint(p, c.driver)!.part, endpoint(p, c.driven)!.part]
  const g = relativePorts(parts[0], c.driver.portId, parts[1], c.driven.portId)
  const analysis = solve({
    version: 1,
    id: p.id,
    input: { ...p.input, efficiency: c.efficiency ?? p.input.efficiency },
    instances: parts.map((v) => ({
      version: 1,
      id: v.id,
      definitionId: v.definitionId,
      properties: v.properties,
    })),
    connections: [{ ...c, version: 1, centerDistanceMm: g.radial }],
  })
  if (analysis.result) analysis.result.outputRpm *= Math.sign(g.alignment)
  return analysis
}
export function meshSpacing(p: EngineeringProject, c: Connection) {
  const [a, b] = [c.driver, c.driven].map((e) =>
    GearProperties.safeParse(endpoint(p, e)?.part.properties),
  )
  if (a.success && b.success)
    return (a.data.teeth * a.data.moduleMm + b.data.teeth * b.data.moduleMm) / 2
}
