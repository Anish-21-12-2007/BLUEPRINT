import { describe, expect, it } from 'vitest'
import { projectRevision } from '../src/core/ai/context'
import { buildGenerateRequest } from '../src/core/ai/adapters'
import { defaultAiSettings } from '../src/core/ai/types'
import { getIntentJsonSchema, processEngineeringResponse, type EngineeringRequestBoundary } from '../src/core/ai/engineeringIntent'
import { applyProposal, EngineeringProposal, validateProposal } from '../src/core/ai/proposals'
import { editor, execute, redo, undo } from '../src/editor/commands'
import { emptyAssembly, gearboxDemo } from '../src/projects/assembly'
import fixture from './fixtures/gemini-reported-pair.json'

it('replays the reported Gemini payload against the original proposal contract', () => {
  const project = emptyAssembly()
  expect(EngineeringProposal.safeParse(fixture).success).toBe(true)
  const rejected = validateProposal(fixture, project)
  expect(rejected).toMatchObject({ valid: false, stale: true })
  expect(rejected.parseError).toContain('revision 0')
  const checked = validateProposal({ ...fixture, baseRevision: projectRevision(project) }, project)
  expect(checked.valid).toBe(true)
  expect(checked.operationPreviews).toHaveLength(4)
  expect(checked.operationPreviews.every((operation) => operation.valid)).toBe(true)
  expect(checked.simulatedAnalysis?.result).toMatchObject({
    ratio: 2, outputRpm: -600, outputTorqueNm: 2,
  })
})

function snapshot(project = emptyAssembly(), epoch = 1, provider = 'gemini'): EngineeringRequestBoundary {
  return { project, epoch, provider, revision: projectRevision(project) }
}

const pair = { intentVersion: 1, kind: 'spur-transmission', inputRpm: 1200, outputRpm: 600, torqueNm: 1 }
function submit(
  intent: unknown,
  request = snapshot(),
  changes: Partial<Parameters<typeof processEngineeringResponse>[0]> = {},
) {
  return processEngineeringResponse({ text: '', structured: intent, mode: 'design', request, current: request, contextAuthorized: false, ...changes })
}

describe('request-owned engineering intents', () => {
  it('repairs bad provider metadata only after checking the actual project boundary', () => {
    const request = snapshot()
    const result = submit({ ...fixture, proposalId: { invalid: true } }, request)
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.proposal.baseRevision).toBe(request.revision)
    expect(result.proposal.proposalId).toMatch(/^[0-9a-f-]{36}$/)
    const mesh = result.validation.simulatedProject?.connections[0]
    expect(mesh?.id).not.toBe('mesh-1')
    expect(mesh?.driver.instanceId).not.toBe('gear1')
    expect(result.validation.simulatedAnalysis?.result?.outputPowerW).toBeCloseTo(125.663706, 6)
    expect(request.project.instances).toHaveLength(0)
  })

  it.each([
    ['project replacement', (request: EngineeringRequestBoundary) => snapshot(emptyAssembly(), request.epoch)],
    ['project edit', (request: EngineeringRequestBoundary) => snapshot({ ...request.project, name: 'After edit' })],
    ['undo to same content', (request: EngineeringRequestBoundary) => snapshot(request.project, request.epoch + 2)],
    ['redo to same content', (request: EngineeringRequestBoundary) => snapshot(request.project, request.epoch + 3)],
    ['provider change', (request: EngineeringRequestBoundary) => snapshot(request.project, request.epoch, 'ollama')],
  ] as const)('blocks a response after %s', (_reason, update) => {
    const request = snapshot()
    expect(submit(pair, request, { current: update(request) })).toMatchObject({ kind: 'error', message: expect.stringContaining('changed') })
  })

  it('generates a two-gear 2:1 design and discloses default efficiency', () => {
    const result = submit(pair)
    expect(result).toMatchObject({
      kind: 'ready', assumptions: expect.arrayContaining(['Ideal transmission efficiency: 100%.']),
      validation: { simulatedProject: { instances: [expect.anything(), expect.anything()] },
        simulatedAnalysis: { result: { ratio: 2, outputRpm: -600, outputTorqueNm: 2 } } },
    })
  })

  it('retains exact tooth counts, validates center distance, and reports speed/torque defaults', () => {
    const result = submit({ intentVersion: 1, kind: 'spur-transmission', driverTeeth: 24, drivenTeeth: 72, centerDistanceMm: 72, moduleMm: 1.5 })
    expect(result).toMatchObject({kind: 'ready', assumptions: expect.arrayContaining(['Input speed: 1200 RPM.', 'Input torque: 1 N·m.'])})
    if (result.kind !== 'ready') return
    expect(result.validation.simulatedProject?.instances.map((value) => value.properties.teeth)).toEqual([24,72])
    expect(result.validation.simulatedAnalysis?.result).toMatchObject({ ratio: 3, outputRpm: -400 })
    expect(submit({ ...pair, driverTeeth: 24, drivenTeeth: 72 })).toMatchObject({kind: 'error', message: expect.stringMatching(/conflict/i)})
  })

  it('builds a different compound transmission with requested supports and total efficiency', () => {
    const result = submit({ ...pair, stages: 2, outputRpm: 200, supports: true, efficiency: 0.81 })
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.validation.simulatedProject?.instances.map((part) => part.definitionId)).toEqual(
      expect.arrayContaining(['drive.v1', 'shaft.v1', 'bearing.v1', 'coupling.v1']),
    )
    const solved = result.validation.simulatedAnalysis?.result
    expect(solved).toMatchObject({ratio: 6, outputRpm: 200})
    expect(solved?.outputTorqueNm).toBeCloseTo(4.86)
    expect(solved?.outputPowerW).toBeCloseTo(101.787602, 6)
  })

  it('builds a serial idler transmission that reverses rotation twice', () => {
    const result = submit({ ...pair, kind: 'idler-transmission', driverTeeth: 20, drivenTeeth: 40, idlerTeeth: 30 })
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    expect(result.validation.simulatedAnalysis?.stages.map((stage) => stage.outputRpm)).toEqual([-800, 600])
  })

  it('changes RPM only after authorization and keeps existing IDs through undo/redo', () => {
    const project = gearboxDemo()
    const request = snapshot(project)
    const intent = { intentVersion: 1, kind: 'set-input-speed', inputRpm: 900 }
    expect(submit(intent, request, { mode: 'modify' })).toMatchObject({kind: 'error', message: expect.stringContaining('authorize')})
    const result = submit(intent, request, { mode: 'modify', contextAuthorized: true })
    expect(result.kind).toBe('ready')
    if (result.kind !== 'ready') return
    const applied = applyProposal(editor(project), result.proposal)
    expect(applied.project.instances).toEqual(project.instances)
    expect(applied.project.connections).toEqual(project.connections)
    expect(result.validation.simulatedAnalysis?.result?.outputRpm).toBe(-450)
    expect(undo(applied).project.input.inputRpm).toBe(1200)
    expect(redo(undo(applied)).project.input.inputRpm).toBe(900)
  })

  it('repairs one incompatible external center distance without model-written poses', () => {
    const initial = gearboxDemo()
    const driven = initial.instances.find((part) => part.id === initial.connections[0].driven.instanceId)!
    const moved = execute(editor(initial), { type: 'pose', id: driven.id, pose: { ...driven.pose, position: [75, 0, 0] } }).project
    const result = submit({intentVersion: 1, kind: 'repair-mesh-center'}, snapshot(moved), {mode:'modify', contextAuthorized:true})
    expect(result).toMatchObject({kind:'ready', validation:{simulatedAnalysis:{result:{outputRpm:-600}}}})
  })

  it('asks for missing requirements and keeps unsupported designs out of approval', () => {
    expect(submit({intentVersion: 1, kind: 'spur-transmission'})).toMatchObject({kind:'message', message:expect.stringContaining('tooth counts')})
    expect(submit({intentVersion: 1, kind: 'unsupported', message: 'Blueprint does not simulate electrical circuits.'})).toEqual({
      kind: 'message', message: 'Blueprint does not simulate electrical circuits.',
    })
    expect(submit({ ...pair, runScript: null })).toMatchObject({ kind: 'error' })
  })

  it('extracts bounded text JSON, rejects oversized or ambiguous responses, and retains nullable strict schema', () => {
    expect(submit(undefined, snapshot(), {text: 'Design below.\n```json\n'+JSON.stringify({...pair, direction:null})+'\n```'}).kind).toBe('ready')
    expect(submit(undefined, snapshot(), {text: 'x'.repeat(512 * 1024 + 1)})).toMatchObject({kind:'error', message:expect.stringContaining('size')})
    expect(submit(undefined, snapshot(), {text: JSON.stringify(pair)+'\n'+JSON.stringify({...pair, ratio:3})}).kind).toBe('error')
    const schema = getIntentJsonSchema()
    expect(schema.required).toEqual(Object.keys(schema.properties as object))
  })

  it('sends Gemini a flat schema with only kind and version required', () => {
    const gemini = defaultAiSettings().providers[0]
    const { http } = buildGenerateRequest({ ...gemini, model: 'gemini-4-hydrogen' }, {
      requestId: 'test', providerId: gemini.id, userMessage: 'Make a 2:1 drive.',
      expectProposal: true, structuredSchema: getIntentJsonSchema(),
    }, 'synthetic')
    const { generationConfig } = JSON.parse(http.body!)
    expect(generationConfig.responseSchema).toBeUndefined()
    expect(generationConfig.responseJsonSchema).toMatchObject({
      required: ['intentVersion', 'kind'],
      properties: { inputRpm: { type: 'number' } },
      additionalProperties: false,
    })
    expect(generationConfig.responseJsonSchema.properties.operations).toBeUndefined()
  })
})
