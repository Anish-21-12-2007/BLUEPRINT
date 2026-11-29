import { afterEach, describe, expect, it } from 'vitest'
import { createRequire } from 'node:module'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as THREE from 'three'
import { library } from '../src/core/components/registry'
import { catalog } from '../src/core/components/catalog'
import { editor, execute, undo, redo } from '../src/editor/commands'
import { emptyAssembly, gearboxDemo } from '../src/projects/assembly'
import {
  containerVersion,
  maxAssets,
  maxAssetsBytes,
  maxConnections,
  maxFileBytes,
  maxInstances,
  readProject,
  writeProject,
} from '../src/projects/container'
import { transmissionDemo } from '../src/projects/transmissions'
import {
  loadModel,
  modelBytes,
  restoreModels,
  retainModels,
  sessionModel,
  stageModels,
} from '../src/renderer/viewport/importedGeometry'
import { solveNetwork } from '../src/simulation/mechanical/network'

const fixture = createRequire(import.meta.url)('./model-fixture.cjs')

function buildRawContainer(manifestObj: unknown, payloads: Uint8Array[] = [], version = containerVersion) {
  const manifest = new TextEncoder().encode(JSON.stringify(manifestObj))
  const totalPayload = payloads.reduce((n, b) => n + b.byteLength, 0)
  const out = new Uint8Array(16 + manifest.byteLength + totalPayload)
  const view = new DataView(out.buffer)
  out.set(new TextEncoder().encode('BLUPROJ\0'), 0)
  view.setUint32(8, version, true)
  view.setUint32(12, manifest.byteLength, true)
  out.set(manifest, 16)
  let offset = 16 + manifest.byteLength
  for (const p of payloads) {
    out.set(p, offset)
    offset += p.byteLength
  }
  return out
}

afterEach(() => {
  retainModels(editor(emptyAssembly()))
})

describe('project container persistence and asset portability', () => {
  it('round-trips an empty project', () => {
    const empty = emptyAssembly()
    const created = '2026-01-15T10:20:30.000Z'
    const bytes = writeProject(empty, modelBytes, created)
    const loaded = readProject(bytes)
    expect(loaded.containerVersion).toBe(1)
    expect(loaded.created).toBe(created)
    expect(loaded.project).toEqual(empty)
    expect(loaded.assets.size).toBe(0)
    expect(solveNetwork(loaded.project).status).toBe('empty')
  })

  it('round-trips a native assembly covering all component definitions and catalog presets', () => {
    let state = editor(emptyAssembly())
    for (const entry of catalog()) {
      state = execute(state, {
        type: 'add',
        definitionId: entry.definitionId,
        presetId: entry.id,
      })
    }
    const bytes = writeProject(state.project, modelBytes)
    const loaded = readProject(bytes)
    expect(loaded.project).toEqual(state.project)
  })

  it.each([
    ['pair', gearboxDemo(), -600, 2, 2],
    ['idler', transmissionDemo('idler'), 600, 2, 2],
    ['compound', transmissionDemo('compound'), 200, 6, 6],
  ] as const)(
    'round-trips %s transmission and recalculates deterministic results',
    (_, project, expectedRpm, expectedRatio, expectedTorque) => {
      const before = solveNetwork(project)
      const bytes = writeProject(project, modelBytes)
      const loaded = readProject(bytes)
      const after = solveNetwork(loaded.project)
      expect(loaded.project).toEqual(project)
      expect(after.status).toBe('solved')
      expect(after.result?.outputRpm).toBeCloseTo(expectedRpm, 6)
      expect(after.result?.ratio).toBeCloseTo(expectedRatio, 6)
      expect(after.result?.outputTorqueNm).toBeCloseTo(expectedTorque, 6)
      expect(after).toEqual(before)
    },
  )

  it('preserves imported models, shared references, independent poses, alignments and original GLB bytes', async () => {
    const originalGlb = fixture() as Uint8Array
    const asset = await loadModel('BronzeClevis.glb', originalGlb)
    let state = execute(editor(emptyAssembly()), { type: 'importAsset', asset })
    const firstId = state.selection!
    state = execute(state, {
      type: 'pose',
      id: firstId,
      pose: { position: [10, -20, 30], rotation: [15, 0, 45] },
    })
    state = execute(state, {
      type: 'alignment',
      id: firstId,
      alignment: { scale: 1.25, offsetMm: [1, 2, 3], rotation: [0, 90, 0] },
    })
    state = execute(state, { type: 'duplicate', id: firstId })
    const secondId = state.selection!
    state = execute(state, {
      type: 'pose',
      id: secondId,
      pose: { position: [-50, 40, 0], rotation: [0, 0, 180] },
    })
    state = execute(state, { type: 'visibility', id: secondId })

    const bytes = writeProject(state.project, modelBytes)
    retainModels()
    expect(sessionModel(asset.assetId)).toBeUndefined()

    const loaded = readProject(bytes)
    await restoreModels(loaded.project.assets, loaded.assets)

    expect(loaded.project.assets).toHaveLength(1)
    expect(loaded.project.instances.map((i) => i.visualAssetId)).toEqual([
      asset.assetId,
      asset.assetId,
    ])
    expect(loaded.project.instances[0].pose).toEqual({
      position: [10, -20, 30],
      rotation: [15, 0, 45],
    })
    expect(loaded.project.instances[1].pose).toEqual({
      position: [-50, 40, 0],
      rotation: [0, 0, 180],
    })
    expect(loaded.project.instances[0].visible).toBe(true)
    expect(loaded.project.instances[1].visible).toBe(false)
    expect(loaded.project.instances[0].visualAlignment).toEqual({
      scale: 1.25,
      offsetMm: [1, 2, 3],
      rotation: [0, 90, 0],
    })
    expect(Buffer.from(modelBytes(asset.assetId)!).equals(Buffer.from(originalGlb))).toBe(true)
  })

  it('prevents duplicate metre-to-millimetre and Y-up-to-Z-up conversion across save/reopen cycles', async () => {
    const glb = fixture((d: { nodes: { translation?: number[] }[] }) => {
      d.nodes[0].translation = [0, 1, 0]
    }) as Uint8Array
    const asset = await loadModel('Translated.glb', glb)
    const state = execute(editor(emptyAssembly()), { type: 'importAsset', asset })
    const bytes = writeProject(state.project, modelBytes)

    retainModels()
    const loaded = readProject(bytes)
    await restoreModels(loaded.project.assets, loaded.assets)

    const restored = sessionModel(asset.assetId)!
    const bounds = new THREE.Box3().setFromObject(restored.template, true)
    expect(bounds.min.z).toBeCloseTo(1000, 4)
    expect(bounds.max.z).toBeCloseTo(1028, 4)
    expect(Buffer.from(restored.bytes).equals(Buffer.from(glb))).toBe(true)

    // Second save/reopen cycle still keeps exact dimensions and bytes.
    const bytes2 = writeProject(loaded.project, modelBytes)
    retainModels()
    const loaded2 = readProject(bytes2)
    await restoreModels(loaded2.project.assets, loaded2.assets)
    const bounds2 = new THREE.Box3().setFromObject(sessionModel(asset.assetId)!.template, true)
    expect(bounds2.min.z).toBeCloseTo(1000, 4)
    expect(bounds2.max.z).toBeCloseTo(1028, 4)
  })

  it('completes the compound gearbox acceptance workflow including portability after moving the file', async () => {
    const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'blueprint-portability-'))
    const externalGlbPath = path.join(tmpDir, 'source-clevis.glb')
    const savedPath = path.join(tmpDir, 'compound-original.blueprint')
    const movedPath = path.join(tmpDir, 'moved', 'compound-portable.blueprint')
    try {
      const glbBytes = fixture() as Uint8Array
      writeFileSync(externalGlbPath, glbBytes)
      const loadedFixture = readFileSync(externalGlbPath)
      const asset = await loadModel('source-clevis.glb', loadedFixture)

      let state = editor(transmissionDemo('compound'))
      const wheel = state.project.instances.find((i) => i.id === 'wheel')!
      state = execute(state, { type: 'importAsset', asset, appearanceFor: wheel.id })
      state = execute(state, {
        type: 'alignment',
        id: wheel.id,
        alignment: { scale: 0.75, offsetMm: [2, -1, 4], rotation: [0, 0, 15] },
      })

      const projectBefore = state.project
      const serialized = writeProject(projectBefore, modelBytes)
      writeFileSync(savedPath, serialized)

      // Move saved project and delete the original external GLB source.
      rmSync(externalGlbPath)
      mkdtempSync(path.join(tmpDir, 'moved-placeholder'))
      const movedDir = path.dirname(movedPath)
      await import('node:fs/promises').then((fs) => fs.mkdir(movedDir, { recursive: true }))
      renameSync(savedPath, movedPath)
      retainModels()

      const reopenedBytes = readFileSync(movedPath)
      const container = readProject(reopenedBytes)
      await restoreModels(container.project.assets, container.assets)

      expect(container.project.id).toBe(projectBefore.id)
      expect(container.project.instances.map((i) => i.id)).toEqual(
        projectBefore.instances.map((i) => i.id),
      )
      expect(container.project.assets[0].assetId).toBe(asset.assetId)
      expect(Buffer.from(modelBytes(asset.assetId)!).equals(Buffer.from(glbBytes))).toBe(true)
      const restoredWheel = container.project.instances.find((i) => i.id === 'wheel')!
      expect(restoredWheel.visualAssetId).toBe(asset.assetId)
      expect(restoredWheel.visualAlignment).toEqual({
        scale: 0.75,
        offsetMm: [2, -1, 4],
        rotation: [0, 0, 15],
      })
      expect(container.project.connections).toEqual(projectBefore.connections)

      const analysis = solveNetwork(container.project)
      expect(analysis.status).toBe('solved')
      expect(analysis.stages).toHaveLength(2)
      expect(analysis.stages[0].outputRpm).toBeCloseTo(-600, 6)
      expect(analysis.result?.outputRpm).toBeCloseTo(200, 6)
      expect(analysis.result?.ratio).toBeCloseTo(6, 6)
      expect(analysis.result?.outputTorqueNm).toBeCloseTo(6, 6)
      expect(analysis.result?.inputPowerW).toBeCloseTo(125.663706, 5)
      expect(analysis.result?.outputPowerW).toBeCloseTo(125.663706, 5)
    } finally {
      rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  it('migrates v2 projects stored in containers cleanly to v3', () => {
    const demo = gearboxDemo()
    const { assets: _assets, ...v2 } = { ...demo, version: 2 }
    const bytes = buildRawContainer({
      created: '2026-01-01T00:00:00.000Z',
      saved: '2026-01-01T00:00:00.000Z',
      project: v2,
    })
    const loaded = readProject(bytes)
    expect(loaded.project.version).toBe(3)
    expect(loaded.project.assets).toEqual([])
    expect(loaded.project.instances).toEqual(demo.instances)
    expect(solveNetwork(loaded.project).result?.outputRpm).toBeCloseTo(-600, 6)
  })

  it('preserves active assets and models when restoring a failed project load', async () => {
    const activeGlb = fixture() as Uint8Array
    const activeAsset = await loadModel('Active.glb', activeGlb)
    expect(sessionModel(activeAsset.assetId)).toBeDefined()

    const badAssetRecord = { ...activeAsset, assetId: crypto.randomUUID() }
    badAssetRecord.relativePath = 'assets/' + badAssetRecord.assetId + '.glb'
    const missingMap = new Map<string, Uint8Array>()
    await expect(restoreModels([badAssetRecord], missingMap)).rejects.toThrow('Missing')
    expect(sessionModel(activeAsset.assetId)).toBeDefined()

    const mismatchedRecord = { ...badAssetRecord, sizeMm: [999, 999, 999] as [number, number, number] }
    const wrongSizeMap = new Map([[mismatchedRecord.assetId, activeGlb]])
    await expect(stageModels([mismatchedRecord], wrongSizeMap)).rejects.toThrow('dimensions')
    expect(sessionModel(activeAsset.assetId)).toBeDefined()
  })

  it('rejects malformed containers, unsupported versions, unsafe structures and resource overages', async () => {
    const valid = gearboxDemo()
    const ts = '2026-01-01T00:00:00.000Z'

    // Wrong magic & wrong container version
    const wrongMagic = writeProject(valid, modelBytes, ts)
    wrongMagic[0] = 0
    expect(() => readProject(wrongMagic)).toThrow('Blueprint project')
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: valid }, [], 2)),
    ).toThrow('Unsupported project container version')

    // Trailing data
    const withTrailing = new Uint8Array(writeProject(valid, modelBytes, ts).byteLength + 4)
    withTrailing.set(writeProject(valid, modelBytes, ts), 0)
    expect(() => readProject(withTrailing)).toThrow('trailing')

    // Invalid timestamp
    expect(() =>
      readProject(buildRawContainer({ created: 'not-a-date', saved: ts, project: valid })),
    ).toThrow('timestamp')

    // Unsupported schema version
    expect(() =>
      readProject(
        buildRawContainer({ created: ts, saved: ts, project: { ...valid, version: 99 } }),
      ),
    ).toThrow()

    // Non-finite parameters rejected on write
    const badPose = structuredClone(valid)
    badPose.instances[0].pose.position[0] = Number.NaN
    expect(() => writeProject(badPose, modelBytes, ts)).toThrow()

    // Prototype pollution key in manifest
    const pollutedJson = `{"created":"${ts}","saved":"${ts}","project":${JSON.stringify(valid)},"__proto__":{"polluted":true}}`
    const pollutedBytes = new TextEncoder().encode(pollutedJson)
    const pollutedContainer = new Uint8Array(16 + pollutedBytes.byteLength)
    pollutedContainer.set(new TextEncoder().encode('BLUPROJ\0'), 0)
    new DataView(pollutedContainer.buffer).setUint32(8, 1, true)
    new DataView(pollutedContainer.buffer).setUint32(12, pollutedBytes.byteLength, true)
    pollutedContainer.set(pollutedBytes, 16)
    expect(() => readProject(pollutedContainer)).toThrow('Unsupported manifest key')

    // Traversal / noncanonical asset path
    const glb = fixture() as Uint8Array
    const asset = await loadModel('Part.glb', glb)
    const state = execute(editor(emptyAssembly()), { type: 'importAsset', asset })
    const badPathProject = structuredClone(state.project)
    badPathProject.assets[0].relativePath = '../escape.glb'
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: badPathProject }, [glb])),
    ).toThrow('Invalid canonical asset path')

    // Truncated embedded GLB / metadata mismatch
    const saved = writeProject(state.project, modelBytes, ts)
    expect(() => readProject(saved.subarray(0, saved.byteLength - 10))).toThrow(
      'Missing or oversized embedded model',
    )
    const badCountsProject = structuredClone(state.project)
    badCountsProject.assets[0].triangles = 999
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: badCountsProject }, [glb])),
    ).toThrow('metadata mismatch')

    // Missing bytes during write
    expect(() => writeProject(state.project, () => undefined, ts)).toThrow('Missing original GLB')

    // Excess file size limit
    expect(() => readProject(new Uint8Array(maxFileBytes + 1))).toThrow('Invalid project file size')

    // Excess asset count / instance count / asset budget checks
    const tooManyInstances = {
      ...valid,
      instances: Array.from({ length: maxInstances + 1 }, (_, i) => ({
        ...library.create('plate.v1', 'P' + i),
      })),
    }
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: tooManyInstances })),
    ).toThrow('limits')

    const tooManyConnections = {
      ...valid,
      connections: Array.from({ length: maxConnections + 1 }, (_, i) => ({
        ...valid.connections[0],
        id: 'c-' + i,
      })),
    }
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: tooManyConnections })),
    ).toThrow('limits')

    const tooManyAssets = {
      ...valid,
      assets: Array.from({ length: maxAssets + 1 }, () => asset),
    }
    expect(() =>
      readProject(buildRawContainer({ created: ts, saved: ts, project: tooManyAssets })),
    ).toThrow('limits')

    const overAssetBytesProject = structuredClone(state.project)
    overAssetBytesProject.assets[0].byteLength = maxAssetsBytes + 1
    expect(() => writeProject(overAssetBytesProject, modelBytes, ts)).toThrow('64 MiB')
  })

  it('keeps ordinary undo/redo intact without leaving stale references', () => {
    const start = editor(gearboxDemo())
    const renamed = execute(start, { type: 'projectName', name: 'Edited name' })
    expect(undo(renamed).project.name).toBe('Spur transmission')
    expect(redo(undo(renamed)).project.name).toBe('Edited name')
  })

  it('preserves embedded textured GLB bytes and pixel budgets byte-for-byte in containers', () => {
    const texturedGlb = fixture(undefined, true) as Uint8Array
    const assetId = crypto.randomUUID().toLowerCase()
    const base = transmissionDemo('compound')
    const wheel = base.instances.find((i) => i.id === 'wheel')!
    wheel.visualAssetId = assetId
    base.assets.push({
      assetId,
      kind: 'glb',
      relativePath: 'assets/' + assetId + '.glb',
      name: 'TexturedClevis.glb',
      byteLength: texturedGlb.byteLength,
      triangles: 36,
      meshes: 1,
      sizeMm: [50, 30, 28],
    })
    const bytes = writeProject(base, (id) => (id === assetId ? texturedGlb : undefined))
    const loaded = readProject(bytes)
    expect(Buffer.from(loaded.assets.get(assetId)!).equals(Buffer.from(texturedGlb))).toBe(true)
    expect(loaded.project.assets[0]).toEqual(base.assets[0])
  })
})
