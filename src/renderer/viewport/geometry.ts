import * as T from 'three'
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js'
import { library } from '../../core/components/registry'
import { GearProperties } from '../../core/schemas/model'
import { dimensions } from '../../core/components/spur'
import type { Instance, Vector } from '../../core/schemas/assembly'
import { gearGeometry } from './gear'

type Props = Instance['properties']
type Factory = (p: Props) => T.BufferGeometry
const steel = 0xe0e7ec,
  dark = 0x677988,
  bright = 0xf3f6fa,
  cast = 0x95adba
function paint(g: T.BufferGeometry, color: number) {
  const c = new T.Color(color),
    values = new Float32Array(g.attributes.position.count * 3)
  for (let i = 0; i < values.length; i += 3) {
    values[i] = c.r
    values[i + 1] = c.g
    values[i + 2] = c.b
  }
  return g.setAttribute('color', new T.BufferAttribute(values, 3))
}
function combine(parts: T.BufferGeometry[]) {
  const normalized = parts.map((g) => (g.index ? g.toNonIndexed() : g))
  const mesh = mergeGeometries(normalized)!
  for (const g of new Set([...parts, ...normalized])) g.dispose()
  return mesh
}
// Profiles follow the outside from bottom to top and return along the bore.
function turned(profile: number[][], color = steel, segments = 56) {
  const points = profile.map(([r, z]) => new T.Vector2(r, z))
  return paint(new T.LatheGeometry(points, segments).rotateX(Math.PI / 2), color)
}
function sleeve(inside: number, outside: number, length: number, color = steel) {
  const z = length / 2,
    b = Math.min((outside - inside) * 0.12, length * 0.06, outside * 0.06)
  return turned(
    [
      [inside + b, -z],
      [outside - b, -z],
      [outside, -z + b],
      [outside, z - b],
      [outside - b, z],
      [inside + b, z],
      [inside, z - b],
      [inside, -z + b],
      [inside + b, -z],
    ],
    color,
  )
}
function shaft(p: Props) {
  const r = p.diameterMm / 2,
    z = p.lengthMm / 2,
    b = Math.min(r * 0.12, z * 0.15)
  return turned([
    [0, -z],
    [r - b, -z],
    [r, -z + b],
    [r, z - b],
    [r - b, z],
    [0, z],
  ])
}
function bearing(p: Props) {
  const r = p.diameterMm / 2,
    h = p.boreMm / 2,
    w = r - h,
    l = p.lengthMm
  const pitch = h + w * 0.5,
    ball = Math.min(w * 0.245, l * 0.4)
  const pieces = [sleeve(h, h + w * 0.26, l, bright), sleeve(h + w * 0.74, r, l, steel)]
  const count = Math.min(24, Math.max(8, Math.floor((Math.PI * pitch) / (ball * 1.35))))
  for (let n = 0; n < count; n++) {
    const a = (n * 2 * Math.PI) / count
    pieces.push(
      paint(
        new T.SphereGeometry(ball, 12, 8).translate(pitch * Math.cos(a), pitch * Math.sin(a), 0),
        dark,
      ),
    )
  }
  return combine(pieces)
}
function drive(p: Props) {
  const r = p.diameterMm / 2
  const profile = [
    [0, -4],
    [2.65, -4],
    [2.95, -3.7],
    [2.95, -3.35],
    [2.55, -3.35],
  ]
  for (let i = 0; i < 6; i++) {
    const z = -3.15 + i * 0.63
    profile.push([2.55, z], [3, z + 0.07], [3, z + 0.24], [2.55, z + 0.31])
  }
  profile.push([2.55, 1], [3, 1.1], [3, 1.65], [2.65, 2], [0, 2])
  return turned(
    profile.map(([x, y]) => [x * r, y * r]),
    cast,
  )
}
function outline(w: number, h: number) {
  const s = new T.Shape(),
    r = Math.min(w, h) * 0.065,
    x = w / 2,
    y = h / 2
  s.moveTo(-x + r, -y)
  s.lineTo(x - r, -y)
  s.quadraticCurveTo(x, -y, x, -y + r)
  s.lineTo(x, y - r)
  s.quadraticCurveTo(x, y, x - r, y)
  s.lineTo(-x + r, y)
  s.quadraticCurveTo(-x, y, -x, y - r)
  s.lineTo(-x, -y + r)
  s.quadraticCurveTo(-x, -y, -x + r, -y)
  return s
}
function hole(s: T.Shape, x: number, y: number, r: number) {
  const h = new T.Path()
  h.absarc(x, y, r, 0, 2 * Math.PI, true)
  s.holes.push(h)
}
function extrude(s: T.Shape, depth: number, color: number) {
  return paint(
    new T.ExtrudeGeometry(s, { depth, bevelEnabled: false, curveSegments: 16 }).translate(
      0,
      0,
      -depth / 2,
    ),
    color,
  )
}
function drilledPlate(w: number, l: number, t: number) {
  const s = outline(w, l),
    r = Math.min(w, l) * 0.057
  for (const x of [-1, 1])
    for (const y of [-1, 1]) hole(s, x * (w / 2 - 2.6 * r), y * (l / 2 - 2.6 * r), r)
  return extrude(s, t, cast)
}
function gear(p: Props) {
  const g = GearProperties.parse(p),
    b = g.boreMm / 2
  if (!b) return paint(gearGeometry(g), steel)
  const rim = Math.min((dimensions(g).rootMm / 2 - b) * 0.18, b * 0.15)
  return combine([
    paint(gearGeometry({ ...g, boreMm: 2 * (b + rim) }), steel),
    sleeve(b, b + rim, g.faceWidthMm, bright),
  ])
}
function coupling(p: Props) {
  const r = p.diameterMm / 2,
    h = p.boreMm / 2,
    z = p.lengthMm / 2,
    b = Math.min((r - h) * 0.12, z * 0.08)
  return turned(
    [
      [h, -z],
      [r - b, -z],
      [r, -z + b],
      [r, -z * 0.5],
      [r - b, -z * 0.48],
      [r - b, -z * 0.39],
      [r, -z * 0.37],
      [r, z * 0.37],
      [r - b, z * 0.39],
      [r - b, z * 0.48],
      [r, z * 0.5],
      [r, z - b],
      [r - b, z],
      [h, z],
      [h, -z],
    ],
    steel,
  )
}
function collar(p: Props) {
  const shape = new T.Shape(),
    h = p.boreMm / 2,
    r = p.diameterMm / 2,
    a = 0.06
  shape.absarc(0, 0, r, a, Math.PI * 2 - a, false)
  shape.absarc(0, 0, h, Math.PI * 2 - a, a, true)
  shape.closePath()
  return extrude(shape, p.lengthMm, steel)
}
function housing(p: Props) {
  const { widthMm: w, lengthMm: l, heightMm: h, wallMm: t } = p
  const shape = outline(w, l),
    cut = new T.Path()
  cut.moveTo(-w / 2 + t, -l / 2 + t)
  cut.lineTo(-w / 2 + t, l / 2 - t)
  cut.lineTo(w / 2 - t, l / 2 - t)
  cut.lineTo(w / 2 - t, -l / 2 + t)
  cut.closePath()
  shape.holes.push(cut)
  return combine([
    extrude(outline(w, l), t, cast).translate(0, 0, (t - h) / 2),
    extrude(shape, h - t, cast).translate(0, 0, t / 2),
  ])
}
export const geometryFactories = new Map<string, Factory>([
  ['spur', gear],
  ['shaft', shaft],
  ['bearing', bearing],
  ['coupling', coupling],
  ['drive', drive],
  ['plate', (p) => drilledPlate(p.widthMm, p.lengthMm, p.thicknessMm)],
  ['spacer', (p) => sleeve(p.boreMm / 2, p.diameterMm / 2, p.lengthMm)],
  ['collar', collar],
  [
    'bracket',
    (p) =>
      combine([
        drilledPlate(p.widthMm, p.lengthMm, p.wallMm).translate(0, 0, (p.wallMm - p.heightMm) / 2),
        drilledPlate(p.widthMm, p.heightMm - p.wallMm, p.wallMm)
          .rotateX(Math.PI / 2)
          .translate(0, (p.wallMm - p.lengthMm) / 2, p.wallMm / 2),
      ]),
  ],
  [
    'block',
    (p) => {
      const s = outline(p.widthMm, p.heightMm)
      hole(s, 0, 0, p.boreMm / 2)
      return extrude(s, p.lengthMm, cast).rotateX(Math.PI / 2)
    },
  ],
  ['housing', housing],
  [
    'bolt',
    (p) =>
      combine([
        shaft(p),
        turned(
          [
            [0, 0],
            [p.diameterMm * 0.87, 0],
            [p.diameterMm * 0.87, p.diameterMm * 0.57],
            [p.diameterMm * 0.79, p.diameterMm * 0.65],
            [0, p.diameterMm * 0.65],
          ],
          bright,
          6,
        ).translate(0, 0, p.lengthMm / 2),
      ]),
  ],
  ['imported', () => paint(new T.BoxGeometry(8, 8, 8), 0xda975d)],
])
export function buildGeometry(i: Instance) {
  const factory = geometryFactories.get(library.get(i.definitionId).geometry)
  if (!factory) throw Error('Missing viewport geometry for ' + i.definitionId)
  return factory(i.properties)
}
export function driveJournal(diameterMm: number) {
  return shaft({ diameterMm, lengthMm: diameterMm }).translate(0, 0, 1.5 * diameterMm)
}
export function portLocation(i: Instance, id: string): Vector {
  const p = i.properties
  if (id === 'mesh') return [(p.teeth * p.moduleMm) / 2, 0, p.faceWidthMm / 2]
  if (id === 'output') return [0, 0, 2 * p.diameterMm]
  return [0, 0, (p.faceWidthMm ?? p.lengthMm ?? 0) / 2]
}
