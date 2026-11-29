// Original Y-up bracket made of three cuboids. Source coordinates are metres.
const { deflateSync } = require('node:zlib')
function tinyPng() {
  function chunk(name, bytes) {
    const data = Buffer.concat([Buffer.from(name), bytes]),
      result = Buffer.alloc(data.length + 8)
    result.writeUInt32BE(bytes.length)
    data.copy(result, 4)
    let crc = -1
    for (const b of data) {
      crc ^= b
      for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0)
    }
    result.writeUInt32BE(~crc >>> 0, result.length - 4)
    return result
  }
  const head = Buffer.alloc(13)
  head.writeUInt32BE(1)
  head.writeUInt32BE(1, 4)
  head[8] = 8
  head[9] = 2
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from([0, 255, 250, 240]))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
module.exports = function fixture(edit = () => {}, texture = false) {
  const points = []
  const box = (x, y, z, w, h, d) => {
    const verts = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ]
    for (const n of [
      0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 4, 7, 0, 7, 3, 1, 2, 6, 1, 6, 5, 3, 7, 6, 3, 6, 2, 0,
      1, 5, 0, 5, 4,
    ]) {
      const [a, b, c] = verts[n]
      points.push(x + a * w, y + b * h, z + c * d)
    }
  }
  box(-0.025, 0, -0.015, 0.05, 0.006, 0.03)
  box(-0.025, 0.006, -0.015, 0.006, 0.022, 0.03)
  box(0.019, 0.006, -0.015, 0.006, 0.022, 0.03)
  const vertices = Buffer.from(new Float32Array(points).buffer),
    uv = Buffer.alloc((points.length / 3) * 8),
    png = tinyPng()
  const binary = texture ? Buffer.concat([vertices, uv, png]) : vertices
  const doc = {
    asset: { version: '2.0' },
    scenes: [{ nodes: [0] }],
    scene: 0,
    nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
    materials: [
      {
        pbrMetallicRoughness: {
          baseColorFactor: [0.73, 0.31, 0.065, 1],
          roughnessFactor: 0.55,
          metallicFactor: 0.15,
        },
      },
    ],
    buffers: [{ byteLength: binary.length }],
    bufferViews: [{ buffer: 0, byteLength: vertices.length }],
    accessors: [
      {
        bufferView: 0,
        componentType: 5126,
        count: points.length / 3,
        type: 'VEC3',
        min: [-0.025, 0, -0.015],
        max: [0.025, 0.028, 0.015],
      },
    ],
  }
  if (texture) {
    doc.bufferViews.push(
      { buffer: 0, byteOffset: vertices.length, byteLength: uv.length },
      { buffer: 0, byteOffset: vertices.length + uv.length, byteLength: png.length },
    )
    doc.accessors.push({
      bufferView: 1,
      componentType: 5126,
      count: points.length / 3,
      type: 'VEC2',
    })
    doc.meshes[0].primitives[0].attributes.TEXCOORD_0 = 1
    doc.images = [{ mimeType: 'image/png', bufferView: 2 }]
    doc.textures = [{ source: 0 }]
    doc.materials[0].pbrMetallicRoughness.baseColorTexture = { index: 0 }
  }
  edit(doc)
  const json = Buffer.from(JSON.stringify(doc)),
    j = (json.length + 3) & ~3,
    b = (binary.length + 3) & ~3
  const file = Buffer.alloc(28 + j + b)
  file.writeUInt32LE(0x46546c67)
  file.writeUInt32LE(2, 4)
  file.writeUInt32LE(file.length, 8)
  file.writeUInt32LE(j, 12)
  file.writeUInt32LE(0x4e4f534a, 16)
  file.fill(32, 20, 20 + j)
  json.copy(file, 20)
  file.writeUInt32LE(b, 20 + j)
  file.writeUInt32LE(0x004e4942, 24 + j)
  binary.copy(file, 28 + j)
  return file
}
