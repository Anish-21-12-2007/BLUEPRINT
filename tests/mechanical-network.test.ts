import { describe, it, expect } from 'vitest'
import { gearboxDemo, emptyAssembly } from '../src/projects/assembly'
import { transmissionDemo } from '../src/projects/transmissions'
import { library } from '../src/core/components/registry'
import { solveNetwork } from '../src/simulation/mechanical/network'
import { portFrame } from '../src/core/connections/frames'
import type { EngineeringProject, Instance } from '../src/core/schemas/assembly'
import { editor, execute, undo } from '../src/editor/commands'

const compound = () => transmissionDemo('compound')
const idler = () => transmissionDemo('idler')
function part(p: EngineeringProject, id: string) {
  return p.instances.find((i) => i.id === id)!
}
function motion(p: EngineeringProject, id: string, port?: string) {
  const result = solveNetwork(p)
  expect(result.status, result.issues.map((i) => i.message).join(', ')).toBe('solved')
  const ports = result.components.find((c) => c.instanceId === id)!.ports
  return port ? ports.find((p) => p.portId === port)! : ports[0]
}
function rejects(p: unknown, code: string) {
  const a = solveNetwork(p)
  expect(a.result).toBeNull()
  expect(a.stages).toEqual([])
  expect(a.components).toEqual([])
  expect(a.issues.map((i) => i.code)).toContain(code)
}
describe('serial transmission reference fixtures', () => {
  it('preserves the implicit pair drive, port magnitudes and signed angular velocities', () => {
    const p = gearboxDemo()
    expect(motion(p, 'driver', 'mesh')).toMatchObject({ speedRpm: 1200, torqueNm: 1 })
    const output = motion(p, 'driven', 'mesh')
    expect(output.speedRpm).toBe(-600)
    expect(output.angularVelocityRadPerSec).toBeCloseTo(-62.831853072, 8)
    expect(output.torqueNm).toBe(2)
    expect(output.powerW).toBeCloseTo(125.663706144, 8)
  })
  it('overdrives a 20 tooth gear from 40 teeth', () => {
    const p = gearboxDemo()
    part(p, 'driver').properties.teeth = 40
    part(p, 'driven').properties.teeth = 20
    p.input.inputRpm = 600
    expect(solveNetwork(p).result).toMatchObject({
      ratio: 0.5,
      outputRpm: -1200,
      outputTorqueNm: 0.5,
    })
  })
  it('idler reverses twice with ratios 1.5 and 4/3', () => {
    const p = idler(),
      a = solveNetwork(p)
    expect(a.stages.map((s) => s.outputRpm)).toEqual([-800, 600])
    expect(a.stages[0].ratio).toBe(1.5)
    expect(a.stages[1].ratio).toBeCloseTo(1.3333333333)
    expect(a.result?.ratio).toBe(2)
  })
  it('compound reduction uses both gears fixed to the intermediate shaft', () => {
    const p = compound()
    expect(motion(p, 'wheel').speedRpm).toBe(-600)
    expect(motion(p, 'second-pinion').speedRpm).toBe(-600)
    expect(solveNetwork(p).result).toMatchObject({
      ratio: 6,
      efficiency: 1,
      outputRpm: 200,
      outputTorqueNm: 6,
    })
  })
  it('coupling and shafts share angular speed, without assigning internal torque', () => {
    const p = compound()
    for (const id of ['coupling', 'input-shaft'])
      expect(motion(p, id)).toMatchObject({ speedRpm: 1200, torqueNm: null, powerW: null })
    expect(motion(p, 'countershaft')).toMatchObject({ speedRpm: -600, torqueNm: null })
  })
  it('explicit motor controls the network, including negative input speed', () => {
    const p = compound()
    p.input.inputRpm = 22
    part(p, 'motor').properties.speedRpm = -1200
    expect(solveNetwork(p).result).toMatchObject({ outputRpm: -200, outputTorqueNm: 6 })
    expect(motion(p, 'wheel').powerW).toBeCloseTo(125.663706, 6)
  })
  it('zero speed produces zero power and an explicitly qualified torque estimate', () => {
    const p = compound()
    part(p, 'motor').properties.speedRpm = 0
    const a = solveNetwork(p)
    expect(a.result).toMatchObject({ inputPowerW: 0, outputPowerW: 0, outputTorqueNm: 6 })
    expect(a.issues.map((i) => i.code)).toContain('drive.zero')
  })
  it('uses per-edge efficiencies and a multiplicative cumulative efficiency', () => {
    const p = compound(),
      meshes = p.connections.filter((c) => c.kind === 'external-mesh')
    meshes[0].efficiency = 0.9
    meshes[1].efficiency = 0.8
    const a = solveNetwork(p)
    expect(a.stages[0].outputTorqueNm).toBeCloseTo(1.8)
    expect(a.result!.efficiency).toBeCloseTo(0.72)
    expect(a.result!.outputTorqueNm).toBeCloseTo(4.32)
    expect(a.result!.outputPowerW).toBeCloseTo(90.477868423, 8)
    expect(a.result!.lossW).toBeCloseTo(35.18583772, 8)
  })
  it('ideal input and output power equal independent 125.663706 W references', () => {
    const a = solveNetwork(compound())
    expect(a.result!.inputPowerW).toBeCloseTo(125.663706, 6)
    expect(a.result!.outputPowerW).toBeCloseTo(125.663706, 6)
    expect(a.result!.lossW).toBeCloseTo(0, 9)
  })
  it('gets local signs right for an anti-parallel mesh and rigid bore', () => {
    const p = compound()
    part(p, 'wheel').pose.rotation[0] = 180
    expect(motion(p, 'wheel').speedRpm).toBe(600)
    expect(motion(p, 'countershaft').speedRpm).toBe(-600)
    part(p, 'output').pose.rotation[1] = 180
    expect(motion(p, 'output').speedRpm).toBe(-200)
  })
  it('expresses the final output speed about an anti-parallel terminal shaft axis', () => {
    const p = compound(),
      shaft = library.create('shaft.v1')
    shaft.pose = { position: [140, 0, 20], rotation: [180, 0, 0] }
    p.instances.push(shaft)
    p.connections.push({
      id: 'exit',
      kind: 'shaft-bore',
      driver: { instanceId: shaft.id, portId: 'journal' },
      driven: { instanceId: 'output', portId: 'bore' },
    })
    expect(solveNetwork(p).result).toMatchObject({
      outputInstanceId: shaft.id,
      outputRpm: -200,
      outputTorqueNm: 6,
    })
  })
  it('requires a connected output for a solitary drive', () => {
    const p = emptyAssembly()
    p.instances.push(library.create('drive.v1'))
    rejects(p, 'drive.unconnected')
  })
  it('carries an entire transmission in a rotated world frame', () => {
    const p = compound()
    for (const i of p.instances) {
      const [x, y, z] = i.pose.position
      i.pose.position = [x, -z, y]
      i.pose.rotation[0] = 90
    }
    const frame = portFrame(part(p, 'motor'), 'output')
    expect(frame.center[1]).toBeCloseTo(30)
    expect(frame.axis[1]).toBeCloseTo(-1)
    expect(solveNetwork(p).result?.outputRpm).toBe(200)
  })
  it('evaluates actual power flow independently of stored mesh endpoint order', () => {
    const p = compound()
    p.connections.reverse()
    for (const c of p.connections) [c.driver, c.driven] = [c.driven, c.driver]
    expect(solveNetwork(p).stages.map((s) => s.outputRpm)).toEqual([-600, 200])
  })
  it.each(['idler', 'compound'] as const)(
    'validates every authored %s port and preserves the input document',
    (kind) => {
      const p = transmissionDemo(kind),
        before = structuredClone(p),
        a = solveNetwork(p)
      expect(a.status).toBe('solved')
      expect(a.issues).toEqual([])
      expect(a.components.map((c) => c.instanceId)).toEqual(p.instances.map((i) => i.id))
      expect(p).toEqual(before)
      expect(solveNetwork(p)).toEqual(a)
    },
  )
})
describe('geometry and topology diagnostics', () => {
  const cases: [string, (p: EngineeringProject) => void][] = [
    ['mesh.module', (p) => (part(p, 'output').properties.moduleMm = 3)],
    ['mesh.pressure', (p) => (part(p, 'output').properties.pressureAngleDeg = 25)],
    ['fit.diameter', (p) => (part(p, 'countershaft').properties.diameterMm = 9)],
    ['fit.coaxial', (p) => (part(p, 'countershaft').pose.position[0] += 1)],
    ['mesh.distance', (p) => (part(p, 'output').pose.position[0] += 1)],
    ['mesh.overlap', (p) => (part(p, 'output').pose.position[2] += 8)],
    ['connection.axes', (p) => (part(p, 'output').pose.rotation[1] = 6)],
    ['fit.overlap', (p) => (part(p, 'motor').pose.position[2] -= 20)],
    ['network.disconnected', (p) => p.instances.push(library.create('shaft.v1'))],
    ['drive.multiple', (p) => p.instances.push(library.create('drive.v1'))],
    [
      'drive.missing',
      (p) => {
        p.instances = p.instances.filter((i) => i.id !== 'motor')
        p.connections = p.connections.filter((c) => c.driver.instanceId !== 'motor')
      },
    ],
    ['invalid.project', (p) => (part(p, 'wheel').properties.moduleMm = Infinity)],
    ['component.unsupported', (p) => (part(p, 'wheel').definitionId = 'unknown.v1')],
    ['connection.unsupported', (p) => Object.assign(p.connections[0], { kind: 'belt' })],
    ['solver.overflow', (p) => (part(p, 'motor').properties.torqueNm = Number.MAX_VALUE)],
  ]
  it.each(cases)('reports %s without stale results', (code, edit) => {
    const p = compound()
    edit(p)
    rejects(p, code)
  })
  it('accepts positive face overlap for offset axes along the shaft', () => {
    const p = idler()
    part(p, 'output').pose.position[2] = 7
    expect(solveNetwork(p).result?.outputRpm).toBe(600)
  })
  it('reports an actual torque split instead of copying torque to two outputs', () => {
    const p = idler(),
      extra = library.create('spur.v1')
    extra.pose.position = [-40, 0, 0]
    p.instances.push(extra)
    p.connections.push({
      id: 'split',
      kind: 'external-mesh',
      driver: { instanceId: 'pinion', portId: 'mesh' },
      driven: { instanceId: extra.id, portId: 'mesh' },
    })
    rejects(p, 'network.branch')
  })
  it('detects a closed triangle of three physically spaced 20-tooth gears', () => {
    const p = idler()
    part(p, 'idler').properties.teeth = 20
    part(p, 'output').properties.teeth = 20
    part(p, 'idler').pose.position = [40, 0, 0]
    part(p, 'output').pose.position = [20, 34.64101615137754, 0]
    p.connections.push({
      id: 'close',
      kind: 'external-mesh',
      driver: { instanceId: 'output', portId: 'mesh' },
      driven: { instanceId: 'pinion', portId: 'mesh' },
    })
    rejects(p, 'network.loop')
  })
  it('a bearing remains stationary and cannot connect two independent shafts', () => {
    const p = compound()
    expect(solveNetwork(p).components.find((c) => c.instanceId === 'support')).toMatchObject({
      state: 'support',
      ports: [],
    })
    const second = library.create('shaft.v1')
    second.pose.position = [60, 0, 10]
    p.instances.push(second)
    p.connections.push({
      id: 'other',
      kind: 'shaft-bore',
      driver: { instanceId: second.id, portId: 'journal' },
      driven: { instanceId: 'support', portId: 'bore' },
    })
    rejects(p, 'network.disconnected')
  })
  it('explicitly marks an unconnected base plate unsimulated', () => {
    const p = compound(),
      plate = library.create('plate.v1')
    p.instances.push(plate)
    const a = solveNetwork(p)
    expect(a.components.at(-1)).toEqual({ instanceId: plate.id, state: 'unsimulated', ports: [] })
    expect(a.issues[0].code).toBe('component.unsimulated')
  })
  it('invalidates an edited project and restores output on undo', () => {
    const s = editor(compound()),
      next = execute(s, {
        type: 'pose',
        id: 'output',
        pose: { position: [140.1, 0, 20], rotation: [0, 0, 3] },
      })
    rejects(next.project, 'mesh.distance')
    expect(solveNetwork(undo(next).project).result?.outputRpm).toBe(200)
  })
  it('empty assemblies have no numerical output', () =>
    expect(solveNetwork(emptyAssembly()).status).toBe('empty'))
})
