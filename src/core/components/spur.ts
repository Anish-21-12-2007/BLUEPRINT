import { ComponentDefinition, type GearProperties } from '../schemas/model'
export const spur = ComponentDefinition.parse({
  version: 1, id: 'spur.v1', geometry: 'involute-extrusion', behavior: 'external-spur',
  ports: [{ version: 1, id: 'mesh', kind: 'rotary', axis: 'Z' }]
})
export function dimensions(g: GearProperties) {
  const pitchMm = g.moduleMm * g.teeth
  return { pitchMm, outsideMm: g.moduleMm * (g.teeth + 2), rootMm: g.moduleMm * (g.teeth - 2.5),
    baseMm: pitchMm * Math.cos(g.pressureAngleDeg * Math.PI / 180) }
}
