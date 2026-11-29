# Blueprint AI engineering assistant

## Current workflow

**Design** accepts plain-language spur transmission requirements in an empty assembly. Try “Create a gearbox that halves the input speed” or “Make a two-stage gearbox that reduces 1200 RPM to 200 RPM with shafts and bearings.” Use **Modify / Repair** with explicit project context consent for “Change the input speed to 900 RPM without changing the gears” or “Fix the incorrect gear center distance.” **Explain** returns readable text.

The provider sends compact version 1 requirements. Blueprint creates canonical parts, poses, ports and connections, then checks the result using the deterministic solver. A valid candidate automatically opens a non-destructive 3D preview and reveals the review. **Approve & Apply** commits one undoable edit. **Reject** restores the viewport to the original assembly. Raw editor commands are available through the advanced proposal input.

Review discloses applied defaults, including 1200 RPM input, 1 N·m torque, ideal efficiency and a 2 mm module. An output RPM without a specified direction is a magnitude. The number of meshes determines rotation direction. Supported designs include a simple pair, a linear idler train and a two-stage compound gearbox. Use the editor for exact compound-stage tooth counts or repairs that require moving multiple mechanically coupled parts. Explanations and unsupported requests never create an editable assembly.

The contract in `src/core/ai/engineeringIntent.ts` keeps provider output separate from execution. Gemini receives a flat schema through `responseJsonSchema`. OpenAI-compatible strict mode represents optional fields as nullable. Ollama uses its native schema format. Text-only providers use bounded JSON extraction. If a model cannot use schema output, turn it off in the provider's advanced settings and send the request again. Each path leads to the same local validation.

Blueprint captures the authoritative project, its revision, the active provider and context authorization before sending. A project edit, Undo or Redo, project replacement, provider change or consent change invalidates an in-flight response. Accepted provider operations get application-owned IDs and the captured revision. Advanced pasted proposals retain their supplied revision.

Earlier live desktop verification used one Gemini model-list request and five generation requests. `gemini-4-hydrogen` generated and previewed a 2:1 pair, a 6:1 compound gearbox with shafts and bearings, and a speed-only change that preserved all parts and connections. `gemini-3.5-flash-lite` generated the same valid 2:1 design from the same plain-language prompt and returned readable Explain output. The saved compound gearbox reopened and ran with AI disabled. These results establish the tested model and workflow combinations. Other adapters retain mock coverage.

## Original command-based workflow and engineering reference

Blueprint's AI engineering assistant extends the offline assembly editor and provider infrastructure with guided engineering modes, registry-derived prompts, deterministic spur transmission sizing, non-destructive 3D proposal preview, and single-step undoable application.

> **AI designs; deterministic math verifies.** AI responses are treated as untrusted proposals. Every edit is schema-checked, simulated on a snapshot against [frames.ts](../src/core/connections/frames.ts) and [network.ts](../src/simulation/mechanical/network.ts), and previewed before the user chooses **Approve & Apply**.

## Assistant modes and capabilities

In [AiPanel.tsx](../src/renderer/ai/AiPanel.tsx), the **Assistant** tab provides three modes (`AssistantMode = 'explain' | 'design' | 'modify'` in [engineeringPrompt.ts](../src/core/ai/engineeringPrompt.ts)):

| Mode | Purpose | System prompt & schema behavior in `AiPanel.tsx` |
| --- | --- | --- |
| **Explain** (`explain`) | Plain-language kinematics, solver diagnostics, and engineering trade-offs. | Sends only the user's optional system instruction (if entered) without attaching `getProposalJsonSchema()`. If a provider returns a valid structured `EngineeringProposal` anyway, it is still parsed for preview. (`buildEngineeringSystemPrompt('explain')` is also exported for callers that want the full registry-grounded explain prompt.) |
| **Design** (`design`) | Synthesizes a complete, solver-valid assembly using `add` with `ref`, `pose`, `properties`, `connect`, and `input`. | Attaches `buildEngineeringSystemPrompt('design')` (plus any optional user instruction, bounded to `16000` characters per `AiRequestPayload`) and attaches `getProposalJsonSchema()` when `capabilities.structuredOutput` is enabled. |
| **Modify / Repair** (`modify`) | Proposes minimal targeted edits referencing existing instance and connection IDs (plus `ref` for newly added parts). | Attaches `buildEngineeringSystemPrompt('modify')` (plus any optional user instruction, bounded to `16000` characters) and attaches `getProposalJsonSchema()` when `capabilities.structuredOutput` is enabled. |

Additional assistant capabilities:

- **Session history**: Keeps up to `8` recent prompts and summaries in component memory (`Session history (N/8)` with **Clear history**); never written to `.blueprint` files.
- **Manual proposal inspection**: **Preview proposal** lets users paste or inspect an `EngineeringProposal` v1 JSON payload directly, including offline in Chromium browser preview mode.
- **Offline deterministic Transmission designer**: Built-in `designSpurTransmission` / `buildTransmissionProposal` helper that requires no AI provider, network access, or API key. Can also be opened directly from the empty-assembly quick-start **AI Designer** button (`AiLaunchIntent` opens the **Assistant** tab in `design` mode with **Transmission designer** expanded).
- **Provenance & verification badges**: The header shows `Enabled` / `Disabled`; raw provider responses display `AI SUGGESTION` and `UNVERIFIED`; deterministic designer candidates display `DETERMINISTIC DESIGN`; candidate previews display `DETERMINISTIC DESIGN` or `AI SUGGESTION` alongside `PROPOSAL PREVIEW (NOT APPLIED)`; and applied proposals show an `APPROVED` banner with their source badge.

## How design and modify requests work

### 1. Registry-derived system prompt (`buildEngineeringSystemPrompt`)

`buildEngineeringSystemPrompt(mode)` in [engineeringPrompt.ts](../src/core/ai/engineeringPrompt.ts) dynamically builds instructions from live application contracts so the prompt never drifts from the registry or solver:

- **Coordinates and units**: Right-handed Z-up world frame, millimetres (`mm`), intrinsic XYZ Euler angles in degrees (`deg`), local `+Z` rotation axis for rotary parts, `rpm`, `N·m`, and `W`.
- **Port frames and connection rules** ([frames.ts](../src/core/connections/frames.ts)):
  - `spur.v1`, `shaft.v1`, `bearing.v1`, and `coupling.v1` ports center at `pose.position` and span `[-length/2, +length/2]` along local `+Z` (`faceWidthMm` for `spur.v1`, `lengthMm` otherwise).
  - `drive.v1` port `output` spans local `Z = [+d, +2*d]` (center at `position + 1.5*d*axis`, length `d`, where `d = diameterMm`).
  - `external-mesh` connects two `spur.v1` `mesh` ports with identical `moduleMm` (tolerance `1e-9`), `pressureAngleDeg = 20`, parallel/anti-parallel axes (`1 - |dot| <= 1e-10`), radial center distance `(z1 + z2) * moduleMm / 2` (tolerance `1e-6` mm), and axial overlap `> 1e-6` mm.
  - `shaft-bore` connects a shaft port (`shaft.v1` `journal` or `drive.v1` `output`) and a bore port (`spur.v1`, `bearing.v1`, or `coupling.v1` `bore`) with matching nominal diameter (tolerance `1e-6` mm), coaxial axes (radial offset `<= 1e-6` mm), axial overlap `> 1e-6` mm, and **no** `efficiency` field.
- **Solver rules** ([network.ts](../src/simulation/mechanical/network.ts)): Serial rotational network with at most one `drive.v1` source (or legacy 2-gear implicit pair), no closed rigid/mesh loops, no branching torque splits, and no disconnected rotating components. `bearing.v1` is stationary structural support; `plate.v1` and accessories are metadata only. Gears with `teeth < 17` emit a `gear.undercut` warning, and `boreMm < moduleMm * (teeth - 2.5)` is enforced.
- **Native library and catalog presets**: Dynamically enumerates `library.list()` (excluding `imported.v1`, including ports, defaults, units, and numeric bounds via `z.toJSONSchema`) and `catalog()` presets.

### 2. Structured JSON schema vs bounded text extraction fallback

1. **Structured output path**: When the active provider has `capabilities.structuredOutput = true` in `Design` or `Modify / Repair` mode, `AiPanel.tsx` sends `getProposalJsonSchema()` as `structuredSchema`. `getProposalJsonSchema()` emits a strict JSON Schema (`additionalProperties: false`, native `definitionId` enum excluding `imported.v1`, `1..48` operations) wired to Gemini (`responseMimeType: 'application/json'`, `responseJsonSchema`), OpenAI / LM Studio / compatible (`response_format.type = 'json_schema'`, `strict: true`), or Ollama (`format`).
2. **Bounded text fallback (`extractProposalFromText`)**: When `response.structured` is absent (or fails `EngineeringProposal.safeParse`) in `Design` or `Modify / Repair` mode, `AiPanel.tsx` calls `extractProposalFromText(response.text)` in [engineeringPrompt.ts](../src/core/ai/engineeringPrompt.ts):
   - Never executes or evaluates code (`JSON.parse` only).
   - Rejects inputs over `512 KiB` (`maxExtractionInputBytes`).
   - Scans up to `64` candidate JSON objects (`maxCandidateObjects`) across raw full-text `{...}`, fenced markdown blocks (` ```json ... ``` ` / ` ``` ... ``` `), and balanced `{...}` substrings embedded in prose.
   - Enforces the `96 KiB` (`maxProposalBytes`) limit per candidate and returns the first object passing `EngineeringProposal.safeParse`.
   - If no valid proposal is found, `AiPanel.tsx` reports the extraction error and leaves the assembly unchanged.

## Engineering context consent boundary

Sharing project state with an AI provider is strictly opt-in and enforced in both the renderer and Electron main:

- **Default off**: **Include engineering context** starts unchecked (`false`), and **Test connection** / **Discover** never send project data.
- **Explicit destination & scope**: Checking **Include engineering context** displays the active provider name and exact destination URL (`activeProvider.baseUrl`) along with granular scope toggles (`assembly`, `connections`, `operatingInput`, `solverResults`, `issues`, `selectedOnly`).
- **Sanitized context payload** (`buildEngineeringContext` in [context.ts](../src/core/ai/context.ts)): Includes `version: 1`, `projectId`, `projectName`, `projectRevision`, `selectedInstanceId`, and chosen engineering metadata. It **excludes** GLB bytes, textures, `.blueprint` binary containers, local filesystem paths, and credentials.
- **Automatic revocation**: Changing the active provider or editing its endpoint URL automatically resets `includeContext` to `false` in `AiPanel.tsx`.
- **Main-process enforcement** ([ai-service.cts](../src/main/ai-service.cts)): `ai:send-request` rejects any payload carrying `context` with `consent-required` unless `contextConsent.granted === true`, `contextConsent.providerId === provider.id`, and `contextConsent.endpoint === provider.baseUrl`.

## Proposal structure (`EngineeringProposal` v1)

Defined in [proposals.ts](../src/core/ai/proposals.ts) with strict Zod objects (`.strict()`):

- **Envelope**: `{ version: 1, proposalId, baseRevision, explanation, operations }`.
- **Conservative limits**: At most `maxProposalOperations = 48` operations and `maxProposalBytes = 96 * 1024` (`96 KiB` UTF-8 serialized JSON).
- **Staleness guard**: `validateProposal` requires `proposal.baseRevision === projectRevision(currentProject)` (a deterministic 64-bit FNV-1a-pair token over project metadata, instances, connections, and `input`). Proposals generated for an older project state are flagged `stale: true` and blocked from preview or application.
- **Allowlisted operations** (executed exclusively via `src/editor/commands.ts` `execute`):
  1. `add`: `{ type: 'add', definitionId, presetId?, name?, ref?, pose?, properties? }`. Forbids `imported.v1`, validates `presetId` against `catalog()`, validates `pose` (`StrictPose`), and validates `properties` strictly against `library.get(definitionId).schema` (rejecting unknown keys or out-of-range dimensions).
  2. `rename`: `{ type: 'rename', id, name }`.
  3. `properties`: `{ type: 'properties', id, properties }` (merged and strictly validated through the definition's schema).
  4. `pose`: `{ type: 'pose', id, pose }`.
  5. `connect`: `{ type: 'connect', connection: { id, kind, driver, driven, efficiency? } }` (assessed by `execute` via `assess`).
  6. `disconnect`: `{ type: 'disconnect', id }`.
  7. `remove`: `{ type: 'remove', id }` (removing an instance removes incident connections in the same command).
  8. `input`: `{ type: 'input', input: { version: 1, inputRpm, torqueNm, efficiency } }`.
- **`add` `ref` chaining**: When `add` specifies `ref`, `validateProposal` and `applyProposal` map `ref -> newly generated instance UUID` (rejecting duplicate `ref` values or a `ref` that collides with an existing instance ID). Subsequent `rename`, `properties`, `pose`, `remove`, and `connect` (`driver.instanceId` / `driven.instanceId`) operations in the same proposal can target that `ref` directly. `ProposalValidationResult.resolvedRefs` exposes the mapping.
- **Diff and warning summary (`summarizeProposalChanges`)**: Compares the current project against `validation.simulatedProject` (or best-effort op inspection when validation fails) to report `addedComponents`, `modifiedComponents` (`name`, `properties`, `pose`), `removedComponents`, `addedConnections`, `removedConnections` (explicit `disconnect` vs cascading component removal), `inputChanged`, and `destructiveWarnings` (including warnings when component removal drops an unused `visualAssetId` GLB asset).

## Deterministic transmission designer

[transmissionDesign.ts](../src/core/ai/transmissionDesign.ts) provides an offline, deterministic spur-gear transmission synthesizer (`designSpurTransmission(spec)` and `buildTransmissionProposal(spec, baseRevision, currentProject?)`), also exposed in `AiPanel.tsx` under **Transmission designer**.

- **Supported configurations**: 1- or 2-stage external spur gearboxes (`stages: 1 | 2` or auto-selected from `targetOutputRpm` sign / `targetRatio`).
  - Opposite-sign `inputRpm` and `targetOutputRpm` require `1` stage (odd external meshes reverse direction).
  - Same-sign `inputRpm` and `targetOutputRpm` require `2` stages (even external meshes preserve direction).
- **Parameters and defaults**:
  - `inputRpm`, `targetOutputRpm` and/or `targetRatio` (strictly positive), `inputTorqueNm` (default `1`, `>= 0`).
  - `minTeeth` (default `17`, allowed `3..200`), `maxTeeth` (default `120`, allowed `3..200`), `moduleMm` (default `2`, `[0.1, 20]`), `faceWidthMm` (default `8`, `(0, 200]`), `efficiency` (default `1`, `[0, 1]`), and optional `stageEfficiencies` (`1` or `2` numbers in `[0, 1]`).
  - `boreMm` defaults to `10` mm when `10 < rootMm` of `minTeeth` (otherwise `max(0.1, rootMm * 0.4)` rounded to 2 decimals); candidate tooth counts are filtered so `boreMm < dimensions(...).rootMm`.
- **Scoring and exact port/frame positioning**:
  - Finds exact integer tooth ratios within tolerance `1e-9 * max(1, targetRatio)`, preferring non-undercut tooth counts (`>= 17`, then `>= 20`), clean stage ratios, balanced stage split, and smaller total tooth counts.
  - Positions a complete assembly (`drive.v1`, `coupling.v1`, `shaft.v1`, `bearing.v1`, `spur.v1` — plus countershaft, countershaft bearing, second pinion, and output wheel in 2-stage designs) along world X/Z with `drive.v1` output span `[+d, +2*d]` aligned into the coupling bore, driven gear tooth phase `180 / drivenTeeth` degrees, radial center spacing `((z1 + z2) * moduleMm) / 2`, and stage-2 axial offset `zStage2 = faceWidthMm + 12` (`20` mm for `faceWidthMm = 8`).
  - Verifies every connection with `portFrame` / `relativePorts` (`verifyPortGeometry`) and validates the complete assembly through `solveNetwork` (`status === 'solved'`) and `validateProposal`.
  - **Reference example**: `1200 -> 200 RPM @ 1 N·m` (`m = 2 mm`, `η = 1`) yields a 2-stage gearbox: `20T->40T` (`2:1`, `-600 rpm`) + `20T->60T` (`3:1`, `+200 rpm`) = `6:1` overall, `6 N·m`, `125.663706 W`.
- **Unsupported / invalid cases**: Returns structured failure codes (`invalid-input`, `unsupported-stages`, `unsupported-direction`, `unachievable-ratio`, `invalid-geometry`, `solver-rejected`) for non-finite inputs, negative torque, `>2` stages, stage/direction mismatches, insufficient bore/root clearance, or unachievable exact integer tooth ratios (such as irrational ratios or ratios outside integer bounds).

## Proposal preview, approval, undo/redo, and persistence

1. **Pre-approval deterministic preview**: Every candidate proposal (from AI output, pasted JSON, or the deterministic **Transmission designer**) displays its change diff (`+parts / ~modified / -removed`), destructive warnings, per-operation checklist, and `solveNetwork` status/metrics before any project edit occurs.
2. **Non-destructive 3D preview (`PROPOSAL PREVIEW (NOT APPLIED)`)**: Clicking **Preview in 3D** passes `{ project: simulatedProject, analysis: simulatedAnalysis }` to [Workspace.tsx](../src/renderer/workspace/Workspace.tsx) and [Viewport.tsx](../src/renderer/viewport/Viewport.tsx). The viewport displays `Proposal preview` in the viewport bar and the `PROPOSAL PREVIEW (NOT APPLIED)` banner on the stage, disables selection/transform edits on the preview mesh, keeps the authoritative node list and dirty state untouched, and exits preview automatically on **Reject**, **Approve & Apply**, or revision change.
3. **Single-step undo/redo and rollback**: Clicking **Approve & Apply** runs `applyProposal(state, proposal)`, committing all operations as a single entry in the editor's `past` history stack (up to 100 entries) and clearing `future`. One **Undo** (`Ctrl+Z`) restores the exact prior assembly; one **Redo** (`Ctrl+Y` / `Ctrl+Shift+Z`) reapplies it. If any operation fails during application, `applyProposal` throws before modifying `state`.
4. **`.blueprint` persistence**: Applied AI-generated assemblies are ordinary `EngineeringProject` v3 components and connections. They animate in transport playback, save cleanly to `.blueprint` files (`BLUPROJ\0`), and reopen offline without requiring AI settings, network access, or stored credentials.

## Supported mechanical design limitations and validation scope

- **Supported mechanical domain**:
  - Serial external spur-gear networks (`pressureAngleDeg = 20`, `profileShift = 0`, integer teeth `3..200`, `moduleMm` `0.1..20`, `faceWidthMm` `(0, 200]`) with coaxial `shaft-bore` fits, stationary `bearing.v1` supports, and at most one `drive.v1` source.
  - `designSpurTransmission` is limited to `1` or `2` stages and exact integer tooth ratios within `minTeeth..maxTeeth`.
  - No closed loops, branching torque splits, planetary/helical/bevel/worm gears, or `imported.v1` synthesis in proposals.
- **Mathematical verification vs physical validation**:
  - **Mathematical verification** (`validateProposal`, `verifyPortGeometry`, `solveNetwork`) confirms schema conformance, nominal geometric compatibility (module, 20° pressure angle, radial spacing, coaxial alignment, axial overlap), kinematic speed/sign, ideal torque/power propagation, and `teeth < 17` undercut warnings.
  - **Physical validation is not performed**: Blueprint does **not** certify gear tooth bending/contact stress (AGMA/ISO), fatigue life, thermal balance, lubrication, dynamic inertia/acceleration, backlash/manufacturing tolerances, shaft deflection, bearing load ratings, or 3D housing/body collision clearance.

## Endpoint and DNS security hardening

All AI HTTP requests execute in Electron main (`src/main/ai-service.cts`) using validation helpers from `src/core/ai/endpoints.ts`:

- **Endpoint & obfuscated IP blocking (`endpoints.ts`)**:
  - Strips trailing dots on hostnames (blocking `metadata.google.internal.`, `service.local.`, etc.) and inspects the raw host before `URL` normalization.
  - Exports `isBlockedIpAddress(ip)` and `isLoopbackHost(hostname)`: rejects integer, hex, octal, and shorthand IPv4 encodings (`2130706433`, `0x7f000001`, `0177.0.0.1`, `0x7f.1`, `127.1`), unspecified/private/CGNAT/link-local/benchmarking/multicast IPv4 ranges (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8` except explicit `127.0.0.1`, `169.254.0.0/16`, `172.16.0.0/12`, `192.0.0.0/24`, `192.168.0.0/16`, `198.18.0.0/15`, `224.0.0.0/4`, `240.0.0.0/4`), and IPv6 zone IDs, loopback/unspecified (`::1`, `::`), IPv4-mapped (`::ffff:0:0/96`), IPv4-translated (`::ffff:0:0:0/96`), IPv4-compatible (`::/96`), NAT64 (`64:ff9b::/96`, `64:ff9b:1::/48`), 6to4 (`2002::/16`), link-local (`fe80::/10`), site-local (`fec0::/10`), ULA (`fc00::/7`), multicast (`ff00::/8`), and discard (`100::/64`) addresses.
  - Keeps explicit loopback endpoints (`localhost`, `127.0.0.1`, `[::1]`) allowed for local HTTP servers (`ollama`, `lmstudio`, or local `openai-compatible`), while requiring HTTPS for remote providers.
- **DNS rebinding and HTTP transport guards (`ai-service.cts`)**:
  - `assertSafeEndpointDns` resolves remote hostnames via `dns.lookup(normalizedHost, { all: true })` before `fetch` executes and fails closed (`unsafe-endpoint`) if resolution returns no addresses or if **any** returned IP matches `isBlockedIpAddress` or `isLoopbackHost` (including mixed public + private DNS records).
  - Enforces `redirect: 'manual'` (blocking all `3xx` / `opaqueredirect` responses), a `45`-second timeout, a `2 MiB` bounded response reader (`oversized-response`), and `redactSecrets` on error messages.

## Provider compatibility and verification status

- **Provider compatibility**:
  - Remote providers must use HTTPS on public DNS; local HTTP is restricted to `localhost`, `127.0.0.1`, or `[::1]`.
  - Providers with `capabilities.structuredOutput` enabled receive `getProposalJsonSchema()` (`strict: true` for OpenAI-compatible/LM Studio, `responseJsonSchema` with a reduced operation schema for Gemini, `format` for Ollama). Providers without strict JSON schema support should disable **Supports strict JSON schema output** so Blueprint sends plain instructions and parses responses via `extractProposalFromText`.
  - Streaming (`stream: true`) is not enabled; responses must complete within `45 s` and `2 MiB`.
- **Automated mocked-provider coverage vs live verification**:
  - **Mocked-provider automated tests**: `tests/ai-engineering.test.ts` (unit tests for prompts, JSON extraction, `ref` chaining, diff summaries, `designSpurTransmission`, and rollback), `tests/ai-security.test.ts` (obfuscated IP/IPv6 blocking, DNS rebinding guards, redirects, `2 MiB` cap, redaction, `contextConsent`), `tests/browser.mjs` (offline AI assistant mode, deterministic designer, and `PROPOSAL PREVIEW (NOT APPLIED)` guard in Chromium), and `tests/ai-engineering-workflow.cjs` inside `tests/desktop.cjs` (Electron end-to-end tests against a local `127.0.0.1` mock HTTP server covering 2-stage and 1-stage designs, 3D preview, playback, undo/redo, `.blueprint` save/reopen, deterministic designer, and modify/repair/reject).
  - **Live-provider verification still required**: End-to-end execution against real Google Gemini, OpenAI, OpenRouter, Agent Router, Ollama, and LM Studio instances is not run in automated CI and must be verified manually with user-supplied credentials or local model servers.
