import { z } from 'zod'
import { catalog } from '../components/catalog'
import { library, type Definition } from '../components/registry'
import { EngineeringProposal, maxProposalBytes, maxProposalOperations } from './proposals'

export type AssistantMode = 'explain' | 'design' | 'modify'

export interface ExtractProposalResult {
  ok: boolean
  proposal?: EngineeringProposal
  error?: string
}

const maxExtractionInputBytes = 512 * 1024
const maxCandidateObjects = 64

function formatPropertyConstraints(def: Definition): string {
  const jsonSchema = z.toJSONSchema(def.schema, { unrepresentable: 'any' }) as {
    properties?: Record<
      string,
      {
        type?: string
        const?: unknown
        enum?: unknown[]
        minimum?: number
        exclusiveMinimum?: number
        maximum?: number
      }
    >
  }
  const props = jsonSchema.properties ?? {}
  const entries = Object.keys(def.defaults).map((key) => {
    const meta = props[key]
    const unit = def.fields[key]?.[1]
    const defaultVal = def.defaults[key]
    const bounds: string[] = []
    if (meta?.const !== undefined) {
      bounds.push(`=${String(meta.const)}`)
    } else {
      if (typeof meta?.minimum === 'number') bounds.push(`>=${meta.minimum}`)
      if (typeof meta?.exclusiveMinimum === 'number') bounds.push(`>${meta.exclusiveMinimum}`)
      if (typeof meta?.maximum === 'number') bounds.push(`<=${meta.maximum}`)
    }
    const suffix = [bounds.join(','), unit].filter(Boolean).join(' ')
    return `${key}=${defaultVal}${suffix ? `(${suffix})` : ''}`
  })
  return entries.join(', ')
}

function formatDefinitionsSummary(): string {
  return library
    .list()
    .filter((def) => def.id !== 'imported.v1')
    .map((def) => {
      const ports = def.ports.length
        ? def.ports
            .map((p) =>
              p.diameterKey ? `${p.id}:${p.kind}[${p.diameterKey}]` : `${p.id}:${p.kind}`,
            )
            .join(', ')
        : 'none'
      const props = formatPropertyConstraints(def)
      return `- ${def.id} (${def.name}, sim=${def.simulation}, ports=[${ports}]): ${props || 'no numeric properties'}`
    })
    .join('\n')
}

function formatCatalogSummary(): string {
  return catalog()
    .filter((entry) => entry.properties && Object.keys(entry.properties).length > 0)
    .map(
      (entry) =>
        `- ${entry.id} -> ${entry.definitionId}: ${JSON.stringify(entry.properties)} (${entry.description})`,
    )
    .join('\n')
}

function modeDirective(mode: AssistantMode): string {
  switch (mode) {
    case 'explain':
      return [
        'MODE: EXPLAIN.',
        'Explain kinematics, geometry, solver diagnostics, and engineering trade-offs clearly in plain technical language.',
        'Do NOT invent unverified numerical results; cite only provided context values or exact deterministic equations.',
        'Do not emit an EngineeringProposal JSON unless the user explicitly asks for an editable proposal.',
      ].join(' ')
    case 'design':
      return [
        'MODE: DESIGN.',
        'Synthesize a complete, geometrically consistent, solver-valid assembly for the requested requirements.',
        'Respond with a valid EngineeringProposal v1 JSON object (using add with ref, pose, properties, connect, and input).',
      ].join(' ')
    case 'modify':
      return [
        'MODE: MODIFY.',
        'Propose minimal, targeted edits to the existing project while preserving unaffected components and connections.',
        'Use exact existing instance/connection IDs from context (and ref for newly added parts) in a valid EngineeringProposal v1 JSON object.',
      ].join(' ')
  }
}

/**
 * Build the engineering system prompt dynamically from the authoritative component registry,
 * catalog presets, frame/connection contracts, and mechanical network solver rules.
 */
export function buildEngineeringSystemPrompt(mode: AssistantMode): string {
  const sections = [
    'You are the Blueprint CAD & mechanical transmission assistant. AI designs; deterministic math verifies.',
    modeDirective(mode),
    [
      'COORDINATES & UNITS:',
      '- Lengths & positions: mm. Rotations: intrinsic XYZ Euler angles in deg. Speed: rpm. Torque: N*m. Power: W.',
      '- World frame is right-handed Z-up; local +Z is the rotation axis for rotary parts.',
      '- Pose format: { "position": [x, y, z], "rotation": [rx, ry, rz] }.',
    ].join('\n'),
    [
      'PORT FRAMES & CONNECTION RULES (src/core/connections/frames.ts):',
      '- portFrame: spur, shaft, bearing, and coupling ports center at pose.position and span [-length/2, +length/2] along local +Z (faceWidthMm for spur, lengthMm otherwise).',
      '- Exception: drive.v1 port "output" spans local Z = [+d, +2*d] (center = position + 1.5*d*axis, length = d, where d = diameterMm).',
      '- external-mesh: connects two spur "mesh" ports; requires identical moduleMm (tol 1e-9), pressureAngleDeg=20, parallel/anti-parallel axes (1-|dot| <= 1e-10), radial center distance = (z1+z2)*moduleMm/2 (tol 1e-6), and axial overlap > 1e-6 mm.',
      '- shaft-bore: connects one shaft port (shaft.v1 "journal" or drive.v1 "output") and one bore port (spur/bearing/coupling "bore"); requires matching nominal diameter (tol 1e-6), coaxial parallel/anti-parallel axes (radial <= 1e-6), axial overlap > 1e-6 mm, and NO efficiency field.',
    ].join('\n'),
    [
      'SOLVER RULES (src/simulation/mechanical/network.ts):',
      '- Serial rotational network: at most one drive.v1 source (or legacy 2-gear implicit pair), no closed rigid/mesh loops, no branching torque splits, no disconnected rotating components.',
      '- For a simple external gear pair on an empty project, use exactly two spur gears, one mesh and the project input operation. A separate drive or shaft is unnecessary unless requested.',
      '- A drive output and a shaft journal are both shaft ports. A rigid coupling bore is needed between two shaft ports. If an explicit drive is required, set speedRpm on drive.v1; the project input speed does not override that drive.',
      '- For a speed-only modification, preserve all components and connections; change only the project input for an implicit pair, or patch only speedRpm on its prescribed drive.',
      '- bearing.v1 provides stationary structural support (excluded from torque/branch checks); plate.v1 and hardware accessories are metadata only.',
      '- Stage ratio i = z_driven / z_driver; signed output speed = -(inputRpm / i) * sign(axisA . axisB) transformed to local +Z; output torque = inputTorque * i * efficiency; power = torque * |rpm * 2*pi/60|.',
      '- Gears with teeth < 17 trigger a gear.undercut warning; boreMm must be strictly < moduleMm * (teeth - 2.5).',
    ].join('\n'),
    `COMPONENT LIBRARY (native only; imported.v1 is forbidden in proposals):\n${formatDefinitionsSummary()}`,
    `CATALOG PRESETS:\n${formatCatalogSummary()}`,
    [
      `PROPOSAL CONTRACT (EngineeringProposal v1, max ${maxProposalOperations} ops, max ${maxProposalBytes / 1024} KiB):`,
      '- Top-level JSON: { "version": 1, "proposalId": "<id>", "baseRevision": "<exact projectRevision from context>", "explanation": "<summary>", "operations": [...] }.',
      '- Allowed operations:',
      '  1) add: { "type": "add", "definitionId": "...", "presetId"?: "...", "name"?: "...", "ref"?: "<local-ref>", "pose"?: Pose, "properties"?: { ... } }',
      '  2) rename: { "type": "rename", "id": "<instanceId-or-ref>", "name": "..." }',
      '  3) properties: { "type": "properties", "id": "<instanceId-or-ref>", "properties": { ... } }',
      '  4) pose: { "type": "pose", "id": "<instanceId-or-ref>", "pose": Pose }',
      '  5) connect: { "type": "connect", "connection": { "id": "...", "kind": "external-mesh"|"shaft-bore", "driver": { "instanceId": "<id-or-ref>", "portId": "..." }, "driven": { "instanceId": "<id-or-ref>", "portId": "..." }, "efficiency"?: 0..1 } }',
      '  6) disconnect: { "type": "disconnect", "id": "<connectionId>" }',
      '  7) remove: { "type": "remove", "id": "<instanceId-or-ref>" }',
      '  8) input: { "type": "input", "input": { "version": 1, "inputRpm": number, "torqueNm": >=0, "efficiency": 0..1 } }',
      '- Use ref chaining on add so later rename/properties/pose/connect operations in the same proposal reference that ref cleanly.',
      '- Strictly forbid unknown property keys, imported.v1, non-finite numbers, or stale/invented baseRevision.',
    ].join('\n'),
  ]
  return sections.join('\n\n')
}

/**
 * Return a strict JSON Schema matching EngineeringProposal v1 for structured-output providers.
 */
export function getProposalJsonSchema(): Record<string, unknown> {
  const nativeDefinitionIds = library
    .list()
    .filter((d) => d.id !== 'imported.v1')
    .map((d) => d.id)

  const idSchema = { type: 'string', minLength: 1, maxLength: 100 }
  const vec3Schema = {
    type: 'array',
    items: { type: 'number' },
    minItems: 3,
    maxItems: 3,
  }
  const poseSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['position', 'rotation'],
    properties: {
      position: vec3Schema,
      rotation: vec3Schema,
    },
  }
  const propertiesPatchSchema = {
    type: 'object',
    additionalProperties: { type: 'number' },
  }
  const endpointSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['instanceId', 'portId'],
    properties: {
      instanceId: idSchema,
      portId: idSchema,
    },
  }

  return {
    type: 'object',
    additionalProperties: false,
    required: ['version', 'proposalId', 'baseRevision', 'explanation', 'operations'],
    properties: {
      version: { type: 'integer', enum: [1] },
      proposalId: idSchema,
      baseRevision: { type: 'string', minLength: 1, maxLength: 64 },
      explanation: { type: 'string', minLength: 1, maxLength: 4000 },
      operations: {
        type: 'array',
        minItems: 1,
        maxItems: maxProposalOperations,
        items: {
          anyOf: [
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'definitionId'],
              properties: {
                type: { type: 'string', enum: ['add'] },
                definitionId: { type: 'string', enum: nativeDefinitionIds },
                presetId: idSchema,
                name: idSchema,
                ref: idSchema,
                pose: poseSchema,
                properties: propertiesPatchSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'id', 'name'],
              properties: {
                type: { type: 'string', enum: ['rename'] },
                id: idSchema,
                name: idSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'id', 'properties'],
              properties: {
                type: { type: 'string', enum: ['properties'] },
                id: idSchema,
                properties: propertiesPatchSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'id', 'pose'],
              properties: {
                type: { type: 'string', enum: ['pose'] },
                id: idSchema,
                pose: poseSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'connection'],
              properties: {
                type: { type: 'string', enum: ['connect'] },
                connection: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['id', 'kind', 'driver', 'driven'],
                  properties: {
                    id: idSchema,
                    kind: { type: 'string', enum: ['external-mesh', 'shaft-bore'] },
                    driver: endpointSchema,
                    driven: endpointSchema,
                    efficiency: { type: 'number', minimum: 0, maximum: 1 },
                  },
                },
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'id'],
              properties: {
                type: { type: 'string', enum: ['disconnect'] },
                id: idSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'id'],
              properties: {
                type: { type: 'string', enum: ['remove'] },
                id: idSchema,
              },
            },
            {
              type: 'object',
              additionalProperties: false,
              required: ['type', 'input'],
              properties: {
                type: { type: 'string', enum: ['input'] },
                input: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['version', 'inputRpm', 'torqueNm', 'efficiency'],
                  properties: {
                    version: { type: 'integer', enum: [1] },
                    inputRpm: { type: 'number' },
                    torqueNm: { type: 'number', minimum: 0 },
                    efficiency: { type: 'number', minimum: 0, maximum: 1 },
                  },
                },
              },
            },
          ],
        },
      },
    },
  }
}

function scanBalancedJsonObjects(text: string, limit: number): string[] {
  const results: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false

  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) start = i
      depth++
    } else if (ch === '}' && depth > 0) {
      depth--
      if (depth === 0 && start >= 0) {
        results.push(text.slice(start, i + 1))
        start = -1
        if (results.length >= limit) break
      }
    }
  }
  return results
}

function extractFencedBlocks(text: string): string[] {
  const blocks: string[] = []
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi
  let match: RegExpExecArray | null
  while ((match = fenceRegex.exec(text)) !== null) {
    const inner = match[1]?.trim()
    if (inner) blocks.push(inner)
    if (blocks.length >= maxCandidateObjects) break
  }
  return blocks
}

export function engineeringJsonCandidates(text: string): unknown[] {
  const encoder = new TextEncoder()
  if (encoder.encode(text).byteLength > maxExtractionInputBytes) {
    throw Error('Model response exceeds maximum extraction size.')
  }
  const candidates = new Set([text.trim(), ...extractFencedBlocks(text), ...scanBalancedJsonObjects(text, maxCandidateObjects)])
  const objects: unknown[] = []
  for (const raw of candidates) {
    if (encoder.encode(raw).byteLength > maxProposalBytes) continue
    try {
      const value: unknown = JSON.parse(raw)
      if (value && typeof value === 'object' && !Array.isArray(value)) objects.push(value)
    } catch {
      // A fenced block or a balanced substring may still be valid JSON.
    }
  }
  return objects
}

/**
 * Safely extract and schema-validate an EngineeringProposal from unstructured model text
 * without executing code. Bounded by payload size and candidate scan limits.
 */
export function extractProposalFromText(text: string): ExtractProposalResult {
  if (typeof text !== 'string') {
    return { ok: false, error: 'Model response text must be a string.' }
  }
  const trimmed = text.trim()
  if (!trimmed) {
    return { ok: false, error: 'Model response text is empty.' }
  }
  const encoder = new TextEncoder()
  if (encoder.encode(trimmed).byteLength > maxExtractionInputBytes) {
    return { ok: false, error: 'Model response exceeds maximum extraction size.' }
  }

  const candidates: Array<{ raw: string; fromFence: boolean }> = []
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    candidates.push({ raw: trimmed, fromFence: false })
  }
  for (const block of extractFencedBlocks(trimmed)) {
    if (block.startsWith('{')) {
      candidates.push({ raw: block, fromFence: true })
    } else {
      for (const obj of scanBalancedJsonObjects(block, maxCandidateObjects)) {
        candidates.push({ raw: obj, fromFence: true })
      }
    }
  }
  for (const obj of scanBalancedJsonObjects(trimmed, maxCandidateObjects)) {
    candidates.push({ raw: obj, fromFence: false })
  }

  const seen = new Set<string>()
  let lastError: string | undefined
  for (const candidate of candidates) {
    if (seen.has(candidate.raw)) continue
    seen.add(candidate.raw)

    if (encoder.encode(candidate.raw).byteLength > maxProposalBytes) {
      if (candidate.fromFence || candidate.raw.includes('"operations"')) {
        lastError = `Extracted proposal exceeds ${maxProposalBytes / 1024} KiB size limit.`
      }
      continue
    }

    let parsedJson: unknown
    try {
      parsedJson = JSON.parse(candidate.raw)
    } catch (err) {
      if (candidate.fromFence) {
        lastError = `Invalid JSON in fenced block: ${err instanceof Error ? err.message : String(err)}`
      }
      continue
    }

    if (!parsedJson || typeof parsedJson !== 'object' || Array.isArray(parsedJson)) {
      continue
    }

    const result = EngineeringProposal.safeParse(parsedJson)
    if (result.success) {
      return { ok: true, proposal: result.data }
    }

    const record = parsedJson as Record<string, unknown>
    if (
      candidate.fromFence ||
      'operations' in record ||
      'proposalId' in record ||
      'baseRevision' in record
    ) {
      lastError = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join(' · ')
    }
  }

  return {
    ok: false,
    error: lastError ?? 'No valid EngineeringProposal JSON object found in model output.',
  }
}
