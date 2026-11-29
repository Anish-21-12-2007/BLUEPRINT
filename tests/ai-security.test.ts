import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { isBlockedIpAddress, isLoopbackHost, validateEndpointUrl } from '../src/core/ai/endpoints'
import { defaultAiSettings, type ProviderConfig } from '../src/core/ai/types'
import type { AiServiceOptions, DnsLookupFn } from '../src/main/ai-service.cts'

const require = createRequire(import.meta.url)

type AiServiceModule = typeof import('../src/main/ai-service.cts')

function latestMtimeMs(dir: string): number {
  let latest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      latest = Math.max(latest, latestMtimeMs(full))
    } else if (entry.isFile()) {
      latest = Math.max(latest, statSync(full).mtimeMs)
    }
  }
  return latest
}

function ensureBuiltDesktopAi() {
  const rootDir = path.resolve(import.meta.dirname, '..')
  const aiCoreOut = path.join(rootDir, 'dist', 'main', 'ai-core.cjs')
  const aiServiceOut = path.join(rootDir, 'dist', 'main', 'ai-service.cjs')
  const coreMtime = latestMtimeMs(path.join(rootDir, 'src', 'core', 'ai'))
  const mainMtime = latestMtimeMs(path.join(rootDir, 'src', 'main'))

  const needsCoreBuild = !existsSync(aiCoreOut) || statSync(aiCoreOut).mtimeMs < coreMtime
  const needsServiceBuild = !existsSync(aiServiceOut) || statSync(aiServiceOut).mtimeMs < mainMtime

  if (needsCoreBuild) {
    execFileSync(
      process.execPath,
      [
        path.join(rootDir, 'node_modules', 'vite', 'bin', 'vite.js'),
        'build',
        '--config',
        'vite.ai.config.ts',
      ],
      { cwd: rootDir, stdio: 'pipe' },
    )
    delete require.cache[aiCoreOut]
  }
  if (needsServiceBuild) {
    execFileSync(
      process.execPath,
      [
        path.join(rootDir, 'node_modules', 'typescript', 'bin', 'tsc'),
        '-p',
        'tsconfig.desktop.json',
      ],
      { cwd: rootDir, stdio: 'pipe' },
    )
    delete require.cache[aiServiceOut]
  }
}

function loadAiService(): AiServiceModule {
  return require('../dist/main/ai-service.cjs') as AiServiceModule
}

describe('AI endpoint and IP address hardening', () => {
  it('blocks private, loopback, link-local, multicast, unspecified, and obfuscated IPv4 encodings', () => {
    const blockedIps = [
      '0.0.0.0',
      '10.0.0.1',
      '100.64.0.1',
      '100.100.100.200',
      '127.0.0.1',
      '127.0.0.2',
      '169.254.169.254',
      '169.254.169.254.',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.1',
      '198.18.0.1',
      '224.0.0.1',
      '255.255.255.255',
      // Integer, hex, octal, and shorthand IPv4 encodings
      '2130706433',
      '0x7f000001',
      '0177.0.0.1',
      '0x7f.1',
      '127.1',
      '127.0.1',
      '2852039166',
      '0xa9fea9fe',
      '0251.0376.0251.0376',
      '012.0.0.1',
    ]
    for (const ip of blockedIps) {
      expect(isBlockedIpAddress(ip), `expected ${ip} to be blocked`).toBe(true)
    }
  })

  it('blocks IPv4-mapped, IPv4-translated, NAT64, 6to4, link-local, ULA, multicast, and loopback IPv6 addresses', () => {
    const blockedIpv6 = [
      '::',
      '[::]',
      '::1',
      '[::1]',
      '0:0:0:0:0:0:0:1',
      '[::ffff:127.0.0.1]',
      '::ffff:127.0.0.1',
      '[::ffff:169.254.169.254]',
      '::ffff:169.254.169.254',
      '[::ffff:7f00:1]',
      '[0:0:0:0:0:ffff:a9fe:a9fe]',
      '[0000:0000:0000:0000:0000:ffff:169.254.169.254]',
      '[::ffff:0:169.254.169.254]',
      '[::127.0.0.1]',
      '[64:ff9b::169.254.169.254]',
      '[2002:7f00:0001::]',
      'fe80::1',
      'fe80::1%eth0',
      'fc00::1',
      'fd12:3456:789a::1',
      'ff02::1',
    ]
    for (const ip of blockedIpv6) {
      expect(isBlockedIpAddress(ip), `expected ${ip} to be blocked`).toBe(true)
    }
  })

  it('allows public IPv4/IPv6 addresses and non-IP hostnames in isBlockedIpAddress', () => {
    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '198.51.100.10',
      '203.0.113.10',
      '2606:4700:4700::1111',
      '2001:4860:4860::8888',
      '[::ffff:8.8.8.8]',
      'api.openai.com',
    ]
    for (const value of allowed) {
      expect(isBlockedIpAddress(value), `expected ${value} not to be blocked`).toBe(false)
    }
  })

  it('rejects trailing-dot metadata hosts, integer/hex/octal IP URLs, and IPv4-mapped IPv6 URLs', () => {
    const blockedUrls: Array<[string, ProviderConfig['kind']]> = [
      ['https://metadata.google.internal./computeMetadata/v1', 'openai-compatible'],
      ['https://metadata.google./v1', 'openai-compatible'],
      ['https://service.internal./v1', 'openai-compatible'],
      ['https://printer.local./v1', 'openai-compatible'],
      ['https://evil.localhost/v1', 'openai-compatible'],
      ['http://2130706433:11434', 'ollama'],
      ['https://2130706433/v1', 'openai-compatible'],
      ['http://0x7f000001:11434', 'ollama'],
      ['http://0177.0.0.1:11434', 'ollama'],
      ['http://0x7f.1:11434', 'ollama'],
      ['https://2852039166/latest/meta-data', 'openai-compatible'],
      ['https://0xa9fea9fe/latest/meta-data', 'openai-compatible'],
      ['https://0251.0376.0251.0376/latest/meta-data', 'openai-compatible'],
      ['http://127.0.0.2:11434', 'ollama'],
      ['http://[::ffff:127.0.0.1]:11434', 'ollama'],
      ['https://[::ffff:127.0.0.1]/v1', 'openai-compatible'],
      ['https://[::ffff:169.254.169.254]/v1', 'openai-compatible'],
      ['https://[::ffff:7f00:1]/v1', 'openai-compatible'],
      ['https://[0:0:0:0:0:ffff:a9fe:a9fe]/v1', 'openai-compatible'],
      ['https://[0:0:0:0:0:ffff:169.254.169.254]/v1', 'openai-compatible'],
      ['https://[::ffff:0:169.254.169.254]/v1', 'openai-compatible'],
      ['https://[64:ff9b::169.254.169.254]/v1', 'openai-compatible'],
      ['https://[2002:7f00:1::]/v1', 'openai-compatible'],
      ['https://[fe80::1]/v1', 'openai-compatible'],
      ['https://[fd00::1]/v1', 'openai-compatible'],
      ['https://[ff02::1]/v1', 'openai-compatible'],
      ['https://[::]/v1', 'openai-compatible'],
    ]
    for (const [url, kind] of blockedUrls) {
      expect(validateEndpointUrl(url, kind).ok, `expected ${url} (${kind}) to be rejected`).toBe(
        false,
      )
    }
  })

  it('keeps explicit localhost, 127.0.0.1, and [::1] allowed for local HTTP providers', () => {
    const localKinds: ProviderConfig['kind'][] = ['ollama', 'lmstudio', 'openai-compatible']
    const localUrls = [
      ['http://localhost:11434/', 'http://localhost:11434'],
      ['http://127.0.0.1:1234/v1/', 'http://127.0.0.1:1234/v1'],
      ['http://[::1]:11434/', 'http://[::1]:11434'],
    ]
    for (const kind of localKinds) {
      for (const [input, expected] of localUrls) {
        expect(validateEndpointUrl(input, kind)).toEqual({
          ok: true,
          normalizedUrl: expected,
          isLocal: true,
        })
      }
    }
    expect(isLoopbackHost('localhost')).toBe(true)
    expect(isLoopbackHost('localhost.')).toBe(true)
    expect(isLoopbackHost('127.0.0.1')).toBe(true)
    expect(isLoopbackHost('[::1]')).toBe(true)
    expect(isLoopbackHost('127.0.0.2')).toBe(false)
  })
})

describe('AI main-process DNS rebinding and HTTP security guards', () => {
  const dirs: string[] = []
  beforeAll(() => {
    ensureBuiltDesktopAi()
  }, 30_000)
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  function createServiceHarness(options: { fetchImpl: typeof fetch; dnsLookup?: DnsLookupFn }) {
    const { registerAiService } = loadAiService()
    const dir = mkdtempSync(path.join(os.tmpdir(), 'bp-ai-sec-'))
    dirs.push(dir)
    const page = path.join(dir, 'index.html')
    const trustedUrl = pathToFileURL(page).href
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()
    const mainFrame = { url: trustedUrl }
    const webContents = { mainFrame }
    const fakeWin = {
      isDestroyed: () => false,
      webContents,
      once: () => fakeWin,
    } as unknown as Parameters<AiServiceModule['registerAiService']>[0]

    const fakeIpc = {
      handle: (
        channel: string,
        listener: (event: unknown, ...args: unknown[]) => Promise<unknown>,
      ) => {
        handlers.set(channel, listener)
      },
      removeHandler: (channel: string) => {
        handlers.delete(channel)
      },
    } as unknown as NonNullable<AiServiceOptions['ipcMain']>

    registerAiService(fakeWin, page, {
      userDataDir: dir,
      cryptoBackend: {
        isEncryptionAvailable: () => false,
        encryptString: () => {
          throw Error('Unavailable')
        },
        decryptString: () => {
          throw Error('Unavailable')
        },
      },
      ipcMain: fakeIpc,
      fetchImpl: options.fetchImpl,
      dnsLookup: options.dnsLookup,
    })

    const trustedEvent = { sender: webContents, senderFrame: mainFrame }
    const invoke = async <T = unknown>(channel: string, ...args: unknown[]): Promise<T> => {
      const fn = handlers.get(channel)
      if (!fn) throw Error(`Missing IPC handler: ${channel}`)
      return (await fn(trustedEvent, ...args)) as T
    }
    const invokeUntrusted = async (channel: string, ...args: unknown[]) => {
      const fn = handlers.get(channel)!
      return fn({ sender: webContents, senderFrame: { url: 'https://evil.example/' } }, ...args)
    }

    return { invoke, invokeUntrusted }
  }

  it('rejects DNS rebinding to private, loopback, metadata, or mixed IP lists before fetchImpl runs', async () => {
    const { executeProviderHttp } = loadAiService()
    const blockedDnsResults = [
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '::1', family: 6 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '10.0.0.8', family: 4 }],
      [{ address: '100.100.100.200', family: 4 }],
      [{ address: '::ffff:127.0.0.1', family: 6 }],
      [{ address: 'fe80::1', family: 6 }],
      [{ address: '0.0.0.0', family: 4 }],
      [{ address: '224.0.0.1', family: 4 }],
      // Mixed public + private resolution must fail closed.
      [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ],
    ]

    for (const addresses of blockedDnsResults) {
      const fetchSpy = vi.fn<typeof fetch>()
      await expect(
        executeProviderHttp(
          {
            url: 'https://rebind.example.com/v1/chat/completions',
            method: 'POST',
            headers: { Authorization: 'Bearer sk-never-leak-me-123456' },
            body: '{}',
          },
          {
            fetchImpl: fetchSpy,
            dnsLookup: async () => addresses,
          },
        ),
      ).rejects.toMatchObject({ aiCode: 'unsafe-endpoint' })
      expect(fetchSpy).not.toHaveBeenCalled()
    }
  })

  it('tests a draft without saving it and refuses to carry a stored credential to another destination', async () => {
    const fetchImpl = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ data: [{ id: 'synthetic' }] }), { status: 200 }),
    )
    const { invoke } = createServiceHarness({
      fetchImpl,
      dnsLookup: async () => [{ address: '93.184.216.34' }],
    })
    const settings = defaultAiSettings()
    const profile = { ...settings.providers.find((p) => p.kind === 'openai')!, model: 'synthetic' }
    expect(
      await invoke('ai:set-credential', {
        providerId: profile.id,
        apiKey: 'test-credential',
        remember: false,
      }),
    ).toMatchObject({ ok: true })
    const draft = { ...profile, baseUrl: 'https://gateway.example/v1', authHeader: 'x-api-key' }
    expect(await invoke('ai:test-draft', draft, '', 'discover')).toMatchObject({
      ok: false,
      error: { code: 'missing-credentials' },
    })
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(await invoke('ai:test-draft', draft, 'test-temporary', 'discover')).toMatchObject({
      ok: true,
      models: ['synthetic'],
    })
    expect(fetchImpl.mock.calls[0][1]?.headers).toEqual({ 'x-api-key': 'test-temporary' })
    expect(
      await invoke('ai:save-settings', {
        ...settings,
        providers: settings.providers.map((p) => (p.id === draft.id ? draft : p)),
      }),
    ).toMatchObject({ ok: false })
    const state = await invoke('ai:get-state')
    expect(state).toMatchObject({
      ok: true,
      settings: {
        providers: expect.arrayContaining([
          expect.objectContaining({ id: profile.id, baseUrl: profile.baseUrl }),
        ]),
      },
    })
  })

  it('blocks DNS-rebinding through registerAiService IPC without sending credentials and allows public DNS or explicit loopback', async () => {
    const secret = 'sk-secret-dns-test-998877'
    let resolvedIps: Array<{ address: string; family: number }> = [
      { address: '169.254.169.254', family: 4 },
    ]
    const fetchSpy = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const { invoke, invokeUntrusted } = createServiceHarness({
      fetchImpl: fetchSpy,
      dnsLookup: async () => resolvedIps,
    })

    // Unauthorized sender must be rejected
    expect(await invokeUntrusted('ai:get-state')).toMatchObject({ ok: false })

    const base = defaultAiSettings()
    const remoteProvider: ProviderConfig = {
      ...base.providers.find((p) => p.id === 'openai')!,
      baseUrl: 'https://rebind.example.com/v1',
      model: 'gpt-4o-mini',
    }
    const ollamaProvider: ProviderConfig = {
      ...base.providers.find((p) => p.id === 'ollama')!,
      baseUrl: 'http://[::1]:11434',
      model: 'llama3.1',
    }
    const localCompatProvider: ProviderConfig = {
      ...base.providers.find((p) => p.id === 'agent-router')!,
      baseUrl: 'http://127.0.0.1:8080/v1',
      model: 'local-model',
      requiresApiKey: false,
      capabilities: { modelDiscovery: true, structuredOutput: true },
    }

    const saveRes = await invoke<{ ok: boolean }>('ai:save-settings', {
      ...base,
      enabled: true,
      activeProviderId: remoteProvider.id,
      providers: [remoteProvider, ollamaProvider, localCompatProvider],
    })
    expect(saveRes.ok).toBe(true)

    await invoke('ai:set-credential', {
      providerId: remoteProvider.id,
      apiKey: secret,
      remember: false,
    })

    // Discovery and send-request must fail with unsafe-endpoint and NEVER invoke fetchSpy
    const discBlocked = await invoke<{ ok: false; error: { code: string; message: string } }>(
      'ai:discover-models',
      remoteProvider.id,
    )
    expect(discBlocked.ok).toBe(false)
    expect(discBlocked.error.code).toBe('unsafe-endpoint')
    expect(fetchSpy).not.toHaveBeenCalled()

    const sendBlocked = await invoke<{ ok: false; error: { code: string; message: string } }>(
      'ai:send-request',
      {
        requestId: 'req-rebind-1',
        providerId: remoteProvider.id,
        userMessage: 'hello',
      },
    )
    expect(sendBlocked.ok).toBe(false)
    expect(sendBlocked.error.code).toBe('unsafe-endpoint')
    expect(fetchSpy).not.toHaveBeenCalled()

    // Public DNS resolution succeeds and uses redirect: 'manual'
    resolvedIps = [{ address: '93.184.216.34', family: 4 }]
    const sendOk = await invoke<{ ok: boolean }>('ai:send-request', {
      requestId: 'req-public-1',
      providerId: remoteProvider.id,
      userMessage: 'hello',
    })
    expect(sendOk.ok).toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(fetchSpy.mock.calls[0]?.[1]?.redirect).toBe('manual')

    // Explicit [::1] and 127.0.0.1 work even when dnsLookup would return blocked IPs
    resolvedIps = [{ address: '127.0.0.1', family: 4 }]
    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          message: { role: 'assistant', content: 'Local IPv6 ok' },
          done_reason: 'stop',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    const ipv6LocalRes = await invoke<{ ok: true; response: { text: string } }>('ai:send-request', {
      requestId: 'req-local-v6',
      providerId: ollamaProvider.id,
      userMessage: 'ping',
    })
    expect(ipv6LocalRes.ok).toBe(true)
    expect(ipv6LocalRes.response.text).toBe('Local IPv6 ok')

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: 'local-model',
          choices: [{ message: { content: 'Local 127 ok' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    const compatLocalRes = await invoke<{ ok: true; response: { text: string } }>(
      'ai:send-request',
      {
        requestId: 'req-local-127',
        providerId: localCompatProvider.id,
        userMessage: 'ping',
      },
    )
    expect(compatLocalRes.ok).toBe(true)
    expect(compatLocalRes.response.text).toBe('Local 127 ok')
  })

  it('enforces redirect blocking, 2 MiB response limit, secret redaction, and contextConsent', async () => {
    const secret = 'sk-super-sensitive-key-445566'
    const fetchSpy = vi.fn<typeof fetch>()
    const { invoke } = createServiceHarness({
      fetchImpl: fetchSpy,
      dnsLookup: async () => [{ address: '93.184.216.34', family: 4 }],
    })

    const base = defaultAiSettings()
    const openai: ProviderConfig = {
      ...base.providers.find((p) => p.id === 'openai')!,
      model: 'gpt-4o-mini',
    }
    await invoke('ai:save-settings', {
      ...base,
      enabled: true,
      activeProviderId: openai.id,
      providers: [openai],
    })
    await invoke('ai:set-credential', {
      providerId: openai.id,
      apiKey: secret,
      remember: false,
    })

    // 1. Context consent enforcement (missing, mismatched provider, mismatched endpoint)
    const missingConsent = await invoke<{ ok: false; error: { code: string } }>('ai:send-request', {
      requestId: 'req-consent-1',
      providerId: openai.id,
      userMessage: 'analyze',
      context: { components: [] },
    })
    expect(missingConsent).toMatchObject({ ok: false, error: { code: 'consent-required' } })
    expect(fetchSpy).not.toHaveBeenCalled()

    const fullScope = {
      assembly: true,
      connections: true,
      operatingInput: true,
      solverResults: true,
      issues: true,
      selectedOnly: false,
    }
    const wrongEndpointConsent = await invoke<{ ok: false; error: { code: string } }>(
      'ai:send-request',
      {
        requestId: 'req-consent-2',
        providerId: openai.id,
        userMessage: 'analyze',
        context: { components: [] },
        contextConsent: {
          granted: true,
          providerId: openai.id,
          endpoint: 'https://other.example.com/v1',
          scope: fullScope,
        },
      },
    )
    expect(wrongEndpointConsent).toMatchObject({ ok: false, error: { code: 'consent-required' } })
    expect(fetchSpy).not.toHaveBeenCalled()

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          model: 'gpt-4o-mini',
          choices: [{ message: { content: 'Consented ok' }, finish_reason: 'stop' }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    )
    const matchingConsent = await invoke<{ ok: true; response: { text: string } }>(
      'ai:send-request',
      {
        requestId: 'req-consent-3',
        providerId: openai.id,
        userMessage: 'analyze',
        context: { components: [] },
        contextConsent: {
          granted: true,
          providerId: openai.id,
          endpoint: openai.baseUrl,
          scope: fullScope,
        },
      },
    )
    expect(matchingConsent).toMatchObject({ ok: true, response: { text: 'Consented ok' } })

    // 2. HTTP 302 redirect is blocked
    fetchSpy.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { Location: 'https://evil.example/steal' } }),
    )
    const redirectRes = await invoke<{ ok: false; error: { code: string } }>('ai:send-request', {
      requestId: 'req-redirect',
      providerId: openai.id,
      userMessage: 'hi',
    })
    expect(redirectRes).toMatchObject({ ok: false, error: { code: 'unsafe-endpoint' } })

    // 3. > 2 MiB response is rejected
    const oversized = new Uint8Array(2 * 1024 * 1024 + 1)
    oversized.fill(97)
    fetchSpy.mockResolvedValueOnce(new Response(oversized, { status: 200 }))
    const oversizeRes = await invoke<{ ok: false; error: { code: string } }>('ai:send-request', {
      requestId: 'req-oversize',
      providerId: openai.id,
      userMessage: 'hi',
    })
    expect(oversizeRes).toMatchObject({ ok: false, error: { code: 'oversized-response' } })

    // 4. Secrets are redacted from transport/network errors
    fetchSpy.mockRejectedValueOnce(Error(`Connection failed while sending Bearer ${secret}`))
    const netErrRes = await invoke<{ ok: false; error: { code: string; message: string } }>(
      'ai:send-request',
      {
        requestId: 'req-redact',
        providerId: openai.id,
        userMessage: 'hi',
      },
    )
    expect(netErrRes.ok).toBe(false)
    expect(netErrRes.error.code).toBe('network-error')
    expect(netErrRes.error.message).not.toContain(secret)
  })
})
