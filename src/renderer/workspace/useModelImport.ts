import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { EditorState } from '../../editor/commands'
import { execute } from '../../editor/commands'
import { maxGlbBytes } from '../../core/assets/validateGlb'
import { loadModel, retainModels } from '../viewport/importedGeometry'
import type { GlbChoice } from './blueprintApi'

function chooseBrowserFile(): Promise<GlbChoice> {
  return new Promise((resolve, reject) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = '.glb'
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
      if (!/\.glb$/i.test(file.name) || file.size > maxGlbBytes) {
        resolve({ status: 'error', message: 'Select a .glb file up to 16 MiB.' })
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
export function useModelImport(
  state: EditorState,
  apply: (s: EditorState) => void,
  error: (s: string) => void,
) {
  const latest = useRef(state),
    inFlight = useRef(false)
  const [busy, setBusy] = useState(false)
  useLayoutEffect(() => {
    latest.current = state
    retainModels(state)
  }, [state])
  useEffect(() => () => retainModels(), [])
  async function importModel(appearanceFor?: string) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    error('')
    const original = latest.current.project
    try {
      const choice = window.blueprint
        ? await window.blueprint.chooseGlb()
        : await chooseBrowserFile()
      if (choice.status === 'cancelled') return
      if (choice.status === 'error') throw Error(choice.message)
      const asset = await loadModel(choice.name, choice.bytes)
      if (latest.current.project !== original)
        throw Error('Assembly changed during import. Choose the file again.')
      apply(execute(latest.current, { type: 'importAsset', asset, appearanceFor }))
    } catch (e) {
      retainModels(latest.current)
      error(e instanceof Error ? e.message : 'Model import failed.')
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }
  return { busy, importModel }
}
