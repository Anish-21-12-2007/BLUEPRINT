import * as T from 'three'
import { library } from '../../core/components/registry'
import type { Instance } from '../../core/schemas/assembly'
import { buildGeometry } from './geometry'

const SVG_SIZE = 36
const PADDING = 4
const FEATURE_COS_THRESHOLD = 0.89 // ~27 deg dihedral angle

// Isometric view basis (Z-up) showing both radial/face profile and axial depth.
const VIEW_DIR = normalize([0.62, -0.68, 0.42])
const RIGHT = normalize(cross([0, 0, 1], VIEW_DIR))
const UP = normalize(cross(VIEW_DIR, RIGHT))

const thumbnailCache = new Map<string, string>()
const MAX_CACHE_ENTRIES = 256

function cross(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize(v: readonly [number, number, number]): [number, number, number] {
  const len = Math.hypot(v[0], v[1], v[2]) || 1
  return [v[0] / len, v[1] / len, v[2] / len]
}

function stableCacheKey(definitionId: string, merged: Record<string, number>): string {
  const keys = Object.keys(merged).sort()
  return definitionId + ':' + keys.map((k) => `${k}=${merged[k]}`).join(',')
}

interface EdgeRecord {
  a: number
  b: number
  nx: number
  ny: number
  nz: number
  dot: number
  count: number
  feature: boolean
  front: boolean
}

function projectGeometryToSvg(geometry: T.BufferGeometry): string {
  const pos = geometry.getAttribute('position')
  if (!pos || pos.count === 0) {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_SIZE} ${SVG_SIZE}" width="${SVG_SIZE}" height="${SVG_SIZE}" fill="none" aria-hidden="true"><rect x="0.5" y="0.5" width="${SVG_SIZE - 1}" height="${SVG_SIZE - 1}" rx="4" fill="#171d24" stroke="#2d3744" /><circle cx="18" cy="18" r="6" stroke="#9bc4ea" stroke-width="1.1" /></svg>`
  }

  geometry.computeBoundingBox()
  const box = geometry.boundingBox
  const span = box
    ? Math.max(
        box.max.x - box.min.x,
        box.max.y - box.min.y,
        box.max.z - box.min.z,
        1e-3,
      )
    : 10
  const invQuant = 1 / (span * 1e-4)

  const count = pos.count
  const u = new Float64Array(count)
  const v = new Float64Array(count)
  const qKeys = new Array<string>(count)
  let minU = Infinity,
    maxU = -Infinity,
    minV = Infinity,
    maxV = -Infinity

  for (let i = 0; i < count; i++) {
    const x = pos.getX(i)
    const y = pos.getY(i)
    const z = pos.getZ(i)
    const pu = x * RIGHT[0] + y * RIGHT[1] + z * RIGHT[2]
    const pv = -(x * UP[0] + y * UP[1] + z * UP[2])
    u[i] = pu
    v[i] = pv
    if (pu < minU) minU = pu
    if (pu > maxU) maxU = pu
    if (pv < minV) minV = pv
    if (pv > maxV) maxV = pv
    qKeys[i] = `${Math.round(x * invQuant)},${Math.round(y * invQuant)},${Math.round(z * invQuant)}`
  }

  const index = geometry.getIndex()
  const triCount = index ? Math.floor(index.count / 3) : Math.floor(count / 3)
  const edges = new Map<string, EdgeRecord>()

  const addEdge = (
    ia: number,
    ib: number,
    nx: number,
    ny: number,
    nz: number,
    dot: number,
  ) => {
    const ka = qKeys[ia]
    const kb = qKeys[ib]
    if (ka === kb) return
    const key = ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
    const existing = edges.get(key)
    if (!existing) {
      edges.set(key, {
        a: ia,
        b: ib,
        nx,
        ny,
        nz,
        dot,
        count: 1,
        feature: false,
        front: dot > 0,
      })
      return
    }
    existing.count += 1
    const cosAngle = existing.nx * nx + existing.ny * ny + existing.nz * nz
    if (cosAngle < FEATURE_COS_THRESHOLD) {
      existing.feature = true
    }
    if ((existing.dot > 0) !== (dot > 0)) {
      // Silhouette boundary between front-facing and back-facing faces.
      existing.feature = true
      existing.front = true
    } else if (dot > 0) {
      existing.front = true
    }
  }

  for (let t = 0; t < triCount; t++) {
    const i0 = index ? index.getX(t * 3) : t * 3
    const i1 = index ? index.getX(t * 3 + 1) : t * 3 + 1
    const i2 = index ? index.getX(t * 3 + 2) : t * 3 + 2

    const x0 = pos.getX(i0),
      y0 = pos.getY(i0),
      z0 = pos.getZ(i0)
    const ax = pos.getX(i1) - x0,
      ay = pos.getY(i1) - y0,
      az = pos.getZ(i1) - z0
    const bx = pos.getX(i2) - x0,
      by = pos.getY(i2) - y0,
      bz = pos.getZ(i2) - z0

    const cx = ay * bz - az * by
    const cy = az * bx - ax * bz
    const cz = ax * by - ay * bx
    const nLen = Math.hypot(cx, cy, cz)
    if (nLen < 1e-10) continue

    const nx = cx / nLen
    const ny = cy / nLen
    const nz = cz / nLen
    const dot = nx * VIEW_DIR[0] + ny * VIEW_DIR[1] + nz * VIEW_DIR[2]

    addEdge(i0, i1, nx, ny, nz, dot)
    addEdge(i1, i2, nx, ny, nz, dot)
    addEdge(i2, i0, nx, ny, nz, dot)
  }

  const drawSpan = SVG_SIZE - PADDING * 2
  const projSpan = Math.max(maxU - minU, maxV - minV, 1e-6)
  const scale = drawSpan / projSpan
  const ox = SVG_SIZE / 2 - ((minU + maxU) / 2) * scale
  const oy = SVG_SIZE / 2 - ((minV + maxV) / 2) * scale

  const backSegs: string[] = []
  const frontSegs: string[] = []
  const seenSegs = new Set<string>()

  for (const e of edges.values()) {
    if (e.count > 1 && !e.feature) continue
    const x1 = u[e.a] * scale + ox
    const y1 = v[e.a] * scale + oy
    const x2 = u[e.b] * scale + ox
    const y2 = v[e.b] * scale + oy
    if (Math.hypot(x2 - x1, y2 - y1) < 0.35) continue

    const sx1 = x1.toFixed(1)
    const sy1 = y1.toFixed(1)
    const sx2 = x2.toFixed(1)
    const sy2 = y2.toFixed(1)
    const p1 = `${sx1},${sy1}`
    const p2 = `${sx2},${sy2}`
    const segKey = p1 < p2 ? `${p1}>${p2}` : `${p2}>${p1}`
    if (seenSegs.has(segKey)) continue
    seenSegs.add(segKey)

    const cmd = `M${p1}L${p2}`
    if (e.front) frontSegs.push(cmd)
    else backSegs.push(cmd)
  }

  const backPath = backSegs.length
    ? `<path d="${backSegs.join('')}" stroke="#506c88" stroke-width="0.8" stroke-linecap="round" opacity="0.55" />`
    : ''
  const frontPath = frontSegs.length
    ? `<path d="${frontSegs.join('')}" stroke="#9bc4ea" stroke-width="1.05" stroke-linecap="round" />`
    : ''
  const fallback =
    !backPath && !frontPath
      ? '<circle cx="18" cy="18" r="6" stroke="#9bc4ea" stroke-width="1.1" />'
      : ''

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${SVG_SIZE} ${SVG_SIZE}" width="${SVG_SIZE}" height="${SVG_SIZE}" fill="none" aria-hidden="true"><rect x="0.5" y="0.5" width="${SVG_SIZE - 1}" height="${SVG_SIZE - 1}" rx="4" fill="#171d24" stroke="#2d3744" />${backPath}${frontPath}${fallback}</svg>`
}

/**
 * Generates and caches a compact 36x36 isometric wireframe/silhouette SVG thumbnail
 * from the component's procedural BufferGeometry without creating any WebGL context.
 */
export function componentThumbnailSvg(
  definitionId: string,
  properties?: Record<string, number>,
): string {
  const def = library.get(definitionId)
  const merged: Record<string, number> = { ...def.defaults, ...(properties ?? {}) }
  const key = stableCacheKey(definitionId, merged)
  const cached = thumbnailCache.get(key)
  if (cached) return cached

  const instance: Instance = {
    id: 'thumbnail',
    name: def.name,
    definitionId,
    visible: true,
    properties: merged,
    pose: { position: [0, 0, 0], rotation: [0, 0, 0] },
  }

  const geometry = buildGeometry(instance)
  let svg: string
  try {
    svg = projectGeometryToSvg(geometry)
  } finally {
    geometry.dispose()
  }

  if (thumbnailCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = thumbnailCache.keys().next().value
    if (oldest !== undefined) thumbnailCache.delete(oldest)
  }
  thumbnailCache.set(key, svg)
  return svg
}

/** Encodes a cached component thumbnail SVG as an inline data URI. */
export function componentThumbnailDataUri(
  definitionId: string,
  properties?: Record<string, number>,
): string {
  return 'data:image/svg+xml;utf8,' + encodeURIComponent(componentThumbnailSvg(definitionId, properties))
}

/** Clears the in-memory thumbnail SVG cache. */
export function clearThumbnailCache(): void {
  thumbnailCache.clear()
}
