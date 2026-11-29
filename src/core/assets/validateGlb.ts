// Check the bounded static subset before handing bytes to a scene loader.
export const maxGlbBytes = 16 * 1024 * 1024
const maxTriangles = 250000
function requireValue(ok: unknown, message: string): asserts ok {
  if (!ok) throw Error(message)
}
type Row = Record<string, unknown>
function row(value: unknown): Row {
  requireValue(value && typeof value === 'object' && !Array.isArray(value), 'Invalid GLB object.')
  return value as Row
}
function list(value: unknown, max: number): unknown[] {
  requireValue(Array.isArray(value) && value.length <= max, 'Missing or oversized GLB array.')
  return value
}
function integer(value: unknown, max: number, min = 0): number {
  requireValue(
    typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max,
    'Invalid GLB index, length or offset.',
  )
  return value
}
function vector(value: unknown, length: number) {
  const values = list(value, length)
  requireValue(
    values.length === length && values.every((n) => typeof n === 'number' && Number.isFinite(n)),
    'Invalid node or material vector.',
  )
}
// Read dimensions before the renderer allocates decoded image storage.
function imagePixels(data: Uint8Array, mime: unknown) {
  const v = new DataView(data.buffer, data.byteOffset, data.byteLength)
  let w = 0,
    h = 0
  if (mime === 'image/png') {
    requireValue(
      data.length >= 33 &&
        v.getUint32(0) === 0x89504e47 &&
        v.getUint32(4) === 0x0d0a1a0a &&
        v.getUint32(8) === 13 &&
        v.getUint32(12) === 0x49484452,
      'Invalid embedded PNG.',
    )
    w = v.getUint32(16)
    h = v.getUint32(20)
    for (let i = 8; i + 12 <= data.length; ) {
      const len = v.getUint32(i)
      requireValue(
        i + 12 + len <= data.length && v.getUint32(i + 4) !== 0x6163544c,
        'Invalid or animated PNG. Export a static texture.',
      )
      i += 12 + len
    }
  } else if (mime === 'image/jpeg') {
    requireValue(data.length >= 4 && v.getUint16(0) === 0xffd8, 'Invalid embedded JPEG.')
    for (let i = 2; i + 4 <= data.length; ) {
      requireValue(data[i] === 255, 'Invalid JPEG marker.')
      while (data[i] === 255) i++
      const marker = data[i++]
      if (marker === 0xda || marker === 0xd9) break
      const length = v.getUint16(i)
      requireValue(length >= 2 && i + length <= data.length, 'Invalid JPEG segment.')
      if ([0xc0, 0xc1, 0xc2].includes(marker)) {
        requireValue(length >= 8, 'Incomplete JPEG frame.')
        h = v.getUint16(i + 3)
        w = v.getUint16(i + 5)
        break
      }
      i += length
    }
  } else throw Error('Use embedded PNG or JPEG textures.')
  requireValue(w > 0 && h > 0 && w <= 4096 && h <= 4096, 'Textures must be 1–4096 pixels per side.')
  return w * h
}
export function validateGlb(bytes: Uint8Array) {
  requireValue(
    bytes.byteLength <= maxGlbBytes,
    'GLB exceeds 16 MiB. Simplify the model and export again.',
  )
  requireValue(bytes.byteLength >= 48, 'Truncated GLB file.')
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const u32 = (p: number) => view.getUint32(p, true)
  requireValue(
    u32(0) === 0x46546c67 && u32(4) === 2 && u32(8) === bytes.byteLength,
    'Expected a complete glTF 2.0 binary (.glb).',
  )
  const length = u32(12),
    bin = 20 + length
  requireValue(
    length <= 2 * 1024 * 1024 &&
      length % 4 === 0 &&
      bin + 8 <= bytes.length &&
      u32(16) === 0x4e4f534a,
    'Invalid or oversized GLB JSON chunk.',
  )
  requireValue(
    u32(bin + 4) === 0x004e4942 && bin + 8 + u32(bin) === bytes.length && u32(bin) % 4 === 0,
    'Expected exactly one embedded binary chunk.',
  )
  let doc: Row
  try {
    doc = row(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(20, bin))))
  } catch {
    throw Error('Invalid UTF-8 or JSON in GLB header.')
  }
  // Inspect nested objects iteratively, including undeclared extensions and resource references.
  const pending: unknown[] = [doc]
  while (pending.length) {
    const obj = pending.pop()
    if (!obj || typeof obj !== 'object') continue
    for (const [key, value] of Object.entries(obj)) {
      requireValue(
        !['uri', 'url'].includes(key),
        'External or data URIs are unsupported. Export a self-contained GLB.',
      )
      requireValue(
        !['__proto__', 'constructor', 'prototype'].includes(key),
        'Unsupported GLB metadata key.',
      )
      requireValue(
        key !== 'extensions' || !Object.keys(row(value)).length,
        'GLB extensions and compression are unsupported. Export uncompressed core glTF.',
      )
      if (typeof value === 'object') pending.push(value)
    }
  }
  requireValue(row(doc.asset).version === '2.0', 'Expected glTF asset version 2.0.')
  for (const key of ['extensionsUsed', 'extensionsRequired', 'animations', 'skins', 'cameras']) {
    requireValue(
      doc[key] === undefined || list(doc[key], 65536).length === 0,
      'Unsupported ' + key + '. Export static uncompressed mesh geometry.',
    )
  }
  const buffers = list(doc.buffers, 1)
  requireValue(buffers.length === 1, 'Use a single embedded buffer.')
  const binaryLength = integer(row(buffers[0]).byteLength, u32(bin), 1)
  requireValue(u32(bin) - binaryLength < 4, 'Invalid embedded buffer length.')
  const views = list(doc.bufferViews, 4096).map((v) => {
    const b = row(v)
    requireValue(b.buffer === 0, 'Invalid binary buffer reference.')
    const offset = integer(b.byteOffset ?? 0, binaryLength),
      size = integer(b.byteLength, binaryLength - offset, 1)
    const stride = b.byteStride === undefined ? 0 : integer(b.byteStride, 252, 4)
    requireValue(stride % 4 === 0, 'Invalid interleaved vertex stride.')
    return { offset, size, stride }
  })
  requireValue(
    views.reduce((bytes, v) => bytes + v.size, 0) <= 4 * maxGlbBytes,
    'Decoded buffer views exceed the memory budget.',
  )
  const componentWidths: Record<number, number> = {
    5120: 1,
    5121: 1,
    5122: 2,
    5123: 2,
    5125: 4,
    5126: 4,
  }
  const counts: Record<string, number> = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }
  const accessors = list(doc.accessors, 4096).map((value) => {
    const a = row(value),
      v = views[integer(a.bufferView, views.length - 1)]
    requireValue(!a.sparse, 'Sparse accessors are unsupported. Export dense mesh attributes.')
    const type = String(a.type),
      component = integer(a.componentType, 5126),
      width = componentWidths[component],
      elements = counts[type]
    requireValue(width && Number.isInteger(elements), 'Unsupported vertex attribute format.')
    const count = integer(a.count, maxTriangles * 3, 1),
      offset = integer(a.byteOffset ?? 0, v.size)
    const stride = v.stride || width * elements
    requireValue(
      stride >= width * elements &&
        (v.offset + offset) % width === 0 &&
        offset + (count - 1) * stride + width * elements <= v.size,
      'Vertex accessor exceeds its binary view.',
    )
    if (a.min !== undefined) vector(a.min, elements)
    if (a.max !== undefined) vector(a.max, elements)
    return { type, component, count, stride, start: bin + 8 + v.offset + offset, elements }
  })
  const images = list(doc.images ?? [], 32).map((img) => {
    const image = row(img),
      v = views[integer(image.bufferView, views.length - 1)],
      start = bin + 8 + v.offset
    return imagePixels(bytes.subarray(start, start + v.size), image.mimeType)
  })
  const samplers = list(doc.samplers ?? [], 64)
  const textures = list(doc.textures ?? [], 32).map((value) => {
    const t = row(value)
    if (t.sampler !== undefined) integer(t.sampler, samplers.length - 1)
    return images[integer(t.source, images.length - 1)]
  })
  const pixels = textures.reduce((n, x) => n + x, 0)
  requireValue(pixels <= 16000000, 'Embedded textures exceed 16 megapixels combined.')
  const materials = list(doc.materials ?? [], 512)
  for (const value of materials) {
    const m = row(value),
      p = row(m.pbrMetallicRoughness ?? {})
    for (const [k, v] of Object.entries({ ...m, ...p }))
      if (k.endsWith('Texture')) integer(row(v).index, textures.length - 1)
    if (p.baseColorFactor !== undefined) vector(p.baseColorFactor, 4)
    if (m.emissiveFactor !== undefined) vector(m.emissiveFactor, 3)
  }
  let attributeBudget = 0
  const meshes = list(doc.meshes, 512).map((m) => {
    let triangles = 0
    const primitives = list(row(m).primitives, 128)
    for (const value of primitives) {
      const p = row(value)
      requireValue(
        (p.mode ?? 4) === 4 && !p.targets,
        'Use static triangle primitives without morph targets.',
      )
      if (p.material !== undefined) integer(p.material, materials.length - 1)
      const attrs = row(p.attributes),
        pos = accessors[integer(attrs.POSITION, accessors.length - 1)]
      requireValue(
        pos.type === 'VEC3' && pos.component === 5126,
        'Use floating-point VEC3 positions.',
      )
      for (const [name, index] of Object.entries(attrs)) {
        requireValue(
          ['POSITION', 'NORMAL', 'TANGENT', 'TEXCOORD_0', 'TEXCOORD_1', 'COLOR_0'].includes(name),
          'Unsupported mesh attribute ' + name + '.',
        )
        const a = accessors[integer(index, accessors.length - 1)]
        requireValue(a.count === pos.count, 'Mesh attributes have different vertex counts.')
        const sizes: Record<string, number[]> = {
          POSITION: [3],
          NORMAL: [3],
          TANGENT: [4],
          TEXCOORD_0: [2],
          TEXCOORD_1: [2],
          COLOR_0: [3, 4],
        }
        requireValue(sizes[name].includes(a.elements), 'Incorrect attribute size for ' + name + '.')
        attributeBudget += a.count * a.elements
        requireValue(attributeBudget <= 8000000, 'Decoded mesh attribute budget exceeded.')
        if (a.component === 5126)
          for (let i = 0; i < a.count; i++)
            for (let k = 0; k < a.elements; k++)
              requireValue(
                Number.isFinite(view.getFloat32(a.start + i * a.stride + k * 4, true)),
                'Non-finite mesh coordinate or attribute.',
              )
      }
      let count = pos.count
      if (p.indices !== undefined) {
        const a = accessors[integer(p.indices, accessors.length - 1)]
        requireValue(
          a.type === 'SCALAR' &&
            [5121, 5123, 5125].includes(a.component) &&
            a.stride === componentWidths[a.component],
          'Invalid triangle index format.',
        )
        count = a.count
        attributeBudget += count
        requireValue(attributeBudget <= 8000000, 'Decoded index budget exceeded.')
        for (let i = 0; i < count; i++) {
          const address = a.start + i * a.stride
          const index =
            a.component === 5121
              ? view.getUint8(address)
              : a.component === 5123
                ? view.getUint16(address, true)
                : u32(address)
          requireValue(index < pos.count, 'Triangle references a missing vertex.')
        }
      }
      requireValue(count % 3 === 0, 'Triangle count must be a multiple of three vertices.')
      triangles += count / 3
    }
    return { triangles, draws: primitives.length }
  })
  const nodes = list(doc.nodes, 2048).map(row)
  const visited = new Set<number>()
  let triangles = 0,
    meshCount = 0,
    draws = 0
  function visit(index: unknown, depth: number) {
    const id = integer(index, nodes.length - 1),
      n = nodes[id]
    requireValue(depth <= 64 && !visited.has(id), 'Node hierarchy is cyclic, shared or too deep.')
    visited.add(id)
    requireValue(
      n.skin === undefined && n.camera === undefined && n.weights === undefined,
      'Export only static mesh nodes.',
    )
    for (const [key, len] of [
      ['matrix', 16],
      ['translation', 3],
      ['rotation', 4],
      ['scale', 3],
    ] as const)
      if (n[key] !== undefined) vector(n[key], len)
    if (n.mesh !== undefined) {
      const mesh = meshes[integer(n.mesh, meshes.length - 1)]
      triangles += mesh.triangles
      draws += mesh.draws
      meshCount++
    }
    for (const child of list(n.children ?? [], 2048)) visit(child, depth + 1)
  }
  const scenes = list(doc.scenes, 1)
  requireValue(scenes.length === 1 && (doc.scene ?? 0) === 0, 'Export one active scene.')
  for (const n of list(row(scenes[0]).nodes, 2048)) visit(n, 0)
  requireValue(visited.size === nodes.length, 'Remove orphan or unreachable nodes before export.')
  requireValue(
    triangles > 0 && triangles <= maxTriangles,
    'Use 1–250,000 triangles across the scene.',
  )
  requireValue(draws <= 2048, 'Reduce the exported mesh primitives to 2048 or fewer draw calls.')
  return { triangles, meshes: meshCount, pixels }
}
