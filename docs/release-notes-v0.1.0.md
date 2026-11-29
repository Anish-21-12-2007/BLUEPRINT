# Blueprint v0.1.0 — Initial Engineering Preview

Blueprint v0.1.0 is the first source release for the local engineering workspace. It focuses on editable mechanical assemblies, validated external spur-gear connections and deterministic steady-state rotational calculations.

## Included

- React/Electron workspace with a synchronized assembly hierarchy, component library, property inspector, Three.js viewport, numerical transforms, connections, undo and redo.
- Procedural mechanical parts and a focused library of native parts, structural accessories and presets.
- Import of bounded, self-contained static GLB geometry; imported appearance remains separate from native engineering semantics.
- Deterministic supported gear pair, idler and two-stage compound transmission analysis with RPM direction, torque, efficiency and power reporting.
- Built-in demonstrations and an offline deterministic transmission designer.
- Optional provider-configured AI explain/design/modify proposals with context consent, validated non-destructive previews and explicit approval.
- Portable `.blueprint` projects containing the assembly and referenced original GLB assets.
- Local project data, sandboxed renderer, narrow validated IPC, optional OS-encrypted provider credentials and no required online account.

## Verification

Release verification on Windows 11 x64 passed 240 automated tests across 12 files, type checking, the production build, 7 Chromium workflows and 9 Electron workflows. Vite reported a bundle size advisory. Release verification used local mocks and made no live provider requests.

Running Blueprint from source requires Node.js >=26.0.0 with npm (verified on Windows 11 x64 with Node.js 26.13.0 and npm 11.20.0).

## Known limitations

- This release distributes source code. A standalone Windows binary has not been verified under Windows application-control policies and is not included.
- Rotational analysis is idealized and steady-state. It is not a motor dynamics, structural, thermal, fatigue, collision, manufacturing or safety analysis.
- Only the implemented serial spur-gear scope is simulated. Unsupported components and connections are not assigned invented behavior.
- AI compatibility depends on the provider, endpoint and selected model. Remote provider availability, quota and charges are outside Blueprint's control.
- Project save/load is local. There is no cloud synchronization, account system or collaborative editing.

## Installation

Clone the repository on Windows 11 x64, then run `npm ci` and `npm start` with Node.js 26 or newer. Use `npm.cmd ci` and `npm.cmd start` if PowerShell blocks `npm.ps1`. The first install and Electron runtime download require internet access. The engineering workspace can then run offline. See the [source installation guide](../README.md#windows-source-installation).
