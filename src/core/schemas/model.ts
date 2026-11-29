import { z } from 'zod'

const version = z.literal(1)
const id = z.string().min(1)
export const FunctionalPort = z.object({ version, id, kind: z.literal('rotary'), axis: z.literal('Z') })
export const ComponentDefinition = z.object({
  version, id, ports: z.array(FunctionalPort), geometry: z.literal('involute-extrusion'),
  behavior: z.literal('external-spur')
})
export const GearProperties = z.object({
  teeth: z.number().int().min(3).max(200), moduleMm: z.number().min(0.1).max(20),
  faceWidthMm: z.number().positive().max(200), boreMm: z.number().nonnegative(),
  pressureAngleDeg: z.literal(20), profileShift: z.literal(0)
})
export type GearProperties = z.infer<typeof GearProperties>
export const ComponentInstance = z.object({ version, id, definitionId: id, properties: GearProperties })
const endpoint = z.object({ instanceId: id, portId: id })
export const MechanicalConnection = z.object({
  version, id, kind: z.literal('external-mesh'), driver: endpoint, driven: endpoint,
  centerDistanceMm: z.number().positive().nullable()
})
export const SimulationInput = z.object({
  version, inputRpm: z.number(), torqueNm: z.number().nonnegative(), efficiency: z.number().min(0).max(1)
})
export const EngineeringProject = z.object({
  version, id, instances: z.array(ComponentInstance).length(2),
  connections: z.array(MechanicalConnection).length(1), input: SimulationInput
})
export type EngineeringProject = z.infer<typeof EngineeringProject>
export const ValidationIssue = z.object({ version, code: id, path: z.string(), severity: z.enum(['error','warning']), message: id })
export type ValidationIssue = z.infer<typeof ValidationIssue>
export const Dimensions = z.object({ pitchMm: z.number(), outsideMm: z.number(), rootMm: z.number(), baseMm: z.number() })
export const SimulationResult = z.object({
  version, driver: Dimensions, driven: Dimensions, centerDistanceMm: z.number().positive(),
  ratio: z.number().positive(), inputRpm: z.number(), outputRpm: z.number(),
  outputTorqueNm: z.number().nonnegative(), inputPowerW: z.number().nonnegative(),
  outputPowerW: z.number().nonnegative(), lossW: z.number().nonnegative()
})
export type SimulationResult = z.infer<typeof SimulationResult>
