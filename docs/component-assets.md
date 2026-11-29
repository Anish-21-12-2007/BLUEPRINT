# Component library and session assets

## Authoring

Search the library by part name, category, description or support status. Each library entry renders a cached 36 × 36 isometric wireframe/silhouette SVG thumbnail (`componentThumbnailSvg` in `src/renderer/viewport/thumbnails.ts`) projected directly from `buildGeometry` along a Z-up isometric basis (highlighting dihedral feature edges below ~27° and silhouette boundaries without requiring a WebGL context, up to 256 cached variants) alongside a support badge (`Mesh solver`, `Rigid rotation`, `Support fit`, `Drive solver`, `Structural`, or `Visual only`). When a search or category filter has no matches, the library displays an empty-filter notice with **Reset filter**. Hover over a row for its description. The 40T and 60T module-2 wheels, 12 × 80 mm shaft and 12 × 28 mm bearing presets create ordinary editable gear, shaft and bearing instances. On an empty project, the **Analysis** tab shows an **Empty assembly** quick-start card (**Add Spur gear**, **Open project…**, **Spur gear pair**, **Compound gearbox**, and **AI Designer**).

The angle bracket, cross-bored support block, open housing, shaft collar, tubular spacer and plain-shank hex bolt provide parametric layout geometry. They have no functional ports or solved loads. Native bearing races and balls, drive cooling fins, shaft chamfers, coupling grooves and plate holes are nominal visual features. Mounting hardware dimensions, fit classes, thread forms, bearing ratings and material strength require engineering specifications.

Use **Import GLB…** for a visual-only instance. To skin a native gear, shaft, rigid coupling, bearing or plate, select it and choose **Import GLB appearance…** or **Use assembly asset…**. Set the native engineering parameters explicitly. Check the model against the native origin, axis, dimensions and port markers. **Visual scale**, local XYZ offset in mm and rotation in degrees adjust only the appearance. **Restore native appearance** is undoable. A drive retains its separate native housing and journal.

A new model retains the source origin. Select **Focus** or press **F** to frame it (or **Fit assembly** in the viewport header to frame all visible parts). The inspector displays the component's support badge (`Mesh solver`, `Rigid rotation`, `Support fit`, `Drive solver`, `Structural geometry`, or `Visual only`), marks `imported.v1` parts as `Visual only · no engineering ports`, provides inline validation warnings on invalid numeric/schema inputs, and reports source filename, asset ID, mesh-node and triangle counts, converted bounding dimensions and byte size. Under **Functional ports & Simulation results**, the inspector shows the component motion badge (`Stationary support`, `Rotating`, or `Unsimulated`), each port (`id · kind · Ø<diameter> mm`), and solved per-port `CCW (+)` / `CW (-)` / `Stopped (0)` direction, `rpm`, `rad/s`, `N·m` (or `Torque undetermined`), and `W` (or `Power undetermined`). Spur gears also report `Pitch Ø ... mm · 20° pressure angle · zero profile shift`. Bounds describe the imported asset before instance-level alignment. The same geometry can appear on several independent instances.

## Format and ingestion

The desktop picker accepts one local GLB 2.0 file. It supports one embedded buffer, one static scene, nested mesh transforms, indexed and non-indexed triangles, floating-point positions, normals, tangents, vertex colors, up to two UV sets, core PBR materials and embedded PNG/JPEG images. Export a single active mesh scene from Blender with compression, animations, cameras and extensions disabled. Sparse accessors, morphs, skins, external references, glTF extensions and non-triangle primitives produce an import error.

The main process authenticates the requesting window, main frame and exact bundled renderer URL, opens a native dialog and reads the chosen file through a bounded handle. The preload exposes a zero-argument `chooseGlb()` method. Its outcomes are cancellation, a sanitized error, or a basename and bytes. The renderer has no file-path argument or general IPC access. A browser preview can use its local file picker. Both entry points use the same GLB preflight. The Three.js loader only resolves temporary blob URLs for embedded images. CSP permits blob decoding and excludes external network connections.

| Budget | Limit |
| --- | --- |
| GLB file / JSON chunk | 16 MiB / 2 MiB |
| Hierarchy | 2,048 nodes, depth 64, 2,048 mesh primitive draws |
| Geometry | 250,000 triangles including node instances, 8 million attribute components and indices |
| Texture | PNG/JPEG up to 4,096 pixels per side, 16 megapixels combined |
| Retained session assets including undo/redo | 64 MiB source bytes, one million triangles, 32 megapixels |

## Project and resource contracts

`EngineeringProject` v3 owns the asset manifest. `AssetRecord` stores a lowercase UUID, `kind: 'glb'`, the canonical future path `assets/<assetId>.glb`, a display filename and geometry metadata. `visualAssetId` on an instance references that record. Optional `visualAlignment` stores per-instance scale, XYZ rotation and local offset. Native poses, ports and engineering properties remain independent. V2 documents migrate at the schema boundary with their existing IDs, inputs, poses and connections and an empty asset list.

The asset template applies `(x, y, z) → 1000 × (x, −z, y)` once for glTF metres/Y-up to Blueprint mm/Z-up. The imported node hierarchy remains under that conversion. Duplicates share geometry, materials, textures and source bytes. Each has its own scene objects, alignment and playback transform.

The `importAsset`, `setAppearance` and `alignment` commands operate on the same undoable project snapshots as native edits. Last-reference removal prunes the active manifest. The session store retains assets reachable through the current document or undo/redo history and disposes decoded resources when those references expire. The parser rejects a dangling manifest reference. If metadata exists but bytes are unavailable, the inspector identifies the missing asset and the viewport shows native geometry or a placeholder.

When saving a `.blueprint` file (`src/projects/container.ts`), the original unmodified GLB bytes are embedded in manifest order alongside their `AssetRecord` (`assets/<assetId>.glb`) after container validation. Reopening validates the container and GLB payloads in main (`src/main/project-files.cts`), runs `parseAssembly`, stages and decodes 3D templates into a temporary store (`stageModels` in `src/renderer/viewport/importedGeometry.ts`), verifies dimensions against `sizeMm`, and transactionally replaces active assets (`commitModels`) without applying metres-to-millimetres or Y-up-to-Z-up conversions more than once. Failed loads preserve the active project and decoded resources.
