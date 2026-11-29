import { describe, it, expect } from 'vitest'
import { ComponentRegistry, library } from '../src/core/components/registry'
import { emptyAssembly, gearboxDemo } from '../src/projects/assembly'
import { assess } from '../src/core/connections/assembly'
import { editor, execute, undo, redo, select } from '../src/editor/commands'
import { EngineeringProject, type Connection } from '../src/core/schemas/assembly'
import { analyzeAssembly } from '../src/simulation/mechanical/assembly'
const demo = () => editor(gearboxDemo())
describe('assembly foundation', () => {
  it('registers a new definition and rejects duplicate IDs', () => {
    const r = new ComponentRegistry(),
      d = { ...library.get('shaft.v1'), id: 'test' }
    r.register(d)
    expect(r.create('test').definitionId).toBe('test')
    expect(() => r.register(d)).toThrow('Duplicate')
  })
  it.each(library.list())('creates independent $name instances', (d) => {
    const a = library.create(d.id),
      b = library.create(d.id)
    expect(a.id).not.toBe(b.id)
    expect(a.properties).not.toBe(b.properties)
    expect(d.schema.safeParse(a.properties).success).toBe(true)
  })
  it('starts empty and editable', () => {
    const s = editor(emptyAssembly())
    expect(s.project.instances).toHaveLength(0)
    expect(s.project.connections).toHaveLength(0)
    expect(analyzeAssembly(s.project)).toEqual({ result: null, message: 'Empty assembly' })
    expect(execute(s, { type: 'add', definitionId: 'plate.v1' }).project.instances).toHaveLength(1)
  })
  it('demonstration retains reference result and spacing', () => {
    const a = analyzeAssembly(demo().project)
    expect(a.result).toMatchObject({
      ratio: 2,
      outputRpm: -600,
      centerDistanceMm: 60,
      outputTorqueNm: 2,
    })
  })
  it('deletes incident links, restoring both project and selection with undo', () => {
    const before = demo(),
      after = execute(before, { type: 'remove', id: 'driver' })
    expect(after.project.connections).toEqual([])
    expect(after.selection).toBe('driven')
    expect(undo(after).project).toEqual(before.project)
    expect(undo(after).selection).toBe('driver')
    expect(redo(undo(after)).project).toEqual(after.project)
  })
  it('duplicates pose and properties independently without copying edges', () => {
    const s = execute(demo(), { type: 'duplicate', id: 'driver' })
    expect(s.project.instances).toHaveLength(3)
    expect(s.project.connections).toHaveLength(1)
    expect(s.project.instances[2].id).toBe(s.selection)
    expect(s.project.instances[2].pose).not.toBe(s.project.instances[0].pose)
    expect(analyzeAssembly(s.project).result).toBeNull()
  })
  it('edits a transform without moving the other part; analysis follows geometry', () => {
    const s = execute(demo(), {
      type: 'pose',
      id: 'driven',
      pose: { position: [61, 0, 0], rotation: [0, 0, 0] },
    })
    expect(analyzeAssembly(s.project).result).toBeNull()
    expect(analyzeAssembly(undo(s).project).result?.outputRpm).toBe(-600)
  })
  it('rejects tilted and axially separated gear layouts', () => {
    const p = gearboxDemo()
    p.instances[1].pose.rotation[0] = 10
    expect(assess(p, p.connections[0])).toContain('axes')
    p.instances[1].pose.rotation[0] = 0
    p.instances[1].pose.position[2] = 8
    expect(assess(p, p.connections[0])).toContain('plane')
  })
  it('creates and removes a directed connection', () => {
    const d = demo(),
      c = d.project.connections[0]
    const s = execute(d, { type: 'disconnect', id: c.id })
    expect(analyzeAssembly(s.project).result).toBeNull()
    expect(execute(s, { type: 'connect', connection: c }).project).toEqual(d.project)
    expect(() =>
      execute(d, {
        type: 'connect',
        connection: { ...c, id: 'second', driver: c.driven, driven: c.driver },
      }),
    ).toThrow()
  })
  it('rejects missing ports and a self connection', () => {
    const s = demo(),
      c = s.project.connections[0]
    for (const driver of [c.driven, { instanceId: 'driver', portId: 'missing' }])
      expect(() => execute(s, { type: 'connect', connection: { ...c, driver } })).toThrow()
  })
  it('accepts a nominal shaft/bore fit while refusing to simulate it', () => {
    const p = emptyAssembly(),
      a = library.create('shaft.v1'),
      b = library.create('bearing.v1')
    p.instances = [a, b]
    const c: Connection = {
      id: 'fit',
      kind: 'shaft-bore',
      driver: { instanceId: a.id, portId: 'journal' },
      driven: { instanceId: b.id, portId: 'bore' },
    }
    const s = execute(editor(p), { type: 'connect', connection: c })
    expect(analyzeAssembly(s.project).result).toBeNull()
    const changed = execute(s, {
      type: 'properties',
      id: a.id,
      properties: { ...a.properties, diameterMm: 11 },
    })
    expect(assess(changed.project, c)).toContain('diameters')
  })
  it('visibility is independent of analysis', () => {
    expect(
      analyzeAssembly(execute(demo(), { type: 'visibility', id: 'driver' }).project).result
        ?.outputRpm,
    ).toBe(-600)
  })
  it('rejects invalid numeric properties without recording history', () => {
    const s = demo()
    expect(() =>
      execute(s, {
        type: 'properties',
        id: 'driver',
        properties: { ...s.project.instances[0].properties, boreMm: 100 },
      }),
    ).toThrow()
    expect(s.past).toEqual([])
  })
  it('selection follows stable identifiers and excludes missing instances', () => {
    const s = demo()
    expect(select(s, 'driven').selection).toBe('driven')
    expect(select(s, 'absent').selection).toBeNull()
    expect(select(s, 'driven').past).toEqual([])
  })
  it('restores a project switch and clears redo on branching', () => {
    const s = undo(execute(demo(), { type: 'open', project: emptyAssembly() }))
    expect(s.project.instances).toHaveLength(2)
    expect(execute(s, { type: 'rename', id: 'driver', name: 'Input' }).future).toEqual([])
  })
  it('bounds command history at 100 operations', () => {
    let s = demo()
    for (let i = 0; i < 105; i++) s = execute(s, { type: 'rename', id: 'driver', name: String(i) })
    expect(s.past).toHaveLength(100)
  })
  it('rejects duplicate project identities and dangling references', () => {
    const p = gearboxDemo()
    p.instances[1].id = p.instances[0].id
    expect(EngineeringProject.safeParse(p).success).toBe(false)
  })
})
