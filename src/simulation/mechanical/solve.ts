import { EngineeringProject, SimulationResult, type ValidationIssue } from '../../core/schemas/model'
import { dimensions } from '../../core/components/spur'
import { resolvePair } from '../../core/connections/pair'

export interface Analysis { issues: ValidationIssue[]; result: SimulationResult | null }
export function solve(value: unknown): Analysis {
  const issues: ValidationIssue[] = []
  const report = (code: string, path: string, message: string, severity: ValidationIssue['severity'] = 'error') =>
    issues.push({ version: 1, code, path, message, severity })
  const parsed = EngineeringProject.safeParse(value)
  if (!parsed.success) {
    for (const problem of parsed.error.issues) {
      const field = String(problem.path.at(-1) ?? 'project')
      report('invalid.' + field, problem.path.join('.'), field + ' — ' + problem.message)
    }
    return { issues, result: null }
  }
  const project = parsed.data
  const pair = resolvePair(project)
  if (!pair) {
    report('mesh.endpoint', 'connections', 'Connect two distinct supported spur gears through their mesh ports.')
    return { issues, result: null }
  }
  const a = pair.driver.properties, b = pair.driven.properties
  const driver = dimensions(a), driven = dimensions(b)
  for (const gear of [pair.driver, pair.driven]) {
    if (gear.properties.boreMm >= dimensions(gear.properties).rootMm)
      report('gear.bore', gear.id, 'Bore must be smaller than the root diameter.')
    if (gear.properties.teeth < 17)
      report('gear.undercut', gear.id, 'Below 17 teeth, a standard 20° gear is susceptible to undercutting.', 'warning')
  }
  if (Math.abs(a.moduleMm - b.moduleMm) > 1e-9)
    report('mesh.module', 'connections', 'Both gear modules must match.')
  const centerDistanceMm = (driver.pitchMm + driven.pitchMm) / 2
  const specified = pair.connection.centerDistanceMm
  if (specified !== null && Math.abs(specified - centerDistanceMm) > 1e-6)
    report('mesh.distance', pair.connection.id, 'Specified center distance differs from nominal.')
  if (issues.some(i => i.severity === 'error')) return { issues, result: null }
  const { inputRpm, torqueNm, efficiency } = project.input
  const ratio = b.teeth / a.teeth
  const inputPowerW = torqueNm * Math.abs(inputRpm) * (2 * Math.PI / 60)
  const outputPowerW = inputPowerW * efficiency
  const result = SimulationResult.safeParse({ version: 1, driver, driven, ratio, centerDistanceMm,
    inputRpm, outputRpm: -inputRpm / ratio, outputTorqueNm: torqueNm * ratio * efficiency,
    inputPowerW, outputPowerW, lossW: inputPowerW - outputPowerW })
  if (!result.success) report('solver.overflow', 'input', 'Result exceeds the finite numerical range.')
  return { issues, result: result.data ?? null }
}
export const playbackRate = 0.025
export function rotationRad(rpm: number, elapsedSeconds: number) {
  return ((rpm / 60 * playbackRate * elapsedSeconds) % 1) * 2 * Math.PI
}
