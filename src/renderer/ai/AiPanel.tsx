import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { EngineeringProject } from '../../core/schemas/assembly'
import type { NetworkAnalysis } from '../../simulation/mechanical/network'
import {
  buildEngineeringContext,
  DEFAULT_CONTEXT_SCOPE,
  projectRevision,
  summarizeContextScope,
} from '../../core/ai/context'
import { requestUrl } from '../../core/ai/adapters'
import { validateEndpointUrl } from '../../core/ai/endpoints'
import type { AssistantMode } from '../../core/ai/engineeringPrompt'
import {
  engineeringIntentPrompt, getIntentJsonSchema, processEngineeringResponse, requestStillCurrent,
  type EngineeringRequestBoundary,
} from '../../core/ai/engineeringIntent'
import {
  EngineeringProposal,
  maxProposalOperations,
  summarizeProposalChanges,
  validateProposal,
  type ProposalChangeSummary,
  type ProposalValidationResult,
} from '../../core/ai/proposals'
import {
  buildTransmissionProposal,
  type TransmissionDesignSuccess,
} from '../../core/ai/transmissionDesign'
import {
  defaultAiSettings,
  PROVIDER_DESCRIPTORS,
  type AiResponseNormalized,
  type AiSettings,
  type ContextScope,
  type CredentialStatus,
  type ProviderConfig,
} from '../../core/ai/types'
import '../workspace/blueprintApi'

interface ConversationEntry {
  id: string
  time: string
  mode: AssistantMode
  provider: string
  model: string
  prompt: string
  summary: string
  hasProposal: boolean
}

const maxHistoryEntries = 8

const modeDescriptions: Record<AssistantMode, string> = {
  explain: 'Plain-language kinematics, solver diagnostics, and design Q&A.',
  design: 'Describe the transmission. Blueprint sizes and validates the assembly.',
  modify: 'Describe a targeted change to the current assembly.',
}

export interface AiLaunchIntent {
  key: number
  tab: 'assistant' | 'settings'
  mode?: AssistantMode
  openDesigner?: boolean
}

export function AiPanel({
  project,
  analysis,
  selection,
  previewActive,
  launchIntent,
  onPreviewProject,
  onApplyProposal,
  onClose,
  onSettingsView,
}: {
  project: EngineeringProject
  analysis: NetworkAnalysis
  selection: string | null
  previewActive?: boolean
  launchIntent?: AiLaunchIntent | null
  onPreviewProject?: (
    preview: { project: EngineeringProject; analysis: NetworkAnalysis } | null,
  ) => void
  onApplyProposal: (proposal: unknown) => string | null
  onSettingsView?: (open: boolean) => void
  onClose: () => void
}) {
  const desktopAi = window.blueprint?.ai
  const [subTab, setSubTab] = useState<'assistant' | 'settings'>(
    () => launchIntent?.tab ?? 'settings',
  )
  useEffect(() => {
    onSettingsView?.(subTab === 'settings')
  }, [onSettingsView, subTab])
  const [settings, setSettings] = useState<AiSettings>(() => defaultAiSettings())
  const [savedSettings, setSavedSettings] = useState<AiSettings>(() => defaultAiSettings())
  const [modelSearch, setModelSearch] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [inferenceTest, setInferenceTest] = useState(false)
  const [loaded, setLoaded] = useState(!desktopAi)
  const [statuses, setStatuses] = useState<Record<string, CredentialStatus>>({})
  const [encryptionAvailable, setEncryptionAvailable] = useState(true)
  const [selectedId, setSelectedId] = useState('gemini')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [rememberKey, setRememberKey] = useState(true)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [settingsStatus, setSettingsStatus] = useState<{ ok: boolean; text: string } | null>(null)
  const [settingsBusy, setSettingsBusy] = useState(false)

  // Assistant interaction & explicit context-consent state
  const [assistantMode, setAssistantMode] = useState<AssistantMode>(
    () => launchIntent?.mode ?? 'explain',
  )
  const [prompt, setPrompt] = useState('')
  const [systemInstruction, setSystemInstruction] = useState('')
  const [includeContext, setIncludeContext] = useState(false)
  const [contextScope, setContextScope] = useState<ContextScope>(DEFAULT_CONTEXT_SCOPE)
  const [requestError, setRequestError] = useState('')
  const [proposalExtractError, setProposalExtractError] = useState('')
  const [response, setResponse] = useState<AiResponseNormalized | null>(null)
  const [responseMode, setResponseMode] = useState<AssistantMode>('explain')
  const [engineeringMessage, setEngineeringMessage] = useState('')
  const [activeProposal, setActiveProposal] = useState<{
    proposal: EngineeringProposal
    objective?: string
    source: 'ai' | 'deterministic'
    boundary?: EngineeringRequestBoundary
    assumptions?: string[]
    validation?: ProposalValidationResult
  } | null>(null)
  const [proposalDraft, setProposalDraft] = useState('')
  const [showProposalInput, setShowProposalInput] = useState(false)
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null)
  const [history, setHistory] = useState<ConversationEntry[]>([])
  const [approvedNotice, setApprovedNotice] = useState<{
    explanation: string
    source: 'ai' | 'deterministic'
    time: string
    revision: string
  } | null>(null)
  const consentTargetRef = useRef<{
    providerId: string
    endpoint: string
    projectId: string
  } | null>(null)

  // Local deterministic transmission designer state
  const [designerOpen, setDesignerOpen] = useState(() => Boolean(launchIntent?.openDesigner))
  const designerInputRef = useRef<HTMLInputElement>(null)
  const focusedDesignerIntent = useRef<number | null>(null)
  const [designInputRpm, setDesignInputRpm] = useState('1200')
  const [designOutputRpm, setDesignOutputRpm] = useState('200')
  const [designTorqueNm, setDesignTorqueNm] = useState('1')
  const [designStages, setDesignStages] = useState<'auto' | '1' | '2'>('auto')
  const [designModuleMm, setDesignModuleMm] = useState('2')
  const [designEfficiency, setDesignEfficiency] = useState('1')
  const [designReplaceExisting, setDesignReplaceExisting] = useState(true)
  const [designError, setDesignError] = useState('')
  const [designCandidate, setDesignCandidate] = useState<TransmissionDesignSuccess | null>(null)

  const selectedProvider =
    settings.providers.find((p) => p.id === selectedId) ?? settings.providers[0]
  const activeProvider =
    savedSettings.providers.find((p) => p.id === savedSettings.activeProviderId) ??
    savedSettings.providers[0]

  // Sync external launch intents (e.g. from empty-project onboarding "AI Designer" button).
  useEffect(() => {
    if (!launchIntent) return
    setSubTab(launchIntent.tab)
    if (launchIntent.mode) setAssistantMode(launchIntent.mode)
    if (launchIntent.openDesigner !== undefined) setDesignerOpen(launchIntent.openDesigner)
  }, [launchIntent])

  useEffect(() => {
    const input = designerInputRef.current
    if (!launchIntent?.openDesigner || !input || focusedDesignerIntent.current === launchIntent.key) {
      return
    }
    focusedDesignerIntent.current = launchIntent.key
    input.closest('.ai-designer-section')?.scrollIntoView({ block: 'start' })
    input.focus({ preventScroll: true })
  }, [designerOpen, launchIntent, subTab])

  // Revoke context-sharing consent whenever active provider or its endpoint changes.
  useEffect(() => {
    const prev = consentTargetRef.current
    if (
      prev &&
      activeProvider &&
      (prev.providerId !== activeProvider.id ||
        prev.endpoint !== activeProvider.baseUrl ||
        prev.projectId !== project.id)
    ) {
      setIncludeContext(false)
    }
    consentTargetRef.current = activeProvider
      ? { providerId: activeProvider.id, endpoint: activeProvider.baseUrl, projectId: project.id }
      : null
  }, [activeProvider?.id, activeProvider?.baseUrl, project.id])

  useEffect(() => {
    if (!desktopAi) return
    let mounted = true
    void desktopAi.getState().then((res) => {
      if (!mounted) return
      setLoaded(true)
      if (res.ok) {
        setSettings(res.settings)
        setSavedSettings(res.settings)
        setStatuses(res.credentialStatuses)
        setEncryptionAvailable(res.encryptionAvailable)
        const target = res.settings.activeProviderId ?? res.settings.providers[0]?.id ?? 'gemini'
        setSelectedId(target)
        const p = res.settings.providers.find((item) => item.id === target)
        if (p) setRememberKey(p.rememberKey && res.encryptionAvailable)
      } else {
        setSettingsStatus({ ok: false, text: res.error.message })
      }
    })
    return () => {
      mounted = false
    }
  }, [desktopAi])

  const endpointCheck = useMemo(
    () =>
      selectedProvider
        ? validateEndpointUrl(selectedProvider.baseUrl, selectedProvider.kind)
        : { ok: false as const, message: 'No provider selected.' },
    [selectedProvider],
  )

  const currentRevision = useMemo(() => projectRevision(project), [project])
  const providerBoundary = JSON.stringify({
    enabled: savedSettings.enabled,
    provider: activeProvider,
    consent: includeContext ? contextScope : null,
    selected: includeContext && contextScope.selectedOnly ? selection : null,
  })
  const boundary = useRef<EngineeringRequestBoundary>({
    project, revision: currentRevision, provider: providerBoundary, epoch: 0,
  })
  const mounted = useRef(false)
  const cancelledRequest = useRef<string | null>(null)
  const reviewRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  useLayoutEffect(() => {
    // Count committed editor snapshots so undo/redo cannot revive an in-flight response.
    if (boundary.current.project !== project || boundary.current.provider !== providerBoundary) {
      boundary.current = { project, revision: currentRevision, provider: providerBoundary, epoch: boundary.current.epoch + 1 }
    }
    if (activeProposal?.boundary && !requestStillCurrent(activeProposal.boundary, boundary.current)) {
      setActiveProposal(null)
      setProposalExtractError('The project or provider changed after this proposal was generated. Send a new request.')
      onPreviewProject?.(null)
    }
  }, [project, currentRevision, providerBoundary, activeProposal?.boundary, onPreviewProject])
  const contextPreview = useMemo(
    () =>
      includeContext
        ? buildEngineeringContext(project, analysis, selection, contextScope)
        : undefined,
    [includeContext, project, analysis, selection, contextScope],
  )
  const contextSummary = useMemo(
    () => summarizeContextScope(project, analysis, selection, contextScope),
    [project, analysis, selection, contextScope],
  )

  const candidateProposal = useMemo(() => {
    if (proposalDraft.trim()) return proposalDraft
    if (activeProposal) return activeProposal.proposal
    return null
  }, [proposalDraft, activeProposal])

  const proposalValidation = useMemo(
    () => (!proposalDraft.trim() && activeProposal?.boundary?.project === project && activeProposal.validation
      ? activeProposal.validation
      : candidateProposal ? validateProposal(candidateProposal, project) : null),
    [candidateProposal, project, proposalDraft, activeProposal],
  )

  const proposalChanges: ProposalChangeSummary | null = useMemo(
    () =>
      proposalValidation?.proposal
        ? summarizeProposalChanges(proposalValidation.proposal, project, proposalValidation)
        : null,
    [proposalValidation, project],
  )

  useEffect(() => {
    if (
      previewActive &&
      (!proposalValidation?.valid ||
        proposalValidation.stale ||
        !proposalValidation.simulatedProject ||
        !proposalValidation.simulatedAnalysis)
    ) {
      onPreviewProject?.(null)
    }
  }, [previewActive, proposalValidation, onPreviewProject])

  useEffect(() => {
    if (subTab === 'assistant' && (activeProposal?.boundary || proposalExtractError || engineeringMessage)) {
      reviewRef.current?.scrollIntoView({ block: 'start' })
    }
  }, [activeProposal, engineeringMessage, proposalExtractError, subTab])

  function updateProvider(patch: Partial<ProviderConfig>) {
    setSettings((prev) => ({
      ...prev,
      providers: prev.providers.map((p) => (p.id === selectedProvider.id ? { ...p, ...patch } : p)),
    }))
    setSettingsStatus(null)
  }

  function cancelSettings() {
    setSettings(savedSettings)
    selectProvider(savedSettings.activeProviderId ?? savedSettings.providers[0].id)
    setSubTab('assistant')
  }
  function selectProvider(id: string) {
    setModelSearch('')
    setSelectedId(id)
    setDiscoveredModels([])
    setApiKeyDraft('')
    setSettingsStatus(null)
    const next = settings.providers.find((p) => p.id === id)
    if (next) setRememberKey(next.rememberKey && encryptionAvailable)
    setInferenceTest(false)
  }

  function addCustomProvider(duplicate = false) {
    if (settings.providers.length >= 24) return
    let idx = 1
    while (settings.providers.some((p) => p.id === `custom-${idx}`)) idx++
    const newProvider: ProviderConfig = {
      id: 'custom-' + crypto.randomUUID(),
      kind: 'openai-compatible',
      displayName: `Custom Provider ${idx}`,
      baseUrl: '',
      model: '',
      requiresApiKey: true,
      rememberKey: encryptionAvailable,
      capabilities: { modelDiscovery: true, structuredOutput: false },
      ...(duplicate
        ? {
            ...selectedProvider,
            id: 'custom-' + crypto.randomUUID(),
            displayName: selectedProvider.displayName.slice(0, 72) + ' copy',
          }
        : {}),
      builtin: false,
    }
    setSettings((prev) => ({
      ...prev,
      providers: [...prev.providers, newProvider],
    }))
    setSelectedId(newProvider.id)
    setDiscoveredModels([])
    setApiKeyDraft('')
    setInferenceTest(false)
    setRememberKey(
      duplicate ? selectedProvider.rememberKey && encryptionAvailable : encryptionAvailable,
    )
    setSettingsStatus({ ok: true, text: 'Created custom profile. Enter its base URL and save.' })
  }

  async function saveSettings(nextSettings = settings): Promise<boolean> {
    if (!desktopAi) return false
    setSettingsBusy(true)
    setSettingsStatus(null)
    try {
      const res = await desktopAi.saveSettings(nextSettings)
      if (!res.ok) {
        setSettingsStatus({ ok: false, text: res.error.message })
        return false
      }
      setSettings(res.settings)
      setSavedSettings(res.settings)
      setStatuses(res.credentialStatuses)
      setEncryptionAvailable(res.encryptionAvailable)
      setSettingsStatus({ ok: true, text: 'AI configuration saved.' })
      return true
    } finally {
      setSettingsBusy(false)
    }
  }

  async function saveCredential() {
    if (!desktopAi || !selectedProvider) return
    setSettingsBusy(true)
    setSettingsStatus(null)
    try {
      const next = {
        ...settings,
        providers: settings.providers.map((p) =>
          p.id === selectedProvider.id ? { ...p, rememberKey } : p,
        ),
      }
      const saved = await desktopAi.saveSettings(next)
      if (!saved.ok) {
        setSettingsStatus({ ok: false, text: saved.error.message })
        return
      }
      setSettings(saved.settings)
      setSavedSettings(saved.settings)
      const res = await desktopAi.setCredential({
        providerId: selectedProvider.id,
        apiKey: apiKeyDraft,
        remember: rememberKey && encryptionAvailable,
      })
      if (!res.ok) {
        setSettingsStatus({ ok: false, text: res.error.message })
        return
      }
      setApiKeyDraft('')
      setStatuses((prev) => ({ ...prev, [selectedProvider.id]: res.status }))
      setEncryptionAvailable(res.encryptionAvailable)
      setSettingsStatus({
        ok: true,
        text: res.status.persistent
          ? 'API key encrypted and stored securely.'
          : 'API key stored for this session only (in memory).',
      })
    } finally {
      setSettingsBusy(false)
    }
  }

  async function clearCredential() {
    if (!desktopAi || !selectedProvider) return
    setSettingsBusy(true)
    setSettingsStatus(null)
    try {
      const res = await desktopAi.clearCredential(selectedProvider.id)
      if (!res.ok) {
        setSettingsStatus({ ok: false, text: res.error.message })
        return
      }
      setApiKeyDraft('')
      setStatuses((prev) => ({ ...prev, [selectedProvider.id]: res.status }))
      setSettingsStatus({ ok: true, text: 'Stored credential removed.' })
    } finally {
      setSettingsBusy(false)
    }
  }

  async function removeProvider() {
    if (!desktopAi || !selectedProvider) return
    setSettingsBusy(true)
    setSettingsStatus(null)
    try {
      const res = await desktopAi.removeProvider(selectedProvider.id)
      if (!res.ok) {
        setSettingsStatus({ ok: false, text: res.error.message })
        return
      }
      setSettings(res.settings)
      setSavedSettings(res.settings)
      setStatuses(res.credentialStatuses)
      setSelectedId(res.settings.activeProviderId ?? res.settings.providers[0].id)
      setDiscoveredModels([])
      setApiKeyDraft('')
      setSettingsStatus({
        ok: true,
        text: selectedProvider.builtin
          ? 'Built-in provider reset and credentials cleared.'
          : 'Custom provider and credentials removed.',
      })
    } finally {
      setSettingsBusy(false)
    }
  }

  async function testConnection(discoverOnly = false) {
    if (!desktopAi || !selectedProvider) return
    setSettingsBusy(true)
    setSettingsStatus(null)
    try {
      const res = await desktopAi.testDraft(
        selectedProvider,
        apiKeyDraft,
        discoverOnly || !inferenceTest ? 'discover' : 'inference',
      )
      if (!res.ok) {
        setSettingsStatus({ ok: false, text: res.error.message })
        return
      }
      setDiscoveredModels(res.models)
      setModelSearch('')
      setSettingsStatus({
        ok: true,
        text: res.message + (res.latencyMs ? ` (${res.latencyMs} ms)` : ''),
      })
    } finally {
      setSettingsBusy(false)
    }
  }

  async function sendRequest() {
    if (!desktopAi || !loaded || !savedSettings.enabled || !activeProvider || activeRequestId)
      return
    const requestId = crypto.randomUUID()
    const submittedPrompt = prompt.trim()
    const userNote = systemInstruction.trim()
    const mode = assistantMode
    const submittedBoundary = boundary.current
    const effectiveSystemInstruction = mode !== 'explain'
      ? (userNote
          ? `${engineeringIntentPrompt(mode)}\n\nUSER INSTRUCTION:\n${userNote}`
          : engineeringIntentPrompt(mode)
        ).slice(0, 16000)
      : userNote || undefined
    const structuredSchema =
      mode !== 'explain' &&
      activeProvider.capabilities.structuredOutput &&
      activeProvider.kind !== 'anthropic'
        ? getIntentJsonSchema()
        : undefined

    setActiveRequestId(requestId)
    setRequestError('')
    setProposalExtractError('')
    setEngineeringMessage('')
    setResponse(null)
    setActiveProposal(null)
    setProposalDraft('')
    setApprovedNotice(null)
    onPreviewProject?.(null)
    try {
      const res = await desktopAi.sendRequest({
        requestId,
        providerId: activeProvider.id,
        model: activeProvider.model || undefined,
        systemInstruction: effectiveSystemInstruction,
        userMessage: submittedPrompt,
        expectProposal: mode !== 'explain',
        ...(structuredSchema ? { structuredSchema } : {}),
        ...(contextPreview
          ? {
              context: contextPreview as unknown as Record<string, unknown>,
              contextConsent: {
                granted: true as const,
                providerId: activeProvider.id,
                endpoint: activeProvider.baseUrl,
                scope: contextScope,
              },
            }
          : {}),
      })
      if (!mounted.current) return
      if (cancelledRequest.current === requestId) {
        setRequestError('Request cancelled.')
        return
      }
      if (!requestStillCurrent(submittedBoundary, boundary.current)) {
        setProposalExtractError('The project or provider changed while this request was running. Send it again for the current workspace.')
        return
      }
      if (!res.ok) {
        setRequestError(
          res.error.message +
            (structuredSchema && /schema|structured output/i.test(res.error.message)
              ? ' In AI Providers → Advanced capabilities, turn off schema output and send again to use locally validated JSON.'
              : ''),
        )
      } else {
        setResponse(res.response)
        setResponseMode(mode)
        let summary = mode === 'explain' ? res.response.text.slice(0, 180) : ''
        let hasProposal = false
        if (mode !== 'explain') {
          const outcome = processEngineeringResponse({
            ...res.response, mode, request: submittedBoundary, current: boundary.current,
            contextAuthorized: Boolean(contextPreview),
          })
          if (outcome.kind === 'ready') {
            const { proposal, validation, assumptions } = outcome
            summary = proposal.explanation
            hasProposal = true
            setActiveProposal({
              proposal,
              objective: submittedPrompt,
              source: 'ai',
              boundary: submittedBoundary,
              validation,
              assumptions,
            })
            if (validation.simulatedProject && validation.simulatedAnalysis) {
              onPreviewProject?.({ project: validation.simulatedProject, analysis: validation.simulatedAnalysis })
            }
          } else {
            summary = outcome.message
            if (outcome.kind === 'error') setProposalExtractError(outcome.message)
            else setEngineeringMessage(outcome.message)
          }
        }
        setHistory((prev) =>
          [
            ...prev,
            {
              id: requestId,
              time: new Date().toLocaleTimeString([], {
                hour: '2-digit',
                minute: '2-digit',
                second: '2-digit',
              }),
              mode,
              provider: activeProvider.displayName,
              model: res.response.model,
              prompt: submittedPrompt,
              summary,
              hasProposal,
            },
          ].slice(-maxHistoryEntries),
        )
      }
    } catch (error) {
      if (mounted.current) setRequestError(error instanceof Error ? error.message : 'Request failed.')
    } finally {
      if (mounted.current) setActiveRequestId(null)
    }
  }

  function generateDeterministicCandidate() {
    setDesignError('')
    const parseFinite = (raw: string, label: string): number | null => {
      if (!raw.trim()) {
        setDesignError(`${label} is required.`)
        return null
      }
      const num = Number(raw)
      if (!Number.isFinite(num)) {
        setDesignError(`${label} must be a finite number.`)
        return null
      }
      return num
    }

    const inputRpm = parseFinite(designInputRpm, 'Input RPM')
    const targetOutputRpm = parseFinite(designOutputRpm, 'Output RPM')
    const inputTorqueNm = parseFinite(designTorqueNm, 'Input torque')
    const moduleMm = parseFinite(designModuleMm, 'Module')
    const efficiency = parseFinite(designEfficiency, 'Efficiency')
    if (
      inputRpm === null ||
      targetOutputRpm === null ||
      inputTorqueNm === null ||
      moduleMm === null ||
      efficiency === null
    ) {
      return
    }

    const stages = designStages === 'auto' ? undefined : Number(designStages)
    const replaceExisting = project.instances.length > 0 && designReplaceExisting
    const result = buildTransmissionProposal(
      {
        inputRpm,
        targetOutputRpm,
        inputTorqueNm,
        stages,
        moduleMm,
        efficiency,
      },
      currentRevision,
      replaceExisting ? undefined : project,
    )
    if (!result.ok) {
      setDesignCandidate(null)
      setDesignError(result.error)
      return
    }

    let proposal = result.proposal
    if (replaceExisting) {
      const removeOps = project.instances.map((inst) => ({
        type: 'remove' as const,
        id: inst.id,
      }))
      const combinedOps = [...removeOps, ...proposal.operations]
      if (combinedOps.length > maxProposalOperations) {
        setDesignCandidate(null)
        setDesignError(
          `Replacing ${project.instances.length} existing parts plus ${proposal.operations.length} new operations exceeds the ${maxProposalOperations}-operation proposal limit.`,
        )
        return
      }
      proposal = {
        ...proposal,
        baseRevision: currentRevision,
        operations: combinedOps,
      }
    }

    setDesignCandidate(result.design)
    setProposalDraft('')
    setProposalExtractError('')
    setApprovedNotice(null)
    onPreviewProject?.(null)
    setActiveProposal({
      proposal,
      objective: `Deterministic transmission design: ${inputRpm} rpm → ${targetOutputRpm} rpm @ ${inputTorqueNm} N·m (m=${moduleMm} mm, η=${efficiency})`,
      source: 'deterministic',
    })
  }

  function rejectProposal() {
    setActiveProposal(null)
    setProposalDraft('')
    setProposalExtractError('')
    setShowProposalInput(false)
    onPreviewProject?.(null)
  }

  async function cancelRequest() {
    if (!desktopAi || !activeRequestId) return
    cancelledRequest.current = activeRequestId
    await desktopAi.cancelRequest(activeRequestId)
  }

  const descriptor = PROVIDER_DESCRIPTORS[selectedProvider.kind]
  const credStatus = statuses[selectedProvider.id]
  const activeCredStatus = statuses[activeProvider.id]
  const canSend =
    Boolean(desktopAi) &&
    loaded &&
    savedSettings.enabled &&
    Boolean(activeProvider.model.trim()) &&
    (!activeProvider.requiresApiKey || Boolean(activeCredStatus?.hasKey)) &&
    Boolean(prompt.trim()) &&
    !activeRequestId

  return (
    <aside
      className={
        'ai-panel' +
        (subTab === 'settings' ? ' ai-settings-window' : '') +
        (expanded ? ' ai-expanded' : '')
      }
      aria-label={subTab === 'settings' ? 'AI provider settings' : 'AI Assistant'}
      role={subTab === 'settings' ? 'dialog' : undefined}
    >
      <div className="ai-header">
        <h2>
          {subTab === 'settings' ? 'AI Providers' : 'AI Assistant'}
          <span className={'ai-status-pill ' + (settings.enabled ? 'ok' : 'muted')}>
            {settings.enabled ? 'Enabled' : 'Disabled'}
          </span>
        </h2>
        {subTab === 'assistant' && (
          <button onClick={() => setExpanded((v) => !v)}>{expanded ? 'Dock' : 'Expand'}</button>
        )}
        <button
          aria-label="Close AI panel"
          onClick={() => {
            void cancelRequest()
            onClose()
          }}
        >
          ✕
        </button>
      </div>
      <div className="tabs ai-tabs">
        <button aria-pressed={subTab === 'settings'} onClick={() => setSubTab('settings')}>
          Settings
        </button>
        <button aria-pressed={subTab === 'assistant'} onClick={cancelSettings}>
          Assistant
        </button>
      </div>

      {!desktopAi && (
        <p className="warning ai-pad">
          Provider connections and OS credential encryption require the Electron desktop runtime.
          Proposal validation below remains available offline.
        </p>
      )}

      {subTab === 'settings' ? (
        <fieldset className="ai-body ai-config" disabled={settingsBusy || !loaded}>
          <section>
            <label className="ai-check">
              <input
                type="checkbox"
                aria-label="Enable AI features"
                checked={settings.enabled}
                onChange={(e) => setSettings((s) => ({ ...s, enabled: e.target.checked }))}
              />
              <span>Enable AI provider requests</span>
            </label>
            <p className="muted">
              AI is optional. The assembly editor, solver, GLB import, and `.blueprint` persistence
              work offline without any provider or key.
            </p>
          </section>

          <section>
            <div className="ai-row">
              <label className="ai-field">
                <span>Provider profile</span>
                <select
                  aria-label="AI provider"
                  value={selectedProvider.id}
                  onChange={(e) => selectProvider(e.target.value)}
                >
                  {settings.providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.displayName}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                onClick={() => addCustomProvider()}
                disabled={settings.providers.length >= 24}
              >
                + Add profile
              </button>
            </div>

            <div className="ai-row">
              <button
                disabled={settings.providers.length >= 24}
                onClick={() => addCustomProvider(true)}
              >
                Duplicate profile
              </button>
              <button
                disabled={settings.activeProviderId === selectedProvider.id}
                onClick={() => setSettings({ ...settings, activeProviderId: selectedProvider.id })}
              >
                {settings.activeProviderId === selectedProvider.id
                  ? 'Active provider'
                  : 'Set active provider'}
              </button>
            </div>
            <label className="ai-field">
              <span>API protocol</span>
              <select
                aria-label="API protocol"
                value={selectedProvider.kind}
                onChange={(e) =>
                  updateProvider({
                    kind: e.target.value as ProviderConfig['kind'],
                    authHeader: undefined,
                  })
                }
              >
                {Object.values(PROVIDER_DESCRIPTORS).map((d) => (
                  <option key={d.kind} value={d.kind}>
                    {d.kind === 'openai-compatible'
                      ? 'OpenAI-compatible Chat Completions'
                      : d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ai-field">
              <span>Display name</span>
              <input
                aria-label="Provider display name"
                value={selectedProvider.displayName}
                onChange={(e) => updateProvider({ displayName: e.target.value })}
              />
            </label>

            <label className="ai-field">
              <span>Endpoint base URL</span>
              <input
                aria-label="Provider base URL"
                placeholder="https://..."
                value={selectedProvider.baseUrl}
                onChange={(e) => updateProvider({ baseUrl: e.target.value })}
              />
            </label>
            {endpointCheck.ok ? (
              <p className="muted ai-resolved">Request URL · {requestUrl(selectedProvider)}</p>
            ) : (
              <p className="warning">{endpointCheck.message}</p>
            )}

            <div className="ai-row">
              <label className="ai-field">
                <span>Model identifier</span>
                <input
                  aria-label="Provider model"
                  placeholder="Enter or discover model ID"
                  value={selectedProvider.model}
                  onChange={(e) => updateProvider({ model: e.target.value })}
                />
              </label>
              <button
                type="button"
                disabled={
                  !desktopAi ||
                  settingsBusy ||
                  !selectedProvider.capabilities.modelDiscovery ||
                  !endpointCheck.ok
                }
                onClick={() => void testConnection(true)}
                title={
                  selectedProvider.capabilities.modelDiscovery
                    ? 'Query provider model list'
                    : 'Model discovery is disabled for this profile'
                }
              >
                Discover Models
              </button>
            </div>

            {discoveredModels.length > 0 && (
              <label className="ai-field">
                <span>Discovered models ({discoveredModels.length})</span>
                <input
                  aria-label="Search discovered models"
                  placeholder="Search models"
                  value={modelSearch}
                  onChange={(e) => setModelSearch(e.target.value)}
                />
                <select
                  aria-label="Discovered models"
                  value={
                    discoveredModels.includes(selectedProvider.model) ? selectedProvider.model : ''
                  }
                  onChange={(e) => updateProvider({ model: e.target.value })}
                >
                  <option value="" disabled>
                    Select a model…
                  </option>
                  {discoveredModels
                    .filter(
                      (m) =>
                        m === selectedProvider.model ||
                        m.toLowerCase().includes(modelSearch.toLowerCase()),
                    )
                    .map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                </select>
              </label>
            )}

            <p className="muted">{descriptor.notes}</p>
            <div className="ai-caps">
              <code>
                {descriptor.localOnly || (endpointCheck.ok && endpointCheck.isLocal)
                  ? 'Local HTTP'
                  : 'HTTPS required'}
              </code>
              <code>
                Discovery:{' '}
                {selectedProvider.capabilities.modelDiscovery ? 'supported' : 'manual model ID'}
              </code>
              <code>
                JSON schema:{' '}
                {selectedProvider.capabilities.structuredOutput ? 'enabled' : 'disabled'}
              </code>
              <code>Streaming: not enabled</code>
            </div>

            {
              <details className="ai-checks">
                <summary>Advanced capabilities</summary>
                <label className="ai-field">
                  <span>Request timeout (ms)</span>
                  <input
                    type="number"
                    min="5000"
                    max="120000"
                    step="1000"
                    value={selectedProvider.timeoutMs ?? 45000}
                    onChange={(e) => updateProvider({ timeoutMs: Number(e.target.value) })}
                  />
                </label>
                <label className="ai-check">
                  <input
                    type="checkbox"
                    checked={selectedProvider.capabilities.modelDiscovery}
                    onChange={(e) =>
                      updateProvider({
                        capabilities: {
                          ...selectedProvider.capabilities,
                          modelDiscovery: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>Supports model discovery (/models)</span>
                </label>
                <label className="ai-check">
                  <input
                    type="checkbox"
                    disabled={selectedProvider.kind === 'anthropic'}
                    checked={
                      selectedProvider.kind !== 'anthropic' &&
                      selectedProvider.capabilities.structuredOutput
                    }
                    onChange={(e) =>
                      updateProvider({
                        capabilities: {
                          ...selectedProvider.capabilities,
                          structuredOutput: e.target.checked,
                        },
                      })
                    }
                  />
                  <span>Supports strict JSON schema output</span>
                </label>
              </details>
            }
          </section>

          <section>
            <h4>Credentials</h4>
            <label className="ai-field">
              <span>Authentication method</span>
              <select
                aria-label="Authentication method"
                value={selectedProvider.requiresApiKey ? 'key' : 'none'}
                onChange={(e) => updateProvider({ requiresApiKey: e.target.value === 'key' })}
              >
                <option value="key">Static API Key</option>
                <option value="none">No Authentication</option>
              </select>
            </label>
            {selectedProvider.requiresApiKey && (
              <label className="ai-field">
                <span>Authentication header</span>
                <select
                  aria-label="Authentication header"
                  disabled={selectedProvider.kind === 'gemini'}
                  value={
                    selectedProvider.kind === 'gemini'
                      ? 'x-goog-api-key'
                      : (selectedProvider.authHeader ??
                        (selectedProvider.kind === 'anthropic' ? 'x-api-key' : 'bearer'))
                  }
                  onChange={(e) =>
                    updateProvider({ authHeader: e.target.value as ProviderConfig['authHeader'] })
                  }
                >
                  <option value="bearer">Authorization: Bearer</option>
                  <option value="x-api-key">x-api-key</option>
                  <option value="x-goog-api-key">x-goog-api-key</option>
                </select>
              </label>
            )}
            <div className="ai-cred-status">
              <b className={credStatus?.hasKey ? 'ok' : 'bad'}>●</b>
              <span>
                {credStatus?.hasKey
                  ? `Configured (••••••••) · ${
                      credStatus.persistent ? 'Encrypted OS storage' : 'Session-only'
                    }`
                  : selectedProvider.requiresApiKey
                    ? 'API key required (not configured)'
                    : 'No API key configured (optional)'}
              </span>
            </div>
            {!encryptionAvailable && (
              <p className="warning">
                OS credential encryption is unavailable. Entered keys remain in main-process memory
                for this session only and are never written in plaintext.
              </p>
            )}
            <label className="ai-field">
              <span>API key (entered by user, never shown after saving)</span>
              <input
                aria-label="Provider API key"
                type="password"
                autoComplete="off"
                placeholder={credStatus?.hasKey ? 'Enter new key to replace…' : 'Paste API key…'}
                value={apiKeyDraft}
                onChange={(e) => setApiKeyDraft(e.target.value)}
              />
            </label>
            <label className="ai-check">
              <input
                type="checkbox"
                aria-label="Remember API key"
                disabled={!encryptionAvailable}
                checked={encryptionAvailable && rememberKey}
                onChange={(e) => setRememberKey(e.target.checked)}
              />
              <span>Remember key securely on this device</span>
            </label>
            <div className="ai-actions">
              <button
                type="button"
                disabled={!desktopAi || settingsBusy || !apiKeyDraft.trim() || !endpointCheck.ok}
                onClick={() => void saveCredential()}
              >
                Save key
              </button>
              <button
                type="button"
                disabled={!desktopAi || settingsBusy || !credStatus?.hasKey}
                onClick={() => void clearCredential()}
              >
                Clear key
              </button>
            </div>
          </section>

          <section>
            <div className="ai-actions">
              <button
                type="button"
                className="primary"
                disabled={
                  !desktopAi ||
                  settingsBusy ||
                  (Boolean(selectedProvider.baseUrl) && !endpointCheck.ok)
                }
                onClick={() => void (apiKeyDraft.trim() ? saveCredential() : saveSettings())}
              >
                Apply Changes
              </button>
              <button
                type="button"
                disabled={!desktopAi || settingsBusy || !endpointCheck.ok}
                onClick={() => void testConnection(false)}
              >
                Test Connection
              </button>
              <button
                type="button"
                disabled={!desktopAi || settingsBusy}
                onClick={() => void removeProvider()}
              >
                {selectedProvider.builtin ? 'Reset' : 'Remove'}
              </button>
            </div>
            <label className="ai-check">
              <input
                type="checkbox"
                checked={inferenceTest}
                onChange={(e) => setInferenceTest(e.target.checked)}
              />{' '}
              Verify inference (may use credits)
            </label>
            <button onClick={cancelSettings}>Cancel</button>
            {settingsStatus && (
              <p className={settingsStatus.ok ? 'ok ai-msg' : 'warning ai-msg'}>
                {settingsStatus.text}
              </p>
            )}
          </section>
        </fieldset>
      ) : (
        <div className="ai-body">
          <section>
            <label className="ai-field">
              <span>Active provider</span>
              <select
                aria-label="Active request provider"
                value={activeProvider.id}
                onChange={(e) => {
                  const id = e.target.value
                  setSelectedId(id)
                  setSettings((prev) => ({ ...prev, activeProviderId: id }))
                  void saveSettings({ ...savedSettings, activeProviderId: id })
                }}
              >
                {savedSettings.providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.displayName} {p.model ? `(${p.model})` : '(no model)'}
                  </option>
                ))}
              </select>
            </label>
            <button onClick={() => setSubTab('settings')}>Configure Providers</button>
            {!savedSettings.enabled && (
              <button
                disabled={!desktopAi || !loaded || settingsBusy}
                onClick={() => void saveSettings({ ...savedSettings, enabled: true })}
              >
                Enable AI Assistance
              </button>
            )}
          </section>

          <section>
            <h4>External engineering context</h4>
            <label className="ai-check">
              <input
                type="checkbox"
                aria-label="Include engineering context"
                checked={includeContext}
                onChange={(e) => setIncludeContext(e.target.checked)}
              />
              <span>Share authorized assembly context with this provider</span>
            </label>
            {includeContext ? (
              <div className="ai-consent-box">
                <div className="muted">
                  Destination: <strong>{activeProvider.displayName}</strong> (
                  <code>{activeProvider.baseUrl || 'unconfigured'}</code>)
                </div>
                <div className="ai-checks">
                  {(
                    [
                      ['assembly', 'Components & properties'],
                      ['connections', 'Connections'],
                      ['operatingInput', 'Operating conditions'],
                      ['solverResults', 'Solver results'],
                      ['issues', 'Validation issues'],
                      ['selectedOnly', 'Selected component only'],
                    ] as const
                  ).map(([key, label]) => (
                    <label className="ai-check" key={key}>
                      <input
                        type="checkbox"
                        checked={contextScope[key]}
                        onChange={(e) =>
                          setContextScope((s) => ({ ...s, [key]: e.target.checked }))
                        }
                      />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
                <p className="muted">
                  Will send: {contextSummary}. Excludes GLB bytes, textures, filesystem paths, and
                  credentials.
                </p>
              </div>
            ) : (
              <p className="muted">
                No project data will be sent. Connection tests never upload project data.
              </p>
            )}
          </section>

          <section>
            <div className="ai-mode-header">
              <span className="ai-field-label">Assistant mode</span>
              <div className="ai-mode-pills" role="group" aria-label="Assistant mode presets">
                {(
                  [
                    ['explain', 'Explain'],
                    ['design', 'Design'],
                    ['modify', 'Modify / Repair'],
                  ] as const
                ).map(([m, label]) => (
                  <button
                    key={m}
                    type="button"
                    aria-pressed={assistantMode === m}
                    onClick={() => setAssistantMode(m)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <label className="ai-field">
              <select
                aria-label="Assistant mode"
                value={assistantMode}
                onChange={(e) => setAssistantMode(e.target.value as AssistantMode)}
              >
                <option value="explain">Explain</option>
                <option value="design">Design</option>
                <option value="modify">Modify / Repair</option>
              </select>
            </label>
            <p className="muted">{modeDescriptions[assistantMode]}</p>
          </section>

          <section>
            <label className="ai-field">
              <span>System instruction (optional)</span>
              <input
                aria-label="System instruction"
                placeholder="e.g. Concise mechanical engineering review"
                value={systemInstruction}
                onChange={(e) => setSystemInstruction(e.target.value)}
              />
            </label>
            <label className="ai-field">
              <span>Request</span>
              <textarea
                aria-label="AI prompt"
                rows={3}
                placeholder={
                  assistantMode === 'design'
                    ? 'Describe target speeds, torque, stages, and components…'
                    : assistantMode === 'modify'
                      ? 'Describe the repair or modification to the current assembly…'
                      : 'Ask a question or request a design check…'
                }
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
              />
            </label>
            <div className="ai-actions">
              <button
                type="button"
                className="primary"
                disabled={!canSend}
                onClick={() => void sendRequest()}
              >
                {activeRequestId ? 'Sending…' : 'Send'}
              </button>
              <button
                type="button"
                disabled={!activeRequestId}
                onClick={() => void cancelRequest()}
              >
                Cancel
              </button>
              <button type="button" onClick={() => setShowProposalInput((v) => !v)}>
                {showProposalInput ? 'Hide proposal JSON' : 'Preview proposal'}
              </button>
            </div>
            {requestError && <p className="warning ai-msg">{requestError}</p>}
          </section>

          <section className="ai-designer-section">
            <div className="ai-section-head">
              <h4>Transmission designer</h4>
              <button
                type="button"
                aria-expanded={designerOpen}
                onClick={() => setDesignerOpen((v) => !v)}
              >
                {designerOpen ? 'Hide' : 'Open'}
              </button>
            </div>
            {designerOpen && (
              <div className="ai-designer-body">
                <p className="muted">
                  Deterministic offline spur-gear sizing &amp; CAD assembly builder (no AI
                  required).
                </p>
                <div className="ai-grid-2">
                  <label className="ai-field">
                    <span>Input RPM</span>
                    <input
                      ref={designerInputRef}
                      aria-label="Design input RPM"
                      type="number"
                      step="any"
                      value={designInputRpm}
                      onChange={(e) => setDesignInputRpm(e.target.value)}
                    />
                  </label>
                  <label className="ai-field">
                    <span>Output RPM</span>
                    <input
                      aria-label="Design output RPM"
                      type="number"
                      step="any"
                      value={designOutputRpm}
                      onChange={(e) => setDesignOutputRpm(e.target.value)}
                    />
                  </label>
                  <label className="ai-field">
                    <span>Torque (N·m)</span>
                    <input
                      aria-label="Design input torque"
                      type="number"
                      min="0"
                      step="any"
                      value={designTorqueNm}
                      onChange={(e) => setDesignTorqueNm(e.target.value)}
                    />
                  </label>
                  <label className="ai-field">
                    <span>Stages</span>
                    <select
                      aria-label="Design stages"
                      value={designStages}
                      onChange={(e) => setDesignStages(e.target.value as 'auto' | '1' | '2')}
                    >
                      <option value="auto">Auto (1 or 2)</option>
                      <option value="1">1 stage</option>
                      <option value="2">2 stages</option>
                    </select>
                  </label>
                  <label className="ai-field">
                    <span>Module (mm)</span>
                    <input
                      aria-label="Design module"
                      type="number"
                      min="0.1"
                      max="20"
                      step="any"
                      value={designModuleMm}
                      onChange={(e) => setDesignModuleMm(e.target.value)}
                    />
                  </label>
                  <label className="ai-field">
                    <span>Efficiency</span>
                    <input
                      aria-label="Design efficiency"
                      type="number"
                      min="0"
                      max="1"
                      step="0.01"
                      value={designEfficiency}
                      onChange={(e) => setDesignEfficiency(e.target.value)}
                    />
                  </label>
                </div>
                {project.instances.length > 0 && (
                  <label className="ai-check">
                    <input
                      type="checkbox"
                      aria-label="Replace existing assembly"
                      checked={designReplaceExisting}
                      onChange={(e) => setDesignReplaceExisting(e.target.checked)}
                    />
                    <span>Replace current assembly ({project.instances.length} parts)</span>
                  </label>
                )}
                <div className="ai-actions">
                  <button type="button" onClick={generateDeterministicCandidate}>
                    Generate candidate
                  </button>
                </div>
                {designError && <p className="warning ai-msg">{designError}</p>}
                {designCandidate && (
                  <div className="ai-consent-box">
                    <div className="ai-badge-row">
                      <span className="ai-badge ai-badge-det">DETERMINISTIC DESIGN</span>
                      <span className="eyebrow">Deterministic design candidate</span>
                    </div>
                    <div className="muted">
                      {designCandidate.stages
                        .map(
                          (s) =>
                            `${s.driverTeeth}T→${s.drivenTeeth}T (${Number(s.ratio.toFixed(3))}:1)`,
                        )
                        .join(' + ')}{' '}
                      · {Number(designCandidate.achievedRatio.toFixed(4))}:1 ·{' '}
                      {Number(designCandidate.summary.outputRpm.toFixed(3))} rpm ·{' '}
                      {Number(designCandidate.summary.outputTorqueNm.toFixed(3))} N·m ·{' '}
                      {Number(designCandidate.summary.outputPowerW.toFixed(6))} W
                    </div>
                  </div>
                )}
              </div>
            )}
          </section>

          {response && responseMode === 'explain' && (
            <section>
              <div className="ai-badge-row">
                <span className="ai-badge ai-badge-ai">AI SUGGESTION</span>
                <span className="ai-badge ai-badge-muted">UNVERIFIED</span>
              </div>
              <pre className="ai-response">{response.text}</pre>
              <p className="muted">
                Model: {response.model}
                {response.usage?.totalTokens !== undefined
                  ? ` · ${response.usage.totalTokens} tokens`
                  : ''}
              </p>
            </section>
          )}

          {approvedNotice?.revision === currentRevision && !proposalValidation && (
            <section className="ai-approved-banner">
              <div className="ai-section-head">
                <div className="ai-badge-row">
                  <span className="ai-badge ai-badge-approved">APPROVED</span>
                  <span className="ai-badge ai-badge-muted">
                    {approvedNotice.source === 'deterministic'
                      ? 'DETERMINISTIC DESIGN'
                      : 'AI SUGGESTION'}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Dismiss approved notice"
                  onClick={() => setApprovedNotice(null)}
                >
                  ✕
                </button>
              </div>
              <p className="muted">{approvedNotice.explanation}</p>
            </section>
          )}

          {(showProposalInput || proposalValidation || proposalExtractError || engineeringMessage) && (
            <section ref={reviewRef}>
              <h4>Proposal validation & approval</h4>
              {engineeringMessage && <p role="status">{engineeringMessage}</p>}
              {showProposalInput && (
                <>
                  <p className="muted">
                    Current revision: <code>{currentRevision}</code>
                  </p>
                  <textarea
                    aria-label="Proposal JSON"
                    rows={4}
                    placeholder="Paste structured EngineeringProposal JSON to validate and preview…"
                    value={proposalDraft}
                    onChange={(e) => setProposalDraft(e.target.value)}
                  />
                </>
              )}
              {proposalExtractError && <p className="warning ai-msg">{proposalExtractError}</p>}
              {proposalValidation && (
                <div className="ai-proposal-preview">
                  {proposalValidation.parseError && (
                    <p className="warning">{proposalValidation.parseError}</p>
                  )}
                  {proposalValidation.proposal && (
                    <>
                      {activeProposal?.objective && !proposalDraft.trim() && (
                        <p className="muted ai-objective">
                          <strong>Objective:</strong> {activeProposal.objective}
                        </p>
                      )}
                      <div className="ai-badge-row">
                        {activeProposal?.source === 'deterministic' && !proposalDraft.trim() ? (
                          <span className="ai-badge ai-badge-det">DETERMINISTIC DESIGN</span>
                        ) : (
                          <span className="ai-badge ai-badge-ai">AI SUGGESTION</span>
                        )}
                        <span className="ai-badge ai-badge-preview">
                          PROPOSAL PREVIEW (NOT APPLIED)
                        </span>
                      </div>
                      <p>{proposalValidation.proposal.explanation}</p>
                      {activeProposal?.boundary && <p role="status">Validated and ready for approval.</p>}
                      {!!activeProposal?.assumptions?.length && !proposalDraft.trim() && (
                        <div className="ai-delta-summary">
                          <strong>Design assumptions</strong>
                          <ul>{activeProposal.assumptions.map((value) => <li key={value}>{value}</li>)}</ul>
                        </div>
                      )}
                      {proposalChanges && (
                        <div className="ai-delta-summary">
                          <div>
                            <strong>Changes:</strong> +{proposalChanges.addedComponents.length} / ~
                            {proposalChanges.modifiedComponents.length} / -
                            {proposalChanges.removedComponents.length} parts · +
                            {proposalChanges.addedConnections.length} / -
                            {proposalChanges.removedConnections.length} connections
                            {proposalChanges.inputChanged ? ' · operating input updated' : ''}
                          </div>
                          {proposalChanges.addedComponents.length > 0 && (
                            <div className="muted">
                              Added:{' '}
                              {proposalChanges.addedComponents
                                .map((c) => `${c.name} (${c.definitionId})`)
                                .join(', ')}
                            </div>
                          )}
                          {proposalChanges.modifiedComponents.length > 0 && (
                            <div className="muted">
                              Modified:{' '}
                              {proposalChanges.modifiedComponents
                                .map((c) => `${c.name} [${c.changes.join(', ')}]`)
                                .join(', ')}
                            </div>
                          )}
                          {proposalChanges.removedComponents.length > 0 && (
                            <div className="muted">
                              Removed:{' '}
                              {proposalChanges.removedComponents
                                .map((c) => `${c.name} (${c.definitionId})`)
                                .join(', ')}
                            </div>
                          )}
                          {proposalChanges.destructiveWarnings.length > 0 && (
                            <ul className="ai-op-list">
                              {proposalChanges.destructiveWarnings.map((warn, idx) => (
                                <li key={idx} className="warning">
                                  ! {warn}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                      <details open={!proposalValidation.valid}>
                        <summary>Operation details ({proposalValidation.operationPreviews.length})</summary>
                        <ul className="ai-op-list">
                          {proposalValidation.operationPreviews.map((op) => (
                            <li key={op.index} className={op.valid ? 'ok' : 'bad'}>
                              {op.valid ? '✓' : '✗'} {op.summary}
                              {op.error ? ` — ${op.error}` : ''}
                            </li>
                          ))}
                        </ul>
                      </details>
                      {proposalValidation.simulatedAnalysis && (
                        <div className="ai-solver-preview">
                          <div className="muted">
                            Deterministic preview:{' '}
                            <strong>{proposalValidation.simulatedAnalysis.status}</strong>
                            {proposalValidation.simulatedAnalysis.result
                              ? ` · ${Number(
                                  proposalValidation.simulatedAnalysis.result.ratio.toFixed(6),
                                )}:1 · ${Number(
                                  proposalValidation.simulatedAnalysis.result.outputRpm.toFixed(6),
                                )} rpm · ${Number(
                                  proposalValidation.simulatedAnalysis.result.outputTorqueNm.toFixed(
                                    6,
                                  ),
                                )} N·m`
                              : ''}
                          </div>
                          {proposalValidation.simulatedAnalysis.result && (
                            <div className="muted">
                              Input power:{' '}
                              {Number(
                                proposalValidation.simulatedAnalysis.result.inputPowerW.toFixed(6),
                              )}{' '}
                              W · Output power:{' '}
                              {Number(
                                proposalValidation.simulatedAnalysis.result.outputPowerW.toFixed(6),
                              )}{' '}
                              W
                            </div>
                          )}
                          {proposalValidation.simulatedAnalysis.stages.length > 0 && (
                            <div className="muted">
                              Stages:{' '}
                              {proposalValidation.simulatedAnalysis.stages
                                .map(
                                  (s, idx) =>
                                    `${idx + 1}) ${Number(s.ratio.toFixed(3))}:1 (${Number(
                                      s.outputRpm.toFixed(3),
                                    )} rpm)`,
                                )
                                .join(' · ')}
                            </div>
                          )}
                          {proposalValidation.simulatedAnalysis.issues.length > 0 && (
                            <ul className="ai-op-list">
                              {proposalValidation.simulatedAnalysis.issues.map((issue, idx) => (
                                <li
                                  key={idx}
                                  className={issue.severity === 'error' ? 'bad' : 'warning'}
                                >
                                  {issue.severity === 'error' ? '✗' : '!'} {issue.message}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}
                      <div className="ai-actions">
                        {onPreviewProject && (
                          <button
                            type="button"
                            aria-pressed={Boolean(previewActive)}
                            disabled={
                              !proposalValidation.valid ||
                              proposalValidation.stale ||
                              !proposalValidation.simulatedProject ||
                              !proposalValidation.simulatedAnalysis
                            }
                            onClick={() => {
                              if (previewActive) {
                                onPreviewProject(null)
                              } else if (
                                proposalValidation.simulatedProject &&
                                proposalValidation.simulatedAnalysis
                              ) {
                                onPreviewProject({
                                  project: proposalValidation.simulatedProject,
                                  analysis: proposalValidation.simulatedAnalysis,
                                })
                              }
                            }}
                          >
                            Preview in 3D
                          </button>
                        )}
                        <button
                          type="button"
                          className="primary"
                          disabled={!proposalValidation.valid || proposalValidation.stale}
                          onClick={() => {
                            const approvedExplanation = proposalValidation.proposal!.explanation
                            const approvedSource =
                              activeProposal?.source === 'deterministic' && !proposalDraft.trim()
                                ? 'deterministic'
                                : 'ai'
                            onPreviewProject?.(null)
                            const revision = onApplyProposal(proposalValidation.proposal)
                            if (!revision) return
                            setApprovedNotice({
                              revision,
                              explanation: approvedExplanation,
                              source: approvedSource,
                              time: new Date().toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                                second: '2-digit',
                              }),
                            })
                            setActiveProposal(null)
                            setProposalDraft('')
                            setProposalExtractError('')
                            setShowProposalInput(false)
                          }}
                        >
                          Approve & Apply
                        </button>
                        <button type="button" onClick={rejectProposal}>
                          Reject
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </section>
          )}

          {history.length > 0 && (
            <section>
              <div className="ai-section-head">
                <h4>Session history ({history.length}/8)</h4>
                <button type="button" onClick={() => setHistory([])}>
                  Clear history
                </button>
              </div>
              <ul className="ai-history-list">
                {history.map((entry) => (
                  <li key={entry.id}>
                    <div className="muted">
                      <code>{entry.time}</code> · <strong>{entry.mode}</strong> · {entry.provider} (
                      {entry.model})
                    </div>
                    <div className="ai-history-prompt">{entry.prompt}</div>
                    <div className="muted">{entry.summary}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </aside>
  )
}
