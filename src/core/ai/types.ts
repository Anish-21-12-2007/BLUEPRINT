import { z } from 'zod'

export const ProviderKind = z.enum([
  'gemini',
  'openai',
  'openai-compatible',
  'ollama',
  'lmstudio',
  'anthropic',
])
export type ProviderKind = z.infer<typeof ProviderKind>

export const ProviderCapabilities = z.object({
  modelDiscovery: z.boolean(),
  structuredOutput: z.boolean(),
})
export type ProviderCapabilities = z.infer<typeof ProviderCapabilities>

export const ProviderConfig = z.object({
  id: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9._-]*$/i, 'Invalid provider identifier.'),
  kind: ProviderKind,
  displayName: z.string().trim().min(1).max(80),
  baseUrl: z.string().trim().max(300),
  model: z.string().trim().max(160),
  requiresApiKey: z.boolean(),
  authHeader: z.enum(['bearer', 'x-api-key', 'x-goog-api-key']).optional(),
  timeoutMs: z.number().int().min(5000).max(120000).optional(),
  rememberKey: z.boolean(),
  capabilities: ProviderCapabilities,
  builtin: z.boolean().optional(),
})
export type ProviderConfig = z.infer<typeof ProviderConfig>

export const AiSettings = z
  .object({
    version: z.literal(1),
    enabled: z.boolean(),
    activeProviderId: z.string().trim().min(1).max(64).nullable(),
    providers: z.array(ProviderConfig).min(1).max(24),
  })
  .superRefine((settings, ctx) => {
    const ids = new Set(settings.providers.map((p) => p.id))
    if (ids.size !== settings.providers.length) {
      ctx.addIssue({ code: 'custom', message: 'Provider IDs must be unique.' })
    }
    if (settings.activeProviderId && !ids.has(settings.activeProviderId)) {
      ctx.addIssue({ code: 'custom', message: 'Active provider is missing from providers list.' })
    }
  })
export type AiSettings = z.infer<typeof AiSettings>

export interface CredentialStatus {
  hasKey: boolean
  maskedHint: string
  persistent: boolean
}

export const ContextScope = z.object({
  assembly: z.boolean(),
  connections: z.boolean(),
  operatingInput: z.boolean(),
  solverResults: z.boolean(),
  issues: z.boolean(),
  selectedOnly: z.boolean(),
})
export type ContextScope = z.infer<typeof ContextScope>

export const ContextConsent = z.object({
  granted: z.literal(true),
  providerId: z.string().trim().min(1).max(64),
  endpoint: z.string().trim().min(1).max(300),
  scope: ContextScope,
})
export type ContextConsent = z.infer<typeof ContextConsent>

export interface EngineeringContext {
  version: 1
  projectId: string
  projectName: string
  projectRevision: string
  selectedInstanceId: string | null
  components: Array<{
    id: string
    definitionId: string
    name: string
    visible: boolean
    pose: { position: [number, number, number]; rotation: [number, number, number] }
    properties: Record<string, number>
  }>
  connections?: Array<{
    id: string
    kind: 'external-mesh' | 'shaft-bore'
    driver: { instanceId: string; portId: string }
    driven: { instanceId: string; portId: string }
    efficiency?: number
  }>
  operatingInput?: {
    version: 1
    inputRpm: number
    torqueNm: number
    efficiency: number
  }
  solverResults?: {
    status: string
    result: unknown
    stages: unknown[]
  }
  issues?: Array<{
    code: string
    path: string
    severity: 'error' | 'warning'
    message: string
  }>
}

export const AiRequestPayload = z.object({
  requestId: z.string().trim().min(1).max(128),
  providerId: z.string().trim().min(1).max(64),
  model: z.string().trim().min(1).max(160).optional(),
  systemInstruction: z.string().max(16000).optional(),
  userMessage: z.string().trim().min(1).max(16000),
  expectProposal: z.boolean().optional(),
  structuredSchema: z.record(z.string(), z.unknown()).optional(),
  context: z.record(z.string(), z.unknown()).optional(),
  contextConsent: ContextConsent.optional(),
})
export type AiRequestPayload = z.infer<typeof AiRequestPayload>

export type AiErrorCode =
  | 'ai-disabled'
  | 'missing-credentials'
  | 'invalid-credentials'
  | 'invalid-model'
  | 'unsupported-capability'
  | 'rate-limit'
  | 'insufficient-credits'
  | 'unavailable'
  | 'timeout'
  | 'cancelled'
  | 'unsafe-endpoint'
  | 'invalid-response'
  | 'oversized-response'
  | 'network-error'
  | 'consent-required'
  | 'provider-error'

export interface AiNormalizedError {
  code: AiErrorCode
  message: string
  status?: number
}

export interface AiUsageMetadata {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
}

export interface AiResponseNormalized {
  requestId: string
  providerId: string
  kind: ProviderKind
  model: string
  text: string
  structured?: unknown
  usage?: AiUsageMetadata
  finishReason?: string
}

export interface AiProviderDescriptor {
  kind: ProviderKind
  label: string
  localOnly: boolean
  supportsSystemInstruction: boolean
  supportsStreaming: boolean
  supportsModelDiscovery: boolean
  supportsStructuredOutput: boolean
  notes: string
}

export const PROVIDER_DESCRIPTORS: Record<ProviderKind, AiProviderDescriptor> = {
  gemini: {
    kind: 'gemini',
    label: 'Google Gemini',
    localOnly: false,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: true,
    notes: 'Official Gemini REST API (x-goog-api-key, generateContent, responseJsonSchema).',
  },
  openai: {
    kind: 'openai',
    label: 'OpenAI',
    localOnly: false,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: true,
    notes: 'Official OpenAI REST API (Bearer auth, chat/completions, strict json_schema).',
  },
  'openai-compatible': {
    kind: 'openai-compatible',
    label: 'OpenAI-Compatible',
    localOnly: false,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: true,
    notes:
      'Configurable OpenAI-compatible endpoint (OpenRouter, Agent Router, or self-hosted). Capability flags control discovery and strict JSON schema.',
  },
  ollama: {
    kind: 'ollama',
    label: 'Ollama (Local)',
    localOnly: true,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: true,
    notes: 'Local Ollama API (/api/tags, /api/chat with format JSON schema).',
  },
  anthropic: {
    kind: 'anthropic',
    label: 'Anthropic Messages',
    localOnly: false,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: false,
    notes: 'Messages API. Engineering proposals use locally validated JSON.',
  },
  lmstudio: {
    kind: 'lmstudio',
    label: 'LM Studio (Local)',
    localOnly: true,
    supportsSystemInstruction: true,
    supportsStreaming: false,
    supportsModelDiscovery: true,
    supportsStructuredOutput: true,
    notes: 'Local LM Studio server (/v1/models, /v1/chat/completions with json_schema).',
  },
}

export function defaultAiSettings(): AiSettings {
  return {
    version: 1,
    enabled: false,
    activeProviderId: null,
    providers: [
      {
        id: 'gemini',
        kind: 'gemini',
        displayName: 'Google Gemini',
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
        model: '',
        requiresApiKey: true,
        rememberKey: true,
        capabilities: { modelDiscovery: true, structuredOutput: true },
        builtin: true,
      },
      {
        id: 'openai',
        kind: 'openai',
        displayName: 'OpenAI',
        baseUrl: 'https://api.openai.com/v1',
        model: '',
        requiresApiKey: true,
        rememberKey: true,
        capabilities: { modelDiscovery: true, structuredOutput: true },
        builtin: true,
      },
      {
        id: 'openrouter',
        kind: 'openai-compatible',
        displayName: 'OpenRouter',
        baseUrl: 'https://openrouter.ai/api/v1',
        model: '',
        requiresApiKey: true,
        rememberKey: true,
        capabilities: { modelDiscovery: true, structuredOutput: true },
        builtin: true,
      },
      {
        id: 'agent-router',
        kind: 'openai-compatible',
        displayName: 'Agent Router (Custom Endpoint)',
        baseUrl: '',
        model: '',
        requiresApiKey: true,
        rememberKey: true,
        capabilities: { modelDiscovery: false, structuredOutput: false },
        builtin: true,
      },
      {
        id: 'ollama',
        kind: 'ollama',
        displayName: 'Ollama (Local)',
        baseUrl: 'http://localhost:11434',
        model: '',
        requiresApiKey: false,
        rememberKey: false,
        capabilities: { modelDiscovery: true, structuredOutput: true },
        builtin: true,
      },
      {
        id: 'lmstudio',
        kind: 'lmstudio',
        displayName: 'LM Studio (Local)',
        baseUrl: 'http://localhost:1234/v1',
        model: '',
        requiresApiKey: false,
        rememberKey: false,
        capabilities: { modelDiscovery: true, structuredOutput: true },
        builtin: true,
      },
    ],
  }
}
