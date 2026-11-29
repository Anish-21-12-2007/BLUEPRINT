import { library } from './registry'
export type CatalogEntry = {
  id: string
  definitionId: string
  name: string
  category: string
  description: string
  support: string
  properties?: Record<string, number>
}
const descriptions: Record<string, [category: string, description: string, support: string]> = {
  spur: ['Transmission', 'External involute spur gear with a centred bore.', 'Mesh solver'],
  shaft: ['Transmission', 'Solid cylindrical journal on the local Z axis.', 'Rigid rotation'],
  coupling: ['Transmission', 'Rigid sleeve joining coaxial journals.', 'Rigid rotation'],
  bearing: [
    'Supports',
    'Open bearing with inner race, outer race and rolling elements.',
    'Support fit',
  ],
  drive: ['Drives', 'Prescribed rotary source with an independent output journal.', 'Drive solver'],
  plate: ['Structure', 'Four-hole mounting plate.', 'Structural geometry'],
  spacer: ['Hardware', 'Tubular standoff with an axial clearance bore.', 'Visual only'],
  collar: ['Hardware', 'Slotted collar for layout around a shaft.', 'Visual only'],
  bracket: ['Structure', 'Two drilled perpendicular mounting flanges.', 'Structural geometry'],
  block: ['Supports', 'Pedestal with a cross bore along Y.', 'Structural geometry'],
  housing: ['Structure', 'Open enclosure with a floor and four walls.', 'Structural geometry'],
  bolt: ['Hardware', 'Hexagonal head and plain shank. Thread form unspecified.', 'Visual only'],
}
export function catalog(): CatalogEntry[] {
  const native = library
    .list()
    .filter((d) => d.id !== 'imported.v1')
    .map((d) => {
      const [category, description, support] = descriptions[d.geometry] ?? [
        'Other',
        d.name,
        'See definition',
      ]
      return { id: d.id, definitionId: d.id, name: d.name, category, description, support }
    })
  const preset = (
    id: string,
    def: string,
    name: string,
    properties: Record<string, number>,
    description: string,
  ) => ({
    ...native.find((d) => d.definitionId === def)!,
    id,
    name,
    properties,
    description,
  })
  return [
    ...native,
    preset(
      'spur.40t-m2',
      'spur.v1',
      '40T wheel · module 2',
      { teeth: 40 },
      '80 mm pitch diameter, 10 mm bore.',
    ),
    preset(
      'spur.60t-m2',
      'spur.v1',
      '60T wheel · module 2',
      { teeth: 60 },
      '120 mm pitch diameter, 10 mm bore.',
    ),
    preset(
      'shaft.12x80',
      'shaft.v1',
      '12 × 80 mm shaft',
      { diameterMm: 12, lengthMm: 80 },
      'Long journal for 12 mm bores.',
    ),
    preset(
      'bearing.12x28',
      'bearing.v1',
      '12 × 28 mm bearing',
      { boreMm: 12, diameterMm: 28, lengthMm: 8 },
      '12 mm nominal bore, 8 mm face width.',
    ),
  ]
}
