import { app, BrowserWindow, ipcMain, type IpcMain, type IpcMainInvokeEvent } from 'electron'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { isIP } from 'node:net'
import { lookup as nodeDnsLookup } from 'node:dns/promises'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  createCredentialStore,
  type CredentialStatus,
  type SecretStorageBackend,
} from './ai-credentials.cjs'

import type {
  ProviderConfig,
  AiSettings,
  AiRequestPayload,
  AiNormalizedError,
  AiResponseNormalized,
} from '../core/ai/types.js' with { 'resolution-mode': 'import' }

interface ProviderHttpRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}

const aiCore = require('./ai-core.cjs') as {
  AiSettings: { parse(v: unknown): AiSettings }
  ProviderConfig: { parse(v: unknown): ProviderConfig }
  normalizeApiBase(base: string, kind: ProviderConfig['kind']): string
  AiRequestPayload: { parse(v: unknown): AiRequestPayload }
  defaultAiSettings(): AiSettings
  isBlockedIpAddress(ip: string): boolean
  isLoopbackHost(hostname: string): boolean
  validateEndpointUrl(
    url: string,
    kind: ProviderConfig['kind'],
  ): { ok: true; normalizedUrl: string; isLocal: boolean } | { ok: false; message: string }
  buildDiscoveryRequest(provider: ProviderConfig, apiKey?: string): ProviderHttpRequest
  parseDiscoveryResponse(provider: ProviderConfig, bodyText: string): string[]
  buildGenerateRequest(
    provider: ProviderConfig,
    request: AiRequestPayload,
    apiKey?: string,
  ): { http: ProviderHttpRequest; model: string }
  parseGenerateResponse(
    provider: ProviderConfig,
    request: AiRequestPayload,
    model: string,
    bodyText: string,
  ): AiResponseNormalized
  normalizeHttpError(
    status: number,
    bodyText: string,
    secrets?: readonly (string | undefined)[],
  ): AiNormalizedError
  redactSecrets(text: string, secrets?: readonly (string | undefined)[], truncate?: boolean): string
}

const maxResponseBytes = 2 * 1024 * 1024
const defaultTimeoutMs = 45_000
const blockedHostnames = new Set([
  '0.0.0.0',
  'metadata',
  'metadata.google.internal',
  'metadata.google',
  'instance-data',
])

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<ReadonlyArray<{ address: string; family?: number }>>

export interface AiServiceOptions {
  userDataDir?: string
  cryptoBackend?: SecretStorageBackend
  fetchImpl?: typeof fetch
  dnsLookup?: DnsLookupFn
  ipcMain?: Pick<IpcMain, 'handle' | 'removeHandler'>
  timeoutMs?: number
}

export interface ExecuteHttpOptions {
  fetchImpl?: typeof fetch
  dnsLookup?: DnsLookupFn
  timeoutMs?: number
  controller?: AbortController
  secrets?: readonly (string | undefined)[]
}

export async function assertSafeEndpointDns(
  urlString: string,
  dnsLookup: DnsLookupFn = nodeDnsLookup,
): Promise<Array<{ address: string; family: number }>> {
  let parsed: URL
  try {
    parsed = new URL(urlString)
  } catch {
    throw Object.assign(Error('Invalid provider request URL.'), {
      aiCode: 'unsafe-endpoint' as const,
    })
  }
  const protocol = parsed.protocol.toLowerCase()
  if (protocol !== 'https:' && protocol !== 'http:') {
    throw Object.assign(Error('Only HTTP/HTTPS provider endpoints are allowed.'), {
      aiCode: 'unsafe-endpoint' as const,
    })
  }
  if (parsed.username || parsed.password) {
    throw Object.assign(Error('Embedded credentials in endpoint URLs are blocked.'), {
      aiCode: 'unsafe-endpoint' as const,
    })
  }
  const hostname = parsed.hostname.toLowerCase()
  if (!hostname) {
    throw Object.assign(Error('Provider endpoint URL must include a hostname.'), {
      aiCode: 'unsafe-endpoint' as const,
    })
  }
  if (aiCore.isLoopbackHost(hostname)) {
    return hostname === 'localhost'
      ? [
          { address: '127.0.0.1', family: 4 },
          { address: '::1', family: 6 },
        ]
      : hostname === '[::1]'
        ? [{ address: '::1', family: 6 }]
        : [{ address: '127.0.0.1', family: 4 }]
  }
  if (protocol !== 'https:') {
    throw Object.assign(Error('Remote providers require HTTPS.'), {
      aiCode: 'unsafe-endpoint' as const,
    })
  }
  const unbracketed =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  const normalizedHost = unbracketed.replace(/\.+$/, '')
  if (
    !normalizedHost ||
    blockedHostnames.has(normalizedHost) ||
    normalizedHost.endsWith('.internal') ||
    normalizedHost.endsWith('.local') ||
    normalizedHost.endsWith('.localhost') ||
    aiCore.isBlockedIpAddress(hostname)
  ) {
    throw Object.assign(
      Error('Internal, private-network, and cloud metadata endpoints are blocked.'),
      { aiCode: 'unsafe-endpoint' as const },
    )
  }
  const resolved = await dnsLookup(normalizedHost, { all: true })
  if (!Array.isArray(resolved) || resolved.length === 0) {
    throw Object.assign(Error('DNS resolution returned no addresses for provider host.'), {
      aiCode: 'network-error' as const,
    })
  }
  for (const entry of resolved) {
    const address = typeof entry?.address === 'string' ? entry.address.trim() : ''
    if (!isIP(address) || aiCore.isBlockedIpAddress(address) || aiCore.isLoopbackHost(address)) {
      throw Object.assign(
        Error('Resolved endpoint IP address is private, loopback, or otherwise blocked.'),
        { aiCode: 'unsafe-endpoint' as const },
      )
    }
  }
  return resolved.map((entry) => ({
    address: entry.address.trim(),
    family: isIP(entry.address.trim()),
  }))
}

async function readBoundedResponseText(response: Response): Promise<string> {
  const contentLengthHeader = response.headers?.get('content-length')
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader)
    if (Number.isFinite(declaredLength) && declaredLength > maxResponseBytes) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(Error('Provider response exceeded 2 MiB size limit.'), {
        aiCode: 'oversized-response' as const,
      })
    }
  }
  if (!response.body) {
    const text = await response.text()
    if (Buffer.byteLength(text, 'utf8') > maxResponseBytes) {
      throw Object.assign(Error('Provider response exceeded 2 MiB size limit.'), {
        aiCode: 'oversized-response' as const,
      })
    }
    return text
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (value) {
        total += value.byteLength
        if (total > maxResponseBytes) {
          await reader.cancel().catch(() => {})
          throw Object.assign(Error('Provider response exceeded 2 MiB size limit.'), {
            aiCode: 'oversized-response' as const,
          })
        }
        chunks.push(value)
      }
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf8')
}

// The socket connects only to the addresses validated above. The URL hostname
// still supplies the Host header, TLS SNI and certificate identity.
function requestPinned(
  http: ProviderHttpRequest,
  addresses: Awaited<ReturnType<typeof assertSafeEndpointDns>>,
  signal: AbortSignal,
): Promise<Response> {
  const url = new URL(http.url)
  const request = url.protocol === 'https:' ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    const outgoing = request(
      url,
      {
        method: http.method,
        headers: http.headers,
        agent: false,
        signal,
        lookup: (_hostname, options, callback) => {
          if (options.all) callback(null, addresses)
          else callback(null, addresses[0].address, addresses[0].family)
        },
      },
      (response) => {
        const headers = new Headers()
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined)
            headers.set(name, Array.isArray(value) ? value.join(', ') : value)
        }
        const status = response.statusCode ?? 500
        if ([204, 205, 304].includes(status)) {
          response.resume()
          resolve(new Response(null, { status, headers }))
        } else
          resolve(
            new Response(Readable.toWeb(response) as ReadableStream<Uint8Array>, {
              status,
              headers,
            }),
          )
      },
    )
    outgoing.on('error', reject)
    outgoing.end(http.body)
  })
}

export async function executeProviderHttp(
  http: ProviderHttpRequest,
  options: ExecuteHttpOptions = {},
): Promise<string> {
  const fetchImpl = options.fetchImpl
  const dnsLookup = options.dnsLookup ?? nodeDnsLookup
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
  const secrets = options.secrets ?? []
  const controller = options.controller ?? new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  try {
    const addresses = await assertSafeEndpointDns(http.url, dnsLookup)
    if (controller.signal.aborted) {
      throw Object.assign(Error(timedOut ? 'Provider request timed out.' : 'Request cancelled.'), {
        aiCode: (timedOut ? 'timeout' : 'cancelled') as AiNormalizedError['code'],
      })
    }
    const response = fetchImpl
      ? await fetchImpl(http.url, {
          method: http.method,
          headers: http.headers,
          body: http.body,
          redirect: 'manual',
          signal: controller.signal,
        })
      : await requestPinned(http, addresses, controller.signal)
    if (response.type === 'opaqueredirect' || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {})
      throw Object.assign(Error('HTTP redirects are blocked to prevent credential forwarding.'), {
        aiCode: 'unsafe-endpoint' as const,
      })
    }
    const bodyText = await readBoundedResponseText(response)
    if (!response.ok) {
      const normalized = aiCore.normalizeHttpError(response.status, bodyText, secrets)
      throw Object.assign(Error(normalized.message), {
        aiCode: normalized.code,
        status: normalized.status,
      })
    }
    return bodyText
  } catch (error) {
    if (error && typeof error === 'object' && 'aiCode' in error) throw error
    if (controller.signal.aborted) {
      throw Object.assign(Error(timedOut ? 'Provider request timed out.' : 'Request cancelled.'), {
        aiCode: (timedOut ? 'timeout' : 'cancelled') as AiNormalizedError['code'],
      })
    }
    const rawMsg = error instanceof Error ? error.message : 'Network connection failed.'
    const clean = aiCore.redactSecrets(rawMsg, secrets)
    let isLocalOrigin = false
    let origin = ''
    try {
      const parsed = new URL(http.url)
      isLocalOrigin = aiCore.isLoopbackHost(parsed.hostname)
      origin = parsed.origin
    } catch {
      isLocalOrigin = false
    }
    throw Object.assign(
      Error(
        isLocalOrigin
          ? `Unable to reach local server at ${origin}: ${clean}`
          : `Network request failed: ${clean}`,
      ),
      { aiCode: 'network-error' as const },
    )
  } finally {
    clearTimeout(timer)
  }
}

export function registerAiService(
  win: BrowserWindow,
  page: string,
  options: AiServiceOptions = {},
) {
  const userDataDir = options.userDataDir ?? app.getPath('userData')
  const settingsPath = path.join(userDataDir, 'ai-settings.json')
  const credentials = createCredentialStore(userDataDir, options.cryptoBackend)
  const fetchImpl = options.fetchImpl ?? fetch
  const dnsLookup = options.dnsLookup ?? nodeDnsLookup
  const ipc = options.ipcMain ?? ipcMain
  const timeoutMs = options.timeoutMs ?? defaultTimeoutMs
  const trusted = pathToFileURL(page).href
  const inFlight = new Map<string, AbortController>()
  let previousConfig = Promise.resolve()
  function withConfig<T>(action: () => Promise<T>): Promise<T> {
    const result = previousConfig.then(action)
    previousConfig = result.then(
      () => {},
      () => {},
    )
    return result
  }

  const authorized = (event: IpcMainInvokeEvent) =>
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === trusted

  async function loadSettings(): Promise<AiSettings> {
    try {
      const raw = await readFile(settingsPath, 'utf8')
      return aiCore.AiSettings.parse(JSON.parse(raw))
    } catch {
      return aiCore.defaultAiSettings()
    }
  }

  function credentialTarget(p: ProviderConfig) {
    const checked = aiCore.validateEndpointUrl(p.baseUrl, p.kind)
    const base = checked.ok ? aiCore.normalizeApiBase(checked.normalizedUrl, p.kind) : p.baseUrl
    const header =
      p.kind === 'gemini'
        ? 'x-goog-api-key'
        : (p.authHeader ?? (p.kind === 'anthropic' ? 'x-api-key' : 'bearer'))
    return JSON.stringify([base, p.kind, header])
  }

  async function writeSettings(settings: AiSettings, allowRemoval = false): Promise<AiSettings> {
    const validated = aiCore.AiSettings.parse(settings)
    for (const p of validated.providers) {
      if (p.baseUrl.trim()) {
        const check = aiCore.validateEndpointUrl(p.baseUrl, p.kind)
        if (!check.ok) throw Error(`${p.displayName}: ${check.message}`)
        p.baseUrl = aiCore.normalizeApiBase(check.normalizedUrl, p.kind)
      }
    }
    const current = await loadSettings()
    for (const p of validated.providers) {
      const old = current.providers.find((item) => item.id === p.id)
      if (
        (!old || credentialTarget(old) !== credentialTarget(p)) &&
        (await credentials.hasStoredCredential(p.id))
      ) {
        throw Error(
          'Clear the saved key before changing the destination, protocol or authentication header, or duplicate this profile.',
        )
      }
    }
    if (!allowRemoval) {
      for (const p of current.providers) {
        if (
          !validated.providers.some((next) => next.id === p.id) &&
          (await credentials.hasStoredCredential(p.id))
        ) {
          throw Error('Remove a credential-bearing profile using the Remove action.')
        }
      }
    }
    await mkdir(path.dirname(settingsPath), { recursive: true })
    const temp = path.join(path.dirname(settingsPath), `.ai-settings-${randomUUID()}.tmp`)
    const handle = await open(temp, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(JSON.stringify(validated, null, 2), 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(temp, settingsPath)
    } finally {
      await unlink(temp).catch(() => {})
    }
    return validated
  }

  async function executeHttp(
    http: ProviderHttpRequest,
    externalController?: AbortController,
    secrets: readonly (string | undefined)[] = [],
    requestTimeout = timeoutMs,
  ): Promise<string> {
    return executeProviderHttp(http, {
      fetchImpl,
      dnsLookup,
      timeoutMs: requestTimeout,
      controller: externalController,
      secrets,
    })
  }

  function toErrorResult(
    error: unknown,
    secrets: readonly (string | undefined)[] = [],
  ): {
    ok: false
    error: AiNormalizedError
  } {
    const code =
      error && typeof error === 'object' && 'aiCode' in error && typeof error.aiCode === 'string'
        ? (error.aiCode as AiNormalizedError['code'])
        : 'provider-error'
    const status =
      error && typeof error === 'object' && 'status' in error && typeof error.status === 'number'
        ? error.status
        : undefined
    const rawMsg = error instanceof Error ? error.message : 'AI operation failed.'
    return {
      ok: false,
      error: {
        code,
        ...(status !== undefined ? { status } : {}),
        message: aiCore.redactSecrets(rawMsg, secrets),
      },
    }
  }

  async function buildStateResponse() {
    const settings = await loadSettings()
    const statuses = await credentials.listStatuses(settings.providers.map((p) => p.id))
    return {
      ok: true as const,
      settings,
      credentialStatuses: statuses,
      encryptionAvailable: await credentials.isEncryptionAvailable(),
    }
  }

  const channels = [
    'ai:get-state',
    'ai:save-settings',
    'ai:set-credential',
    'ai:clear-credential',
    'ai:remove-provider',
    'ai:test-connection',
    'ai:discover-models',
    'ai:test-draft',
    'ai:send-request',
    'ai:cancel-request',
  ] as const

  ipc.handle('ai:get-state', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length) return toErrorResult(Error('Unauthorized AI request.'))
    try {
      return await buildStateResponse()
    } catch (error) {
      return toErrorResult(error)
    }
  })

  ipc.handle('ai:save-settings', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1)
      return toErrorResult(Error('Invalid AI settings payload.'))
    try {
      await withConfig(() => writeSettings(args[0] as AiSettings))
      return await buildStateResponse()
    } catch (error) {
      return toErrorResult(error)
    }
  })

  ipc.handle('ai:set-credential', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || !args[0] || typeof args[0] !== 'object') {
      return toErrorResult(Error('Invalid credential request.'))
    }
    const { providerId, apiKey, remember } = args[0] as {
      providerId?: unknown
      apiKey?: unknown
      remember?: unknown
    }
    if (
      typeof providerId !== 'string' ||
      !providerId.trim() ||
      typeof apiKey !== 'string' ||
      typeof remember !== 'boolean'
    ) {
      return toErrorResult(Error('Invalid credential fields.'))
    }
    try {
      const status: CredentialStatus = await withConfig(async () => {
        const settings = await loadSettings()
        const provider = settings.providers.find((p) => p.id === providerId)
        if (!provider || !aiCore.validateEndpointUrl(provider.baseUrl, provider.kind).ok)
          throw Error('Set a valid endpoint before saving a key.')
        return credentials.setSecret(providerId, apiKey, remember)
      })
      return {
        ok: true as const,
        providerId,
        status,
        encryptionAvailable: await credentials.isEncryptionAvailable(),
      }
    } catch (error) {
      return toErrorResult(error, [typeof apiKey === 'string' ? apiKey : undefined])
    }
  })

  ipc.handle('ai:clear-credential', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || typeof args[0] !== 'string') {
      return toErrorResult(Error('Invalid clear credential request.'))
    }
    try {
      const status = await withConfig(() => credentials.clearSecret(args[0] as string))
      return { ok: true as const, providerId: args[0], status }
    } catch (error) {
      return toErrorResult(error)
    }
  })

  ipc.handle('ai:remove-provider', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || typeof args[0] !== 'string') {
      return toErrorResult(Error('Invalid remove provider request.'))
    }
    const providerId = args[0]
    try {
      await withConfig(async () => {
        await credentials.clearSecret(providerId)
        const current = await loadSettings()
        const defaults = aiCore.defaultAiSettings()
        const builtinDefault = defaults.providers.find((p) => p.id === providerId)
        let nextProviders: ProviderConfig[]
        if (builtinDefault) {
          nextProviders = current.providers.map((p) => (p.id === providerId ? builtinDefault : p))
        } else {
          nextProviders = current.providers.filter((p) => p.id !== providerId)
          if (!nextProviders.length) nextProviders = defaults.providers
        }
        const nextActive =
          current.activeProviderId === providerId && !builtinDefault
            ? null
            : current.activeProviderId
        await writeSettings(
          { ...current, activeProviderId: nextActive, providers: nextProviders },
          true,
        )
      })
      return await buildStateResponse()
    } catch (error) {
      return toErrorResult(error)
    }
  })

  async function runModelDiscovery(providerId: string) {
    const { provider, apiKey } = await withConfig(async () => {
      const settings = await loadSettings()
      const provider = settings.providers.find((p) => p.id === providerId)
      if (!provider) throw Error('Select a configured AI provider first.')
      return { provider, apiKey: await credentials.getSecret(provider.id) }
    })
    return discover(provider, apiKey)
  }

  async function discover(provider: ProviderConfig, apiKey?: string) {
    const secrets = [apiKey]
    const http = aiCore.buildDiscoveryRequest(provider, apiKey)
    const started = Date.now()
    const bodyText = await executeHttp(http, undefined, secrets, provider.timeoutMs)
    const models = aiCore.parseDiscoveryResponse(provider, bodyText)
    return {
      ok: true as const,
      models,
      latencyMs: Date.now() - started,
      message: `Endpoint reached${provider.requiresApiKey ? ' · credentials accepted for model listing' : ''} · ${models.length} model(s) discovered${provider.model ? (models.includes(provider.model.replace(/^models\//, '')) ? ' · selected model listed' : ' · selected model absent from list') : ''}. Inference untested.`,
    }
  }

  ipc.handle('ai:test-draft', async (event, ...args: unknown[]) => {
    if (
      !authorized(event) ||
      args.length !== 3 ||
      typeof args[1] !== 'string' ||
      args[1].length > 512 ||
      !['discover', 'inference'].includes(String(args[2]))
    )
      return toErrorResult(Error('Invalid provider test.'))
    const temporaryKey = args[1]
    let apiKey: string | undefined
    try {
      const provider = aiCore.ProviderConfig.parse(args[0])
      apiKey =
        temporaryKey.trim() ||
        (await withConfig(async () => {
          const current = (await loadSettings()).providers.find((p) => p.id === provider.id)
          return current && credentialTarget(current) === credentialTarget(provider)
            ? credentials.getSecret(current.id)
            : undefined
        }))
      if (args[2] === 'discover') return await discover(provider, apiKey)
      const payload: AiRequestPayload = {
        requestId: randomUUID(),
        providerId: provider.id,
        userMessage: 'Reply with the word OK.',
      }
      const { http, model } = aiCore.buildGenerateRequest(provider, payload, apiKey)
      const started = Date.now()
      const data = await executeHttp(http, undefined, [apiKey], provider.timeoutMs)
      aiCore.parseGenerateResponse(provider, payload, model, data)
      return {
        ok: true,
        models: [],
        latencyMs: Date.now() - started,
        message: 'Endpoint reached · actual inference verified for ' + model + '.',
      }
    } catch (error) {
      return toErrorResult(error, [temporaryKey, apiKey])
    }
  })

  ipc.handle('ai:discover-models', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || typeof args[0] !== 'string') {
      return toErrorResult(Error('Invalid model discovery request.'))
    }
    const secrets = await credentials.knownSecrets()
    try {
      return await runModelDiscovery(args[0])
    } catch (error) {
      return toErrorResult(error, secrets)
    }
  })

  ipc.handle('ai:test-connection', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || typeof args[0] !== 'string') {
      return toErrorResult(Error('Invalid connection test request.'))
    }
    try {
      return await runModelDiscovery(args[0])
    } catch (error) {
      return toErrorResult(error, await credentials.knownSecrets())
    }
  })

  ipc.handle('ai:send-request', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1) {
      return toErrorResult(Error('Invalid AI request.'))
    }
    let apiKeyForRedaction: string | undefined
    let requestId = ''
    try {
      const req = aiCore.AiRequestPayload.parse(args[0])
      if (Buffer.byteLength(JSON.stringify(req), 'utf8') > 256 * 1024) {
        throw Error('The AI request exceeds 256 KiB. Reduce the shared context or prompt.')
      }
      requestId = req.requestId
      if (inFlight.has(requestId)) {
        requestId = ''
        throw Error('Duplicate in-flight request ID.')
      }
      const controller = new AbortController()
      inFlight.set(requestId, controller)
      const { provider, apiKey } = await withConfig(async () => {
        const settings = await loadSettings()
        if (!settings.enabled) {
          throw Object.assign(Error('AI assistance is disabled in AI Settings.'), {
            aiCode: 'ai-disabled' as const,
          })
        }
        const provider = settings.providers.find((p) => p.id === req.providerId)
        if (!provider) throw Error('Selected AI provider is not configured.')
        const urlCheck = aiCore.validateEndpointUrl(provider.baseUrl, provider.kind)
        if (!urlCheck.ok) {
          throw Object.assign(Error(urlCheck.message), { aiCode: 'unsafe-endpoint' as const })
        }
        if (req.context !== undefined) {
          if (
            !req.contextConsent?.granted ||
            req.contextConsent.providerId !== provider.id ||
            req.contextConsent.endpoint !== provider.baseUrl
          ) {
            throw Object.assign(
              Error(
                'Explicit context-sharing consent is required for the current provider endpoint.',
              ),
              { aiCode: 'consent-required' as const },
            )
          }
        }
        return { provider, apiKey: await credentials.getSecret(provider.id) }
      })
      apiKeyForRedaction = apiKey
      const { http, model } = aiCore.buildGenerateRequest(provider, req, apiKey)
      try {
        const bodyText = await executeHttp(http, controller, [apiKey], provider.timeoutMs)
        const response = aiCore.parseGenerateResponse(provider, req, model, bodyText)
        response.text = aiCore.redactSecrets(response.text, [apiKey], false)
        if (response.structured)
          response.structured = JSON.parse(
            aiCore.redactSecrets(JSON.stringify(response.structured), [apiKey], false),
          )
        return { ok: true as const, response }
      } finally {
        inFlight.delete(requestId)
      }
    } catch (error) {
      if (requestId) inFlight.delete(requestId)
      return toErrorResult(error, [apiKeyForRedaction])
    }
  })

  ipc.handle('ai:cancel-request', async (event, ...args: unknown[]) => {
    if (!authorized(event) || args.length !== 1 || typeof args[0] !== 'string') {
      return { ok: false }
    }
    const controller = inFlight.get(args[0])
    if (controller) {
      controller.abort()
      return { ok: true, cancelled: true }
    }
    return { ok: true, cancelled: false }
  })

  win.once('closed', () => {
    for (const controller of inFlight.values()) controller.abort()
    inFlight.clear()
    for (const ch of channels) ipc.removeHandler(ch)
  })
}
