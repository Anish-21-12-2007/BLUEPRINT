import { BrowserWindow, dialog, ipcMain, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { open, rename, unlink } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const format = require('./project-format.cjs') as {
  maxFileBytes: number
  readProject(bytes: Uint8Array): unknown
}

const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex')

async function readBounded(file: string): Promise<Buffer> {
  const handle = await open(file, 'r')
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.size < 16 || stat.size > format.maxFileBytes) {
      throw Error('Invalid project file size.')
    }
    const data = Buffer.alloc(stat.size)
    let offset = 0
    while (offset < data.length) {
      const result = await handle.read(data, offset, data.length - offset, offset)
      if (!result.bytesRead) throw Error('Incomplete project file.')
      offset += result.bytesRead
    }
    return data
  } finally {
    await handle.close()
  }
}

function sanitizeSuggestedName(name: unknown): string {
  if (typeof name !== 'string') return 'Assembly.blueprint'
  const base = path
    .basename(name)
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  if (!base || base === '.' || base === '..') return 'Assembly.blueprint'
  return base.toLowerCase().endsWith('.blueprint') ? base : `${base}.blueprint`
}

function formatFileError(error: unknown, op: 'open' | 'save' | 'close' | 'release'): string {
  if (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string') {
    switch (error.code) {
      case 'ENOENT':
        return op === 'save'
          ? 'Project file was moved or deleted. Use Save As.'
          : 'Selected project file was not found.'
      case 'EACCES':
      case 'EPERM':
        return 'Permission denied or file is read-only. Check permissions or use Save As.'
      case 'EBUSY':
        return 'Project file is locked by another program. Close it or use Save As.'
      case 'ENOSPC':
        return 'Insufficient disk space to save the project.'
      case 'EROFS':
        return 'Destination drive is read-only. Use Save As to choose another folder.'
      default:
        return 'File access failed. Check free space, permissions or file locks. Use Save As for a moved file.'
    }
  }
  if (error instanceof Error && error.message) return error.message.slice(0, 300)
  return 'File access failed. Check free space, permissions or file locks.'
}

export function registerProjects(win: BrowserWindow, page: string) {
  const handles = new Map<string, { file: string; revision: string }>()
  const filters = [{ name: 'Blueprint project', extensions: ['blueprint'] }]
  const trusted = pathToFileURL(page).href
  let busy = false
  let closing = false
  let closeReady = false

  const authorized = (event: IpcMainInvokeEvent | IpcMainEvent) =>
    !win.isDestroyed() &&
    event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame &&
    event.senderFrame.url === trusted

  const onCloseReady = (event: IpcMainEvent, ready: unknown) => {
    if (authorized(event)) closeReady = ready === true
  }
  ipcMain.on('project:close-ready', onCloseReady)

  win.on('close', (e) => {
    if (
      closeReady &&
      !closing &&
      !win.webContents.isDestroyed() &&
      !win.webContents.isCrashed()
    ) {
      e.preventDefault()
      win.webContents.send('project:request-close')
    }
  })

  const channels = ['open', 'save', 'release', 'close'] as const
  for (const op of channels) {
    ipcMain.handle('project:' + op, async (event, ...args: unknown[]) => {
      if (!authorized(event) || (op !== 'release' && busy)) {
        return { status: 'error', message: 'Project operation unavailable.' }
      }
      if (op === 'release') {
        if (args.length === 1 && typeof args[0] === 'string') handles.delete(args[0])
        return { status: 'released' }
      }
      busy = true
      try {
        if (op === 'close') {
          if (args.length) throw Error('Invalid project close request.')
          closing = true
          setTimeout(() => {
            if (!win.isDestroyed()) win.close()
          }, 10)
          return { status: 'closed' }
        }

        let file: string
        let bytes: Uint8Array
        let key: string = randomUUID()

        if (op === 'open') {
          if (args.length) throw Error('Invalid project open request.')
          const result = await dialog.showOpenDialog(win, {
            title: 'Open Blueprint project',
            filters,
            properties: ['openFile'],
          })
          if (result.canceled || !result.filePaths.length) return { status: 'cancelled' }
          if (result.filePaths.length !== 1) throw Error('Select one .blueprint project file.')
          file = result.filePaths[0]
          if (path.extname(file).toLowerCase() !== '.blueprint') {
            throw Error('Select a .blueprint project file.')
          }
          bytes = await readBounded(file)
          format.readProject(bytes)
        } else {
          if (args.length < 2 || args.length > 3) throw Error('Invalid save request.')
          const [token, data, suggestedName] = args
          if (
            token !== null &&
            (typeof token !== 'string' || !token.length || token.length > 128)
          ) {
            throw Error('Invalid project handle.')
          }
          if (
            !(data instanceof Uint8Array) ||
            data.byteLength < 16 ||
            data.byteLength > format.maxFileBytes
          ) {
            throw Error('Invalid save payload.')
          }
          if (suggestedName !== undefined && typeof suggestedName !== 'string') {
            throw Error('Invalid suggested filename.')
          }
          bytes = data
          format.readProject(bytes)
          const previous = typeof token === 'string' ? handles.get(token) : undefined
          if (token !== null && !previous) {
            throw Error('Unknown project handle. Use Save As.')
          }
          if (previous) {
            file = previous.file
            key = token as string
          } else {
            const result = await dialog.showSaveDialog(win, {
              title: 'Save Blueprint project',
              filters,
              defaultPath: sanitizeSuggestedName(suggestedName),
            })
            if (result.canceled || !result.filePath) return { status: 'cancelled' }
            file = result.filePath
          }
          if (path.extname(file).toLowerCase() !== '.blueprint') {
            throw Error('Choose a .blueprint filename.')
          }
          const temp = path.join(path.dirname(file), '.blueprint-' + randomUUID() + '.tmp')
          const handle = await open(temp, 'wx')
          try {
            try {
              await handle.writeFile(bytes)
              await handle.sync()
            } finally {
              await handle.close()
            }
            if (hash(await readBounded(temp)) !== hash(bytes)) {
              throw Error('Temporary file verification failed.')
            }
            if (previous && hash(await readBounded(file)) !== previous.revision) {
              throw Error('File changed on disk. Use Save As.')
            }
            await rename(temp, file)
          } finally {
            await unlink(temp).catch(() => {})
          }
        }

        if (!authorized(event)) return { status: 'cancelled' }
        handles.delete(key)
        if (handles.size >= 32) {
          const oldest = handles.keys().next().value
          if (oldest) handles.delete(oldest)
        }
        handles.set(key, { file, revision: hash(bytes) })
        if (op === 'open') {
          return {
            status: 'opened',
            handle: key,
            name: path.basename(file),
            bytes: new Uint8Array(bytes),
          }
        }
        return {
          status: 'saved',
          handle: key,
          name: path.basename(file),
        }
      } catch (error) {
        return { status: 'error', message: formatFileError(error, op) }
      } finally {
        busy = false
      }
    })
  }

  win.once('closed', () => {
    ipcMain.removeListener('project:close-ready', onCloseReady)
    for (const op of channels) ipcMain.removeHandler('project:' + op)
  })
}
