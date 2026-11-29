import { describe, expect, it } from 'vitest'
import { projectRevision } from '../src/core/ai/context'
import {
  applyProposal,
  maxProposalBytes,
  maxProposalOperations,
  validateProposal,
} from '../src/core/ai/proposals'
import { editor, execute, undo } from '../src/editor/commands'
import { emptyAssembly, gearboxDemo } from '../src/projects/assembly'
import { solveNetwork } from '../src/simulation/mechanical/network'

describe('AI engineering proposal validation, simulation preview, and approval transactions', () => {
  it('validates and simulates a valid proposal against the authoritative project without mutating it', () => {
    const start = editor(gearboxDemo())
    const rev = projectRevision(start.project)
    const proposal = {
      version: 1,
      proposalId: 'prop-1',
      baseRevision: rev,
      explanation: 'Increase driven gear to 60T and shift center distance to 80 mm for 3:1 reduction.',
      operations: [
        {
          type: 'properties',
          id: 'driven',
          properties: { teeth: 60 },
        },
        {
          type: 'pose',
          id: 'driven',
          pose: { position: [80, 0, 0], rotation: [0, 0, 3] },
        },
      ],
    }

    const preview = validateProposal(proposal, start.project)
    expect(preview.valid).toBe(true)
    expect(preview.stale).toBe(false)
    expect(preview.operationPreviews.every((o) => o.valid)).toBe(true)
    expect(preview.simulatedAnalysis?.status).toBe('solved')
    expect(preview.simulatedAnalysis?.result?.ratio).toBeCloseTo(3, 6)
    expect(preview.simulatedAnalysis?.result?.outputRpm).toBeCloseTo(-400, 6)
    expect(preview.simulatedAnalysis?.result?.outputTorqueNm).toBeCloseTo(3, 6)

    // Authoritative project must remain completely unchanged until explicit approval.
    expect(start.project.instances[1].properties.teeth).toBe(40)
    expect(start.project.instances[1].pose.position[0]).toBe(60)

    const applied = applyProposal(start, proposal)
    expect(applied.project.instances[1].properties.teeth).toBe(60)
    expect(solveNetwork(applied.project).result?.ratio).toBeCloseTo(3, 6)
    // Entire proposal is a single coherent undoable transaction.
    expect(undo(applied).project).toEqual(start.project)
  })

  it('rejects stale proposals when the project changed after proposal generation', () => {
    const start = editor(gearboxDemo())
    const oldRev = projectRevision(start.project)
    const edited = execute(start, { type: 'projectName', name: 'Modified assembly' })
    const proposal = {
      version: 1,
      proposalId: 'prop-stale',
      baseRevision: oldRev,
      explanation: 'Rename driving gear.',
      operations: [{ type: 'rename', id: 'driver', name: 'Pinion' }],
    }
    const preview = validateProposal(proposal, edited.project)
    expect(preview.valid).toBe(false)
    expect(preview.stale).toBe(true)
    expect(() => applyProposal(edited, proposal)).toThrow('stale')
  })

  it('rejects unknown actions, invalid components/properties, non-finite numbers, and unsafe sizes', () => {
    const start = editor(gearboxDemo())
    const rev = projectRevision(start.project)

    // Unknown operation
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-op',
          baseRevision: rev,
          explanation: 'Run shell',
          operations: [{ type: 'exec', command: 'powershell' }],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Disallowed imported.v1 synthesis
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-def',
          baseRevision: rev,
          explanation: 'Fake import',
          operations: [{ type: 'add', definitionId: 'imported.v1' }],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Unknown property key
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-prop-key',
          baseRevision: rev,
          explanation: 'Inject property',
          operations: [{ type: 'properties', id: 'driver', properties: { secretKey: 42 } }],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Out-of-range engineering dimension
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-teeth',
          baseRevision: rev,
          explanation: 'Too many teeth',
          operations: [{ type: 'properties', id: 'driver', properties: { teeth: 999 } }],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Non-finite number
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'bad-nan',
          baseRevision: rev,
          explanation: 'NaN pose',
          operations: [
            {
              type: 'pose',
              id: 'driver',
              pose: { position: [Number.NaN, 0, 0], rotation: [0, 0, 0] },
            },
          ],
        },
        start.project,
      ).valid,
    ).toBe(false)

    // Too many operations & oversized payload
    expect(
      validateProposal(
        {
          version: 1,
          proposalId: 'too-many',
          baseRevision: rev,
          explanation: 'Too many ops',
          operations: Array.from({ length: maxProposalOperations + 1 }, () => ({
            type: 'rename',
            id: 'driver',
            name: 'X',
          })),
        },
        start.project,
      ).valid,
    ).toBe(false)

    expect(validateProposal('{"x":"' + 'a'.repeat(maxProposalBytes + 10) + '"}', start.project).valid).toBe(
      false,
    )
  })

  it('preserves the original assembly if a multi-step proposal fails partway through', () => {
    const start = editor(emptyAssembly())
    const rev = projectRevision(start.project)
    const partialFail = {
      version: 1,
      proposalId: 'partial',
      baseRevision: rev,
      explanation: 'Add a plate then modify a non-existent part.',
      operations: [
        { type: 'add', definitionId: 'plate.v1', name: 'Plate A' },
        { type: 'rename', id: 'missing-id', name: 'Broken' },
      ],
    }
    const preview = validateProposal(partialFail, start.project)
    expect(preview.valid).toBe(false)
    expect(preview.operationPreviews[0].valid).toBe(true)
    expect(preview.operationPreviews[1].valid).toBe(false)
    expect(() => applyProposal(start, partialFail)).toThrow('Unknown component instance')
    expect(start.project.instances).toHaveLength(0)
  })
})
