# Blueprint

**An AI-assisted, local-first engineering workspace for editable 3D mechanical assemblies and deterministic mathematical simulation.**

> **AI designs. Mathematics verifies. Physical experiments validate.**

Blueprint v0.1.0 lets you assemble mechanical components in a 3D workspace, validate supported rotational connections, and calculate steady-state transmission behavior. AI assistance is optional; the editor and supported solver work offline.

## Workspace

![Blueprint workspace with a two-gear assembly and calculated results](docs/images/blueprint-workspace.jpg)

Open the built-in compound gearbox to inspect two connected transmission stages:

![Blueprint compound gearbox and multi-stage results](docs/images/blueprint-compound.jpg)

The AI proposal preview below uses a **local mock provider**. Its preview was validated by Blueprint's deterministic solver before the approval controls appeared:

![Mock-provider gearbox proposal with validated results and explicit approval controls](docs/images/blueprint-ai-preview-mock.png)

## What works today

- Build and edit an assembly from a 16-entry mechanical component library; rename, duplicate, move, rotate, hide, connect, undo and redo parts.
- View procedural spur gears, shafts, drives, bearings, couplings and structural components in an interactive Three.js viewport.
- Import self-contained static GLB models as visual geometry or use them as the appearance of a separately validated native component.
- Create external spur-gear meshes, rigid shaft connections, idler paths and two-stage compound trains. Bearings provide structural support; they do not transmit drive between shafts.
- Run a deterministic idealized rotational solver with signed speed, torque magnitude, stage ratio, efficiency and power results.
- Save portable `.blueprint` files with embedded validated GLB assets; reopen and move a project file without depending on the source model path.
- Optionally request AI explanations or design/modification proposals. Review a validated 3D preview and explicitly approve before any project edit.
- Use the deterministic one- and two-stage transmission designer without AI, a network, or an API key.

## Try a transmission

1. Open the built-in gear pair or compound gearbox. Inspect the component properties and mesh connections in the workspace.
2. Check the Analysis panel for output speed and direction, torque, power and efficiency. Use playback to see how the connected parts rotate.
3. Open **Transmission Designer** to generate a supported one- or two-stage design offline. Review the preview before applying it, then save the assembly as a local `.blueprint` project.

## Engineering scope

The solver covers serial external spur-gear transmissions with a prescribed rotational source, rigidly connected shafts/couplings, idlers, compound stages and structural bearing supports. It checks supported geometry and connection constraints before solving.

The results are an idealized steady-state analytical model. Blueprint does not currently perform structural stress/FEA, gear-strength or fatigue certification, thermal analysis, motor dynamics, electrical simulation, collision clearance, manufacturing-tolerance analysis, general-purpose robotics, arbitrary mechanical systems, manufacturing-grade CAD or local AI mesh generation. Results are not proof of physical safety or manufacturing readiness; review and physically validate designs before building them. See [engineering assumptions and limitations](docs/engineering.md).

## Windows source installation

Blueprint v0.1.0 is distributed as source code. A standalone Windows binary has not been verified under Windows application-control policies and is not included.

The verified environment is **Windows 11 x64** with **Node.js 26 or newer** and npm. Use Git to clone the repository. The first installation needs an internet connection for npm dependencies and the Electron runtime. The editor, demonstrations, Transmission Designer and solver work offline after installation.

```powershell
git clone https://github.com/Anish-21-12-2007/BLUEPRINT.git
cd BLUEPRINT
npm ci
npm start
```

> **Windows PowerShell note:** If PowerShell execution policy blocks `npm`, run `npm.cmd ci` and `npm.cmd start` instead.

`npm start` runs TypeScript checks, builds the desktop and renderer bundles, and launches Blueprint in Electron. In an existing built checkout, `.\node_modules\.bin\electron.cmd .` launches the last production build without rebuilding.

## AI is optional

AI starts disabled. Open **AI Providers** to add a profile, choose one of the implemented protocols, enter an endpoint and model, optionally provide your own API key, test, and apply. Supported protocols are Google Gemini, OpenAI Chat Completions, configurable OpenAI-compatible endpoints (including manually configured gateways such as Agent Router), Anthropic Messages, Ollama, and LM Studio. Protocol and model capabilities vary; no single model or gateway is guaranteed to support every feature.

Remote AI use requires your own provider account, may consume credits, and is subject to provider quota and availability. Local Ollama/LM Studio configurations can keep inference local. Blueprint makes no account or subscription available to users. Project context sharing is off until explicitly authorized for a provider and scope. A proposal is only applied after user approval. Credentials are held by the desktop main process, encrypted using Windows-backed Electron `safeStorage` when available (otherwise session-only), and are never placed in `.blueprint` project files. See [AI provider setup and troubleshooting](docs/ai-providers.md) and [AI design workflow](docs/ai-engineering.md).

**Gemini verification.** The `gemini-4-hydrogen` and `gemini-3.5-flash-lite` models were previously used for live synthetic explanation/design requests. Other adapters have automated mock-provider coverage; this does not constitute live verification of every provider or model. Provider capacity errors can be temporary.

## Projects, privacy and security

`.blueprint` files are local, versioned containers that include the authoritative assembly and each referenced original GLB. No cloud account is needed. Provider requests are made from Electron main through validated IPC and endpoint checks. Credentials are not project data. The renderer uses context isolation, sandboxing, disabled Node integration, and a restrictive content security policy. See [development contracts](docs/development-contracts.md) and [component/asset guide](docs/component-assets.md).

The application profile is stored under Electron's per-user `userData` directory. For isolated development or QA, set `BLUEPRINT_USER_DATA_DIR` to a dedicated empty directory before launch. No profile, credential store, local cache, or user project is included in the source or Windows package.

## Development and tests

```powershell
npm.cmd ci
npm.cmd run typecheck
npm.cmd run build
npm.cmd test
node tests/browser.mjs
npm.cmd run test:desktop
```

Build before testing because some tests import compiled Electron main-process modules. The `pretest` script initializes Electron serially before Vitest starts its workers. Electron can download and extract its binary on first use. The browser suite uses Chrome by default. Set `BLUEPRINT_BROWSER` to a compatible Chromium executable if needed. Integration tests use local fixtures and mock providers and require no AI credentials.

## Architecture

```text
src/main/                 Electron lifecycle, project files, local model import and AI service
src/preload/              Narrow contextBridge APIs
src/renderer/             React workspace, inspector, assistant and Three.js viewport
src/core/                 Zod schemas, component definitions, ports and pure engineering logic
src/simulation/           Deterministic rotational network solver
src/projects/             Project creation, migrations, portable container and examples
tests/                    Independent numerical, security, persistence and integration tests
docs/                     Engineering, component, AI and release documentation
```

`EngineeringProject` is authoritative. Geometry and presentation do not establish engineering semantics; the solver has no React, Electron, Three.js, or provider dependency. The codebase uses Electron, React, TypeScript, Three.js, Zod, Vite and Vitest.

## Roadmap

The next milestones can extend mechanical simulation, validation, component geometry/import workflows and project management. Electrical simulation, structural/thermal analysis, full CAD tools, general robotics, cloud synchronization and autonomous engineering are future work and are not included in v0.1.0.

## License

Blueprint is available under the [MIT License](LICENSE), copyright 2026 BLUEPRINT. Dependencies retain their own licenses and notices. See the [release and distribution notes](docs/release.md).

## Release notes

See [Blueprint v0.1.0 — Initial Engineering Preview](docs/release-notes-v0.1.0.md).
