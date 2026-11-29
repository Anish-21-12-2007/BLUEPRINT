import { useEffect, useMemo, useRef, useState } from 'react'
import type { EngineeringProject } from '../../core/schemas/assembly'
import { emptyAssembly, gearboxDemo } from '../../projects/assembly'
import { maxFileBytes, readProject, writeProject } from '../../projects/container'
import { transmissionDemo } from '../../projects/transmissions'
import { commitModels, disposeModels, modelBytes, stageModels } from '../viewport/importedGeometry'
import './blueprintApi'

export type DemoKind = 'pair' | 'idler' | 'compound'

export type PendingProjectAction =
  | { kind: 'new' }
  | { kind: 'open' }
  | { kind: 'demo'; target: DemoKind }
  | { kind: 'close' }

type BrowserFileChoice =
  | { status: 'selected'; name: string; bytes: Uint8Array }
  | { status: 'cancelled' }
  | { status: 'error'; message: string }

function sanitizeBrowserFilename(name: string): string {
  const base = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
  if (!base) return 'Assembly.blueprint'
  return base.toLowerCase().endsWith('.blueprint') ? base : `${base}.blueprint`
}

function chooseBrowserProjectFile(): Promise<BrowserFileChoice> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.blueprint'
    input.hidden = true
    document.body.append(input)
    input.oncancel = () => {
      input.remove()
      resolve({ status: 'cancelled' })
    }
    input.onchange = async () => {
      const file = input.files?.[0]
      input.remove()
      if (!file) {
        resolve({ status: 'cancelled' })
        return
      }
      if (!/\.blueprint$/i.test(file.name) || file.size > maxFileBytes) {
        resolve({
          status: 'error',
          message: 'Select a .blueprint project file up to 68 MiB.',
        })
        return
      }
      try {
        resolve({
          status: 'selected',
          name: file.name,
          bytes: new Uint8Array(await file.arrayBuffer()),
        })
      } catch (error) {
        reject(error)
      }
    }
    input.click()
  })
}

function downloadBrowserProject(filename: string, bytes: Uint8Array) {
  const url = URL.createObjectURL(
    new Blob([bytes.slice().buffer], { type: 'application/octet-stream' }),
  )
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.hidden = true
  document.body.append(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function useProjectPersistence(
  project: EngineeringProject,
  importBusy: boolean,
  replaceProject: (next: EngineeringProject) => void,
  setError: (message: string) => void,
) {
  const [fileHandle, setFileHandle] = useState<string | null>(null)
  const [fileName, setFileName] = useState<string | null>(null)
  const [projectBusy, setProjectBusy] = useState<'' | 'opening' | 'saving'>('')
  const [pending, setPending] = useState<PendingProjectAction | null>(null)
  const [savedProject, setSavedProject] = useState<EngineeringProject>(project)
  const [savedDigest, setSavedDigest] = useState(() => JSON.stringify(project))

  const createdRef = useRef(new Date().toISOString())
  const inFlightRef = useRef(false)
  const epochRef = useRef(0)
  const latestRef = useRef({
    project,
    dirty: false,
    fileHandle,
    importBusy,
  })

  const projectDigest = useMemo(() => JSON.stringify(project), [project])
  const dirty = project !== savedProject && projectDigest !== savedDigest

  latestRef.current = { project, dirty, fileHandle, importBusy }

  function markClean(nextProject: EngineeringProject, handle: string | null, name: string | null) {
    setSavedProject(nextProject)
    setSavedDigest(JSON.stringify(nextProject))
    setFileHandle(handle)
    setFileName(name)
  }

  function switchProjectCleanly(nextProject: EngineeringProject, created = new Date().toISOString()) {
    const oldHandle = latestRef.current.fileHandle
    if (oldHandle) void window.blueprint?.projects?.release(oldHandle)
    epochRef.current++
    createdRef.current = created
    markClean(nextProject, null, null)
    replaceProject(nextProject)
  }

  async function saveProject(saveAs = false): Promise<boolean> {
    if (inFlightRef.current || latestRef.current.importBusy) return false
    inFlightRef.current = true
    setProjectBusy('saving')
    setError('')
    const current = latestRef.current.project
    const handleToUse = saveAs ? null : latestRef.current.fileHandle
    try {
      const bytes = writeProject(current, modelBytes, createdRef.current)
      const desktop = window.blueprint?.projects
      if (desktop) {
        const result = await desktop.save(handleToUse, bytes, current.name)
        if (result.status === 'cancelled') return false
        if (result.status === 'error') throw Error(result.message)
        if (handleToUse && handleToUse !== result.handle) void desktop.release(handleToUse)
        markClean(current, result.handle, result.name)
        return true
      }
      const downloadName = sanitizeBrowserFilename(current.name)
      downloadBrowserProject(downloadName, bytes)
      markClean(current, null, downloadName)
      return true
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to save project.')
      return false
    } finally {
      inFlightRef.current = false
      setProjectBusy('')
    }
  }

  async function performOpen(): Promise<void> {
    if (inFlightRef.current || latestRef.current.importBusy) return
    inFlightRef.current = true
    setProjectBusy('opening')
    setError('')
    const startEpoch = epochRef.current
    try {
      const desktop = window.blueprint?.projects
      let rawBytes: Uint8Array
      let nextHandle: string | null = null
      let nextName: string
      if (desktop) {
        const result = await desktop.open()
        if (result.status === 'cancelled') return
        if (result.status === 'error') throw Error(result.message)
        rawBytes = result.bytes
        nextHandle = result.handle
        nextName = result.name
      } else {
        const choice = await chooseBrowserProjectFile()
        if (choice.status === 'cancelled') return
        if (choice.status === 'error') throw Error(choice.message)
        rawBytes = choice.bytes
        nextName = choice.name
      }
      const container = readProject(rawBytes)
      const staged = await stageModels(container.project.assets, container.assets)
      if (epochRef.current !== startEpoch) {
        disposeModels(staged)
        if (nextHandle && desktop) void desktop.release(nextHandle)
        return
      }
      const oldHandle = latestRef.current.fileHandle
      if (oldHandle && oldHandle !== nextHandle && desktop) void desktop.release(oldHandle)
      epochRef.current++
      commitModels(staged)
      createdRef.current = container.created
      markClean(container.project, nextHandle, nextName)
      replaceProject(container.project)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Unable to open project.')
    } finally {
      inFlightRef.current = false
      setProjectBusy('')
    }
  }

  function runAction(action: PendingProjectAction) {
    if (action.kind === 'new') {
      switchProjectCleanly(emptyAssembly())
    } else if (action.kind === 'demo') {
      switchProjectCleanly(
        action.target === 'pair' ? gearboxDemo() : transmissionDemo(action.target),
      )
    } else if (action.kind === 'open') {
      void performOpen()
    } else if (action.kind === 'close') {
      void window.blueprint?.projects?.close()
    }
  }

  function requestAction(action: PendingProjectAction) {
    if (inFlightRef.current || latestRef.current.importBusy) return
    if (!latestRef.current.dirty) {
      runAction(action)
      return
    }
    setPending(action)
  }

  async function resolvePending(choice: 'save' | 'discard' | 'cancel') {
    const action = pending
    if (!action || inFlightRef.current) return
    setPending(null)
    if (choice === 'cancel') return
    if (choice === 'discard') {
      runAction(action)
      return
    }
    const saved = await saveProject(false)
    if (saved) runAction(action)
  }

  useEffect(() => {
    const desktop = window.blueprint?.projects
    if (desktop) {
      return desktop.onClose(() => {
        if (inFlightRef.current || latestRef.current.importBusy) return
        if (!latestRef.current.dirty) {
          void desktop.close()
          return
        }
        setPending({ kind: 'close' })
      })
    }
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (latestRef.current.dirty) e.preventDefault()
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [])

  return {
    fileName,
    dirty,
    projectBusy,
    pending,
    saveProject,
    requestNew: () => requestAction({ kind: 'new' }),
    requestOpen: () => requestAction({ kind: 'open' }),
    requestDemo: (target: DemoKind) => requestAction({ kind: 'demo', target }),
    resolvePending,
  }
}
