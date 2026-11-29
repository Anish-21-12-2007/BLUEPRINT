import type { EngineeringProject } from '../schemas/model'
import { spur } from '../components/spur'
export function resolvePair(project: EngineeringProject) {
  const connection = project.connections[0]
  const resolve = (end: typeof connection.driver) => project.instances.find(part =>
    part.id === end.instanceId && part.definitionId === spur.id && spur.ports.some(p => p.id === end.portId))
  const driver = resolve(connection.driver)
  const driven = resolve(connection.driven)
  if (driver && driven && driver !== driven) return { driver, driven, connection }
}
