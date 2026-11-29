import { validateEndpointUrl } from './endpoints'
import type {
  AiNormalizedError,
  AiRequestPayload,
  AiResponseNormalized,
  ProviderConfig,
} from './types'

export interface ProviderHttpRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
}

export function redactSecrets(
  text: string,
  secrets: readonly (string | undefined)[] = [],
  truncate = true,
): string {
  let clean = text
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      clean = clean.split(secret).join('[REDACTED]')
    }
  }
  clean = clean
    .replace(/(Bearer\s+)[A-Za-z0-9._\-+/=]{6,}/gi, '$1[REDACTED]')
    .replace(/((?:x-goog-api-key|x-api-key)["':\s]+)[A-Za-z0-9._\-]{6,}/gi, '$1[REDACTED]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/\bAIza[0-9A-Za-z\-_]{16,}\b/g, '[REDACTED]')
    .replace(/\bsk-[A-Za-z0-9\-_]{12,}\b/g, '[REDACTED]')
  return truncate ? clean.slice(0, 600) : clean
}

function requireSafeUrl(provider: ProviderConfig): string {
  const check = validateEndpointUrl(provider.baseUrl, provider.kind)
  if (!check.ok) throw Error(check.message)
  return normalizeApiBase(check.normalizedUrl, provider.kind)
}

export function normalizeApiBase(base: string, kind: ProviderConfig['kind']): string {
  const url = new URL(base)
  const tail =
    kind === 'gemini'
      ? /\/models(?:\/[^/]+:generateContent)?$/i
      : kind === 'ollama'
        ? /\/api\/(?:chat|tags)$/i
        : kind === 'anthropic'
          ? /\/(?:messages|models)$/i
          : /\/(?:chat\/completions|models)$/i
  let path = url.pathname.replace(/\/+$/, '').replace(tail, '')
  if (!path && kind === 'gemini') path = '/v1beta'
  if (!path && kind !== 'gemini' && kind !== 'ollama') path = '/v1'
  return url.origin + path
}

export function requestUrl(provider: ProviderConfig) {
  const base = requireSafeUrl(provider)
  switch (provider.kind) {
    case 'gemini':
      return (
        base +
        '/models/' +
        encodeURIComponent(provider.model.replace(/^models\//, '')) +
        ':generateContent'
      )
    case 'ollama':
      return base + '/api/chat'
    case 'anthropic':
      return base + '/messages'
    default:
      return base + '/chat/completions'
  }
}

function authHeaders(provider: ProviderConfig, key?: string): Record<string, string> {
  const headers: Record<string, string> = {}
  if (provider.kind === 'anthropic') headers['anthropic-version'] = '2023-06-01'
  if (!key) return headers
  const header =
    provider.kind === 'gemini'
      ? 'x-goog-api-key'
      : (provider.authHeader ?? (provider.kind === 'anthropic' ? 'x-api-key' : 'bearer'))
  if (header === 'bearer') headers.Authorization = 'Bearer ' + key
  else headers[header] = key
  return headers
}

function requireCredential(provider: ProviderConfig, apiKey?: string): string | undefined {
  if (!provider.requiresApiKey) return undefined
  const key = apiKey?.trim()
  if (provider.requiresApiKey && !key) {
    throw Object.assign(Error(`API key required for ${provider.displayName}.`), {
      aiCode: 'missing-credentials' as const,
    })
  }
  return key || undefined
}

export function buildDiscoveryRequest(
  provider: ProviderConfig,
  apiKey?: string,
): ProviderHttpRequest {
  if (!provider.capabilities.modelDiscovery) {
    throw Object.assign(
      Error(
        `Model discovery is not enabled for ${provider.displayName}. Enter the model ID manually.`,
      ),
      { aiCode: 'unsupported-capability' as const },
    )
  }
  const baseUrl = requireSafeUrl(provider)
  const key = requireCredential(provider, apiKey)

  switch (provider.kind) {
    case 'gemini':
      return {
        url: `${baseUrl}/models?pageSize=100`,
        method: 'GET',
        headers: authHeaders(provider, key),
      }
    case 'ollama':
      return {
        url: `${baseUrl}/api/tags`,
        method: 'GET',
        headers: authHeaders(provider, key),
      }
    case 'anthropic':
    case 'openai':
    case 'openai-compatible':
    case 'lmstudio': {
      const headers = authHeaders(provider, key)
      if (provider.kind === 'openai-compatible' && baseUrl.includes('openrouter.ai')) {
        headers['X-Title'] = 'Blueprint'
      }
      return {
        url: `${baseUrl}/models`,
        method: 'GET',
        headers,
      }
    }
    default: {
      const unreachable: never = provider.kind
      throw Error(`Unsupported provider kind: ${String(unreachable)}`)
    }
  }
}

export function parseDiscoveryResponse(provider: ProviderConfig, bodyText: string): string[] {
  let json: unknown
  try {
    json = JSON.parse(bodyText)
  } catch {
    throw Object.assign(Error('Provider returned invalid JSON during model discovery.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  if (!json || typeof json !== 'object') {
    throw Object.assign(Error('Unexpected model list response.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  const obj = json as Record<string, unknown>

  if (provider.kind === 'gemini') {
    if (!Array.isArray(obj.models)) {
      throw Object.assign(Error('Gemini response missing models array.'), {
        aiCode: 'invalid-response' as const,
      })
    }
    const ids: string[] = []
    for (const item of obj.models) {
      if (!item || typeof item !== 'object') continue
      const m = item as Record<string, unknown>
      const methods = Array.isArray(m.supportedGenerationMethods)
        ? m.supportedGenerationMethods
        : []
      if (!methods.includes('generateContent')) continue
      if (
        typeof m.name === 'string' &&
        /(?:embed|imagen|veo|lyria|native-audio|tts|image|nano-banana|transcribe|robotics|aqa)/i.test(
          m.name,
        )
      )
        continue
      if (typeof m.name === 'string' && m.name.trim()) {
        ids.push(m.name.replace(/^models\//, '').trim())
      }
    }
    return [...new Set(ids)].slice(0, 200)
  }

  if (provider.kind === 'ollama') {
    if (!Array.isArray(obj.models)) {
      throw Object.assign(Error('Ollama response missing models array.'), {
        aiCode: 'invalid-response' as const,
      })
    }
    const ids = obj.models
      .map((m) =>
        m && typeof m === 'object' && typeof (m as Record<string, unknown>).name === 'string'
          ? ((m as Record<string, unknown>).name as string).trim()
          : '',
      )
      .filter(Boolean)
    return [...new Set(ids)].slice(0, 200)
  }

  if (!Array.isArray(obj.data)) {
    throw Object.assign(Error('Model list response missing data array.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  const ids = obj.data
    .map((m) =>
      m && typeof m === 'object' && typeof (m as Record<string, unknown>).id === 'string'
        ? ((m as Record<string, unknown>).id as string).trim()
        : '',
    )
    .filter(Boolean)
  return [...new Set(ids)].slice(0, 300)
}

function buildUserContent(request: AiRequestPayload): string {
  if (!request.context) return request.userMessage
  return `${request.userMessage}\n\nAuthorized Blueprint Engineering Context (JSON):\n${JSON.stringify(request.context)}`
}

export function buildGenerateRequest(
  provider: ProviderConfig,
  request: AiRequestPayload,
  apiKey?: string,
): { http: ProviderHttpRequest; model: string } {
  const baseUrl = requireSafeUrl(provider)
  const key = requireCredential(provider, apiKey)
  const selectedModel = (request.model || provider.model).trim()
  const model = provider.kind === 'gemini' ? selectedModel.replace(/^models\//, '') : selectedModel
  if (!model) {
    throw Object.assign(Error(`Select or enter a model identifier for ${provider.displayName}.`), {
      aiCode: 'invalid-model' as const,
    })
  }
  if (
    request.structuredSchema &&
    (!provider.capabilities.structuredOutput || provider.kind === 'anthropic')
  ) {
    throw Object.assign(
      Error(`Structured output is disabled or unsupported for ${provider.displayName}.`),
      { aiCode: 'unsupported-capability' as const },
    )
  }
  const userContent = buildUserContent(request)

  switch (provider.kind) {
    case 'gemini': {
      const body: Record<string, unknown> = {
        contents: [{ role: 'user', parts: [{ text: userContent }] }],
      }
      if (request.systemInstruction?.trim()) {
        body.systemInstruction = {
          role: 'system',
          parts: [{ text: request.systemInstruction.trim() }],
        }
      }
      const generationConfig: Record<string, unknown> = {
        maxOutputTokens: request.structuredSchema || request.expectProposal ? 8192 : 2048,
      }
      if (/^gemini-2\.5-(flash|pro)/.test(model))
        generationConfig.thinkingConfig = { thinkingBudget: 1024 }
      if (/^gemini-3(?:\.|-)/.test(model))
        generationConfig.thinkingConfig = { thinkingLevel: 'LOW' }
      if (request.structuredSchema) {
        generationConfig.responseMimeType = 'application/json'
        generationConfig.responseJsonSchema = geminiJsonSchema(
          request.structuredSchema,
          Boolean(request.expectProposal),
        )
      }
      body.generationConfig = generationConfig
      const headers = { 'Content-Type': 'application/json', ...authHeaders(provider, key) }
      return {
        model,
        http: {
          url: `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`,
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
      }
    }
    case 'ollama': {
      const messages: Array<{ role: string; content: string }> = []
      if (request.systemInstruction?.trim()) {
        messages.push({ role: 'system', content: request.systemInstruction.trim() })
      }
      messages.push({ role: 'user', content: userContent })
      const body: Record<string, unknown> = {
        model,
        messages,
        stream: false,
      }
      if (request.structuredSchema) {
        body.format = request.structuredSchema
      }
      return {
        model,
        http: {
          url: `${baseUrl}/api/chat`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders(provider, key) },
          body: JSON.stringify(body),
        },
      }
    }
    case 'anthropic': {
      return {
        model,
        http: {
          url: baseUrl + '/messages',
          method: 'POST',
          headers: { 'Content-Type': 'application/json', ...authHeaders(provider, key) },
          body: JSON.stringify({
            model,
            max_tokens: request.expectProposal ? 8192 : 2048,
            system: request.systemInstruction,
            messages: [{ role: 'user', content: userContent }],
          }),
        },
      }
    }
    case 'openai':
    case 'openai-compatible':
    case 'lmstudio': {
      const messages: Array<{ role: string; content: string }> = []
      if (request.systemInstruction?.trim()) {
        messages.push({ role: 'system', content: request.systemInstruction.trim() })
      }
      messages.push({ role: 'user', content: userContent })
      const body: Record<string, unknown> = {
        model,
        messages,
      }
      if (request.structuredSchema) {
        body.response_format = {
          type: 'json_schema',
          json_schema: {
            name: 'blueprint_proposal',
            strict: true,
            schema: request.structuredSchema,
          },
        }
      }
      const headers = {
        'Content-Type': 'application/json',
        ...authHeaders(provider, key),
      } as Record<string, string>
      if (provider.kind === 'openai-compatible' && baseUrl.includes('openrouter.ai')) {
        headers['X-Title'] = 'Blueprint'
      }
      return {
        model,
        http: {
          url: `${baseUrl}/chat/completions`,
          method: 'POST',
          headers,
          body: JSON.stringify(body),
        },
      }
    }
    default: {
      const unreachable: never = provider.kind
      throw Error(`Unsupported provider kind: ${String(unreachable)}`)
    }
  }
}

export function parseGenerateResponse(
  provider: ProviderConfig,
  request: AiRequestPayload,
  model: string,
  bodyText: string,
): AiResponseNormalized {
  let json: unknown
  try {
    json = JSON.parse(bodyText)
  } catch {
    throw Object.assign(Error('Provider returned malformed JSON.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  if (!json || typeof json !== 'object') {
    throw Object.assign(Error('Provider returned an unexpected response shape.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  const obj = json as Record<string, unknown>

  if (provider.kind === 'gemini') {
    const candidates = Array.isArray(obj.candidates) ? obj.candidates : []
    const record = (value: unknown): Record<string, unknown> | undefined =>
      value && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : undefined
    const reason = (value: unknown) =>
      typeof value === 'string' && /^[A-Z_]{1,80}$/.test(value) ? value : ''
    const blocked = reason(record(obj.promptFeedback)?.blockReason)
    const rows = candidates.map((candidate) => {
      const row = record(candidate)
      const parts = record(row?.content)?.parts
      const text = Array.isArray(parts)
        ? parts
            .map((value) => {
              const part = record(value)
              return part?.thought !== true && typeof part?.text === 'string' ? part.text : ''
            })
            .join('')
            .trim()
        : ''
      return { text, finishReason: reason(row?.finishReason) }
    })
    if (blocked && blocked !== 'BLOCK_REASON_UNSPECIFIED') {
      throw Object.assign(
        Error(`Gemini blocked the prompt (${blocked}). Review the prompt and context scope.`),
        { aiCode: 'invalid-response' },
      )
    }
    const first = rows.find((row) => row.text && (!row.finishReason || row.finishReason === 'STOP'))
    if (!first) {
      const reasons = [...new Set(rows.map((row) => row.finishReason).filter(Boolean))].join(', ')
      const thoughts = record(obj.usageMetadata)?.thoughtsTokenCount
      const hint = reasons.includes('MAX_TOKENS')
        ? ' The output limit was reached. Ask for a smaller design or select a model with a larger effective output budget.'
        : ' Check the prompt or select a text-generation model.'
      const usage =
        typeof thoughts === 'number' && Number.isSafeInteger(thoughts)
          ? `; ${thoughts} thinking tokens`
          : ''
      throw Object.assign(
        Error(
          `Gemini returned no complete answer (${candidates.length} candidate(s)${reasons ? ', ' + reasons : ''}${usage}).${hint}`,
        ),
        { aiCode: 'invalid-response' },
      )
    }
    const text = first.text
    const usageRaw = obj.usageMetadata as Record<string, unknown> | undefined
    const usage = usageRaw
      ? {
          inputTokens:
            typeof usageRaw.promptTokenCount === 'number' ? usageRaw.promptTokenCount : undefined,
          outputTokens:
            typeof usageRaw.candidatesTokenCount === 'number'
              ? usageRaw.candidatesTokenCount
              : undefined,
          totalTokens:
            typeof usageRaw.totalTokenCount === 'number' ? usageRaw.totalTokenCount : undefined,
        }
      : undefined
    return normalizeStructured(
      {
        requestId: request.requestId,
        providerId: provider.id,
        kind: provider.kind,
        model,
        text,
        usage,
        finishReason: typeof first?.finishReason === 'string' ? first.finishReason : undefined,
      },
      Boolean(request.structuredSchema),
    )
  }

  if (provider.kind === 'ollama') {
    const message = obj.message as Record<string, unknown> | undefined
    const text = typeof message?.content === 'string' ? message.content : ''
    if (!text) {
      throw Object.assign(Error('Ollama response contained no message content.'), {
        aiCode: 'invalid-response' as const,
      })
    }
    const inputTokens =
      typeof obj.prompt_eval_count === 'number' ? obj.prompt_eval_count : undefined
    const outputTokens = typeof obj.eval_count === 'number' ? obj.eval_count : undefined
    const usage =
      inputTokens !== undefined || outputTokens !== undefined
        ? {
            inputTokens,
            outputTokens,
            totalTokens:
              inputTokens !== undefined && outputTokens !== undefined
                ? inputTokens + outputTokens
                : undefined,
          }
        : undefined
    return normalizeStructured(
      {
        requestId: request.requestId,
        providerId: provider.id,
        kind: provider.kind,
        model,
        text,
        usage,
        finishReason: typeof obj.done_reason === 'string' ? obj.done_reason : undefined,
      },
      Boolean(request.structuredSchema),
    )
  }

  if (provider.kind === 'anthropic') {
    const blocks = Array.isArray(obj.content) ? obj.content : []
    const text = blocks
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join('')
      .trim()
    if (!text || obj.stop_reason === 'max_tokens' || obj.stop_reason === 'refusal') {
      throw Object.assign(Error('Messages API returned no complete text answer.'), {
        aiCode: 'invalid-response',
      })
    }
    const usage = obj.usage as Record<string, unknown> | undefined
    return {
      requestId: request.requestId,
      providerId: provider.id,
      kind: provider.kind,
      model,
      text,
      finishReason: typeof obj.stop_reason === 'string' ? obj.stop_reason : undefined,
      usage: {
        inputTokens: typeof usage?.input_tokens === 'number' ? usage.input_tokens : undefined,
        outputTokens: typeof usage?.output_tokens === 'number' ? usage.output_tokens : undefined,
      },
    }
  }

  const choices = Array.isArray(obj.choices) ? obj.choices : []
  const first = choices[0] as Record<string, unknown> | undefined
  const message = first?.message as Record<string, unknown> | undefined
  const text = typeof message?.content === 'string' ? message.content : ''
  if (!text) {
    throw Object.assign(Error('Provider response contained no message content.'), {
      aiCode: 'invalid-response' as const,
    })
  }
  const usageRaw = obj.usage as Record<string, unknown> | undefined
  const usage = usageRaw
    ? {
        inputTokens:
          typeof usageRaw.prompt_tokens === 'number' ? usageRaw.prompt_tokens : undefined,
        outputTokens:
          typeof usageRaw.completion_tokens === 'number' ? usageRaw.completion_tokens : undefined,
        totalTokens: typeof usageRaw.total_tokens === 'number' ? usageRaw.total_tokens : undefined,
      }
    : undefined
  return normalizeStructured(
    {
      requestId: request.requestId,
      providerId: provider.id,
      kind: provider.kind,
      model: typeof obj.model === 'string' && obj.model ? obj.model : model,
      text,
      usage,
      finishReason: typeof first?.finish_reason === 'string' ? first.finish_reason : undefined,
    },
    Boolean(request.structuredSchema),
  )
}

// Allow only the JSON Schema vocabulary accepted by GenerateContent.
export function geminiJsonSchema(
  schema: Record<string, unknown>,
  proposal = false,
): Record<string, unknown> {
  const plain = [
    'type',
    'title',
    'description',
    'enum',
    'required',
    'minItems',
    'maxItems',
    'minimum',
    'maximum',
    'format',
  ]
  const converted: Record<string, unknown> = {}
  for (const key of plain) if (schema[key] !== undefined) converted[key] = schema[key]
  if ('const' in schema) converted.enum = [schema.const]
  const nested = (value: unknown) => geminiJsonSchema(value as Record<string, unknown>)
  if (schema.properties && typeof schema.properties === 'object') {
    converted.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([k, v]) => [k, nested(v)]),
    )
  }
  if (typeof schema.additionalProperties === 'boolean')
    converted.additionalProperties = schema.additionalProperties
  else if (schema.additionalProperties)
    converted.additionalProperties = nested(schema.additionalProperties)
  if (schema.items && typeof schema.items === 'object' && !Array.isArray(schema.items))
    converted.items = nested(schema.items)
  const tuple = schema.prefixItems
  if (
    Array.isArray(tuple) &&
    tuple.length &&
    tuple.every((item) => item?.type === tuple[0]?.type)
  ) {
    converted.items = nested(tuple[0])
    converted.minItems = converted.maxItems = tuple.length
  } else if (Array.isArray(tuple) && tuple.length) converted.prefixItems = tuple.map(nested)
  const branches = schema.anyOf ?? schema.oneOf
  if (Array.isArray(branches)) converted.anyOf = branches.map(nested)
  if (proposal && converted.properties) {
    // Keep the proposal envelope and operation tags constrained. Expanding every
    // operation variant in a bounded array exceeds Gemini's decoder state budget.
    const properties = converted.properties as Record<string, unknown>
    if (properties.intentVersion) {
      converted.required = ['intentVersion', 'kind']
      for (const [name, field] of Object.entries(properties)) {
        const alternatives = (field as { anyOf?: Record<string, unknown>[] }).anyOf
        if (alternatives?.some((value) => value.type === 'null')) {
          properties[name] = alternatives.find((value) => value.type !== 'null')
        }
      }
    }
    const operations = properties.operations as {
      items?: { anyOf?: { properties: Record<string, unknown> }[] }
    }
    const variants = operations?.items?.anyOf
    if (variants?.length) {
      const fields = Object.assign({}, ...variants.map((v) => v.properties))
      fields.type = {
        type: 'string',
        enum: variants.flatMap((v) => (v.properties.type as { enum: string[] }).enum),
      }
      // The registry validates each property dictionary after parsing.
      fields.properties = { type: 'object', additionalProperties: { type: 'number' } }
      properties.operations = {
        type: 'array',
        items: {
          type: 'object',
          properties: fields,
          required: ['type'],
          additionalProperties: false,
        },
      }
    }
  }
  return converted
}

function normalizeStructured(
  response: AiResponseNormalized,
  expectStructured: boolean,
): AiResponseNormalized {
  if (!expectStructured) return response
  try {
    return { ...response, structured: JSON.parse(response.text) }
  } catch {
    throw Object.assign(Error('Provider structured output was not valid JSON.'), {
      aiCode: 'invalid-response' as const,
    })
  }
}

export function normalizeHttpError(
  status: number,
  bodyText: string,
  secrets: readonly (string | undefined)[] = [],
): AiNormalizedError {
  let detail = ''
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    const errObj =
      parsed.error && typeof parsed.error === 'object'
        ? (parsed.error as Record<string, unknown>)
        : parsed
    if (typeof errObj.message === 'string') detail = errObj.message
    else if (typeof parsed.error === 'string') detail = parsed.error
  } catch {
    detail = bodyText.trim().slice(0, 200)
  }
  const cleanDetail = redactSecrets(detail, secrets)
  if (status === 401 || status === 403) {
    return {
      code: 'invalid-credentials',
      status,
      message: cleanDetail || 'Authentication failed. Check your API key and permissions.',
    }
  }
  if (status === 402) {
    return {
      code: 'insufficient-credits',
      status,
      message: cleanDetail || 'Insufficient provider credits or quota.',
    }
  }
  if (status === 404) {
    return {
      code: 'invalid-model',
      status,
      message: cleanDetail || 'Requested model or endpoint was not found.',
    }
  }
  if (status === 429) {
    return {
      code: 'rate-limit',
      status,
      message: cleanDetail || 'Provider rate limit exceeded. Wait before retrying.',
    }
  }
  if (status >= 500) {
    return {
      code: 'unavailable',
      status,
      message: cleanDetail || `Provider service unavailable (HTTP ${status}).`,
    }
  }
  return {
    code: 'provider-error',
    status,
    message: cleanDetail || `Provider request rejected (HTTP ${status}).`,
  }
}
