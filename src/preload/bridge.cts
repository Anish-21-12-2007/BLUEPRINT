import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('blueprint', {
  projects: {
    open: () => ipcRenderer.invoke('project:open'),
    save: (token: string | null, data: Uint8Array, suggestedName?: string) =>
      ipcRenderer.invoke('project:save', token, data, suggestedName),
    release: (token: string) => ipcRenderer.invoke('project:release', token),
    close: () => ipcRenderer.invoke('project:close'),
    onClose: (fn: () => void) => {
      const listener = () => fn()
      ipcRenderer.on('project:request-close', listener)
      ipcRenderer.send('project:close-ready', true)
      return () => {
        ipcRenderer.removeListener('project:request-close', listener)
        if (ipcRenderer.listenerCount('project:request-close') === 0) {
          ipcRenderer.send('project:close-ready', false)
        }
      }
    },
  },
  ai: {
    onMenu: (fn: (action: string) => void) => {
      const receive = (_: unknown, action: string) => fn(action)
      ipcRenderer.on('ai:menu', receive)
      return () => ipcRenderer.removeListener('ai:menu', receive)
    },
    testDraft: (profile: unknown, key: string, mode: string) =>
      ipcRenderer.invoke('ai:test-draft', profile, key, mode),
    getState: () => ipcRenderer.invoke('ai:get-state'),
    saveSettings: (settings: unknown) => ipcRenderer.invoke('ai:save-settings', settings),
    setCredential: (input: { providerId: string; apiKey: string; remember: boolean }) =>
      ipcRenderer.invoke('ai:set-credential', input),
    clearCredential: (providerId: string) => ipcRenderer.invoke('ai:clear-credential', providerId),
    removeProvider: (providerId: string) => ipcRenderer.invoke('ai:remove-provider', providerId),
    testConnection: (providerId: string) => ipcRenderer.invoke('ai:test-connection', providerId),
    discoverModels: (providerId: string) => ipcRenderer.invoke('ai:discover-models', providerId),
    sendRequest: (request: unknown) => ipcRenderer.invoke('ai:send-request', request),
    cancelRequest: (requestId: string) => ipcRenderer.invoke('ai:cancel-request', requestId),
  },
  platform: process.platform,
  chooseGlb: () => ipcRenderer.invoke('blueprint:choose-glb'),
})
