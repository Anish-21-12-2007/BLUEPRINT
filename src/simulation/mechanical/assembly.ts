import type { EngineeringProject } from '../../core/schemas/assembly'
import type { SimulationResult } from '../../core/schemas/model'
import { assess, pairAnalysis } from '../../core/connections/assembly'
export interface AssemblyAnalysis {
  result: SimulationResult | null
  message: string
}
export function analyzeAssembly(p: EngineeringProject): AssemblyAnalysis {
  if (!p.instances.length) return { result: null, message: 'Empty assembly' }
  if (
    p.instances.length !== 2 ||
    p.connections.length !== 1 ||
    p.connections[0].kind !== 'external-mesh'
  )
    return {
      result: null,
      message: 'Simulation supports exactly two spur gears joined by one external mesh.',
    }
  const c = p.connections[0],
    error = assess(p, c)
  if (error) return { result: null, message: error }
  const analysis = pairAnalysis(p, c)
  return {
    result: analysis.result,
    message: analysis.issues.map((i) => i.message).join(' ') || 'Gear pair ready',
  }
}
