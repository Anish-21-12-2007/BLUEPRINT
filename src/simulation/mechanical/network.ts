import { EngineeringProject, type Instance, type Connection } from '../../core/schemas/assembly'
import type { ValidationIssue } from '../../core/schemas/model'
import { library } from '../../core/components/registry'
import { connectionProblem } from '../../core/connections/assembly'
import { axisOf, dot } from '../../core/connections/frames'

export interface PortMotion {
  portId: string
  speedRpm: number
  angularVelocityRadPerSec: number
  torqueNm: number | null
  powerW: number | null
}
export interface ComponentMotion {
  instanceId: string
  state: 'rotating' | 'support' | 'unsimulated'
  ports: PortMotion[]
}
export interface Stage {
  connectionId: string
  fromId: string
  toId: string
  ratio: number
  efficiency: number
  cumulativeRatio: number
  cumulativeEfficiency: number
  inputRpm: number
  outputRpm: number
  outputTorqueNm: number
  outputPowerW: number
}
export interface Transmission {
  outputInstanceId: string
  ratio: number
  efficiency: number
  outputRpm: number
  outputTorqueNm: number
  inputPowerW: number
  outputPowerW: number
  lossW: number
}
export interface NetworkAnalysis {
  version: 1
  status: 'solved' | 'invalid' | 'unsupported' | 'empty'
  components: ComponentMotion[]
  stages: Stage[]
  issues: ValidationIssue[]
  result: Transmission | null
}
class Groups {
  private parents = new Map<string, string>()
  find(id: string): string {
    let root = id
    while (this.parents.has(root)) root = this.parents.get(root)!
    while (id !== root) {
      const next = this.parents.get(id)!
      this.parents.set(id, root)
      id = next
    }
    return root
  }
  join(a: string, b: string) {
    const x = this.find(a),
      y = this.find(b)
    if (x === y) return false
    this.parents.set(y, x)
    return true
  }
}
const omega = (rpm: number) => rpm * ((2 * Math.PI) / 60)
const direction = (a: Instance, b: Instance) => Math.sign(dot(axisOf(a), axisOf(b)))
const passive = (i: Instance) =>
  library.get(i.definitionId).simulation === 'metadata' || i.definitionId === 'bearing.v1'

export function solveNetwork(value: unknown): NetworkAnalysis {
  const issues: ValidationIssue[] = []
  const report = (
    code: string,
    path: string,
    message: string,
    severity: ValidationIssue['severity'] = 'error',
  ) => {
    issues.push({ version: 1, code, path, message, severity })
  }
  const stop = (status: NetworkAnalysis['status']): NetworkAnalysis => ({
    version: 1,
    status,
    components: [],
    stages: [],
    issues,
    result: null,
  })
  const parsed = EngineeringProject.safeParse(value)
  if (!parsed.success) {
    for (const e of parsed.error.issues)
      report(
        e.path.at(-1) === 'kind' ? 'connection.unsupported' : 'invalid.project',
        e.path.join('.'),
        e.message,
      )
    return stop(issues.some((i) => i.code === 'connection.unsupported') ? 'unsupported' : 'invalid')
  }
  const p = parsed.data
  if (!p.instances.length) return stop('empty')
  const parts = new Map(p.instances.map((i) => [i.id, i]))
  const defs = new Map(library.list().map((d) => [d.id, d]))
  for (const i of p.instances) {
    const d = defs.get(i.definitionId)
    if (
      !d ||
      ((d.simulation !== 'metadata' || d.ports.length > 0) &&
        !['drive.v1', 'shaft.v1', 'coupling.v1', 'spur.v1', 'plate.v1', 'bearing.v1'].includes(
          i.definitionId,
        ))
    ) {
      report('component.unsupported', i.id, 'Unsupported rotational model: ' + i.name)
      continue
    }
    const checked = d.schema.safeParse(i.properties)
    if (!checked.success)
      for (const e of checked.error.issues)
        report(
          'invalid.' + String(e.path.at(-1) ?? 'geometry'),
          i.id,
          i.name + ' · ' + e.path.join('.') + ' ' + e.message,
        )
    if (i.definitionId === 'spur.v1' && i.properties.teeth < 17)
      report('gear.undercut', i.id, i.name + ' has fewer than 17 teeth.', 'warning')
  }
  for (const c of p.connections.filter((c) => c.kind === 'external-mesh')) {
    const a = parts.get(c.driver.instanceId)!,
      b = parts.get(c.driven.instanceId)!
    if (a.properties.pressureAngleDeg !== b.properties.pressureAngleDeg)
      report('mesh.pressure', c.id, 'Meshing gears require matching supported pressure angles.')
  }
  if (issues.some((i) => i.severity === 'error'))
    return stop(issues.some((i) => i.code === 'component.unsupported') ? 'unsupported' : 'invalid')
  const groups = new Groups(),
    meshes: Connection[] = [],
    supports = new Set<string>()
  const neighbors = new Map<string, string[]>()
  const link = (a: string, b: string) => {
    const list = neighbors.get(a) ?? []
    list.push(b)
    neighbors.set(a, list)
  }
  for (const c of p.connections) {
    const problem = connectionProblem(p, c)
    if (problem) {
      report(problem.code, c.id, problem.message)
      continue
    }
    const a = parts.get(c.driver.instanceId)!,
      b = parts.get(c.driven.instanceId)!
    if (a.definitionId === 'bearing.v1' || b.definitionId === 'bearing.v1') {
      supports.add(a.definitionId === 'bearing.v1' ? a.id : b.id)
      continue
    }
    link(a.id, b.id)
    link(b.id, a.id)
    if (c.kind === 'external-mesh') meshes.push(c)
    else if (!groups.join(a.id, b.id)) report('network.loop', c.id, 'Closed rigid connection loop.')
  }
  if (issues.some((i) => i.severity === 'error'))
    return stop(issues.some((i) => i.code === 'network.loop') ? 'unsupported' : 'invalid')
  if (p.instances.every(passive)) {
    report(
      'network.passive',
      'instances',
      'This assembly contains only visual geometry or structural supports. No rotational motion is prescribed.',
    )
    return stop('unsupported')
  }
  const drives = p.instances.filter((i) => i.definitionId === 'drive.v1')
  // Only the legacy two-gear document may prescribe input without a drive instance.
  const implicit =
    drives.length === 0 &&
    p.instances.filter((i) => !passive(i)).length === 2 &&
    p.connections.length === 1 &&
    meshes.length === 1
  const source = implicit ? parts.get(meshes[0].driver.instanceId) : drives[0]
  if (!source || drives.length > 1) {
    report(
      drives.length ? 'drive.multiple' : 'drive.missing',
      'instances',
      drives.length
        ? 'Multiple prescribed drives are unsupported.'
        : 'Add one prescribed drive and connect its output journal.',
    )
    return stop('unsupported')
  }
  const adjacency = new Map<string, Connection[]>()
  const topology = new Groups()
  for (const mesh of meshes) {
    const a = groups.find(mesh.driver.instanceId),
      b = groups.find(mesh.driven.instanceId)
    if (!topology.join(a, b)) {
      report('network.loop', mesh.id, 'Closed transmission loop.')
      return stop('unsupported')
    }
    for (const root of [a, b]) {
      const list = adjacency.get(root) ?? []
      list.push(mesh)
      adjacency.set(root, list)
    }
  }
  const sourceGroup = groups.find(source.id)
  for (const [id, n] of neighbors)
    if (n.length > 2 || (id === source.id && n.length > 1)) {
      report('network.branch', id, 'Multiple load paths require a torque distribution model.')
      return stop('unsupported')
    }
  for (const [id, edges] of adjacency)
    if (edges.length > (id === sourceGroup ? 1 : 2)) {
      report('network.branch', id, 'Mesh branches cannot share a prescribed torque unambiguously.')
      return stop('unsupported')
    }
  const unsupported = p.instances.filter(
    (i) => !passive(i) && topology.find(groups.find(i.id)) !== topology.find(sourceGroup),
  )
  if (unsupported.length) {
    for (const i of unsupported)
      report('network.disconnected', i.id, i.name + ' is disconnected from the drive.')
    return stop('unsupported')
  }
  let rpm = implicit ? p.input.inputRpm : source.properties.speedRpm
  let torque = implicit ? p.input.torqueNm : source.properties.torqueNm
  const inputPowerW = torque * Math.abs(omega(rpm))
  let ratio = 1,
    efficiency = 1,
    reference = source,
    group = sourceGroup,
    previous: Connection | undefined
  const speeds = new Map<string, { reference: Instance; rpm: number }>()
  const torques = new Map<string, Map<string, number>>()
  const boundary = (id: string, port: string, t: number) => {
    const byPort = torques.get(id) ?? new Map<string, number>()
    byPort.set(port, t)
    torques.set(id, byPort)
  }
  boundary(source.id, implicit ? 'mesh' : 'output', torque)
  const stages: Stage[] = []
  while (true) {
    speeds.set(group, { reference, rpm })
    const mesh = adjacency.get(group)?.find((c) => c !== previous)
    if (!mesh) break
    const forward = groups.find(mesh.driver.instanceId) === group
    const from = parts.get((forward ? mesh.driver : mesh.driven).instanceId)!
    const to = parts.get((forward ? mesh.driven : mesh.driver).instanceId)!
    const inputRpm = rpm * direction(reference, from)
    const stageRatio = to.properties.teeth / from.properties.teeth
    const eta = mesh.efficiency ?? p.input.efficiency
    boundary(from.id, 'mesh', torque)
    ratio *= stageRatio
    efficiency *= eta
    rpm = (-inputRpm / stageRatio) * direction(from, to)
    torque = torque * stageRatio * eta
    boundary(to.id, 'mesh', torque)
    stages.push({
      connectionId: mesh.id,
      fromId: from.id,
      toId: to.id,
      ratio: stageRatio,
      efficiency: eta,
      cumulativeRatio: ratio,
      cumulativeEfficiency: efficiency,
      inputRpm,
      outputRpm: rpm,
      outputTorqueNm: torque,
      outputPowerW: torque * Math.abs(omega(rpm)),
    })
    previous = mesh
    group = groups.find(to.id)
    reference = to
  }
  const terminal = p.instances.find((i) => i.id !== source.id && neighbors.get(i.id)?.length === 1)
  if (!terminal) {
    report('drive.unconnected', source.id, 'Connect the drive to a rotational transmission.')
    return stop('unsupported')
  }
  const outputRpm = rpm * direction(reference, terminal)
  const outputPowerW = torque * Math.abs(omega(outputRpm))
  const result = {
    outputInstanceId: terminal.id,
    ratio,
    efficiency,
    outputRpm,
    outputTorqueNm: torque,
    inputPowerW,
    outputPowerW,
    lossW: Math.max(0, inputPowerW - outputPowerW),
  }
  if (
    Object.values(result).some((v) => typeof v === 'number' && !Number.isFinite(v)) ||
    stages.some((s) =>
      Object.values(s).some((v) => typeof v === 'number' && !Number.isFinite(v)),
    ) ||
    !Number.isFinite(omega(rpm))
  ) {
    report('solver.overflow', 'input', 'Operating condition exceeds the finite calculation range.')
    return stop('invalid')
  }
  const components: ComponentMotion[] = p.instances.map((i) => {
    if (passive(i)) {
      if (!supports.has(i.id))
        report('component.unsimulated', i.id, i.name + ' has no simulated motion.', 'warning')
      return { instanceId: i.id, state: supports.has(i.id) ? 'support' : 'unsimulated', ports: [] }
    }
    const speed = speeds.get(groups.find(i.id))!
    const speedRpm = speed.rpm * direction(speed.reference, i)
    const angularVelocityRadPerSec = omega(speedRpm)
    return {
      instanceId: i.id,
      state: 'rotating',
      ports: library.get(i.definitionId).ports.map((port) => {
        const torqueNm = torques.get(i.id)?.get(port.id) ?? null
        return {
          portId: port.id,
          speedRpm,
          angularVelocityRadPerSec,
          torqueNm,
          powerW: torqueNm === null ? null : Math.abs(angularVelocityRadPerSec) * torqueNm,
        }
      }),
    }
  })
  if (source.properties.speedRpm === 0 || (implicit && p.input.inputRpm === 0))
    report(
      'drive.zero',
      source.id,
      'Zero-speed torque is an ideal transmission estimate, not a holding-torque rating.',
      'warning',
    )
  return { version: 1, status: 'solved', components, stages, issues, result }
}
