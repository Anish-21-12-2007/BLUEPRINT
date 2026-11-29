import { describe, expect, it } from 'vitest'
import { projectRevision } from '../src/core/ai/context'
import {
  buildEngineeringSystemPrompt,
  extractProposalFromText,
  getProposalJsonSchema,
} from '../src/core/ai/engineeringPrompt'
import {
  applyProposal,
  maxProposalBytes,
  maxProposalOperations,
  summarizeProposalChanges,
  validateProposal,
} from '../src/core/ai/proposals'
import {
  buildTransmissionProposal,
  designSpurTransmission,
} from '../src/core/ai/transmissionDesign'
import { AiRequestPayload } from '../src/core/ai/types'
import { catalog } from '../src/core/components/catalog'
import { library } from '../src/core/components/registry'
import { portFrame, relativePorts } from '../src/core/connections/frames'
import { editor, undo } from '../src/editor/commands'
import { emptyAssembly, gearboxDemo } from '../src/projects/assembly'
import { transmissionDemo } from '../src/projects/transmissions'
import { solveNetwork } from '../src/simulation/mechanical/network'

describe('engineeringPrompt and unstructured extraction', () => {
  it('builds dynamic system prompts within AiRequestPayload limits for all modes', () => {
    const explain = buildEngineeringSystemPrompt('explain')
    const design = buildEngineeringSystemPrompt('design')
    const modify = buildEngineeringSystemPrompt('modify')

    expect(explain).not.toEqual(design)
    expect(design).not.toEqual(modify)

    const nativeDefs = library.list().filter((d) => d.id !== 'imported.v1')
    const presets = catalog().filter((e) => e.properties && Object.keys(e.properties).length > 0)

    for (const prompt of [explain, design, modify]) {
      expect(prompt.length).toBeLessThanOrEqual(8000)
      expect(() =>
        AiRequestPayload.parse({
          requestId: 'req-prompt',
          providerId: 'openai',
          systemInstruction: `${prompt}\n\n${'Custom user instruction note. '.repeat(100)}`,
          userMessage: 'Design a gearbox',
        }),
      ).not.toThrow()

      for (const def of nativeDefs) {
        expect(prompt).toContain(def.id)
      }
      for (const preset of presets) {
        expect(prompt).toContain(preset.id)
      }
      expect(prompt).toContain('imported.v1 is forbidden')
      expect(prompt).toContain('baseRevision')
      expect(prompt).toContain('ref')
      expect(prompt).toContain('[+d, +2*d]')
      expect(prompt).toContain('external-mesh')
      expect(prompt).toContain('shaft-bore')
    }
  })

  it('builds a strict JSON schema reflecting registry definitions and proposal limits', () => {
    const schema = getProposalJsonSchema() as {
      additionalProperties: boolean
      required: string[]
      properties: {
        operations: {
          maxItems: number
          items: { anyOf: Array<{ properties: Record<string, unknown> }> }
        }
      }
    }
    expect(schema.additionalProperties).toBe(false)
    expect(schema.required).toEqual([
      'version',
      'proposalId',
      'baseRevision',
      'explanation',
      'operations',
    ])
    expect(schema.properties.operations.maxItems).toBe(maxProposalOperations)

    const addSchema = schema.properties.operations.items.anyOf[0]
    const defEnum = (addSchema.properties.definitionId as { enum: string[] }).enum
    expect(defEnum).not.toContain('imported.v1')
    expect(defEnum).toContain('spur.v1')
    expect(defEnum).toContain('drive.v1')
    expect(addSchema.properties).toHaveProperty('ref')
    expect(addSchema.properties).toHaveProperty('pose')
    expect(addSchema.properties).toHaveProperty('properties')
  })

  it('extracts valid proposals from raw JSON, fenced markdown, and prose without executing code', () => {
    const validProposal = {
      version: 1,
      proposalId: 'prop-extract-1',
      baseRevision: '0123456789abcdef',
      explanation: 'Add a 40T spur gear.',
      operations: [
        {
          type: 'add',
          definitionId: 'spur.v1',
          ref: 'g1',
          name: 'Wheel',
          pose: { position: [60, 0, 0], rotation: [0, 0, 4.5] },
          properties: { teeth: 40 },
        },
      ],
    }

    const direct = extractProposalFromText(JSON.stringify(validProposal))
    expect(direct.ok).toBe(true)
    expect(direct.proposal).toEqual(validProposal)

    const fenced = extractProposalFromText(
      `Here is the design:\n\`\`\`json\n${JSON.stringify(validProposal, null, 2)}\n\`\`\`\nApply when ready.`,
    )
    expect(fenced.ok).toBe(true)
    expect(fenced.proposal).toEqual(validProposal)

    const prose = extractProposalFromText(
      `Note: {ignore this non-json note}. Proposal: ${JSON.stringify(validProposal)} Thanks!`,
    )
    expect(prose.ok).toBe(true)
    expect(prose.proposal).toEqual(validProposal)

    expect(extractProposalFromText('').ok).toBe(false)
    expect(extractProposalFromText('   ').ok).toBe(false)
    expect(extractProposalFromText('(() => { throw new Error("pwn") })()').ok).toBe(false)
    expect(
      extractProposalFromText('```json\n{"version": 1, "operations": "bad"}\n```').ok,
    ).toBe(false)
    expect(extractProposalFromText('x'.repeat(600 * 1024)).ok).toBe(false)
    expect(
      extractProposalFromText(
        `{"version":1,"proposalId":"big","baseRevision":"abc","explanation":"${'a'.repeat(maxProposalBytes)}","operations":[{"type":"remove","id":"x"}]}`,
      ).ok,
    ).toBe(false)
  })
})

describe('proposals ref chaining, extended add validation, diff summary, and rollback', () => {
  it('enforces updated conservative limits (48 ops, 96 KiB)', () => {
    expect(maxProposalOperations).toBe(48)
    expect(maxProposalBytes).toBe(96 * 1024)
  })

  it('supports add with ref, pose, properties, and ref chaining across rename/pose/properties/connect', () => {
    const start = editor(emptyAssembly())
    const rev = projectRevision(start.project)

    const proposal = {
      version: 1,
      proposalId: 'prop-ref-chain',
      baseRevision: rev,
      explanation: 'Build a 1-stage drive + spur pair via ref chaining.',
      operations: [
        {
          type: 'add',
          definitionId: 'drive.v1',
          ref: 'motor',
          pose: { position: [0, 0, -15], rotation: [0, 0, 0] },
          properties: { diameterMm: 10, speedRpm: 1200, torqueNm: 1 },
        },
        {
          type: 'rename',
          id: 'motor',
          name: 'Primary motor',
        },
        {
          type: 'add',
          definitionId: 'spur.v1',
          ref: 'pinion',
          name: 'Pinion',
          pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
          properties: { teeth: 20, moduleMm: 2 },
        },
        {
          type: 'add',
          definitionId: 'spur.v1',
          presetId: 'spur.40t-m2',
          ref: 'wheel',
          name: 'Temp wheel',
        },
        {
          type: 'pose',
          id: 'wheel',
          pose: { position: [60, 0, 0], rotation: [0, 0, 4.5] },
        },
        {
          type: 'properties',
          id: 'wheel',
          properties: { faceWidthMm: 8 },
        },
        {
          type: 'connect',
          connection: {
            id: 'c-motor-pinion',
            kind: 'shaft-bore',
            driver: { instanceId: 'motor', portId: 'output' },
            driven: { instanceId: 'pinion', portId: 'bore' },
          },
        },
        {
          type: 'connect',
          connection: {
            id: 'c-mesh-1',
            kind: 'external-mesh',
            driver: { instanceId: 'pinion', portId: 'mesh' },
            driven: { instanceId: 'wheel', portId: 'mesh' },
            efficiency: 0.95,
          },
        },
      ],
    }

    const validation = validateProposal(proposal, start.project)
    expect(validation.valid).toBe(true)
    expect(validation.simulatedAnalysis?.status).toBe('solved')
    expect(validation.simulatedAnalysis?.result?.ratio).toBeCloseTo(2, 6)
    expect(validation.simulatedAnalysis?.result?.outputRpm).toBeCloseTo(-600, 6)
    expect(validation.simulatedAnalysis?.result?.outputTorqueNm).toBeCloseTo(1.9, 6)
    expect(validation.resolvedRefs).toBeDefined()
    expect(Object.keys(validation.resolvedRefs!)).toEqual(['motor', 'pinion', 'wheel'])

    const diff = summarizeProposalChanges(validation.proposal!, start.project, validation)
    expect(diff.addedComponents.map((c) => c.ref)).toEqual(['motor', 'pinion', 'wheel'])
    expect(diff.addedComponents.find((c) => c.ref === 'motor')?.name).toBe('Primary motor')
    expect(diff.modifiedComponents).toEqual([])
    expect(diff.removedComponents).toEqual([])
    expect(diff.addedConnections).toHaveLength(2)
    expect(diff.destructiveWarnings).toEqual([])

    const applied = applyProposal(start, proposal)
    expect(applied.project.instances).toHaveLength(3)
    expect(applied.project.connections).toHaveLength(2)
    expect(solveNetwork(applied.project).status).toBe('solved')

    // Single coherent undo restores original empty assembly.
    const undone = undo(applied)
    expect(undone.project).toEqual(start.project)
    expect(undone.selection).toEqual(start.selection)
  })

  it('rejects duplicate ref, conflicting ref, unknown ref, unknown add properties, and imported.v1', () => {
    const start = editor(gearboxDemo())
    const rev = projectRevision(start.project)

    // Duplicate ref
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'dup-ref',
          baseRevision: rev,
          explanation: 'Duplicate ref',
          operations: [
            { type: 'add', definitionId: 'plate.v1', ref: 'p1' },
            { type: 'add', definitionId: 'plate.v1', ref: 'p1' },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Ref conflicting with existing instance id
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'conflict-ref',
          baseRevision: rev,
          explanation: 'Shadow existing id',
          operations: [{ type: 'add', definitionId: 'spur.v1', ref: 'driver' }],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Unknown ref in connect
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'unknown-ref-connect',
          baseRevision: rev,
          explanation: 'Unknown ref in connect',
          operations: [
            {
              type: 'connect',
              connection: {
                id: 'bad-conn',
                kind: 'external-mesh',
                driver: { instanceId: 'driver', portId: 'mesh' },
                driven: { instanceId: 'nonexistent-ref', portId: 'mesh' },
              },
            },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Unknown property key in add
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-add-prop',
          baseRevision: rev,
          explanation: 'Unknown prop in add',
          operations: [
            {
              type: 'add',
              definitionId: 'spur.v1',
              properties: { hackedProp: 10 },
            },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Out-of-range property (bore >= rootMm) in add
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-add-bore',
          baseRevision: rev,
          explanation: 'Bore larger than root diameter',
          operations: [
            {
              type: 'add',
              definitionId: 'spur.v1',
              properties: { teeth: 20, moduleMm: 2, boreMm: 38 },
            },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Extra unknown key on add or pose
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-add-key',
          baseRevision: rev,
          explanation: 'Extra key on add',
          operations: [
            {
              type: 'add',
              definitionId: 'plate.v1',
              extraField: true,
            },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)
  })

  it('summarizes modifications, removals, cascading disconnections, and destructive warnings', () => {
    const start = editor(transmissionDemo('compound'))
    const rev = projectRevision(start.project)
    const proposal = {
      version: 1,
      proposalId: 'diff-summary',
      baseRevision: rev,
      explanation: 'Remove support bearing, rename motor, update input.',
      operations: [
        { type: 'rename', id: 'motor', name: 'Main Drive' },
        { type: 'remove', id: 'support' },
        {
          type: 'input',
          input: { version: 1, inputRpm: 1500, torqueNm: 2, efficiency: 0.95 },
        },
      ],
    }

    const validation = validateProposal(proposal, start.project)
    expect(validation.valid).toBe(true)

    const summary = summarizeProposalChanges(validation.proposal!, start.project, validation)
    expect(summary.addedComponents).toEqual([])
    expect(summary.modifiedComponents).toEqual([
      {
        id: 'motor',
        definitionId: 'drive.v1',
        name: 'Main Drive',
        changes: ['name'],
      },
    ])
    expect(summary.removedComponents).toEqual([
      {
        id: 'support',
        definitionId: 'bearing.v1',
        name: 'Countershaft bearing',
      },
    ])
    expect(summary.removedConnections).toHaveLength(1)
    expect(summary.removedConnections[0].id).toBe('countershaft-support')
    expect(summary.inputChanged).toBe(true)
    expect(summary.destructiveWarnings.length).toBe(2)
    expect(summary.destructiveWarnings[0]).toContain('Countershaft bearing')
    expect(summary.destructiveWarnings[1]).toContain('due to component removal')
  })

  it('rolls back cleanly if applyProposal encounters a mid-proposal connection failure', () => {
    const start = editor(emptyAssembly())
    const rev = projectRevision(start.project)
    const badProposal = {
      version: 1,
      proposalId: 'rollback-test',
      baseRevision: rev,
      explanation: 'Add two gears at wrong center spacing then connect.',
      operations: [
        {
          type: 'add',
          definitionId: 'spur.v1',
          ref: 'g1',
          pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
        },
        {
          type: 'add',
          definitionId: 'spur.v1',
          ref: 'g2',
          pose: { position: [99, 0, 0], rotation: [0, 0, 0] },
        },
        {
          type: 'connect',
          connection: {
            id: 'bad-mesh',
            kind: 'external-mesh',
            driver: { instanceId: 'g1', portId: 'mesh' },
            driven: { instanceId: 'g2', portId: 'mesh' },
          },
        },
      ],
    }

    expect(() => applyProposal(start, badProposal)).toThrow('Required centre distance')
    expect(start.project.instances).toHaveLength(0)
    expect(start.project.connections).toHaveLength(0)
    expect(start.past).toHaveLength(0)
  })
})

describe('deterministic spur transmission designer', () => {
  it('designs exact 1200->200 RPM @ 1 N·m two-stage gearbox (20T->40T + 20T->60T) and validates via proposal + solver', () => {
    const design = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: 200,
      inputTorqueNm: 1,
    })

    expect(design.ok).toBe(true)
    if (!design.ok) return

    expect(design.stageCount).toBe(2)
    expect(design.stages).toHaveLength(2)
    expect(design.stages[0]).toMatchObject({
      stageIndex: 1,
      driverTeeth: 20,
      drivenTeeth: 40,
      ratio: 2,
      centerDistanceMm: 60,
      inputRpm: 1200,
      outputRpm: -600,
    })
    expect(design.stages[1]).toMatchObject({
      stageIndex: 2,
      driverTeeth: 20,
      drivenTeeth: 60,
      ratio: 3,
      centerDistanceMm: 80,
      inputRpm: -600,
      outputRpm: 200,
    })
    expect(design.summary.ratio).toBeCloseTo(6, 9)
    expect(design.summary.outputRpm).toBeCloseTo(200, 9)
    expect(design.summary.outputTorqueNm).toBeCloseTo(6, 9)
    expect(design.summary.inputPowerW).toBeCloseTo(125.663706, 6)
    expect(design.summary.outputPowerW).toBeCloseTo(125.663706, 6)
    expect(design.summary.lossW).toBeCloseTo(0, 9)

    const defIds = new Set(design.project.instances.map((i) => i.definitionId))
    expect(defIds).toEqual(new Set(['drive.v1', 'coupling.v1', 'shaft.v1', 'bearing.v1', 'spur.v1']))
    expect(design.analysis.status).toBe('solved')
    expect(design.analysis.issues).toEqual([])

    // Verify every port frame & relativePorts overlap/spacing.
    const byId = new Map(design.project.instances.map((i) => [i.id, i]))
    for (const c of design.project.connections) {
      const a = byId.get(c.driver.instanceId)!
      const b = byId.get(c.driven.instanceId)!
      const frameA = portFrame(a, c.driver.portId)
      const frameB = portFrame(b, c.driven.portId)
      expect(frameA.length).toBeGreaterThan(0)
      expect(frameB.length).toBeGreaterThan(0)
      const rel = relativePorts(a, c.driver.portId, b, c.driven.portId)
      expect(Math.abs(rel.alignment)).toBeCloseTo(1, 10)
      expect(rel.overlap).toBeGreaterThan(1e-6)
    }

    // Build and apply proposal on a fresh empty editor state, then test undo.
    const baseState = editor(emptyAssembly())
    const rev = projectRevision(baseState.project)
    const built = buildTransmissionProposal(
      { inputRpm: 1200, targetOutputRpm: 200, inputTorqueNm: 1 },
      rev,
      baseState.project,
    )
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.validation.valid).toBe(true)
    expect(built.validation.simulatedAnalysis?.status).toBe('solved')

    const applied = applyProposal(baseState, built.proposal)
    expect(solveNetwork(applied.project).result).toMatchObject({
      ratio: 6,
      outputRpm: 200,
      outputTorqueNm: 6,
    })
    expect(undo(applied).project).toEqual(baseState.project)
  })

  it('supports 1-stage reduction, overdrive, negative input speed, custom module/bounds, and per-stage efficiencies', () => {
    // 1-stage reduction: 1200 -> -600 RPM
    const oneStage = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: -600,
      inputTorqueNm: 2,
    })
    expect(oneStage.ok).toBe(true)
    if (oneStage.ok) {
      expect(oneStage.stageCount).toBe(1)
      expect(oneStage.stages[0]).toMatchObject({
        driverTeeth: 20,
        drivenTeeth: 40,
        ratio: 2,
        outputRpm: -600,
        outputTorqueNm: 4,
      })
    }

    // 1-stage overdrive: 600 -> -1200 RPM
    const overdrive = designSpurTransmission({
      inputRpm: 600,
      targetOutputRpm: -1200,
      inputTorqueNm: 4,
    })
    expect(overdrive.ok).toBe(true)
    if (overdrive.ok) {
      expect(overdrive.stageCount).toBe(1)
      expect(overdrive.stages[0]).toMatchObject({
        driverTeeth: 40,
        drivenTeeth: 20,
        ratio: 0.5,
        outputRpm: -1200,
        outputTorqueNm: 2,
      })
    }

    // Negative input RPM, same sign output (-1200 -> -200 RPM)
    const negSame = designSpurTransmission({
      inputRpm: -1200,
      targetOutputRpm: -200,
      inputTorqueNm: 1,
    })
    expect(negSame.ok).toBe(true)
    if (negSame.ok) {
      expect(negSame.stageCount).toBe(2)
      expect(negSame.summary.outputRpm).toBeCloseTo(-200, 9)
      expect(negSame.summary.outputTorqueNm).toBeCloseTo(6, 9)
    }

    // Fractional ratio 4/3 (800 -> -600 RPM)
    const fractional = designSpurTransmission({
      inputRpm: 800,
      targetOutputRpm: -600,
    })
    expect(fractional.ok).toBe(true)
    if (fractional.ok) {
      expect(fractional.stageCount).toBe(1)
      expect(fractional.achievedRatio).toBeCloseTo(4 / 3, 9)
      expect(fractional.summary.outputRpm).toBeCloseTo(-600, 9)
    }

    // Per-stage efficiencies: 0.9 and 0.8 -> cumulative 0.72
    const lossy = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: 200,
      inputTorqueNm: 1,
      stageEfficiencies: [0.9, 0.8],
    })
    expect(lossy.ok).toBe(true)
    if (lossy.ok) {
      expect(lossy.summary.efficiency).toBeCloseTo(0.72, 9)
      expect(lossy.summary.outputTorqueNm).toBeCloseTo(4.32, 9)
      expect(lossy.summary.outputPowerW).toBeCloseTo(90.477868423, 6)
      expect(lossy.summary.lossW).toBeCloseTo(35.18583772, 6)
    }

    // Custom small module (0.5 mm) and custom tooth bounds (17..120, 7:1 ratio in 1 stage -> 17T->119T)
    const sevenToOne = designSpurTransmission({
      inputRpm: 700,
      targetRatio: 7,
      stages: 1,
      moduleMm: 0.5,
      faceWidthMm: 4,
    })
    expect(sevenToOne.ok).toBe(true)
    if (sevenToOne.ok) {
      expect(sevenToOne.stages[0]).toMatchObject({
        driverTeeth: 17,
        drivenTeeth: 119,
        ratio: 7,
      })
      expect(sevenToOne.analysis.status).toBe('solved')
    }

    // Zero input speed with explicit targetRatio
    const zeroSpeed = designSpurTransmission({
      inputRpm: 0,
      targetOutputRpm: 0,
      targetRatio: 6,
      stages: 2,
      inputTorqueNm: 2,
    })
    expect(zeroSpeed.ok).toBe(true)
    if (zeroSpeed.ok) {
      expect(zeroSpeed.summary.outputTorqueNm).toBeCloseTo(12, 9)
      expect(zeroSpeed.summary.outputPowerW).toBe(0)
    }
  })

  it('clearly reports unsupported requests (unachievable ratios, >2 stages, direction mismatch, negative torque, non-finite)', () => {
    // Unachievable irrational / out-of-bounds ratios
    const piRatio = designSpurTransmission({ inputRpm: 1000, targetRatio: Math.PI })
    expect(piRatio.ok).toBe(false)
    if (!piRatio.ok) expect(piRatio.code).toBe('unachievable-ratio')

    const tooHigh = designSpurTransmission({ inputRpm: 1000, targetRatio: 100 })
    expect(tooHigh.ok).toBe(false)
    if (!tooHigh.ok) expect(tooHigh.code).toBe('unachievable-ratio')

    const singleStageTooHigh = designSpurTransmission({
      inputRpm: 1000,
      targetRatio: 10,
      stages: 1,
    })
    expect(singleStageTooHigh.ok).toBe(false)
    if (!singleStageTooHigh.ok) expect(singleStageTooHigh.code).toBe('unachievable-ratio')

    // >2 stages
    const threeStages = designSpurTransmission({
      inputRpm: 1200,
      targetRatio: 8,
      stages: 3,
    })
    expect(threeStages.ok).toBe(false)
    if (!threeStages.ok) expect(threeStages.code).toBe('unsupported-stages')

    // Direction mismatch
    const wrongDir1 = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: 600,
      stages: 1,
    })
    expect(wrongDir1.ok).toBe(false)
    if (!wrongDir1.ok) expect(wrongDir1.code).toBe('unsupported-direction')

    const wrongDir2 = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: -200,
      stages: 2,
    })
    expect(wrongDir2.ok).toBe(false)
    if (!wrongDir2.ok) expect(wrongDir2.code).toBe('unsupported-direction')

    // Negative torque
    const negTorque = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: 200,
      inputTorqueNm: -1,
    })
    expect(negTorque.ok).toBe(false)
    if (!negTorque.ok) expect(negTorque.code).toBe('invalid-input')

    // Non-finite inputs
    const nanRpm = designSpurTransmission({
      inputRpm: Number.NaN,
      targetOutputRpm: 200,
    })
    expect(nanRpm.ok).toBe(false)
    if (!nanRpm.ok) expect(nanRpm.code).toBe('invalid-input')

    const infTorque = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: 200,
      inputTorqueNm: Number.POSITIVE_INFINITY,
    })
    expect(infTorque.ok).toBe(false)
    if (!infTorque.ok) expect(infTorque.code).toBe('invalid-input')

    // Out-of-bounds teeth
    const badTeeth = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: -600,
      minTeeth: 2,
    })
    expect(badTeeth.ok).toBe(false)
    if (!badTeeth.ok) expect(badTeeth.code).toBe('invalid-input')

    // Bore too big for module/teeth
    const badBore = designSpurTransmission({
      inputRpm: 1200,
      targetOutputRpm: -600,
      moduleMm: 0.5,
      boreMm: 10,
      maxTeeth: 20,
    })
    expect(badBore.ok).toBe(false)
    if (!badBore.ok) expect(badBore.code).toBe('invalid-geometry')

    // buildTransmissionProposal propagates failure cleanly
    const failedProp = buildTransmissionProposal(
      { inputRpm: 1200, targetRatio: 8, stages: 3 },
      '0123456789abcdef',
    )
    expect(failedProp.ok).toBe(false)
  })
})
