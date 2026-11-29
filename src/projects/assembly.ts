import { newProject } from './default'
import { library } from '../core/components/registry'
import { EngineeringProject } from '../core/schemas/assembly'
export function parseAssembly(value: unknown): EngineeringProject {
  const project = EngineeringProject.parse(value)
  for (const instance of project.instances) {
    instance.properties = library.get(instance.definitionId).schema.parse(instance.properties)
  }
  for (const connection of project.connections) {
    for (const end of [connection.driver, connection.driven]) {
      const instance = project.instances.find((i) => i.id === end.instanceId)!
      if (!library.get(instance.definitionId).ports.some((port) => port.id === end.portId))
        throw Error('Unknown port ' + end.portId + ' on ' + instance.name)
    }
  }
  return project
}
export function emptyAssembly(): EngineeringProject {
  return {
    version: 3,
    assets: [],
    id: crypto.randomUUID(),
    name: 'Untitled assembly',
    instances: [],
    connections: [],
    input: { version: 1, inputRpm: 1200, torqueNm: 1, efficiency: 1 },
  }
}
export function gearboxDemo(): EngineeringProject {
  const legacy = newProject()
  const instances = legacy.instances.map((gear, i) => {
    const part = library.create(gear.definitionId, i ? 'Driven gear' : 'Driving gear')
    part.id = gear.id
    part.properties = gear.properties
    part.pose.position[0] = i ? 60 : 0
    part.pose.rotation[2] = i ? 4.5 : 0
    return part
  })
  return EngineeringProject.parse({
    ...emptyAssembly(),
    name: 'Spur transmission',
    instances,
    connections: legacy.connections,
    input: legacy.input,
  })
}
