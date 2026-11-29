import { z } from 'zod'
import { library } from '../components/registry'
import { dot, portFrame, relativePorts } from '../connections/frames'
import type { EngineeringProject, Vector } from '../schemas/assembly'
import { projectRevision } from './context'
import { buildEngineeringSystemPrompt, engineeringJsonCandidates, type AssistantMode } from './engineeringPrompt'
import { EngineeringProposal, maxProposalBytes, validateProposal, type ProposalOperation, type ProposalValidationResult } from './proposals'
import { buildTransmissionProposal } from './transmissionDesign'

const teeth = z.number().int().min(3).max(200)
const rpm = z.number().min(-1e7).max(1e7)
const Intent = z.strictObject({
  intentVersion: z.literal(1),
  kind: z.enum(['spur-transmission', 'idler-transmission', 'set-input-speed', 'repair-mesh-center', 'clarification', 'unsupported', 'operations']),
  inputRpm: rpm.optional(),
  outputRpm: rpm.min(0).optional(),
  ratio: z.number().positive().max(10_000).optional(),
  torqueNm: z.number().min(0).max(1e7).optional(),
  stages: z.number().int().min(1).max(2).optional(),
  direction: z.enum(['same', 'reverse']).optional(),
  driverTeeth: teeth.optional(),
  drivenTeeth: teeth.optional(),
  idlerTeeth: teeth.optional(),
  moduleMm: z.number().min(0.1).max(20).optional(),
  faceWidthMm: z.number().positive().max(200).optional(),
  boreMm: z.number().positive().max(10000).optional(),
  centerDistanceMm: z.number().positive().max(10000).optional(),
  efficiency: z.number().min(0).max(1).optional(),
  supports: z.boolean().optional(),
  message: z.string().trim().min(1).max(500).optional(),
  proposalJson: z.string().max(maxProposalBytes).optional(),
})
type Intent = z.infer<typeof Intent>
type IntentMode = Exclude<AssistantMode, 'explain'>
type Ready = { kind: 'ready'; proposal: EngineeringProposal; validation: ProposalValidationResult; assumptions: string[] }
export type EngineeringOutcome = Ready | { kind: 'message' | 'error'; message: string }

// OpenAI strict object schemas require every field to be listed in required.
// Nullable fields let the model leave unrequested requirements unspecified.
export function getIntentJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(Intent)
  const properties = schema.properties!
  return {
    type: 'object',
    additionalProperties: false,
    required: Object.keys(properties),
    properties: Object.fromEntries(Object.entries(properties).map(([key, field]) => [
      key, key === 'intentVersion' || key === 'kind' ? field : { anyOf: [field, { type: 'null' }] },
    ])),
  }
}

export function engineeringIntentPrompt(mode: IntentMode): string {
  const common = [
    mode === 'design' ? 'MODE: DESIGN.' : 'MODE: MODIFY / REPAIR.',
    'Interpret the user request for Blueprint. Return one JSON object with intentVersion: 1 and kind. Use null or omit unrelated fields. Do not choose default numeric values. Blueprint supplies and discloses defaults.',
    'Design kinds: spur-transmission (one mesh or two-stage compound), idler-transmission (three gears in a line). Fields: inputRpm (signed), outputRpm (magnitude), ratio (input speed magnitude divided by output speed magnitude), torqueNm, stages (1 or 2), direction ("same" or "reverse" relative to input), driverTeeth, drivenTeeth, idlerTeeth, moduleMm, faceWidthMm, boreMm, centerDistanceMm (single mesh), efficiency (total fraction 0..1), supports (true if shafts, bearings, drive or coupling requested).',
    'Use just the requirements explicitly requested or mathematically implied. Merely specifying positive RPM is a speed magnitude, not a same-direction request. For "halves the speed" or "2:1", set ratio to 2. For exactly two gears set stages to 1. A two-stage gearbox with shafts and bearings is spur-transmission with stages 2 and supports true.',
    'Editing kinds: set-input-speed with inputRpm (preserve the entire assembly); repair-mesh-center for an incorrect external gear center distance. For these two kinds supply no internal IDs.',
    'For unsupported physics (electrical, stress, thermal, robotics), mechanisms outside Blueprint, executable code, or unrepresentable explicit constraints use kind unsupported and a concise message. For material ambiguities use kind clarification and ask one concise question in message.',
    'Do not include measured results, project revisions, proposal IDs, geometry coordinates or wiring for intent kinds.',
  ].join('\n')
  return mode === 'design' ? common : common + '\nFor other supported edits use kind operations with proposalJson containing a JSON-encoded EngineeringProposal object. Operations require authorized project context. Blueprint owns revision and ID.\n' + buildEngineeringSystemPrompt('modify')
}

export interface EngineeringRequestBoundary {
  project: EngineeringProject
  revision: string
  epoch: number
  provider: string
}

export function requestStillCurrent(
  request: EngineeringRequestBoundary,
  current: EngineeringRequestBoundary,
): boolean {
  return request.project.id === current.project.id &&
    request.revision === current.revision &&
    request.epoch === current.epoch &&
    request.provider === current.provider
}

function issue(message: string): EngineeringOutcome {
  return { kind: 'error', message }
}

function ready(
  project: EngineeringProject,
  revision: string,
  explanation: string,
  operations: ProposalOperation[],
  assumptions: string[] = [],
): EngineeringOutcome {
  const proposal = { version: 1 as const, proposalId: crypto.randomUUID(), baseRevision: revision, explanation, operations }
  const validation = validateProposal(proposal, project)
  if (!validation.valid || validation.simulatedAnalysis?.status !== 'solved') {
    return issue(validation.parseError ?? validation.operationPreviews.find((op) => !op.valid)?.error ??
      (validation.simulatedAnalysis?.issues.map((entry) => entry.message).join(' · ') || 'The resulting assembly cannot be simulated.'))
  }
  return { kind: 'ready', proposal, validation, assumptions }
}

function updateInput(project: EngineeringProject, revision: string, inputRpm: number): EngineeringOutcome {
  const drives = project.instances.filter((part) => part.definitionId === 'drive.v1')
  if (drives.length > 1) return issue('There are several rotational drives. Select the intended drive or edit it in the Inspector.')
  const op: ProposalOperation = drives.length === 1
    ? { type: 'properties', id: drives[0].id, properties: { speedRpm: inputRpm } }
    : { type: 'input', input: { ...project.input, inputRpm } }
  return ready(project, revision, `Set the input speed to ${inputRpm} RPM and preserve the existing components and connections.`, [op])
}

function repairMeshCenter(project: EngineeringProject, revision: string): EngineeringOutcome {
  const badMeshes = project.connections.flatMap((mesh) => {
    if (mesh.kind !== 'external-mesh') return []
    const driver = project.instances.find((part) => part.id === mesh.driver.instanceId)
    const driven = project.instances.find((part) => part.id === mesh.driven.instanceId)
    if (!driver || !driven) return []
    const distance = driver.properties.moduleMm * (driver.properties.teeth + driven.properties.teeth) / 2
    const frame = relativePorts(driver, mesh.driver.portId, driven, mesh.driven.portId)
    return Math.abs(frame.radial - distance) > 1e-6 ? [{ mesh, driver, driven, distance, frame }] : []
  })
  if (badMeshes.length !== 1) return issue('Center-distance repair requires exactly one external mesh with incorrect spacing.')
  const { mesh, driver, driven, distance, frame } = badMeshes[0]
  if (1 - Math.abs(frame.alignment) > 1e-10 || frame.overlap <= 1e-6 || frame.radial <= 1e-6 ||
    project.connections.some((c) => c.id !== mesh.id && [c.driver.instanceId, c.driven.instanceId].includes(driven.id))) {
    return issue('The driven gear cannot be moved safely on its own. Check axial alignment and other connections in the Inspector.')
  }
  const axis = portFrame(driver, mesh.driver.portId).axis
  const delta = driven.pose.position.map((p, i) => p - driver.pose.position[i]) as Vector
  const axial = dot(delta, axis)
  const position = driven.pose.position.map((p, i) =>
    p + (delta[i] - axial * axis[i]) * (distance / frame.radial - 1)) as Vector
  return ready(project, revision, `Move ${driven.name} to the calculated center distance of ${distance} mm.`,
    [{ type: 'pose', id: driven.id, pose: { ...driven.pose, position } }])
}

function design(intent: Intent, project: EngineeringProject, revision: string): EngineeringOutcome {
  if (project.instances.length) return issue('Start a new empty assembly for a transmission design, or use Modify / Repair on this assembly.')
  const idler = intent.kind === 'idler-transmission'
  const inputRpm = intent.inputRpm ?? 1200
  const torqueNm = intent.torqueNm ?? 1
  const efficiency = intent.efficiency ?? 1
  const moduleMm = intent.moduleMm ?? 2
  const explicitTeeth = intent.driverTeeth !== undefined || intent.drivenTeeth !== undefined
  if (explicitTeeth && (intent.driverTeeth === undefined || intent.drivenTeeth === undefined)) {
    return issue('Specify both driver and output tooth counts to constrain the design.')
  }
  if (!idler && intent.idlerTeeth !== undefined) return issue('Idler tooth count requires an idler transmission.')
  if (idler && intent.stages !== undefined && intent.stages !== 2) return issue('An idler transmission uses two external meshes.')
  const toothPair: [number, number] | undefined = intent.driverTeeth !== undefined && intent.drivenTeeth !== undefined
    ? [intent.driverTeeth, intent.drivenTeeth] : undefined
  const ratio = intent.ratio ?? (toothPair ? toothPair[1] / toothPair[0] : undefined)
  if (ratio === undefined && intent.outputRpm === undefined) {
    return { kind: 'message', message: 'What output speed, speed ratio, or pair of tooth counts do you want?' }
  }
  const stages = idler ? 2 : intent.stages ?? (intent.direction === 'same' ? 2 : 1)
  if (intent.direction && (intent.direction === 'same') !== (stages === 2)) {
    return issue('Requested rotation direction conflicts with the number of external meshes.')
  }
  if (!idler && stages === 2 && toothPair) return issue('Exact tooth counts for compound stages require a manual assembly. Specify the total ratio to size both stages automatically.')
  if (intent.centerDistanceMm !== undefined && stages !== 1) return issue('One center distance cannot describe a multi-mesh design.')
  const outputSign = (Math.sign(inputRpm) || 1) * (!idler && stages === 2 ? 1 : -1)
  const supports = idler || stages === 2 || intent.supports === true
  const stageEfficiency = stages === 2 ? Math.sqrt(efficiency) : efficiency
  const result = buildTransmissionProposal({
    inputRpm, inputTorqueNm: torqueNm, targetRatio: ratio,
    targetOutputRpm: intent.outputRpm === undefined ? undefined : intent.outputRpm * outputSign,
    efficiency: stageEfficiency, moduleMm, faceWidthMm: intent.faceWidthMm, boreMm: intent.boreMm,
    stages: idler ? 1 : stages, includeSupports: supports, toothPair,
    ...(toothPair ? { minTeeth: Math.min(17, ...toothPair), maxTeeth: Math.max(120, ...toothPair) } : {}),
  }, revision, project)
  if (!result.ok) return issue(result.error)
  if (intent.centerDistanceMm !== undefined &&
      Math.abs(intent.centerDistanceMm - result.design.stages[0].centerDistanceMm) > 1e-6) {
    return issue('The requested center distance conflicts with the selected tooth counts and gear module.')
  }
  const assumptions = [
    ...(intent.inputRpm === undefined ? ['Input speed: 1200 RPM.'] : []),
    ...(intent.torqueNm === undefined ? ['Input torque: 1 N·m.'] : []),
    ...(intent.efficiency === undefined ? ['Ideal transmission efficiency: 100%.'] : []),
    ...(intent.moduleMm === undefined ? ['Gear module: 2 mm.'] : []),
    ...(intent.faceWidthMm === undefined ? ['Gear face width: 8 mm.'] : []),
    ...(intent.boreMm === undefined ? [`Gear bore: ${result.design.boreMm} mm (nominal).`] : []),
    ...(stages === 2 && efficiency !== 1 ? [`Total efficiency ${efficiency * 100}% distributed equally across the two meshes.`] : []),
    'Standard external spur gears: 20° pressure angle, zero profile shift.',
  ]
  if (!idler) {
    const proposal = { ...result.proposal, proposalId: crypto.randomUUID() }
    return { kind: 'ready', proposal, validation: { ...result.validation, proposal }, assumptions }
  }

  const idlerTeeth = intent.idlerTeeth ?? 30
  const operations = result.proposal.operations.flatMap((op): ProposalOperation[] => {
    if (op.type === 'connect' && op.connection.kind === 'external-mesh') {
      const center = result.design.stages[0].driverTeeth
      return [
        { type: 'add', definitionId: 'spur.v1', name: 'Idler gear', ref: 'idler-gear',
          pose: { position: [(center + idlerTeeth) * moduleMm / 2, 0, 0], rotation: [0, 0, 180 / idlerTeeth] },
          properties: { ...library.get('spur.v1').defaults, teeth: idlerTeeth, moduleMm, faceWidthMm: result.design.faceWidthMm, boreMm: result.design.boreMm } },
        { type: 'connect', connection: { ...op.connection, id: crypto.randomUUID(), driven: { instanceId: 'idler-gear', portId: 'mesh' } } },
        { type: 'connect', connection: { ...op.connection, id: crypto.randomUUID(), driver: { instanceId: 'idler-gear', portId: 'mesh' } } },
      ]
    }
    if (op.type === 'add' && op.ref === 'output-wheel' && op.pose) {
      return [{ ...op, pose: { position: [op.pose.position[0] + idlerTeeth * moduleMm, 0, 0], rotation: [0, 0, 0] } }]
    }
    if (op.type === 'input') return [{ ...op, input: { ...op.input, efficiency } }]
    return [op]
  })
  if (intent.idlerTeeth === undefined) assumptions.push('Idler tooth count: 30.')
  return ready(project, revision, 'Three-gear external idler transmission with two meshes.', operations, assumptions)
}

const IntentFields: Record<Intent['kind'], string[]> = {
  'spur-transmission': ['inputRpm', 'outputRpm', 'ratio', 'torqueNm', 'stages', 'direction', 'driverTeeth', 'drivenTeeth', 'moduleMm', 'faceWidthMm', 'boreMm', 'centerDistanceMm', 'efficiency', 'supports'],
  'idler-transmission': ['inputRpm', 'outputRpm', 'ratio', 'torqueNm', 'stages', 'direction', 'driverTeeth', 'drivenTeeth', 'idlerTeeth', 'moduleMm', 'faceWidthMm', 'boreMm', 'efficiency', 'supports'],
  'set-input-speed': ['inputRpm'],
  'repair-mesh-center': [],
  clarification: ['message'],
  unsupported: ['message'],
  operations: ['proposalJson'],
}

function bindOperations(raw: Record<string, unknown>, project: EngineeringProject, revision: string, allowEdits: boolean): EngineeringOutcome {
  if (new TextEncoder().encode(JSON.stringify(raw)).byteLength > maxProposalBytes) return issue('The operation proposal exceeds the allowed size.')
  const parsed = EngineeringProposal.safeParse({ ...raw, proposalId: crypto.randomUUID(), baseRevision: revision })
  if (!parsed.success) {
    return issue('The provider returned invalid assembly operations. ' + parsed.error.issues
      .map((entry) => `${entry.path.join('.')}: ${entry.message}`).join(' · '))
  }
  if (!allowEdits && parsed.data.operations.some((op) => !['add', 'connect', 'input'].includes(op.type))) {
    return issue('Editing an existing assembly requires Modify / Repair with explicit context consent.')
  }
  if (!allowEdits && project.instances.length) return issue('Start a new empty assembly for a design.')
  const connectionIds = new Map<string, string>()
  const operations = parsed.data.operations.map((op): ProposalOperation => {
    if (op.type === 'connect') {
      const id = crypto.randomUUID()
      if (connectionIds.has(op.connection.id) || project.connections.some((c) => c.id === op.connection.id)) {
        throw Error('The provider reused a connection identifier. Request a new proposal.')
      }
      connectionIds.set(op.connection.id, id)
      return { ...op, connection: { ...op.connection, id } }
    }
    if (op.type === 'disconnect') return { ...op, id: connectionIds.get(op.id) ?? op.id }
    return op
  })
  return ready(project, revision, parsed.data.explanation, operations)
}

export function processEngineeringResponse(input: {
  text: string
  structured?: unknown
  mode: IntentMode
  request: EngineeringRequestBoundary
  current: EngineeringRequestBoundary
  contextAuthorized: boolean
}): EngineeringOutcome {
  if (!requestStillCurrent(input.request, input.current) || input.request.revision !== projectRevision(input.request.project)) {
    return issue('The project or provider changed while this request was running. Send it again for the current workspace.')
  }
  const { project, revision } = input.request
  const allowEdits = input.mode === 'modify' && input.contextAuthorized
  try {
    const isEnvelope = (value: unknown): value is Record<string, unknown> =>
      !!value && typeof value === 'object' && ('intentVersion' in value || 'operations' in value)
    let candidate = isEnvelope(input.structured) ? input.structured : undefined
    if (!candidate) {
      const candidates = engineeringJsonCandidates(input.text).filter(isEnvelope)
      if (candidates.length > 1) return issue('The provider returned several alternative proposals. Request one design or edit at a time.')
      candidate = candidates[0]
    }
    if (!candidate) return issue('The provider returned no engineering intent or assembly operations. Try sending the request again or use the offline Transmission Designer.')
    const raw = candidate
    if (!('intentVersion' in raw)) return bindOperations(raw, project, revision, allowEdits)
    const parsed = Intent.safeParse(Object.fromEntries(Object.entries(raw).filter(([field, value]) =>
      value !== null || !Object.hasOwn(Intent.shape, field) || field === 'kind' || field === 'intentVersion')))
    if (!parsed.success) return issue('The provider returned invalid engineering requirements. ' + parsed.error.issues.map((entry) => `${entry.path.join('.')}: ${entry.message}`).join(' · '))
    const intent = parsed.data
    const unrelated = Object.keys(intent).filter((key) => key !== 'intentVersion' && key !== 'kind' && !IntentFields[intent.kind].includes(key))
    if (unrelated.length) return issue(`Unexpected requirements for this request: ${unrelated.join(', ')}.`)
    if (intent.kind === 'clarification' || intent.kind === 'unsupported') {
      return { kind: 'message', message: intent.message ?? 'Blueprint needs a supported spur-gear design or edit with clearer requirements.' }
    }
    if (intent.kind === 'spur-transmission' || intent.kind === 'idler-transmission') return design(intent, project, revision)
    if (!allowEdits) return issue('Use Modify / Repair and authorize context for this assembly before requesting an edit.')
    if (intent.kind === 'repair-mesh-center') return repairMeshCenter(project, revision)
    if (intent.kind === 'set-input-speed') {
      return intent.inputRpm === undefined
        ? { kind: 'message', message: 'What input speed in RPM should the drive use?' }
        : updateInput(project, revision, intent.inputRpm)
    }
    const proposal = intent.proposalJson ? JSON.parse(intent.proposalJson) : null
    if (!proposal || typeof proposal !== 'object' || Array.isArray(proposal)) return issue('The provider did not supply valid assembly operations.')
    return bindOperations(proposal, project, revision, allowEdits)
  } catch (error) {
    return issue(error instanceof Error ? error.message : 'Could not process the engineering response.')
  }
}
