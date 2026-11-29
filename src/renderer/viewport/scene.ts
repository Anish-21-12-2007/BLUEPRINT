import * as T from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { TransformControls } from 'three/addons/controls/TransformControls.js'
import { sessionModel, type SessionModel } from './importedGeometry'
import { library } from '../../core/components/registry'
import type { EngineeringProject, Instance, Pose } from '../../core/schemas/assembly'
import type { NetworkAnalysis } from '../../simulation/mechanical/network'
import { buildGeometry, portLocation, driveJournal } from './geometry'

export type Mode = 'select' | 'translate' | 'rotate' | 'connect'
export type Space = 'local' | 'world'
export type ProjectionMode = 'perspective' | 'orthographic'
export type ViewPreset = 'iso' | 'top' | 'front' | 'right'

export interface CameraAngleInfo {
  azimuthDeg: number
  elevationDeg: number
  preset?: ViewPreset | null
}

export interface ViewState extends CameraAngleInfo {
  projection: ProjectionMode
  gridVisible: boolean
  preset: ViewPreset | null
}

export interface SceneEvents {
  select: (id: string) => void
  transform: (id: string, pose: Pose) => void
  onCameraChange?: (info: CameraAngleInfo) => void
}

export const ISO_DIRECTION: readonly [number, number, number] = [-0.23, -0.58, 0.82]

export function viewPresetSpec(preset: ViewPreset): {
  offset: readonly [number, number, number]
  up: readonly [number, number, number]
} {
  switch (preset) {
    case 'top':
      return { offset: [0, 0, 1], up: [0, 1, 0] }
    case 'front':
      return { offset: [0, -1, 0], up: [0, 0, 1] }
    case 'right':
      return { offset: [1, 0, 0], up: [0, 0, 1] }
    case 'iso':
      return { offset: ISO_DIRECTION, up: [0, 0, 1] }
  }
}

export function cameraAnglesFromBasis(
  offset: readonly [number, number, number],
  right?: readonly [number, number, number],
): CameraAngleInfo {
  const len = Math.hypot(offset[0], offset[1], offset[2])
  if (len < 1e-9) return { azimuthDeg: 0, elevationDeg: 0 }
  const nz = Math.max(-1, Math.min(1, offset[2] / len))
  const elevationDeg = (Math.asin(nz) * 180) / Math.PI
  const horiz = Math.hypot(offset[0], offset[1])
  let azimuthDeg = 0
  if (horiz > 1e-4 * len) {
    azimuthDeg = (Math.atan2(offset[0], -offset[1]) * 180) / Math.PI
  } else if (right) {
    azimuthDeg = (Math.atan2(right[1], right[0]) * 180) / Math.PI
  }
  return { azimuthDeg, elevationDeg }
}

function createOriginAxes(length = 22) {
  const positions = new Float32Array([
    0, 0, 0, length, 0, 0,
    0, 0, 0, 0, length, 0,
    0, 0, 0, 0, 0, length,
  ])
  // Keep X muted (R<=160) so it never interferes with TransformControls X-gizmo scanning.
  const x = new T.Color(0x9c554e),
    y = new T.Color(0x598c62),
    z = new T.Color(0x537ea8)
  const colors = new Float32Array([
    x.r, x.g, x.b, x.r, x.g, x.b,
    y.r, y.g, y.b, y.r, y.g, y.b,
    z.r, z.g, z.b, z.r, z.g, z.b,
  ])
  const geometry = new T.BufferGeometry()
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3))
  geometry.setAttribute('color', new T.BufferAttribute(colors, 3))
  const material = new T.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.78 })
  const helper = new T.LineSegments(geometry, material)
  helper.renderOrder = 1
  return { helper, geometry, material }
}

export function createScene(host: HTMLElement, events: SceneEvents) {
  const renderer = new T.WebGLRenderer({ antialias: true })
  renderer.setPixelRatio(Math.min(devicePixelRatio, 2))
  host.append(renderer.domElement)
  const scene = new T.Scene()
  scene.background = new T.Color(0x1b212a)

  const perspCamera = new T.PerspectiveCamera(35, 1, 0.02, 30000)
  perspCamera.up.set(0, 0, 1)
  const orthoCamera = new T.OrthographicCamera(-50, 50, 50, -50, 0.02, 30000)
  orthoCamera.up.set(0, 0, 1)
  let activeCamera: T.PerspectiveCamera | T.OrthographicCamera = perspCamera
  let projectionMode: ProjectionMode = 'perspective'
  let activePreset: ViewPreset | null = 'iso'
  let programmaticCamera = false

  const orbit = new OrbitControls(
    activeCamera as T.PerspectiveCamera | T.OrthographicCamera,
    renderer.domElement,
  )
  const gizmo = new TransformControls(activeCamera, renderer.domElement)
  scene.add(gizmo.getHelper())
  gizmo.setSize(0.8)

  scene.add(new T.HemisphereLight(0xf2f7ff, 0x627385, 1.85))
  const keyLight = new T.DirectionalLight(0xfffcf5, 2.7)
  keyLight.position.set(-80, -50, 120)
  scene.add(keyLight)
  const fillLight = new T.DirectionalLight(0xcbe0f5, 1.05)
  fillLight.position.set(110, 80, 60)
  scene.add(fillLight)
  const rimLight = new T.DirectionalLight(0xd9e8ff, 0.85)
  rimLight.position.set(50, 110, -70)
  scene.add(rimLight)

  const grid = new T.GridHelper(2000, 200, 0x4e5d70, 0x2f3844)
  grid.rotation.x = Math.PI / 2
  grid.position.z = -5
  scene.add(grid)

  const originAxes = createOriginAxes()
  scene.add(originAxes.helper)

  const markerGeometry = new T.OctahedronGeometry(1.7)
  const markerMaterial = new T.MeshBasicMaterial({ color: 0xffc778, depthTest: false })
  const witnessGeometry = new T.BoxGeometry(1, 1, 1)
  const witnessMaterial = new T.MeshBasicMaterial({ color: 0x314458 })
  const edgeMaterial = new T.LineBasicMaterial({
    color: 0x9fd0ff,
    transparent: true,
    opacity: 0.48,
  })

  let rate = 0.025
  type Entry = {
    outline?: T.Box3Helper
    edges?: T.LineSegments<T.EdgesGeometry, T.LineBasicMaterial>
    rotor?: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>
    witness: T.Mesh
    part: Instance
    model?: SessionModel
    root: T.Group
    body: T.Mesh<T.BufferGeometry, T.MeshStandardMaterial>
    ports: T.Group
  }
  const entries = new Map<string, Entry>()
  let selected: string | null = null,
    mode: Mode = 'select',
    running = false,
    elapsed = 0,
    started = 0,
    frame = 0
  let speeds = new Map<string, number>(),
    initialized = '',
    dragUsed = false,
    lastCamKey = ''

  function request() {
    if (!frame) frame = requestAnimationFrame(draw)
  }

  function currentCameraAngles(): CameraAngleInfo {
    const offset = activeCamera.position.clone().sub(orbit.target)
    const right = new T.Vector3(1, 0, 0).applyQuaternion(activeCamera.quaternion)
    return cameraAnglesFromBasis([offset.x, offset.y, offset.z], [right.x, right.y, right.z])
  }

  function notifyCamera() {
    if (!events.onCameraChange) return
    const info = currentCameraAngles()
    const key = `${info.azimuthDeg.toFixed(1)},${info.elevationDeg.toFixed(1)},${activePreset ?? ''}`
    if (key !== lastCamKey) {
      lastCamKey = key
      events.onCameraChange({ ...info, preset: activePreset })
    }
  }

  function draw() {
    frame = 0
    const t = elapsed + (running ? ((performance.now() - started) * rate) / 1000 : 0)
    for (const [id, angularVelocity] of speeds) {
      const entry = entries.get(id)
      if (entry) (entry.rotor ?? entry.body).rotation.z = (angularVelocity * t) % (2 * Math.PI)
    }
    renderer.render(scene, activeCamera)
    if (running) request()
  }

  function aspectRatio() {
    const w = host.clientWidth,
      h = host.clientHeight
    return w > 0 && h > 0 ? w / h : perspCamera.aspect || 1
  }

  function syncOrthoFrustum(distance: number, far: number) {
    const aspect = aspectRatio()
    const halfH = Math.max(0.5, distance * Math.tan(T.MathUtils.degToRad(perspCamera.fov) / 2))
    const halfW = halfH * aspect
    orthoCamera.left = -halfW
    orthoCamera.right = halfW
    orthoCamera.top = halfH
    orthoCamera.bottom = -halfH
    orthoCamera.zoom = 1
    orthoCamera.far = far
    orthoCamera.updateProjectionMatrix()
  }

  function visibleBounds(onlySelected = false) {
    const bounds = new T.Box3()
    for (const [id, e] of entries)
      if (e.root.visible && (!onlySelected || id === selected)) {
        e.root.updateWorldMatrix(true, true)
        bounds.expandByObject(e.body)
      }
    return bounds
  }

  function runOrbitUpdate() {
    programmaticCamera = true
    try {
      orbit.update()
    } finally {
      programmaticCamera = false
    }
  }

  function focus(onlySelected = false) {
    const bounds = visibleBounds(onlySelected)
    if (onlySelected && bounds.isEmpty()) return
    const span = bounds.isEmpty() ? 90 : Math.max(8, ...bounds.getSize(new T.Vector3()).toArray())
    const center = bounds.getCenter(new T.Vector3())
    const aspect = aspectRatio()
    const far = Math.max(30000, span * 100)
    orbit.target.copy(center)
    perspCamera.aspect = aspect
    perspCamera.up.set(0, 0, 1)
    perspCamera.position
      .set(ISO_DIRECTION[0], ISO_DIRECTION[1], ISO_DIRECTION[2])
      .multiplyScalar(span * 1.95 * Math.max(1, 1 / aspect))
      .add(center)
    perspCamera.far = far
    perspCamera.updateProjectionMatrix()
    orthoCamera.up.set(0, 0, 1)
    orthoCamera.position.copy(perspCamera.position)
    syncOrthoFrustum(perspCamera.position.distanceTo(center), far)
    activePreset = 'iso'
    runOrbitUpdate()
    notifyCamera()
    request()
  }

  function setView(preset: ViewPreset) {
    const bounds = visibleBounds(false)
    const span = bounds.isEmpty() ? 90 : Math.max(8, ...bounds.getSize(new T.Vector3()).toArray())
    const aspect = aspectRatio()
    const far = Math.max(30000, span * 100)
    const spec = viewPresetSpec(preset)
    const target = orbit.target.clone()
    const offset = new T.Vector3(spec.offset[0], spec.offset[1], spec.offset[2]).multiplyScalar(
      span * 1.95 * Math.max(1, 1 / aspect),
    )
    perspCamera.aspect = aspect
    perspCamera.up.set(spec.up[0], spec.up[1], spec.up[2])
    perspCamera.position.copy(target).add(offset)
    perspCamera.far = far
    perspCamera.updateProjectionMatrix()
    orthoCamera.up.set(spec.up[0], spec.up[1], spec.up[2])
    orthoCamera.position.copy(perspCamera.position)
    syncOrthoFrustum(offset.length(), far)
    activePreset = preset
    runOrbitUpdate()
    notifyCamera()
    request()
  }

  function setProjection(mode: ProjectionMode) {
    if (mode === projectionMode) return
    const target = orbit.target.clone()
    if (mode === 'orthographic') {
      const dist = Math.max(0.1, perspCamera.position.distanceTo(target))
      orthoCamera.position.copy(perspCamera.position)
      orthoCamera.up.copy(perspCamera.up)
      syncOrthoFrustum(dist, perspCamera.far)
      activeCamera = orthoCamera
    } else {
      const offset = orthoCamera.position.clone().sub(target)
      const zoom = Math.max(0.01, orthoCamera.zoom)
      if (offset.lengthSq() > 1e-8) offset.divideScalar(zoom)
      perspCamera.aspect = aspectRatio()
      perspCamera.position.copy(target).add(offset)
      perspCamera.up.copy(orthoCamera.up)
      perspCamera.far = Math.max(30000, orthoCamera.far)
      perspCamera.updateProjectionMatrix()
      activeCamera = perspCamera
    }
    projectionMode = mode
    orbit.object = activeCamera
    gizmo.camera = activeCamera
    runOrbitUpdate()
    notifyCamera()
    request()
  }

  function setGridVisible(visible: boolean) {
    grid.visible = visible
    request()
  }

  function getViewState(): ViewState {
    const info = currentCameraAngles()
    return {
      projection: projectionMode,
      gridVisible: grid.visible,
      preset: activePreset,
      azimuthDeg: info.azimuthDeg,
      elevationDeg: info.elevationDeg,
    }
  }

  function attachSelectionEdges(e: Entry) {
    if (e.edges) {
      e.edges.geometry.dispose()
      e.body.remove(e.edges)
      e.edges = undefined
    }
    if (e.model) return
    const edges = new T.LineSegments(new T.EdgesGeometry(e.body.geometry, 32), edgeMaterial)
    edges.visible = false
    e.body.add(edges)
    e.edges = edges
  }

  function tools() {
    const e = selected ? entries.get(selected) : null
    if (e?.root.visible && !running && (mode === 'translate' || mode === 'rotate')) {
      gizmo.setMode(mode)
      gizmo.attach(e.root)
    } else gizmo.detach()
    for (const [id, v] of entries) {
      if (v.outline) v.outline.visible = id === selected
      if (v.edges) v.edges.visible = id === selected
      v.body.material.color.setHex(id === selected ? 0x5ea8eb : 0x9daebd)
      v.ports.visible = mode === 'connect'
    }
    request()
  }

  function restore(e: Entry) {
    e.root.position.fromArray(e.part.pose.position)
    const [x, y, z] = e.part.pose.rotation.map(T.MathUtils.degToRad)
    e.root.rotation.set(x, y, z)
  }

  gizmo.addEventListener('dragging-changed', (e) => {
    orbit.enabled = !e.value
    if (e.value) dragUsed = true
  })
  gizmo.addEventListener('mouseUp', () => {
    const root = gizmo.object
    if (!root) return
    const pose: Pose = {
      position: [root.position.x, root.position.y, root.position.z],
      rotation: [root.rotation.x, root.rotation.y, root.rotation.z].map(
        T.MathUtils.radToDeg,
      ) as Pose['rotation'],
    }
    events.transform(root.name, pose)
  })
  gizmo.addEventListener('change', request)
  orbit.addEventListener('change', () => {
    if (!programmaticCamera) {
      const offset = activeCamera.position.clone().sub(orbit.target)
      const len = offset.length()
      const horiz = Math.hypot(offset.x, offset.y)
      if (len > 1e-6 && horiz > 0.01 * len && activeCamera.up.z < 0.99) {
        perspCamera.up.set(0, 0, 1)
        orthoCamera.up.set(0, 0, 1)
        activeCamera.lookAt(orbit.target)
      }
      activePreset = null
      notifyCamera()
    }
    request()
  })

  const start = new T.Vector2()
  function down(e: PointerEvent) {
    start.set(e.clientX, e.clientY)
    dragUsed = false
  }
  function up(e: PointerEvent) {
    if (e.button !== 0 || dragUsed || Math.hypot(e.clientX - start.x, e.clientY - start.y) > 4)
      return
    const b = host.getBoundingClientRect(),
      ray = new T.Raycaster()
    ray.setFromCamera(
      new T.Vector2(
        (2 * (e.clientX - b.left)) / b.width - 1,
        1 - (2 * (e.clientY - b.top)) / b.height,
      ),
      activeCamera,
    )
    const hit = ray
      .intersectObjects(
        [...entries.values()].filter((v) => v.root.visible).map((v) => v.body),
        true,
      )
      .find((h) => h.object instanceof T.Mesh)
    if (hit) {
      let owner: T.Object3D | null = hit.object
      while (owner && entries.get(owner.name)?.root !== owner) owner = owner.parent
      if (owner) events.select(owner.name)
    }
  }
  host.addEventListener('pointerdown', down, true)
  host.addEventListener('pointerup', up)

  const resize = new ResizeObserver(() => {
    const w = host.clientWidth,
      h = host.clientHeight
    if (!w || !h) return
    const aspect = w / h
    perspCamera.aspect = aspect
    perspCamera.updateProjectionMatrix()
    const halfH = (orthoCamera.top - orthoCamera.bottom) / 2
    orthoCamera.left = -halfH * aspect
    orthoCamera.right = halfH * aspect
    orthoCamera.updateProjectionMatrix()
    renderer.setSize(w, h)
    request()
  })
  resize.observe(host)

  function remove(e: Entry) {
    if (gizmo.object === e.root) gizmo.detach()
    scene.remove(e.root)
    e.outline?.dispose()
    e.edges?.geometry.dispose()
    e.rotor?.geometry.dispose()
    e.body.geometry.dispose()
    e.body.material.dispose()
  }

  return {
    focus,
    setView,
    setProjection,
    setGridVisible,
    getViewState,
    configure(id: string | null, m: Mode, space: Space, snap: boolean) {
      selected = id
      mode = m
      gizmo.setSpace(space)
      gizmo.setTranslationSnap(snap ? 1 : null)
      gizmo.setRotationSnap(snap ? Math.PI / 36 : null)
      tools()
    },
    update(p: EngineeringProject, analysis: NetworkAnalysis) {
      running = false
      elapsed = 0
      speeds = new Map()
      const ids = new Set(p.instances.map((v) => v.id))
      for (const [id, e] of entries)
        if (!ids.has(id)) {
          remove(e)
          entries.delete(id)
        }
      for (const part of p.instances) {
        let e = entries.get(part.id)
        const model = part.visualAssetId ? sessionModel(part.visualAssetId) : undefined
        if (
          e &&
          (e.part.definitionId !== part.definitionId ||
            e.part.visualAssetId !== part.visualAssetId ||
            e.part.visualAlignment !== part.visualAlignment ||
            e.model !== model)
        ) {
          remove(e)
          entries.delete(part.id)
          e = undefined
        }
        const changed = !e || e.part.properties !== part.properties
        if (!e) {
          const root = new T.Group(),
            ports = new T.Group()
          const body = new T.Mesh(
            model ? new T.BufferGeometry() : buildGeometry(part),
            new T.MeshStandardMaterial({ metalness: 0.24, roughness: 0.48, vertexColors: true }),
          )
          root.name = part.id
          root.add(body, ports)
          scene.add(root)
          const witness = new T.Mesh(witnessGeometry, witnessMaterial)
          e = { root, body, ports, part, model, witness }
          if (model) {
            const alignment = new T.Group(),
              settings = part.visualAlignment
            if (settings) {
              alignment.scale.setScalar(settings.scale)
              alignment.position.fromArray(settings.offsetMm)
              alignment.rotation.set(
                ...(settings.rotation.map(T.MathUtils.degToRad) as [number, number, number]),
              )
            }
            alignment.add(model.template.clone(true))
            const bounds = new T.Box3().setFromObject(alignment)
            e.outline = new T.Box3Helper(bounds, 0x66a7df)
            body.add(alignment, e.outline)
          } else {
            attachSelectionEdges(e)
          }
          entries.set(part.id, e)
        } else if (changed && !model) {
          e.body.geometry.dispose()
          e.body.geometry = buildGeometry(part)
          attachSelectionEdges(e)
        }
        if (changed) {
          if (part.definitionId === 'drive.v1') {
            if (e.rotor) {
              e.rotor.geometry.dispose()
              e.body.remove(e.rotor)
            }
            e.rotor = new T.Mesh(driveJournal(part.properties.diameterMm), e.body.material)
            e.body.add(e.rotor)
          }
          const props = part.properties
          const outer = (props.teeth ? props.teeth * props.moduleMm : props.diameterMm) / 2
          const inner = (props.boreMm ?? 0) / 2
          e.witness.visible =
            !model && ['drive.v1', 'shaft.v1', 'spur.v1', 'coupling.v1'].includes(part.definitionId)
          if (e.witness.visible) {
            e.witness.scale.set((outer - inner) * 0.48, outer * 0.045, 0.04)
            e.witness.position.set(
              (outer + inner) / 2,
              0,
              part.definitionId === 'drive.v1'
                ? 2 * props.diameterMm
                : (props.faceWidthMm ?? props.lengthMm) / 2,
            )
            ;(e.rotor ?? e.body).add(e.witness)
          }
          e.ports.clear()
          for (const port of library.get(part.definitionId).ports) {
            const marker = new T.Mesh(markerGeometry, markerMaterial)
            marker.position.fromArray(portLocation(part, port.id))
            marker.renderOrder = 2
            e.ports.add(marker)
          }
        }
        e.part = part
        e.model = model
        e.root.visible = part.visible
        e.body.rotation.z = 0
        if (e.rotor) e.rotor.rotation.z = 0
        restore(e)
      }
      const displayed = new T.Box3()
      for (const entry of entries.values())
        if (entry.root.visible) {
          entry.root.updateWorldMatrix(true, true)
          displayed.expandByObject(entry.body)
        }
      grid.position.z = displayed.isEmpty() ? -5 : Math.min(-5, displayed.min.z - 0.5)
      for (const c of analysis.components)
        if (c.state === 'rotating') speeds.set(c.instanceId, c.ports[0].angularVelocityRadPerSec)
      if (initialized !== p.id) {
        initialized = p.id
        focus()
      }
      tools()
    },
    setRate(next: number) {
      if (running) {
        elapsed += ((performance.now() - started) * rate) / 1000
        started = performance.now()
      }
      rate = next
      request()
    },
    play(active: boolean) {
      if (active === running) return
      if (running) elapsed += ((performance.now() - started) * rate) / 1000
      running = active
      started = performance.now()
      tools()
    },
    reset() {
      running = false
      elapsed = 0
      tools()
    },
    dispose() {
      running = false
      resize.disconnect()
      host.removeEventListener('pointerdown', down, true)
      host.removeEventListener('pointerup', up)
      for (const e of entries.values()) remove(e)
      gizmo.dispose()
      orbit.dispose()
      witnessGeometry.dispose()
      witnessMaterial.dispose()
      markerGeometry.dispose()
      markerMaterial.dispose()
      edgeMaterial.dispose()
      originAxes.geometry.dispose()
      originAxes.material.dispose()
      grid.dispose()
      cancelAnimationFrame(frame)
      renderer.dispose()
      renderer.domElement.remove()
    },
  }
}
