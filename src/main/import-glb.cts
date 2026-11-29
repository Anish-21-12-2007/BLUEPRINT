import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron'
import { open } from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

export function registerGlbImport(window: BrowserWindow, page: string) {
  const channel = 'blueprint:choose-glb',
    trusted = pathToFileURL(page).href
  let busy = false
  const authorized = (event: IpcMainInvokeEvent) =>
    !window.isDestroyed() &&
    event.sender === window.webContents &&
    event.senderFrame === window.webContents.mainFrame &&
    event.senderFrame.url === trusted
  ipcMain.handle(channel, async (event, ...args: unknown[]) => {
    if (args.length || !authorized(event) || busy)
      return { status: 'error', message: 'Model import is unavailable for this request.' }
    busy = true
    try {
      const choice = await dialog.showOpenDialog(window, {
        title: 'Import static GLB model',
        properties: ['openFile'],
        filters: [{ name: 'Binary glTF model', extensions: ['glb'] }],
      })
      if (choice.canceled) return { status: 'cancelled' }
      const file = choice.filePaths[0]
      if (choice.filePaths.length !== 1 || path.extname(file).toLowerCase() !== '.glb')
        return { status: 'error', message: 'Select one .glb file.' }
      const { maxGlbBytes, validateGlb } = await import('../core/assets/validateGlb.js')
      const handle = await open(file, 'r')
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > maxGlbBytes || info.size < 48)
          return {
            status: 'error',
            message: 'Choose a regular GLB file between 48 bytes and 16 MiB.',
          }
        const bytes = Buffer.alloc(info.size)
        let offset = 0
        while (offset < info.size) {
          const { bytesRead } = await handle.read(bytes, offset, info.size - offset, offset)
          if (!bytesRead) throw Error('Incomplete read')
          offset += bytesRead
        }
        try {
          validateGlb(bytes)
        } catch (error) {
          return {
            status: 'error',
            message: error instanceof Error ? error.message : 'Invalid GLB.',
          }
        }
        if (!authorized(event)) return { status: 'cancelled' }
        return {
          status: 'selected',
          name: path.basename(file).slice(0, 120),
          bytes: new Uint8Array(bytes),
        }
      } finally {
        await handle.close()
      }
    } catch {
      return {
        status: 'error',
        message: 'Unable to read the selected model. Check that it is available locally.',
      }
    } finally {
      busy = false
    }
  })
  window.once('closed', () => ipcMain.removeHandler(channel))
}
