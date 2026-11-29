# Blueprint module interfaces

These notes describe rotational analysis, asset identity and desktop request boundaries. The [assembly editor contracts](development-contracts.md) describe the current public interfaces.

## Rotational result

`solveNetwork(value: unknown): NetworkAnalysis` is exported from `src/simulation/mechanical/network.ts`. Its version-1 analysis has a status, an ordered component array, ordered mesh stages, structured validation issues and a nullable transmission summary.

| Output | Fields and semantics |
| --- | --- |
| Status | `solved`, `invalid`, `unsupported` or `empty`. Only a solved analysis carries a summary. Failed analyses clear numerical rows and stages. |
| ComponentMotion | Stable `instanceId`, state (`rotating`, `support`, `unsimulated`) and ordered ports. Successful results include every instance in project order. A rotating body at zero speed still has solved ports. |
| PortMotion | Stable `portId`, signed `speedRpm`, signed `angularVelocityRadPerSec`, nullable non-negative `torqueNm` and `powerW`. Unknown is null. A stationary support has no solved rotational ports. |
| Stage | `connectionId`, `fromId`, `toId` in power-flow order, `inputRpm`, `outputRpm`, `outputTorqueNm`, `outputPowerW`, `ratio`, `efficiency`, `cumulativeRatio`, `cumulativeEfficiency`. |
| Transmission | Terminal `outputInstanceId`, local `outputRpm`, `outputTorqueNm`, `inputPowerW`, `outputPowerW`, `lossW`, total `ratio` and `efficiency`. |
| Issue | Existing version-1 `ValidationIssue` with severity, stable code, message and path. A path can identify a field, instance or connection. |

Torque and power refer to known transfer boundaries. Use the transmission summary for totals. Rigid-group membership alone establishes angular speed. Geometry binds a moving child mesh to the component's local axis. Drive playback rotates the output journal inside the stationary housing. Playback and results are transient.

The v1 pair solver and its dimensions remain public. The schema automatically upgrades v2 input to v3. An optional per-mesh efficiency overrides the project default. The original pair and independent multi-stage references are covered in the [engineering notes](engineering.md).

## Asset identity and units

```ts
type AssetRecord = { assetId: string; kind: 'glb'; relativePath: string }
// Implemented v3 references; AssetRecord also includes display and geometry metadata.
// project.assets: AssetRecord[]
// instance.visualAssetId?: string
```

Mint one lowercase UUID per imported asset. Multiple instances and duplicates may reference the same asset ID. Instance IDs, definition IDs and asset IDs occupy separate namespaces. Preserve the ID when a project moves or an asset is renamed. Store the canonical reference as `assets/<assetId>.glb`, relative to the directory containing the project document. Keep display names independent of this storage name. Reimporting different content as a distinct asset receives a fresh ID.

The session importer accepts self-contained GLB data through a native picker. The following storage requirements apply to future persistence. Main derives the destination from the ID and checks the resolved target, including existing reparse points, against the authorized root before access. Reject absolute, drive-relative, UNC, URL, traversal, alternate-stream and external-resource references. Write asset bytes successfully before committing a manifest that references them. Save As must preserve every referenced asset in the new project directory. A missing asset yields an identifiable issue and a recoverable instance.

Blueprint uses a right-handed Z-up frame with one world unit per millimetre. Interpret standard glTF positions in metres, Y-up. Convert once at the import boundary: `(x, y, z) → 1000 × (x, -z, y)`. Apply the matching basis change to node transforms and normals, scaling translations and lengths only. Keep source GLB bytes in their original units. Test a one-metre Y vector as +1000 mm along Blueprint Z and verify a save/reopen cycle preserves dimensions. Engineering properties and functional port frames stay definition-owned. Mesh bounds alone cannot establish shaft diameter, torque rating or port compatibility.

**Migration.** The v3 project schema upgrades v2 by preserving its IDs, poses, input and connections and initializing an empty asset list. V3 validates asset uniqueness, canonical paths and instance references. Native factories produce BufferGeometry. Imported multi-mesh hierarchies and image resources use the session asset store. See [the implemented asset contracts](component-assets.md).

## Desktop request boundary

The implemented session-only `window.blueprint.chooseGlb()` uses a fixed channel and a native picker. The table below describes future project-handle operations. Use named preload methods backed by fixed IPC channels. Main authenticates the originating application window and main frame, validates bounded request and response schemas, and holds the file handles, provider configuration and credentials. A project handle is an opaque, session-scoped token bound to the window and its chosen document. Invalidate handles on close. A canceled dialog returns a distinct canceled outcome. Failures return sanitized codes and messages.

| Proposed method | Request | Successful response and authority |
| --- | --- | --- |
| `projects.open()` | User opens a native picker | Main reads and validates the selected document and returns its handle and project. The editor applies the open command. |
| `projects.saveAs(project)` | Validated project snapshot and native destination picker | Main stages the document and referenced assets, commits safely, and returns a handle after success. |
| `projects.save(handle, project, expectedRevision)` | Authorized handle, snapshot and last saved revision | Main rejects stale saves, checks the document revision and commits atomically. Open and both save operations return the current revision. |
| `assets.importGlb(handle)` | User selects a model via native picker | Main validates and copies the file into project storage, returning an asset record. The editor commits the manifest and visual reference through a command. |
| `assets.readGlb(handle, assetId)` | ID from the validated manifest | Main returns bounded GLB bytes from that authorized project. |
| `ai.propose(request)` | Configured provider ID, prompt, explicitly selected project context and editor snapshot revision | After user approval of destination and payload, main calls the configured provider and returns bounded, validated command proposals with the source revision. |

Keep renderer access limited to these operations. Provider endpoints and credential lookup belong to main. Project files cannot choose a network destination or store keys. AI responses are untrusted data. Show the proposed changes, reject stale revisions and validate the allowed command subset before an explicit user acceptance creates an undoable edit. Separate permission to send data from acceptance of returned edits. Review channels, consent UI and payload limits with the lead before introducing any IPC or network dependency.
