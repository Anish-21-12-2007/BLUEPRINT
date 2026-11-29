# Blueprint AI provider infrastructure and proposal system

Blueprint integrates optional, user-configured AI providers in the Electron main process (`src/main/ai-service.cts`, `src/main/ai-credentials.cts`) while keeping the entire mechanical editor, deterministic solver, GLB importer, and `.blueprint` persistence fully functional offline without any AI credentials.

**Users supply their own compatible API keys or local servers.** Blueprint does not bundle developer credentials, paid accounts, or cloud subscriptions.

## Supported provider adapters

Protocol adapters build requests for a bounded Node HTTP transport in Electron main. [Adapter code](../src/core/ai/adapters.ts)

| Provider | Adapter kind | Endpoints used | Auth header | Model discovery | Structured output |
| --- | --- | --- | --- | --- | --- |
| Google Gemini | `gemini` | `GET /models`, `POST /models/{model}:generateContent` | `x-goog-api-key` | Yes (`generateContent` models) | Yes (`responseMimeType` + `responseJsonSchema`) |
| OpenAI | `openai` | `GET /models`, `POST /chat/completions` | `Authorization: Bearer` | Yes | Yes (`response_format.json_schema`, `strict: true`) |
| OpenRouter / Compatible | `openai-compatible` | `GET /models`, `POST /chat/completions` | `Authorization: Bearer` (optional if unchecked), optional `X-Title: Blueprint` on `openrouter.ai` | Configurable (`capabilities.modelDiscovery`) | Configurable (`capabilities.structuredOutput`) |
| Agent Router / Custom | `openai-compatible` | User-configured base URL | User-configured | Disabled by default until configured | Disabled by default until configured |
| Ollama (Local) | `ollama` | `GET /api/tags`, `POST /api/chat` (`stream: false`) | None (local) | Yes (`models[].name`) | Yes (`format` JSON schema) |
| Anthropic-compatible | `anthropic` | `GET /models`, `POST /messages` | `x-api-key` by default, configurable | Configurable | Local JSON validation |
| LM Studio (Local) | `lmstudio` | `GET /models`, `POST /chat/completions` | None (local) | Yes | Yes (`response_format.json_schema`) |

### Unsupported capabilities

- Streaming responses (`stream: true` / SSE) are not enabled; all requests wait for the complete bounded response or cancellation.
- Agent Router has no hardcoded endpoint URL or model identifier; users supply the documented base URL, model ID, and capability flags explicitly.
- Blueprint does not automatically download Ollama/LM Studio models or install local model servers.

## Endpoint safety and network boundaries

All requests execute exclusively in Electron main (`src/main/ai-service.cts`), preserving renderer sandboxing, context isolation, disabled Node integration, and the restrictive CSP (`connect-src blob:`). There is no generic renderer `fetch` or HTTP IPC.

Endpoint validation (`src/core/ai/endpoints.ts`) and main-process DNS guards (`assertSafeEndpointDns` in `src/main/ai-service.cts`) enforce:

- Valid HTTP/HTTPS URLs with no embedded `user:pass@`, query parameters, or fragments, and trailing dots stripped from hostnames.
- **HTTPS required** for remote providers.
- **Local HTTP permitted only** for explicit loopback hosts (`localhost`, `127.0.0.1`, `[::1]`).
- **Obfuscated IP & internal range blocking (`isBlockedIpAddress`)**: Rejects integer/hex/octal/shorthand IPv4 encodings (e.g. `2130706433`, `0x7f000001`, `0177.0.0.1`, `0x7f.1`), `0.0.0.0/8`, link-local metadata endpoints (`169.254.0.0/16`, `metadata.google.internal`, `metadata.google`, `instance-data`, `.internal`, `.local`, `.localhost`), CGNAT (`100.64.0.0/10`), private RFC 1918 ranges (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), benchmarking/protocol/multicast IPv4, and IPv6 zone IDs, loopback/unspecified (`::1`, `::`), IPv4-mapped (`::ffff:0:0/96`), IPv4-translated, NAT64 (`64:ff9b::/96`), 6to4 (`2002::/16`), link-local (`fe80::/10`), ULA (`fc00::/7`), and multicast (`ff00::/8`) addresses.
- **DNS rebinding guard (`assertSafeEndpointDns`)**: Resolves remote hostnames via `dns.lookup(..., { all: true })` and pins those verified addresses to the socket lookup while retaining hostname certificate verification. It fails closed (`unsafe-endpoint`) if resolution returns no addresses or if any resolved IP is blocked by `isBlockedIpAddress` or `isLoopbackHost`.
- **Redirects blocked**: `3xx` and `opaqueredirect` responses are rejected immediately so API keys are never forwarded to another host.
- **Bounded execution**: 45-second default timeout (configurable from 5 to 120 seconds), 2 MiB maximum response body size, and per-request `AbortController` cancellation (`ai:cancel-request`).

## Secure credential storage and session-only fallback

- Non-secret provider preferences are stored separately in `<userData>/ai-settings.json`.
- API keys are stored only by the main process (`src/main/ai-credentials.cts`) and never placed in `EngineeringProject`, `.blueprint` files, renderer `localStorage`, logs, error reports, or Git.
- When `safeStorage.isAsyncEncryptionAvailable()` is `true` and **Remember key securely** is checked, secrets are encrypted with OS `safeStorage` and saved to `<userData>/ai-credentials.enc.json` (mode `0600`).
- When OS encryption is unavailable (or **Remember key securely** is unchecked), secrets stay strictly in main-process memory for the active session (`persistent: false`) and are never written to disk in plaintext.
- The renderer receives only `{ hasKey, maskedHint, persistent }` (fully masked), never the plaintext secret.

## External engineering context consent

- Configuring a provider or clicking **Test connection** never sends project data.
- In the **Assistant** panel, **Include engineering context** defaults to `false`.
- Enabling context displays the exact provider destination URL and lets the user choose which sections to include (`assembly`, `connections`, `operatingInput`, `solverResults`, `issues`, `selectedOnly`).
- Context payloads (`src/core/ai/context.ts`) exclude original GLB bytes, textures, `.blueprint` payloads, absolute filesystem paths, and credentials.
- Changing the project, active provider or endpoint URL automatically revokes context consent in the UI, and Electron main rejects any request carrying `context` without matching `contextConsent.providerId` and `contextConsent.endpoint`.

## Proposal validation and deterministic boundary

- **AI designs. Mathematics verifies.** AI suggestions are never authoritative engineering calculations.
- Structured proposals use `EngineeringProposal` v1 (`src/core/ai/proposals.ts`), strictly bounded to `48` operations (`maxProposalOperations`) and `96 KiB` (`maxProposalBytes`), with an allowlist mapped to safe `src/editor/commands.ts` operations (`add`, `rename`, `properties`, `pose`, `connect`, `disconnect`, `remove`, `input`).
- `add` supports `ref` chaining (mapping `ref` -> generated instance UUID within the proposal), optional `pose`, and schema-validated `properties`. `imported.v1` synthesis, arbitrary code/commands, filesystem access, network calls, and credential edits are rejected by the schema.
- `validateProposal` checks `baseRevision === projectRevision(project)` (rejecting stale proposals), simulates all operations on a temporary project snapshot, and runs `solveNetwork` for deterministic preview without modifying the authoritative assembly. `summarizeProposalChanges` generates added/modified/removed part and connection diffs plus destructive warnings.
- **Preview & approval**: Users can inspect the diff, **Preview in 3D** (`PROPOSAL PREVIEW (NOT APPLIED)` without modifying the active project or dirty state), or **Approve & Apply** to commit as a single coherent undoable editor history entry (preserving the original assembly if any step fails).

## Error handling and redaction

Provider HTTP and transport errors normalize to structured codes (`ai-disabled`, `missing-credentials`, `invalid-credentials`, `invalid-model`, `unsupported-capability`, `rate-limit`, `insufficient-credits`, `unavailable`, `timeout`, `cancelled`, `unsafe-endpoint`, `invalid-response`, `oversized-response`, `network-error`, `consent-required`, `provider-error`). `redactSecrets` strips configured keys, `Bearer` tokens, `x-goog-api-key` values, and `?key=` parameters from all error messages.

## Test infrastructure and live verification status

- Automated Vitest suites (`tests/ai-providers.test.ts`, `tests/ai-proposals.test.ts`, `tests/ai-engineering.test.ts`, `tests/ai-security.test.ts`), Chromium checks (`tests/browser.mjs`), and Electron integration (`tests/ai-workflow.cjs` and `tests/ai-engineering-workflow.cjs` inside `tests/desktop.cjs`) verify adapters, obfuscated IP and DNS rebinding guards, encrypted/session-only credential storage, HTTP `127.0.0.1` mock server completions, `429`/`401`/redirect/oversize errors, request cancellation, context consent revocation, registry-derived prompts, `extractProposalFromText`, `designSpurTransmission`, non-destructive 3D preview, and single-step proposal approval/undo **without requiring real API keys or internet access**.
- **Live Gemini verification.** Earlier desktop checks used `gemini-4-hydrogen` for validated pair, compound and speed-only modification proposals, and `gemini-3.5-flash-lite` for a validated pair proposal and an explanation. See the [AI engineering assistant guide](ai-engineering.md#current-workflow) for the tested cases. Other providers have automated fixture or local mock coverage. Availability depends on the account and model.

## AI engineering assistant workflow

The engineering assistant uses the same provider and credential boundary and adds guided assistant modes (`Explain`, `Design`, `Modify / Repair`), registry-derived prompts and strict JSON schema / bounded text extraction (`src/core/ai/engineeringPrompt.ts`), deterministic spur transmission sizing (`src/core/ai/transmissionDesign.ts`), and non-destructive 3D proposal preview (`src/renderer/ai/AiPanel.tsx`). See the [AI engineering assistant guide](ai-engineering.md) for full details.


## Configure a profile

1. Choose **AI Providers** beside **AI Assistant** in the workspace toolbar, or use **AI → Configure AI Providers** in the native menu. Choose a preset or **Add profile**. **Duplicate profile** copies configuration and starts with an empty credential.
2. Select the API protocol and enter the provider's base URL. Review **Request URL**. For Gemini use the Google Gemini preset at `https://generativelanguage.googleapis.com/v1beta`. Agent Router uses the URL and protocol documented by your gateway operator. Use HTTPS for remote endpoints.
3. Choose **Static API Key** and enter the key, or **No Authentication** when the server accepts it. Gemini fixes the header to `x-goog-api-key`. Compatible gateways can select Bearer, `x-api-key` or `x-goog-api-key`; use the one the operator specifies. Existing provider IDs, settings and stored keys are preserved. To change the destination or protocol of a credential-bearing profile, duplicate it or clear its key before applying.
4. Enter a model ID or choose **Discover Models**, filter the returned list and select a model. Discovery reports whether the endpoint and model listing worked. A listed model can still be restricted for the account. **Test Connection** uses model discovery by default. With **Verify inference** selected, it sends a short prompt that may use credits. A draft test uses the typed key in memory without saving the profile or any key and sends no assembly data.
5. Choose **Set active provider** if you want the edited profile selected for the Assistant, enable AI if needed, then choose **Apply Changes**. **Cancel** discards the draft and temporary key input.

For Gemini Design and Modify, Blueprint constrains engineering intent with `responseJsonSchema` and `application/json`. The compact schema keeps implementation-specific operations out of common design requests. For providers or models that reject schema output, turn off schema output in **Advanced capabilities**, apply, and send again. Blueprint parses bounded text JSON and validates the resulting assembly with the same local solver. There are no automatic inference retries. Gemini diagnostics distinguish blocked prompts, token exhaustion, candidate finish reasons and missing final text. Check assumptions and solver results before approval. [Gemini REST reference](https://ai.google.dev/api/generate-content) · [Gemini structured output](https://ai.google.dev/gemini-api/docs/structured-output) · [Anthropic Messages reference](https://platform.claude.com/docs/en/api/messages/create)

Open **AI Assistant** or press **Ctrl+Shift+A**. Use **Expand** for a wider composer and **Configure Providers** to edit profiles. **Offline Transmission Designer** in the native AI menu opens the deterministic sizing tool even with providers disabled.
