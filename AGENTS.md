# Blueprint project instructions

- Read `docs/development-contracts.md` before editing. Use a focused branch and obtain maintainer approval before changing shared files or public contracts.
- Keep `EngineeringProject` authoritative. Validate incoming data, use stable IDs, and commit edits through editor commands so undo restores a consistent assembly.
- Keep solvers deterministic and independent of the UI, Electron, Three.js and providers. Specify units, axes, assumptions and tolerances. Distinguish signed speed from torque and power magnitudes. Report unsupported cases and test against independent reference values.
- Keep geometry, engineering properties and simulation behavior separate. Preserve existing schemas and callers through explicit versioned migrations.
- Keep Electron sandboxing and context isolation enabled and renderer Node integration disabled. Validate narrowly scoped IPC in main. Keep credentials out of projects, logs and Git. Obtain explicit consent before sending project data externally.
- For source edits run `npm.cmd run typecheck` and `npm.cmd test`. For renderer changes also run `npm.cmd run build` and `node tests/browser.mjs`. Run `npm.cmd run test:desktop` for desktop changes. Run `npm.cmd run package` and verify the artifact for packaging changes.
- Report actual checks and blockers. Preserve unrelated work. Obtain maintainer approval before publishing, inviting collaborators or merging into main.
