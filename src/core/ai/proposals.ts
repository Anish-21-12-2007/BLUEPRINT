import { z } from 'zod'
import { catalog } from '../components/catalog'
import { library } from '../components/registry'
import { Connection, Instance, Pose, type EngineeringProject } from '../schemas/assembly'
import { SimulationInput } from '../schemas/model'
import { editor, execute, type EditorState } from '../../editor/commands'
import { solveNetwork, type NetworkAnalysis } from '../../simulation/mechanical/network'
import { projectRevision } from './context'

export const maxProposalOperations = 48
export const maxProposalBytes = 96 * 1024

const id = z.string().trim().min(1).max(100)
const StrictPose = z.strictObject({
  position: Pose.shape.position,
  rotation: Pose.shape.rotation,
})

export const ProposalOperation = z.discriminatedUnion('type', [
  z
    .object({
      type: z.literal('add'),
      definitionId: id,
      presetId: id.optional(),
      name: Instance.shape.name.optional(),
      ref: id.optional(),
      pose: StrictPose.optional(),
      properties: z.record(z.string(), z.number().finite()).optional(),
    })
    .strict(),
  z
    .object({
      type: z.literal('rename'),
      id,
      name: Instance.shape.name,
    })
    .strict(),
  z
    .object({
      type: z.literal('properties'),
      id,
      properties: z.record(z.string(), z.number().finite()),
    })
    .strict(),
  z
    .object({
      type: z.literal('pose'),
      id,
      pose: StrictPose,
    })
    .strict(),
  z
    .object({
      type: z.literal('connect'),
      connection: Connection,
    })
    .strict(),
  z
    .object({
      type: z.literal('disconnect'),
      id,
    })
    .strict(),
  z
    .object({
      type: z.literal('remove'),
      id,
    })
    .strict(),
  z
    .object({
      type: z.literal('input'),
      input: SimulationInput,
    })
    .strict(),
])
export type ProposalOperation = z.infer<typeof ProposalOperation>

export const EngineeringProposal = z
  .object({
    version: z.literal(1),
    proposalId: id,
    baseRevision: z.string().trim().min(1).max(64),
    explanation: z.string().trim().min(1).max(4000),
    operations: z.array(ProposalOperation).min(1).max(maxProposalOperations),
  })
  .strict()
export type EngineeringProposal = z.infer<typeof EngineeringProposal>

export interface ProposalOperationPreview {
  index: number
  type: ProposalOperation['type']
  summary: string
  valid: boolean
  error?: string
}

export interface ProposalValidationResult {
  valid: boolean
  stale: boolean
  proposal?: EngineeringProposal
  parseError?: string
  operationPreviews: ProposalOperationPreview[]
  simulatedProject?: EngineeringProject
  simulatedAnalysis?: NetworkAnalysis
  resolvedRefs?: Record<string, string>
}

export interface ProposalComponentDelta {
  id: string
  definitionId: string
  name: string
  ref?: string
}

export interface ProposalModifiedComponentDelta {
  id: string
  definitionId: string
  name: string
  changes: Array<'name' | 'properties' | 'pose'>
}

export interface ProposalConnectionDelta {
  id: string
  kind: Connection['kind']
  driver: Connection['driver']
  driven: Connection['driven']
}

export interface ProposalChangeSummary {
  addedComponents: ProposalComponentDelta[]
  modifiedComponents: ProposalModifiedComponentDelta[]
  removedComponents: ProposalComponentDelta[]
  addedConnections: ProposalConnectionDelta[]
  removedConnections: ProposalConnectionDelta[]
  inputChanged: boolean
  destructiveWarnings: string[]
}

function summarizeOp(op: ProposalOperation): string {
  switch (op.type) {
    case 'add':
      return `Add ${op.presetId ?? op.definitionId}${op.name ? ` as "${op.name}"` : ''}${op.ref ? ` [${op.ref}]` : ''}`
    case 'rename':
      return `Rename ${op.id} to "${op.name}"`
    case 'properties':
      return `Update properties on ${op.id}`
    case 'pose':
      return `Move/rotate ${op.id}`
    case 'connect':
      return `Connect ${op.connection.driver.instanceId}.${op.connection.driver.portId} → ${op.connection.driven.instanceId}.${op.connection.driven.portId}`
    case 'disconnect':
      return `Disconnect ${op.id}`
    case 'remove':
      return `Remove ${op.id}`
    case 'input':
      return `Set operating input (${op.input.inputRpm} rpm, ${op.input.torqueNm} N·m)`
  }
}

function validateAndMergeProperties(
  definitionId: string,
  baseProperties: Record<string, number>,
  patch: Record<string, number>,
): Record<string, number> {
  // Reject unknown property keys or out-of-range dimensions strictly through the component schema.
  const merged = library.get(definitionId).schema.parse({
    ...baseProperties,
    ...patch,
  })
  for (const key of Object.keys(patch)) {
    if (!Object.hasOwn(merged, key)) throw Error('Unknown engineering property: ' + key)
  }
  return merged
}

function resolveInstanceId(
  idOrRef: string,
  refMap: Map<string, string>,
  project: EngineeringProject,
): string {
  const resolved = refMap.get(idOrRef) ?? idOrRef
  if (!project.instances.some((i) => i.id === resolved)) {
    throw Error('Unknown component instance: ' + idOrRef)
  }
  return resolved
}

function runOperation(
  state: EditorState,
  op: ProposalOperation,
  refMap: Map<string, string>,
): EditorState {
  if (op.type === 'add') {
    if (op.definitionId === 'imported.v1') {
      throw Error('Proposals cannot synthesize imported GLB components.')
    }
    if (op.ref) {
      if (refMap.has(op.ref)) {
        throw Error('Duplicate component ref: ' + op.ref)
      }
      if (state.project.instances.some((i) => i.id === op.ref)) {
        throw Error('Component ref conflicts with existing instance ID: ' + op.ref)
      }
    }
    const def = library.get(op.definitionId)
    if (op.presetId && !catalog().some((v) => v.id === op.presetId && v.definitionId === def.id)) {
      throw Error('Unknown catalog preset: ' + op.presetId)
    }
    let next = execute(state, {
      type: 'add',
      definitionId: op.definitionId,
      presetId: op.presetId,
    })
    const addedId = next.selection
    if (!addedId) throw Error('Failed to create component instance.')
    if (op.name) {
      next = execute(next, { type: 'rename', id: addedId, name: op.name })
    }
    if (op.properties) {
      const target = next.project.instances.find((i) => i.id === addedId)!
      const merged = validateAndMergeProperties(def.id, target.properties, op.properties)
      next = execute(next, { type: 'properties', id: addedId, properties: merged })
    }
    if (op.pose) {
      const pose = StrictPose.parse(op.pose)
      next = execute(next, { type: 'pose', id: addedId, pose })
    }
    if (op.ref) {
      refMap.set(op.ref, addedId)
    }
    return next
  }
  if (op.type === 'properties') {
    const targetId = resolveInstanceId(op.id, refMap, state.project)
    const target = state.project.instances.find((i) => i.id === targetId)!
    const merged = validateAndMergeProperties(target.definitionId, target.properties, op.properties)
    return execute(state, { type: 'properties', id: targetId, properties: merged })
  }
  if (op.type === 'rename' || op.type === 'pose' || op.type === 'remove') {
    const targetId = resolveInstanceId(op.id, refMap, state.project)
    return execute(state, { ...op, id: targetId })
  }
  if (op.type === 'connect') {
    const driverId = resolveInstanceId(op.connection.driver.instanceId, refMap, state.project)
    const drivenId = resolveInstanceId(op.connection.driven.instanceId, refMap, state.project)
    const connection: Connection = {
      ...op.connection,
      driver: { ...op.connection.driver, instanceId: driverId },
      driven: { ...op.connection.driven, instanceId: drivenId },
    }
    return execute(state, { type: 'connect', connection })
  }
  if (op.type === 'disconnect') {
    if (!state.project.connections.some((c) => c.id === op.id)) {
      throw Error('Unknown connection: ' + op.id)
    }
  }
  return execute(state, op)
}

export function validateProposal(
  raw: unknown,
  currentProject: EngineeringProject,
): ProposalValidationResult {
  const serialized = typeof raw === 'string' ? raw : JSON.stringify(raw ?? null)
  if (new TextEncoder().encode(serialized).byteLength > maxProposalBytes) {
    return {
      valid: false,
      stale: false,
      parseError: `Proposal exceeds ${maxProposalBytes / 1024} KiB size limit.`,
      operationPreviews: [],
    }
  }

  let candidate: unknown = raw
  if (typeof raw === 'string') {
    try {
      candidate = JSON.parse(raw)
    } catch {
      return {
        valid: false,
        stale: false,
        parseError: 'Proposal is not valid JSON.',
        operationPreviews: [],
      }
    }
  }

  const parsed = EngineeringProposal.safeParse(candidate)
  if (!parsed.success) {
    return {
      valid: false,
      stale: false,
      parseError: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' · '),
      operationPreviews: [],
    }
  }

  const proposal = parsed.data
  const currentRev = projectRevision(currentProject)
  if (proposal.baseRevision !== currentRev) {
    return {
      valid: false,
      stale: true,
      proposal,
      parseError: `Proposal is stale (generated for revision ${proposal.baseRevision}, current is ${currentRev}).`,
      operationPreviews: proposal.operations.map((op, index) => ({
        index,
        type: op.type,
        summary: summarizeOp(op),
        valid: false,
        error: 'Stale project revision.',
      })),
    }
  }

  let simState = editor(structuredClone(currentProject))
  const refMap = new Map<string, string>()
  const operationPreviews: ProposalOperationPreview[] = []
  let allValid = true
  for (let index = 0; index < proposal.operations.length; index++) {
    const op = proposal.operations[index]
    try {
      simState = runOperation(simState, op, refMap)
      operationPreviews.push({
        index,
        type: op.type,
        summary: summarizeOp(op),
        valid: true,
      })
    } catch (error) {
      allValid = false
      operationPreviews.push({
        index,
        type: op.type,
        summary: summarizeOp(op),
        valid: false,
        error: error instanceof Error ? error.message : String(error),
      })
    }
  }

  const simulatedAnalysis = allValid ? solveNetwork(simState.project) : undefined
  return {
    valid: allValid,
    stale: false,
    proposal,
    operationPreviews,
    simulatedProject: allValid ? simState.project : undefined,
    simulatedAnalysis,
    ...(refMap.size ? { resolvedRefs: Object.fromEntries(refMap) } : {}),
  }
}

export function applyProposal(state: EditorState, rawProposal: unknown): EditorState {
  const validation = validateProposal(rawProposal, state.project)
  if (!validation.valid || !validation.proposal || !validation.simulatedProject) {
    throw Error(
      validation.parseError ||
        validation.operationPreviews.find((o) => !o.valid)?.error ||
        'Proposal validation failed.',
    )
  }
  let working = editor(state.project)
  const refMap = new Map<string, string>()
  for (const op of validation.proposal.operations) {
    working = runOperation(working, op, refMap)
  }
  return {
    project: working.project,
    selection: working.selection,
    past: [...state.past.slice(-99), { project: state.project, selection: state.selection }],
    future: [],
  }
}

export function summarizeProposalChanges(
  proposal: EngineeringProposal,
  currentProject: EngineeringProject,
  validation: ProposalValidationResult,
): ProposalChangeSummary {
  const explicitDisconnectIds = new Set(
    proposal.operations
      .filter((op): op is Extract<ProposalOperation, { type: 'disconnect' }> => op.type === 'disconnect')
      .map((op) => op.id),
  )

  if (validation.simulatedProject) {
    const after = validation.simulatedProject
    const beforeInstances = new Map(currentProject.instances.map((i) => [i.id, i]))
    const afterInstances = new Map(after.instances.map((i) => [i.id, i]))
    const idToRef = new Map(
      Object.entries(validation.resolvedRefs ?? {}).map(([ref, uuid]) => [uuid, ref]),
    )

    const addedComponents: ProposalComponentDelta[] = []
    const modifiedComponents: ProposalModifiedComponentDelta[] = []
    const removedComponents: ProposalComponentDelta[] = []

    for (const inst of after.instances) {
      const prev = beforeInstances.get(inst.id)
      if (!prev) {
        const ref = idToRef.get(inst.id)
        addedComponents.push({
          id: inst.id,
          definitionId: inst.definitionId,
          name: inst.name,
          ...(ref ? { ref } : {}),
        })
      } else {
        const changes: Array<'name' | 'properties' | 'pose'> = []
        if (prev.name !== inst.name) changes.push('name')
        if (JSON.stringify(prev.properties) !== JSON.stringify(inst.properties))
          changes.push('properties')
        if (JSON.stringify(prev.pose) !== JSON.stringify(inst.pose)) changes.push('pose')
        if (changes.length) {
          modifiedComponents.push({
            id: inst.id,
            definitionId: inst.definitionId,
            name: inst.name,
            changes,
          })
        }
      }
    }

    for (const prev of currentProject.instances) {
      if (!afterInstances.has(prev.id)) {
        removedComponents.push({
          id: prev.id,
          definitionId: prev.definitionId,
          name: prev.name,
        })
      }
    }

    const beforeConnections = new Map(currentProject.connections.map((c) => [c.id, c]))
    const afterConnections = new Map(after.connections.map((c) => [c.id, c]))
    const addedConnections: ProposalConnectionDelta[] = after.connections
      .filter((c) => !beforeConnections.has(c.id))
      .map((c) => ({ id: c.id, kind: c.kind, driver: c.driver, driven: c.driven }))
    const removedConnections: ProposalConnectionDelta[] = currentProject.connections
      .filter((c) => !afterConnections.has(c.id))
      .map((c) => ({ id: c.id, kind: c.kind, driver: c.driver, driven: c.driven }))

    const inputChanged = JSON.stringify(currentProject.input) !== JSON.stringify(after.input)
    const afterAssetIds = new Set(after.assets.map((a) => a.assetId))
    const beforeAssetsById = new Map(currentProject.assets.map((a) => [a.assetId, a]))
    const destructiveWarnings: string[] = []

    for (const removed of removedComponents) {
      const prevInst = beforeInstances.get(removed.id)
      const droppedAsset =
        prevInst?.visualAssetId && !afterAssetIds.has(prevInst.visualAssetId)
          ? beforeAssetsById.get(prevInst.visualAssetId)
          : undefined
      destructiveWarnings.push(
        `Removes component "${removed.name}" (${removed.definitionId})${droppedAsset ? ` and drops unused GLB asset "${droppedAsset.name}"` : ''}.`,
      )
    }

    for (const removed of removedConnections) {
      const explicit = explicitDisconnectIds.has(removed.id)
      destructiveWarnings.push(
        `Removes connection "${removed.id}" (${removed.kind}: ${removed.driver.instanceId}.${removed.driver.portId} -> ${removed.driven.instanceId}.${removed.driven.portId})${explicit ? '' : ' due to component removal'}.`,
      )
    }

    return {
      addedComponents,
      modifiedComponents,
      removedComponents,
      addedConnections,
      removedConnections,
      inputChanged,
      destructiveWarnings,
    }
  }

  // Fallback best-effort diff when simulatedProject is unavailable (failed or stale proposal).
  const beforeInstances = new Map(currentProject.instances.map((i) => [i.id, i]))
  const beforeConnections = new Map(currentProject.connections.map((c) => [c.id, c]))
  const addedComponents: ProposalComponentDelta[] = []
  const modifiedMap = new Map<string, { changes: Set<'name' | 'properties' | 'pose'> }>()
  const removedIds = new Set<string>()
  const addedConnections: ProposalConnectionDelta[] = []
  const removedConnectionIds = new Set<string>()
  let inputChanged = false

  for (const op of proposal.operations) {
    if (op.type === 'add') {
      addedComponents.push({
        id: op.ref ?? op.presetId ?? op.definitionId,
        definitionId: op.definitionId,
        name: op.name ?? op.presetId ?? op.definitionId,
        ...(op.ref ? { ref: op.ref } : {}),
      })
    } else if (op.type === 'remove') {
      if (beforeInstances.has(op.id)) removedIds.add(op.id)
    } else if (op.type === 'rename' || op.type === 'properties' || op.type === 'pose') {
      if (beforeInstances.has(op.id)) {
        const entry = modifiedMap.get(op.id) ?? { changes: new Set() }
        entry.changes.add(op.type === 'rename' ? 'name' : op.type)
        modifiedMap.set(op.id, entry)
      }
    } else if (op.type === 'connect') {
      addedConnections.push({
        id: op.connection.id,
        kind: op.connection.kind,
        driver: op.connection.driver,
        driven: op.connection.driven,
      })
    } else if (op.type === 'disconnect') {
      if (beforeConnections.has(op.id)) removedConnectionIds.add(op.id)
    } else if (op.type === 'input') {
      inputChanged = true
    }
  }

  for (const conn of currentProject.connections) {
    if (removedIds.has(conn.driver.instanceId) || removedIds.has(conn.driven.instanceId)) {
      removedConnectionIds.add(conn.id)
    }
  }

  const removedComponents: ProposalComponentDelta[] = [...removedIds].map((id) => {
    const inst = beforeInstances.get(id)!
    return { id: inst.id, definitionId: inst.definitionId, name: inst.name }
  })
  const modifiedComponents: ProposalModifiedComponentDelta[] = [...modifiedMap.entries()]
    .filter(([id]) => !removedIds.has(id))
    .map(([id, entry]) => {
      const inst = beforeInstances.get(id)!
      return {
        id: inst.id,
        definitionId: inst.definitionId,
        name: inst.name,
        changes: [...entry.changes],
      }
    })
  const removedConnections: ProposalConnectionDelta[] = [...removedConnectionIds].map((id) => {
    const conn = beforeConnections.get(id)!
    return { id: conn.id, kind: conn.kind, driver: conn.driver, driven: conn.driven }
  })

  const destructiveWarnings: string[] = [
    ...removedComponents.map((c) => `Removes component "${c.name}" (${c.definitionId}).`),
    ...removedConnections.map((c) => {
      const explicit = explicitDisconnectIds.has(c.id)
      return `Removes connection "${c.id}" (${c.kind}: ${c.driver.instanceId}.${c.driver.portId} -> ${c.driven.instanceId}.${c.driven.portId})${explicit ? '' : ' due to component removal'}.`
    }),
  ]

  return {
    addedComponents,
    modifiedComponents,
    removedComponents,
    addedConnections,
    removedConnections,
    inputChanged,
    destructiveWarnings,
  }
}
