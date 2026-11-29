# Release and local data notes

## Version and package

The application release version is `0.1.0` in `package.json` and the lockfile. The Windows x64 package command builds the renderer and Electron processes, stages only `dist/` plus a minimal runtime manifest, packages Electron with ASAR, adds third-party notices and launch instructions, and creates `Blueprint-v0.1.0-win-x64.zip` under the ignored `out/release-preparation/` directory. It prints the archive byte count and SHA-256 digest. The ZIP is not committed.

The archive contains `Blueprint.exe`, Electron's required runtime and application resources. It is a directory-style portable ZIP, not a standalone executable. Keep the full extracted contents together. No development `node_modules`, source caches, credentials, provider settings, projects or screenshots are copied into the package staging tree.

## Local state and reset

Electron stores application state under `app.getPath('userData')`; provider settings are `ai-settings.json`, encrypted credentials are `ai-credentials.enc.json`, Chromium session data is in the `session/` subdirectory, and logs/crash dumps are under their corresponding subdirectories. `BLUEPRINT_USER_DATA_DIR` can override the profile for isolated development and QA. Do not set it to a project containing user designs or secrets.

AI request history and context-sharing consent are held in renderer memory for the active session; they are not written to project files. The app has no persistent recent-project list or AI request log. Portable engineering files are selected by the user and are independent of the application profile. Credentials are never serialized into `.blueprint` files.

Fresh settings use the generic provider presets from `defaultAiSettings()`: AI disabled, no active provider selected, no configured model, and no API key. Built-in endpoint values are public defaults, not developer credentials. No request is made until the user deliberately enables and starts an AI action.

## Security and distribution

The Electron renderer remains sandboxed with context isolation and Node integration disabled. Project/model file operations and provider networking are exposed through narrow validated IPC. User data is not copied by the packager. Remote AI context requires an explicit provider-bound scope consent; applying a design still requires explicit user approval.

Blueprint v0.1.0 distributes source code. The unsigned local Windows x64 build was blocked during launch by Windows Code Integrity Event 3077 (`VerifiedAndReputableDesktop`, status `0xc0e90002`). The packaging command remains available for future trusted signing.

## Licensing and third-party notices

Blueprint source is distributed under the [MIT License](../LICENSE). The source includes procedural geometry, test fixtures and application screenshots. npm installs third-party dependencies separately under their respective licenses.

The packaging script retains Electron runtime license files and collects license texts for the bundled runtime dependencies. If you redistribute a built application, preserve the applicable project and third-party notices.
