import type { EngineeringProject } from '../schemas/assembly'
import type { NetworkAnalysis } from '../../simulation/mechanical/network'
import type { ContextScope, EngineeringContext } from './types'

export const DEFAULT_CONTEXT_SCOPE: ContextScope = {
  assembly: true,
  connections: true,
  operatingInput: true,
  solverResults: true,
  issues: true,
  selectedOnly: false,
}

export function projectRevision(project: EngineeringProject): string {
  // Deterministic 64-bit FNV-1a-pair revision token across authoritative EngineeringProject data.
  // Independent of Node crypto so both browser/renderer and Vitest compute identical revisions.
  const text = JSON.stringify({
    id: project.id,
    name: project.name,
    instances: project.instances.map((i) => ({
      id: i.id,
      definitionId: i.definitionId,
      name: i.name,
      visible: i.visible,
      pose: i.pose,
      properties: i.properties,
    })),
    connections: project.connections,
    input: project.input,
  })
  let h1 = 0x811c9dc5
  let h2 = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i)
    h1 ^= c
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= c ^ (i & 0xff)
    h2 = Math.imul(h2, 0x01000193)
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0')
}

export function buildEngineeringContext(
  project: EngineeringProject,
  analysis: NetworkAnalysis,
  selection: string | null,
  scope: ContextScope,
): EngineeringContext {
  const sourceInstances =
    scope.selectedOnly && selection
      ? project.instances.filter((i) => i.id === selection)
      : project.instances

  const components = scope.assembly
    ? sourceInstances.map((i) => ({
        id: i.id,
        definitionId: i.definitionId,
        name: i.name,
        visible: i.visible,
        pose: {
          position: [...i.pose.position] as [number, number, number],
          rotation: [...i.pose.rotation] as [number, number, number],
        },
        properties: { ...i.properties },
      }))
    : []

  const context: EngineeringContext = {
    version: 1,
    projectId: project.id,
    projectName: project.name,
    projectRevision: projectRevision(project),
    selectedInstanceId: selection,
    components,
  }

  if (scope.connections) {
    context.connections = project.connections.map((c) => ({
      id: c.id,
      kind: c.kind,
      driver: { ...c.driver },
      driven: { ...c.driven },
      ...(c.efficiency !== undefined ? { efficiency: c.efficiency } : {}),
    }))
  }

  if (scope.operatingInput) {
    context.operatingInput = { ...project.input }
  }

  if (scope.solverResults) {
    context.solverResults = {
      status: analysis.status,
      result: analysis.result,
      stages: analysis.stages,
    }
  }

  if (scope.issues) {
    context.issues = analysis.issues.map((issue) => ({
      code: issue.code,
      path: issue.path,
      severity: issue.severity,
      message: issue.message,
    }))
  }

  return context
}

export function summarizeContextScope(
  project: EngineeringProject,
  analysis: NetworkAnalysis,
  selection: string | null,
  scope: ContextScope,
): string {
  const parts: string[] = []
  if (scope.assembly) {
    const count =
      scope.selectedOnly && selection
        ? project.instances.filter((i) => i.id === selection).length
        : project.instances.length
    parts.push(`${count} component(s)`)
  }
  if (scope.connections) parts.push(`${project.connections.length} connection(s)`)
  if (scope.operatingInput) parts.push('operating input')
  if (scope.solverResults) parts.push(`solver (${analysis.status})`)
  if (scope.issues) parts.push(`${analysis.issues.length} issue(s)`)
  return parts.length ? parts.join(', ') : 'metadata only'
}
