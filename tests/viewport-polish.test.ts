import { describe, it, expect, beforeEach } from 'vitest'
import { catalog } from '../src/core/components/catalog'
import {
  clearThumbnailCache,
  componentThumbnailDataUri,
  componentThumbnailSvg,
} from '../src/renderer/viewport/thumbnails'
import {
  cameraAnglesFromBasis,
  ISO_DIRECTION,
  viewPresetSpec,
  type ViewPreset,
} from '../src/renderer/viewport/scene'

describe('componentThumbnailSvg', () => {
  beforeEach(() => {
    clearThumbnailCache()
  })

  it.each(catalog())('generates a valid 36x36 isometric SVG for catalog entry $id', (entry) => {
    const svg = componentThumbnailSvg(entry.definitionId, entry.properties)
    expect(svg.startsWith('<svg ')).toBe(true)
    expect(svg.endsWith('</svg>')).toBe(true)
    expect(svg).toContain('viewBox="0 0 36 36"')
    expect(svg).toContain('width="36"')
    expect(svg).toContain('height="36"')
    expect(svg).toContain('<path ')
    expect(svg).not.toContain('NaN')
    expect(svg).not.toContain('Infinity')
  })

  it('supports imported.v1 placeholder geometry without WebGL', () => {
    const svg = componentThumbnailSvg('imported.v1')
    expect(svg.startsWith('<svg ')).toBe(true)
    expect(svg).toContain('<path ')
  })

  it('caches deterministically and normalizes default and reordered properties', () => {
    const first = componentThumbnailSvg('spur.v1')
    const second = componentThumbnailSvg('spur.v1', {})
    expect(second).toBe(first)

    const a = componentThumbnailSvg('spur.v1', { teeth: 32, moduleMm: 2.5 })
    const b = componentThumbnailSvg('spur.v1', { moduleMm: 2.5, teeth: 32 })
    expect(b).toBe(a)
    expect(a).not.toBe(first)

    clearThumbnailCache()
    const regenerated = componentThumbnailSvg('spur.v1')
    expect(regenerated).toBe(first)
  })

  it('produces distinct SVG silhouettes across component families and presets', () => {
    const families = [
      'spur.v1',
      'shaft.v1',
      'bearing.v1',
      'drive.v1',
      'plate.v1',
      'bracket.v1',
      'housing.v1',
      'bolt.v1',
    ]
    const svgs = families.map((id) => componentThumbnailSvg(id))
    expect(new Set(svgs).size).toBe(families.length)

    const spur20 = componentThumbnailSvg('spur.v1', { teeth: 20 })
    const spur40 = componentThumbnailSvg('spur.v1', { teeth: 40 })
    expect(spur40).not.toBe(spur20)
  })

  it('encodes a valid SVG data URI', () => {
    const uri = componentThumbnailDataUri('shaft.v1')
    expect(uri.startsWith('data:image/svg+xml;utf8,')).toBe(true)
    expect(decodeURIComponent(uri.slice('data:image/svg+xml;utf8,'.length))).toBe(
      componentThumbnailSvg('shaft.v1'),
    )
  })
})

describe('viewport camera presets and angles', () => {
  it('preserves exact default iso direction for reference picking stability', () => {
    expect(ISO_DIRECTION).toEqual([-0.23, -0.58, 0.82])
    expect(viewPresetSpec('iso')).toEqual({
      offset: [-0.23, -0.58, 0.82],
      up: [0, 0, 1],
    })
  })

  it.each<[ViewPreset, readonly [number, number, number], readonly [number, number, number]]>([
    ['top', [0, 0, 1], [0, 1, 0]],
    ['front', [0, -1, 0], [0, 0, 1]],
    ['right', [1, 0, 0], [0, 0, 1]],
    ['iso', [-0.23, -0.58, 0.82], [0, 0, 1]],
  ])('defines orthogonal CAD orientation for %s preset', (preset, offset, up) => {
    const spec = viewPresetSpec(preset)
    expect(spec.offset).toEqual(offset)
    expect(spec.up).toEqual(up)
    const dot =
      spec.offset[0] * spec.up[0] + spec.offset[1] * spec.up[1] + spec.offset[2] * spec.up[2]
    if (preset !== 'iso') expect(dot).toBe(0)
  })

  it('computes consistent azimuth and elevation angles for presets', () => {
    const front = cameraAnglesFromBasis([0, -1, 0])
    expect(front.azimuthDeg).toBeCloseTo(0, 5)
    expect(front.elevationDeg).toBeCloseTo(0, 5)

    const right = cameraAnglesFromBasis([1, 0, 0])
    expect(right.azimuthDeg).toBeCloseTo(90, 5)
    expect(right.elevationDeg).toBeCloseTo(0, 5)

    const top = cameraAnglesFromBasis([0, 0, 1], [1, 0, 0])
    expect(top.azimuthDeg).toBeCloseTo(0, 5)
    expect(top.elevationDeg).toBeCloseTo(90, 5)

    const iso = cameraAnglesFromBasis(ISO_DIRECTION)
    expect(iso.azimuthDeg).toBeCloseTo((Math.atan2(-0.23, 0.58) * 180) / Math.PI, 4)
    expect(iso.elevationDeg).toBeCloseTo(
      (Math.asin(0.82 / Math.hypot(-0.23, -0.58, 0.82)) * 180) / Math.PI,
      4,
    )
  })
})
