import { library } from '../components/registry'
import { dimensions } from '../components/spur'
import { portFrame, relativePorts } from '../connections/frames'
import type { Connection, EngineeringProject, Instance } from '../schemas/assembly'
import { emptyAssembly } from '../../projects/assembly'
import { solveNetwork, type NetworkAnalysis } from '../../simulation/mechanical/network'
import { projectRevision } from './context'
import {
  type EngineeringProposal,
  type ProposalOperation,
  type ProposalValidationResult,
  validateProposal,
} from './proposals'

export interface TransmissionDesignSpec {
  inputRpm: number
  targetOutputRpm?: number
  targetRatio?: number
  inputTorqueNm?: number
  stages?: number
  minTeeth?: number
  maxTeeth?: number
  moduleMm?: number
  faceWidthMm?: number
  boreMm?: number
  efficiency?: number
  stageEfficiencies?: number[]
  projectName?: string
  includeSupports?: boolean
  toothPair?: [driverTeeth: number, drivenTeeth: number]
}

export type TransmissionDesignErrorCode =
  | 'invalid-input'
  | 'unsupported-stages'
  | 'unsupported-direction'
  | 'unachievable-ratio'
  | 'invalid-geometry'
  | 'solver-rejected'

export interface GearDimensionsSummary {
  pitchMm: number
  outsideMm: number
  rootMm: number
  baseMm: number
}

export interface DesignedGearStage {
  stageIndex: number
  driverTeeth: number
  drivenTeeth: number
  ratio: number
  efficiency: number
  centerDistanceMm: number
  driverDimensions: GearDimensionsSummary
  drivenDimensions: GearDimensionsSummary
  inputRpm: number
  outputRpm: number
  outputTorqueNm: number
  outputPowerW: number
}

export interface TransmissionDesignSuccess {
  ok: true
  stageCount: 1 | 2
  moduleMm: number
  faceWidthMm: number
  boreMm: number
  pressureAngleDeg: 20
  inputRpm: number
  inputTorqueNm: number
  targetRatio: number
  achievedRatio: number
  stages: DesignedGearStage[]
  summary: NonNullable<NetworkAnalysis['result']>
  project: EngineeringProject
  analysis: NetworkAnalysis
}

export interface TransmissionDesignFailure {
  ok: false
  code: TransmissionDesignErrorCode
  error: string
}

export type TransmissionDesignResult = TransmissionDesignSuccess | TransmissionDesignFailure

export type TransmissionProposalResult =
  | {
      ok: true
      proposal: EngineeringProposal
      design: TransmissionDesignSuccess
      validation: ProposalValidationResult
    }
  | TransmissionDesignFailure

interface ToothPair {
  driverTeeth: number
  drivenTeeth: number
  p: number
  q: number
  ratio: number
  undercutCount: number
  below20Count: number
  toothSum: number
}

interface TwoStageCandidate {
  s1: ToothPair
  s2: ToothPair
  score: [number, number, number, number, number, number, number, number, number, number, number]
}

interface ComponentBlueprint {
  ref: string
  definitionId: string
  name: string
  pose: { position: [number, number, number]; rotation: [number, number, number] }
  properties: Record<string, number>
}

interface ConnectionBlueprint {
  id: string
  kind: Connection['kind']
  driver: { ref: string; portId: string }
  driven: { ref: string; portId: string }
  efficiency?: number
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y !== 0) {
    const t = x % y
    x = y
    y = t
  }
  return x || 1
}

function bestRationalWithinDenominator(target: number, maxDenom: number): [number, number] {
  let p0 = 0
  let q0 = 1
  let p1 = 1
  let q1 = 0
  let rem = target
  for (let iter = 0; iter < 64; iter++) {
    const a = Math.floor(rem)
    const p2 = a * p1 + p0
    const q2 = a * q1 + q0
    if (q2 > maxDenom) break
    p0 = p1
    q0 = q1
    p1 = p2
    q1 = q2
    const frac = rem - a
    if (frac < 1e-12) break
    rem = 1 / frac
  }
  return [p1, q1]
}

function compareTuples(a: readonly number[], b: readonly number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] - b[i]
  }
  return 0
}

function isCleanStageRatio(ratio: number): boolean {
  const mag = ratio >= 1 ? ratio : 1 / ratio
  return Math.abs(mag - Math.round(mag)) < 1e-9
}

function makeToothPair(driverTeeth: number, drivenTeeth: number): ToothPair {
  const d = gcd(drivenTeeth, driverTeeth)
  return {
    driverTeeth,
    drivenTeeth,
    p: drivenTeeth / d,
    q: driverTeeth / d,
    ratio: drivenTeeth / driverTeeth,
    undercutCount: (driverTeeth < 17 ? 1 : 0) + (drivenTeeth < 17 ? 1 : 0),
    below20Count: (driverTeeth < 20 ? 1 : 0) + (drivenTeeth < 20 ? 1 : 0),
    toothSum: driverTeeth + drivenTeeth,
  }
}

function isBetterPair(candidate: ToothPair, current: ToothPair): boolean {
  return (
    compareTuples(
      [
        candidate.undercutCount,
        candidate.below20Count,
        candidate.toothSum,
        candidate.driverTeeth,
        candidate.drivenTeeth,
      ],
      [
        current.undercutCount,
        current.below20Count,
        current.toothSum,
        current.driverTeeth,
        current.drivenTeeth,
      ],
    ) < 0
  )
}

function findSingleStage(validTeeth: number[], targetRatio: number): ToothPair | null {
  const tol = 1e-9 * Math.max(1, targetRatio)
  const validSet = new Set(validTeeth)
  let best: ToothPair | null = null
  for (const z1 of validTeeth) {
    const z2 = Math.round(z1 * targetRatio)
    if (!validSet.has(z2)) continue
    if (Math.abs(z2 / z1 - targetRatio) > tol) continue
    const pair = makeToothPair(z1, z2)
    if (!best || isBetterPair(pair, best)) {
      best = pair
    }
  }
  return best
}

function findTwoStage(
  validTeeth: number[],
  targetRatio: number,
  maxTeeth: number,
): [ToothPair, ToothPair] | null {
  const tol = 1e-9 * Math.max(1, targetRatio)
  const byRatio = new Map<string, ToothPair>()
  for (const z1 of validTeeth) {
    for (const z2 of validTeeth) {
      const pair = makeToothPair(z1, z2)
      const key = `${pair.p}/${pair.q}`
      const existing = byRatio.get(key)
      if (!existing || isBetterPair(pair, existing)) {
        byRatio.set(key, pair)
      }
    }
  }

  let best: TwoStageCandidate | null = null
  for (const s1 of byRatio.values()) {
    const neededR2 = (targetRatio * s1.q) / s1.p
    const [p2, q2] = bestRationalWithinDenominator(neededR2, maxTeeth)
    if (q2 <= 0 || p2 <= 0) continue
    const s2 = byRatio.get(`${p2}/${q2}`)
    if (!s2) continue
    const achieved = s1.ratio * s2.ratio
    if (Math.abs(achieved - targetRatio) > tol) continue

    const undercutCount = s1.undercutCount + s2.undercutCount
    const below20Count = s1.below20Count + s2.below20Count
    const nonMonotonic =
      (targetRatio >= 1 && s1.ratio >= 1 && s2.ratio >= 1) ||
      (targetRatio <= 1 && s1.ratio <= 1 && s2.ratio <= 1)
        ? 0
        : 1
    const nonIntegerRatios =
      (isCleanStageRatio(s1.ratio) ? 0 : 1) + (isCleanStageRatio(s2.ratio) ? 0 : 1)
    const wrongOrder =
      targetRatio >= 1 ? (s1.ratio <= s2.ratio ? 0 : 1) : s1.ratio >= s2.ratio ? 0 : 1
    const balancePenalty = Math.round(Math.abs(Math.log(s2.ratio / s1.ratio)) * 1e6)
    const totalTeeth = s1.toothSum + s2.toothSum

    const score: TwoStageCandidate['score'] = [
      undercutCount,
      below20Count,
      nonMonotonic,
      nonIntegerRatios,
      wrongOrder,
      balancePenalty,
      totalTeeth,
      s1.driverTeeth,
      s1.drivenTeeth,
      s2.driverTeeth,
      s2.drivenTeeth,
    ]
    if (!best || compareTuples(score, best.score) < 0) {
      best = { s1, s2, score }
    }
  }

  return best ? [best.s1, best.s2] : null
}

function buildBlueprints(params: {
  stageCount: 1 | 2
  stagePairs: ToothPair[]
  stageEfficiencies: number[]
  moduleMm: number
  faceWidthMm: number
  boreMm: number
  inputRpm: number
  inputTorqueNm: number
  includeSupports?: boolean
}): { components: ComponentBlueprint[]; connections: ConnectionBlueprint[] } {
  const {
    stageCount,
    stagePairs,
    stageEfficiencies,
    moduleMm: m,
    faceWidthMm: fw,
    boreMm: d,
    inputRpm,
    inputTorqueNm,
  } = params

  const couplingOd = Math.max(22, Number((d + 12).toFixed(2)))
  const bearingOd = Math.max(26, Number((d + 16).toFixed(2)))
  const couplingLen = Math.max(18, Number((2 * d).toFixed(2)))
  const inputBearingLen = Math.min(8, Math.max(4, fw))
  const zInBearing = -(fw / 2 + inputBearingLen / 2 + 2)
  const zCoup = -(fw / 2 + inputBearingLen + couplingLen / 2 + 4)
  const zDrive = zCoup - 2 * d
  const zShaftStart = zCoup + 1
  const zShaftEnd = fw / 2 + 2
  const inputShaftLen = Number((zShaftEnd - zShaftStart).toFixed(4))
  const zInputShaft = Number(((zShaftStart + zShaftEnd) / 2).toFixed(4))

  const s1 = stagePairs[0]
  const cd1 = ((s1.driverTeeth + s1.drivenTeeth) * m) / 2

  const components: ComponentBlueprint[] = [
    {
      ref: 'motor',
      definitionId: 'drive.v1',
      name: 'Drive',
      pose: { position: [0, 0, zDrive], rotation: [0, 0, 0] },
      properties: { diameterMm: d, speedRpm: inputRpm, torqueNm: inputTorqueNm },
    },
    {
      ref: 'coupling',
      definitionId: 'coupling.v1',
      name: 'Input coupling',
      pose: { position: [0, 0, zCoup], rotation: [0, 0, 0] },
      properties: { diameterMm: couplingOd, boreMm: d, lengthMm: couplingLen },
    },
    {
      ref: 'input-shaft',
      definitionId: 'shaft.v1',
      name: 'Input shaft',
      pose: { position: [0, 0, zInputShaft], rotation: [0, 0, 0] },
      properties: { diameterMm: d, lengthMm: inputShaftLen },
    },
    {
      ref: 'input-bearing',
      definitionId: 'bearing.v1',
      name: 'Input bearing',
      pose: { position: [0, 0, zInBearing], rotation: [0, 0, 0] },
      properties: { diameterMm: bearingOd, boreMm: d, lengthMm: inputBearingLen },
    },
    {
      ref: 'pinion-1',
      definitionId: 'spur.v1',
      name: 'Input pinion',
      pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
      properties: {
        teeth: s1.driverTeeth,
        moduleMm: m,
        faceWidthMm: fw,
        boreMm: d,
        pressureAngleDeg: 20,
        profileShift: 0,
      },
    },
  ]

  const connections: ConnectionBlueprint[] = [
    {
      id: 'conn-motor-coupling',
      kind: 'shaft-bore',
      driver: { ref: 'motor', portId: 'output' },
      driven: { ref: 'coupling', portId: 'bore' },
    },
    {
      id: 'conn-inshaft-coupling',
      kind: 'shaft-bore',
      driver: { ref: 'input-shaft', portId: 'journal' },
      driven: { ref: 'coupling', portId: 'bore' },
    },
    {
      id: 'conn-inshaft-bearing',
      kind: 'shaft-bore',
      driver: { ref: 'input-shaft', portId: 'journal' },
      driven: { ref: 'input-bearing', portId: 'bore' },
    },
    {
      id: 'conn-inshaft-pinion1',
      kind: 'shaft-bore',
      driver: { ref: 'input-shaft', portId: 'journal' },
      driven: { ref: 'pinion-1', portId: 'bore' },
    },
  ]

  if (stageCount === 1) {
    components.push({
      ref: 'output-wheel',
      definitionId: 'spur.v1',
      name: 'Output gear',
      pose: { position: [cd1, 0, 0], rotation: [0, 0, Number((180 / s1.drivenTeeth).toFixed(6))] },
      properties: {
        teeth: s1.drivenTeeth,
        moduleMm: m,
        faceWidthMm: fw,
        boreMm: d,
        pressureAngleDeg: 20,
        profileShift: 0,
      },
    })
    connections.push({
      id: 'conn-mesh-1',
      kind: 'external-mesh',
      driver: { ref: 'pinion-1', portId: 'mesh' },
      driven: { ref: 'output-wheel', portId: 'mesh' },
      efficiency: stageEfficiencies[0],
    })
  } else {
    const s2 = stagePairs[1]
    const cd2 = ((s2.driverTeeth + s2.drivenTeeth) * m) / 2
    const zStage2 = fw + 12
    const countershaftLen = zStage2 + fw + 8
    const counterBearingLen = 6

    components.push(
      {
        ref: 'wheel-1',
        definitionId: 'spur.v1',
        name: 'Intermediate wheel',
        pose: {
          position: [cd1, 0, 0],
          rotation: [0, 0, Number((180 / s1.drivenTeeth).toFixed(6))],
        },
        properties: {
          teeth: s1.drivenTeeth,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        ref: 'countershaft',
        definitionId: 'shaft.v1',
        name: 'Countershaft',
        pose: { position: [cd1, 0, zStage2 / 2], rotation: [0, 0, 0] },
        properties: { diameterMm: d, lengthMm: countershaftLen },
      },
      {
        ref: 'countershaft-bearing',
        definitionId: 'bearing.v1',
        name: 'Countershaft bearing',
        pose: { position: [cd1, 0, zStage2 / 2], rotation: [0, 0, 0] },
        properties: { diameterMm: bearingOd, boreMm: d, lengthMm: counterBearingLen },
      },
      {
        ref: 'pinion-2',
        definitionId: 'spur.v1',
        name: 'Second pinion',
        pose: { position: [cd1, 0, zStage2], rotation: [0, 0, 0] },
        properties: {
          teeth: s2.driverTeeth,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
      {
        ref: 'output-wheel',
        definitionId: 'spur.v1',
        name: 'Output wheel',
        pose: {
          position: [cd1 + cd2, 0, zStage2],
          rotation: [0, 0, Number((180 / s2.drivenTeeth).toFixed(6))],
        },
        properties: {
          teeth: s2.drivenTeeth,
          moduleMm: m,
          faceWidthMm: fw,
          boreMm: d,
          pressureAngleDeg: 20,
          profileShift: 0,
        },
      },
    )

    connections.push(
      {
        id: 'conn-mesh-1',
        kind: 'external-mesh',
        driver: { ref: 'pinion-1', portId: 'mesh' },
        driven: { ref: 'wheel-1', portId: 'mesh' },
        efficiency: stageEfficiencies[0],
      },
      {
        id: 'conn-counter-wheel1',
        kind: 'shaft-bore',
        driver: { ref: 'countershaft', portId: 'journal' },
        driven: { ref: 'wheel-1', portId: 'bore' },
      },
      {
        id: 'conn-counter-pinion2',
        kind: 'shaft-bore',
        driver: { ref: 'countershaft', portId: 'journal' },
        driven: { ref: 'pinion-2', portId: 'bore' },
      },
      {
        id: 'conn-counter-bearing',
        kind: 'shaft-bore',
        driver: { ref: 'countershaft', portId: 'journal' },
        driven: { ref: 'countershaft-bearing', portId: 'bore' },
      },
      {
        id: 'conn-mesh-2',
        kind: 'external-mesh',
        driver: { ref: 'pinion-2', portId: 'mesh' },
        driven: { ref: 'output-wheel', portId: 'mesh' },
        efficiency: stageEfficiencies[1],
      },
    )
  }

  if (params.includeSupports === false && stageCount === 1) {
    return {
      components: components.filter((component) => component.definitionId === 'spur.v1'),
      connections: connections.filter((connection) => connection.kind === 'external-mesh'),
    }
  }
  return { components, connections }
}

function verifyPortGeometry(project: EngineeringProject): string | null {
  const byId = new Map(project.instances.map((i) => [i.id, i]))
  for (const conn of project.connections) {
    const a = byId.get(conn.driver.instanceId)
    const b = byId.get(conn.driven.instanceId)
    if (!a || !b) return `Missing endpoint instance for connection ${conn.id}.`
    const frameA = portFrame(a, conn.driver.portId)
    const frameB = portFrame(b, conn.driven.portId)
    if (frameA.length <= 0 || frameB.length <= 0) {
      return `Invalid port span length on connection ${conn.id}.`
    }
    const rel = relativePorts(a, conn.driver.portId, b, conn.driven.portId)
    if (1 - Math.abs(rel.alignment) > 1e-10) {
      return `Non-parallel port axes on connection ${conn.id}.`
    }
    const expectedRadial =
      conn.kind === 'external-mesh'
        ? ((a.properties.teeth + b.properties.teeth) * a.properties.moduleMm) / 2
        : 0
    if (Math.abs(rel.radial - expectedRadial) > 1e-6) {
      return `Radial spacing mismatch on ${conn.id}: got ${rel.radial}, expected ${expectedRadial}.`
    }
    if (!(rel.overlap > 1e-6)) {
      return `Insufficient axial overlap on ${conn.id}: ${rel.overlap} mm.`
    }
  }
  return null
}

function assembleProjectFromBlueprints(
  components: ComponentBlueprint[],
  connections: ConnectionBlueprint[],
  inputRpm: number,
  inputTorqueNm: number,
  overallEfficiency: number,
  projectName?: string,
): EngineeringProject {
  const project = emptyAssembly()
  project.name = projectName?.trim() || 'Designed spur transmission'
  project.input = {
    version: 1,
    inputRpm,
    torqueNm: inputTorqueNm,
    efficiency: overallEfficiency,
  }

  const instances: Instance[] = components.map((c) => {
    const inst = library.create(c.definitionId, c.name)
    inst.id = c.ref
    inst.pose = {
      position: [...c.pose.position],
      rotation: [...c.pose.rotation],
    }
    inst.properties = library.get(c.definitionId).schema.parse(c.properties)
    return inst
  })

  project.instances = instances
  project.connections = connections.map((c) => ({
    id: c.id,
    kind: c.kind,
    driver: { instanceId: c.driver.ref, portId: c.driver.portId },
    driven: { instanceId: c.driven.ref, portId: c.driven.portId },
    ...(c.efficiency !== undefined ? { efficiency: c.efficiency } : {}),
  }))
  return project
}

function fail(
  code: TransmissionDesignErrorCode,
  error: string,
): TransmissionDesignFailure {
  return { ok: false, code, error }
}

/**
 * Deterministically design a 1- or 2-stage external spur-gear transmission from
 * kinematic, tooth-bound, module, bore, and efficiency requirements, verified
 * against `dimensions()`, `portFrame`/`relativePorts`, and `solveNetwork()`.
 */
export function designSpurTransmission(
  spec: TransmissionDesignSpec,
): TransmissionDesignResult {
  if (!spec || typeof spec !== 'object') {
    return fail('invalid-input', 'Transmission specification object is required.')
  }

  const numericChecks: Array<[string, number | undefined]> = [
    ['inputRpm', spec.inputRpm],
    ['targetOutputRpm', spec.targetOutputRpm],
    ['targetRatio', spec.targetRatio],
    ['inputTorqueNm', spec.inputTorqueNm],
    ['stages', spec.stages],
    ['minTeeth', spec.minTeeth],
    ['maxTeeth', spec.maxTeeth],
    ['moduleMm', spec.moduleMm],
    ['faceWidthMm', spec.faceWidthMm],
    ['boreMm', spec.boreMm],
    ['efficiency', spec.efficiency],
  ]
  for (const [label, val] of numericChecks) {
    if (val !== undefined && (typeof val !== 'number' || !Number.isFinite(val))) {
      return fail('invalid-input', `${label} must be a finite number.`)
    }
  }
  if (spec.stageEfficiencies !== undefined) {
    if (!Array.isArray(spec.stageEfficiencies) || spec.stageEfficiencies.length === 0) {
      return fail('invalid-input', 'stageEfficiencies must be a non-empty array when provided.')
    }
    if (spec.stageEfficiencies.length > 2) {
      return fail(
        'unsupported-stages',
        'Only 1- or 2-stage spur transmissions are supported (received >2 stage efficiencies).',
      )
    }
    for (const eta of spec.stageEfficiencies) {
      if (typeof eta !== 'number' || !Number.isFinite(eta) || eta < 0 || eta > 1) {
        return fail('invalid-input', 'Each stage efficiency must be a finite number in [0, 1].')
      }
    }
  }

  const inputRpm = spec.inputRpm
  const inputTorqueNm = spec.inputTorqueNm ?? 1
  if (inputTorqueNm < 0) {
    return fail('invalid-input', 'inputTorqueNm must be non-negative.')
  }

  if (spec.stages !== undefined) {
    if (!Number.isInteger(spec.stages) || spec.stages < 1 || spec.stages > 2) {
      return fail(
        'unsupported-stages',
        `Unsupported stage count (${spec.stages}). Only 1- or 2-stage spur transmissions are supported.`,
      )
    }
    if (spec.stageEfficiencies && spec.stageEfficiencies.length !== spec.stages) {
      return fail(
        'invalid-input',
        `stageEfficiencies length (${spec.stageEfficiencies.length}) must match stages (${spec.stages}).`,
      )
    }
  }

  const minTeeth = spec.minTeeth ?? 17
  const maxTeeth = spec.maxTeeth ?? 120
  if (
    !Number.isInteger(minTeeth) ||
    !Number.isInteger(maxTeeth) ||
    minTeeth < 3 ||
    maxTeeth > 200 ||
    minTeeth > maxTeeth
  ) {
    return fail(
      'invalid-input',
      `Tooth bounds must be integers within 3..200 with minTeeth <= maxTeeth (got ${minTeeth}..${maxTeeth}).`,
    )
  }

  const moduleMm = spec.moduleMm ?? 2
  if (moduleMm < 0.1 || moduleMm > 20) {
    return fail('invalid-geometry', `moduleMm must be within [0.1, 20] mm (got ${moduleMm}).`)
  }

  const faceWidthMm = spec.faceWidthMm ?? 8
  if (faceWidthMm <= 0 || faceWidthMm > 200) {
    return fail('invalid-geometry', `faceWidthMm must be within (0, 200] mm (got ${faceWidthMm}).`)
  }

  const defaultEfficiency = spec.efficiency ?? 1
  if (defaultEfficiency < 0 || defaultEfficiency > 1) {
    return fail('invalid-input', 'efficiency must be within [0, 1].')
  }

  if (spec.targetOutputRpm === undefined && spec.targetRatio === undefined) {
    return fail('invalid-input', 'Specify either targetOutputRpm or targetRatio.')
  }
  if (spec.targetRatio !== undefined && spec.targetRatio <= 0) {
    return fail('invalid-input', 'targetRatio must be strictly positive.')
  }

  let targetRatio: number
  if (spec.targetOutputRpm !== undefined) {
    if (inputRpm === 0 && spec.targetOutputRpm !== 0) {
      return fail(
        'unachievable-ratio',
        'Cannot produce a non-zero targetOutputRpm from 0 inputRpm.',
      )
    }
    if (inputRpm !== 0 && spec.targetOutputRpm === 0) {
      return fail(
        'unachievable-ratio',
        'Cannot produce 0 targetOutputRpm from non-zero inputRpm with finite gear ratios.',
      )
    }
    if (inputRpm === 0 && spec.targetOutputRpm === 0) {
      if (spec.targetRatio === undefined) {
        return fail(
          'invalid-input',
          'Specify targetRatio explicitly when both inputRpm and targetOutputRpm are 0.',
        )
      }
      targetRatio = spec.targetRatio
    } else {
      const derivedRatio = Math.abs(inputRpm / spec.targetOutputRpm)
      if (
        spec.targetRatio !== undefined &&
        Math.abs(derivedRatio - spec.targetRatio) > 1e-6 * Math.max(1, spec.targetRatio)
      ) {
        return fail(
          'invalid-input',
          `Conflicting targetOutputRpm (${spec.targetOutputRpm}) and targetRatio (${spec.targetRatio}).`,
        )
      }
      targetRatio = derivedRatio
    }
  } else {
    targetRatio = spec.targetRatio!
  }

  // Determine bore diameter and filter tooth counts that satisfy bore < rootMm.
  const defaultMinGearRoot = dimensions({
    teeth: minTeeth,
    moduleMm,
    faceWidthMm,
    boreMm: 0,
    pressureAngleDeg: 20,
    profileShift: 0,
  }).rootMm

  let boreMm: number
  if (spec.boreMm !== undefined) {
    if (spec.boreMm <= 0 || spec.boreMm > 10000) {
      return fail('invalid-geometry', 'boreMm must be within (0, 10000] mm.')
    }
    boreMm = spec.boreMm
  } else if (10 < defaultMinGearRoot) {
    boreMm = 10
  } else {
    boreMm = Number(Math.max(0.1, defaultMinGearRoot * 0.4).toFixed(2))
  }

  const validTeeth: number[] = []
  for (let z = minTeeth; z <= maxTeeth; z++) {
    const dims = dimensions({
      teeth: z,
      moduleMm,
      faceWidthMm,
      boreMm,
      pressureAngleDeg: 20,
      profileShift: 0,
    })
    if (boreMm < dims.rootMm) {
      validTeeth.push(z)
    }
  }
  if (!validTeeth.length) {
    return fail(
      'invalid-geometry',
      `No tooth counts in ${minTeeth}..${maxTeeth} at module ${moduleMm} mm accommodate bore ${boreMm} mm.`,
    )
  }

  let requestedStageCount: 1 | 2 | undefined =
    spec.stages === 1 || spec.stages === 2 ? spec.stages : undefined

  if (spec.targetOutputRpm !== undefined && inputRpm !== 0 && spec.targetOutputRpm !== 0) {
    const sameSign = Math.sign(inputRpm) === Math.sign(spec.targetOutputRpm)
    if (requestedStageCount === 1 && sameSign) {
      return fail(
        'unsupported-direction',
        'A 1-stage external spur mesh reverses rotation direction; use 2 stages for same-direction output.',
      )
    }
    if (requestedStageCount === 2 && !sameSign) {
      return fail(
        'unsupported-direction',
        'A 2-stage external spur transmission preserves rotation direction; use 1 stage for reversed output.',
      )
    }
    if (!requestedStageCount) {
      if (spec.stageEfficiencies?.length === 2 && !sameSign) {
        return fail(
          'unsupported-direction',
          '2 stage efficiencies were supplied, but opposite-direction output requires 1 external mesh stage.',
        )
      }
      requestedStageCount = sameSign ? 2 : 1
    }
  } else if (!requestedStageCount && spec.stageEfficiencies?.length === 2) {
    requestedStageCount = 2
  }

  let stageCount: 1 | 2
  let stagePairs: ToothPair[]

  if (spec.toothPair) {
    const [driver, driven] = spec.toothPair
    if (requestedStageCount === 2 || !validTeeth.includes(driver) || !validTeeth.includes(driven)) {
      return fail('invalid-geometry', 'Specified tooth counts require a single stage and sufficient bore clearance.')
    }
    const pair = makeToothPair(driver, driven)
    if (Math.abs(pair.ratio - targetRatio) > 1e-9 * Math.max(1, targetRatio)) {
      return fail('unachievable-ratio', 'Specified tooth counts conflict with the requested ratio or speed.')
    }
    stageCount = 1
    stagePairs = [pair]
  } else if (requestedStageCount === 1) {
    const single = findSingleStage(validTeeth, targetRatio)
    if (!single) {
      return fail(
        'unachievable-ratio',
        `Exact ratio ${targetRatio} is not achievable in 1 stage with integer teeth in ${minTeeth}..${maxTeeth}.`,
      )
    }
    stageCount = 1
    stagePairs = [single]
  } else if (requestedStageCount === 2) {
    const pair = findTwoStage(validTeeth, targetRatio, maxTeeth)
    if (!pair) {
      return fail(
        'unachievable-ratio',
        `Exact ratio ${targetRatio} is not achievable in 2 stages with integer teeth in ${minTeeth}..${maxTeeth}.`,
      )
    }
    stageCount = 2
    stagePairs = pair
  } else {
    const single = findSingleStage(validTeeth, targetRatio)
    if (single) {
      stageCount = 1
      stagePairs = [single]
    } else {
      const pair = findTwoStage(validTeeth, targetRatio, maxTeeth)
      if (!pair) {
        return fail(
          'unachievable-ratio',
          `Exact ratio ${targetRatio} is not achievable in 1 or 2 stages with integer teeth in ${minTeeth}..${maxTeeth}.`,
        )
      }
      stageCount = 2
      stagePairs = pair
    }
  }

  const stageEfficiencies =
    stageCount === 1
      ? [spec.stageEfficiencies?.[0] ?? defaultEfficiency]
      : [
          spec.stageEfficiencies?.[0] ?? defaultEfficiency,
          spec.stageEfficiencies?.[1] ?? defaultEfficiency,
        ]
  const overallEfficiency = stageEfficiencies.reduce((acc, v) => acc * v, 1)

  const blueprints = buildBlueprints({
    stageCount,
    stagePairs,
    stageEfficiencies,
    moduleMm,
    faceWidthMm,
    boreMm,
    inputRpm,
    inputTorqueNm,
    includeSupports: spec.includeSupports,
  })

  const project = assembleProjectFromBlueprints(
    blueprints.components,
    blueprints.connections,
    inputRpm,
    inputTorqueNm,
    overallEfficiency,
    spec.projectName,
  )

  const geometryProblem = verifyPortGeometry(project)
  if (geometryProblem) {
    return fail('invalid-geometry', geometryProblem)
  }

  const analysis = solveNetwork(project)
  if (analysis.status !== 'solved' || !analysis.result) {
    const detail = analysis.issues.map((i) => `${i.code}: ${i.message}`).join(' · ')
    return fail('solver-rejected', detail || `Solver status: ${analysis.status}`)
  }

  const stages: DesignedGearStage[] = stagePairs.map((pair, idx) => {
    const solvedStage = analysis.stages[idx]
    const driverProps = {
      teeth: pair.driverTeeth,
      moduleMm,
      faceWidthMm,
      boreMm,
      pressureAngleDeg: 20 as const,
      profileShift: 0 as const,
    }
    const drivenProps = {
      teeth: pair.drivenTeeth,
      moduleMm,
      faceWidthMm,
      boreMm,
      pressureAngleDeg: 20 as const,
      profileShift: 0 as const,
    }
    return {
      stageIndex: idx + 1,
      driverTeeth: pair.driverTeeth,
      drivenTeeth: pair.drivenTeeth,
      ratio: solvedStage.ratio,
      efficiency: solvedStage.efficiency,
      centerDistanceMm: ((pair.driverTeeth + pair.drivenTeeth) * moduleMm) / 2,
      driverDimensions: dimensions(driverProps),
      drivenDimensions: dimensions(drivenProps),
      inputRpm: solvedStage.inputRpm,
      outputRpm: solvedStage.outputRpm,
      outputTorqueNm: solvedStage.outputTorqueNm,
      outputPowerW: solvedStage.outputPowerW,
    }
  })

  return {
    ok: true,
    stageCount,
    moduleMm,
    faceWidthMm,
    boreMm,
    pressureAngleDeg: 20,
    inputRpm,
    inputTorqueNm,
    targetRatio,
    achievedRatio: analysis.result.ratio,
    stages,
    summary: analysis.result,
    project,
    analysis,
  }
}

/**
 * Build and validate an `EngineeringProposal` v1 (using `ref` chaining) for a
 * deterministic 1- or 2-stage spur-gear transmission.
 */
export function buildTransmissionProposal(
  spec: TransmissionDesignSpec,
  baseRevision: string,
  currentProject?: EngineeringProject,
): TransmissionProposalResult {
  if (typeof baseRevision !== 'string' || !baseRevision.trim()) {
    return fail('invalid-input', 'baseRevision must be a non-empty string.')
  }
  const design = designSpurTransmission(spec)
  if (!design.ok) return design

  const stagePairs = design.stages.map((s) => makeToothPair(s.driverTeeth, s.drivenTeeth))
  const stageEfficiencies = design.stages.map((s) => s.efficiency)
  const overallEfficiency = stageEfficiencies.reduce((acc, v) => acc * v, 1)

  const blueprints = buildBlueprints({
    stageCount: design.stageCount,
    stagePairs,
    stageEfficiencies,
    moduleMm: design.moduleMm,
    faceWidthMm: design.faceWidthMm,
    boreMm: design.boreMm,
    inputRpm: design.inputRpm,
    inputTorqueNm: design.inputTorqueNm,
    includeSupports: spec.includeSupports,
  })

  const operations: ProposalOperation[] = [
    ...blueprints.components.map(
      (comp): ProposalOperation => ({
        type: 'add',
        definitionId: comp.definitionId,
        name: comp.name,
        ref: comp.ref,
        pose: comp.pose,
        properties: comp.properties,
      }),
    ),
    ...blueprints.connections.map(
      (conn): ProposalOperation => ({
        type: 'connect',
        connection: {
          id: crypto.randomUUID(),
          kind: conn.kind,
          driver: { instanceId: conn.driver.ref, portId: conn.driver.portId },
          driven: { instanceId: conn.driven.ref, portId: conn.driven.portId },
          ...(conn.efficiency !== undefined ? { efficiency: conn.efficiency } : {}),
        },
      }),
    ),
    {
      type: 'input',
      input: {
        version: 1,
        inputRpm: design.inputRpm,
        torqueNm: design.inputTorqueNm,
        efficiency: overallEfficiency,
      },
    },
  ]

  const stageSummary = design.stages
    .map((s) => `${s.driverTeeth}T->${s.drivenTeeth}T (${s.ratio}:1)`)
    .join(' + ')

  const proposal: EngineeringProposal = {
    version: 1,
    proposalId: `transmission-${design.stageCount}stage-${design.stages.map((s) => `${s.driverTeeth}t-${s.drivenTeeth}t`).join('_')}`,
    baseRevision: baseRevision.trim(),
    explanation: `${design.stageCount}-stage spur transmission: ${stageSummary}, overall ${design.achievedRatio}:1, ${design.summary.outputRpm} rpm, ${design.summary.outputTorqueNm} N·m, ${design.summary.outputPowerW.toFixed(2)} W.`,
    operations,
  }

  let validation: ProposalValidationResult
  if (currentProject) {
    validation = validateProposal(proposal, currentProject)
  } else {
    const empty = emptyAssembly()
    validation = validateProposal(
      { ...proposal, baseRevision: projectRevision(empty) },
      empty,
    )
  }

  if (!validation.valid || validation.simulatedAnalysis?.status !== 'solved') {
    const errorMsg =
      validation.parseError ||
      validation.operationPreviews.find((o) => !o.valid)?.error ||
      validation.simulatedAnalysis?.issues.map((i) => i.message).join(' · ') ||
      'Generated transmission proposal failed validation.'
    return fail('solver-rejected', errorMsg)
  }

  return {
    ok: true,
    proposal,
    design,
    validation,
  }
}
