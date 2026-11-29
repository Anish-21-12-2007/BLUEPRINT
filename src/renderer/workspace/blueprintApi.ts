import type {
  AiNormalizedError,
  AiRequestPayload,
  AiResponseNormalized,
  AiSettings,
  CredentialStatus,
} from '../../core/ai/types'

export type GlbChoice =
  | { status: 'selected'; name: string; bytes: Uint8Array }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

export type ProjectOpenResult =
  | { status: 'opened'; handle: string; name: string; bytes: Uint8Array }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

export type ProjectSaveResult =
  | { status: 'saved'; handle: string; name: string }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

export type AiFailure = { ok: false; error: AiNormalizedError }

export type AiStateResult =
  | {
      ok: true
      settings: AiSettings
      credentialStatuses: Record<string, CredentialStatus>
      encryptionAvailable: boolean
    }
  | AiFailure

export type AiSetCredentialResult =
  | {
      ok: true
      providerId: string
      status: CredentialStatus
      encryptionAvailable: boolean
    }
  | AiFailure

export type AiClearCredentialResult =
  | { ok: true; providerId: string; status: CredentialStatus }
  | AiFailure

export type AiConnectionTestResult =
  | { ok: true; models: string[]; latencyMs: number; message: string }
  | AiFailure

export type AiSendRequestResult = { ok: true; response: AiResponseNormalized } | AiFailure

export interface BlueprintDesktopApi {
  platform: string
  chooseGlb: () => Promise<GlbChoice>
  projects?: {
    open: () => Promise<ProjectOpenResult>
    save: (
      token: string | null,
      data: Uint8Array,
      suggestedName?: string,
    ) => Promise<ProjectSaveResult>
    release: (token: string) => Promise<{ status: string }>
    close: () => Promise<{ status: string }>
    onClose: (fn: () => void) => () => void
  }
  ai?: {
    onMenu?: (fn: (action: string) => void) => () => void
    testDraft: (
      profile: AiSettings['providers'][number],
      key: string,
      mode: 'discover' | 'inference',
    ) => Promise<AiConnectionTestResult>
    getState: () => Promise<AiStateResult>
    saveSettings: (settings: AiSettings) => Promise<AiStateResult>
    setCredential: (input: {
      providerId: string
      apiKey: string
      remember: boolean
    }) => Promise<AiSetCredentialResult>
    clearCredential: (providerId: string) => Promise<AiClearCredentialResult>
    removeProvider: (providerId: string) => Promise<AiStateResult>
    testConnection: (providerId: string) => Promise<AiConnectionTestResult>
    discoverModels: (providerId: string) => Promise<AiConnectionTestResult>
    sendRequest: (request: AiRequestPayload) => Promise<AiSendRequestResult>
    cancelRequest: (requestId: string) => Promise<{ ok: boolean; cancelled?: boolean }>
  }
}

declare global {
  interface Window {
    blueprint?: BlueprintDesktopApi
  }
}
