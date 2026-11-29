import { parseAssembly } from './assembly'
import { validateGlb } from '../core/assets/validateGlb'
import type { EngineeringProject } from '../core/schemas/assembly'

const MiB = 1024 * 1024
const header = 16
export const containerVersion = 1
export const maxManifestBytes = 4 * MiB
export const maxAssetsBytes = 64 * MiB
export const maxFileBytes = header + maxManifestBytes + maxAssetsBytes
export const maxInstances = 2000
export const maxConnections = 4000
export const maxAssets = 128
export const maxProjectTriangles = 1_000_000
export const maxProjectPixels = 32_000_000

const magic = 'BLUPROJ\0'
const isoTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/
const utf8 = new TextEncoder()

function check(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}

function checkSafeObjectTree(root: unknown) {
  const stack: unknown[] = [root]
  while (stack.length) {
    const value = stack.pop()
    if (!value || typeof value !== 'object') continue
    if (Array.isArray(value)) {
      for (const item of value) stack.push(item)
      continue
    }
    for (const key of Object.getOwnPropertyNames(value)) {
      check(
        key !== '__proto__' && key !== 'constructor' && key !== 'prototype',
        'Unsupported manifest key.',
      )
      stack.push((value as Record<string, unknown>)[key])
    }
  }
}

function checkTimestamp(value: unknown, message: string): asserts value is string {
  check(
    typeof value === 'string' && isoTimestamp.test(value) && Number.isFinite(Date.parse(value)),
    message,
  )
}

export interface ProjectContainer {
  containerVersion: typeof containerVersion
  project: EngineeringProject
  assets: Map<string, Uint8Array>
  created: string
  saved: string
}

export function readProject(bytes: Uint8Array): ProjectContainer {
  check(
    bytes instanceof Uint8Array && bytes.byteLength >= header && bytes.byteLength <= maxFileBytes,
    'Invalid project file size.',
  )
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  check(
    new TextDecoder().decode(bytes.subarray(0, 8)) === magic,
    'Expected a Blueprint project.',
  )
  check(view.getUint32(8, true) === containerVersion, 'Unsupported project container version.')
  const length = view.getUint32(12, true)
  check(
    length > 0 && length <= maxManifestBytes && length + header <= bytes.byteLength,
    'Invalid manifest length.',
  )
  let parsed: unknown
  try {
    parsed = JSON.parse(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(header, header + length)),
    )
  } catch {
    throw Error('Invalid project manifest JSON.')
  }
  check(parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'Invalid project manifest.')
  checkSafeObjectTree(parsed)
  const manifest = parsed as Record<string, unknown>
  checkTimestamp(manifest.created, 'Invalid project timestamp.')
  checkTimestamp(manifest.saved, 'Invalid project timestamp.')
  const raw = manifest.project
  check(
    raw &&
      typeof raw === 'object' &&
      !Array.isArray(raw) &&
      Array.isArray((raw as Record<string, unknown>).instances) &&
      (raw as Record<string, unknown[]>).instances.length <= maxInstances &&
      Array.isArray((raw as Record<string, unknown>).connections) &&
      (raw as Record<string, unknown[]>).connections.length <= maxConnections &&
      ((raw as Record<string, unknown>).assets === undefined ||
        (Array.isArray((raw as Record<string, unknown>).assets) &&
          (raw as Record<string, unknown[]>).assets.length <= maxAssets)),
    'Project exceeds assembly limits.',
  )
  const project = parseAssembly(raw)
  const assets = new Map<string, Uint8Array>()
  let offset = header + length
  let triangles = 0
  let pixels = 0
  let total = 0
  for (const record of project.assets) {
    const next = offset + record.byteLength
    total += record.byteLength
    check(next <= bytes.byteLength && total <= maxAssetsBytes, 'Missing or oversized embedded model.')
    const data = new Uint8Array(bytes.subarray(offset, next))
    const stats = validateGlb(data)
    triangles += stats.triangles
    pixels += stats.pixels
    check(
      stats.triangles === record.triangles && stats.meshes === record.meshes,
      'Model metadata mismatch: ' + record.name,
    )
    check(
      triangles <= maxProjectTriangles && pixels <= maxProjectPixels,
      'Decoded project asset budget exceeded.',
    )
    assets.set(record.assetId, data)
    offset = next
  }
  check(offset === bytes.byteLength, 'Unexpected trailing project data.')
  return {
    containerVersion,
    project,
    assets,
    created: manifest.created,
    saved: manifest.saved,
  }
}

export function writeProject(
  project: EngineeringProject,
  assetBytes: (id: string) => Uint8Array | undefined,
  created = new Date().toISOString(),
): Uint8Array {
  checkTimestamp(created, 'Invalid project timestamp.')
  const validated = parseAssembly(project)
  check(
    validated.instances.length <= maxInstances &&
      validated.connections.length <= maxConnections &&
      validated.assets.length <= maxAssets,
    'Project exceeds assembly limits.',
  )
  const manifest = utf8.encode(
    JSON.stringify({
      created,
      saved: new Date().toISOString(),
      project: validated,
    }),
  )
  check(manifest.byteLength <= maxManifestBytes, 'Project manifest exceeds size limit.')
  const assetsTotal = validated.assets.reduce((sum, a) => sum + a.byteLength, 0)
  check(assetsTotal <= maxAssetsBytes, 'Embedded models exceed 64 MiB limit.')
  const size = header + manifest.byteLength + assetsTotal
  check(Number.isSafeInteger(size) && size <= maxFileBytes, 'Project size limit exceeded.')
  const output = new Uint8Array(size)
  const view = new DataView(output.buffer)
  output.set(utf8.encode(magic), 0)
  view.setUint32(8, containerVersion, true)
  view.setUint32(12, manifest.byteLength, true)
  output.set(manifest, header)
  let pos = header + manifest.byteLength
  for (const record of validated.assets) {
    const data = assetBytes(record.assetId)
    check(
      data instanceof Uint8Array && data.byteLength === record.byteLength,
      'Missing original GLB: ' + record.name,
    )
    output.set(data, pos)
    pos += data.byteLength
  }
  readProject(output)
  return output
}
