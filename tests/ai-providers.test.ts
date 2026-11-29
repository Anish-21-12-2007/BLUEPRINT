import { afterEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  buildDiscoveryRequest,
  buildGenerateRequest,
  normalizeHttpError,
  parseDiscoveryResponse,
  parseGenerateResponse,
  redactSecrets,
} from '../src/core/ai/adapters'
import {
  buildEngineeringContext,
  DEFAULT_CONTEXT_SCOPE,
  projectRevision,
} from '../src/core/ai/context'
import { validateEndpointUrl } from '../src/core/ai/endpoints'
import { AiSettings, defaultAiSettings, type ProviderConfig } from '../src/core/ai/types'
import { gearboxDemo } from '../src/projects/assembly'
import { writeProject, readProject } from '../src/projects/container'
import { solveNetwork } from '../src/simulation/mechanical/network'

const require = createRequire(import.meta.url)

describe('AI provider configuration, endpoints, and adapters', () => {
  it('provides valid built-in defaults without hardcoded future models or keys', () => {
    const settings = defaultAiSettings()
    expect(AiSettings.parse(settings)).toEqual(settings)
    expect(settings.enabled).toBe(false)
    expect(settings.activeProviderId).toBeNull()
    expect(settings.providers.every((p) => p.model === '')).toBe(true)
    const agentRouter = settings.providers.find((p) => p.id === 'agent-router')!
    expect(agentRouter.baseUrl).toBe('')
  })

  it('rejects duplicate provider IDs and invalid active provider references', () => {
    const settings = defaultAiSettings()
    expect(() => AiSettings.parse({ ...settings, activeProviderId: 'nonexistent' })).toThrow()
    expect(() =>
      AiSettings.parse({
        ...settings,
        providers: [settings.providers[0], settings.providers[0]],
      }),
    ).toThrow()
  })

  it('validates endpoints and rejects unsafe protocols, embedded credentials, and internal/metadata hosts', () => {
    expect(
      validateEndpointUrl('https://generativelanguage.googleapis.com/v1beta', 'gemini').ok,
    ).toBe(true)
    expect(validateEndpointUrl('http://localhost:11434/', 'ollama')).toEqual({
      ok: true,
      normalizedUrl: 'http://localhost:11434',
      isLocal: true,
    })
    expect(validateEndpointUrl('http://127.0.0.1:1234/v1', 'lmstudio').ok).toBe(true)

    const badCases: Array<[string, ProviderConfig['kind']]> = [
      ['http://api.openai.com/v1', 'openai'],
      ['file:///C:/secrets.json', 'openai-compatible'],
      ['javascript:alert(1)', 'openai-compatible'],
      ['https://user:pass@api.openai.com/v1', 'openai'],
      ['https://api.openai.com/v1?key=abc', 'openai'],
      ['https://169.254.169.254/latest/meta-data', 'openai-compatible'],
      ['http://metadata.google.internal/computeMetadata/v1', 'openai-compatible'],
      ['https://10.0.0.5/v1', 'openai-compatible'],
      ['https://192.168.1.10/v1', 'openai-compatible'],
      ['http://0.0.0.0:11434', 'ollama'],
      ['https://example.com', 'ollama'],
    ]
    for (const [url, kind] of badCases) {
      expect(validateEndpointUrl(url, kind).ok).toBe(false)
    }
  })

  it('constructs and parses Google Gemini discovery and generateContent requests', () => {
    const gemini = {
      ...defaultAiSettings().providers.find((p) => p.id === 'gemini')!,
      model: 'gemini-2.5-flash',
    }
    const disc = buildDiscoveryRequest(gemini, 'AIzaMockKey1234567890')
    expect(disc.url).toBe('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100')
    expect(disc.headers['x-goog-api-key']).toBe('AIzaMockKey1234567890')
    expect(disc.headers.Authorization).toBeUndefined()

    const models = parseDiscoveryResponse(
      gemini,
      JSON.stringify({
        models: [
          { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    )
    expect(models).toEqual(['gemini-2.5-flash'])

    const gen = buildGenerateRequest(
      gemini,
      {
        requestId: 'req-1',
        providerId: gemini.id,
        systemInstruction: 'Be concise',
        userMessage: 'Check gear ratio',
        structuredSchema: { type: 'OBJECT', properties: { answer: { type: 'STRING' } } },
      },
      'AIzaMockKey1234567890',
    )
    expect(gen.http.url).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    )
    expect(gen.http.headers['x-goog-api-key']).toBe('AIzaMockKey1234567890')
    const body = JSON.parse(gen.http.body!)
    expect(body.systemInstruction.parts[0].text).toBe('Be concise')
    expect(body.generationConfig.responseMimeType).toBe('application/json')

    const parsed = parseGenerateResponse(
      gemini,
      {
        requestId: 'req-1',
        providerId: gemini.id,
        userMessage: 'x',
        structuredSchema: { type: 'OBJECT' },
      },
      'gemini-2.5-flash',
      JSON.stringify({
        candidates: [{ content: { parts: [{ text: '{"answer":"2:1"}' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      }),
    )
    expect(parsed.structured).toEqual({ answer: '2:1' })
    expect(parsed.usage).toEqual({ inputTokens: 10, outputTokens: 5, totalTokens: 15 })
  })

  it('constructs and parses OpenAI and OpenAI-compatible requests while respecting capability flags', () => {
    const openai = {
      ...defaultAiSettings().providers.find((p) => p.id === 'openai')!,
      model: 'gpt-4o-mini',
    }
    const gen = buildGenerateRequest(
      openai,
      { requestId: 'req-2', providerId: openai.id, userMessage: 'Hello' },
      'sk-test-1234567890',
    )
    expect(gen.http.url).toBe('https://api.openai.com/v1/chat/completions')
    expect(gen.http.headers.Authorization).toBe('Bearer sk-test-1234567890')

    const parsed = parseGenerateResponse(
      openai,
      { requestId: 'req-2', providerId: openai.id, userMessage: 'Hello' },
      'gpt-4o-mini',
      JSON.stringify({
        model: 'gpt-4o-mini',
        choices: [{ message: { content: 'Ready.' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 4, completion_tokens: 2, total_tokens: 6 },
      }),
    )
    expect(parsed.text).toBe('Ready.')
    expect(parsed.usage).toEqual({ inputTokens: 4, outputTokens: 2, totalTokens: 6 })

    // OpenRouter header + Agent Router capability rejection
    const openrouter = {
      ...defaultAiSettings().providers.find((p) => p.id === 'openrouter')!,
      model: 'openai/gpt-4o-mini',
    }
    expect(buildDiscoveryRequest(openrouter, 'sk-or-12345').headers['X-Title']).toBe('Blueprint')

    const agentRouter = {
      ...defaultAiSettings().providers.find((p) => p.id === 'agent-router')!,
      baseUrl: 'https://router.example.com/v1',
      model: 'custom-model',
    }
    expect(() => buildDiscoveryRequest(agentRouter, 'sk-ar-12345')).toThrow('Model discovery')
    expect(() =>
      buildGenerateRequest(
        agentRouter,
        {
          requestId: 'req-3',
          providerId: agentRouter.id,
          userMessage: 'Hello',
          structuredSchema: { type: 'object' },
        },
        'sk-ar-12345',
      ),
    ).toThrow('Structured output')
  })

  it('constructs and parses Ollama and LM Studio local requests without requiring API keys', () => {
    const ollama = {
      ...defaultAiSettings().providers.find((p) => p.id === 'ollama')!,
      model: 'llama3.1',
    }
    expect(buildDiscoveryRequest(ollama).url).toBe('http://localhost:11434/api/tags')
    expect(
      parseDiscoveryResponse(ollama, JSON.stringify({ models: [{ name: 'llama3.1:latest' }] })),
    ).toEqual(['llama3.1:latest'])

    const req = buildGenerateRequest(ollama, {
      requestId: 'req-o',
      providerId: ollama.id,
      userMessage: 'Hi',
    })
    expect(req.http.url).toBe('http://localhost:11434/api/chat')
    expect(JSON.parse(req.http.body!).stream).toBe(false)
    expect(
      parseGenerateResponse(
        ollama,
        { requestId: 'req-o', providerId: ollama.id, userMessage: 'Hi' },
        'llama3.1',
        JSON.stringify({
          message: { role: 'assistant', content: 'Local ok' },
          done_reason: 'stop',
          prompt_eval_count: 8,
          eval_count: 4,
        }),
      ).usage,
    ).toEqual({ inputTokens: 8, outputTokens: 4, totalTokens: 12 })

    const lmstudio = {
      ...defaultAiSettings().providers.find((p) => p.id === 'lmstudio')!,
      model: 'local-model',
    }
    expect(buildDiscoveryRequest(lmstudio).url).toBe('http://localhost:1234/v1/models')
    expect(
      buildGenerateRequest(lmstudio, {
        requestId: 'req-l',
        providerId: lmstudio.id,
        userMessage: 'Ping',
      }).http.url,
    ).toBe('http://localhost:1234/v1/chat/completions')
  })

  it('normalizes HTTP errors, enforces credential requirements, and redacts secrets', () => {
    const openai = {
      ...defaultAiSettings().providers.find((p) => p.id === 'openai')!,
      model: 'gpt-4o',
    }
    expect(() =>
      buildGenerateRequest(openai, { requestId: 'r', providerId: 'openai', userMessage: 'Hi' }),
    ).toThrow('API key required')

    const secret = 'sk-super-secret-token-9999'
    expect(normalizeHttpError(401, `Invalid key ${secret}`, [secret])).toMatchObject({
      code: 'invalid-credentials',
      status: 401,
    })
    expect(normalizeHttpError(401, `Invalid key ${secret}`, [secret]).message).not.toContain(secret)
    expect(normalizeHttpError(402, 'No credits').code).toBe('insufficient-credits')
    expect(normalizeHttpError(404, 'Model missing').code).toBe('invalid-model')
    expect(normalizeHttpError(429, 'Too many requests').code).toBe('rate-limit')
    expect(normalizeHttpError(503, 'Down').code).toBe('unavailable')
    expect(
      redactSecrets('Bearer my-secret-token-xyz ?key=AIzaAbcd123456789012345', []),
    ).not.toContain('my-secret-token-xyz')
  })

  it('builds bounded engineering context excluding GLB bytes, file paths, and credentials', () => {
    const project = gearboxDemo()
    project.assets.push({
      assetId: '00000000-0000-4000-8000-000000000001',
      kind: 'glb',
      relativePath: 'assets/00000000-0000-4000-8000-000000000001.glb',
      name: 'Mesh.glb',
      byteLength: 100,
      triangles: 12,
      meshes: 1,
      sizeMm: [10, 10, 10],
    })
    project.instances[0].visualAssetId = '00000000-0000-4000-8000-000000000001'
    const analysis = solveNetwork(project)

    const ctx = buildEngineeringContext(project, analysis, 'driver', {
      ...DEFAULT_CONTEXT_SCOPE,
      selectedOnly: true,
    })
    const json = JSON.stringify(ctx)
    expect(ctx.components).toHaveLength(1)
    expect(ctx.components[0].id).toBe('driver')
    expect(ctx.projectRevision).toBe(projectRevision(project))
    expect(json).not.toContain('visualAssetId')
    expect(json).not.toContain('Mesh.glb')
    expect(json).not.toContain('C:\\')

    // Project persistence .blueprint container stays strictly free of AI config/credentials.
    const saved = writeProject({ ...gearboxDemo() }, () => undefined)
    const reopened = readProject(saved)
    expect(reopened.project.instances).toHaveLength(2)
    expect(new TextDecoder().decode(saved)).not.toContain('sk-')
  })
})

describe('AI credential storage encryption and session-only fallback', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  it('encrypts persisted keys when OS encryption is available and redacts masked hints', async () => {
    const { createCredentialStore } =
      require('../dist/main/ai-credentials.cjs') as typeof import('../src/main/ai-credentials.cjs')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bp-cred-enc-'))
    dirs.push(dir)
    const fakeBackend = {
      isEncryptionAvailable: () => true,
      encryptString: (v: string) => Buffer.from('ENC:' + Buffer.from(v).toString('base64')),
      decryptString: (b: Buffer) =>
        Buffer.from(b.toString('utf8').slice(4), 'base64').toString('utf8'),
    }
    const store = createCredentialStore(dir, fakeBackend)
    const secret = 'sk-test-persistent-123456'
    const status = await store.setSecret('openai', secret, true)
    expect(status).toEqual({ hasKey: true, maskedHint: '••••••••', persistent: true })

    const diskFile = path.join(dir, 'ai-credentials.enc.json')
    expect(existsSync(diskFile)).toBe(true)
    expect(readFileSync(diskFile, 'utf8')).not.toContain(secret)

    // New instance reloads encrypted key cleanly
    const reloaded = createCredentialStore(dir, fakeBackend)
    expect(await reloaded.getSecret('openai')).toBe(secret)
    await reloaded.clearSecret('openai')
    expect(await reloaded.getSecret('openai')).toBeUndefined()
  })

  it('falls back to session-only memory storage when OS encryption is unavailable', async () => {
    const { createCredentialStore } =
      require('../dist/main/ai-credentials.cjs') as typeof import('../src/main/ai-credentials.cjs')
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bp-cred-mem-'))
    dirs.push(dir)
    const unavailableBackend = {
      isEncryptionAvailable: () => false,
      encryptString: () => {
        throw Error('Unavailable')
      },
      decryptString: () => {
        throw Error('Unavailable')
      },
    }
    const store = createCredentialStore(dir, unavailableBackend)
    const secret = 'AIzaSessionOnlySecret9876'
    const status = await store.setSecret('gemini', secret, true)
    expect(status).toEqual({ hasKey: true, maskedHint: '••••••••', persistent: false })
    expect(existsSync(path.join(dir, 'ai-credentials.enc.json'))).toBe(false)
    expect(await store.getSecret('gemini')).toBe(secret)
  })
})
