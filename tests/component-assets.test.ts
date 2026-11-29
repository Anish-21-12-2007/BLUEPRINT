import { describe, it, expect, afterEach } from 'vitest'
import { createRequire } from 'node:module'
import * as THREE from 'three'
import { library } from '../src/core/components/registry'
import { catalog } from '../src/core/components/catalog'
import { buildGeometry, portLocation, driveJournal } from '../src/renderer/viewport/geometry'
import { loadModel, sessionModel, retainModels } from '../src/renderer/viewport/importedGeometry'
import { validateGlb, maxGlbBytes } from '../src/core/assets/validateGlb'
import { AssetRecord } from '../src/core/schemas/assembly'
import { parseAssembly, gearboxDemo, emptyAssembly } from '../src/projects/assembly'
import { solveNetwork } from '../src/simulation/mechanical/network'
import { editor, execute, undo, redo } from '../src/editor/commands'
const fixture = createRequire(import.meta.url)('./model-fixture.cjs')
const start = () => editor(emptyAssembly())
afterEach(() => retainModels(start()))
describe('procedural components and catalog', () => {
  it.each(catalog())('valid mesh and validated preset for $name', (entry) => {
    const state = execute(start(), {
        type: 'add',
        definitionId: entry.definitionId,
        presetId: entry.id,
      }),
      part = state.project.instances[0]
    expect(library.get(part.definitionId).schema.safeParse(part.properties).success).toBe(true)
    expect(entry.category && entry.description && entry.support).toBeTruthy()
    const g = buildGeometry(part)
    for (const key of ['position', 'normal', 'color'])
      expect(Array.from(g.getAttribute(key).array).every(Number.isFinite)).toBe(true)
    g.computeBoundingBox()
    expect(g.boundingBox!.isEmpty()).toBe(false)
    g.dispose()
  })
  it.each([
    ['shaft.v1', [10, 10, 60]],
    ['bearing.v1', [26, 26, 8]],
    ['coupling.v1', [22, 22, 25]],
    ['plate.v1', [60, 100, 6]],
    ['spur.v1', [44, 44, 8]],
  ] as const)('preserves the design envelope of %s', (id, size) => {
    const p = library.create(id),
      g = buildGeometry(p)
    g.computeBoundingBox()
    const actual = g.boundingBox!.getSize(new THREE.Vector3()).toArray()
    actual.forEach((n, i) => expect(n).toBeCloseTo(size[i], 4))
    g.dispose()
  })
  it('aligns the journal end and gear mesh marker to their native dimensions', () => {
    const drive = library.create('drive.v1'),
      journal = driveJournal(10)
    journal.computeBoundingBox()
    expect(journal.boundingBox!.max.z).toBe(20)
    expect(portLocation(drive, 'output')).toEqual([0, 0, 20])
    expect(portLocation(library.create('spur.v1'), 'mesh')).toEqual([20, 0, 4])
    journal.dispose()
  })
  it('presets target real definitions and maintain stable distinct catalog IDs', () => {
    const entries = catalog()
    expect(new Set(entries.map((v) => v.id)).size).toBe(entries.length)
    const p = execute(start(), { type: 'add', definitionId: 'spur.v1', presetId: 'spur.40t-m2' })
      .project.instances[0]
    expect(p.properties.teeth).toBe(40)
    expect(p.definitionId).toBe('spur.v1')
  })
})
describe('local GLB input and lifecycle', () => {
  it('accepts embedded PNG and honors the decoded pixel budget', () => {
    expect(validateGlb(fixture(undefined, true))).toEqual({ triangles: 36, meshes: 1, pixels: 1 })
  })
  it('rejects truncation and oversized files before decoding', () => {
    expect(() => validateGlb(fixture().subarray(0, 50))).toThrow()
    expect(() => validateGlb(new Uint8Array(maxGlbBytes + 1))).toThrow('16 MiB')
  })
  it.each([
    [
      'external URI',
      (d: Fixture): void => {
        d.buffers[0].uri = 'outside.bin'
      },
      'self-contained',
    ],
    [
      'compression',
      (d: Fixture) => (d.extensionsRequired = ['KHR_draco_mesh_compression']),
      'extensions',
    ],
    [
      'animation',
      (d: Fixture): void => {
        d.animations = [{}]
      },
      'animations',
    ],
    [
      'invalid accessor span',
      (d: Fixture): void => {
        d.accessors[0].count = 1000
      },
      'binary view',
    ],
    [
      'invalid node hierarchy',
      (d: Fixture): void => {
        d.nodes[0].children = [0]
      },
      'hierarchy',
    ],
  ] as const)('rejects %s', (_, edit, message) =>
    expect(() => validateGlb(fixture(edit))).toThrow(message),
  )
  it('converts metres/Y-up once, including node translations, and shares immutable meshes', async () => {
    const a = await loadModel(
      'Bracket.glb',
      fixture((d: Fixture) => (d.nodes[0].translation = [0, 1, 0])),
    )
    expect(a.relativePath).toBe('assets/' + a.assetId + '.glb')
    expect(a.assetId).toMatch(/^[a-f0-9-]{36}$/)
    const root = sessionModel(a.assetId)!.template,
      clone = root.clone(true)
    const b = new THREE.Box3().setFromObject(clone, true)
    expect(b.min.z).toBeCloseTo(1000)
    expect(b.max.z).toBeCloseTo(1028)
    a.sizeMm.forEach((v, i) => expect(v).toBeCloseTo([50, 30, 28][i]))
    const geometry = (obj: THREE.Object3D) => {
      let g: THREE.BufferGeometry | undefined
      obj.traverse((n) => {
        if (n instanceof THREE.Mesh) g = n.geometry
      })
      return g
    }
    expect(geometry(root)).toBe(geometry(clone))
  })
  it('retains bytes for undo, shares one asset across duplicates and releases unreachable history', async () => {
    const a = await loadModel('Bracket.glb', fixture())
    const s = execute(start(), { type: 'importAsset', asset: a }),
      copy = execute(s, { type: 'duplicate', id: s.selection! })
    expect(copy.project.assets).toHaveLength(1)
    expect(copy.project.instances.map((i) => i.visualAssetId)).toEqual([a.assetId, a.assetId])
    const moved = execute(copy, {
      type: 'pose',
      id: copy.selection!,
      pose: { position: [12, 0, 0], rotation: [0, 0, 90] },
    })
    expect(moved.project.instances[0].pose.position).toEqual([0, 0, 0])
    const removed = execute(s, { type: 'remove', id: s.selection! })
    expect(removed.project.assets).toHaveLength(0)
    retainModels(removed)
    expect(sessionModel(a.assetId)).toBeDefined()
    expect(undo(removed).project).toEqual(s.project)
    expect(redo(undo(removed)).project).toEqual(removed.project)
    retainModels(start())
    expect(sessionModel(a.assetId)).toBeUndefined()
  })
  it('uses an existing assembly asset on a native part while preserving engineering and shared references', async () => {
    const asset = await loadModel('Clevis.glb', fixture())
    const imported = execute(editor(gearboxDemo()), { type: 'importAsset', asset })
    const assigned = execute(imported, {
      type: 'setAppearance',
      id: 'driver',
      assetId: asset.assetId,
    })
    expect(
      assigned.project.instances.filter((i) => i.visualAssetId === asset.assetId),
    ).toHaveLength(2)
    expect(assigned.project.assets).toHaveLength(1)
    expect(solveNetwork(assigned.project).result?.outputRpm).toBe(-600)
    expect(solveNetwork(assigned.project).components.at(-1)?.state).toBe('unsimulated')
    expect(() =>
      execute(assigned, { type: 'setAppearance', id: 'driver', assetId: 'absent' }),
    ).toThrow('Unknown')
    expect(undo(assigned).project).toEqual(imported.project)
  })
  it('keeps a valid record editable when session bytes are missing', async () => {
    const asset = await loadModel('Clevis.glb', fixture())
    const s = execute(start(), { type: 'importAsset', asset })
    retainModels()
    expect(sessionModel(asset.assetId)).toBeUndefined()
    expect(parseAssembly(s.project).assets[0]).toEqual(asset)
    expect(execute(s, { type: 'remove', id: s.selection! }).project.assets).toEqual([])
  })
  it('rejects missing manifest entries and noncanonical paths', async () => {
    const a = await loadModel('Part.glb', fixture()),
      s = execute(start(), { type: 'importAsset', asset: a })
    expect(() => parseAssembly({ ...s.project, assets: [] })).toThrow('Missing asset')
    expect(AssetRecord.safeParse({ ...a, relativePath: 'part.glb' }).success).toBe(false)
    expect(solveNetwork(s.project).result).toBeNull()
    expect(s.project.instances[0].definitionId).toBe('imported.v1')
  })
  it('retains the native gear result and ports through visual attachment, alignment and removal', async () => {
    const a = await loadModel('Part.glb', fixture()),
      s = execute(editor(gearboxDemo()), { type: 'importAsset', asset: a, appearanceFor: 'driver' })
    const aligned = execute(s, {
      type: 'alignment',
      id: 'driver',
      alignment: { scale: 0.001, offsetMm: [2, 5, 1], rotation: [90, 0, 0] },
    })
    expect(solveNetwork(aligned.project).result?.outputRpm).toBe(-600)
    expect(aligned.project.instances[0].properties.teeth).toBe(20)
    expect(aligned.project.connections).toEqual(gearboxDemo().connections)
    expect(execute(aligned, { type: 'setAppearance', id: 'driver' }).project.assets).toEqual([])
  })
  it('migrates v2 without changing authored data or breaking legacy network ingestion', () => {
    const project = gearboxDemo(),
      { assets, ...old } = project,
      legacy = { ...old, version: 2 }
    expect(parseAssembly(legacy)).toEqual(project)
    expect(solveNetwork(legacy).result?.outputRpm).toBe(-600)
    expect(() => parseAssembly({ ...legacy, version: 99 })).toThrow()
  })
})
interface Fixture {
  buffers: { uri?: string }[]
  extensionsRequired?: string[]
  animations?: unknown[]
  accessors: { count: number }[]
  nodes: { children?: number[]; translation?: number[] }[]
}
