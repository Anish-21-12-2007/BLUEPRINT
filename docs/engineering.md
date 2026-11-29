# POC-01 analytical engineering contract

This document records the original v1 solver and POC-01 renderer. For current editor behavior and the v3 project contract, read [Assembly editor contracts](development-contracts.md).

## Boundaries and public interfaces

| Owner | Responsibility |
| --- | --- |
| src/main | BrowserWindow lifecycle, native menu, navigation restrictions and local profile |
| src/preload | Read-only platform metadata exposed by contextBridge. Sandboxed renderer has no Node integration or general IPC channel. |
| src/core/schemas | Version 1 Zod contracts and derived TypeScript types |
| src/core/components | Spur definition and dimensions(properties) |
| src/core/connections | resolvePair(project) resolves directed instance/port references by ID |
| src/projects | newProject() constructs a fresh validated reference assembly |
| src/simulation/mechanical | solve(unknown) returns result or null plus issues; rotationRad maps signed rpm and elapsed playback seconds to radians |
| src/renderer/workspace | React owns the editable project, selection and transport state |
| src/renderer/inspector | Immutable parameter updates and display-unit conversion |
| src/renderer/viewport | Involute sampling, Three.js scene, picking, camera and rendering lifecycle |
| tests | Independent numerical references, invalid projects and Electron renderer integration |
| scripts/package.mjs | Stages compiled assets and a minimal manifest, then packages a Windows x64 ASAR application |

The solver uses synchronous TypeScript and Zod and runs in Node independently of the application. In POC-01 the renderer built a pair from a successful analysis. In the v2 editor the renderer builds each validated component instance independently. A component can stay visible and editable while the solver reports an incompatible connection. Rendering runs during playback and on camera or model changes while idle.

## Version 1 data

Each public schema includes a literal version 1. Validate serialized JSON at the project boundary with EngineeringProject.safeParse and then call solve for cross-object and physical constraints.

| Schema | Contract |
| --- | --- |
| ComponentDefinition | Stable definition ID, functional ports, procedural geometry key and behavior key |
| FunctionalPort | Stable ID local to the definition, rotary kind and local Z axis |
| ComponentInstance | Stable instance ID, definition ID and typed engineering properties |
| MechanicalConnection | External mesh, directed driver/driven instance ID and port ID references, nullable prescribed centre distance in mm |
| EngineeringProject | Project ID, instance and connection collections and prescribed inputs |
| SimulationInput | Signed inputRpm, non-negative torqueNm and efficiency from 0 to 1 inclusive |
| SimulationResult | Both diameter sets, nominal spacing, ratio, signed speeds, output torque magnitude and input/output/loss power magnitudes |
| ValidationIssue | Severity, stable code, source path or instance ID and explanation |

A null distance in a v1 input uses nominal spacing. POC-01 placed the pair along X. In v2, gear centres come from authored XYZ positions in millimetres. The pair adapter now measures centre distance perpendicular to the common gear axis. The network geometry checks below also apply to tilted assemblies. Face width is centred on the gear's local XY plane.

## Analytical model

For tooth counts z1 and z2, module m, pressure angle α, efficiency η, input speed n and torque magnitude T:

- Pitch, outside, root and base diameters are mz, m(z+2), m(z−2.5) and mz cos(α). Convert degrees to radians for cosine.
- Nominal centre distance is half the sum of pitch diameters. Ratio i = z2/z1.
- Output speed is −n/i. Output torque magnitude is Tiη.
- Input power is T|n|2π/60. Output power is input power times η. Their difference is loss.
- Zero speed produces zero power. The prescribed torque magnitude still transforms by the ratio and efficiency.

The implementation accepts integer tooth counts 3–200, module 0.1–20 mm and positive face widths up to 200 mm. These POC limits bound mesh generation and viewport scale. A zero bore gives a solid gear. Positive bore diameter must be strictly below root diameter. Inputs must be finite. Unrepresentable results return solver.overflow. Pressure angle is exactly 20° with zero profile shift. Below 17 teeth the solver issues gear.undercut. Absolute tolerances are 1e−9 mm for matching modules and 1e−6 mm for matching prescribed centre distance. Endpoint errors, incompatible modules, mismatched spacing and impossible bores block simulation.

The preview samples six intervals per involute flank, uses a radial transition below the base circle and polygonal lands. The driven gear starts with a tooth gap facing the driver's tooth along the centre line. The preview omits generated root fillets, cutter undercut, backlash and manufacturing tolerances. The engineering result is steady-state and analytical. Acceleration, contact stress, strength, thermal response, friction and manufacturing accuracy are outside its scope.

## Serial rotational networks

The solver reads the validated project (v3, including migrated v2 input), validates the registered component parameters and transforms each connected port into the world frame. Lengths use mm. Local +Z is the rotation axis in the right-handed XYZ Euler frame. A mesh spans the face width about the gear centre. A journal or bore spans the component length about its centre, except the drive output, which spans [d, 2d] along local Z for journal diameter d. Parallel or anti-parallel axes satisfy `1 − |axisA · axisB| ≤ 1e−10`. Nominal shaft diameter, coaxial radial offset and mesh spacing each have an absolute tolerance of 1e−6 mm. Axial overlap must exceed 1e−6 mm. These are nominal geometric checks. Keyways, fit classes, collision, tooth contact phase and bearing load ratings are outside this model.

Bearing connections provide structural support and are excluded from torque propagation. Union-find contracts the remaining validated shaft/bore connections into rigid rotational groups. External meshes join these groups. One prescribed drive supplies the source. The original two-gear, one-mesh document can use its project input directly. The solver traces a single serial path from the source, rejects closed loops, multiple drives, disconnected rotating parts and torque splits, and identifies the terminal output instance. An isolated passive part can remain editable and explicitly unsimulated.

For each mesh use the driven/driver tooth ratio in power-flow order. Multiply torque magnitude by this ratio and the mesh efficiency. Divide speed by the ratio and reverse its world rotation direction. Transform the sign into each component’s local axis using the axis dot product. Cumulative ratio and efficiency are products over the stages. Rigid connections are ideal and lossless. Port angular velocity in rad/s is signed rpm × 2π/60. Boundary power in watts is torque magnitude × absolute angular velocity. Count input and terminal power once. The solver knows the prescribed source and ideal mesh transfer magnitudes. Internal shaft torque, stress and bearing reactions remain undetermined. At zero rpm the power is zero and the displayed torque is an ideal transmission estimate.

| Reference assembly | Mesh outputs in rpm | Total reduction | Terminal torque | Input / output power |
| --- | --- | --- | --- | --- |
| 20 → 40 pair | −600 | 2:1 | 2 N·m | 125.663706 W each |
| 20 → 30 → 40 idler | −800, +600 | 2:1 | 2 N·m | 125.663706 W each |
| 20 → 40, common shaft, 20 → 60 | −600, +200 | 6:1 | 6 N·m | 125.663706 W each |

All three fixtures prescribe 1200 rpm, 1 N·m and unit efficiency. The compound stages are separated by 20 mm along Z.

## Extension points

1. Project persistence can reuse the schema boundary for round-trip fixtures, migrations and a narrow file-dialog bridge.
2. Additional mechanical component definitions can implement geometry and behavior separately and introduce port compatibility tests. A future solver can consume the same ID-based connections.
3. Viewport development can add dimension overlays, rotation witnesses and picking tests behind the existing scene adapter. Any future design assistant should propose validated project edits via the project layer.
