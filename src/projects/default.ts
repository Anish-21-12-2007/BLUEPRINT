import { EngineeringProject } from '../core/schemas/model'
import { spur } from '../core/components/spur'
export function newProject(): EngineeringProject {
  return EngineeringProject.parse({
    version: 1, id: 'transmission-01',
    instances: ['driver','driven'].map((id, i) => ({
      version: 1, id, definitionId: spur.id, properties: {
        teeth: i ? 40 : 20, moduleMm: 2, faceWidthMm: 8, boreMm: i ? 16 : 10,
        pressureAngleDeg: 20, profileShift: 0
      }
    })),
    connections: [{ version: 1, id: 'mesh-01', kind: 'external-mesh', centerDistanceMm: null,
      driver: { instanceId: 'driver', portId: 'mesh' }, driven: { instanceId: 'driven', portId: 'mesh' } }],
    input: { version: 1, inputRpm: 1200, torqueNm: 1, efficiency: 1 }
  })
}
