import { z } from 'zod'
import { SimulationInput } from './model'

const id = z.string().min(1)
export const Vector = z.tuple([z.number(), z.number(), z.number()])
export type Vector = z.infer<typeof Vector>
export const Pose = z.object({ position: Vector, rotation: Vector })
export type Pose = z.infer<typeof Pose>
export function acceptsAppearance(definitionId: string) {
  return ['spur.v1', 'shaft.v1', 'coupling.v1', 'bearing.v1', 'plate.v1'].includes(definitionId)
}
export const AssetId = z
  .uuid()
  .refine((id) => id === id.toLowerCase(), 'Use a lowercase asset UUID.')
export const AssetRecord = z
  .object({
    assetId: AssetId,
    kind: z.literal('glb'),
    relativePath: z.string(),
    name: z.string().trim().min(1).max(120),
    byteLength: z.number().int().positive(),
    triangles: z.number().int().positive(),
    meshes: z.number().int().positive(),
    sizeMm: Vector.refine((v) => v.every((n) => n >= 0)),
  })
  .refine((a) => a.relativePath === 'assets/' + a.assetId + '.glb', 'Invalid canonical asset path.')
export type AssetRecord = z.infer<typeof AssetRecord>
export const VisualAlignment = z.object({
  scale: z.number().min(0.000001).max(1000000),
  rotation: Vector,
  offsetMm: Vector,
})
export type VisualAlignment = z.infer<typeof VisualAlignment>
export const Instance = z.object({
  visualAssetId: AssetId.optional(),
  visualAlignment: VisualAlignment.optional(),
  id,
  definitionId: id,
  name: z.string().trim().min(1).max(100),
  visible: z.boolean(),
  pose: Pose,
  properties: z.record(z.string(), z.number()),
})
export type Instance = z.infer<typeof Instance>
export const Endpoint = z.object({ instanceId: id, portId: id })
export type Endpoint = z.infer<typeof Endpoint>
export const Connection = z.object({
  id,
  kind: z.enum(['external-mesh', 'shaft-bore']),
  driver: Endpoint,
  driven: Endpoint,
  efficiency: z.number().min(0).max(1).optional(),
})
export type Connection = z.infer<typeof Connection>
const AssemblyV3 = z
  .object({
    version: z.literal(3),
    assets: z.array(AssetRecord),
    id,
    name: z.string().trim().min(1),
    instances: z.array(Instance),
    connections: z.array(Connection),
    input: SimulationInput,
  })
  .superRefine((p, ctx) => {
    for (const rows of [p.instances, p.connections]) {
      if (new Set(rows.map((r) => r.id)).size !== rows.length)
        ctx.addIssue({ code: 'custom', message: 'Identifiers must be unique within a collection.' })
    }
    const assetIds = new Set(p.assets.map((a) => a.assetId))
    if (assetIds.size !== p.assets.length)
      ctx.addIssue({ code: 'custom', message: 'Duplicate asset IDs.' })
    for (const i of p.instances) {
      if (i.visualAssetId && i.definitionId !== 'imported.v1' && !acceptsAppearance(i.definitionId))
        ctx.addIssue({ code: 'custom', message: 'Unsupported appearance target ' + i.name })
      if (i.visualAssetId && !assetIds.has(i.visualAssetId))
        ctx.addIssue({ code: 'custom', message: 'Missing asset record for ' + i.name })
      if ((i.definitionId === 'imported.v1' || i.visualAlignment) && !i.visualAssetId)
        ctx.addIssue({ code: 'custom', message: 'Missing visual asset ID on ' + i.name })
    }
    const ids = new Set(p.instances.map((i) => i.id))
    for (const c of p.connections)
      if (![c.driver, c.driven].every((e) => ids.has(e.instanceId)))
        ctx.addIssue({ code: 'custom', message: 'Connection refers to a missing component.' })
  })
// All public ingestion paths, including the solver, dispatch legacy documents here.
export const EngineeringProject = z.preprocess((value) => {
  if (value && typeof value === 'object' && 'version' in value && value.version === 2)
    return { ...value, version: 3, assets: [] }
  return value
}, AssemblyV3)
export type EngineeringProject = z.infer<typeof EngineeringProject>
