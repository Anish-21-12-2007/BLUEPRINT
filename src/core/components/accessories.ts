import { z } from 'zod'
import type { ComponentRegistry, Definition } from './registry'
const length = z.number().positive().max(10000)
const block = z.strictObject({ widthMm: length, lengthMm: length, heightMm: length })
const blockFields: Definition['fields'] = {
  widthMm: ['Width', 'mm'],
  lengthMm: ['Length', 'mm'],
  heightMm: ['Height', 'mm'],
}
const sleeve = z
  .strictObject({ diameterMm: length, boreMm: length, lengthMm: length })
  .refine((p) => p.boreMm < p.diameterMm, 'Bore must fit inside the outside diameter.')
export function registerAccessories(registry: ComponentRegistry) {
  const register = (
    id: string,
    name: string,
    defaults: Definition['defaults'],
    schema: Definition['schema'],
    fields: Definition['fields'],
  ) =>
    registry.register({
      id: id + '.v1',
      geometry: id,
      name,
      defaults,
      schema,
      fields,
      simulation: 'metadata',
      ports: [],
    })
  for (const [id, name, d, l] of [
    ['spacer', 'Tubular spacer', 16, 12],
    ['collar', 'Shaft collar', 24, 10],
  ] as const)
    register(id, name, { diameterMm: d, boreMm: 10, lengthMm: l }, sleeve, {
      diameterMm: ['Outside diameter', 'mm'],
      boreMm: ['Clear bore', 'mm'],
      lengthMm: ['Length', 'mm'],
    })
  register(
    'bracket',
    'Angle bracket',
    { widthMm: 30, lengthMm: 40, heightMm: 30, wallMm: 4 },
    block
      .extend({ wallMm: length })
      .refine((p) => p.wallMm < Math.min(p.heightMm, p.lengthMm) / 2, 'Reduce the wall thickness.'),
    { ...blockFields, wallMm: ['Wall thickness', 'mm'] },
  )
  register(
    'block',
    'Support block',
    { widthMm: 32, lengthMm: 24, heightMm: 30, boreMm: 10 },
    block
      .extend({ boreMm: length })
      .refine(
        (p) => p.boreMm < Math.min(p.widthMm, p.heightMm) * 0.8,
        'Bore exceeds the support section.',
      ),
    { ...blockFields, boreMm: ['Clear bore', 'mm'] },
  )
  register(
    'housing',
    'Open housing',
    { widthMm: 48, lengthMm: 64, heightMm: 28, wallMm: 3 },
    block
      .extend({ wallMm: length })
      .refine(
        (p) => p.wallMm < Math.min(p.widthMm / 2, p.lengthMm / 2, p.heightMm),
        'Reduce the wall thickness.',
      ),
    { ...blockFields, wallMm: ['Wall thickness', 'mm'] },
  )
  register(
    'bolt',
    'Hex bolt',
    { diameterMm: 6, lengthMm: 25 },
    z.strictObject({ diameterMm: length, lengthMm: length }),
    { diameterMm: ['Shank diameter', 'mm'], lengthMm: ['Under-head length', 'mm'] },
  )
  register('imported', 'Imported model', {}, z.strictObject({}), {})
}
