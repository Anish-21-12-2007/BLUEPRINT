import { registerAccessories } from './accessories'
import { z } from 'zod'
import { GearProperties } from '../schemas/model'
import { dimensions } from './spur'
import type { Instance } from '../schemas/assembly'

export interface Port {
  id: string
  kind: 'mesh' | 'shaft' | 'bore'
  diameterKey?: string
}
export interface Definition {
  id: string
  name: string
  geometry: string
  simulation: 'gear-pair' | 'metadata' | 'rigid' | 'support' | 'prescribed'
  defaults: Record<string, number>
  schema: z.ZodType<Record<string, number>>
  ports: Port[]
  fields: Record<string, [label: string, unit: string]>
}
export class ComponentRegistry {
  private definitions = new Map<string, Definition>()
  register(def: Definition) {
    if (this.definitions.has(def.id)) throw Error('Duplicate definition ' + def.id)
    def.schema.parse(def.defaults)
    if (new Set(def.ports.map((p) => p.id)).size !== def.ports.length)
      throw Error('Duplicate port identifier')
    for (const port of def.ports) {
      if (
        port.kind !== 'mesh' &&
        (!port.diameterKey || !Number.isFinite(def.defaults[port.diameterKey]))
      )
        throw Error('Port ' + port.id + ' requires a nominal diameter property.')
    }
    this.definitions.set(def.id, def)
  }
  list() {
    return Array.from(this.definitions.values())
  }
  get(id: string) {
    const d = this.definitions.get(id)
    if (!d) throw Error('Unknown component ' + id)
    return d
  }
  create(id: string, name?: string): Instance {
    const d = this.get(id)
    return {
      id: crypto.randomUUID(),
      name: name ?? d.name,
      definitionId: id,
      visible: true,
      properties: { ...d.defaults },
      pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
    }
  }
}
export const library = new ComponentRegistry()
const size = z.number().positive().max(10000)
const bore: Port = { id: 'bore', kind: 'bore', diameterKey: 'boreMm' }
const shaft: Port = { id: 'journal', kind: 'shaft', diameterKey: 'diameterMm' }
const ring = z
  .strictObject({ diameterMm: size, boreMm: size, lengthMm: size })
  .refine((p) => p.boreMm < p.diameterMm, {
    message: 'Bore must be smaller than the outside diameter.',
  })
const cylinderFields: Definition['fields'] = {
  diameterMm: ['Diameter', 'mm'],
  lengthMm: ['Length', 'mm'],
}
library.register({
  id: 'spur.v1',
  name: 'Spur gear',
  geometry: 'spur',
  simulation: 'gear-pair',
  schema: GearProperties.strict().refine((p) => p.boreMm < dimensions(p).rootMm, {
    message: 'Bore must be smaller than the root diameter.',
  }),
  defaults: {
    teeth: 20,
    moduleMm: 2,
    faceWidthMm: 8,
    boreMm: 10,
    pressureAngleDeg: 20,
    profileShift: 0,
  },
  ports: [{ id: 'mesh', kind: 'mesh' }, bore],
  fields: {
    teeth: ['Tooth count', 'T'],
    moduleMm: ['Module', 'mm'],
    faceWidthMm: ['Face width', 'mm'],
    boreMm: ['Bore diameter', 'mm'],
  },
})
library.register({
  id: 'shaft.v1',
  name: 'Shaft',
  geometry: 'shaft',
  simulation: 'rigid',
  ports: [shaft],
  schema: z.strictObject({ diameterMm: size, lengthMm: size }),
  defaults: { diameterMm: 10, lengthMm: 60 },
  fields: cylinderFields,
})
for (const [id, name, diameter, length] of [
  ['bearing', 'Bearing', 26, 8],
  ['coupling', 'Rigid coupling', 22, 25],
] as const)
  library.register({
    id: id + '.v1',
    name,
    geometry: id,
    simulation: id === 'bearing' ? 'support' : 'rigid',
    ports: [bore],
    schema: ring,
    defaults: { diameterMm: diameter, lengthMm: length, boreMm: 10 },
    fields: { ...cylinderFields, boreMm: ['Bore diameter', 'mm'] },
  })
library.register({
  id: 'drive.v1',
  name: 'Rotational drive',
  geometry: 'drive',
  simulation: 'prescribed',
  ports: [{ ...shaft, id: 'output' }],
  schema: z.strictObject({
    diameterMm: size,
    speedRpm: z.number(),
    torqueNm: z.number().nonnegative(),
  }),
  defaults: { diameterMm: 10, speedRpm: 1200, torqueNm: 1 },
  fields: {
    diameterMm: ['Output shaft Ø', 'mm'],
    speedRpm: ['Prescribed speed', 'rpm'],
    torqueNm: ['Prescribed torque', 'N·m'],
  },
})
library.register({
  id: 'plate.v1',
  name: 'Base plate',
  geometry: 'plate',
  simulation: 'metadata',
  ports: [],
  schema: z.strictObject({ widthMm: size, lengthMm: size, thicknessMm: size }),
  defaults: { widthMm: 60, lengthMm: 100, thicknessMm: 6 },
  fields: {
    widthMm: ['Width', 'mm'],
    lengthMm: ['Length', 'mm'],
    thicknessMm: ['Thickness', 'mm'],
  },
})
registerAccessories(library)
