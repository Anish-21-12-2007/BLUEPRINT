import { safeStorage } from 'electron'
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'

export interface SecretStorageBackend {
  isEncryptionAvailable(): Promise<boolean> | boolean
  encryptString(value: string): Promise<Buffer> | Buffer
  decryptString(value: Buffer): Promise<string> | string
}

const defaultBackend: SecretStorageBackend = {
  isEncryptionAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
  encryptString: (value) => safeStorage.encryptStringAsync(value),
  decryptString: async (value) => (await safeStorage.decryptStringAsync(value)).result,
}

export interface CredentialStatus {
  hasKey: boolean
  maskedHint: string
  persistent: boolean
}

interface StoredSecretsFile {
  version: 1
  secrets: Record<string, string>
}

function maskKey(secret: string): string {
  const trimmed = secret.trim()
  if (!trimmed) return ''
  return '••••••••'
}

export function createCredentialStore(
  userDataDir: string,
  backend: SecretStorageBackend = defaultBackend,
) {
  const filePath = path.join(userDataDir, 'ai-credentials.enc.json')
  const sessionSecrets = new Map<string, string>()
  let loading: Promise<void> | undefined
  let persistedEncrypted: Record<string, string> = Object.create(null)

  function ensureLoaded() {
    return (loading ??= loadPersisted())
  }

  async function loadPersisted() {
    try {
      const raw = await readFile(filePath, 'utf8')
      const parsed = JSON.parse(raw) as Partial<StoredSecretsFile>
      if (parsed?.version === 1 && parsed.secrets && typeof parsed.secrets === 'object') {
        for (const [key, value] of Object.entries(parsed.secrets)) {
          if (typeof value === 'string' && value.length > 0) {
            persistedEncrypted[key] = value
          }
        }
      }
    } catch {
      persistedEncrypted = Object.create(null)
    }
  }

  async function writePersisted() {
    if (!(await backend.isEncryptionAvailable())) return
    await mkdir(path.dirname(filePath), { recursive: true })
    const tempPath = path.join(path.dirname(filePath), `.ai-cred-${randomUUID()}.tmp`)
    const payload = JSON.stringify({ version: 1, secrets: persistedEncrypted })
    const handle = await open(tempPath, 'wx', 0o600)
    try {
      try {
        await handle.writeFile(payload, 'utf8')
        await handle.sync()
      } finally {
        await handle.close()
      }
      await rename(tempPath, filePath)
    } finally {
      await unlink(tempPath).catch(() => {})
    }
  }

  async function decryptStored(providerId: string): Promise<string | undefined> {
    const encoded = persistedEncrypted[providerId]
    if (!encoded || !(await backend.isEncryptionAvailable())) return undefined
    try {
      return await backend.decryptString(Buffer.from(encoded, 'base64'))
    } catch {
      return undefined
    }
  }

  async function forgetPersisted(providerId: string) {
    const previous = persistedEncrypted[providerId]
    if (!previous) return
    if (!(await backend.isEncryptionAvailable()))
      throw Error('OS credential encryption is unavailable.')
    delete persistedEncrypted[providerId]
    try {
      await writePersisted()
    } catch (error) {
      persistedEncrypted[providerId] = previous
      throw error
    }
  }

  return {
    async isEncryptionAvailable(): Promise<boolean> {
      return Boolean(await backend.isEncryptionAvailable())
    },

    async hasStoredCredential(providerId: string) {
      await ensureLoaded()
      return sessionSecrets.has(providerId) || Boolean(persistedEncrypted[providerId])
    },

    async getSecret(providerId: string): Promise<string | undefined> {
      const inMem = sessionSecrets.get(providerId)
      if (inMem) return inMem
      await ensureLoaded()
      return decryptStored(providerId)
    },

    async setSecret(
      providerId: string,
      apiKey: string,
      remember: boolean,
    ): Promise<CredentialStatus> {
      const trimmed = apiKey.trim()
      if (!trimmed || trimmed.length > 512) {
        throw Error('API key must be between 1 and 512 characters.')
      }
      await ensureLoaded()
      if (remember && (await backend.isEncryptionAvailable())) {
        const encrypted = (await backend.encryptString(trimmed)).toString('base64')
        const previous = persistedEncrypted[providerId]
        persistedEncrypted[providerId] = encrypted
        try {
          await writePersisted()
        } catch (error) {
          if (previous) persistedEncrypted[providerId] = previous
          else delete persistedEncrypted[providerId]
          throw error
        }
        sessionSecrets.delete(providerId)
        return {
          hasKey: true,
          maskedHint: maskKey(trimmed),
          persistent: true,
        }
      }
      await forgetPersisted(providerId)
      sessionSecrets.set(providerId, trimmed)
      return {
        hasKey: true,
        maskedHint: maskKey(trimmed),
        persistent: false,
      }
    },

    async clearSecret(providerId: string): Promise<CredentialStatus> {
      await ensureLoaded()
      await forgetPersisted(providerId)
      sessionSecrets.delete(providerId)
      return { hasKey: false, maskedHint: '', persistent: false }
    },

    async getStatus(providerId: string): Promise<CredentialStatus> {
      const inMem = sessionSecrets.get(providerId)
      if (inMem) {
        return { hasKey: true, maskedHint: maskKey(inMem), persistent: false }
      }
      await ensureLoaded()
      const persisted = await decryptStored(providerId)
      if (persisted) {
        return { hasKey: true, maskedHint: maskKey(persisted), persistent: true }
      }
      return { hasKey: false, maskedHint: '', persistent: false }
    },

    async listStatuses(providerIds: readonly string[]): Promise<Record<string, CredentialStatus>> {
      const out: Record<string, CredentialStatus> = {}
      for (const id of providerIds) {
        out[id] = await this.getStatus(id)
      }
      return out
    },

    async knownSecrets(): Promise<string[]> {
      await ensureLoaded()
      const secrets = [...sessionSecrets.values()]
      for (const id of Object.keys(persistedEncrypted)) {
        const value = await decryptStored(id)
        if (value) secrets.push(value)
      }
      return secrets
    },
  }
}
