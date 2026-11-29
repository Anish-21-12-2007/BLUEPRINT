import { catalog } from '../core/components/catalog'
import { library } from '../core/components/registry'
import { assess } from '../core/connections/assembly'
import {
  acceptsAppearance,
  AssetRecord,
  VisualAlignment,
  Connection,
  Instance,
  Pose,
  type EngineeringProject,
} from '../core/schemas/assembly'
import { SimulationInput } from '../core/schemas/model'
import { parseAssembly } from '../projects/assembly'

export interface Snapshot {
  project: EngineeringProject
  selection: string | null
}
export interface EditorState extends Snapshot {
  past: Snapshot[]
  future: Snapshot[]
}
export type Command =
  | { type: 'add'; definitionId: string; presetId?: string }
  | { type: 'importAsset'; asset: AssetRecord; appearanceFor?: string }
  | { type: 'alignment'; id: string; alignment: VisualAlignment }
  | { type: 'setAppearance'; id: string; assetId?: string }
  | { type: 'remove' | 'duplicate' | 'visibility'; id: string }
  | { type: 'rename'; id: string; name: string }
  | { type: 'pose'; id: string; pose: Pose }
  | { type: 'properties'; id: string; properties: Instance['properties'] }
  | { type: 'input'; input: EngineeringProject['input'] }
  | { type: 'connect'; connection: Connection }
  | { type: 'disconnect'; id: string }
  | { type: 'open'; project: EngineeringProject }
  | { type: 'projectName'; name: string }
export function editor(project: EngineeringProject): EditorState {
  return { project, selection: project.instances[0]?.id ?? null, past: [], future: [] }
}
export function select(state: EditorState, id: string | null): EditorState {
  return { ...state, selection: state.project.instances.some((i) => i.id === id) ? id : null }
}
function snapshot({ project, selection }: Snapshot) {
  return { project, selection }
}
export function undo(state: EditorState): EditorState {
  const prev = state.past.at(-1)
  return prev
    ? { ...prev, past: state.past.slice(0, -1), future: [...state.future, snapshot(state)] }
    : state
}
export function redo(state: EditorState): EditorState {
  const next = state.future.at(-1)
  return next
    ? { ...next, past: [...state.past, snapshot(state)], future: state.future.slice(0, -1) }
    : state
}
export function execute(state: EditorState, c: Command): EditorState {
  let project = state.project,
    selection = state.selection
  const parts = project.instances,
    links = project.connections
  const part = 'id' in c ? parts.find((i) => i.id === c.id) : undefined
  const replace = (updated: Instance) => {
    project = { ...project, instances: parts.map((i) => (i.id === updated.id ? updated : i)) }
  }
  switch (c.type) {
    case 'open':
      project = parseAssembly(c.project)
      selection = project.instances[0]?.id ?? null
      break
    case 'projectName':
      project = { ...project, name: Instance.shape.name.parse(c.name) }
      break
    case 'importAsset': {
      const asset = AssetRecord.parse(c.asset)
      if (project.assets.some((a) => a.assetId === asset.assetId))
        throw Error('Duplicate asset ID.')
      if (c.appearanceFor) {
        const target = parts.find((i) => i.id === c.appearanceFor)
        if (!target || !acceptsAppearance(target.definitionId))
          throw Error('Select a supported native component for this appearance.')
        replace({ ...target, visualAssetId: asset.assetId, visualAlignment: undefined })
        selection = target.id
      } else {
        const item = library.create('imported.v1', asset.name.slice(0, 100))
        item.visualAssetId = asset.assetId
        project = { ...project, instances: [...parts, item] }
        selection = item.id
      }
      project = { ...project, assets: [...project.assets, asset] }
      break
    }
    case 'alignment':
      if (!part?.visualAssetId) throw Error('Select an imported appearance.')
      replace({ ...part, visualAlignment: VisualAlignment.parse(c.alignment) })
      break
    case 'setAppearance':
      if (!part || !acceptsAppearance(part.definitionId))
        throw Error('This component cannot receive a custom appearance.')
      if (c.assetId && !project.assets.some((a) => a.assetId === c.assetId))
        throw Error('Unknown assembly asset.')
      replace({ ...part, visualAssetId: c.assetId, visualAlignment: undefined })
      break
    case 'add': {
      const d = library.get(c.definitionId)
      if (d.id === 'imported.v1') throw Error('Choose a GLB to create an imported model.')
      const preset = c.presetId
        ? catalog().find((v) => v.id === c.presetId && v.definitionId === d.id)
        : undefined
      if (c.presetId && !preset) throw Error('Unknown library preset.')
      const name = preset?.name ?? d.name
      let n = 1
      while (parts.some((p) => p.name === name + ' ' + n)) n++
      const item = library.create(d.id, name + ' ' + n)
      if (preset?.properties)
        item.properties = d.schema.parse({ ...item.properties, ...preset.properties })
      project = { ...project, instances: [...parts, item] }
      selection = item.id
      break
    }
    case 'remove':
      if (!part) return state
      project = {
        ...project,
        instances: parts.filter((i) => i !== part),
        connections: links.filter(
          (l) => l.driver.instanceId !== c.id && l.driven.instanceId !== c.id,
        ),
      }
      if (selection === c.id) selection = project.instances[0]?.id ?? null
      break
    case 'duplicate': {
      if (!part) return state
      const item = structuredClone(part)
      item.id = crypto.randomUUID()
      item.name = part.name.slice(0, 95) + ' copy'
      project = { ...project, instances: [...parts, item] }
      selection = item.id
      break
    }
    case 'rename':
      if (!part) return state
      replace({ ...part, name: Instance.shape.name.parse(c.name) })
      break
    case 'visibility':
      if (!part) return state
      replace({ ...part, visible: !part.visible })
      break
    case 'pose':
      if (!part) return state
      replace({ ...part, pose: Pose.parse(c.pose) })
      break
    case 'properties':
      if (!part) return state
      replace({ ...part, properties: library.get(part.definitionId).schema.parse(c.properties) })
      break
    case 'input':
      project = { ...project, input: SimulationInput.parse(c.input) }
      break
    case 'connect': {
      const link = Connection.parse(c.connection),
        error = assess(project, link)
      if (error) throw Error(error)
      const key = (v: Connection) =>
        JSON.stringify([v.driver, v.driven].map((e) => [e.instanceId, e.portId]).sort())
      if (links.some((l) => l.id === link.id || key(l) === key(link)))
        throw Error('This connection already exists.')
      project = { ...project, connections: [...links, link] }
      break
    }
    case 'disconnect':
      if (!links.some((l) => l.id === c.id)) return state
      project = { ...project, connections: links.filter((l) => l.id !== c.id) }
      break
  }
  if (project.assets.length) {
    const used = new Set(project.instances.map((i) => i.visualAssetId))
    if (project.assets.some((a) => !used.has(a.assetId)))
      project = { ...project, assets: project.assets.filter((a) => used.has(a.assetId)) }
  }
  return { project, selection, past: [...state.past.slice(-99), snapshot(state)], future: [] }
}
