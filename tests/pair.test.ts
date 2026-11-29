import { describe, expect, it } from 'vitest'
import { newProject } from '../src/projects/default'
import { rotationRad, solve } from '../src/simulation/mechanical/solve'
import { EngineeringProject } from '../src/core/schemas/model'

describe('steady state reference cases', () => {
  it.each([[20,40,1200,-600],[20,80,1200,-300],[40,20,600,-1200],[20,40,-1200,600],[20,40,0,0]])(
    '%i to %i at %i rpm gives %i rpm', (a,b,speed,expected) => {
      const p = newProject()
      p.instances[0].properties.teeth=a
      p.instances[1].properties.teeth=b
      p.input.inputRpm=speed
      expect(solve(p).result?.outputRpm).toBeCloseTo(expected)
    })
  it('multiplies torque',()=>expect(solve(newProject()).result?.outputTorqueNm).toBe(2))
  it('conserves ideal power',()=>{
    const r=solve(newProject()).result!
    expect(r.inputPowerW).toBeCloseTo(125.663706,6)
    expect(r.outputPowerW).toBeCloseTo(125.663706,6)
    expect(r.lossW).toBe(0)
  })
  it('applies efficiency to torque and power',()=>{
    const p=newProject(); p.input.efficiency=0.8
    const r=solve(p).result!
    expect(r.outputTorqueNm).toBe(1.6)
    expect(r.outputPowerW).toBeCloseTo(100.530965,6)
    expect(r.lossW).toBeCloseTo(25.132741,6)
  })
  it('derives reference diameters and spacing',()=>{
    const r=solve(newProject()).result!
    expect(r.driver).toMatchObject({pitchMm:40,outsideMm:44,rootMm:35})
    expect(r.driven).toMatchObject({pitchMm:80,outsideMm:84,rootMm:75})
    expect(r.driver.baseMm).toBeCloseTo(37.587705,6)
    expect(r.centerDistanceMm).toBe(60)
    expect(r.ratio).toBe(2)
  })
  it('resolves by stable IDs through JSON round trip and reordering',()=>{
    const p=EngineeringProject.parse(JSON.parse(JSON.stringify(newProject())))
    p.instances.reverse()
    expect(solve(p).result?.outputRpm).toBe(-600)
  })
  it('keeps the animation angles coupled',()=>{
    expect(rotationRad(1200,0.5)).toBeCloseTo(1.570796327,8)
    expect(rotationRad(-600,0.5)).toBeCloseTo(-0.785398163,8)
  })
})
const invalid: [string, (p:EngineeringProject)=>void][] = [
  ['mesh.module',p=>p.instances[1].properties.moduleMm=3],
  ['mesh.distance',p=>p.connections[0].centerDistanceMm=59.99],
  ['mesh.endpoint',p=>p.connections[0].driven.portId='missing'],
  ['mesh.endpoint',p=>p.connections[0].driver.instanceId='driven'],
  ['gear.bore',p=>p.instances[0].properties.boreMm=35],
  ['invalid.teeth',p=>p.instances[0].properties.teeth=0],
  ['invalid.teeth',p=>p.instances[0].properties.teeth=20.5],
  ['invalid.efficiency',p=>p.input.efficiency=1.1],
  ['invalid.efficiency',p=>p.input.efficiency=-0.1],
  ['invalid.inputRpm',p=>p.input.inputRpm=Infinity],
  ['invalid.torqueNm',p=>p.input.torqueNm=NaN],
  ['invalid.torqueNm',p=>p.input.torqueNm=-2],
  ['invalid.moduleMm',p=>p.instances[0].properties.moduleMm=0],
  ['invalid.faceWidthMm',p=>p.instances[0].properties.faceWidthMm=0],
  ['invalid.pressureAngleDeg',p=>Object.assign(p.instances[0].properties,{pressureAngleDeg:25})],
  ['invalid.profileShift',p=>Object.assign(p.instances[0].properties,{profileShift:1})],
  ['solver.overflow',p=>p.input.torqueNm=Number.MAX_VALUE]
]
it.each(invalid)('rejects %s', (code,mutate)=>{
  const p=newProject(); mutate(p)
  const analysis=solve(p)
  expect(analysis.result).toBeNull()
  expect(analysis.issues).toContainEqual(expect.objectContaining({code,severity:'error'}))
})
it('warns below 17 teeth and still solves',()=>{
  const p=newProject(); p.instances[0].properties.teeth=16
  expect(solve(p).issues[0]).toMatchObject({code:'gear.undercut',severity:'warning'})
  expect(solve(p).result).not.toBeNull()
})
it('accepts the distance tolerance',()=>{
  const p=newProject(); p.connections[0].centerDistanceMm=60.0000001
  expect(solve(p).issues).toEqual([])
})
