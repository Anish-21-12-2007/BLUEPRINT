import { app, BrowserWindow, Menu, session } from 'electron'
import { registerAiService } from './ai-service.cjs'
import { registerProjects } from './project-files.cjs'
import { registerGlbImport } from './import-glb.cjs'
import path from 'node:path'
import { mkdirSync } from 'node:fs'

const profileOverride = process.env.BLUEPRINT_USER_DATA_DIR?.trim()
const profile = profileOverride
  ? path.resolve(profileOverride)
  : app.getPath('userData')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)
app.setPath('sessionData', path.join(profile, 'session'))
app.setPath('crashDumps', path.join(profile, 'crashes'))
app.setAppLogsPath(path.join(profile, 'logs'))
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) =>
    callback(false),
  )
  const window = new BrowserWindow({
    width: 1420,
    height: 900,
    minWidth: 920,
    minHeight: 650,
    backgroundColor: '#181d23',
    webPreferences: {
      preload: path.join(__dirname, '../preload/bridge.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  })
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { label: 'Workspace', submenu: [{ role: 'quit' }] },
      {
        label: 'AI',
        submenu: [
          {
            label: 'Open AI Assistant',
            accelerator: 'Ctrl+Shift+A',
            click: () => window.webContents.send('ai:menu', 'assistant'),
          },
          {
            label: 'Configure AI Providers',
            click: () => window.webContents.send('ai:menu', 'settings'),
          },
          {
            label: 'Manage Provider Profiles',
            click: () => window.webContents.send('ai:menu', 'settings'),
          },
          {
            label: 'Offline Transmission Designer',
            click: () => window.webContents.send('ai:menu', 'designer'),
          },
        ],
      },
      {
        label: 'View',
        submenu: [
          { role: 'resetZoom' },
          { role: 'zoomIn' },
          { role: 'zoomOut' },
          { role: 'togglefullscreen' },
        ],
      },
    ]),
  )
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  const page = path.join(__dirname, '../renderer/index.html')
  registerGlbImport(window, page)
  registerProjects(window, page)
  registerAiService(window, page)
  void window.loadFile(page)
})
app.on('window-all-closed', () => app.quit())
