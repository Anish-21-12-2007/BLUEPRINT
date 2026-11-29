import type { EngineeringProject, Instance } from '../core/schemas/assembly'
import { library } from '../core/components/registry'
import { emptyAssembly } from './assembly'

export function transmissionDemo(kind: 'idler' | 'compound'): EngineeringProject {
  const project = emptyAssembly()
  project.name = kind === 'idler' ? 'Three-gear idler' : 'Two-stage compound gearbox'
  function part(
    type: string,
    id: string,
    name: string,
    x: number,
    z: number,
    props: Record<string, number> = {},
  ) {
    const i = library.create(type + '.v1', name)
    i.id = id
    i.pose.position = [x, 0, z]
    Object.assign(i.properties, props)
    project.instances.push(i)
    return i
  }
  function connect(a: Instance, b: Instance, mesh = false) {
    project.connections.push({
      id: a.id + '-' + b.id,
      kind: mesh ? 'external-mesh' : 'shaft-bore',
      driver: {
        instanceId: a.id,
        portId: mesh ? 'mesh' : a.definitionId === 'drive.v1' ? 'output' : 'journal',
      },
      driven: { instanceId: b.id, portId: mesh ? 'mesh' : 'bore' },
    })
  }
  const driver = part('spur', 'pinion', 'Input pinion', 0, 0)
  if (kind === 'idler') {
    connect(part('drive', 'motor', 'Drive', 0, -15), driver)
    const idler = part('spur', 'idler', 'Idler gear', 50, 0, { teeth: 30 })
    idler.pose.rotation[2] = 6
    const output = part('spur', 'output', 'Output gear', 120, 0, { teeth: 40 })
    connect(driver, idler, true)
    connect(idler, output, true)
  } else {
    const motor = part('drive', 'motor', 'Drive', 0, -45)
    const coupling = part('coupling', 'coupling', 'Input coupling', 0, -25, { lengthMm: 18 })
    const input = part('shaft', 'input-shaft', 'Input shaft', 0, -8, { lengthMm: 32 })
    connect(motor, coupling)
    connect(input, coupling)
    connect(input, driver)
    const wheel = part('spur', 'wheel', 'Intermediate wheel', 60, 0, { teeth: 40 })
    wheel.pose.rotation[2] = 4.5
    const shaft = part('shaft', 'countershaft', 'Countershaft', 60, 10, { lengthMm: 36 })
    const pinion = part('spur', 'second-pinion', 'Second pinion', 60, 20)
    const support = part('bearing', 'support', 'Countershaft bearing', 60, 10, { lengthMm: 6 })
    const output = part('spur', 'output', 'Output wheel', 140, 20, { teeth: 60 })
    output.pose.rotation[2] = 3
    connect(driver, wheel, true)
    connect(shaft, wheel)
    connect(shaft, pinion)
    connect(shaft, support)
    connect(pinion, output, true)
  }
  return project
}
