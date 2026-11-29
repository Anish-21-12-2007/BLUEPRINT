import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { validateGlb } from '../../core/assets/validateGlb'
import type { AssetRecord } from '../../core/schemas/assembly'
import type { EditorState } from '../../editor/commands'

export interface SessionModel {
  record: AssetRecord
  bytes: Uint8Array
  template: T.Group
  pixels: number
}

const models = new Map<string, SessionModel>()

export function sessionModel(id: string): SessionModel | undefined {
  return models.get(id)
}

export function modelBytes(id: string): Uint8Array | undefined {
  return models.get(id)?.bytes
}

function dispose(root: T.Group) {
  const geometries = new Set<T.BufferGeometry>(),
    materials = new Set<T.Material>()
  root.traverse((node) => {
    if (node instanceof T.Mesh) {
      geometries.add(node.geometry)
      for (const m of [node.material].flat()) materials.add(m)
    }
  })
  const textures = new Set<T.Texture>(),
    images = new Set<ImageBitmap>()
  for (const m of materials)
    for (const value of Object.values(m))
      if (value instanceof T.Texture) {
        textures.add(value)
        if (typeof value.image?.close === 'function') images.add(value.image)
      }
  for (const t of textures) t.dispose()
  for (const image of images) image.close()
  for (const g of geometries) g.dispose()
  for (const m of materials) m.dispose()
}

export function disposeModels(store: Map<string, SessionModel>) {
  for (const model of store.values()) dispose(model.template)
  store.clear()
}

export function retainModels(state?: EditorState) {
  const retained = new Set(
    state
      ? [state, ...state.past, ...state.future].flatMap((s) =>
          s.project.assets.map((a) => a.assetId),
        )
      : [],
  )
  for (const [id, model] of models)
    if (!retained.has(id)) {
      dispose(model.template)
      models.delete(id)
    }
}

export async function loadModel(
  name: string,
  bytes: Uint8Array,
  store: Map<string, SessionModel> = models,
  savedId?: string,
): Promise<AssetRecord> {
  if (savedId && store.has(savedId)) throw Error('Duplicate asset ID: ' + savedId)
  const counts = validateGlb(bytes)
  const all = [...store.values()]
  if (
    all.reduce((n, m) => n + m.bytes.byteLength, bytes.byteLength) > 64 * 1024 * 1024 ||
    all.reduce((n, m) => n + m.record.triangles, counts.triangles) > 1000000 ||
    all.reduce((n, m) => n + m.pixels, counts.pixels) > 32000000
  )
    throw Error(
      'Session asset budget reached (64 MiB, 32 megapixels or one million triangles including undo history).',
    )
  const manager = new T.LoadingManager()
  let resourceFailed = false
  manager.onError = (url) => {
    resourceFailed = true
    if (url.startsWith('blob:')) URL.revokeObjectURL(url)
  }
  manager.setURLModifier((url) => {
    if (url.startsWith('blob:')) return url
    throw Error('External model resources are disabled.')
  })
  const storedBytes = new Uint8Array(bytes)
  const data = new Uint8Array(storedBytes).buffer
  const gltf = await new GLTFLoader(manager).parseAsync(data, '')
  if (resourceFailed) {
    dispose(gltf.scene)
    throw Error('Embedded texture could not be decoded. Re-export as PNG or JPEG.')
  }
  const template = new T.Group()
  template.rotation.x = Math.PI / 2
  template.scale.setScalar(1000)
  template.add(gltf.scene)
  template.traverse((o) => {
    if (o instanceof T.Mesh) {
      o.geometry.computeBoundingBox()
      o.geometry.computeBoundingSphere()
      if (!o.geometry.attributes.normal) o.geometry.computeVertexNormals()
    }
  })
  const bounds = new T.Box3().setFromObject(template, true)
  const sizeMm = bounds.getSize(new T.Vector3()).toArray()
  if (
    bounds.isEmpty() ||
    [...bounds.min.toArray(), ...bounds.max.toArray()].some(
      (x) => !Number.isFinite(x) || Math.abs(x) > 1e9,
    )
  ) {
    dispose(template)
    throw Error('Geometry has empty or excessive bounds. Re-export near the model origin.')
  }
  const assetId = savedId ?? crypto.randomUUID()
  const record: AssetRecord = {
    assetId,
    kind: 'glb',
    relativePath: 'assets/' + assetId + '.glb',
    name: name.trim().slice(0, 120) || 'Imported model',
    byteLength: storedBytes.byteLength,
    sizeMm,
    triangles: counts.triangles,
    meshes: counts.meshes,
  }
  store.set(assetId, { template, record, pixels: counts.pixels, bytes: storedBytes })
  return record
}

export async function stageModels(
  records: readonly AssetRecord[],
  bytes: ReadonlyMap<string, Uint8Array>,
): Promise<Map<string, SessionModel>> {
  const staged = new Map<string, SessionModel>()
  try {
    for (const r of records) {
      const glb = bytes.get(r.assetId)
      if (!glb) throw Error('Missing original GLB bytes: ' + r.name)
      const actual = await loadModel(r.name, glb, staged, r.assetId)
      if (
        actual.byteLength !== r.byteLength ||
        actual.triangles !== r.triangles ||
        actual.meshes !== r.meshes
      ) {
        throw Error('Model metadata mismatch: ' + r.name)
      }
      if (
        actual.sizeMm.some(
          (v, i) => Math.abs(v - r.sizeMm[i]) > Math.max(1e-5, Math.abs(r.sizeMm[i]) * 1e-6),
        )
      ) {
        throw Error('Model dimensions differ: ' + r.name)
      }
    }
    return staged
  } catch (error) {
    disposeModels(staged)
    throw error
  }
}

export function commitModels(staged: Map<string, SessionModel>) {
  retainModels()
  for (const [id, model] of staged) models.set(id, model)
  staged.clear()
}

export async function restoreModels(
  records: readonly AssetRecord[],
  bytes: ReadonlyMap<string, Uint8Array>,
) {
  commitModels(await stageModels(records, bytes))
}
