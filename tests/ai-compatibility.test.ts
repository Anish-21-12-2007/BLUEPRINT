import { gearboxDemo } from '../src/projects/assembly'
import { editor, undo } from '../src/editor/commands'
import { applyProposal } from '../src/core/ai/proposals'
import { projectRevision } from '../src/core/ai/context'
import { solveNetwork } from '../src/simulation/mechanical/network'
import { describe, it, expect } from 'vitest'
import {
  buildGenerateRequest,
  buildDiscoveryRequest,
  parseGenerateResponse,
  parseDiscoveryResponse,
  normalizeApiBase,
} from '../src/core/ai/adapters'
import { getProposalJsonSchema } from '../src/core/ai/engineeringPrompt'
import { defaultAiSettings, AiSettings, type ProviderConfig } from '../src/core/ai/types'
const gemini = { ...defaultAiSettings().providers[0], model: 'gemini-4-hydrogen' }
const req = { requestId: 'test', providerId: 'gemini', userMessage: 'Test synthetic transmission' }
const generate = (body: unknown) =>
  parseGenerateResponse(gemini, req, gemini.model, JSON.stringify(body))
describe('provider wire contracts', () => {
  it('avoids the legacy responseSchema rejection of additionalProperties', () => {
    const config = JSON.parse(
      buildGenerateRequest(
        gemini,
        { ...req, structuredSchema: getProposalJsonSchema(), expectProposal: true },
        'fake',
      ).http.body!,
    ).generationConfig
    expect(config.responseSchema).toBeUndefined()
    expect(config.responseMimeType).toBe('application/json')
    const schema = config.responseJsonSchema
    expect(schema.additionalProperties).toBe(false)
    expect(schema.properties.operations.items.anyOf).toBeUndefined()
    expect(schema.properties.operations.items.properties.type.enum).toHaveLength(8)
    expect(schema.properties.operations.maxItems).toBeUndefined()
    expect(JSON.stringify(schema)).not.toMatch(/"\$schema"|"const"|"oneOf"|"propertyNames"/)
  })
  it('keeps ordinary text mode bounded without a schema', () => {
    const config = JSON.parse(
      buildGenerateRequest(gemini, { ...req, expectProposal: true }, 'fake').http.body!,
    ).generationConfig
    expect(config.maxOutputTokens).toBe(8192)
    expect(config.responseJsonSchema).toBeUndefined()
  })
  it('ignores reasoning parts and preserves the ordered final answer parts', () => {
    expect(
      generate({
        candidates: [
          {
            content: {
              parts: [{ thought: true, text: 'internal' }, { text: 'Gear' }, { text: ' ratio' }],
            },
            finishReason: 'STOP',
          },
        ],
      }).text,
    ).toBe('Gear ratio')
  })
  it('can use a later complete candidate', () => {
    expect(
      generate({
        candidates: [null, { finishReason: 'SAFETY' }, { content: { parts: [{ text: 'Ready' }] } }],
      }).text,
    ).toBe('Ready')
  })
  it.each([
    [{ promptFeedback: { blockReason: 'SAFETY' }, candidates: [] }, 'blocked the prompt (SAFETY)'],
    [
      { usageMetadata: { thoughtsTokenCount: 2048 }, candidates: [{ finishReason: 'MAX_TOKENS' }] },
      '2048 thinking tokens',
    ],
    [
      { candidates: [{ finishReason: 'MAX_TOKENS', content: { parts: [{ text: 'partial' }] } }] },
      'MAX_TOKENS',
    ],
    [{ candidates: [] }, '0 candidate(s)'],
    [
      { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png' } }] } }] },
      'no complete answer',
    ],
  ])('reports provider evidence for incomplete answers (%j)', (body, hint) =>
    expect(() => generate(body)).toThrow(hint),
  )
  it('only discovers models with a text generation method and excludes dedicated media models', () => {
    expect(
      parseDiscoveryResponse(
        gemini,
        JSON.stringify({
          models: [
            { name: 'models/gemini-4-hydrogen', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/unknown' },
            { name: 'models/gemini-native-audio', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/embedding', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
      ),
    ).toEqual(['gemini-4-hydrogen'])
  })
  it.each(['bearer', 'x-api-key', 'x-goog-api-key'] as const)(
    'uses one configured authentication header for %s',
    (authHeader) => {
      const provider: ProviderConfig = {
        ...gemini,
        kind: 'openai-compatible',
        authHeader,
        baseUrl: 'https://gateway.example/v1/chat/completions',
      }
      const gen = buildGenerateRequest(provider, req, 'fake').http
      expect(gen.url).toBe('https://gateway.example/v1/chat/completions')
      expect(buildDiscoveryRequest(provider, 'fake').url).toBe('https://gateway.example/v1/models')
      expect(Object.keys(gen.headers)).toEqual([
        'Content-Type',
        authHeader === 'bearer' ? 'Authorization' : authHeader,
      ])
      expect(
        Object.keys(
          buildGenerateRequest({ ...provider, requiresApiKey: false }, req, 'fake').http.headers,
        ),
      ).toEqual(['Content-Type'])
    },
  )
  it('normalizes an Ollama endpoint and generation resource name', () => {
    expect(normalizeApiBase('http://localhost:11434/api/chat', 'ollama')).toBe(
      'http://localhost:11434',
    )
    expect(
      buildGenerateRequest({ ...gemini, model: 'models/gemini-4-hydrogen' }, req, 'fake').model,
    ).toBe('gemini-4-hydrogen')
  })
  it('implements Messages with bounded output and text-only parsing', () => {
    const profile: ProviderConfig = {
      ...gemini,
      kind: 'anthropic',
      baseUrl: 'https://gateway.example/v1/messages',
      model: 'test-model',
    }
    const request = buildGenerateRequest(
      profile,
      { ...req, expectProposal: true, systemInstruction: 'system' },
      'fake',
    ).http
    expect(request.url).toBe('https://gateway.example/v1/messages')
    expect(request.headers).toMatchObject({
      'x-api-key': 'fake',
      'anthropic-version': '2023-06-01',
    })
    expect(JSON.parse(request.body!)).toMatchObject({
      model: 'test-model',
      system: 'system',
      max_tokens: 8192,
    })
    expect(
      parseGenerateResponse(
        profile,
        req,
        'test-model',
        JSON.stringify({
          content: [
            { type: 'thinking', thinking: 'private' },
            { type: 'text', text: 'done' },
          ],
          stop_reason: 'end_turn',
        }),
      ).text,
    ).toBe('done')
  })
  it('preserves existing version-1 provider IDs, endpoints and options', () => {
    const legacy = defaultAiSettings()
    expect(AiSettings.parse(legacy)).toEqual(legacy)
  })
})

it('applies a parsed input-only Gemini modification and preserves exact geometry and topology', () => {
  const base=editor(gearboxDemo())
  const patch={version:1,proposalId:'set-900',baseRevision:projectRevision(base.project),explanation:'Set the input to 900 rpm.',
    operations:[{type:'input',input:{version:1,inputRpm:900,torqueNm:1,efficiency:1}}]}
  const reply=parseGenerateResponse(gemini,{...req,expectProposal:true,structuredSchema:getProposalJsonSchema()},gemini.model,JSON.stringify({
    candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(patch)}]}}],
  }))
  const next=applyProposal(base,reply.structured)
  expect(next.project.instances).toEqual(base.project.instances)
  expect(next.project.connections).toEqual(base.project.connections)
  expect(solveNetwork(next.project).result).toMatchObject({ratio:2,outputRpm:-450,outputTorqueNm:2})
  expect(undo(next).project.input.inputRpm).toBe(1200)
})
