import * as T from 'three'
import type { GearProperties } from '../../core/schemas/model'
import { dimensions } from '../../core/components/spur'

// Sample the involute from the base circle outward. Extend radially to the root.
export function gearGeometry(g: GearProperties) {
  const d = dimensions(g), base = d.baseMm / 2, root = d.rootMm / 2, tip = d.outsideMm / 2
  const pitch = 2 * Math.PI / g.teeth
  const involute = (r: number) => {
    const t = Math.sqrt(Math.max(0, (r / base) ** 2 - 1))
    return t - Math.atan(t)
  }
  const half = (r: number) => pitch / 4 + involute(d.pitchMm / 2) - involute(r)
  const shape = new T.Shape()
  for (let i = 0; i < g.teeth; i++) {
    const angle = i * pitch
    const point = (r: number, a: number) => shape.lineTo(r * Math.cos(angle + a), r * Math.sin(angle + a))
    if (!i) shape.moveTo(root * Math.cos(-pitch/2), root * Math.sin(-pitch/2))
    point(root, -half(root))
    const lower = Math.max(root, base)
    for (let j = 0; j <= 6; j++) {
      const r = lower + (tip - lower) * j / 6
      point(r, -half(r))
    }
    point(tip, 0)
    for (let j = 6; j >= 0; j--) {
      const r = lower + (tip - lower) * j / 6
      point(r, half(r))
    }
    point(root, half(root))
    point(root, pitch / 2)
  }
  shape.closePath()
  if (g.boreMm > 0) {
    const hole = new T.Path()
    hole.absarc(0, 0, g.boreMm / 2, 0, Math.PI * 2, true)
    shape.holes.push(hole)
  }
  const geometry = new T.ExtrudeGeometry(shape, { depth: g.faceWidthMm, bevelEnabled: false, curveSegments: 48 })
  return geometry.translate(0, 0, -g.faceWidthMm / 2)
}
