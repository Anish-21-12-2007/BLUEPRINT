import type { Instance, Vector } from '../schemas/assembly'

// Local +Z after intrinsic XYZ Euler rotation (Rx Ry Rz).
export function axisOf(part: Instance): Vector {
  const [x, y] = part.pose.rotation.map((angle) => ((angle % 360) * Math.PI) / 180)
  return [Math.sin(y), -Math.sin(x) * Math.cos(y), Math.cos(x) * Math.cos(y)]
}
export function dot(a: Vector, b: Vector) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
export function portFrame(part: Instance, portId: string) {
  const axis = axisOf(part),
    p = part.properties
  // Centre of the engaged cylindrical interval. Drive journal spans local Z = [d,2d].
  const offset = portId === 'output' ? 1.5 * p.diameterMm : 0
  const length = portId === 'output' ? p.diameterMm : (p.faceWidthMm ?? p.lengthMm)
  const center = part.pose.position.map((v, i) => v + offset * axis[i]) as Vector
  return { center, axis, length }
}
export function relativePorts(a: Instance, portA: string, b: Instance, portB: string) {
  const first = portFrame(a, portA),
    second = portFrame(b, portB)
  const delta = second.center.map((v, i) => v - first.center[i]) as Vector
  const alignment = dot(first.axis, second.axis),
    axial = dot(delta, first.axis)
  const radial = Math.hypot(...delta.map((v, i) => v - axial * first.axis[i]))
  const halfA = first.length / 2,
    halfB = second.length / 2
  const overlap = Math.min(halfA, axial + halfB) - Math.max(-halfA, axial - halfB)
  return { alignment, radial, overlap }
}
