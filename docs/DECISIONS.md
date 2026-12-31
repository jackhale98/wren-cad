# Architecture Decision Records

Short log of non-obvious choices. One entry per decision: date, decision, why, alternatives.
Newest last. Superseded entries stay, marked **Superseded by ADR-xxx**.

---

## ADR-001 — Technology stack (2026-11-08)

**Decision.** Adopt the stack in PLAN §3:

| Area            | Choice                                                                                                          |
| --------------- | --------------------------------------------------------------------------------------------------------------- |
| Kernel          | OCCT 8.0.1 → WebAssembly (see ADR-002 for the toolchain), coarse C++ façade                                     |
| Sketch solver   | `@salusoft89/planegcs` (LGPL-2.0-or-later)                                                                          |
| Rendering       | three.js `WebGPURenderer` with automatic WebGL2 fallback, used imperatively                                     |
| Picking         | GPU ID buffer + `three-mesh-bvh`                                                                                |
| App             | React 19 + TypeScript (strict) + Vite                                                                           |
| UI              | Radix primitives + Tailwind CSS v4 + tokens; Lucide icons; Motion                                               |
| State           | Zustand (UI) + own document store (JSON-patch undo/redo)                                                        |
| Worker RPC      | Comlink + transferables                                                                                         |
| Camera          | `camera-controls` + own gesture recogniser                                                                      |
| Storage         | IndexedDB (`idb`) + OPFS + File System Access API                                                               |
| Packaging       | Canonical folder of deterministic JSON; `.wrencad` = zipped folder (`fflate`)                                   |
| Sync / history  | `StorageProvider` adapters (Mycelium port), `HistoryStore` (isomorphic-git / snapshot DAG)                      |
| PWA             | `vite-plugin-pwa` `injectManifest`, single custom SW that also injects COOP/COEP                                |
| Tests           | Vitest, Playwright, C++/Node golden tests                                                                       |
| Lint/format     | Biome                                                                                                           |
| Package manager | pnpm workspaces                                                                                                 |
| License         | ~~Apache-2.0~~ **Superseded by ADR-003** (GPL-3.0-or-later); kernel ships as a separate, reproducibly built `.wasm` (LGPL-2.1 + OCCT exception) |

**Why.** See the rationale column in PLAN §3. In short: OCCT is the only mature open B-rep kernel;
everything else is the boring, well-maintained option with the largest ecosystem, and keeps the
document model plain JSON (CRDT-ready) and the main thread free of Wasm.

**Alternatives considered.** CadQuery/build123d via Pyodide (too heavy, slow start), replicad as the
core (we need XCAF/PMI, HLR, history APIs and a coarse façade anyway), react-three-fiber (a CAD
viewport needs imperative control). License alternatives AGPL-3.0 / GPL-3.0 remain open until the
Mycelium relicensing question is settled — **must be decided in an ADR before M2.5**.

**Version pins (M0, verified against the npm registry on 2026-11-08).** TypeScript 6.0.3 (not 7.x:
the native-port 7.0 line is recent and tooling compatibility is unproven; revisit in M1),
Vite 8.3.x, React 19.3.x, three 0.187.0, Vitest 5.1.0, Playwright 1.63.0 (matches the browsers pre-installed in the dev container), Biome 2.6.6,
vite-plugin-pwa 2.0.0 / Workbox 7.4.1, Tailwind 4.3.5. Exact pins live in each `package.json`
and in `docs/DEPENDENCIES.md`.

---

## ADR-002 — Kernel toolchain: `libcascade` / `@libcascade/toolchain` (2026-11-08)

**Context.** PLAN §3/§7.2 named "opencascade.js v3 custom-build toolchain (Docker) … via
`additionalCppFiles`". Verified on 2026-11-08:

- Upstream `donalffons/opencascade.js` is still at `2.0.0-beta.b5ff984` (OCCT 7.6, 2023). The v3 line
  lives in the **taucad fork** (`github.com/taucad/opencascade.js`) and is published to npm as
  **`libcascade`** (latest `3.1.0`, LGPL-2.1-only WITH Open-CASCADE-Exception-1.0) with a separate
  **`@libcascade/toolchain`** (`3.1.0`) for custom builds. It builds OCCT **8.0.1** with
  **Emscripten 6.0.5**, native Wasm exceptions, `DEPS.json` pins and per-build `provenance.json`.
- Custom builds are declared in a typed `libcascade.config.ts` (`defineBuild`). Own C++ is added with
  **`customBindings: [{ file, symbols }]`** — the v2 YAML `additionalCppFiles` key is replaced
  (`npx libcascade migrate` converts old YAML). Builds run in digest-pinned images
  `ghcr.io/taucad/opencascade.js:3.1.0-{single,multi}-threaded` (≈ 12 GB each on disk, 2.4 GB
  compressed).
- The prebuilt `libcascade` npm package already ships both `opencascade_single` and
  `opencascade_multi` variants with an `init` selector (threads iff `SharedArrayBuffer` and
  `crossOriginIsolated`).

**Decision.** Use `@libcascade/toolchain@3.1.0` with digest-pinned images to build our own kernel:
façade sources in `packages/kernel/src/*.cpp` registered via `customBindings`, a trimmed `bindings`
list, and two variants (`single`, `multi`) mapped to our artefact names `whittle-kernel-st` and
`whittle-kernel`. PLAN §3 and §7.2 are updated accordingly.

**Notes.** The toolchain authors measured that trimming 14 % of bound symbols saved only 0.9 % of
brotli size (embind registrations are GC roots); size wins come from not binding whole toolkits,
not from fine trimming. Track size per build in CI.

**Alternatives.** Direct CMake + Emscripten build of OCCT 8.0.1 (kept as the fallback spike);
using the prebuilt `libcascade` package with a JS-side façade (works, but violates the "coarse
boundary" rule and ships every binding).

---

## ADR-003 — License: GPL-3.0-or-later (2026-11-08)

**Decision.** Wren's own code is licensed **GPL-3.0-or-later** (owner decision, 2026-11-08). This
supersedes the Apache-2.0 row of ADR-001.

**Why.** Mycelium's sync layer (same author) is GPL-3.0; matching it lets `packages/sync` port its
provider adapters, auth flows and conflict handling directly (PLAN §8A) with no relicensing step.
Copyleft also keeps forks of Wren open.

**Consequences.**
- Every package declares `"license": "GPL-3.0-or-later"`; root `LICENSE` is the GPL-3.0 text.
- OCCT (LGPL-2.1 WITH Open-CASCADE-Exception-1.0) is GPL-compatible. We still ship it as a separate,
  reproducibly built `.wasm` with public build scripts.
- Dependencies must be GPL-3.0-compatible: MIT, BSD, ISC, Apache-2.0, MPL-2.0, LGPL, and
  LGPL-2.0-or-later (planegcs) all are. **GPL-2.0-only dependencies are not allowed.** Check this when
  adding entries to `docs/DEPENDENCIES.md`.
- Mycelium's GPL-3.0 code: if it is GPL-3.0-only, the combined work is effectively distributed under
  GPL-3.0. That is acceptable.

**Alternatives.** Apache-2.0 (would need the Mycelium module relicensed); AGPL-3.0 (also closes the
hosted-fork gap; may be revisited if share/collab hosting in §13 lands).

---

## ADR-004 — Materials and density are part of the document (2026-11-08)

**Decision.** `Part.material` is a structured `Material` (`libraryId?`, `name`, `density: Expr`,
`appearance?`, `properties?`), stored inline in the part file. It is not a free-text name or a
reference only. Density is an expression with units (`2.70 g/cm^3`, `0.0975 lb/in^3`).
packages/document resolves it to kg/mm³. `KernelApi.massProperties(shape, density?)` returns mass and
the inertia tensor when a density is given. Wren ships a built-in material library (M1); STEP
export writes material and density through `XCAFDoc_MaterialTool` (M5).

**Why.** Owner request (2026-11-08): users must be able to assign a material and density to parts.
Keeping the values inline keeps documents self-contained and mergeable by stable IDs, and survives
library changes. `libraryId` lets the UI offer "reset to library values".

**Consequences.** The expression/units engine must support compound units (mass/length³). The
inspector shows material and mass. BOMs (M6) list the material.

---

## ADR-005 — M0 integration decisions (2026-11-08)

1. **COEP `require-corp` everywhere** (SW, dev/preview server, `_headers`). Safari/WebKit has not
   shipped `credentialless` (through 26.5), so `credentialless` would leave every iOS browser
   un-isolated. All assets are self-hosted, so `require-corp` costs nothing. COOP `same-origin`
   severs `window.opener`, so OAuth flows (M2.5) must use redirects, not popups.
2. **Kernel Wasm is runtime-cached, not precached.** The SW precaches the app shell. The kernel
   `.wasm` and glue go in a `CacheFirst` `whittle-kernel-v1` cache the first time they load, so the
   first visit doesn't block SW install on megabytes and phones don't download a kernel they may never
   use. They are available offline after first use (verified by E2E).
3. **Lazy viewport.** three.js + the viewport is ≈ 240 KB gzip, nearly the whole 250 KB
   initial-route budget, so it is `import()`ed after the shell paints. Initial-route JS is 122 KB gzip.
4. **Studio environment built after the first body frame.** PMREM generation of the procedural
   `RoomEnvironment` compiles and renders several shader passes. Profiling on software GL
   (SwiftShader, as in CI and this dev container) showed it as a ≈ 1.6 s main-thread block before
   the first frame, and it starved the kernel worker's startup. The viewport now renders with a
   hemisphere fill light first and builds a 64² environment on idle after the first body frame.
   Warm time-to-box went from 2.5 s to ≈ 1.0 s on software GL.
5. **Kernel boot waits for the isolation outcome** (`whenIsolationSettled`), so a kernel is never
   booted in the document that the first-visit isolation reload discards. The threaded build is used
   iff `crossOriginIsolated`.
7. **Deploys are gated on CI** (reviewer M0 defect 6): the Pages deploy is the last job of `ci.yml`
   and needs lint, unit tests, build/size and the Chromium + package E2E suites. Firefox and WebKit
   E2E run but don't gate yet: on the first CI run, headless Firefox never rendered the box (cause
   under investigation; failures now surface their reason through `firstBodyRendered`), and
   Playwright WebKit cannot reload offline under a SW (harness limitation; those two tests are
   skipped on WebKit). Make them gating once they're green.
8. **Touch orbit fix.** The render-on-demand loop stopped between touch moves because camera-controls
   only applies drag deltas inside `update()`. The loop now ticks for as long as a pointer is down.
   Covered by phone-emulation E2E (`apps/web/e2e/touch.spec.ts`).
6. **CI visual baselines.** UI screenshot baselines were recorded in the dev container. CI runs the UI
   suite with `--ignore-snapshots` until CI-generated baselines are committed.

---

## ADR-006 — Expression semantics for bare numbers and units (2026-11-08)

**Decision.**
- A bare number takes the default unit of the dimension it is used as: length → the document length
  unit, angle → the document angle unit, mass → g, density → g/cm³, pressure → MPa.
- In `+`, `-`, `min`, `max` and `atan2`, a bare number next to a dimensioned operand takes that
  operand's default unit (`width + 5` in an mm document means 5 mm).
- `pi` is a plain number: write `sin(pi/2 rad)` in a degree document.
- A name resolves to a parameter before a unit, except directly after a number (`2 mm` is a unit,
  `mm` alone can be a parameter named `mm`, which is discouraged).
- Dimension vectors are `[length, mass, angle, time]`. Time exists only so that pressure and stress
  (MPa, GPa) in material properties type-check.
- Renaming a parameter rewrites every reference to it in one undo step.

**Why.** It matches how engineers type values ("5" in an mm document means 5 mm) and keeps unit
errors explicit. `5'6"` is not parsed as feet plus inches; write `5ft + 6in`.

---

## ADR-007 — M1 app integration decisions (2026-11-08)

1. **Picking rolls the model back to the feature's input.** While a feature's pick field (edges,
   faces) is active, the viewport shows the part as it was *before* that feature. Picks therefore
   always name input geometry, never geometry the feature itself created (Onshape behaves the same).
2. **Real regen engine by default.** `?engine=fake` (a main-thread stand-in over the low-level kernel)
   stays for fast UI work only. All E2E runs on the real engine.
3. **In-app welcome instead of a landing page** (owner decision). The app stays at `/wren-cad/`, so
   installed PWAs keep working. The welcome card offers the demo bracket, a new part, install, and
   the repo and licence links.
4. **Kernel boot starts before React's first render**, and download-progress updates are throttled
   (8/s). Warm first body went from 1.38 s to 0.81 s on software GL.
5. **Autosave** to the local library 500 ms after edits settle and on `visibilitychange: hidden`. The
   last document reopens on launch.

---

## ADR-008 — M1 gate fixes in the app (2026-11-08)

1. **Reference healing is folded into the next user edit.** `FeatureStatus.rebound` (name and
   fingerprint) is applied as extra patch ops in front of the user's next command, in the same undo
   step (`apps/web/src/model/heal.ts`). A standalone history entry would make the first undo a
   no-op, and the store has no history-free patch. Until then the engine keeps rebinding.
2. **Opening a `.wrencad` never overwrites a different library entry.** Same `meta.id` with
   different content (document files or extra files) opens as a new entry: new id, " (copy)" when
   the name is taken, and a non-modal note. Only an identical project reuses its entry.
3. **Imports.** Open/Import (inspector, ⌘O) and drag-and-drop add an `ImportFeature` to the open
   part; the library's and the welcome card's "Open or import…" start a new document for it (no
   part is being worked on there). Bytes live at `imports/<featureId>.<format>` and are sent to the
   engine once per part and worker (keyed by sha256), again after `closePart`.
4. **Mesh cache for instant open.** Fine meshes go to `.wren/meshes/` (FILE_FORMAT.md) with the
   document. On launch the last document is read before React renders and the viewport is created
   only after that read (≤ 400 ms): creating the view compiles shaders — a ≈ 0.5 s main-thread task
   on software GL — which otherwise delays the IndexedDB/OPFS read behind it. Cached open went from
   ≈ 0.9 s to ≈ 0.4 s (warm, SwiftShader); live regen then replaces the cached bodies.
5. **Library thumbnails are rate-limited** (first save, flushes, else every 30 s): reading back the
   WebGL canvas costs ≈ 200 ms on software GL and stalled interaction during editing.
6. **Sketch overlays track the camera adaptively**: every frame while it moves or a pointer is
   down, otherwise a 200 ms check. A perpetual `requestAnimationFrame` loop kept the compositor busy.
7. **The fake engine is dev/test only** (`import.meta.env.DEV`); production builds do not contain it.
8. **CI runs the web E2E with one worker** (2-vCPU runners, SwiftShader, Wasm threads). Heavy flows
   use `test.slow()`; tests wait on app signals (`sketchSettled`, `idle`, camera settled), not time.
9. **Sketch solver tolerance and coplanarity.** The solver treats a dimension within 1e-7 × sketch
   size as satisfied and does not move geometry, so two sketches each ~1e-5 mm off can leave
   sliver faces where faces should be coplanar. The acceptance E2E draws oversize so dimensions
   really solve; a polish step in `packages/sketch` is proposed for M2.


## ADR-009 — M2 touch & tablet: contracts and split (2026-11-08)

**Context.** M2 (PLAN §12) adds the tablet and phone shells, the gesture map, Pencil drawing with
primitive recognition, push/pull direct editing with a same-frame preview, and phone measure,
section and export.

**Decisions.**

1. **Gestures.** The viewport owns continuous navigation: orbit, pan, pinch-zoom and twist-roll.
   It only *reports* discrete gestures (`onGesture`: tap, double-tap, long-press, two- and
   three-finger tap); the app decides what each means. This keeps undo/redo and context menus
   out of the viewport.
2. **Palm rejection is an input policy, not app logic.** With `setInputPolicy({ penDraws })`, pen
   pointers never orbit, and touch taps are suppressed while a pen is down or was used within
   `palmRejectMs`. Fingers still navigate while the Pencil draws, as in Shapr3D.
3. **The push/pull preview is built by the viewport from meshes it already holds.**
   `setPreview({ kind: 'prism' })` translates the picked faces' triangles and adds side walls, with
   no kernel round trip, so feedback lands in the same frame (§10 ≤ 16 ms). The exact OCCT result
   is committed on release as a `PushPullFeature`. In M2 the kernel supports planar faces only:
   prism of the faces, then fuse (outward) or cut (inward), with names per naming.ts M2.
4. **Measure runs in the kernel (B-rep exact), section in the viewport.**
   `ModelingApi.measure(partId, a, b?)` uses BRepExtrema/GProp on the latest regen. The section
   is a clipping plane with stencil caps, so it needs no kernel work.
5. **Stroke recognition is a pure function in `packages/sketch`, run on the main thread** (no
   Wasm), so the clean-up shows while the stroke is still live. The result becomes entities plus
   constraints in the same way as the drawing tools' fragments.
6. **Phone tier loads the kernel lazily** (PLAN §8.4): the phone shell is a viewer of cached
   meshes until the user starts an edit or a measurement.
---

## ADR-010 — M2 platform: installed iPad PWA, tiers, CI performance budgets (2026-11-08)

1. **No page zoom, no page scroll, no browser chrome behaviour.** iOS Safari ignores
   `user-scalable=no`, so the viewport meta carries it (Chromium and Android honour it) and
   `platform/page-guards.ts` also cancels `gesturestart/change/end` and multi-touch `touchmove`.
   Double-tap zoom is prevented with `touch-action: manipulation` on `html`; the canvas stays
   `touch-action: none` and is unaffected (camera-controls reads pointer events, which cancelling
   touch/gesture events does not suppress; `touch.spec.ts` pinch still passes). `body` is
   `overflow: hidden` + `overscroll-behavior: none`, with `user-select: none` and
   `-webkit-touch-callout: none` except in inputs/textareas/`[data-selectable]`. Safe-area insets
   are exposed as `--safe-top/right/bottom/left` (`env(safe-area-inset-*, 0px)`). Cost: disabling
   page zoom is an accessibility trade-off (Lighthouse's `meta-viewport` audit flags it). The app
   must provide its own zoom (viewport camera, UI scale) instead; it is a CAD canvas, not a document.
2. **Status bar `default`**, not `black-translucent`: the shells follow light/dark themes and a
   translucent bar would put white text over the light theme. iOS 26 generates the splash screen
   from the manifest `background_color` and icon, so no per-device `apple-touch-startup-image` set.
   The manifest has one `theme_color`; light/dark theme colours come from the two
   `<meta name="theme-color" media=...>` tags.
3. **Tier detection.** A recognised UA decides first: iPhone/iPod = phone; iPad UA, or iPadOS in
   desktop-class mode (`platform MacIntel`/Macintosh UA with `maxTouchPoints > 1`; real Macs have 0) =
   tablet, even when a trackpad flips `(pointer: fine)`; Android with `Mobile` = phone, without =
   tablet. Everything else keeps the pointer + short-side rule. Touch-screen Windows laptops stay
   desktop. `platform/tier-policy.ts` is the one place for the tier's regen cache budget (desktop
   default 128, tablet 4, phone 2), mesh quality (phone `coarse`, others `fine`; PLAN's "medium"
   for tablets needs a third `MeshQuality` value, proposed to the contract owner) and kernel boot
   policy (`eager`, phone `onEdit`).
4. **CI performance gate.** `perf` job in `ci.yml` gates the Pages deploy: shell TTI (cold context,
   fast-4G throttle via CDP, first-document shell visible), peak memory, and the viewport package's
   `WREN_PERF=1` probes. Time budgets are multiplied by `PERF_FACTOR` (`e2e/perf/budgets.ts`):
   **3 on CI, 1.5 locally**, override with `WREN_PERF_FACTOR`. Rationale: the 2-vCPU runners have
   no GPU (SwiftShader) and measured 2-4x slower main-thread work than a mid-range laptop; 3 leaves
   headroom for noisy neighbours without hiding a 2x regression. Memory is not scaled.
5. **Memory measurement.** `performance.measureUserAgentSpecificMemory()` is preferred but headless
   Chromium reports it unavailable even when cross-origin isolated, so the test also reads the
   browser process tree's PSS from `/proc` (includes the kernel worker's Wasm and SwiftShader's
   software GPU buffers, so it over-states a real iPad tab) and the JS heap, and asserts the largest
   against 1 GB. Real-iPad numbers still need a Safari Web Inspector pass at the M2 gate.
6. **Lighthouse** runs via `@lhci/cli@0.16.0` (pinned, invoked with `npx`, not in the lockfile),
   non-gating, 3 runs, with warn-level assertions. Lighthouse 12+ has no PWA category, so
   installability is asserted in `pwa-shell.spec.ts` instead.
7. **E2E on slow runners.** CI runs Playwright with `--trace retain-on-failure` (still one worker);
   traces land in the existing failure-only `playwright-report-*` artefact. The installed-PWA
   checks run as `chromium-touch` (gating) and `webkit-ipad` (non-gating) projects.


## ADR-011 — M2 sketch: stroke recognition and solver polish (2026-11-08)

**Context.** ADR-009 item 5 puts Pencil recognition in `packages/sketch` as a main-thread pure
function; ADR-008 item 9 left driving dimensions up to 1e-7 × sketch size off after a solve.

**Decisions.**

1. **Recognition pipeline** (`packages/sketch/src/recognize.ts`): resample at bounding-box
   diagonal / 40 (ShortStraw), straw corner candidates, then per-segment total-least-squares
   lines with split / hook-drop / merge, and Pratt circle fits for whole-stroke circles and arcs.
   Thresholds are relative to the stroke length L, which is measured on the resampled polyline:
   per-sample jitter inflates the raw length up to 2× on slow strokes and would loosen every
   threshold. A 0.3 × tolerance floor absorbs hand noise on short strokes.
2. **Arc vs polyline vs circle vs oval.** A circle fit alone accepts polylines that turn one way
   and ovals. An arc must also have uniform turning (no 8% / 15% window holding a corner's share),
   beat a two-line model, and progress monotonically. A circle must have a principal-axis aspect
   ≤ 1.2 (ovals of 1.3 and above are reported as closed polylines with confidence 0.3). When in
   doubt, the result is the polyline: a stroke wrongly turned into an arc is worse than an arc
   kept as a stroke.
3. **Clean-up is exact.** Snapped vertices are intersections of the fitted lines, with exact
   coordinates on horizontal/vertical lines, so `strokeFragment` derives constraints from the
   geometry (only kinds in `implied`). The fragment solves without moving and has no redundant
   constraints (a direction union-find skips a loop's last right angle). `implied: ['coincident']`
   means the ends were joined; the fragment shares the point instead of adding a constraint.
4. **Rectangle tolerance is 2 × angleTolerance per corner** (12° by default). Snapping to an
   axis uses angleTolerance on the fitted orientation (circular mean of 4θ).
5. **Solver polish** (`packages/sketch/src/polish.ts`): after every accepted solve and drag step,
   minimum-norm Gauss–Newton steps (CG on J Jᵀ, unit-scaled rows, finite-difference Jacobian of
   our own residual rows) until every row is ≤ 1e-11 mm (1e-13 rad). The minimum-norm step keeps
   under-constrained geometry from drifting, and redundant consistent rows are harmless. Exact
   geometry is returned unchanged (no step is taken), and a step is kept only if it lowers the
   worst residual. The conflict search does not polish: it only needs yes/no answers. Cost: drag
   median on the 200-entity chain went from ≈ 0.50 ms to ≈ 0.57 ms. A polish with real work on
   200 entities takes ≈ 0.7 ms.
## ADR-012 — M2 UI: sheet, keypad and tablet rail (2026-11-08)

1. **The bottom sheet moves with a CSS transform, not Motion.** Motion's features load lazily (ADR-005
   keeps ~25 KB off the initial route), and a `style={{ y }}` motion value is not rendered until they
   arrive, so the sheet sat at its open position on first paint. The sheet now renders
   `translateY(...)` from React state: live under the finger, and a `transition` on
   `--duration-standard` (260 ms, mirrored in `tokens.css` from `motion.ts`) when it settles.
   `prefers-reduced-motion` already zeroes CSS transitions globally. Release velocity is projected
   over 180 ms (the `fast` preset) before picking the nearest snap; a fast flick always moves one snap.
2. **Stages use `overflow-clip`, not `hidden`.** A hidden box can be scrolled by focus or
   `scrollIntoView`, which dragged a translated sheet's off-screen part into view and shifted the
   whole stage by ~28 px.
3. **`Measurement` is declared in the UI package** (`measure/types.ts`) because `@wren-cad/contracts`
   has none yet (only `MassProperties`). It is structural: replace it with the contract type when the
   lead adds it (proposed diff in the M2 UI hand-off).
4. **Tablet rail groups.** Tools are reachable through their group (`[data-tool-group]`); a group
   with several tools opens a flyout containing the same `[data-tool]` buttons, so tests that click
   a tool on tablet must open its group first. Single-tool groups (Sketch, Inspect → Measure) stay
   one tap. The tutorial uses comma selectors (`[data-tool="x"], [data-tool-group="y"]`) to point at
   whichever is visible.
5. **The keypad is placed, not floated.** Below the field if it fits, else above, else docked at the
   bottom with a compact layout; it is portalled and follows the field every frame (sheets animate).
   Keys never take focus, and the keyboard toggle exists in both layouts. Parameter names come from
   `ParamNamesContext`, which the shells fill from `paramsTable`.
   *M2 gate:* landscape phones (844 × 390) are wide but short, so `placeKeypad` also tries beside
   the field (right, then left) and the top edge. When even the compact layout docked at the
   bottom would cover the field, it returns `scrollBy` and the keypad scrolls the field's
   sheet or panel (never the page, never a container of the 3D view, whose overlays would shift
   against the canvas) so the field sits just above it. The field is never left under the keypad.
6. **Touch targets are 44 px everywhere**, including `Segmented size="touch"` (was 40). The drag
   handle of a sheet is the one exception (28 px strip): the whole peek area drags and the handle is
   keyboard-operable.


## ADR-013 — Push/pull in the kernel: prism + boolean + seam merge (2026-11-08)

**Context.** M2 push/pull (`PushPullFeature`, naming.ts "M2 additions") moves planar faces of one
body along their outward normals by a signed distance. OCCT offers three routes: sweep each face
with `BRepPrimAPI_MakePrism` and fuse/cut the prisms; the form feature `BRepFeat_MakePrism`; or the
local-operation tools in `LocOpe`.

**Decision.**

1. **Prism + one boolean.** Each selected face is copied and swept by `d · n` (outward for d > 0,
   into the body for d < 0). Then all prisms go into one `BRepAlgoAPI_BooleanOperation`: fuse
   when d > 0, cut when d < 0. `BRepFeat_MakePrism` takes one sketch face and one direction per
   operation, so faces with different normals would need chained operations. Its history goes
   through `LocOpe` gluing maps; `Generated` is reliable only for the lateral faces of the basis,
   and its "from/until" face logic expects a sketch face lying on a support face. Prism + boolean
   gives exact `Generated` (walls from boundary edges, `LastShape` = the moved face) and the
   general boolean's `Modified`/`IsDeleted`. The faces are copied first, so the tool and the body
   share no topology, and the boolean sees the coincident faces geometrically.
2. **Seams are merged, but only the ones the operation created.** Without a merge, pulling a box
   top up leaves a seam line around the box, at the old height: the walls are coplanar with the
   sides but are separate faces. Pulling a pocket floor up flush leaves the floor as a separate
   face inside the top. So `ShapeUpgrade_UnifySameDomain` runs with every edge kept (`KeepShapes`)
   except the seams between faces on the same surface that are:
   - old face + wall,
   - old face + moved face,
   - wall + wall,
   - or two pieces of the same face.

   Vertices away from moved faces and walls are kept too. Two old faces never merge, so earlier
   coplanar splits are untouched. Two different moved faces never merge either: both keep their
   names.
3. **Name priority when faces merge: old > moved > wall.** A wall merged into an old side face
   takes that face's name, and the box keeps its six names. A moved face that ends up flush with
   an old face is swallowed: the old face keeps its name and the moved face's name disappears (the
   naming.ts "faces swallowed by the move disappear" rule). Walls that survive are
   `F<id>:side(<edge name>)`. Splits re-index `#k` as usual (`finalizeNamed`). Names flow through
   the boolean's history, then through the `BRepTools_History` of the unify and fix steps.
4. **Validity.** The result is checked with `BRepCheck_Analyzer`. `ShapeFix_Shape` runs only when
   the result is invalid, with names mapped through its re-shape history. If the result is still
   invalid, the call fails with `OPERATION_FAILED`; an invalid solid is never returned. If the
   push removes everything, it fails with `OPERATION_FAILED` ("removes the whole body", with a
   hint and the faces as `entityRefs`). A push that splits the body warns and returns the solids
   as one body.

**Consequences.** A pushed box stays a 6-face box, and downstream references to its faces and
edges keep resolving by exact name. A pocket pulled flush leaves no trace. The cost is one
UnifySameDomain pass, restricted to the operation's seams. Curved faces stay `UNSUPPORTED_FEATURE`
in M2. Offsetting curved faces (`BRepOffset_MakeOffset` with per-face offsets) is the natural M3
extension, and it would also extend non-perpendicular neighbours instead of adding walls.

**Addendum (M2 gate): one step per normal group.** Sweeping every face in one boolean leaves a
notch where two moved faces meet: pulling a plate's top and right side +5 gave the right bbox but
missed the 5 × 5 × length corner block (62500 instead of 63750 for 80 × 50 × 10). The regen engine
(`pushPullSteps`, kernel-client) now groups the selected faces by outward normal (equal within
1e-6 per component after normalising), sorts the groups by normal (x, then y, then z), and runs
one kernel push/pull per group, in that order. Before each later step it finds that group's faces
on the new body by persistent name; moved and untouched faces keep their names, so this is an
exact lookup, never a guess. A face that no longer exists by name (swallowed by an earlier step)
fails the feature (`UNRESOLVED_REFERENCE`, face named). At convex corners the result is the uniform
offset: the side moves after the top, when it is already taller. Inward pushes are unchanged
(top + side −3 is 77 × 50 × 7 either way). A single normal, or any curved face, still runs as one
step. The C++ façade did not change. The viewport preview draws one prism per group plus a fill
block for each convex edge shared by two groups (push-pull.ts), so it matches the result.

## ADR-014 — M2 viewport: camera veto, section caps, GPU prism (2026-11-08)

- **Camera veto.** Pen presses (with `penDraws`) and presses on handles are kept from the camera by a
  window-capture `pointerdown` that disables camera-controls (private `_enabled`) for that one
  event and restores it in a bubble listener and via `setTimeout(0)`. This relies on
  camera-controls internals, so the dependency is pinned to 3.1.2.
- **Double-tap fit** stays the M1 behaviour until the app subscribes to `onGesture`; from then on the
  viewport never acts on gestures itself.
- **Section.** A three.js `ClippingGroup` wraps the body root, the ID-buffer root and the
  highlights, so clipped geometry is neither drawn nor picked. The `WebGPURenderer` is created
  with `stencil: true`. Caps use a per-body stencil pass: a back-face increment, a front-face
  decrement, then a plane quad drawn where the count is non-zero, which also resets it. This
  assumes closed shells. WebGPU is untested in CI (no adapter) and needs a real-device check.
- **Prism preview.** The prism is built once from the faces' triangles and their boundary edges
  (welded by position). A per-vertex `lift` attribute plus direction and distance uniforms move it
  on the GPU, so a distance update allocates nothing. Cuts draw a second mesh with depth test off
  so they show through the solid. Measured on SwiftShader: p95 6.5 ms from handler to render
  (same frame).
- **Gesture timing** uses event timestamps, not handler time, so it survives main-thread stalls.
  The long-press timer gives queued moves 60 ms to cancel it when it fires late.

## ADR-015 — Feature tree: sketches nest under the feature that uses them (view only) (2026-11-08)

**Context.** The feature tree lists sketches and features in strict serial order. Most sketches feed
exactly one feature, so the tree carries a lot of near-duplicate rows. That hurts most in the phone
and tablet bottom sheet. SolidWorks and FreeCAD nest the sketch under its feature; Onshape, Fusion
360 and Shapr3D keep a flat history.

**Decision.** Nest by default, as a *presentation* of the flat feature list. The document, the
JSON Schema, regeneration and naming do not change. A flat ordered list is also what feature-level
diff and three-way merge (M2.5) work best on.

1. A sketch consumed by exactly one feature is shown as a collapsible child of that feature, wherever
   the feature sits in the list.
2. A sketch consumed by several features, or by none, stays top-level. A shared sketch carries a
   "used by N" badge.
3. Reordering a feature moves its nested sketch with it. The document order stays valid: the sketch
   comes immediately before its consumer.
4. The rollback bar cannot stop between a feature and its nested sketch. Rolling back above the
   feature rolls back both.
5. A new sketch shows top-level until a feature consumes it, then it tucks under that feature.
6. Deleting a feature asks inline (non-modal) whether to keep its nested sketch. A kept sketch pops
   out to the top level.
7. A view setting "Show sketches in the history" restores the flat serial list.

**Consequences.** Consumption is derived from the features' references (profile regions, axes,
up-to targets), so the tree needs a small pure helper that computes the nesting and is unit-tested.
Implemented in packages/ui (FeatureTree) and apps/web, after the M2 integration lands.
## ADR-016 — M2 app integration: gestures, direct editing, tiers (2026-11-08)

1. **One input path per pointer type.** With `onGesture` subscribed, touch taps select through
   the viewport's `tap` gesture and the workbench's pointer-up path ignores touch in model mode;
   mouse clicks (they carry Shift/⌘) and Pencil taps (with `penDraws` the viewport reports no pen
   gestures) keep pointer-up. Sketch mode keeps its own pointer path for every type. Double-tap
   zooms to the face (`zoomTo(centroid, faceRadius / 2)`, so the face fills the view) or fits on
   empty space, and is ignored while a sketch shape is in progress; long-press opens the context
   bubble (view actions on empty space); two/three-finger taps undo/redo in every mode.
2. **The context bubble hides while the camera moves** and appears 320 ms after a new selection
   (the double-tap window). It is anchored at `worldToScreen` of the picked point, recomputed
   when `onCamera` reports rest, so orbiting never re-renders the shell; the delay keeps a second
   tap of a double-tap on the model instead of on a bubble that popped up under the finger. The
   bubble's tip passes taps through. Tablet: Sketch / Push/pull (flat faces), Fillet / Chamfer
   (edges), Extrude / Cut / Revolve (regions), Measure; phone: Measure, Section (viewer-first).
3. **Push/pull** follows the viewport recipe (ADR-014): the arrow on the first face's centroid
   and normal, the drag projected on the screen image of the normal (snapped to 0.1 mm), handle
   and GPU prism updated inside the pointer handler, the chip once per frame. Faces of several
   normals preview as one prism per normal. A press on the arrow without a drag keeps it for a
   typed value. The preview stays up until the regen with the new feature lands (no flash of the
   old shape). Curved faces are refused before the drag (the prism cannot show them); the
   kernel's errors (e.g. "removes the whole body") are shown as a toast and on the feature.
4. **"Cut" for sketch regions** (bubble): an extrude with `op: 'cut'`, reversed, through all,
   with the profile pick field left open so more regions can be tapped. With no Hole tool yet,
   this is how the tutorial's holes are made. A visible sketch region drawn over a face now wins a
   tie with that face (`resolvePick`), so tapping a hole sketched on a face selects the hole.
5. **Pencil.** Touch tiers set `penDraws`. In sketch mode a pen press draws a stroke (a pen tap
   is a click for the active tool, a press on geometry with no tool drags it), recognised live
   (ink + cleaned-up shape as preview entities, a shape chip by the pen) and committed through
   `commitEdit` with the pending-click logic. Only open strokes' free ends get end-point
   inference: a hole's circle centre must not snap onto a nearby edge. Once the Pencil has been
   used in a sketch session, fingers no longer draw there (PLAN §9.3). Fingers can drag-to-draw
   two-click shapes (the press is the first click). Recognition is imported from
   `@wren-cad/sketch/recognize` only; the package root no longer re-exports it, since the root is
   on the initial route and the re-export would pull the recogniser into it.
6. **Tutorial conditions are document facts** (`app/tutorial.ts`): a sketch; a closed loop of
   ≥ 3 lines; a driving dimension not being edited; an extrude / a cut / a fillet that rebuilt;
   a parameter used by a feature whose value changed after it was first used; an export since
   the tour began. The tour starts on a new part. Coach cards for targets low on the screen dock
   at the top, and cards never cover the bubble, the value chip or the keypad.
7. **Tiers.** `policyFor(tier)`: the regen budget goes to the worker at creation and again via
   `configureRegen`; phones skip the fine pass and cache coarse meshes. Phones boot the kernel on
   the first edit (`apply`), measurement or exact export, or when the document has nothing
   cached; until then the cached meshes' first frame is the "first body" mark, and the loader only
   shows while the kernel is actually loading. Attention markers are `setMarkers` (dashed warning
   polylines and a dot) instead of ghost meshes.
8. **Overlays against the chrome.** Tablet and phone stages expose `--chrome-top`,
   `--chrome-left` and `--chrome-bottom` (the sheet's visible height at rest; on the tablet at
   least up to the bottom-right chips); the Library button, sketch status, sketch toolbar, prompt
   chip and toasts are placed with them. The app keeps the sheet snap and section (controlled
   props); a sheet the app opened for the user (a new feature's inspector, Measure on a tablet)
   collapses again on Done.
9. **Import attachments.** Saved files (library, `.wrencad`) never carry orphans: only the
   attachments the current document references, plus all non-import extra files. In memory an
   orphan stays while the undo/redo history still mentions its path
   (`DocumentStoreImpl.historyMentions`), so undoing the delete always finds the bytes; once the
   history has dropped it (it fell off the end, the redo branch was replaced, the document was
   closed) it is pruned at the next save.
10. **Tool groups.** Section joins Measure in the Inspect group, so Inspect is a flyout (ADR-012
    item 4's single-tool Inspect no longer holds). `toolGroups` is the single source of truth. (The
    desktop bar's temporary flat set, `commandBarTools`, is gone: ADR-017.)
11. **Cached open, profiled.** On SwiftShader the critical path is the library read (≈ 60–80 ms
    after the main chunk evaluates), the view's creation (≈ 40–60 ms) and its first frame with
    the cached bodies, which compiles their shaders (≈ 120–160 ms). Interleaved A/B runs (8 + 8
    reloads per variant) found no gain beyond run-to-run noise (± 40 ms under load) for: reading
    the library in a worker (worse: +55 ms, the worker's start-up outweighs the decode it saves),
    creating the view without waiting for the read (much worse, as in ADR-008 item 4), fetching
    three.js before React's first commit, deferring the idle shader warm-up past the cached frame,
    and dropping the view cube. None of them was kept.
12. **Fingers in sketch mode (M2 gate D1, D9).** Presses are tracked per pointer id (a pen and a
    finger, or two fingers, are down together). Before the Pencil is used, only a lone finger
    draws, drags or picks: the session withholds its press from camera-controls. When a second
    finger lands, the one-finger action is cancelled (a finger drag's first click is taken back)
    and the withheld finger is handed to camera-controls by re-dispatching its `pointerdown` on the
    canvas at its current position (a synthetic event the workbench ignores, `pointers.ts`).
    camera-controls then sees both fingers (pinch, pan, twist); the viewport's gesture recogniser
    already saw both (window capture), so two/three-finger taps undo/redo as in model mode, and
    their releases place nothing. With a drawing or dimension tool active, a double-tap is never
    "fit" (its taps are tool clicks).

## ADR-017 — Dimensions to the origin, axes, planes and model geometry (2026-11-08)

**Context.** Sketch dimensions and constraints could only reference the sketch's own entities. Users
could not dimension a hole "20 mm from the origin" or an edge "15 mm from the right plane", so they
had to anchor sketches with `fix`. That is fragile: it breaks design intent, and nothing follows
when the origin is meant.

**Decision.**

1. **Origin and axes (now).** Every sketch implicitly has a fixed origin point and its two axes:
   reserved ids `@origin`, `@x` and `@y` (contracts/sketch.ts). These are the part origin projected
   onto the sketch plane (sketch-local (0, 0), which is how sketch frames are already placed), and
   the lines through it along u and v.
   - They are drawn as reference geometry (a small origin glyph and thin dashed axes, distinct
     from construction lines). Dimension and constraint tools can pick them, and drawing inference
     snaps to them.
   - They are never stored in `entities`, never form profiles, and carry no degrees of freedom.
     The solver adds them as fixed geometry when a constraint references them. The regen engine
     uses the same solver core, so documents regenerate identically.
2. **Planes, model edges and vertices (M3, with Convert Entities).** Dimensioning or constraining to
   model geometry brings it into the sketch as a **linked reference entity** (projected, fixed,
   construction). It is the same mechanism as Convert Entities, with `construction: true`.
   - Origin planes and planes perpendicular to the sketch project to lines.
   - A lost source makes the sketch "needs attention" (ghost + Re-pick), never a silent re-pick.
   - Planes parallel to the sketch are dimensioned as the sketch plane's offset, not in-sketch.
**Implementation of item 1 (M2).**

- *Solver.* The references are added to the model (grounded parameters) only when a constraint
  uses them, so other sketches solve bit for bit as before. Each axis is a line from the origin to
  an internal unit point (`@x:end` / `@y:end`, reserved ids). A constraint that involves only
  references is ignored when it already holds and reported otherwise. Axes refuse length, midpoint
  and equal. The polish and the conflict search see them as ground, like `fix`ed geometry; they are
  never listed in `SketchConflict.fixed` and never offered for removal.
- *Inference.* Origin coincident 0.98 and axis point-on 0.68 (the user's geometry: 1 and 0.7), so
  a real point or curve at the same spot wins. Coincident with the origin always makes a new point
  plus a constraint (the origin is not an entity to merge into). A line whose two ends are on the
  same axis gets no extra horizontal/vertical, which would be redundant.
- *Picking.* The user's points, then the user's curves, then the origin, then the axes, nearest
  first within a tier. "Never block the user's geometry" includes curves: a line through the origin
  wins there, and its end point (if any) is the same place for dimensioning.
- *Dimensions.* Origin ↔ point is a two-point dimension (h/v/aligned by label placement); axis ↔
  point the perpendicular distance; axis ↔ line an angle from the axis, or a distance when parallel;
  the origin or an axis ↔ circle/arc measures to its centre (dimensioning holes is the common case).
- *Display.* Through the existing sketch overlay: the axes as construction (dashed) curves `@x` /
  `@y`, drawn first, across the visible view × 1.25 (redrawn when the view leaves that span or
  shrinks 2.5× inside it), the origin as a faded construction point `@origin` and a small solid
  cross (`@origin:glyph:*`, picked as the origin), all DOF `fixed`. Without a viewport style flag
  the axes share the dashed style of a fully constrained construction line and set the overlay's
  dash length (view-relative); a `reference` style flag on `SketchResult` curves/points is proposed
  for the lead (thin, muted, excluded from dash sizing).

## ADR-018 — Grouped desktop command bar and nested feature tree (2026-11-08)

**Grouped bar.**

1. **One definition.** The desktop `CommandBar` renders `toolGroups` like the tablet rail; the flat
   `commandBarTools` list was removed. Categories: Sketch (direct), Solid (extrude, push/pull,
   revolve), Modify (fillet, chamfer, shell, pattern), Hole (direct), Inspect (measure, section) and
   More. No Reference category yet: no plane/axis/point tool exists (M3); no sweep/loft/boolean tool
   ids exist, so none were invented. Hole left Solid for its own category (PLAN §9.1), so the tablet
   rail gained a Hole button.
2. **Face = last-used tool.** A category button shows the active tool of its group, else the last one
   used (`whittle.lastTools` in localStorage, written whenever the active tool changes, so shortcuts
   and the palette count), else the first. Click opens the flyout (it does not run the face tool:
   "one-click repeat" is the shortcut). Its accessible name is "<face>, <Category> tools", which
   contains the visible label (WCAG 2.5.3) and keeps `getByRole('button', { name: 'Extrude' })` for
   the flyout item. Touch and pen: a 420 ms hold or a 14 px upward drag opens it, and releasing over
   a tool picks it. Mouse presses never start the hold.
3. **Keyboard.** The Radix toolbar roves across categories; ArrowUp, Enter or Space opens a flyout
   with the face tool focused; arrows, Home and End move inside (disabled tools stay focusable so
   their hint can be read); Escape closes and returns to the category; Tab closes.
4. **Hints per tool.** `ToolDef.comingIn` (PLAN §12: shell, pattern and hole wizard are M3) feeds
   `toolHint`; a tool with no milestone says "Not available yet".
5. **E2E.** Desktop and tablet tests use `tool(page, id, how)` in `apps/web/e2e/helpers.ts`, which
   opens the category first. `data-tool` ids are unchanged; category buttons carry `data-tool-group`.

**Nested tree (ADR-015 implemented).**

6. **Derived, never stored.** `computeNesting` (packages/ui `logic/treeNesting.ts`) walks each
   non-sketch feature for entity references (duck-typed: `name` plus an entity `kind`) whose name
   starts `S<sketchId>:`. A suppressed consumer still consumes; sketch features are never consumers;
   a consumer listed before its sketch never nests it. One consumer nests; two or more (badge "used
   by N") or none stay top-level.
7. **Flat ARIA tree.** Rows stay siblings with `aria-level` 1 or 2, `aria-posinset`, `aria-setsize`
   and `aria-expanded` on parents, so row handling is unchanged. Expanded state is local and starts
   collapsed; selecting a nested sketch opens its parent. Keys: Right/Left expand, collapse, step in
   and out.
8. **Reordering a feature** moves it with its sketches via ordinary `moveFeature` steps
   (`planUnitMove`: sketches first going up, feature first going down; the block lands right after
   the feature of the item above). The tree reports them through `onReorder`; the app applies them as
   one undo step after a dry run on a scratch store (`reorderFeatures`), so a refusal leaves the
   document untouched. Without `onReorder` the steps go through `onMove` and are put back on a
   refusal. Nested sketches have no handle of their own.
9. **Rollback** positions between a nested sketch and its feature are not offered
   (`allowedRollbacks`): keyboard steps and drags skip them, "Roll to here" on a nested sketch rolls
   to after its feature.
10. **Delete** with nested sketches shows an inline group under the row (not a dialog, not a
    treeitem child of the tree root): "Delete sketch too", "Keep sketch", Cancel; Escape cancels.
    Both removals are one undo step (`onDelete(id, alsoIds)`).
11. **Setting.** "Show sketches in the history" (`whittle.nestSketches` = `flat`) lives in the row
    menu and the palette; the app owns the state and persists it with try/catch storage helpers.

## ADR-019 — M3 contracts (2026-11-08)

**Context.** The M3 contracts were written early, while the M2 deploy ran. M3 adds eleven feature types, linked sketch geometry and offset
dimensions, and every workstream implements against these contracts.

**Decision.**

1. **Order.** The PLAN order stands: M2.5 (connections, sync, version control) comes before M3.
   An earlier draft of this ADR put M3 first; the user confirmed M2.5 first. These contracts are
   additive and don't affect M2.5. M3's "versions/snapshots" item uses the M2.5 HistoryStore.
2. **New feature types** (`packages/contracts/src/document.ts`): `shell`, `draft`, `sweep`, `loft`,
   `mirror`, `linearPattern`, `circularPattern`, `hole`, `thread` (cosmetic), `axis`, `point`.
   Fillet and chamfer gain `propagate?: boolean` (absent means true, matching OCCT's default and
   M1 files).
3. **Reference geometry.** `plane` gains `threePoints`, `angle`, `normalToCurve`, `midplane` and
   `throughPoint` definitions plus `flip`. `axis` and `point` are first-class features with
   several definitions each (two points, an edge, a cylinder, two planes, a point and normal;
   coordinates, a vertex, a centre, a position along an edge, an intersection). Their names are
   `F…:axis`, `F…:point` and `F…:plane`, so they are referable like any other entity.
4. **Copies.** Mirror and both patterns share `CopySource`: either a list of features (re-applied
   as tool shapes, `shapes["tool:<id>"]`, with their ops in `values["/ops/<id>"]`) or whole bodies
   (optionally merged). Instance `k` names its entities `F…:inst<k>(N)`; mirrored ones
   `F…:mirror(N)`. `skip` lists suppressed instance indices, so removing an instance never
   renumbers the others.
5. **Holes.** `HoleFeature` places one or more points on a face (`frames["hole:i"]`) and refers to
   a standard table (`standards.ts`: ISO and ANSI rows with clearance per fit, counterbore,
   countersink and tap drill). The kind is simple, counterbore, countersink or tapped; explicit
   `diameter` overrides the table. Named roles: `:wall`, `:bottom`, `:tip`, `:cbore.wall`,
   `:cbore.floor`, `:csink`. A cosmetic `thread` records the standard and size on a cylindrical
   face; it changes no geometry, and M5 carries it into PMI.
6. **Linked sketch entities.** `EntityBase.source = { ref, approximate? }` marks an entity
   converted from a model edge or face outline. It is fixed for the solver and re-projected on each
   regen; a lost source is "needs attention" (ghost plus Re-pick), never a silent re-pick. Deleting
   `source` unlinks it. `approximate` flags a projection that had to be fitted (for example a
   B-spline edge seen at an angle).
7. **Offset dimension.** `DimensionConstraint` gains `{ kind: 'offset', sources, targets }`: one
   driving distance between a chain and its offset copy. Until the sketch package implements it, it
   is labelled and explained but reports "Offset dimensions are not supported yet", and the fake
   engine and the web helpers return no measured value.
8. **Expressions.** `exprFields` covers every new numeric field (counts and pattern parameters are
   `scalar`), and `entityRefs` covers every new reference, including linked sketch sources, so
   renaming, needs-attention and the nested tree work for the new types without per-type code.

**Consequences.** The JSON Schemas are regenerated (additive; `schemaVersion` unchanged because
every new field is optional or belongs to a new feature type). The fake engine reports the new
types as needing the real engine. The UI has names and icons for them; the inspectors arrive with
the UI workstream.

## ADR-020 — M2.5 contracts: connections, sync, history, merge, compare (2026-11-08)

**Context.** M2.5 (PLAN §8A, §12) follows M2. Mycelium (same author, GPL-3.0-or-later, so ADR-003
lets us port it) already has file-service adapters for Dropbox, OneDrive and WebDAV. It also has
an isomorphic-git repo wrapper, a two-way sync engine with a three-way merge, and a Cloudflare
Worker for the git CORS proxy, OAuth token exchange and WebDAV relay. Wren's canonical project
folder (`ProjectFiles`, docs/FILE_FORMAT.md) already exists. The contracts are in
`packages/contracts/src/sync.ts`; `ModelingApi.compare` and `RegenRequest.slot` are in
`modeling.ts`.

**Decision.**

1. **Two kinds of provider.** File services (`folder`, `dropbox`, `onedrive`, `gdrive`, `webdav`)
   implement `StorageProvider` and keep history with `SnapshotHistory`. Git hosts (`github`,
   `gitlab`, `bitbucket`, `forgejo`) don't pretend to be file stores: they use `GitHistory`
   (isomorphic-git), where versions are commits, branches are branches and releases are tags. This
   refines PLAN §8A.2's single interface, as Mycelium does, because git moves commits, not files.
2. **Errors are values** (`StorageResult`, `StorageErrorCode`), not Mycelium's thrown classes, so
   they cross the worker boundary like `KernelError`. Messages are human-readable and never contain
   a token.
3. **Optimistic concurrency everywhere.** A write or remove with `ifRev` succeeds only if the
   service still has that revision; `ifRev: null` means "create only". Nothing overwrites blindly.
4. **Sync** follows Mycelium's `syncFolder`: pull, then a three-way merge against the base, then
   push against the base's revision. Bases are stored as bytes keyed by SHA-256 hash. Mycelium's
   line merge is replaced by `DocMerger` on parsed documents, and non-JSON files (attachments,
   releases) conflict as whole files. The `.wren/` cache never syncs. The offline queue is
   `SyncState.pending`. Pushes are debounced (3 s); pulls happen on poll, focus and reconnect.
5. **Structural merge.** Arrays of items with ids merge as maps plus an order. Both sides editing
   the same leaf is a conflict (`bothModified`, `modifiedDeleted`, `bothAdded`), and two different
   reorders are an `order` conflict. `meta.modified` takes the later time. Conflict paths use ids,
   not indices. The merged document is always schema-valid. A reference the merge breaks shows up
   as "needs attention" on regen and is never silently re-picked. `DocDiffer` produces one-line
   feature diffs ("Fillet 3: radius 2 mm → 3 mm") from the same walk.
6. **Snapshot history** (`.wren-history/`) is append-only and content-addressed:
   - `versions/<id>.json` holds the metadata;
   - `snapshots/<hash>.zip` holds the packed files;
   - `refs/heads/<branch>/<versionId>` and `refs/releases/<name>` hold one empty file per head.

   Two devices adding versions offline therefore merge by union, never by conflict. A branch left
   with two heads shows as diverged and offers a merge. sync-engineer specifies the layout in
   docs/FILE_FORMAT.md. Named versions are never pruned. Automatic snapshots are pruned by
   `PrunePolicy`. A release is read-only.
7. **Credentials** live in `CredentialVault`, encrypted with a non-extractable AES-GCM key in
   IndexedDB. They are never in the document, never synced and never logged. A `Connection` holds
   no secrets.
8. **Geometric compare** runs in the kernel worker. `RegenRequest.slot` (`'main'` or
   `version:<id>`) keeps a second regeneration beside the live one, with its own cache.
   `compare(partId, a, b)` returns B − A (added) and A − B (removed) meshes, their volumes, and the
   mass and bounding box of each side. Implemented in kernel-client from existing façade
   operations (ADR-022).
9. **Hosted pieces.**
   - Dropbox and OneDrive need app registrations whose redirect URIs include Wren's Pages
     origin.
   - Git over HTTP from a browser always needs a CORS proxy, even with a fine-grained token.
   - Development uses the isomorphic-git public proxy. Production uses Mycelium's Worker, ported
     and restricted to Wren's origin.
   - These need the owner's accounts and settings; the app reads them from build-time config, and
     a missing key hides that provider instead of failing.

**Workstreams (PLAN §11.3).**

- **sync-engineer A:** `packages/sync` providers, `CredentialVault`, `SyncEngine` and OAuth PKCE,
  ported from Mycelium with its tests.
- **sync-engineer B:** `DocMerger`, `DocDiffer`, `SnapshotHistory` and `GitHistory`, plus the
  1,000-pair merge fuzz test.
- **modeling-engineer:** regen slots and `compare`, with kernel booleans and golden tests on five
  fixture pairs.
- **ui-engineer:** the connections panel, sync status chip, versions panel, branches, compare and
  merge UI.
- **platform-engineer:** the Worker port, `connect-src` and COEP for provider hosts, and the
  configuration plumbing.

## ADR-021 — Platform plumbing for sync: Worker, config, service worker rules

1. **Worker is a pnpm workspace package** (`@wren-cad/sync-worker`). Typecheck and `vitest` run under
   `pnpm -r` with the root toolchain and no extra dependencies. Wrangler is not installed: the
   scripts and docs use `npx wrangler@4.151.3`, so the lockfile and licence notices do not grow by
   the workerd binaries.
2. **Not `@isomorphic-git/cors-proxy`.** PLAN §8A.2 names that package; Mycelium's worker replaces it
   because it also does OAuth exchange and the WebDAV relay and is already tested. Its git proxy is
   stricter: three endpoints only, allow-listed hosts and origins, only git headers forwarded.
3. **Worker licence.** `worker/LICENSE` is the repository's GPL-3.0. Mycelium's `worker/` folder is
   Apache-2.0, so its licence text is kept in `worker/LICENSE-APACHE-2.0` with attribution in the
   file headers; the modified, combined worker is GPL-3.0-or-later (see the licence note below).
4. **Git proxy default.** `VITE_GIT_CORS_PROXY`, else `VITE_SYNC_WORKER_URL`, else, in development
   builds only, the public `cors.isomorphic-git.org` (marked `gitCorsProxyIsPublicDefault` so the UI
   warns that tokens pass through a third party). Production builds never use the public proxy:
   without one configured, git hosts are reached directly (M2.5 gate N4).
5. **OAuth redirect URI is the app base URL** (`https://jackhale98.github.io/wren-cad/`, with trailing
   slash), via `oauthRedirectUri()`. The service worker already serves the shell for any navigation
   in scope and preserves the URL, so no callback route or Pages 404 trick is needed.
6. **Service worker handles same-origin only, and never a request with `Authorization`**
   (`platform/sw-rules.ts`). Provider calls are cross-origin CORS fetches that no route matches;
   they bypass the worker, so COEP `require-corp` applies the browser's normal CORS check and they
   are never cached. E2E (`sync-plumbing.spec.ts`) proves this against a real second origin.
7. **No isolation reload on an OAuth callback load.** When the page URL carries `state` plus `code`
   or `error` and is not yet isolated, `initServiceWorker` skips the one-time isolation reload so
   the app can consume the code in this document; that session runs in fallback mode and the next
   load is isolated. Only the very first visit ever (no SW yet) is affected.

**Licence note (lead, 2026-11-08).** Mycelium's `worker/` is Apache-2.0, unlike the rest of
Mycelium, which is GPL-3.0. The port keeps Apache's licence text (`worker/LICENSE-APACHE-2.0`) and
attribution in the file headers. Wren's modifications and the combined worker are
GPL-3.0-or-later. Apache-2.0 code can be included in a GPL-3.0 work.

## ADR-022 — Regen slots and geometric compare without façade changes (2026-11-08)

**Context.** ADR-020 item 8 asks for regen slots and `ModelingApi.compare`. A C++ façade change
means a kernel rebuild in CI that takes about 30 minutes, and the façade already has a `boolean`
feature, `mesh`, `massProperties` and `release`.

**Decision.**

1. **Separate caches per slot.** Each `(partId, slot)` has its own `PartCache`: entries, latest
   state, ghosts, imports, `lastResolved` and revision. Main and a version slot don't share cache
   entries, even when they have features in common.
   - Isolation is then structural. Evicting entries in one slot can't release a shape the other
     slot uses, and main's hit counts and revision never move because of a version.
   - The cost is recomputing common features once per version slot.
2. **Memory.** Each part keeps at most 2 version slots by default (`maxVersionSlots`, minimum 1).
   The least recently used slot is evicted, and `regenerate` and `compare` both count as use. An
   evicted slot releases all its shapes. Each slot's cache uses the same `maxSpareResults` tier.
   Lowering the cap with `configureRegen` evicts at once rather than at the next regen, because
   memory pressure is the reason to lower it.
3. **Compare composes the `boolean` feature.**
   - A side with several solids is fused first (`op: 'add'`, target plus `tools…` shapes).
   - Then come two cuts: union(B) − union(A) and back.
   - The union matters: overlapping bodies would otherwise count their overlap twice in mass, and
     the per-body diffs would double-count too.
   - The result is one mesh per non-empty difference. A compound can hold several disjoint
     regions, and the façade has no call to split it into solids.
4. **Identical keys skip the booleans.** If both sides' solid bodies have the same content keys,
   they came from the same feature definitions, values and inputs, so their geometry is
   identical. compare returns an empty diff without running OCCT. If the geometry is identical but
   the definitions differ, the booleans still run, and OCCT returns empty results (tested).
5. **Noise threshold.** A difference with no faces, or with a volume at most 1e-9 of the larger
   side's volume, is reported as empty with volume 0, never as an error. On the fixtures OCCT
   returns exactly empty cuts, so the threshold is only a guard against sliver noise along
   coincident faces.
6. **Bodies left out.** Mesh-only reference bodies can't take part in a boolean, and sheets have
   no volume. Both are skipped, with a warning on `CompareOutput.warnings`, which is proposed for
   `GeometricDiff`.
7. **Selection stays on main.** `refFor`, `measure` and `exportPart` keep their signatures and
   always read `'main'`.

## ADR-023 — Sync engine details (M2.5 sync A)

**Context.** ADR-020 §4 fixes the shape of sync (Mycelium's `syncFolder`, `DocMerger`, bases by
hash). Porting it to a whole-document merge and to bytes raised several choices the ADR leaves
open. Mycelium (GPL-3.0-or-later) is ported per ADR-003; each ported file carries a provenance line.

**Decisions.**

1. **Edits are found by hashing, not only by `pending`.** Each round hashes the working copy and
   compares it with the bases' SHA-256, so an edit is never lost even if the queue was (a crash
   before `notifyLocalChange` persisted). `SyncState.pending` is still persisted (the offline
   queue and the status count) and is recomputed at the end of each round.
2. **Document files are the manifest, `params.json` and every file a base, local or remote
   manifest references.** The structural merge runs only when one of them changed on both sides;
   a clean merge rewrites them with `toFiles`, so slug renames and removals follow the merged
   document. Unreferenced `*.json` files are plain files (whole-file rules).
3. **Unresolved conflicts hold the cursor.** The cursor isn't advanced while conflicts are open,
   so every round re-reads the conflicting files and offers them again (and offers the newest
   remote edit). All document files are held back from upload while a document merge is
   conflicted, not just the conflicting ones, so the remote project stays consistent.
4. **A push `CONFLICT` marks the base stale** (`STALE_REV`, persisted): the next round re-reads
   that file directly whatever the listing says, merges, and only then pushes. `syncNow` runs up
   to four rounds, so a raced push usually converges within one call.
5. **Local writes are compare-and-swap** (`SyncLocalStore.writeFiles(changes, expected)`): a save
   during a round makes the round abandon (nothing committed) and run again. A hook
   (`onBeforeOverwrite`) receives the working copy before sync replaces or deletes local files, for
   an automatic local snapshot.
6. **Push order:** referenced files, then `params.json`, then the manifest, deletions last; a
   conflict on one document file stops the rest of the document's push that round. A device that
   lists midway (manifest naming a part not yet uploaded) gets `REMOTE` "isn't a complete project
   yet" and retries without committing.
7. **Rules for files:** every file syncs except `.wren/`, `.git/` and OS clutter (`.DS_Store`,
   `Thumbs.db`, `desktop.ini`, Office `~$` and LibreOffice `.~lock.` files). An edit beats a
   concurrent deletion (nothing is lost; Mycelium's rule). `remove(path, null)` succeeds only if
   the file is absent, matching `ifRev: null` = "only if it doesn't exist".
8. **Whole-file conflicts** use `MergeConflict` with id `file:<path>`, kind `bothModified`, `path`
   = the project-relative file path (not a JSON pointer), `subject: { kind: 'doc', label: path }`
   and the bytes as `base/ours/theirs`; `fileConflictPath()` tells them apart. See the contract
   proposal in the sync A report.
9. **Focus follow-up.** After a focus sync the engine checks once more 8 s later, so a change
   still inside the other device's 3 s debounce appears within 10 s of focusing (M2.5
   acceptance).
10. **OAuth.** Full-page redirects (COOP severs `window.opener`, ADR-010). Tokens go straight from
    the token response into the vault; `sessionStorage` holds only the PKCE verifier and state
    (15-minute expiry) and a non-secret result. The callback query is stripped only after the
    tokens are stored. Scopes: Dropbox `account_info.read files.metadata.read files.content.read
    files.content.write`; Microsoft `Files.ReadWrite` (own drive) and `Files.ReadWrite.All
    Sites.Read.All` only when SharePoint is asked for; Google `drive.file`.
11. **Vault.** One non-extractable AES-GCM-256 key per profile in IndexedDB, created once inside a
    transaction (two tabs agree on one key); a fresh 96-bit IV per write; the connection id is the
    AAD. A record that fails to decrypt reads as signed out.
12. **Folder provider revisions are `lastModified:size`,** checked just before writing (the File
    System Access API has no compare-and-swap); the race left is a desktop client replacing the
    file in that instant.

## ADR-024 — Google Drive (M2.5 sync A)

**Context.** Google's web-application OAuth clients need a client secret to trade a code, and
Google Identity Services would break self-hosting and COEP (lead, 2026-11-08).

**Decision.** Google sign-in uses the same redirect + PKCE flow, but the code and refresh token
are traded through the Worker (`/oauth/google/token`, `/oauth/google/refresh`, the same shape as
the git hosts' routes) via an injected `TokenExchange`. The Drive v3 provider is a typed stub
(`GDRIVE_AVAILABLE = false`) for now. Before building it: Drive v3 has no `If-Match` on media
updates, so optimistic concurrency would be check-then-write on `version`/`headRevisionId` (a race
window the other providers don't have), and `drive.file` means the folder picker must be Google's
Picker, not `browse()`.

## ADR-025 — M2.5 sync UI: controlled panels, inline flows, compare tokens

- **Presentational and controlled.** `ConnectionsPanel`, `SyncStatusChip`, `VersionsPanel`, `ComparePanel` and `MergePanel` take props and callbacks only. The add-connection flow is inline (provider, sign-in or fields, folders): the panel owns the typed fields and the current step, the host supplies `signingIn`, `browse` (the folder step) and `addError`. Removing a connection and marking a release also confirm inline, never in a dialog.
- **Provider icons are generic lucide icons**, never brand logos. Providers without an app key are shown disabled with the host's reason, not hidden, so the user knows why.
- **Compare colours.** New tokens `compare.added` / `compare.removed` (plus `-soft` fills), light and dark, each at least 4.5:1 on surface and on its soft fill. The added colour leans teal-green and the removed one orange-red, with different lightness, and both always carry a + or − glyph, so colour-blind users are not left relying on hue.
- **⌘S / Ctrl+S** (apps/web saves the project file on it, workbench `onKey`) is handled only while focus is inside the versions panel: it focuses the "Save version" field, or saves from it. It calls `preventDefault`, so the app-level handler yields. A global "save version" binding is the lead's call.
- **Diff subject icons** are inferred from the label's first word ("Fillet 3" is a fillet); hosts can pass `featureType`. Proposed contract field: `DiffSubject.featureType`.
- **ExpressionInput `largeText`** is opt-in (16 px on touch) so existing baselines are unchanged; the merge panel uses it.
- Panels use `density="touch"` (44 px targets, 16 px inputs) in the tablet and phone bottom sheet. They are not yet registered as shell tabs: that wiring belongs to apps/web.

## ADR-026 — Structural merge details (sync B, M2.5)

**Context.** ADR-020 item 5 fixes the merge rules at a high level. Implementing them on every
array and union in `document.ts` and `sketch.ts` needed several decisions the contract leaves open.
The 1,000-pair fuzz test made the gaps concrete.

**Decision.**

1. **Union variants merge whole.** An object whose `type`, `kind` or `shape` differs between any
   two versions is a single leaf, and so is a material whose `libraryId` differs. Merging the
   fields of two variants (an extrude `end` that is `throughAll` but keeps a `depth`) would break
   the schema. Entity references (`{name, kind, fingerprint}`) are always leaves, because a name
   and a fingerprint belong together.
2. **Order is merged on the items all three versions share.** The side that reordered them wins.
   Two different reorders, or the same new id placed differently by each side, are one `order`
   conflict per list. Added items are woven in after the nearest preceding shared item of their
   own version. Runs inserted at the same place are ordered by their first id (ULIDs: oldest
   first), so `merge(b, x, y)` and `merge(b, y, x)` give the same document when nothing conflicts.
   A delete wins over a move of the same item; that is not a conflict.
3. **`rollbackIndex` merges as "the bar sits before feature X".** It is mapped back to an index
   afterwards. As a number, features added on both sides would end up rolled back.
4. **Parameter names stay unique.** A name that only theirs introduced, by adding or renaming a
   parameter, and that clashes in the merge is a conflict on theirs' parameter. Taking "theirs"
   there throws `MergeResolutionError`; the user types a new name instead. `meta.created` takes
   the earlier time, and `meta.app` follows the later edit.
5. **`resolve()` re-runs the merge with the user's choices.** It does this when it has the result
   `merge()` returned (held in a `WeakMap`), so a restored feature returns to its own place.
   Resolving every conflict to "theirs" gives exactly `merge(b, theirs, ours).doc`, and the fuzz
   test checks this. A structured-cloned result falls back to patching by path. Choices that would
   make an invalid document throw. Conflict ids are `<kind>:<pointer>`, deterministic across runs.
6. **Whole projects.** `mergeProjectFiles` merges the model files with `DocMerger` and every other
   file as bytes. File conflicts share the result's `conflicts` list at `/files/<path>`, with
   `{ sha256, size }` per side. `resolveProjectFiles` applies both kinds. The sync engine can use
   the same function.

## ADR-027 — History backends (sync B, M2.5)

**Decision.**

1. **Snapshot history.** Automatic snapshots hang off the branch head and never become heads.
   Pruning them therefore can't disconnect the version graph, and named versions keep a clean
   chain. Releases are `refs/releases/<name>/<versionId>` files holding their metadata. They are
   not empty, but they are still immutable and union-safe. If a name was released twice offline,
   the earliest stands.
2. **The hash is SHA-256 over `path, length, bytes`**, not over the zip. Content identity then
   doesn't depend on fflate's DEFLATE output (FILE_FORMAT §9.3).
3. **`log` is topological**: children come before parents, and the newest of the ready versions
   comes first. Ordering by timestamp alone put a merge below its parent when two devices' clocks
   disagreed.
4. **GitHistory takes an injected isomorphic-git `fs`, `dir` and optional `gitdir`.** This is for
   a later "local git repo" mode over the user's own checkout through File System Access.
   - Without a remote, history works fully, and fetch, pull and push return a clear `NOT_FOUND`.
   - Refs, the index and the working tree are read on every call. `refresh()` drops cached
     packfile reads.
   - Wren only writes the paths it owns (model, `imports/`, `previews/`, `releases/`), so a
     README or CI config in the repository is never deleted or overwritten by a save.
5. **Git fetches all refs with tags.** isomorphic-git's `singleBranch` fetch never requests
   annotated tag objects, so releases made on another device would not arrive. Project
   repositories are small.
6. **Git automatic snapshots are local commits** under `refs/wren/auto/<oid>`. They are never
   pushed, so a GitHub history only shows the versions people named.
7. **Tests use LightningFS on fake-indexeddb** (the production fs, in memory) and a real
   `git http-backend`, as Mycelium's tests do.

## ADR-028 — Viewport compare overlay (M2.5)

- **Palette.** Added `#00a878` / removed `#c2410c` on light; `#3ddc97` / `#ff6a2e` on dark (bluish green and vermillion-leaning red, Okabe-Ito family). The pair differs by > 0.08 relative luminance in both themes (unit-tested), so protan/deutan viewers still separate them; edge style is a second, colour-free cue (added = solid edges, removed = dashed). Fills are 45 % (added) and 38 % (removed) opaque. Values live in `packages/viewport/src/compare.ts` (`COMPARE_COLORS`), because the `compare.added`/`compare.removed` tokens named in the contract do not exist in `@wren-cad/ui` yet; proposal: the UI package adopts these values and the viewport test asserts parity like it does for `OVERLAY_COLORS`.
- **Depth.** Ghosted bodies are transparent and write no depth, so the added fill is simply depth-tested (reads as solid, edges stay crisp) and the removed fill and dashed edges are drawn with the depth test off: removed material lies inside the old body and must show even if a caller sets `ghostOpacity: 1` (an opaque body would hide it). Cost: removed regions show through the added block, acceptable for a diff view.
- **Ghosting is derived, not stored.** `display.opacity` is never mutated; the drawn opacity is `min(own, ghost)` while an overlay is set, so `null` restores opacity, `transparent`, `depthWrite` and colour exactly. Body edges fade toward the background while comparing. Only a first set, a ghost change and `null` touch body materials; `show` toggles flip group visibility and a re-set with the same mesh arrays (identity) reuses GPU buffers.
- **Materials.** Fills and lines go through `sharedMaterial` (no shader work on toggling or re-setting); geometry is disposed on replace and remove.
- **Picking and clipping.** The overlay lives in the clipped body root but not in the ID scene or body map, so it is never picked and section planes clip it. Section caps are not drawn for overlay meshes.
- **Fit.** `fitAll` stays bodies-only; the engine adds `fitAll(animate, { includeOverlay: true })`. Proposal for the contract: add the optional second parameter to `Viewport.fitAll`, or have the app call it after `setCompare`.
- **Reduced motion.** There is no animation: ghosting and toggles are instant.
- **Perf on software GL.** Once the studio environment exists, any camera or state change costs 150-400 ms wall time on SwiftShader (also for a plain camera move), so the perf probe gates handler time (<= 16 ms p95) and reports render CPU time, gated with `WREN_PERF_ASSERT=1`.

## ADR-029 — Local git repo mode (M2.5, owner request 2026-11-08)

**Context.** Desktop users who already keep projects in git want Wren's versions to be their
repo's commits, not a parallel `.wren-history/`. The owner asked for this in M2.5.

**Decision.**

1. **Detection.** A `folder` connection (File System Access, desktop Chromium) whose picked
   folder contains `.git/` is a local git repo (`Connection.git = true`). The user picks the
   **repo root**, because File System Access can't walk up from a subfolder. The project is a
   folder inside it (`ProjectLink.path`, relative to the root, `''` for the root). Several
   projects can live in one repo.
2. **Working copy.** The project files on disk *are* the working copy. Wren saves to them
   directly (the folder provider and SyncEngine with no remote). No `.wren-history/` is written
   in this mode, and `.wren/` is added to the repo's `.gitignore` if it isn't already ignored
   (with the user's go-ahead shown inline).
3. **History.** `GitHistory` runs over a File System Access adapter for isomorphic-git's `fs`,
   with `dir` = the repo root and versioned paths limited to the project folder.
   - "Save version" makes a real commit of the project's files only; other changes in the repo
     are left alone.
   - Branches are the repo's branches, and releases are tags.
   - `workingChanges()` shows "Uncommitted changes".
   - `refresh()` and a re-read on window focus pick up commits, checkouts and repacks made by the
     user's own git.
4. **Remotes.** Pushing and pulling can stay with the user's git tools. When the repo has a
   remote (`remotes()`) and the user signs in to its host, Wren can also fetch, pull and push
   through the CORS proxy.
5. **Safety.**
   - Before switching branches or fast-forwarding, Wren refuses if the project has
     uncommitted changes (`workingChanges()`), and offers "Save version" first. It never
     force-checks-out over edits.
   - A repo mid-merge, mid-rebase or with a detached HEAD is shown read-only, with an
     explanation.
   - Git LFS pointers are left alone, and hooks don't run when Wren commits; both are stated
     in the UI.
6. **Browsers.** Desktop Chromium only, because Firefox and Safari have no directory picker.
   Elsewhere, local git mode is hidden with that reason, and hosted git connections still work.

## ADR-030 — Local git repo mode: the package layer (sync, ADR-029)

**Context.** ADR-029 makes a picked folder with `.git` the project's history. Doing that through
isomorphic-git over File System Access, in a repository the user also works on with their own
git, raised choices ADR-029 leaves open.

**Decision.**

1. **Commits are built from tree objects, not the index.** Wren writes the project's blobs,
   builds the project folder's tree and splices it into the parent commit's tree, rewriting only
   the trees on the path (one write per tree, nothing left dangling). Whatever else the user has
   staged or edited is neither committed nor touched. Hosted connections use the same path.
2. **Write order and compare-and-swap.** The steps are:
   - a preflight: each working file the commit changes must still hold the replaced commit's
     content, or already hold what is being committed. Anything else is someone's edit, so the
     commit is refused with `CONFLICT` and nothing is written. CRLF checkouts under
     `core.autocrlf` and smudged LFS content count as unchanged;
   - write the working files, skipping files whose bytes are already right, so the folder
     provider's `lastModified:size` revisions don't move for nothing;
   - write the commit object;
   - move the branch only if it still points where it did (`CONFLICT` if another git committed
     meanwhile);
   - update the index entries of the changed paths, with the files' own stats.

   File System Access has no exclusive create or rename, so Wren can't take git's
   `index.lock`. It refuses to start while one exists, and the remaining race is the instant
   between the check and the write (as in ADR-023 item 12).
3. **Never a forced checkout.** `switchBranch` and fast-forward `pull` refuse with `CONFLICT`
   while `workingChanges()` lists anything. They then check out without `force`, so another
   file's local edits that the switch would replace refuse it too (isomorphic-git's
   `CheckoutConflictError`, mapped to `CONFLICT` with the paths), and edits to files that are
   the same on both branches carry over, as in git. A fast-forward checks the tree out before it
   moves the branch. Hosted and local-only histories follow the same rules.
4. **Automatic snapshots are objects plus a ref.** Their commits go under
   `refs/wren/auto[/<project>]/<oid>` and change neither the branch, the index nor the
   working tree, so they never show as staged changes in the user's git and never block a
   switch.
5. **Scoping by `projectPath`.**
   - Files read back are project-relative.
   - `log()` is git's history simplification for the folder (`git log -- <folder>`): a commit is
     kept unless its project tree equals a parent's, and parents are rewritten to the nearest
     kept ancestors, so the graph stays connected. The interleaving test checks it against the
     CLI after every step.
   - Releases are tags named `<projectPath>/<name>`, so two projects can both have a "Rev A".
     The root project keeps unprefixed tags and lists all of them.
   - New files the repository ignores are left out of a commit, as `git add` would.
6. **Merges in a multi-project repository** also merge everything outside the project, whole
   file by blob id, so a pull or `commitMerge` never reverts the other side's changes to other
   projects. When both sides changed the same outside path, or a submodule or symlink, the
   merge is refused (`CONFLICT` / `UNSUPPORTED`) and left to the user's git tools, because the
   merge panel can't show those files.
7. **Status without rehashing.** `workingChanges()` walks HEAD, the working tree and the index
   for the project folder only. A file is clean, without being read, when its index entry has
   HEAD's blob and the same size and millisecond mtime. That works against an index the git CLI
   wrote, because inode, ctime and owner (which File System Access lacks) aren't compared. A
   file modified at or after the index's own mtime is hashed ("racy git"). isomorphic-git's
   `statusMatrix` rehashes once against a CLI index and is stats-only after its refresh.
8. **Finding the repository.**
   - A `.git` file (`gitdir:`) works when its target is inside the picked folder.
   - A linked worktree's `commondir` is supported by an fs view that serves per-worktree files
     (HEAD, index, MERGE_HEAD…) from the worktree's git directory and the rest from the common
     one, following git's `common_list`. isomorphic-git has no `commondir` support of its own.
   - Absolute targets, which `git worktree add` and submodules write, are `UNSUPPORTED`, with
     the reason.
   - A bare repository and SHA-256 repositories are detected: bare opens read-only, SHA-256 is
     `UNSUPPORTED`.
9. **Read-only states** are checked fresh before every write: merge, rebase, cherry-pick,
   revert, bisect, a detached HEAD, a bare repository, `index.lock`, and an index version other
   than 2. The refusal code is `CONFLICT`, with the explanation from `state()`. Proposal: a
   dedicated `READ_ONLY` code.
10. **LFS.** A smudged checkout counts as unchanged when its SHA-256 is the pointer's oid, and a
    commit keeps the pointer blob as it is. A changed LFS file is refused with `UNSUPPORTED`
    (Wren runs no clean filter). `read()` returns the pointer bytes.
11. **No symlinks.** `readlink` and `symlink` reject with `ENOENT` or `ENOTSUP`.
    isomorphic-git writes checkout files in parallel and only reports failures at the end, so a
    switch or fast-forward that would create or replace a symlink is refused (`UNSUPPORTED`)
    before anything is written (`symlinks: false`, which local mode sets).
12. **Reflog.** Wren appends git-format reflog entries for its commits, branch switches and
    fast-forwards when the repository keeps reflogs (`logs/` exists), so `git reflog` can always
    get back to an earlier state.

## ADR-031 — M2.5 integration in apps/web

1. **The library entry is the sync working copy.** `SyncLocalStore.readFiles` is the entry's
   canonical document files plus its extra files (never `.wren/`); `writeFiles` is a
   compare-and-swap run under the same lock as autosave (`libLocked`). Sync may replace the open
   document only when it is exactly the object last written to the library (no pending or
   in-flight save, no unsaved history files) and the user is not mid-edit (sketch session,
   push/pull drag, pointer down); otherwise it refuses, the app saves what is on screen (or waits
   for the edit to end) and the engine merges again. Without this an autosave queued behind a
   sync write could overwrite the merged result and the next push would drop the other device's
   edit.
2. **The merged document is loaded at the commit point, not when `SyncOutcome.files` arrives.**
   It is applied inside `writeFiles`, where it is atomic with saves, as one `patch` command
   ("Changes from another device") built with `diff`; the patch always sets `meta.modified` to
   the merged value and is not autosaved, so devices never ping-pong a fresh timestamp.
   `SyncOutcome.files` is then already on screen.
3. **Connections and links live in localStorage** (`whittle:connections`, `whittle:links`,
   `whittle:history-state:<id>`): small, never secret (tokens are only in the vault), and read
   synchronously at boot to decide whether the sync chunk is needed for the opening document. The
   contract says a `ProjectLink` is "stored with the library entry"; proposal: reword to "stored
   on this device beside the library entry".
4. **Git hosts link a repository, not a folder.** The token form gained a Repository field
   (`owner/name` or a full HTTPS URL); `ProjectLink.path` is the clone URL and the clone lives in
   `whittle-repo-<libraryId>`. The folder step shows that one repository: an empty one links the
   open project (first commit and push), one with commits opens as a new library project.
   Credentials are stored without an empty username, so GitHub always authenticates as
   `x-access-token`.
5. **Local git repo mode uses the same engine.** The project folder on disk syncs with the library
   entry through a `SyncEngine` whose provider is a `FolderProvider` over the picked root (no
   remote service), so outside edits are pulled on focus like any remote change, and
   `openLocalGitRepo` (ADR-030) commits it, scoped to the project folder (the root or any folder
   inside the repo; the folder step can also create one). The repo is opened without network
   access, and reopened with it only when `origin` is an HTTPS remote on a host the user signed in
   to in Connections; otherwise the panel says to push with their own git. `READ_ONLY` refusals
   show the `state()` explanation inline; `CONFLICT` (an outside edit or commit meanwhile) offers
   **Refresh**, which re-reads the repo and syncs the folder before the user retries.
6. **"Current" means content, not ancestry.** The versions panel marks a version Current only while
   the working copy's content hash equals it, so the version a user edited away from can be
   compared with what is on screen.
7. **Releases are of the current state only.** A release freezes `exportPart` (main slot) output, so
   it is refused unless the working copy is exactly that version (restore first).
8. **Test seam.** `globalThis.__wrenSyncOverrides` (set by a Playwright init script) rewrites
   provider origins to fakes, supplies public app keys the CI build lacks and replaces
   `showDirectoryPicker` (OPFS in E2E). Only script already in the page can set it; such script
   could read the vault anyway.
9. **Bundle.** The status chip and version button are a 2.4 KB lazy chunk; the controller chunk
   (`@wren-cad/sync`, isomorphic-git, merge, panels' logic) is ≈ 130 KB gzip and the panel chunk
   ≈ 15 KB, both loaded on first use. The initial route grew by ≈ 2.6 KB (workbench glue).
10. **Picked folders are cached in memory for the session.** `saveFolderHandle` still persists them
    for reloads, but the controller reuses the handle it was given instead of reading IndexedDB
    on every engine start. In this headless Chromium build, reading an OPFS directory handle back
    from IndexedDB takes the browser down (the put is fine), which the local-git E2E would
    otherwise hit; real picker handles are unaffected.
11. **A callback is ours only if this tab started a sign-in.** Boot completes a sign-in when the
    URL has `state` plus `code` or `error` *and* sessionStorage holds the pending PKCE record.
    A stray or bookmarked `?code=` is left as it is (the platform plumbing spec relies on this)
    and doesn't load the sync chunk.

## ADR-032 — Renamed from Whittle to Wren (Wren CAD) (2026-11-09)

**Context.** An unrelated open-source parametric CAD project on OpenCascade, also called Whittle
(MPL-2.0, browser and desktop), launched on GitHub on 2026-10-14, a month before this one. Sharing
a name in the same category would confuse users, search and issue reports. The owner chose
**Wren**, matching the bird mark, with **Wren CAD** where the name must be unique: the repository
`wren-cad`, the Pages path `/wren-cad/`, and the install name.

**Decision.** `scripts/rename-to-wren.py` rewrites the tracked files in one repeatable pass. It runs
on any branch that predates the rename before that branch is merged.

- **Renamed.**
  - Product and UI text: "Wren", or "Wren CAD" for the install name, title and README.
  - Package scope `@wren-cad/*` and type names (`WrenDoc`, ...).
  - Test hooks (`__wren*`) and environment variables (`WREN_*`).
  - The file format: `.wrencad` archives, `wren.project.json` with `format: "wren-project"`, and the
    `.wren/` cache and `.wren-history/` folders.
  - Schema files, `$id` URLs and docs.
  - Previous ADRs and CHANGELOG entries are rewritten as well, so the record reads consistently.
- **Kept, on purpose:**
  - Browser storage names and keys (IndexedDB databases such as `whittle-library`, localStorage and
    sessionStorage keys such as `whittle.theme` and `whittle:links`, service-worker cache names),
    and the OPFS library file names (`<id>.whittle`). The new Pages path is on the same origin, so
    existing libraries and settings survive the move.
  - Material library ids inside documents (`whittle:aluminium-6061-t6`), which are stable data ids.
  - The kernel's internal C++ and Wasm names (`whittle_*.cpp`, `whittle::`, `WhittleKernelModule`,
    `whittle-kernel*` artefacts). Renaming them would force a full kernel rebuild for no
    user-visible change; they may be renamed later.
- **Old files still open.** `.whittle` archives, `whittle.project.json`, `format: "whittle-project"`
  and a `.whittle/` cache folder are all read; files are always written with the new names.
  Automatic snapshots in local git repos written under `refs/whittle/auto/` before the rename are
  still listed and pruned; new ones go under `refs/wren/auto/`.
- **Every base-path use reads `WREN_BASE`** (build, E2E server and specs, Lighthouse CI config):
  the rename script turned a `/whittle/` that followed a digit into `/wren/`, and specs that
  hard-coded `/wren-cad/` broke on CI, which still builds at `/whittle/` until the repo is renamed.
- **Pages base path.** CI derives the base from the repository name
  (`/${{ github.event.repository.name }}/`), so the deploy works before and after the owner
  renames the repository on GitHub. After the rename, sign-in redirect URIs must change to
  `https://jackhale98.github.io/wren-cad/` (docs/SYNC_SETUP.md), and installed home-screen copies
  need reinstalling from the new address.
- **Done 2026-11-09:** the owner renamed the repository to `jackhale98/wren-cad`. The first build
  after the rename deploys at `/wren-cad/`; the build that ran just before it still referenced
  `/whittle/` assets, so the site was blank at the new address until that redeploy.

## ADR-033 — Offset dimension: solver rows and sign (sketch editing, M3)

1. **Sign (contracts, lead's convention).** Positive = right of the source's direction (outward
   of a CCW loop). The value's sign places the *reference pair* (the first pair whose source is a
   curve) exactly; every other pair keeps its side relative to the reference pair as read from
   the geometry handed to the solver. One value then drives a chain whose sources run different
   ways and both sides of a two-sided offset; flipping the sign flips all sides together, so the
   relative reading is stable from solve to solve. Zero is refused (no side). `offsetEntities`
   puts a right-hand pair first when there is one and otherwise stores the expression negated
   (`-5 mm`, `-(wall + 1 mm)`). Reference offsets measure signed.
2. **Rows.** Lines: both ends at the signed distance; arcs: concentric + radius r ± d; circles the
   same; join and cap arcs are `point → arc` pairs (centre on the source corner, radius |d|).
   A free chain end also lies on the source's normal through the matching source end ("square
   end"), so the offset follows the source's length. Where two targets meet tangentially, "on
   both" is degenerate (rank-deficient), so the joint keeps one membership plus the square end;
   lines give theirs up first, an arc at most one (its radius row and arc rule are its two). This
   keeps DOF exact: an offset adds no DOF and no redundancy (tested on lines, rectangles, slots).
   planegcs gets matching primitives; its point–line distance is unsigned, so the square end is
   a signed `l2l_angle_pppp` (±90°).
3. **Downstream solve.** When nothing but offsets (and the offset arcs' own arc rules) constrains
   the offset geometry, the sources are solved by planegcs without it and the offset geometry by
   sparse Gauss–Newton on the offset rows with everything else held. A 202-entity offset chain
   dragged went from ≈ 130 ms to ≈ 0.6 ms median (planegcs solved the whole chain densely). A user
   constraint on offset geometry, or dragging it, falls back to one joint solve; a joint solve that
   fails retries Newton on our signed rows (planegcs can settle on the wrong side).
4. **Geometry.** Convex corners get an arc around the source corner (`corners: 'sharp'` extends
   line–line ones); concave corners trim to the nearest carrier intersection. Arcs whose radius
   would be ≤ 0 and curves the trims turn inside out are left out with a note and their
   neighbours joined; results that cross themselves are refused; the built geometry must satisfy
   the solver's rows exactly or the call refuses. A seeded fuzz (400 random chains) checks this.

## ADR-034 — Linked (converted) entities in the solver and editing operations

1. **Fixed.** Entities with `source` are grounded in `buildModel` (all their parameters), like
   `fix`. Conflict search frees them (new `unlinked` model option) to find the minimal linked set
   that makes a conflict, lists it in `SketchConflict.fixed` and says "while Line 1 is linked to the
   model". No fix is offered for them yet (no `unlink` action in `SuggestedFix`).
2. **Re-projection keys on `ref.name` only.** Missing name → `lost` (entities untouched, still
   fixed); never matched to another edge. An exact entity keeps its id and, if the edge changed
   kind, changes kind in place with a note. A line keeps the orientation that moves its ends
   least. Approximate chains (fitted polylines) keep every entity: vertices move to the same
   fraction of length along the fresh polyline and arcs re-fit through their ends and middle.
3. **Arc `start`/`end` in projected curves** accept angles (rad) or points on the circle.

## ADR-035 — Trim, fillet/chamfer and mirror rewiring

1. **Trim** attaches new ends with `coincident` (on another entity's end) or `pointOn`; a middle
   trim splits, the new piece tied by `pointOn` × 2 (lines) or `equal` with a shared centre
   (arcs), and tangency moves to the piece that still touches. Dropped and reported: constraints
   on end points that were trimmed away or moved, a shortened line's `length`, `equal` length,
   `midpoint` and own h/v extent, and an offset pair whose target was trimmed. A circle becomes an
   arc with the same id. Nothing to trim to deletes the entity. Linked geometry is refused.
2. **Fillet/chamfer** keep the old corner as a construction "virtual sharp" (pointOn both curves)
   when anything refers to it (always for chamfers, whose distances are measured from it): a
   line's `length` becomes the distance from its far end to the sharp, its h/v extent and
   `midpoint` are rewritten onto it, so intent survives. Equal length is dropped and reported.
3. **Mirror** shares points that lie on the mirror line. "Mirror move" (originals removed)
   carries constraints over: reflection-invariant kinds as is, angles with their lines swapped,
   h/v distances swapped across a perpendicular axis, h/v constraints only for axis-aligned
   mirror lines; `fix` and anything mixing moved and unmoved geometry are dropped and reported.
4. **Entry point.** `@wren-cad/sketch/edit`, like `./recognize`, so the app's initial route does
   not load it.

## ADR-036 — M3 regen: copies, reference geometry, linked entities (modeling workstream)

**Context.** ADR-019 fixed the M3 feature types and the FeatureInputs keys. The regen engine
(packages/kernel-client `src/regen`) has to supply those inputs, keep every copy feature's tool
solids, resolve reference geometry the façade has no call for, and re-project linked sketch
entities, without ever guessing a reference.

**Decision.**

1. **Tool-shape cache.** Each solid feature (extrude, revolve, primitive, sweep, loft, hole)
   registers a `ToolSpec` when it evaluates ok: a key, its op code (`new`/`add` 0, `cut` 1,
   `intersect` 2) and a thunk that builds the tool (the feature alone, op `new`; a hole without
   `target`). The tool is built **lazily**, only when a mirror or pattern copies that feature, and
   stored as its own cache entry. Its key hashes the tool's own inputs (definition without op and
   scope, values, refs as content keys, frames), not the body it acts on, so editing the pattern
   or an unrelated part of the body reuses it, and editing the feature or anything it reads
   rebuilds it. Tool entries use the normal LRU (`maxSpareResults`); a pattern marks them used.
   Features that were never copied never pay for a tool.
2. **Copy targets.** Feature copies act on the one body their source features produced or
   changed (more than one is an error suggesting body copies); a copied feature that failed is
   `blocked`, one that is suppressed, later, or has no tool (fillet…) is an error, and a deleted
   one needs attention at `/source/features/i`. Body copies with `merge` keep the first source
   body's id and consume the others; without `merge` each copy is a new body, `B<featureId>` for
   one copy and `B<featureId>:<key>` (the kernel's `FeatureResult.bodies[].key`) for several.
3. **Pattern instances never rebind.** The fingerprint-only step of §7.3 never resolves a ref to
   `F<p>:inst<k>(N)` onto a sibling `inst<j>`, nor a ref to `N` onto one of its copies
   (`isOtherCopy`). Lowering a count or skipping an index makes refs to the removed instance
   "needs attention" even when another instance now sits exactly where it was. Counts must be
   whole numbers ≥ 1; skips outside `1…total-1` are ignored with a warning.
4. **Reference geometry in TypeScript.** Axes, points and the new planes are computed by the
   engine (`datums.ts`) from fingerprints and exact `measureShapes` closest points: straight
   edges (end points by probing; direction from the smaller geometric key), circles (circumcentre
   of probe points), cylinder axes (surface normals at probe points), sphere centres. Canonical
   senses and a 1e-10 snap keep cache keys stable. Axes and points have no kernel shape: they are
   frames in the walk state, referable as `F…:axis` / `F…:point` (revolve, patterns, holes, planes,
   sketches); new plane definitions reach the kernel as `{ kind: 'frame' }`, and the kernel never
   sees `flip` (the engine applies it). A position along a curved edge is `UNSUPPORTED_FEATURE`
   until the façade can evaluate curves.
5. **Sweep paths** are chained in the engine and passed in chain order: the feature's `path` is
   reordered to match, so `refs['/path/i']` stays a JSON pointer into the feature the kernel gets.
6. **Holes.** `frames['hole:i']`: origin = the point projected onto the face plane (a point more
   than 1e-6 × diag off it is an error), z = −outward normal, x from `planeFrame`. Table values are
   written at the feature's own pointers (`/diameter`, `/counterbore/*`, `/countersink/*`,
   angles rad), so the kernel reads one place whether the value came from the table or the user.
7. **Linked sketch entities.** Before a sketch solves, each distinct `source.ref` is resolved once
   (§7.3) and projected onto the sketch plane: the kernel's `projectEdges` / `projectFaceOutline`
   when present, else in TypeScript for reference geometry, other sketches' curves, straight edges
   and circles parallel to the sketch (others are `UNSUPPORTED_FEATURE`). The curves go to a
   `ReprojectLinked` function — packages/sketch's `reprojectLinked` once it lands, wired through
   `RegenEngineDeps.reprojectLinked`; `reprojectLinkedFallback` until then. Linked entities are
   grounded with `@linked:<id>` fix constraints (idempotent if the solver grounds them itself).
   The cache key holds the re-projected geometry, so an upstream edit that doesn't move a source
   leaves the sketch cached. A source that no longer resolves, or no longer fits its entity, makes
   the sketch "needs attention": `unresolved[].path = /entities/i/source/ref` and the entity names
   `S…:e(id)` / `S…:p(id)` in `error.entityRefs`. Nothing is re-picked.

**Proposed for the contracts / kernel engineer.**

- `execFeature(hole, inputs)` **without `target`** returns the drill solids alone (the hole's tool
  for patterns); copies of `bodies` without `merge` return one `FeatureResult.bodies` entry per
  copy with a stable `key`.
- Linear patterns: `frames.axis` is the first direction and `frames.second` the second (geometry
  only; the kernel applies `reverse`). Draft: `frames.neutral` always carries the neutral plane,
  with `refs['/neutral']` when it is a face or plane shape (origin planes have none).
- `UnresolvedRef.entity?: Id` (the linked sketch entity), instead of reading it from the path.
- `RegenResult.datums?: { featureId, kind: 'axis' | 'point', frame }[]` so the viewport can draw
  axes and points.
- `HoleSizeRow.countersink` / `counterbore` optional (see the hole-table ADR); today `NaN` marks a
  size the standard doesn't cover.

## ADR-037 — Hole and thread tables (M3)

**Decision.** The tables live in packages/document `hole-tables.ts` (`ISO_HOLES`, `ANSI_HOLES`,
`holeRow`, `resolveHoleSize`), in millimetres (ANSI converted × 25.4). ISO: ISO 273 fine / medium /
coarse as close / normal / loose for M1.6–M36, ISO 261/262 coarse pitches with DIN 336 / ISO 2306
tap drills, counterbores for ISO 4762 (Ø from DIN 974-2, depth = head height k = d, flush) and
countersinks for ISO 10642 at 90° (Ø = theoretical head diameter, flush; M3–M20, no M18). ANSI:
close-fit / free-fit clearance drills and 75 % UNC tap drills from the standard drill chart, loose
from ASME B18.2.8, B18.3 counterbores and B18.6.3 82° countersinks.

- A size a standard doesn't cover has `NaN` in that column (`available()`), and the hole then
  needs an explicit value; the engine never extrapolates a size.
- Explicit `diameter`, `counterbore.*` and `countersink.*` always override the table.
- **To check against the printed standards:** the ANSI `loose` column (recalled from ASME
  B18.2.8; #0, #1, #3 and #12 are ≈ free fit + 1/64 in because the table as recalled has no row for
  them), and the ISO 4762 counterbore depth convention (flush; some shops add 0.5 mm).

## ADR-038 — M3 UI: inspectors, hole wizard, tool groups, sketch-edit chrome

1. **Inspectors.** The shared field helpers moved to `inspector/fieldKit.tsx`; M3 field groups live in `m3Fields.tsx` and `HoleWizard.tsx`. Plane, axis and point get a native "Definition" select (many kinds) that swaps in an empty default definition. Live validation is a polite `role="status"` note (`data-testid="validation"`), warn or info. Pattern skip toggles are `aria-pressed` buttons; instance 1 (the original) is fixed.
2. **Hole wizard** is an inspector section. Tables arrive through `holeTables` (a `HoleTable` per standard), or `HoleWizard tables=[…]`. Resolved dimensions are read-only (`resolveHole`, pure). An unknown size is reported and never guessed. Diameter override is a switch that seeds the table value.
3. **Tool groups.** Sweep and loft join Solid, shell, draft and thread join Modify, and Hole stays a direct button (so existing `data-tool="hole"` e2e keeps working). Pattern (mirror, linear, circular) and Reference (plane, axis, point) are new categories. The old catch-all `pattern` ToolId is gone and `comingIn` hints are removed (the field remains for future milestones). Shortcuts: W sweep, ⇧W loft, T shell, ⇧T draft, O hole, ⇧O thread, I mirror, N linear, ⇧N circular, G plane, ⇧G axis, ⇧P point. They avoid the PLAN 9.4 keys and H, L, A, D, X, Space and 0–7 (test-enforced). The phone is a viewer and shows none of these.
4. **Sketch edit tools** sit behind one "Edit" menu button in the sketch toolbar, so the bar and the tablet rail keep their length. Sketch-mode shortcuts: O offset, V convert, T trim, E extend, F fillet, ⇧F chamfer, M mirror. Sketch mode has its own keymap, so these do not clash with the modelling shortcuts. The chrome panels (`OffsetPanel`, `ConvertPanel`, `LinkedEntityPanel`, `TrimExtendPanel`, `SketchCornerPanel`, `SketchMirrorPanel`) are controlled and presentational; the host draws the previews. `linkedEntityStyle` gives the overlay stroke styling.
5. **Cut tools and touch discoverability.** `extrudeCut` (⇧E) and `revolveCut` (⇧R) sit in Solid beside Extrude and Revolve; the host creates the same feature with `op: 'cut'`. Pattern `/Extrude/` no longer identifies Extrude alone (it also matches "Extruded cut"). The tablet rail's group buttons show a tool-count pill with a chevron instead of the tiny corner triangle, and the flyout lists every tool by label. `SketchToolbar` gains `density="touch"`: a short text label under every icon, 56 px targets, wrapping in a bar. Tapping the active sketch tool deselects it for every tool.

## ADR-039 — M3 kernel features: inputs, naming and semantics the contracts leave open

**Context.** ADR-019 defines the M3 feature types and `kernel.ts` lists their inputs in one line
each. Implementing them in the façade (packages/kernel, M3 kernel workstream) needed decisions the
contracts don't spell out. The regen engine (kernel-client) depends on these.

**Decision.**

1. **Pointers everywhere.** Every reference of an M3 feature arrives at its JSON pointer: as a
   sub-shape in `inputs.refs[P]`, or as a frame in `inputs.frames[P]` (origin planes, axes and
   points, and reference features). The `kernel.ts` role keys (`plane`, `axis`, `upTo`, …) are
   accepted as fallbacks. A frame reads as a plane, an axis or a point according to the
   definition; for `point.intersection`, according to the EntityRef `kind` in the feature.
2. **Hole values** use the feature's own pointers even when the field is absent from the feature
   (the engine fills them from the tables): `/diameter` (clearance or tap drill), `/end/depth`,
   `/tipAngle`, `/counterbore/diameter|depth`, `/countersink/diameter|angle`. Blind depth runs from
   the face to the end of the full-diameter wall; the drill point is extra. The tool starts
   `max(1, 2r)` above the face so the cut leaves no coincident skin. (Changed by ADR-104: on a flat
   face it starts at the face.)
3. **Tool solids for copies** are what a feature returns with `op: "new"`. `HoleFeature` has no
   `op`: a hole without `inputs.target` (as ADR-036 proposes), or with an extra `"op": "new"`,
   returns its drill solids; through-all tools are sized by the target when there is one, else
   10 m deep. `kernel.ts` should say it (proposal 2 below).
4. **Copies of intersect features are refused** (`UNSUPPORTED_FEATURE`): the original's
   intersect already confines the body to its tool, so intersecting with moved copies empties it.
5. **Instance order and spacing.** Linear `k = row · count + column` (the first direction runs
   along a row). Circular with `equalSpacing`: 360° → `angle / count`; a partial span →
   `angle / (count − 1)` (ends included); without it, `angle` is the step. Body copies without
   merge list every copy in `bodies` (keys `inst<k>:<i>` / `mirror:<i>`; the first is also
   `shape`), as ADR-036's `runCopy` expects. Linear patterns also read `frames.axis` /
   `frames.second` and drafts `frames.neutral` (ADR-036's keys); `reverse` is applied by the
   kernel.
6. **One boolean per copied feature**, all instances as tools of one `BRepAlgoAPI` call (General
   Fuse intersects them together, so hundreds of instances stay a single operation), with the
   inverted-solid check off and parallel mode in the threaded build. A balanced pairwise fuse was
   not needed: the 10 × 10 hole pattern is within budget as one call.
7. **Shell rims are one face per open face**, named `F…:rim(<open face>)`, not
   `F…:rim(<open face>|<edge>)` as naming.ts says: OCCT's thick solid builds the rim as the
   closing face's image (one annular face lying in the open face's plane), so there is no face per
   edge to name. Proposal 1 below.
8. **Shell joins are sharp** (`GeomAbs_Intersection`, like other CAD); when OCCT cannot intersect
   the offset faces it retries with arc joins and warns. No silent rounding.
9. **Draft direction** is the neutral plane's normal (a face's outward normal); the body narrows
   along it; `reverse` flips it. *Superseded by ADR-041: the
   normal is taken on the drafted faces' side.*
10. **Loft guides are ignored with a warning** (ThruSections has no guide input) and sections with
    holes are `UNSUPPORTED_FEATURE`.
11. **Import feature** placement moves the raw shapes (shared geometry) instead of the M1 BREP
    location rewrite; inputs are `shapes["source…"]` (raw `importFile` handles). Multi-solid new
    imports return `bodies` keyed `body#<k>` in geometric-key order.
12. **Reference geometry returns shapes**: `axis` an edge `F…:axis`, `point` a vertex `F…:point`,
    `plane` a face `F…:plane`, each with `frame`, so the viewport can draw them and the engine can
    keep resolving them like M1 datum planes. `thread` returns the body unchanged with the cylinder
    `frame` and `radius`.
13. **The perf golden gates min(wall, CPU) per run.** Wall time inflates on oversubscribed
    machines (load > 10 on 4 cores during this work); process CPU time inflates while V8 compiles
    the 21 MB module to optimised code on background threads (single-threaded runs showed CPU above
    wall) and, in the threaded build, when the boolean runs in parallel. Each run's cost is the
    smaller of the two, the gate is the best of five runs after three warm-ups, and both numbers
    are logged.
14. **IGES stays in the main kernel.** Measured with a `WREN_NO_IGES=1` production link, the
    reader costs +265 KiB brotli (5.7 % of 4.53 MiB). A lazily loaded side module (Emscripten
    dynamic linking alongside embind and native exceptions) isn't worth that; a separate exchange
    kernel loaded on first import is the plan if data exchange grows.
15. **Naming keys are computed on demand.** `finalizeNamed` / `deriveEdgeAndVertexNames` used to
    compute a centroid (surface or curve integral) for every face, edge and vertex; only names
    shared by several sub-shapes need one, so keys are now computed lazily for those groups. Same
    keys, same names; it saves ~40 ms on a plate with 100 holes. Holes build one revolved tool
    per distinct depth and move it to every point.

**Contract proposals** (lead-owned; not applied):

1. naming.ts M3: `F…:rim(<openFaceName>)` (one rim face per open face) instead of
   `F…:rim(<openFaceName>|<edge>)`.
2. kernel.ts `FeatureInputs` M3 doc: hole values at `/diameter`, `/end/depth`, `/tipAngle`,
   `/counterbore/*`, `/countersink/*`; tool solids for copies via `op: "new"` (hole: extra
   `"op": "new"`); frames keyed by pointer (`frames["/plane"]`, `frames["/direction"]`,
   `frames["/definition/a"]`, …); `import`: `shapes["source…"]`; body-copy keys `inst<k>:<i>`.
3. kernel.ts or modeling.ts: an import format type with `'iges'` (`ExportFormat` has no IGES;
   kernel-client uses `ShapeImportFormat = ExportFormat | 'iges'` meanwhile).
4. Optional: a `{ kind: 'ellipse' }` `ProjectedCurve` for circles seen obliquely (now polylines),
   and moving `ProjectedCurve` into contracts if the sketch package consumes it directly.

## ADR-040 — Fillet/chamfer `propagate: false` refuses instead of faking

**Context.** ADR-019 adds `propagate?: boolean` (default true) to fillet and chamfer.

**Finding.** OCCT 8.0.1 has no way to stop a blend at a tangent edge. Every
`BRepFilletAPI_MakeFillet::Add` and `BRepFilletAPI_MakeChamfer::Add` reaches
`ChFi3d_Builder::PerformElement` (`src/ModelingAlgorithms/TKFillet/ChFi3d/ChFi3d_Builder_1.cxx`,
called from `ChFi3d_FilBuilder.cxx:211` and `ChFi3d_ChBuilder.cxx:215/250/350/462`), whose loop
"find all mutually tangent edges" appends every neighbour whose faces are tangent to the spine.
There is no parameter, and `ResetContour`/`Remove` act on whole contours. Ending a blend inside a
tangent chain also needs an end cap OCCT doesn't build.

**Decision.** With `propagate: false`, after `Add` the façade compares the contours OCCT built
(`NbContours`, `NbEdges`, `Edge`) with the selection. Same edges → the normal result. More edges →
`UNSUPPORTED_FEATURE` "The fillet cannot stop at tangent edges: N tangent edges continue the
selection", hint "Turn on "Propagate along tangent edges", or select the whole tangent chain",
`entityRefs` = the selection plus the extra edges (so the UI can highlight them). Golden: one
straight top edge of an extruded slot (lines tangent to arcs) is refused with both arcs and the
other line; selecting the whole loop with `propagate: false` matches the propagated result; a box
edge with `propagate: false` is a normal fillet.

## ADR-041 — Draft pull direction: toward the drafted faces

**Context.** rp05-moulded-housing drafts a box's four side faces about its own bottom face and
expects the walls to lean inward going up (the parting line at the bottom, the mould pulled up).
ADR-039 item 9 took the pull direction from the neutral face's outward normal (-z for a bottom
face), so the walls leaned outward and every rp05 stage was 4.5–7.7 % too large. The outward
normal also made a face disagree with a datum plane lying on it (origin XY gave the opposite
taper), and a boss drafted about the plate face it stands on came out right only because that
face happens to point at the boss.

**Decision.** Supersedes ADR-039 item 9. The pull direction is the neutral plane's normal on the
side where the drafted faces are (the sign of their area-weighted mean distance from the plane).
A positive angle narrows the body along the pull direction, so the drafted faces lean inward
moving away from the neutral plane, whichever way the picked face or plane points. Faces centred
on the plane (a mid-plane neutral) use the plane's own normal: a face's outward normal, a frame's
z. `reverse` flips the result. This is the moulding meaning of a positive draft (SolidWorks-like:
the part releases along the pull direction). The pull direction comes from where the faces are,
not from how the face or plane was made. SolidWorks shows a pull arrow the user can flip; we
choose the side from the faces, and `reverse` is that flip.

**Proposed contract text** (`DraftFeature` in packages/contracts/src/document.ts):

```ts
/**
 * Taper `faces` by `angle` about the `neutral` plane. Each face keeps its line on the neutral
 * plane and turns about it. The pull direction is the neutral plane's normal on the side the
 * drafted faces are; a positive angle makes the body narrower along it (the faces lean inward
 * moving away from the neutral plane, as a moulded part needs). Faces centred on the plane use
 * the plane's own normal (a face's outward normal, a plane's +z). `reverse` flips the pull
 * direction, so the faces lean outward.
 */
```

## ADR-042 — Copies of through-all extrudes use a sized blind tool

**Context.** A mirror or pattern copies a feature's tool solid, built as the feature alone with
`op: 'new'` (ADR-036 item 1). The kernel refuses a through-all extrude without a body to size it,
so every copy of a through-all cut failed (rp10-comb-plate: the slot pattern and the mirrored ear
hole).

**Decision.** The engine builds a through-all extrude's tool as the same extrude made blind, in
the same direction (normal, reverse, symmetric). Its depth is sized when a copy runs, from the
copy's target body: `2 · (diagonal of the target and profile boxes + reach) + 1`, where reach is
how far a profile point can move (linear: the full span of both directions; circular: twice its
distance from the axis; mirror: twice its distance from the plane). So each copy still cuts
through the whole body. The depth is rounded up to a power of two and is part of the tool's cache
key, so small body edits reuse the tool. The kernel's through-all rule stays as it is (a tool can't
know its copies' placements); a hole's through-all tool keeps the kernel's 10 m fallback
(ADR-039 item 3).

## ADR-043 — M3 integration in apps/web

1. **Two tool flows.** M1 tools (extrude, revolve, fillet, chamfer, push/pull, and the new
   extruded / revolved cut) keep "prompt, then create on the first pick". M3 tools (sweep, loft,
   shell, draft, hole, thread, mirror, patterns, plane, axis, point) create their feature at once
   with defaults and empty references, open the inspector, and collect the references field by
   field (`FEATURE_PICKS` in `features/factories.ts`). A single field moves on after its pick; a
   list field stays open until Enter or another field (a sweep's profile moves on after one).
   Reason: these features have several required references and the inspector already shows every
   field; one prompt per field keeps act-first and select-first both working. While its picks are
   incomplete the feature shows its error in the tree, as M1's palette Plane did.
2. **Reference chips.** Origin planes and axes and plane / axis / point features have no pickable
   shape in the view (`RegenResult` carries no datums, ADR-036 proposal). A field that takes them
   shows chips beside the prompt (`referenceChoices`), limited to features before the one being
   edited. The reference-part README's "pick them in the tree" reads as "pick them from the chips".
3. **Mirror / pattern sources** are features: a tree click while `/source/features` is picked adds
   the feature instead of opening it, and a model click adds the latest feature named in the
   clicked face or edge. A feature selected in the tree when the tool starts is the first source.
4. **`acceptsFor(path, feature)`** decides kinds per path, and per definition kind for
   `/definition/a|b` (points for a two-point axis, planes for a midplane or two-plane axis).
5. **Sketch Edit menu.** `app/sketch-edit.ts` drives the packages/ui panels from `SketchUi.edit`
   and runs each operation through the session's edit queue (`commitEdit`, now with a label
   computed after the operation and no undo step when it refuses). `@wren-cad/sketch/edit` loads
   on first use. Convert entities projects in the kernel worker through `projectEdges` /
   `projectFaceOutline` on the picked body's shape and the sketch frame; refs for a face outline's
   edges come from `refFor` on the edge ordinals (mesh edge index = kernel ordinal).
6. **Linked re-projection.** `createModelingApi` defaults `reprojectLinked` to
   `reprojectLinkedSketch`: one-curve sources go to packages/sketch (what Convert makes); infinite
   lines (axes, plane traces) and multi-curve sources keep the engine fallback.
7. **Point tool** in the sketch toolbar (P): hole centres and the specs' `point` op had no way to be
   drawn. **Hole wizard** gained counterbore and countersink overrides (rp08's spec sets them).
8. **`propagate: false` refusals** are reworded in the app (`model/explain.ts`): the kernel's
   UNSUPPORTED_FEATURE `entityRefs` minus the selection are named from their persistent names
   ("the edge between the end face of Extrude 1 and the side of Arc 1 (Extrude 1)").
9. **Converted edges share corners.** `convertEntities` gained `join` (the app always passes it):
   a line or arc end on an existing linked point reuses it, so four converted top edges are one
   loop that Offset follows (rp07), not four separate lines each offset on its own side.
10. **Coplanar stacked regions.** All regions pick at 0 px and the nearest to the camera wins; when
    two are equally near (rp10's slot sketched on the XY plane over the plate's own sketch), the
    smaller region is the one under the cursor (`orderStackedRegions`), as a hole region over its
    face. Before, the order was whatever the viewport iterated, so the plate could be cut away.
11. **Bundle.** The Edit-menu panels and the hole tables load on demand; the initial route is
    243 kB gzip (budget 250 kB).
12. **Reference-part E2E** (`e2e/support/reference-ui.ts`): sketches are drawn 4 % oversize about
   the sketch origin, then dimensioned with the Dimension tool; a dimension the drawn constraints
   already imply (DOF unchanged) is undone, and every sketch must end fully defined. Camera
   framing uses `zoomTo`, the view keys and `lookAtPlane` (orbiting to look into a bore). Every
   pick goes to the point where the app itself (`resolveAt`) picks the named entity without a
   "Which one?" tie, nudging a few px off seams as a person would. Stages are the baseline with only that stage's
   dimensions changed (the README's definition), so the previous stage is reset first.

## ADR-044 — Imports through the kernel `import` feature; IGES end to end

**Context.** M1 placed and named imported B-rep bodies in TypeScript because the façade had no
transform or naming call: the engine exported the raw shapes as BREP, appended the placement to
the file's `Locations` table, read it back, and named the topology with a no-op `intersect`
against an enclosing box under the tag `<id>:face`, then translated the kernel's
`F<id>:face:unnamed#k` to `F<id>:face#k` in every name it received. M3 added the kernel `import`
feature (ADR-039 item 11) and an IGES reader, but the engine still used the workaround and
refused IGES (M3 gate blocker B1).

**Decision.**

1. **Placement and naming in the kernel.** The engine passes the raw `importFile` handles as
   `shapes["source:<k>"]` (k zero-padded, file order) and the frame it validated, orthonormalised
   from `frameMatrix`, to the kernel `import` feature with `op: "new"`. Bodies come back in
   geometric-key order: `shape` first, then `bodies` keyed `body#k`, which become `B<id>#k`.
2. **Names unchanged, checked against a golden.** The kernel names faces `F<id>:face#k` per body
   by the same geometric key (`finalizeNamed`) and derives edges and vertices the same way, so
   these are exactly the M1 names. `import-naming.test.ts` holds every face, edge and vertex name
   (with its centroid) and every body id to a golden recorded with the M1 engine before the switch:
   in place, moved, tilted, three solids in place and moved, cut, and add. No document migration
   or resolver fallback is needed, because stored references resolve by name as before. The name
   translation layer (`translateName`) and `placeBrep` are removed. A file whose box intersect
   failed in M1 (invalid geometry) had face-only names, and now also gets edge and vertex names.
   That only adds names.
3. **Body ops stay in the engine.** `add | cut | intersect` use the kernel-placed bodies as tools
   of one kernel `boolean` per target, as before. Tool faces are `F<id>:face(F<id>:face#k)`, the
   same as the kernel `import` op would give. The kernel's own body op fuses every scoped body into
   one for `add`, but the engine's rule (merge into the oldest touched body, warn about the rest)
   and its default-scope bbox prefilter must not change.
4. **IGES like STEP.** `importShapes(bytes, 'iges')`: loose faces are sewn, closed shells become
   solids, and the result is cached by sha256, placed, named and usable as a tool. A file that is
   not IGES is the reader's `INVALID_INPUT`.
5. **Open surfaces are never passed off as solids.** An IGES surface model that does not close
   comes in as a surface body, and GProp still reports a "volume" for it. A body whose edge names
   include a free edge `edge(F<id>:face#k)` (naming.ts; a closed solid has none apart from degenerate edges such as sphere poles and cone apexes, which are recognised by their fingerprint curve `degenerate` and skipped) gets an
   `OPERATION_FAILED` warning on `new` ("open surfaces, not closed solids", with the body ids). As
   the tool of add/cut/intersect it is refused (`INVALID_INPUT`) rather than left to OCCT's
   "boolean failed".
6. **Meshes keep TS placement.** STL/OBJ/3MF/GLB are parsed in TS (`@wren-cad/io`), so they are
   still placed with `placeMesh` and handed to the kernel as STL. The kernel `import` feature's
   mesh path keeps source order rather than the engine's geometric order of placed bbox centres.
7. **App.** The pickers offer `.igs` / `.iges`, drag and drop accepts them, and the PWA
   `file_handlers` list `model/iges`.

## ADR-045 — Kernel perf gates scale on CI like the web perf budgets (2026-11-09)

The first M3 run on CI failed one assertion: the 10 × 10 hole pattern took 326 ms against a 300 ms
budget (best of five warm runs, single-threaded Wasm, shared 2-vCPU runner). Locally it is well
inside. PLAN §10 budgets are for real hardware, and ADR-010 already scales the web perf budgets on
CI (`PERF_FACTOR`, 3 for software-rendered main-thread work). The kernel gates
(`packages/kernel/test/m3-copies.golden.test.ts`, `packages/kernel-client/test/regen/cache.test.ts`)
now use the same rule with a factor of 2 on CI (pure CPU, no software GL) and 1 elsewhere,
overridable with `WREN_PERF_FACTOR`. The measured times are still logged on every run, so a slow
creep shows up in the logs before it reaches the scaled gate.

## ADR-046 — M3.5 contracts: navigation, box pick, radial-menu gesture, sketch curves, error causes (2026-11-09)

Scope approved by the owner from the UX research report (`docs/ux-research/reports/CAD UI feedback and lessons.md`).

- **Navigation is a viewport setting, not app code.** `NavigationOptions` (preset, turntable or trackball, pivot `cursor` or `center`, pivot marker, invert zoom, speed) with `setNavigation` / `getNavigation`. Presets are named by behaviour (`rightOrbit`, `middleOrbit`, `middlePan`, `rightOrbitRepeat`), never by product; the settings UI may say "like SolidWorks / NX" as plain compatibility text. Left drag is never navigation under any preset, so the app owns picking and box selection. The research found Wren's orbit "off" because it pivoted on a stale target that pan and dolly-to-cursor drag into empty space, showed no pivot and used the left button; the pivot rule (point under the cursor, else the visible bodies' centre) and the marker follow Autodesk's Safe 3D Navigation findings and the MCAD defaults surveyed. The owner judged the SteeringWheels and ViewCube patents no obstacle for these generic behaviours (2026-11-09); Wren does not copy the wheel widget.
- **Right click is a gesture.** The viewport reports `contextMenu` for a secondary press released within its drag threshold (and `repeat: true` for a quick click under `rightOrbitRepeat`), and `setPivot` for a middle click on geometry under `middleOrbit`; a drag past the threshold navigates. The app draws the radial menu.
- **`pickRect`** returns window or crossing hits for box selection; the app decides the mode from the drag direction (left → right window, right → left crossing).
- **Sketch curves:** `SketchEllipticArc` and `SketchBSpline` (poles as point entities, clamped unless periodic, optional weights and knots). A spline drawn through points stores its interpolating poles plus the through points as point entities held by `pointOn`, so editing a through point reshapes the curve; the sketch workstream decides whether the solver holds the interpolation exactly or the tool recomputes the poles, and records it here. `tangent` now covers every curve; `curvature` (G2) reports an `unsupported` conflict where planegcs cannot express it. `RecognizedShape` gains `ellipse` and `spline` for the Pencil.
- **`SketchConflict.entities`** names the geometry to highlight, and `fixes[0]` is the suggestion (remove the most recently added constraint of the set unless a better-explained fix exists). The UI never shows bare constraint numbers (FreeCAD's "Redundant constraints: (61)" is the complaint).
- **`AttentionCause`** on `UnresolvedRef` and `FeatureStatus`: the upstream feature whose change, suppression, deletion, reordering or failure broke the reference or the feature. Reported only when the engine can tell, never guessed (the SolidWorks 2023 Top Ten #1 and #5 requests and the UIST 2024 DeCAD finding).
- **Placeholders.** So every workstream starts from a green tree, the lead added minimal cases for the new union members (control-polygon sampling, `null` closest points, "cannot be projected yet", no-op gestures, stub `setNavigation` / `pickRect`), each marked "M3.5 placeholder (ADR-046)". The workstreams replace them; the gate checks none remain.

- **Gate additions (2026-11-10):** `ViewportGesture.pointerId` (set on `longPress` and on a `contextMenu` raised while the pointer is down, so the radial menu can track a touch long-press until lift) and `PickHit.depth` (camera-ray distance, mm; the "Which one?" chooser's stable tie-break, kind then depth then id). ADR-049 (UI) and ADR-059 (integration) carry the implementation details of the radial menu, keymap, chooser and settings; read with this ADR.
- **Known limit (gate N6):** inside a sketch the radial menu opens with the mouse (right click) or the held key (Q) only: a touch long-press and a Pencil hold already mean other things there (selection and, ADR-061, grab). Revisit in M3.6 (e.g. a two-finger long-press).

## ADR-047 — M3.5 error causes: how the regen engine names the upstream feature (2026-11-09)

Modeling workstream (packages/kernel-client `src/regen/cause.ts`; README "Error causes").

- **Evidence, not heuristics.** Each regen records a walk per slot: each feature's definition and values, cache key, the features whose output it read, and the containers it set. A cause comes from one of three rules; anything else gets no cause.
  - Rule 1 reads it from the persistent name: a tagged feature that is deleted, suppressed, after the consumer, or failed.
  - Rule 2 derives it from the difference to the previous regen's walk.
  - Rule 3 carries it from the previous regen while it still holds.
- **Rule 2 needs the same stored ref to have resolved in the last regen.** The touchers of the name family are the features whose results set or removed a container holding it, plus the producer. They are tried nearest first:
  - A toucher that changed itself is the cause.
  - A toucher whose key changed only through its inputs hands over to a breadth-first walk of its dependencies, through features whose keys changed. The first level holding a changed or removed feature decides: one feature is the cause; several mean no cause.
  - This is the "nearest upstream feature that changed" rule for chains. A pocket whose floor vanished because the plate under it got thinner names the plate.
  - Fallback: a single change upstream of the consumer is the cause, because regeneration is deterministic.
- **Sticky causes.** The contract says "changed this regen". The engine keeps the cause while the ref stays broken, until the ref resolves or the cause stops holding, so an unrelated edit does not erase the explanation. Proposed contract wording: "since the reference last resolved".
- **Kinds.**
  - Added, unsuppressed and moved-above features are `changed`, with `detail` "added", "unsuppressed" or "moved". The contract has no `added` kind; the detail is enough.
  - `detail` labels sketch dimensions by kind ("horizontal distance 30 mm → 200 mm"), never by constraint id.
  - A blocked feature names what it waits on (`failed`): the referenced feature that failed itself, or the first feature that failed on its body. The UI follows `cause.featureId` to reach the root.
  - A feature's own edit is never its upstream cause.
- **Deps** come from three sources: reference name tags, copied features, and the last writer of each body that a feature acts on or whose content key it hashes (`Plan.reads` for implicit scopes).
- **Cost**: one canonical-JSON snapshot of each definition per regen, about 20 µs per feature.

## ADR-048 — M3.5 regen of the new curves: knot conventions, sampling, exact projections (2026-11-09)

Modeling workstream. The kernel and sketch workstreams should confirm or amend this (ADR-046).

- **Knot convention of `SketchBSpline`.** All three workstreams must agree on it.
  - `knots` are the distinct knot values and `multiplicities` their multiplicities. This is OCCT's `Geom_BSplineCurve` form. Give both or neither. For an open spline without `multiplicities`, the regen also reads a flat vector of length n + p + 1.
  - Open (clamped) default: knots `i/(n−p)`, i = 0…n−p, with multiplicities p+1, 1, …, 1, p+1.
  - Periodic default: knots `i/n`, i = 0…n, all multiplicity 1.
  - The domain is [0, 1] in both cases.
  - Periodic flat knots follow `BSplCLib::KnotSequence`: p+1−m₀ knots of the neighbouring period on each side, and pole i supported on flat knots i … i+p+1. So the default periodic cubic starts at (P₀ + 4P₁ + P₂)/6. The kernel's `Geom_BSplineCurve(poles, weights, knots, mults, p, periodic=true)` with these arrays should give the same curve and parametrisation. This follows from reading `BSplCLib` and has not been checked against a build yet; the kernel goldens should confirm it.
  - If all `weights` are equal, the spline is non-rational.
- **Sampling** for display produces exact points at the sketch chord tolerance. Sampling never feeds geometry; the kernel builds the exact edges.
  - Elliptic arcs: uniform in the parametric angle, with the step of a circle of the major radius.
  - Splines: de Boor, with per-span subdivision against 0.9 × the tolerance at the middle and quarter points.
- **Exact projection** of another sketch's curves:
  - Ellipses and elliptic arcs are exact when the planes are parallel. Otherwise the kernel's polyline is used, marked approximate.
  - B-splines are exact onto any plane that does not see them edge-on. Orthographic projection is affine, and B-splines (rational ones too) are affine invariant.
  - Proposed for the kernel's `projectEdges`: return the same exact `ellipse` / `ellipticArc` / `bspline` curves for model edges. kernel-client's `ProjectedCurve` already accepts them.
  - Proposed for packages/sketch `convertEntities` / `reprojectLinked`: create and follow `SketchEllipse`, `SketchEllipticArc` and `SketchBSpline` linked entities from those curves.
  - Until then, the engine's own fallback re-projects linked entities of these kinds in place. A spline whose source gains or loses poles is lost (needs attention), never refitted.


## ADR-049 — M3.5 UI: radial menu, chooser, keymap, navigation settings, errors at cause (2026-11-09)

Choices made by the UI workstream that the contracts and PLAN leave open. Fold into ADR-046 at the gate.

- **Radial geometry.** Eight fixed 45 degree sectors clockwise from north, the same on every surface; a flick in an empty or disabled sector does nothing (it never snaps to the nearest item). Items fill clockwise from north-east and north is reserved for Repeat, so Repeat is always in the same place. Pills are 128 px wide (88 px under 480 px viewports; the full label stays in the accessible name) on a 136 px ring, sized so neighbours never touch.
- **Flick versus hover.** *(Amended by ADR-076: the menu now draws at once and the flick works for the first 250 ms.)* Before the menu has drawn (250 ms for mouse and pen), moving 40 px toward an item selects it. After it has drawn, movement only highlights (held pointer) and a click or Enter selects, so moving the mouse away from an open menu is never a command. A held pointer (touch long-press) or held key selects on release and, lifted with no direction, stays open for a tap (a held key cancels: spring-loaded). Keyboard and touch sources draw at once.
- **Never act on a stale click.** The menu acts only on presses it saw begin after it mounted (or the explicitly `held` opening pointer). A press outside cancels it and that press's click is eaten (one-shot, 500 ms), as is the click after a held release. Cancelling swallows a click that would otherwise have reached the canvas: a second click is needed, which is the price of removing the SolidWorks mis-click.
- **Chooser order** is vertex, edge, face, body (the hardest target first, after the bubble-cursor result), then pick-ray depth, then id compared by code unit (locale-independent), so it is identical on every run. `PickCandidate.depth` is optional (an additive prop). Tab and Shift+Tab are captured at the document while the chooser is open, and the pure `cyclePreselection` is exported for the app to drive the viewport preselect without it.
- **Keymap model.** A binding is `Mod+Alt+Shift+<code>`; `Mod` is Cmd on macOS and Ctrl elsewhere, so one stored keymap works across platforms. A literal Ctrl on macOS or Meta elsewhere is not bindable (the OS's). Overrides are stored per command and replace the defaults; `[]` unbinds; locked commands (Esc, Space-repeat) cannot change. Contexts are `global`, `model`, `sketch`; commands conflict only when their contexts overlap, so P is Point in a sketch and Push/pull in the model. Browser-reserved keys have two severities: `blocked` (Ctrl/Cmd+W, T, N, Shift+N/T/W, Q, L, Tab, Ctrl+Tab, Ctrl+1-9, F11, F12 ...) cannot be assigned at all; `preventable` (Save, Open, Print, F5, Find ...) needs an explicit "Use anyway". The table is by-hand knowledge of Chrome, Edge, Firefox and Safari and must be rechecked when a browser changes; `docs/` has no source for it beyond the browsers' own shortcut pages.
- **Keymap storage** is the app's: `KeymapOverrides` is plain JSON (suggested key `wren.keymap`, via `readJson` / `writeJson`). The default keymap (`DEFAULT_COMMANDS`) reproduces `workbench.ts onKey` and the sketch toolbar, plus B, Shift+B, Shift+E and Shift+A for the four new curve tools (clash-free with every sketch tool; asserted by a test).
- **Settings key.** Navigation settings live under `wren.navigation` (new keys use the post-rename prefix; the legacy `whittle.*` keys keep their names so no user loses a setting). `sanitizeNavigation` clamps and defaults anything stored. There is no settings panel in the app yet (theme is a toolbar toggle, nest-sketches a palette command), so `NavigationSettings` is a stand-alone controlled panel for whichever surface the integration chooses.
- **Overlay.** Ctrl, Cmd or Alt held alone for 600 ms; any other key (a chord), a pointer press (Ctrl-click multi-select) or a wheel cancels it; its listeners are passive and never cancel events; it takes no focus.
- **Errors at the cause.** A sentence exists only when the engine reported an `AttentionCause`. A cause that was deleted, or whose id the app cannot name, is plain text, never a dead button. In a tree row the cause button is not a tab stop (a treeitem must not nest tab stops); the inspector has the keyboard path.
- **Sketch toolbar.** The four curve tools sit behind a "Curves" menu (like "Edit") rather than four more buttons on a bar that is already long on the tablet rail. The toolbar's own shortcut handler now matches `KeyboardEvent.code` (falling back to `key` for synthetic events), so it is layout-independent even before the keymap switch-over. `curvature` is added to the Constraints menu (disabled unless `enabledConstraints` allows it).
- **`FloatingLayer` anchors.** A point anchor `{ x, y }` is keyed by its coordinates: a fresh object on every render used to re-run the focus-restore effect and steal focus from the chooser on each hover.

## ADR-050 — Sketch B-splines: knots, periodic form, splines through points (M3.5, sketch workstream)

Confirms ADR-048's knot convention and decides how a spline drawn through points behaves (ADR-046 left that to the sketch workstream). packages/sketch `src/bspline.ts`; its de Boor matches kernel-client's `regen/curves.ts` to 1e-9 (clamped, periodic, rational, explicit knots).

- **Knots, multiplicities, weights (normative for the kernel).** `knots` are distinct and strictly increasing; `multiplicities` go with them (both or neither; the solver refuses one without the other).
  - Open splines are clamped: end multiplicities p + 1, interior 1…p, Σ multiplicities = n + p + 1, n ≥ p + 1. Default: knots i/(n − p), i = 0…n − p, multiplicities p + 1, 1, …, 1, p + 1.
  - Periodic splines: n ≥ p + 1 poles, Σ multiplicities − last = n, first and last multiplicity 1, interior ≤ p. Default: knots i/n, i = 0…n, all 1. Domain [knots₀, knots_last] ([0, 1] by default).
  - Weights omitted, or all equal: non-rational. Otherwise one positive weight per pole.
- **Periodic form.** Flat knots: the p knots of the previous period before knots₀, one period, then p + 1 knots of the next period. Unwrapped control points are poles 0…n − 1, then 0…p − 1 again. The span [k₀, k₁] uses poles 0…p, so a uniform cubic starts at (P₀ + 4P₁ + P₂)/6. planegcs 1.3.0 gives the same point (measured), and so does OCCT `Geom_BSplineCurve(…, periodic = true)` from the same arrays (via `BSplCLib::PoleIndex`). The kernel goldens should confirm the OCCT side.
- **Splines through points: the solver holds the interpolation exactly.**
  - The tool (and the Pencil) interpolate with knots *at* the through points' chord-length parameters (normalised to [0, 1]). So every through point sits at a knot.
  - Open: n = m + p − 1 poles. The end through points *are* the end poles (shared ids), and every inner through point has `pointOn` the spline. For a cubic the poles next to the ends are free **tangent handles**, starting at Bessel end tangents (the parabola through the first or last three points). Other degrees start with vanishing higher end derivatives.
  - Closed: periodic, n = m poles, every through point at a knot (`pointOn`), no handles.
  - The tool writes **`SketchBSpline.through`** (contract, accepted): the through points in order, the i-th at the i-th inner knot (every knot but the last when periodic). The solver takes it as the source of truth. A `pointOn` whose point is listed is a **knot point**: its curve parameter is that knot, fixed, wherever the point currently is (a point moved off its knot without a solve is pulled back). A `through` whose length doesn't match the inner knots, or repeats a point, fails the solve with a named reason. Listing a point doesn't hold it by itself: its `pointOn` does (removing that frees it).
  - **Fallback for documents without `through`** (none have shipped; kept for read compatibility): a `pointOn` on a spline with explicit `knots` whose point is within 1e-6 × the sketch size of an inner knot is a knot point.
  - Any other `pointOn` on a spline has a free curve parameter, so the point slides. On a clamped spline, past the ends, the curve continues polynomially (the carrier convention lines and arcs already follow).
  - With knot parameters fixed, the derived (non-handle) poles are a linear function of the through points and the handles. When nothing else constrains them, the solver solves them **downstream** (`offsetSplit`, generalised from offsets). Everything else solves first, without them, so dragging a through point moves only that point and reshapes its spline. The other through points stay put to the bit, and dragging back restores the original curve. Otherwise everything solves together.
  - DOF: open cubic through m points = 2m + 4 (the points plus the two handles); closed = 2m.
  - Rejected: free curve parameters for through points. They drift with every drag, make the other through points move, and leave the spline never fully defined. Recomputing the poles in the tool on every edit was rejected too: the solver couldn't drag or dimension a through point, and other constraints couldn't act on the shape.
- **Edits keep `through`.** A trimmed piece lists the original through points at its own inner knots (the pieces keep the original knot values). A mirrored copy lists the copies of its through points when they were mirrored too, else none (its symmetric poles carry the shape).

## ADR-051 — Sketch curves in the solver (M3.5, sketch workstream)

packages/sketch `src/model.ts`, `src/gcs.ts`, `src/solver.ts`. Our own residual rows stay the truth (verification, DOF, conflicts). planegcs solves where it can express the rows. Rows it can't express are marked `gcs: false` and finished by Newton on our rows (`polish`, ≤ 30 steps; ≤ 12 per drag frame).

- **Parameters.** Ellipses and elliptic arcs use planegcs' parametrisation: centre, focus and minor radius. An elliptic arc's start and end are points with internal on-ellipse rows (focal sum); planegcs uses `arc_of_ellipse` + `arc_of_ellipse_rules`. A spline has no parameters of its own (its poles are points). A free spline curve parameter is a model parameter mapped to a planegcs sketch parameter (`point_on_bspline`). A tangency between curves that share no point gets an internal contact point. Unconstrained DOF: ellipse 5, elliptic arc 7, spline 2 × poles.
- **Point on**: lines, circles, arcs (as before), ellipses and elliptic arcs (their ellipse), splines (above).
- **Tangent, every pair.** Lines run start → end, circles and conics CCW, splines with increasing u. These are planegcs' normal conventions, measured.
  - **At a shared point** (shared or coincident ends, or a point held on both), the row is regular: sin of the angle between the tangents at the joint (G1, either sense). A spline end's tangent is its end leg (P₁ − P₀). planegcs: lines and spline end legs use `parallel` (helper lines) and `perpendicular_pppp` against circles. Conics and points on splines use `angle_via_point` / `angle_via_point_and_param` at 0 or π, chosen from the current geometry.
  - **Elsewhere**, between two lines/circles/arcs: as before. Any pair involving an ellipse, elliptic arc or spline gets a contact point on both curves where the tangents are parallel, seeded at the curves' closest approach. Like lines and arcs, this holds on the carrier (a spline's polynomial continuation).
- **Curvature (G2)** = tangent at the shared point plus equal curvature vectors there (one row: their difference along A's normal, scaled to mm). Curvature vectors: lines 0; circles (c − P)/r²; ellipses ab/(r₁r₂)^{3/2} along the focal bisector; splines (C″ − (C″·T)T)/|C′|². Against a line, the row is the spline's third pole on its end leg's line (planegcs `point_on_line_ppp`). Otherwise there is no planegcs counterpart and Newton finishes it. Refused as `unsupported`, never dropped: no shared point ("…needs Spline 1 and Line 1 to share an end point"), no spline on either side. A tangent at the same joint is redundant, not a conflict.
- **Ellipse dimensions.** `radius` / `diameter` on an ellipse or elliptic arc take **`axis`** (contract, accepted): `major` (the default) or `minor`. The major radius √(|CF|² + b²) is Newton-finished: planegcs 1.3.0's `internal_alignment_point2ellipse` ignores its alignment type (measured). The minor radius is planegcs `equal` on the minor radius. Labels read "Minor radius …". The interim convention "a distance from an ellipse's centre to it is the minor radius" is dropped (nothing shipped with it): distances to ellipses and splines are refused with a plain reason. Pole-to-pole distances are point distances.
- **Equal** between ellipses and elliptic arcs: equal minor radii plus equal centre–focus distances (planegcs' `equal_radii_ee` rejects arcs of ellipses).
- **Drags.** Ellipses and elliptic arcs: the centre near it, else the grabbed curve point follows the cursor. Splines: the curve point at the grabbed parameter follows the cursor. Through points: see "Sketch B-splines". Budget: 200 entities with 20 through-point splines, median 1.4 ms per drag solve (test/drag-splines.test.ts).
- **Conflicts.** `entities` lists the user geometry the set's constraints act on (and the fixed or linked geometry that makes it conflict), never the origin or axes. `constraints` are in sketch order. `fixes[0]` removes the **most recently added** member (last by position); that is also the constraint the relaxed solution leaves out. Value changes and "make reference" follow it. Invalid or inexpressible constraints are `kind: 'unsupported'`. A `failed` result carries `error`, worded with entity names ("Spline 1: a degree-3 spline needs at least 4 control points"), and so do the explanations.

## ADR-052 — Pencil ovals and splines (M3.5, sketch workstream)

packages/sketch `src/recognize.ts`.

- **Ellipse.** A closed stroke that is not a circle is fitted with the centre and axes from its principal axes, and the radii by least squares on (x/a)² + (y/b)² = 1. It is an `ellipse` when the RMS / worst geometric deviation ≤ 4% / 12% of b and **a/b ≥ 1.25**. Circles keep the aspect ≤ 1.2 gate, so nearly round strokes are never ellipses. Rectangles fail the fit.
- **Spline.** A cubic through 4–12 evenly spaced fit points (5–14 closed; ends exact; inner points averaged with their neighbours) must follow the stroke within 2% of its length. Splines are tried only for strokes with curved pieces, closed non-circles, or ≥ 3 straight pieces **without a sharp corner**. A corner is sharp when ShortStraw's straw drops below 0.75 of its median: drawn corners measured ≤ 0.65, smooth bends ≥ 0.79. The spline must also fit no worse than the pieces' lines, or within hand noise with at most one point more than the polyline's vertices. A smooth stroke that fails all this stays a polyline (the old fallback).
- Results: the 30- and 300-stroke corpora stay at 100%, and the shaky corpus at 98.3%. Its misses are shaky short arcs, now read as splines rather than polylines. Ellipses: all 24 tested; shaky ovals ≥ 90%. Waves: ≥ 90% with a normal hand and ≥ 75% shaky; the rest stay polylines. Frozen fixtures: test/fixtures/m35-strokes.json, from the seeded pen model (no real pen recordings were available).
- `strokeFragment`: ellipse → centre point + ellipse; spline → the through-point spline tool.

## ADR-053 — Editing the new curves (M3.5, sketch workstream)

packages/sketch `src/edit/curve-ops.ts`, `trim.ts`, `mirror.ts`, `offset.ts`, `convert.ts`.

- **Intersections** of any two curves: crossings of their samplings refined by Newton on the exact curves. Tangential touches are not cut points. Lines, arcs and circles now also stop at ellipses, elliptic arcs and splines.
- **Trim.** An ellipse needs two cuts and becomes an elliptic arc (same id). An elliptic arc shortens or splits like an arc. The split-off piece shares the centre and is tied by `equal` + `pointOn`; its rotation is otherwise free.
- A spline **splits by knot insertion** (Boehm). The curve is unchanged, and the pieces keep the original knot values, so through points stay at their knots (and keep reshaping their piece). The piece that keeps an original end keeps its end pole; other poles are new. Through points on a removed part lose their `pointOn` (noted). A closed spline needs two cuts and becomes open (same id).
- **Extend.** Elliptic arcs extend along their ellipse. Splines and ellipses are refused with the reason.
- **Mirror.** Ellipses (`equal`; the rotation isn't tied, and a note says so), elliptic arcs (reversed sense, `equal`), splines (poles mirrored in order, same knots and weights; symmetric poles tie the whole curve).
- **Offset** refuses ellipses, elliptic arcs and splines: their offsets are not curves of the same kind, and Wren doesn't approximate them.
- **Fillet / chamfer** stay lines and arcs ("A corner is where two lines or arcs meet").
- **Convert Entities** (ADR-048's proposal, done). `ProjectedCurve` gains `ellipse`, `ellipticArc` (ends as points, CCW) and `bspline` (`SketchBSpline` fields, poles as coordinates). They become exact linked entities and are followed in place. A spline whose source gains or loses poles, or turns into another kind, is reported `lost` (needs attention) and never refitted; Re-pick refuses it with the reason.

## ADR-054 — Sketch regions in TypeScript (M3.5, sketch workstream)

packages/sketch `src/regions.ts`, `sketchRegions(entities)`. The kernel's regions (General Fuse + BOPAlgo_BuilderFace) stay the truth for profiles. This mirrors their rule for previews, picking and tests. Regions are the bounded faces of the arrangement of every non-construction curve. Curves are split where they cross or an end lies on them, within 1e-6 × the sketch size (the kernel's fuzzy value). Dangling pieces are dropped, and faces are traced on the half-edge graph. Outer loops are counter-clockwise; nested loops are holes and also regions of their own. Areas are exact per piece by Green's theorem: closed forms for lines and arcs, Gauss–Legendre per knot span for splines (exact to degree 8 when non-rational), per eighth turn for ellipses. They match a dense-polygon reference to ≤ 1e-6 relative.

## ADR-055 — Dimension annotations (M3.5, owner request, sketch workstream)

packages/sketch `src/annotation.ts`, `dimensionAnnotation(entities, constraint, value, options) → DimensionAnnotation` in sketch mm. The UI draws it, and dragging the label changes only `DimensionConstraint.label`.

- **Linear.** `distance`, `length`, `hDistance` (x), `vDistance` (y), and line and circle `offset`s give extension lines (1 mm gap, 1.5 mm overshoot by default) and a dimension line through the label with two arrows. Measurement is aligned for point–point and length, across the line for point–line and line–line, and axis-parallel for h/v. An extension starts at the nearest point of a line's extent, not at the foot point. A label beyond the extensions pulls the dimension line out to it.
- **Radial.** `radius` and `diameter` (on ellipses along the axis `axis` picks) draw a leader along the line through the centre towards the label. An arc gets an extension arc when the leader leaves its sweep.
- **Angular.** An arc at the label's distance from the lines' intersection. A label in the vertical sector shows the same angle there. A label outside the sector gets an extension arc. Extension lines are drawn where the arc lies beyond a line.
- **Arrows flip outside** (same tips, pointing in, with stubs) when the space can't hold the text (default 8 mm) plus two arrowheads.
- `dragDimensionLabel` keeps an h/v distance's text clear of its points' span, on the side it was dragged to. The dimension line then never crosses the measured geometry, and the placement still reads as horizontal or vertical.
- Proposed contract addition, if the type is shared beyond packages/sketch: `DimensionAnnotation` (extensions, lines, arcs, arrows, text, arrowsOutside) in contracts/sketch.ts. For now it is exported from `@wren-cad/sketch`.

## ADR-056 — M3.5 kernel: exact sketch splines and elliptic arcs, knot defaults, knot-aware mass properties, exact projection (2026-11-09)

**Sketch curves are exact OCCT edges.** `ellipticArc` is a `gp_Elips` (major axis at `rotation`;
`minorRadius > majorRadius` swaps the axes and turns the frame by π/2, like `ellipse`) trimmed with
`GC_MakeArcOfEllipse(…, Sense = true)`, counter-clockwise from `start` to `end`. `bspline` is a 3D
`Geom_BSplineCurve` in the sketch plane from the pole points, `weights`, `knots`/`multiplicities`,
`degree` and `periodic` (a 2D curve mapped onto the plane would be the same curve; the 3D one needs
no extra conversion and its pcurve on the plane is exact). A clamped spline shares the vertices of
its end poles with the lines and arcs that end there, so joints are topological, not fuzzy; a
spline whose last pole is its first (or coincides with it) is one closed edge, and a periodic one
is a closed edge on its own; both bound a face without another curve. The General Fuse path
(fuzzy 1e-6 mm) is unchanged: G1 joints (spline tangent to the line at the shared pole) produce
no extra pieces. A solver-tolerance gap between an end point and its ellipse (≤ 1e-6 · max(1, a))
widens that vertex's tolerance to fit instead of failing `BRepLib_MakeEdge` (the same for arcs).

**Knot defaults (contract: "omitted = uniform").** Clamped: multiplicity degree + 1 at both ends,
interior knots `i / (n − degree)` for `i = 1 … n − degree − 1` with multiplicity 1, where `n` is the
pole count (so knots lie in [0, 1]). Periodic: `n + 1` knots `i / n`, multiplicity 1 (period 1).
Both are computed with one IEEE division per knot, so JS (`i / spans`) reproduces them bit for
bit. Explicit knots are OCCT's form: distinct, strictly increasing knots plus multiplicities, given
together or not at all; as in ADR-048 (which this confirms), an open spline's `knots` without
`multiplicities` is read as a flat knot vector when it has n + degree + 1 values (equal neighbours
collapse, exact equality), and anything else without the pair is refused. ADR-048's periodic
parametrisation is confirmed against the build: `Geom_BSplineCurve(…, periodic = true)` with the
default knots starts at (P₀ + 4P₁ + P₂)/6 and keeps the pole order (golden), and the modeling
workstream's four `curves.golden.test.ts` goldens pass against this kernel. Non-periodic splines must be clamped (end multiplicities
degree + 1: the contract says they start at the first pole and end at the last); interior
multiplicities ≤ degree. Knot values are only relative ([0, 5, 10] is the curve of [0, 0.5, 1]).

**Validation.** Every OCCT refusal is checked first and reported as `INVALID_INPUT` naming
`S…:e(<id>)`: degree not an integer in 1 … 25, fewer than degree + 1 poles, a weight ≤ 0 or not one
per pole, knots/multiplicities of different lengths or without each other, non-increasing knots, an
unclamped end, an interior multiplicity above the degree, a wrong total ("5 control points of
degree 3 need 9 knots counting multiplicity (has 10)"; periodic: the multiplicities without the last
knot sum to `n`), all poles on one point; an elliptic arc whose end is off its ellipse, with no sweep
or non-positive radii. A `Standard_Failure` from the constructor (not expected) is still caught and
becomes `INVALID_INPUT`; anything later is caught at the boundary as before.

**Naming and fingerprints.** Unchanged scheme: `S…:e(<id>)`, `F…:side(S…:e(<id>))` (side faces
are `extrusion` / `revolution` surfaces of the spline), and the `edge(…)` / `vertex(…)` rules.
Nothing in the naming assumes analytic curves (centroids are GProp's, deterministic). B-spline
edges report curve `bspline` (rational ones too), elliptic arcs `ellipse`; regenerating gives
byte-identical naming and fingerprints. Fingerprint edge lengths of free-form curves now come from
`GCPnts_AbscissaPoint::Length` (adaptive per span, 1e-10): `LinearProperties` was 1.5e-7 off on a
rational quarter circle.

**Mass properties are knot-aware for spline profiles.** BRepGProp's default integrates each curve
and surface with one fixed Gauss rule over the whole parameter range (`BRepGProp_Face::
IntegrationOrder`, `UKnots`), not per knot span, so a piecewise B-spline profile came out 1e-5
(uniform cubic) to 3e-3 (a C1 rational circle) off, and the adaptive `Eps` variant splits only at
B-spline *surface* knots, which an extrusion or revolution of a spline curve does not have. For
shapes with a planar face bounded by a free-form edge or an extrusion/revolution of a free-form
curve, `massProperties` and `measure` now convert to NURBS (`BRepBuilderAPI_NurbsConvert`, exact)
and integrate adaptively (relative 1e-12 requested, better than 1e-9 achieved; the run time
hardly depends on it: 1e-6 and 1e-12 cost the same). That
is about 3× the default on those shapes (a 14-face filleted spline solid: about 0.5 s against
0.16 s in a dev `-O1` build); every other shape, including fillet corner patches, lofts and
imported B-spline surfaces, keeps the M3 path and cost. Fingerprint face areas and the naming
centroids keep the default everywhere (matching keys, not measurements). If spline parts make
regen too slow, the alternatives are per-face integration (convert only the swept faces) or
`VolumePropertiesGK` with `IsUseSpan`, which knows extrusion-of-B-spline spans but not revolutions.

**Exact projection (`exact: true`).** Projection along a plane normal is affine, so it maps a conic
to a conic and a (rational) B-spline to the B-spline with the projected poles and the same weights
and knots; no `GeomProjLib` call is needed and nothing is approximated, for any source
orientation (not just planar edges on a parallel plane). With `exact: true` on `projectEdges` /
`projectFaceOutline`, circles seen obliquely and ellipses come back as `ellipse` / `ellipticArc`
(principal axes from the 2 × 2 map of the conjugate semi-diameters; counter-clockwise; still
`circle` / `arc` when the projection is circular), B-spline and Bezier edges as `bspline` (trimmed
with `Segment`, which also clamps; a whole periodic curve stays periodic); edge-on projections and
other curve types are sampled as before. The flag is opt-in so the M3 consumers (kernel-client's
own `ProjectedCurve`) stay valid until the modeling workstream maps the new kinds onto
`SketchEllipse` / `SketchEllipticArc` / `SketchBSpline` linked entities; the façade types are
`ExactProjectedCurve` / `ExactProjectedEdge`.

## ADR-057 — M3.5 viewport navigation: implementation choices (2026-11-09)

- **Camera-controls only handles the wheel, two/three-finger touch and programmatic moves.** Every mouse button, one-finger touch and non-drawing pen is driven by a pure `NavigationMachine` and applied by writing the camera pose directly (`setLookAt` without a transition). `setOrbitPoint` was rejected: it stores the pivot as a focal offset, which `getCameraState`, `getRoll` and the standard-view maths would all have to understand. Instead the orbit rotates the whole pose rigidly about the pivot (so the pivot keeps its camera-space position, and therefore its screen position) and re-places the controls' target on the view axis at the unchanged orbit distance. `draggingSmoothTime` is 0.
- **Trackball is ours, not camera-controls'.** Up is carried with the camera (`camera.up` plus `updateCameraUp()`), so the spherical state never reaches a pole. Switching back to turntable levels the camera in place (same position and target, up = +Z).
- **Turntable axis is `camera.up`**, which is +Z unless the two-finger twist rolled the camera. Rolling is an explicit user act and the existing standard views reset it.
- **Right drag under `middleOrbit` pans and under `middlePan` orbits.** The contract leaves right drag open; "a drag past the threshold navigates" (ADR-046) needs a verb. Pan suits the middle-orbits family (a right drag has no other use there), orbit suits the middle-pans family (Onshape-like).
- **`rightOrbitRepeat` timing.** A click released in under 250 ms repeats (`repeat: true`); a longer press opens the menu on release, so the 250-350 ms gap is not a dead zone. The contract says a hold is at least about 350 ms; opening the menu earlier is the friendlier reading.
- **`setPivot` remembers the point only as the fallback for the next orbit that starts on empty space.** Orbits that start on geometry always re-pick, which is what keeps panning and zooming from leaving a stale pivot. The remembered point is dropped on pan, on a preset change, and when it leaves the screen.
- **No stall on orbit start.** If the ID image is stale and a visible body has no BVH yet and the scene has more than 150 000 triangles, the pick is skipped and the pivot falls back to the bodies' centre; building a 1M-triangle BVH takes hundreds of ms.
- **`pickRect` faces come from per-face pixel counts of the half-resolution ID image.** Window mode compares the in-rectangle count with the whole-image count (cached per image). Edges and vertices are projected polylines; occlusion uses a 5 x 5 ID-buffer neighbourhood as a cheap "nothing in front" test, then the BVH ray. A stale ID image falls back to projected triangles filtered by a ray grid. Default kinds exclude `region` and `handle`.
- **A pen without `penDraws` orbits like a finger** (unchanged), and palm-rejected touches do not start an orbit.
- **Extra engine API `getNavigationState()`** (not in the contract) exposes the drag mode, pivot, pivot source and marker state for tests and for the integration step.

## ADR-058 — Simulation: built-in mesher, solvers on the user's desktop (2026-11-10)

Owner direction. Wren will support structural (CalculiX), CFD (OpenFOAM) and multiphysics (Elmer FEM; GetDP for low-frequency electromagnetics) analysis as a post-v1.0 track (PLAN §12B), with a meshing spike now. Specialised solvers are preferred over a general FEniCSx PDE builder (owner, 2026-11-10): they bring validated physics, documentation and user trust per problem class; FEniCSx stays only as a possible later expert-script mode.

- **Wren is the pre- and post-processor; the user's installed solvers compute.** Porting OpenFOAM to the browser is unrealistic (size, MPI, runtime plugins, hour-long runs in a tab); CalculiX needs Fortran → Wasm and hits the 4 GB / iPad memory ceiling; FEniCSx JIT-compiles forms. Running them natively on the user's desktop removes the resource limits and the porting risk, and keeps compute local (no Wren-hosted service, consistent with the free, local-first model). Meshing and simulation are desktop only (owner, 2026-11-10), so the mesher is sized for desktop browsers, not tablet memory limits.
- **A browser cannot launch native programs**, so solving goes through (1) file handoff: a case folder with a run script in the project folder, results imported when they appear; then (2) an optional localhost "Wren Runner" that only launches configured solver executables, paired by one-time code, streaming progress. Chrome's local-network permission and Safari's localhost behaviour need verifying in S2.
- **The mesher is built in** (owner): interactive meshing with quality feedback is the core of pre-processing, it lets Wren own the persistent-name → physical-group mapping so loads survive design edits, and one mesh feeds every solver. Gmsh (GPL-2.0-or-later) compiled to Wasm against the kernel's OCCT build, in its own lazily loaded worker; Netgen (LGPL) is the fallback; TetGen (AGPL) is excluded. CFD volume meshing stays with OpenFOAM's `snappyHexMesh` locally (boundary layers, hex-dominant cells).
- **Licences:** CalculiX GPL-2.0+, Gmsh GPL-2.0+, OpenFOAM GPL-3.0, Elmer GPL/LGPL, GetDP GPL, FEniCSx LGPL-3.0 — all compatible with Wren's GPL-3.0.
- **Commit to one capability, design for many (owner, 2026-11-10).** After v1.0 CAD, only structural analysis with CalculiX (S1) is committed. Solver breadth is not what distinguishes Wren (FreeCAD's FEM workbench already drives several free solvers); the workflow is: loads on persistent names that survive edits, versioned studies, a clean setup and results flow. Each extra solver is a lasting cost (writers, readers, install guides, version drift, CI, support). A documented solver-backend interface (case writer, result reader, setup fields, install check), with CalculiX as the reference backend, keeps OpenFOAM, Elmer, GetDP and preCICE coupling (licence LGPL-3.0, compatible) open as on-demand or community-contributed extensions without committing the roadmap to them. Solvers are not bundled; Gmsh is, once adopted (to be recorded in docs/DEPENDENCIES.md then).

## ADR-059 — M3.5 integration in apps/web: input, settings, radial, lineage (2026-11-10)

Choices made while wiring the M3.5 packages into the app. To be folded into ADR-046 / ADR-049 at the gate.

- **Settings is a panel, not a dialog.** `ui.settings` (`navigation` | `keyboard`) shows a lazy `SettingsPanel` over the view (`role=region`, no focus trap, no `aria-modal`). Desktop and tablet float it at the top right; touch and phone fill the stage between the top chrome and the sheet. It opens from a gear button in the project bar (desktop and tablet) and from the command palette ("Settings", "Keyboard shortcuts") on every tier; the phone top bar has no room for another button, so the phone reaches it through More (the palette).
- **Storage.** `wren.navigation` (the UI package's `readNavigation` / `writeNavigation`) and `wren.keymap` (the overrides as JSON, written by `app/input.ts`; an empty keymap removes the key). Both are read at construction, so the first `setNavigation` and the first key press already use them.
- **Long press versus the bubble.** The context bubble stays on tap-select (touch tiers, after the double-tap window). A long press, which used to open the bubble (or its view actions on empty space), now opens the radial menu; the radial's empty-space set carries the view actions (Fit view, Isometric, Undo, Redo). The mouse's right click, a long press and a held key share one layout. The Pencil gets its own 500 ms hold in the app (the viewport reports no gestures for a pen that draws), so `longPress` events with `pointerType: 'pen'` are ignored to avoid a second open.
- **What the ring holds** (≤ 7 + Repeat, `app/radial.ts`): nothing selected: Sketch, Measure, Section, Fit view, Isometric, Undo, Redo; one flat face: Sketch, Push/pull, Hole, Shell, Draft, Measure, Section; a curved face: Thread, Shell, Draft, Measure; several flat faces: Push/pull, Shell, Draft, Measure; edges: Fillet, Chamfer, Measure; a vertex: Measure, Plane, Axis, Point; a region: Extrude, Cut, Revolve, Sweep; in a sketch: Line, Circle, Arc, Rectangle, Dimension, Spline (through), Finish. A right click on unselected geometry selects it first (replacing the selection); on empty space the ring follows the current selection. Repeat runs `ui.lastTool` (act-first tools set it) or, in a sketch, the last sketch tool.
- **The radial key is Q** (`RADIAL_COMMAND`, global): free in every context, not a browser shortcut on its own, left hand beside the tool keys. A test asserts it is clash-free against `DEFAULT_COMMANDS`. It is recorded in the keymap, so it can be rebound; the hold is spring-loaded (releasing with no direction cancels).
- **Keymap switch-over.** `workbench.onKey` builds the binding with `eventBindingId` and asks `matchCommand` for `['model','global']` or `['sketch','global']`. The sketch toolbar keeps its own window listener (it owns variant cycling) but asks the app's keymap through the new optional `matchShortcut` prop, so tool keys follow the overrides in the same contexts; Esc stays the toolbar's. Consequences: sketch tool keys cannot use Ctrl or Alt (the toolbar ignores chords); view keys 0-7 stay model-only (they were never active in a sketch); `palette` (⌘K) is listed in the editor but handled by the shell's palette. Enter ends an open spline in a sketch, and in the model Enter first advances a list pick, then takes Tab's preselection.
- **Box select.** A left press in model mode (mouse or Pencil, not touch) arms a box; past 5 px it is a rubber band (`ui.box`, solid for window, dashed for crossing, canvas-relative like every overlay). It is off while a tool is picking (prompt, inspector pick, measure, section pick, push/pull) because those are single picks. The press is captured by the canvas so the band survives leaving it. Release calls `pickRect` with the current pick kinds; a plain drag replaces the selection (an empty drag clears it), Shift adds, Ctrl/Cmd toggles what the box covers. References resolve in the background like a click's.
- **Tab cycling** works on `lastPick`, the candidates of the pointer's last move (all hits within tolerance, sorted by kind, depth, id), only when focus is on the page or the canvas, so Tab keeps moving focus through the panels. Tab sets the hover; a click without moving, or Enter, takes it. The order is the chooser's (`sortCandidates`); the chooser itself now receives `depth` and preselects on hover and Tab.
- **Errors at the cause.** The statuses go through `followBlockedCauses` after `explainStatus`: a blocked feature's cause is followed through other blocked features to the first one that is not blocked. A name memory (`rememberedName`) lets "Extrude 1 was deleted" name a feature that is no longer in the document; the cause is plain text and the inspector offers **Undo** (`FeatureInspector.onUndo`, a small UI addition). A status with no engine cause keeps the generic text.
- **Dimensions.** Labels use the sketch package's `dimensionAnnotation(...)` for their position and the drawing, projected through `worldToScreen`. A drag moves a transient `dimDrag` (nothing is stored while dragging); release stores `label` as one undo step "Move dimension". Radius/diameter leaders map to `leader`; the first dimension line to `line`, further stubs to `extensions`; only the first of several annotation arcs is drawn (angles), the extension arcs are dropped. For a camera that is not square to the sketch the angle arc is a circle through the projected start and end.
- **Lineage** (`model/lineage.ts`): "Made by" is the latest feature in history that the persistent name mentions (`nameTouchesFeature`), and the sketch its own refs name (else the sketch in the name). Parents are, for each reference the feature holds, the latest feature that name mentions (a fillet's edge names the extrude and its sketch: the extrude); children are the reverse. Pattern and mirror sources that are whole features count as parents.
- **Exact projection.** kernel-client always asks the kernel for `exact: true` in `projectEdges` and `projectFaceOutline`; every consumer (Convert Entities, re-pick, `reprojectLinked`) therefore gets exact ellipses, elliptic arcs and B-splines.
- **Bundle.** The initial route was already 253.6 kB gzip (over the 250 kB budget) when M3.5 merged. The feature inspector and its hole and thread fields, the sketch toolbar, the sketch overlay (glyphs, dimensions), the radial menu, the settings panel, the keymap editor and the shortcut overlay are lazy chunks, which brings it to 243.6 kB after adding the M3.5 code (keymap, input, lineage, box select, Tab).


## ADR-060 — Tablet: Select tool, Clear selection, sketch visibility follows UI state (2026-11-10)

- Context: the owner found no discoverable way to drop a sketch tool or clear a selection on a tablet, and a sketch could stay shown after the cut-revolve that used it.
- Decision: the sketch toolbar gets an explicit Select tool (pressed when no tool is active), and on touch a ✕ "Done with <tool>" beside it. Both call `onSelectTool` (drop the tool at once) rather than the Esc path, which first cancels work in progress. Clear selection is a plain ✕ on the context bubble and in the selection inspector (never Esc-only on touch). Sketch visibility is re-evaluated from a subscription to the UI state it depends on (edited feature, picking path, prompt, active sketch) instead of from a list of call sites, so every path (Done, clear, Esc, tree) agrees; a revolve's axis reference counts as consumed. The exact original repro was not found (Done already refreshed in the flows tried); the subscription removes the whole class.
- The radial menu chunk is prefetched 1.5 s after the app is ready, so a first flick is never lost to a lazy download.

## ADR-061 — Pencil hold-to-grab in sketch mode (2026-11-10)

- With no tool, a pen press on unselected geometry starts a stroke and arms a 300 ms timer. If the pen stays inside the stroke slop, the stroke is dropped and the same solver drag the mouse uses starts on the picked entity (points, circle centres, curves, lines), highlighted through `highlightEntities`. Moving first is a stroke, which keeps the existing start-snap to a node. Dimensioned geometry behaves as the solver's drag does today (driving dimensions hold). Hover needs no new code: the pen hover already feeds the sketch preselect.
- Touch and pen presses that the app keeps (sketch drawing and dimensioning) no longer also start a camera orbit: the viewport hands them to the navigation machine in the window's bubble phase, so `stopPropagation` on the canvas keeps them out. This fixed the bracket tutorial's rectangle drag.

## ADR-062 — Simulation S1: accuracy safeguards and results checks (2026-11-10)

From the structural FEA research (`docs/ux-research/reports/Structural FEA best practices.md`, with sources in `research_notes/Structural FEA best practices/`). This refines ADR-058 for S1. Most wrong results in CAD-embedded FEA come from modelling mistakes, not the solver: over- or under-constrained supports, singular peak stresses read as real, meshes too coarse where it matters, unit errors, and linear analysis used beyond small deflection or yield. Wren therefore treats the guard rails as part of the feature, not as polish.

- **C3D10 only in S1.** CalculiX's manual calls C3D4 too stiff. Shells and beams are deferred: ccx expands them into 3D elements internally, with renumbered output, "knots" and no `*TIE`. C3D10T is used once thermal stress arrives.
- **Wren writes the CalculiX deck itself**, not Gmsh's INP export. That export writes no element-face surfaces and adds the boundary triangles as plane-stress elements.
  - Wren's deck uses contiguous numbering and the checked tet10 node-order swap.
  - Set names are sanitised and mapped to persistent names.
  - The deck is always written in mm·N·s·K, converting from unit-carrying inputs.
  - A force is always a **total** over the selection, applied as consistent nodal loads.
- **Mesh quality policy.**
  - minDetJac ≤ 0 is never sent to the solver. Wren refines locally and re-meshes, and failing that falls back to straight-sided elements with a notice.
  - minSICN < 0.1 warns and shows where.
  - No OCC healing by default, because it renumbers faces and would break persistent names.
  - Tiny features are suppressed only explicitly ("Suppress in study"), never on loaded faces.
- **Pre-run checks block** runs that cannot succeed or cannot mean anything: a missing material or a value the study needs; supports that leave rigid-body motion free; a disconnected mesh; an unresolved reference; an invalid element.
- **Failure detection does not trust the exit code alone.** `*ERROR` lines, NaN residuals and missing results also mean failure. Known messages are translated into plain language.
- **Results checks on every result:**
  - equilibrium (reactions balance the loads);
  - mesh mass vs CAD mass;
  - a mesh error indicator (averaged vs unaveraged stress, labelled indicative);
  - markers at likely singularities (re-entrant edges, edges of fixed faces, point or edge loads), pointing users to read stress away from them;
  - a large-deflection flag (displacement above about 10% of part size);
  - yield exceedance;
  - modal mass coverage, with 6 rigid-body modes expected free-free;
  - thermal balance.
- **Honest display.**
  - Averaged nodal stress is labelled as such.
  - The deformation scale factor is always shown, and True scale is one click away.
  - Automatic legend limits clip at a high percentile, but the true maximum stays shown and marked.
  - Results are hashed against their inputs and shown "out of date" when anything changes, never silently mixed with new geometry.
- **Convergence:** a deterministic "Check convergence" (three mesh sizes, a 2% criterion on probe peaks and strain energy). A peak that keeps rising is reported as a singularity, not chased. Error-driven adaptivity comes later.
- **Verification in CI with the real solver**:
  - NAFEMS LE1, LE10 (face idealisation documented), FV32 and FV52;
  - analytic cases;
  - a free-free modal check;
  - an under-constrained model that must be blocked;
  - the load-persistence test.
  
  The plan's earlier "FV52-class free plate" was wrong: FV52 is a simply supported plate, and the free plate is FV12.

Alternatives considered: trusting the user to check results themselves, as most free tools do. Rejected because Wren targets non-experts, and an unchecked colourful plot is worse than none. A full adaptive solver in S1 was also considered and deferred: the deterministic convergence check gives most of the protection at a fraction of the cost. Effort for S1 rises to about 12–14 weeks.

## ADR-063 — Coplanar overlays: a relative clip-space depth bias replaces `polygonOffset` (2026-11-10)

M3.5 gate blocker B1. The first bias (ADR-057 era) added `P[2][2] * bias` to clip z with `bias = 0.002 * distance`. That is a view-space pull of about `bias * D / near`, and `near = max(0.002 r, (d - 2r) / 2)` collapses toward `0.002 r` once the camera is within about 2 scene radii, so hidden edges, ghost edges and inactive sketches were pulled through the part (the gate's repro: iso, dolly to 1 x radius, sketch 3 mm inside the face, pixel diff far above 150).

- **`polygonOffset` is not used for overlays.** WebGPU applies it only to triangle lists, in raw depth units, with a slope term that is zero for coplanar geometry, so the same scene would draw differently on the two backends. Replacing it with a vertex-stage shift gives one behaviour on WebGPU and WebGL2.
- **The shift is relative: the overlay moves to `p * (1 - eps)` in view space.** Screen x, y are unchanged (the ray is the same) and only clip z changes: with `clip.w = -p.z` held, `clip.z += P[2][3] * eps / (1 - eps)` (`projectionMatrix.elements[14]`; in TSL `cameraProjectionMatrix * (0,0,0,1)` `.z`). The near plane cancels out: the pull is exactly `eps * distance` for any near/far. Unit-tested against three 0.187 `PerspectiveCamera` matrices (`packages/viewport/test/overlays.test.ts`). This is the perspective form; the orthographic form (`clip.z += P[2][2] * delta`) is in the ADR-098 amendment.
- **`eps` is 0.5 % (lead, at the gate).** A sketch on a face is exactly coplanar and OCCT body edges share the face triangulation's boundary vertices, so the bias only has to beat depth precision, not a geometric gap. Every extra percent lets hidden geometry through thin walls: the workstream's first choice, 2.5 % (sized to keep a sketch 0.15 mm *below* a face visible at 0.5 scene radii), bled through a 1 mm wall at the iso fit (4,248 pixels). `coplanar.spec.ts` pins both sides at the iso fit, 1 x and 0.5 x radius, on WebGL2 and WebGL2 with `polygonOffset` stubbed: 0.03 mm below the face is drawn; 1 mm (a thin wall) and 3 mm stay hidden. The remaining cost: geometry closer than 0.5 % of the camera distance behind a face can show through.

## ADR-064 — Simulation: CalculiX in the browser for small models (2026-11-10)

Owner direction. This amends ADR-058, which kept every solve on the user's desktop partly because CalculiX "needs Fortran → Wasm and hits the 4 GB memory ceiling". The Fortran part is now shown to be solvable: freecad-web runs CalculiX 2.22 in the browser (f2c → Emscripten, SPOOLES + ARPACK, about 4.8 MB of Wasm, within 1% of beam theory on its tests, single-threaded, contact still broken). The memory ceiling remains, so the browser path is for **small models only**.

- **Why:** installing CalculiX and running a script is the biggest friction in the S1 flow. In-browser solving gives a zero-install first study, works on locked-down machines (schools, company laptops), and allows quick checks that re-solve as the design changes. Instant results are what Onshape users praise most.
- **Same backend, different executor:** the CalculiX deck writer, result reader, pre-run checks, failure classification and Results checks are shared. Only where `ccx` runs changes: a lazily loaded solver worker, file handoff or the Runner. The solver-backend interface gains an `executor` choice, not a second backend.
- **Routing by estimated size:** Wren estimates unknowns and SPOOLES memory (the manual's rule is about 32 GB per 1M equations) before each solve. Under the per-study-type limit measured in S0b (expected roughly 100k unknowns in wasm32) the model solves in the tab; above it, Wren says so plainly and offers the local solver. The user can always choose the local solver.
- **Costs accepted:**
  - Wren maintains its own CalculiX build for each release.
  - CI runs the benchmark suite on both the Wasm and the native builds, and their results must match.
  - Routines that are not ported must fail loudly.
  - Distributing the GPL Wasm requires publishing the build scripts and corresponding source.
  - A solve dies if the tab closes.
  - Expect native speed at best and slower in practice, single-threaded unless the pthreads build proves out.
- **Gate:** the S0b spike (PLAN §12B). If the Wasm build gives wrong answers or too small a limit, S1 ships with local solving only. Nothing else in S1 depends on it.

Alternatives considered:
- **Desktop-only solving (ADR-058 as written):** rejected for the first-run friction.
- **Hosted cloud solving:** rejected; it conflicts with free and local-first, and Fusion's per-solve credits are a top complaint.
- **Rewriting a small solver in Rust or TypeScript:** rejected; CalculiX is verified, and a new solver would need its own validation.

## ADR-065 — Long-press yields to queued input after a busy main thread (2026-11-10)

M3.5 gate finding. The gesture recogniser times presses from event timestamps (`eventTime`), which is correct when the main thread stalls: a press is as long as the finger was really down. But its long-press deadline is enforced by a timer. When work started by the press (a pick, a lazy chunk, a regen) keeps the main thread busy past the deadline, the timer and the queued lift become runnable together. Chromium could run the timer first, so a 50 ms tap fired as a long-press.

On a loaded phone run (E2E `m2-phone`, failing 10–30% on the M3.5 branch, never on main) that opened the radial menu in "held" mode. The user's next tap, on the context bubble's Measure, then counted as a press outside the menu: it cancelled the menu, and the menu's one-shot click guard swallowed the click.

- **Decision:** a long-press timer that fires more than `LONG_PRESS_JANK_MS` = 12 ms late (was 80 ms) gives queued input one `LONG_PRESS_GRACE_MS` (60 ms) chance first. So does a timer that fires while Chromium's `navigator.scheduling.isInputPending()` reports input waiting. 12 ms is a little above normal timer jitter.
- **Cost:** under load a genuine long-press can come up to 60 ms later.
- **Evidence:** `m2-phone` passes 20/20 with its original 5 s budget (before the fix: 2–3 failures in 10). `touch.spec.ts` gains a stall test as a guard; on its own it does not reproduce the race, since Chromium happened to deliver the lift first there.
- **Follow-up (not a blocker):** the radial menu could open in tap mode, not held mode, when its pointer has already lifted before the lazily loaded menu mounts.

## ADR-066 — Feature tree folders and per-sketch visibility are document data (M3.6, 2026-11-10)

Owner requests (M3.6).

- **Folders.**
  - **Structure.** `Part.folders` holds `FeatureFolder { id, name, features }`. The members are explicit ids forming a contiguous run in history order. Folders do not nest and never overlap.
  - **Explicit membership, not first/last bounds.** Folders merge cleanly by id: a rename on one branch and a move on another combine, and membership is a plain set to three-way merge. Collapsed/expanded is per-user UI state and is not stored, so toggling it never creates undo entries or history noise.
  - **Edits keep the run contiguous by construction** (rules in `Command`):
    - removing a feature drops it from its folder, and an emptied folder disappears;
    - moving a member outside its run takes it out of the folder;
    - a non-member moved or inserted strictly inside a run joins the folder;
    - landing just before the first or after the last member does not join.

    So no edit can split a run. The UI's "this will take Fillet 3 out of Mounting" confirmation is a courtesy, not a guard.
  - **Merges that produce a non-contiguous run** (each side moved features independently) are normalised deterministically:
    1. sort the members into history order;
    2. if the run is broken, extend it over the gap when that overlaps no other folder;
    3. otherwise keep the longest contiguous run, taking the earliest on a tie, and drop the rest from the folder.

    The merge report lists any membership change made this way.
- **Sketch visibility.** `SketchFeature.visibility` is `'auto' | 'shown' | 'hidden'`, with absent meaning `'auto'`.
  - `'auto'` keeps ADR-060: shown until consumed, then hidden.
  - The eye toggle in the tree (nested or flat) writes `'shown'` or `'hidden'`. "Show all / Hide all sketches" and a folder's "Show/Hide sketches" write them in one undo entry (`setSketchVisibility` with several ids). "Reset sketch visibility" writes `'auto'`.
  - It is document data rather than view state because a reviewer opening a shared file should see what the author chose to show (SOLIDWORKS stores it the same way).
- **Bulk suppress.** `setSuppressedMany` gives a folder's "Suppress all" one undo entry and one regeneration.
- **Schema.** These are additive fields, so `schemaVersion` goes from 1 to 2 with a no-op migration (FILE_FORMAT §7). M3.5's new curve kinds were added under v1 without a bump; this one bump covers both, so an older Wren shows "update" instead of a validation error.
- **Phone step-through needs no document change.** Stepping previews a rollback position by regenerating a copy of the document with a different `rollbackIndex`, and only "Keep this rollback" writes `setRollback`.

## ADR-067 — Folder rules the document layer had to interpret (M3.6, 2026-11-10)

Implements ADR-066 in `packages/document` (`folders.ts`, `commands.ts`).

- **Strict validation, repairing load.** `validateDoc` reports every folder problem (missing members, non-contiguous run, overlap, out of history order, empty folder). The load path (`migrateDoc`, hence `fromFiles` and `DocumentStore.load`) first runs `normalizeFolders` on parts whose folders are well-typed, so a merge that left a broken run loads repaired. Wrong types (a non-string name, `features` not an array) are load errors.
- **A feature held by two folders** (each branch added it to a different folder) stays with the folder of the lowest id.
- **A folder whose last member leaves goes** (M3.6 gate B1, replacing "a one-feature folder follows its member"). Moving a folder's only member is an ordinary `moveFeature`: the member leaves (and joins another folder if it lands strictly inside one's run), and the emptied folder is removed. Moving a whole folder is `moveFolder` (dragging the folder row). The exception made the store disagree with the tree, which predicts membership from the Command rules: dragging Extrude 2 (with its nested sketch) out of a folder created from it left an invisible folder holding only the sketch.
- **Raw `patch` commands** are normalised in the same undo entry; `addPart` repairs the folders it is given.
- **`moveFolder` and the rollback bar:** the run is evaluated iff it lands before the bar of the other features (the `moveFeature` rule for a run). It is refused when a member would cross geometry it uses or that uses it.
- **Labels for bulk commands** count the features actually changed and name the feature when there is one.

## ADR-068 — M3.6 in the app: one visibility resolver, a view-only step preview (M3.6, 2026-11-10)

Implements ADR-060, ADR-066 and ADR-067 in `apps/web`.

- **One resolver for sketch visibility.** `sketchShown` (`model/sketch-visibility.ts`) decides which sketches the viewport holds and which eyes the tree draws; the workbench keeps the resulting set in `shownSketchIds` and passes each sketch's resolved `shown` to the tree, so the eye cannot disagree with the viewport. Order of rules: the sketch being edited is shown; `'shown'` shows; a pick of regions, sketch curves or points shows (a hidden sketch must be pickable); `'hidden'` hides, even when nothing consumes it; otherwise the ADR-060 rule (shown while unconsumed or while its consumer is open in the inspector).
- **A rolled-back consumer does not consume.** Consumption now counts only features before the rollback bar (the previewed position during a step-through). Before, a sketch stayed hidden after its extrude was rolled back and the model showed nothing of it. The check is by index, so a suppressed consumer still hides the sketch, as before.
- **The step preview is a copy of the document, not a document change.** `Workbench.preview` holds a rollback position; `viewDoc()` returns the document with that `rollbackIndex` (memoised on the document identity, so the regen loop sees a stable value). It goes through the ordinary regen path, so the worker's per-feature result cache serves stepping back and forth (the features are unchanged; only the walk stops earlier), and nothing writes: `onRegen` treats the result as not current (no feature statuses, no mesh cache, no heals), no command is applied, so no undo entry, autosave or sync. `keepPreview` is the one write (`setRollback`, key `rollback`).
- **Any document change ends the preview** (`onDocChange`: an undo, a sync merge, a load), before the regen it triggers, so the full model comes back without a stale copy being drawn.
- **Collapsed folders and tree multi-selection are workbench UI state.** Collapsed ids are stored per document id in `localStorage` (`wren.collapsedFolders.<docId>`, try/catch), never in the file. The multi-selection lives in the workbench so the radial menu and the palette can act on it.
- **The radial menu leaves "Add to new folder" out when the picks cannot be grouped.** The ring has no room for a reason; the tree menu and the palette show it disabled with its reason.
- **Merge UI.** The merge panel takes `notes` (`mergeNotes(result)` summaries, shown even with no conflicts), a `conflictTitle` and a `conflictSummary`, so folder and visibility conflicts read as "Sketch 2 visibility: shown vs hidden". A clean version merge puts the notes in its toast.
- **Measured** (demo bracket, 6 steps, Chromium with software GL, phone viewport, coarse meshes): a step is on screen in 13 to 51 ms when the shape was shown before, 250 to 440 ms the first time a position is meshed (the regen results themselves are cached from the full-model regen).
- **The feature tree is its own chunk.** With the M3.6 tree (folders, prompts, step bar) in the shell, the initial route was 255.3 kB gzip (247.0 before M3.6, budget 250). `FeatureTree` and `PhoneFeatureTree` are now `React.lazy` in the shells (`TreePanel`, like `ParamsPanel`), and the nest-sketches preference moved to `logic/nestPref.ts` so the app can read it without importing the tree. Initial route: 243.3 kB gzip (sum of the `index.html` script chunks). The tree shows "Loading features…" for the moment its chunk takes on a cold visit.

### Amendment to ADR-068 (2026-11-10, owner request): the phone uses the real rollback bar

The phone's Features tab no longer has a step-through. Owner: "we don't need the next and back buttons ... just the tree and the drag line that lets the user change what's suppressed and rolled back to. The current view is too busy and confusing."

- The Features tab renders the same `FeatureTree` as the tablet sheet (`density="touch"`, via `TreePanel`). The rollback bar is draggable by touch: on touch density it is a 44 px target with a grab handle, and dragging writes `setRollback` as on desktop and tablet (an ordinary undoable edit; the regen follows live).
- A long press on a row opens its menu (Suppress / Unsuppress, Rename, Edit, the eye); suppression is a normal undoable edit.
- **Removed** (not kept as dead code): the document-neutral preview mode (`Workbench.preview`, `viewDoc()`'s preview copy, `previewRollback` / `keepPreview` / `endPreview`, the step timings and the `preview` / `previewTimings` test hooks), `PhoneFeatureTree` / `FeatureStepper` and `treeSteps` (`buildSteps`, `stepAt`, `stepLabel`) in `packages/ui`. The sketch-visibility resolver now reads `part.rollbackIndex` only, and "any document change ends the preview" no longer applies. The first bullets of ADR-068 about the preview are superseded by this note.

## ADR-069 — Addendum to ADR-057: wheel zoom is ours, anchored on the surface under the cursor (2026-11-10)

Owner report: desktop wheel zoom "very laggy, doesn't control well". Measured on the viewport harness and the demo bracket (Chromium, software GL), M3 (437f8a0) against the M3.5 head (836867c).

- **Cause 1: camera-controls' wheel dolly is wrong for pose-writing navigation.** It scales the distance to its *target* (the orbit rewrite of ADR-057 leaves the target wherever the last orbit put it, not on the surface the user looks at) and, because a wheel event sets `_isUserControllingDolly`, it eases with `draggingSmoothTime`. M3 had that at 0.06 s; ADR-057 set it to 0 so drags follow the pointer 1:1, which silently turned every wheel notch into an unsmoothed 16 % jump (and a 1M-triangle model scrolled through its own surface: the camera ended inside it). Near the target the step shrinks toward nothing, so the zoom crawled or stopped in front of a surface it had not reached.
- **Cause 2: rest-time work ran between notches.** `frame()` kicked the ID-buffer refresh (an extra render of the scene plus a readback) the moment the loop idled, about 0.2 s after a notch with `smoothTime` 0.18, and the BVH prebuild followed on the next idle slot. At 1M triangles that is a 384-456 ms task (measured) landing between two notches of a slow scroll.
- **The wheel is handled in `viewport.ts` (`onWheel`, `stepWheel`) with the pure maths in `zoom.ts`.** A capture listener on the canvas stops camera-controls' own wheel handler (and its ctrl+wheel pinch zoom). Each gesture resolves an anchor: the surface point under the cursor (ID buffer, or the BVH when the model is small; a BVH over 30 000 triangles is never built synchronously) or, on a miss, the point on the cursor ray at the depth of the scene centre. The camera slides along the cursor ray toward the anchor, so the anchor stays under the cursor and every notch scales the distance to it by `WHEEL_ZOOM_PER_NOTCH` (0.85). The controls' target is re-placed on the view axis at the anchor's depth, so `distance`, the clip planes and `dist` of the next orbit follow the surface the user is working on. The anchor is kept while the cursor stays within 3 px and the wheel turns at least every 400 ms, then re-picked. Distance to the anchor is clamped to [0.005, 200] scene radii.
- **Smoothing is frame-rate independent and modest:** exponential in log distance with `WHEEL_SMOOTH_TAU_S` = 0.05 (28 % of a notch on the first 60 Hz frame, 95 % in 150 ms). Reduced motion applies each notch at once. All constants are in `constants.ts`.
- **Interruptions.** Any other writer that moves the camera drops the gesture (the pose is compared with what the wheel last wrote). A drag that starts mid-zoom lands the zoom first. Wheel events during a drag are ignored.
- **Rest work waits for stillness.** The ID refresh starts after `REST_WORK_DEBOUNCE_MS` (220) without camera movement or wheel events; the BVH prebuild for a model over 150 000 triangles after `BVH_PREBUILD_QUIET_MS` (1500), because a build is one uninterruptible task. `whenPickReady()` skips the debounce (its guarantee is unchanged), and the orbit-start pick budget of ADR-057 is untouched.
- **Presets.** `setNavigation` never touched `controls.mouseButtons`; the preset only selects the `NavigationMachine` mapping, and no pointer event comes from the wheel. Under `middleOrbit` a loose wheel click is a middle click, which calls `clickSetPivot` (a pick, the pivot marker and a `setPivot` gesture); the wheel E2E presses the middle button between notches to show that the zoom is unaffected. The E2E runs the wheel cases under all four presets.

## ADR-070 — The regen engine split: an explicit context object, executors by feature family (H1, 2026-11-10)

`packages/kernel-client/src/regen/engine.ts` (4,714 lines) is split by responsibility without a behaviour change (module map in the package README and the engine header). Non-obvious choices:

- **An explicit `EngineCore` instead of `this`.** The executors were private methods sharing the engine's fields. They are now free functions taking `core: EngineCore` (the kernel, the lazy sketch solver, re-projection, mesh quality and the per-handle caches) only when they need it, plus the existing `WalkContext`. The per-part caches moved into `ResultCache`. A function's body is the method's body with `this.x` → `core.x` (or a direct call); names, messages, cache keys and error codes are unchanged. The split was generated mechanically from the original file, one module per commit, and each step was checked to contain every original method and declaration verbatim (whitespace and that plumbing aside).
- **Public types moved to `regen/types.ts` and are re-exported from `engine.ts`**, so every importer (the package index, `modeling-api.ts`, the tests) is untouched.
- **Body-modifying features (`exec-modify.ts`) are separate from solid-creating ones (`exec-solids.ts`)** to keep both well under 1,500 lines. `runOnBody` (shell, draft, hole) and `sameSolid` (cut, import) are shared across modules rather than duplicated.
- **Memory guard.** `RegenEngine.memoryStats()` and `ModelingApiInternals.memoryStats()` (live façade handles, the Wasm heap via the module's `wasmMemory`, cache entries and handles per slot, per-handle caches, configured bounds) are also exposed as `ModelingApi.memoryStats()`, which is now in the contract. The bounds are checked by `test/regen/memory.test.ts` at 200 features.

## ADR-071 — H1 guardrails: file sizes, bundle report, gating viewport perf, soak (2026-11-10)

- **File sizes.** `scripts/check-file-sizes.mjs` (`pnpm check:size`, also run by `pnpm lint` and the CI lint job) warns past 1,500 lines and fails past 2,500 for `.ts`/`.tsx` under `packages/*/src` and `apps/*/src`. Current offenders sit in `scripts/file-size-allowlist.json` with their line count as a ceiling; a listed file that grows fails, one that shrinks prints a note to lower the ceiling, one under 2,500 prints a note to delist it. On pull requests CI also runs it with `--base origin/<base>`, which fails a new entry or a raised ceiling in the list itself. Lines are counted as `wc -l` does; no comment stripping, so splitting is the only way down.
- **Bundle report.** `apps/web/scripts/bundle-report.mjs` (`pnpm --filter @wren-cad/web bundle-report`) lists every JS file in `dist/` with raw and gzip size and marks the ones `index.html` loads eagerly (same definition as `.size-limit.mjs`) as initial and the rest as lazy. It prints the initial-route headroom against 250 kB, appends Markdown to the job summary and uploads `bundle-report.{md,json}`. The gate remains `size-limit`. A new editor appearing in the initial list stopped lazy-loading.
- **Viewport perf probes gate.** The perf job runs `packages/viewport` probes with `WREN_PERF_ASSERT=1`; every time budget is multiplied by `PERF_FACTOR` (`packages/viewport/e2e/perf-budget.ts`: CI 3, local 1.5, `WREN_PERF_FACTOR` overrides; the same rule as ADR-010's `apps/web/e2e/perf/budgets.ts`). The compare "toggle" probe measures a frame's render CPU, about 20 ms on SwiftShader against the 16 ms real-hardware budget; it now gates at 16 x factor instead of staying informational. Picking gained two assertions (repeat picks <= 2 ms x factor, orbit render CPU with picking <= 8 ms x factor).
- **"Execution context was destroyed".** Not reproducible with a warm or a cold `node_modules/.vite` locally, so the cause is inferred: the dev-server harness re-optimises dependencies it discovers late and reloads the page, which kills an in-flight `page.evaluate`. The perf job therefore serves the harness's production build (`WREN_VIEWPORT_PREVIEW=1`: `vite build && vite preview`), which has no optimiser and no HMR. If it still appears on CI, the next suspect is a renderer crash from memory pressure at 1M triangles.
- **Soak.** `apps/web/e2e/soak.spec.ts`, Playwright project `soak`, skipped without `WREN_SOAK=1`, excluded from the other projects, run nightly and on demand by `.github/workflows/soak.yml` (not a job in `ci.yml`, so the nightly run does not repeat the suite). It reads kernel handles and the Wasm heap through `window.__wrenKernel` (`apps/web/src/app/kernel-memory.ts`) and the JS heap and process tree through CDP.
- **Kernel memory guard (app side).** `ModelingApi.memoryStats()` (contracts, ADR-070) feeds the Runtime panel (live handles, Wasm heap, regen cache entries and handles) and `window.__wrenKernel`. The Runtime panel of the desktop shell shows them (polled every 2 s while the panel is open, never otherwise). Tablet and phone shells have no Runtime panel yet.

- **Amendment (2026-11-11): the iPad tutorial E2E.** CI run #55 failed the touch-only bracket tutorial when its 300 s test timeout ran out, at about the same point on both attempts. Locally the test passes in about 250 s under load, including with 4× and 10× CPU throttling, and passes on both sides of the ADR-077 change. The 300 s figure is PLAN M2's human acceptance target on a real iPad, not a budget for an emulated touch run on a 2-vCPU software-rendered runner. Its assertion and timeout now scale by `PERF_FACTOR` like every other time budget, and the run time stays in the log. The real-device target is still checked by the device checklist.

## ADR-072 — Large-class splits: plain functions on an explicit context, delegates on the class (H1, 2026-11-10)

How H1 split `viewport.ts` (3,860 → 628 lines, 15 modules), `workbench.ts` (3,540 → 1,481 after later work, 13 modules) and the regen engine (ADR-070). The goal was to keep each public surface byte-for-byte the same while moving code out of the class.

- **Method shape.** Each moved method became an exported function whose first parameter is the instance or an explicit context: `fn(vp: ViewportImpl, …)` and `fn(wb: Workbench, …)`. The class keeps a one-line delegate with the same signature. Void methods call through, and async methods return the promise without becoming `async`, so microtask order is unchanged.
- **Visibility.** Fields and helpers the modules need lost `private`. The classes are wider internally, but the exported interfaces (`ViewportEngine`, the `Workbench` surface the app uses) did not change. Modules import the class as a type only, so there are no runtime import cycles.
- **Verification.** Moves were done by script and checked by diffing the moved bodies against the originals after normalising whitespace and the `this.` → context rewrite. No test expectation changed.
- **Size limits.** The file-size guardrail (ADR-071) now has an empty allow-list. No source file is over 2,500 lines. The ones over the 1,500 soft limit are `sketch/src/model.ts`, `sketch-session.ts`, `sync/controller.ts` and `git.ts` (`FeatureTree.tsx` is 1,237 lines after the folder and menu splits, under the limit), and they are the next candidates when they are next changed substantially.
- **Rejected alternatives.** Mixins and multiple inheritance were rejected because they hide where a method lives. A full rewrite into services was rejected because it is not behaviour-preserving, which H1 required.

## ADR-073 — Section view: an always-visible exit chip, a tiltable plane and its manipulator (2026-11-10)

Owner: "hard to turn off, and section doesn't let you rotate the cut plane at all." The root cause of the first was that `closeSection()` only hid the panel, so the cut stayed on with no control.

- **Chip, not a mode.** `SectionChip` (packages/ui) shows whenever `section.enabled`: Section, Flip, Edit, Exit section; 44 px targets on touch tiers, full labels, wraps rather than truncates on a narrow phone. It is a `<fieldset>`, not a dialog. It sits bottom-centre above the command bar or sheet (`--chrome-bottom`), and above the prompt chip, toast or sketch toolbar when one is up, so it never covers the view cube (top right), the top bar or the Library button (top left). Closing the panel (Edit again, or Esc) leaves it. `exitSection()` is the single exit path: enabled false, panel closed. Every way of turning the section off (`setSection({ enabled: false })`, which the panel switch and Exit use) also resets both tilts, so a new section starts level and nothing stays tilted behind the scenes.
- **Esc chain.** `cancel()` ends the section last, after a selection, the panel, the library, project and welcome overlays (and never in sketch mode), so Esc "exits when nothing else is active". An open panel is one more thing: the first Esc closes it, the second exits.
- **Plane maths** (`apps/web/src/model/section.ts`, pure, unit-tested). Each base plane has a right-handed frame (u, v, n0): X gives (Y, Z), Y gives (Z, X), Z gives (X, Y), and a face gets a deterministic u from the world axis least aligned with its normal. The normal is `Ru(a)·Rv(b)·n0`, i.e. in frame coordinates `(sin b, -cos b sin a, cos b cos a)`. This is invertible in closed form (`b = asin(n.u)`, `a = atan2(-n.v, n.n0)`), which makes "snap to the X/Y/Z planes" exact for any base. Two Euler-style angles cannot both be exact rotations about the plane's *current* in-plane axes: `b` is about the plane's current v axis (the manipulator's second arc), `a` about the fixed base u axis (the first arc). The offset stays "the world coordinate along the base axis" at zero tilt (the existing slider and E2E semantics), and a tilted plane moves along its normal through the part's bounding-box centre (axes) or the face centroid (faces). The range follows the tilted normal. Caps needed no change: the stencil cap quad is already built from an arbitrary normal.
- **Manipulator without a contract change.** `HandleSpec` only has `arrow`. The offset arrow is an `arrow` handle along the (flip-aware) normal. Each rotation arc is a dashed polyline `Marker` plus a short tangent `arrow` handle on it as the grab target, so hit areas are the handle ones (22 px tolerance on touch plus 8 px pad) and screen-space sizing comes free. The marker geometry is rebuilt on camera changes (once per frame) from a world-per-pixel estimate, so the arcs stay about 78 px in radius at any zoom. A real arc handle kind (a torus segment with exact arc hit testing) is the proposal below if the tangent grips prove too small or too ambiguous.
- **When it shows.** While the section is enabled (not only with the panel open), except in sketch mode, during push/pull and while picking a face. The owner asked for an easy exit and a rotatable plane, so discoverability beats the small clutter of a 156 px gizmo; the chip's Edit only toggles the numeric panel.
- **Drag.** Same recipe as push/pull: plane, handles and arcs are applied in the pointer handler, React catches up once per frame. An arc drag integrates the pointer's motion along the arc's screen tangent each event, so it follows the circle through any angle, and an end-on arc (under 10 px/rad) is ignored rather than jumping. Snapping: Shift (mouse) or a held second finger (touch) gives 15 degree steps; otherwise within 3 degrees of an X/Y/Z plane (either side) the normal snaps onto it. The second-finger rule is implemented but not covered by an E2E: the viewport may read the second touch as a pinch.
- **Persistence.** None. `SectionUi` (UI state) gains `tiltU` and `tiltV` (radians); a new axis, face or enable restarts level.
- **Probe.** The viewport's touch stats gained `sectionNormal`, `sectionOffset`, `capsDrawn` (bodies whose cap is drawn) and `capColor` (the cap fill, so E2E can count real cap pixels), and the app hooks `sectionGrips()`.
- **Manipulator and tools.** `SectionTool.onUiChange()` runs from the workbench's UI subscription, so the handles go away when push/pull or a sketch starts and return when it ends; camera re-placement also respects `wanted()`.
- **Phone tree.** The 44 px touch rollback bar now has its own 44 px gap in the list flow, where it sits (the bar is no longer drawn over the rows around it). The gap is excluded from the rollback stops, so they do not move while the bar is dragged, and a pointer position is mapped back to the layout without the gap.
- **Contract proposal (not made).** If arcs need to be first-class: `HandleSpec` gains `{ kind: 'arc'; origin: Vec3; axis: Vec3; start: Vec3; sweep: number; radius?: number }` (radius in CSS px, constant while zooming), drawn as a thick arc and hit-tested against the arc; `PickHit` for it stays `{ kind: 'handle', entity: <id> }`.



## ADR-074 — Part configurations: sparse overrides over an implicit Default, resolved before regen (M3.7, 2026-11-10)

Owner decisions D1–D4 are in PLAN §M3.7; the research is `docs/ux-research/reports/Drawings and configurations UX.md` (List 1).

- **Model.** `Part.configurations: Configuration[]` sits over an implicit **Default**, which is the part as stored, with `Part.activeConfigurationId` (absent = Default) and `Part.properties` (Default's part number and description).
  - **What a configuration stores:** only what differs from Default.
    - `params`: paramId → Expr. A configuration's override of a document-level parameter applies only while that part regenerates (D1).
    - `features`: featureId → `{ suppressed?, fields? }`. `fields` maps a JSON pointer inside the feature to a value: any `Expr` field, plus the option fields the document package lists in `CONFIGURABLE_OPTIONS` (D2).
    - `material` (`null` = none), `color` and `properties`.
  - **Identity:** everything is keyed by id, so renames never break merges or consumers.
  - **No derived configurations** (trap T5).
- **Resolution before regen.** The document package's `resolveConfiguration(doc, partId, configurationId?)` returns the effective document: Default plus overrides. Regen, the kernel and the cache need no changes. Cache keys are value-based, so switching between already-built configurations reuses results.
  - Background builds of non-active configurations use `RegenSlot` `config:<id>`, which keeps them in separate cache slots. They serve the rebuild-all status, per-configuration export and mass, and later drawings and assemblies.
  - An override that no longer applies (its feature, parameter or path is gone) makes that configuration's feature "needs attention". It is never silently dropped.
- **Edit scope at the point of edit** (Fusion's rule). The UI decides scope; the commands only express it.
  - Editing an inherited value edits Default with the ordinary commands, so it applies to all configurations that inherit. The UI shows an undoable "Changed in all N configurations" notice.
  - Editing an overridden value, or using the explicit "this configuration only" chip, writes `setConfigurationOverrides`.
  - There is no sticky scope mode (trap T1).
  - New features are never suppressed in other configurations automatically (T3).
- **Commands:**
  - `addConfiguration`, with `from: 'default' | id` (D3: the UI offers Default or Active, defaulting to Active);
  - `renameConfiguration`;
  - `removeConfiguration` (if it was active, Default becomes active);
  - `setActiveConfiguration`;
  - `setConfigurationOverrides`, a batch with one undo entry, used for a table paste;
  - `setPartProperties`.
- **Part number (D4).** When unset, a part number resolves to "<document name>-<configuration name>". Exports name files after it, and collisions warn, never overwrite.
- **Merge.** Structural merge (ADR-0xx M2.5) treats configurations as id-keyed records and each override as a cell. Edits to different cells merge cleanly; the same cell edited on both sides conflicts. A delete on one side against an edit on the other conflicts. Two sides adding the same name keep both ids, and the duplicate name is flagged.
- **Schema.** All additions are optional fields, so `schemaVersion` goes from 2 to 3 with a no-op migration (FILE_FORMAT §7).
- **Two kinds of "no longer applies"** (clarified at merge time):
  1. An override whose **feature or parameter is deleted** is removed together with it. This happens in the same undo entry when deleting in the app, and with a plain-language merge note when a merge deletes it ("Overrides of Fillet 3 in Long were removed with the feature"). The target is gone, so there is nothing left to attend to.
  2. An override whose target still exists but no longer fits (an invalid pointer, a wrong option value, a required expression left empty by a kind change) is **kept** and reported by `resolveConfiguration` as an issue. That configuration's feature shows "needs attention"; it is never silently dropped.

## ADR-075 — `packages/sketch` is `sideEffects: false`: the barrel stays out of the initial route (2026-11-10)

The initial route imports only `Namer` and `constraintLabel` from `@wren-cad/sketch`, but without a `sideEffects` flag Rollup kept every barrel module it could not prove pure. `bspline`, `geometry`, `tools`, `draft`, `curve-ops`, `annotation`, `inference` and `explain` then landed in the entry chunk or a shared `curve-ops` chunk that `index.html` loads eagerly (about 18 kB gzip). Marking the package `"sideEffects": false` lets the bundler drop them: the initial route went from 248.2 to 230.2 kB gzip (headroom 1.8 to 19.8 kB). The sketch modules are pure (no top-level mutation or registration); `./worker` and `./core` are entry points and are unaffected. If a sketch module ever needs an import-time side effect, list it in `sideEffects` instead of removing the flag.

## ADR-076 — The radial menu draws at once; flicks keep a 250 ms window (2026-11-10)

Owner feedback: on desktop, the right-click menu "takes a while to load". There were two causes:

1. ADR-046 held mouse and pen menus back for 250 ms, so a blind flick could run before anything drew.
2. `openRadial` awaited `selectHit`, which waits for the hit's persistent reference to come back from the kernel worker before opening. That round trip is slow while the kernel is regenerating or still booting.

**Decision.**
- **Every source draws at once.** `RadialMenu` keeps `drawDelay`, but it now defaults to 0.
- **Flicks keep a window.** A mouse or pen flick still works for `flickWindow` ms after the menu opens (default 250), drawn or not. Experts lose nothing, and everyone else sees the menu immediately.
- **Edge exception.** When the menu is pushed in from a screen edge, the pointer is no longer at its visible centre. In that case flicks stop once the menu is drawn, so the direction you see is always the direction that selects.
- **No kernel wait.** `openRadial` sets the selection synchronously and opens the menu; the reference resolves in the background, tracked so `idle()` still waits for it. The menu's items depend only on the selection, which is already set.

**Consequences.** Moving the mouse quickly toward an item in the first 250 ms selects it, which is the item the user was heading for. After the window, movement never selects, as before. User customisation of the ring and of the flick window is planned in M3.8.

## ADR-077 — Sketch dimensions: click selects, labels follow their geometry, leaders leave geometry grabbable (2026-11-10)

Owner bug report: after dimensioning a circle, its centre could not be grabbed, the circle seemed to "rotate about the dimension" when moved, and Delete did not remove a dimension. There were three causes:

1. A diameter leader runs through the centre point, and its 12 px transparent hit stroke took the press.
2. A placed label is stored in absolute sketch coordinates (`DimensionConstraint.label`), so when the circle moved, the leader swung round the fixed label.
3. A click on a driving label opened its editor, so Delete edited the field's text.

**Decision.**
- **Hit areas leave geometry free.** `DimensionGeometry.clear` lists points the hit area keeps 10 px clear of (`clipSegment`). For radius and diameter leaders these are the centre, both ends and the arrow tips. The strokes still draw in full.
- **Labels follow their geometry.** After every solve (`commitEdit`) and every drag step, `carryLabels` moves each placed label by the movement of its geometry anchor:
  - radius, diameter and ellipse dimensions follow the curve's centre, so a resize alone doesn't move the label;
  - a length dimension follows the line's midpoint;
  - a two-entity dimension follows the midpoint of its two anchors.
  
  The label change lands in the same undo step. The contract is unchanged: `label` stays absolute sketch mm.
- **Click selects, as in other CAD sketchers.**
  - A click on a label selects the dimension.
  - A click on the selected label, a double-click or Enter edits it.
  - Delete or Backspace (on the label or with it selected) removes it, and so does the Delete chip, shown with the radius/diameter and reference chips when the label is selected or being edited.
  - A label with no selection model (`onSelect` absent, e.g. the UI harness) still edits on a click.

## ADR-078 — Booleans merge the coplanar faces they create; absorbed names resolve as reported aliases (2026-11-10)

Owner: "Faces don't seem to merge properly. On the demo bracket the back face is split to two faces, and shelling even 2mm failed." (ADR-074 and ADR-075 were taken in parallel work; renumber on merge if needed.)

**Root causes.** (1) Only push/pull ran `ShapeUpgrade_UnifySameDomain` (ADR-013). Every other boolean (extrude/revolve/primitive/sweep/loft add, cut and intersect, the `boolean` feature, multi-region tools, pattern and mirror fuses, holes, imports with an op) left a tool face flush with a body face as two faces. The demo bracket had 19 faces: the back, left and right faces were each split at the plate's top (the M1 test bracket: 17 instead of 14). (2) `BRepOffsetAPI_MakeThickSolid`/`BRepOffset_MakeOffset` fails on those seams: before the merge, every bracket shell with an open face failed at 1, 2 and 5 mm, and the closed one at 2 and 5 mm (only closed 1 mm worked). The error was always "The shell is too thick for this body" (`OPERATION_FAILED`; OCCT `BRepOffset_Error 1`, a `Standard_NoSuchObject` "BRep_Tool:: no parameter on edge", or a result no smaller than the body). After the merge, 1 and 2 mm work closed and with the top, bottom or back open. (3) Separately, an open face that runs **tangentially** into a kept face (the plate front between the corner fillets, the sides, the plate top into the bend fillet, the upright front) fails in OCCT at any thickness ("result volume ≥ body"). (4) 5 mm inward cannot exist on the demo bracket: its plate and upright are 8 mm thick, and with the top open the 2 mm chamfer's inward offset meets the inner back wall below the top for t > (T − c)/(1 + √2) = 2.49 mm. 5 mm outward closes the Ø6 holes. These stay errors, now with the right message.

**Decision.**
1. **When unification runs.** After every boolean that goes through `booleanNamed` (packages/kernel `whittle_unify.cpp`), restricted to the seams that operation created: an edge between exactly two faces on the same surface that come from two different inputs (the target body and a tool, or two tools; every input is its own provenance group), or that are pieces of one input face the operation split. Two faces that were already on one input never merge, whether the input is the target or a tool body (an imported body with split faces used as a `boolean` tool or an import-with-op, body copies carrying earlier splits): earlier topology stays stable, and imported splits stay. A merge group never takes a second face of one input, nor faces of two target bodies, even through a face of another input (the seams to them stay). Faces of different result solids never merge (edges shared by two solids are kept, and cut/intersect still give one result per scope body). Vertices that touch no merging face are kept, so collinear edges elsewhere keep their split. `UnifyFaces` + `UnifyEdges`, `SetSafeInputMode(true)`, `KeepShapes` for everything else. A same-surface prefilter (same `Geom_Surface`, or equal plane / cylinder / cone / sphere within 1e-6 mm, 1e-9 rad) skips the call when nothing can merge, which is most booleans. A merge that changes the solid count or the volume (beyond 1e-9 relative), or turns a valid result invalid, is dropped and the seams stay. Push/pull keeps its ADR-013 rules.
2. **Naming rule for merged faces.** The merged face keeps the name of the earliest-created face: one that was on the body before the operation beats one the operation created; among equals, the smaller name in natural order (feature tags are ULIDs, so this is the earlier feature; digit runs compare as numbers, so `inst2(…)` beats `inst10(…)` and `#9` beats `#10`). On the bracket the back face is the plate's `F<plate>:side(…L3)`. Edges merge the same way: the merged edge's name is derived from the surviving face names, as for any edge. **Names never move.** Every sub-shape that survives keeps exactly the name it would have had without the merge: faces take their final pre-merge name (no `#k` renumbering of the pieces that did not merge), edges and vertices get their old name back where the derivation only moved an index, and a name that belonged to another sub-shape before is replaced by a fresh index of its family. So when piece `#0` of a split face merges away, `#1` and `#2` stay `#1` and `#2`. Before this rule they became `#0` and `#1`, and a ref to the old `#0` resolved by exact name to the wrong piece without any report.
3. **Absorbed names are aliases.** Every absorbed face name, and every edge and vertex name that changed because of the merge, stays in the feature's `NamingMap` as an extra entry with the same `kind` and `index` as the surviving sub-shape, after all primary entries. That includes pieces of one face merging back. A sub-shape that several old ones merged into, and that is now alone in its name family, takes the plain name `N`, and `N#0` and `N#1` are its aliases. Ties among pieces go to the smallest index. A face no merge touched keeps a lone `#k`. The first entry per index is the sub-shape's name, which is already how coincident sketch points work.
4. **How absorbed references resolve: a resolved alias with a recorded `via`, never silently.** The regen engine excludes alias entries from candidates. It collects them per walk (`ModelState.merged`, absorbed → survivor, including chains), because only the merging feature's result lists them. Resolution order is now: exact name, then merge alias, then name family, then fingerprint. The survivor is looked up only by its own name or its `#k` family, never by a fingerprint-only match. A current primary name always wins over an alias of the same name. **Conflicting aliases are unresolved.** Each operation derives its pre-merge names from its own inputs, so two features can list the same old name for different sub-shapes. For example, `vertex(P:xmax|P:ymin#0|P:ymin#1)` is the vertex at (10, 0, 2) for one add and the vertex at (10, 0, 5) for a later one. The walk's table keeps every survivor a name was given. A name with two survivors, itself or anywhere along its chain, is `ambiguous` (the survivors are the candidates, so the "Which one?" chooser offers them), the feature needs attention, and no fingerprint guess replaces it. (Before the second review the last writer won.) **Name families need containment.** Opening an old document goes through the name-family rule for every `#k` name the new topology no longer has. Its nearest-centroid pick can cross a notch. For example, a later cut splits the bottom front edge: the old piece `edge(P:ymin#3|P:zmin)` (x ∈ [6, 10]) is nearer `#0` (x ∈ [0, 4]) than `#1` (x ∈ [6, 40], which covers it). That rebound would then be healed into the document for good. So with a distance query (always in the regen engine) the pick must contain the ref's recorded location. A vertex must be at the same point. For an edge or face, the recorded centroid must lie on it, as close as the member's own centroid is, so curved edges and non-convex faces aren't misjudged; a face must also face the same way. So the nearest winner stands if it contains the location, else the one member that does is picked, else the ref is ambiguous. Weak (imported) names keep the fingerprint rule, because their geometry moves with the file. A rebound whose new name fails containment is not reported, so the app never heals onto it. No existing golden changed. A sweep golden (`kernel-client/test/regen/merge-sweep.test.ts`) resolves, after every step, every face, edge and vertex name the pre-ADR kernel gave nine flush-boolean scenarios (merge of `#0`, of `#1`, two merges in one op, a cut floor across two slots, a touching pattern, a merged mirror, and the first one followed by a notch, a slot or a boss): 5,454 names recorded in `fixtures/merge-sweep.pre-adr078.json`. Each must land on an entity that contains the old one, or stay unresolved. None lands elsewhere; without containment the notch case lands one name on the wrong edge. A ref resolved through an alias gets `via: 'merged'` and is reported in `FeatureStatus.merged: [{path, name, into}]`. It is not healed, so the stored name stays, and an edit that un-merges the faces (the upright moved off the back edge) brings the ref back to its own face by exact name. Shell open faces given as several now-merged faces map to the one merged face (one rim). A ref is never re-picked onto an unrelated face: no alias means the old order applies, and unresolved still means "needs attention". **Not reported: refs that resolve by exact name to a surviving face or edge that grew.** A downstream feature on the surviving name now acts on the merged geometry. For example, a fillet on `edge(plateBack|plateLeft)` used to round the 8 mm plate corner and now rounds the full 48 mm back corner. Faces that absorbed a sketch's plane or a shell's open face behave the same way. This is the intended merge, and the name and its history are the same, so it is not flagged; a feature whose result should stay local has to pick the geometry again after the merge.
5. **Shell.** When both joins fail and an inward shell's open face is G1 to a kept neighbour (`BRepLib::ContinuityOfFaces`), the shell is built by booleans: the void is the closed inward offset (which works there) plus, for each planar open face, a prism of its offset image back to the face's plane; the result is the body minus the void. Where the thick solid works this is the same solid. Where it doesn't, the walls along tangent faces end flush at the opening, and the open face's remains and the prism sides are `F…:rim(<open face>)`. Other failures stay errors. "The shell is too thick for this body" is reported only when a much thinner wall (min(t/4, 0.25 mm)) works; otherwise "The shell could not be built for this body", with OCCT's reasons in `detail`.

**Performance** (single-threaded kernel in Node, the same machine and load, old and new builds run back to back; the machine is shared, so ranges over three runs). The upright add that merges three face pairs on the bracket costs 10–12 ms per feature (median of 10 cold regens), against 8–10 ms before: about +2 ms for the seam scan, the unify, the validity and volume checks and the naming before and after. Booleans where nothing can merge pay only the edge scan with the same-surface prefilter. That is not measurable on the 50-feature part (24 hole cuts), where the one-dimension edit of the last feature has a median of 45–52 ms against 40–50 ms before (budget 300 ms, PLAN §10); its cold regen is 645–1005 ms against 748–822 ms. The bracket's full regen (9 features, fine) was 98–118 ms before and 122–170 ms after; the noise is larger than the difference. Kernel size: +9.3 KiB brotli single-threaded (4.54 MiB → 4.55 MiB), +7.2 KiB threaded.

**Changed expectations** (volumes and masses unchanged everywhere):
- kernel `pushpull.golden` "one of two coplanar adjacent top faces pulled": a two-box fuse is now 6 faces, not 10, so the split body comes from an imported IGES box with a split top (`igesBox(…, splitTopAt)`); after the pull it has 8 faces (was 11 from the 10-face body). The wall's name, centroid, normal and area, and the grown neighbours, are unchanged in meaning.
- kernel-client `fixtures/import-naming.golden.json`: re-recorded for the bracket-derived entries only (`bracket*`). The source STEP is the merged bracket: faces 17 → 14, edges 43 → 36, vertices 28 → 24 (bracket-add-moved 25/59/38 → 20/48/32; bracket-cut keeps 18/36/24 with renumbered `#k`). The box entries are byte-identical.
- Face counts that tests now assert: M1 bracket 17 → 14, demo bracket 19 → 16.

**Contract proposals** (lead-owned; not applied): (1) naming.ts: the merge rule and alias entries of items 1–3. (2) `FeatureStatus.merged?: { path: string; name: string; into: string }[]` (kernel-client `RegenFeatureStatus` carries it meanwhile). Wording in packages/kernel-client/README.md, "Kernel gaps and contract notes".

**Dependencies.** None new: `ShapeUpgrade_UnifySameDomain`, `BRepLib::ContinuityOfFaces` and the offset algorithms were already linked.

**Owner decision (2026-11-11): no backwards compatibility.** "We don't need backwards compatibility between old parts and the new kernel change — no one has used this app yet." Documents saved before ADR-078 are not supported and get no migration. Their stored names may resolve, need attention, or (in the cases the sweep doesn't cover) behave in other ways. The containment rule for name-family picks stays, because it is safer for any family pick, including within the new kernel. The pre-ADR sweep (`merge-sweep.test.ts`) stays as a naming regression test. No further work goes into upgrade-path cases.

## ADR-079 — M3.7 in the app: pill placement, background builds, export and ExpressionInput commits (2026-11-10)

- **Pill.** Desktop and tablet always show it (so a part with no configuration can make its first from the pill); the phone shows the chip only when the part has a configuration or the active id is missing, and only switches. The pill, the table panel and its table are separate lazy chunks.
- **Regen.** The workbench regenerates `wb.config.resolved().doc` (memoised per stored document, so its identity is stable for the regen loop). "Current" regen results, heals and the push/pull tool compare against that resolved document; the mesh cache is keyed by the stored document, which is what a reload reads.
- **Background builds.** After the active regen settles, the other configurations (Default included) regenerate one at a time on idle at coarse quality with `slot: config:<id>`. Only a summary (status, message, mass) is kept; the key is `valueKey` of the resolved document without configuration data, so unrelated configuration edits rebuild nothing. The current `kernel-client` accepts only `main` and `version:<id>` slots; until it accepts `config:`, the build falls back once per session to `version:config-<id>`. A missing active configuration is never built or exported.
- **Export of other configurations.** `exportPart` exports the latest `main` regen only, so "export all" runs inside `RegenLoop.exclusive`: regenerate each configuration in `main`, export, then regenerate the live model again (value-cached). Several files are plain downloads (a save dialog per file cannot hold a user gesture); the single-file export keeps the save dialog. A proposal for the kernel: an optional `slot` on `exportPart`.
- **ExpressionInput commits after previews.** It now calls `onCommit` when an edit that was previewed ends, even if the value equals the previewed one. Without it a preview-only edit never ended, so the undo group stayed open and the one-shot scope chip (trap T1) would have stayed on for the next edit.
- **Edit scope.** `planFeatureEdit` diffs the feature as the configuration shows it against the edited one: overridden pointers (or any configurable one with the chip) become overrides, everything else edits Default; Default never receives an override's value, and an override edited back to Default's value is cleared. "Suppress in all configurations" also clears the active configuration's own suppression override.

- **Gate-review amendments.**
  - `kernel-client` now accepts `config:<id>` regen slots with their own LRU budget (8 per part, separate from the 2 version slots of compare and merge preview); the `version:config-*` fallback is gone. A live `main` regen still waits behind a background build already running in the worker (the engine is serial and OCCT calls cannot be cancelled); builds run one at a time at coarse quality, so the wait is one build.
  - "Export all" holds the viewport while it uses `main` for other configurations: picks, `refFor` and measurements are refused with a visible "model is locked" state, because `EntityQuery` is an ordinal mesh index and would otherwise resolve against the wrong configuration. A configuration with resolved issues is skipped and named (the active one is refused on a single export too); a failed regen stops the export with a toast naming it and the files already saved.
  - Previews and sketch solves evaluate against the resolved active configuration. Sketch dimensions are not configurable (D2): editing one changes Default, and the sketch panel says so. A missing active configuration blocks edits (it would otherwise change Default silently); the Params tab clears an override typed back to Default's value.
  - **The golden configuration part is synthetic.** It is a plate, boss and hole built from primitives (`apps/web/e2e/support/config-part.ts`) with closed-form masses, not a §12A reference part checked in FreeCAD. It tests the configuration machinery (resolution, slots, masses per configuration), not modelling capability, and its volumes are exact sums and differences of boxes and a cylinder, so an independent solver would only repeat the formula. Configuring the real reference parts, FreeCAD-checked, is left to the certification-style suite.

## ADR-080 — Parameters you can find and apply: autocomplete, Make parameter, link display, Used by, drag (2026-11-10)

Owner feedback: "how do we apply parameters to actual dimensions? I couldn't find a way to utilize them." Typing a name into a value field worked, but nothing on a desktop said so. Other CAD tools solve it with autocomplete in the dimension box (Fusion), named variables you pick (Onshape) and linked values (SolidWorks).

**Decision.** Four additions to every value field, none of them a dialog (PLAN §9.2):
- **Autocomplete.** `ExpressionInput` offers matching parameters with their evaluated values in an inline listbox. The input is a plain textbox until the list opens, then it is an ARIA combobox (`role=combobox`, `aria-expanded`, `aria-controls`, `aria-activedescendant`). ↑/↓ move and wrap; Enter and Tab accept; Esc closes the list and keeps the edit. The identifier under the caret is replaced, so it works mid-formula. An identifier after a number is a unit (`25mm`, `2 mm`) and is never completed. `fx`, a leading `=` (dropped) and Alt+↓ open the full list. Enter on a name that is already complete commits as before. The role is not permanent because 100+ tests and E2E steps select fields as `textbox`.
- **Make parameter.** The last row of the full list. It opens an inline form (name, the expression it will get, live validation). A bare number takes the field's unit (`12` becomes `12 mm`). Names are checked against existing parameters, units and built-ins (`logic/paramName.ts`; `apps/web` has a test that the lists match the document's `UNITS`, `FUNCTIONS` and `CONSTANTS`). The host does it as one undo step: `Workbench.makeParameter` adds the parameter and sets `joinKey`, so every `apply` until `endMakeParameter` merges into the same history entry and `commit()` is a no-op. A sketch dimension commits through the sketch queue, so `endMakeParameter` waits for it to land.
- **Link display.** A field whose text refers to a parameter gets an `fx` badge, an accent colour and a screen-reader description. A dimension label shows `width = Ø80` (exact name) or an `fx` badge (formula). The accessible name starts with the visible text (WCAG 2.5.3, axe `label-content-name-mismatch`), and the badge is CSS, not text. "Used by N" in the Params tab, from `paramUsage(doc)` (`apps/web/src/app/param-usage.ts`): direct references through `exprFields`, one entry per field, reference dimensions skipped. It is computed in a lazy chunk. An entry selects the feature; a sketch dimension opens the sketch and selects the dimension (`selectParamUse`).
- **Drag.** The Params tab has a link button per parameter. Drag uses pointer events, because HTML5 drag and drop does not fire for touch. `logic/paramDrag.ts` keeps a registry of drop targets (`data-param-drop`), finds the one under the pointer with `elementsFromPoint` (so it works over the HTML overlays on the viewport), and shows a ghost chip. Fields and dimension labels register themselves. A drop commits the name in one undo step. Esc cancels a drag.

**Values come from the host.** The shell builds `ParamLinksContext` from `paramsTable.params` and the app's own `evaluate`, so the list shows exactly what the document evaluates to (including the resolved configuration once `evaluate` takes it). The UI never evaluates parameters itself.

**Bundle.** Measured on the dev branch at the gate-fix merge: 246.79 kB gzip of 250 kB (the feature itself added about 1.1 kB to the initial route; the list, form, fx button, badge and drop registration are one lazy chunk, `ParamAssist`, and `paramUsage` / `selectParamUse` are lazy too).

**Parameter edits redraw an open sketch.** The document stores the last solved geometry, so a parameter change used to leave an open sketch stale until its next solve. `Workbench.applyRefit` (used by `ConfigController.updateParam`, both Default and override edits) applies the parameter edit under a join key, then `SketchSession.refit()` re-solves with the new values (the resolved configuration) and writes the moved geometry and carried labels. The refit joins the parameter edit's undo step, so there is no step of its own and undo restores both. A drag in flight is left alone (its next step solves with the new values anyway), and an unchanged solve writes nothing.

**Contracts.** No change. Proposal for the lead, optional: a `ParamUse` shape in `contracts` if the sync/compare features want to show where a parameter is used.

## ADR-081 — Drawings before MBD, on one shared 3D annotation core (owner, 2026-11-10)

**Context.** The owner asked whether M5 (STEP AP242 MBD/PMI) should come before M4 (drawings). Modern CAD defines annotations once on the 3D model and lets drawings reuse them. Building drawings first risks a drawing-only dimension model that has to be rebuilt for MBD. On the other side:
- Wren's users (makers, small shops, engineers working alone) get parts made from PDF and DXF drawings. Few of the tools those shops use consume semantic PMI.
- M5 is harder to verify: OCCT has gaps with third-party PMI, and acceptance needs the NIST analyzer and third-party CAD.
- M4's acceptance is concrete: 1:1 PDF prints, and DXF opened in LibreCAD in CI.
- Most of what M5 needs is drawing work anyway: tolerance and fit formatting, GD&T frames, text and leader layout, attachment and dangling detection.

**Decision.** Keep M4 before M5, but M4 builds the **shared annotation core** first:
- **Storage.** A part-level, id-keyed `Part.annotations` set replaces `FeatureBase.annotations` (with a migration).
- **Semantics.** Annotations reference model geometry by `EntityRef`. They are optionally bound to a driving dimension (`source`). Drawing views store only per-view placements.
- **Shared code.** Formatting and layout are written once.
- **References.** Unresolved references are "needs attention".
- **Configuration overrides.** Overrides on annotations are id-keyed, which closes the M3.7 gate finding.

M5 then becomes:
- 3D display and editing on annotation planes, with saved views;
- the XCAF semantic plus presentation export, reusing M4's layout code;
- PMI import;
- validation.

**Consequences.**
- The M4 contracts step changes `document.ts` (`Part.annotations`, an annotation `source`, drawing view placements) and needs a schema bump with a migration. The lead owns this.
- M4 is slightly larger. M5 is smaller and less risky.
- Drawings and the STEP export can never disagree about a dimension, because they show the same object.

**Gate fixes (ADR-080 amendment).**
- **Enter never rewrites typed text.** Nothing in the list is highlighted until the user presses an arrow key; Enter and Tab accept only a highlighted entry, and otherwise Enter commits the field as typed (so `2*pi` stays `2*pi` with a parameter `pitch`). Only prefix matches open the list; substring matches may follow but never open it alone.
- **One rule for names after numbers: the engine's.** A name after a number is a unit only if it is a unit (`5 mm`); `2 width` is 2 * width. `paramRefs` (badge, "Used by") follows that, and the test evaluator in the UI harness does too.
- **Used by covers configurations.** Parameter overrides and feature field overrides in `part.configurations` are listed with the configuration's name; choosing one switches to that configuration, then selects the feature.
- A wrong-kind drop on a dimension label opens its editor with the name and the error (`seedDraft`), and the drag reports it as not dropped. The popup measures on open, resize and scroll, not every frame. Tab in the Make parameter form cancels it. IME composition is not treated as Enter or an arrow. `Workbench.makeParameter` refuses unit names. The shell re-evaluates parameter values only when `params` or the host's `version` token changes.

**Refit is Default-only; configurations redraw as display state (ADR-080 amendment 2).** The first refit solved with the resolved configuration and wrote into the stored sketch, so a "This configuration only" edit (or a configuration switch) could leave Default's geometry moved under Default's own dimensions. Now:
- `SketchSession.refit()` runs only for Default-scoped parameter edits (`Workbench.applyRefit`), solves with **Default's** values (`this.wb.doc`), and joins the edit's undo step as before. Configuration-scoped edits (`ConfigController.updateParam` with `scope: 'configuration'`) are a plain apply and never refit.
- An open sketch is drawn from `SketchUi.shown`: the solve for the values in force (the active configuration's), valid only for the exact stored `entities` array it was solved from (`displayFeature`). It is display state: no document write, no undo entry. `onDocChange` compares a key of the resolved dimension values and redraws when it changes (parameter or override edits, configuration switches, undo/redo of them); entering a sketch redraws too. After a Default refit the same redraw shows the active configuration's geometry on top.
- `applyRefit` is serialised: a second parameter commit waits for the first refit, so each edit keeps its own undo step and geometry.
- Also: popups re-place on the host's `wren:reposition` event (sent on camera changes) as well as resize and scroll; Shift+Tab leaves the Make parameter form like Tab; `paramRefs` follows number lexing (`1e3` is not a use of a parameter `e3`).

**Display state stays in step with the stored sketch (ADR-080 amendment 3).** `onDocChange` recomputes `shown` (`redraw()`) whenever the stored entities or constraints changed and no drag is in flight, not only when the dimension values changed, so undo/redo of a move, add or delete in a configuration draws the Big solve instead of stale stored geometry. Drawing inference and snapping read the displayed geometry (`data()` goes through `displayFeature`); picks already use the drawn curves. Known and unchanged: a geometry edit made inside a configuration is solved with that configuration's values and stored in the shared sketch.

## ADR-082 — Cloudflare Pages serves a CI-built `cloudflare-pages` branch, with no build step (2026-11-11)
Hosting roadmap step 3 (PLAN §13), on the owner's domain wren-cad.app. The owner connects Cloudflare Pages through Cloudflare's own Git integration, so GitHub holds no Cloudflare token.

- **Why a deploy branch.** Cloudflare's build servers cannot build the OCCT kernel (Docker/Emscripten, cached as an artefact by `kernel.yml`). The `cloudflare` job in `ci.yml` rebuilds only the web app (`WREN_BASE=/`, reusing the `kernel-dist` artefact) and force-pushes `dist` as one orphan commit to `cloudflare-pages`; Cloudflare serves it with an empty build command. It runs after the same gates as `pages`, on pushes to `main` only, and is the only job with `contents: write`. The GitHub Pages build (`/wren-cad/`) is unchanged.
- **Headers.** `public/_headers` sends the same COOP/COEP/CORP as the service worker: `require-corp`, because Safari has no `credentialless` (ADR-005, sw.ts). Hashed `/assets/*` (kernel included) are immutable; the shell, `sw.js` and the manifest are `no-cache`. Cloudflare joins a header set by several matching rules, so the Cache-Control rules are on disjoint paths. A unit test compares `_headers` to the service worker's values.
- **Routing.** There is no path router. Cloudflare's SPA mode (unknown path gives `index.html`, 200) applies only when `404.html` is absent, so `scripts/cloudflare-dist.mjs` removes it from this build; no `_redirects`.
- **No-op shim.** On an isolated first load the page does not reload (`shouldReloadForIsolation`), and `withIsolationHeaders` returns a response that already has the three policies unchanged (redirected responses are still rebuilt). The service worker stays: offline, precache and the kernel cache are still wanted.
- **Size guard.** The same script fails the job if any file is over 25 MiB, Cloudflare Pages' per-file limit. The threaded kernel is 20.8 MiB today, so there is about 4 MiB of headroom; a kernel that grows past it needs the Wasm split or served from R2.
- **Worker.** `ALLOWED_ORIGINS` gains `https://wren-cad.app` (exact; `www` redirects to the apex and is not an origin). Not deployed by this change.
- **Preview deploys.** Not set up; see docs/DEPLOY.md.
- **Schema ids** keep `jackhale98.github.io/wren-cad/schema/...`: they identify the format, and changing them would be a format change.

- **Amendment (2026-11-11): Workers with static assets, not Pages.** The owner's dashboard labels the Pages Git flow legacy and created a Worker connected with Workers Builds. That Worker served the "Hello world" template, because the branch had no build input and no Wrangler config.
  - The branch layout is now `public/` plus a generated, assets-only `wrangler.jsonc`: no `main`, `assets.directory ./public`, `not_found_handling: single-page-application`, and a pinned past `compatibility_date`.
  - The Worker deploys it with `npx wrangler deploy` and no build command, because CI already built the site with the cached kernel.
  - The Worker name comes from the repository variable `CLOUDFLARE_WORKER_NAME` (default `wren-cad`). It is validated against Cloudflare's name rule, because Workers Builds rejects a config whose name differs from the Worker's.
  - Verified locally with `wrangler deploy --dry-run` (wrangler 4.160): it read 120 asset files.
  - `_headers`, the 25 MiB per-file limit and the SPA fallback carry over unchanged.

## ADR-083 — CI for fast feedback: dev-branch runs, a smoke tier first, eight shards, Firefox and WebKit nightly (owner, 2026-11-11)
The owner's complaint: a 30-minute wait to fail, then another 30 after the fix. The repository is public, so runner minutes are free; the cost to optimise is wall time.

- **Triggers.** `ci.yml` runs on pushes to `main` and `claude/**`, on pull requests and on demand. `pages` and `cloudflare` keep their `main`-only `if:` guards, so dev-branch runs never deploy. `paths-ignore` (`docs/**`, `**/*.md`, `brand/**`) skips docs-only pushes; none is a build input (the app's brand assets are `apps/web/public/brand`, and tests that mention `.md` write their own fixtures). Pull requests are not path-filtered, so a required check cannot hang pending.
- **Concurrency.** A newer push to the same non-main ref cancels the in-progress run; `main` is never cancelled. Known cost: cancelling during a kernel cache miss throws away that build (the cache is saved only on success), so the next push pays the ~20 minutes again.
- **Smoke tier.** Tests tagged `@smoke` in their titles (`--grep @smoke`, chromium and chromium-touch): boot and box, sketch to extrude to reload to export, dimension edit, fillet and needs-attention, push/pull (mouse and touch), undo/redo, configurations switch/save/reload/STEP export, parameter autocomplete, radial menu, touch bubble, SW isolation, installed-PWA chrome. About 3 minutes of tests. `e2e`, `e2e-reference`, `package-e2e` and `perf` need `smoke`, so a broken build fails in minutes and the expensive jobs never start. The deploy jobs list `smoke` too. Tag, do not list: a new smoke test is one word in its title. Keep the tier under 5 minutes; the 80 s STEP bracket acceptance test stays in the shards.
- **Shards.** Chromium goes from 4 to 8 shards (155 tests, 19-20 each, ~10 min plus setup, 25 min limit) with `fail-fast: true`: one red shard cancels the others. Playwright's one CI retry absorbs single flakes. Reference parts stay at 3 shards (10 tests, ~7 min each): not the long pole. The long poles are now the viewport/UI package suites, perf (serial by design) and a kernel cache miss.
- **Firefox and WebKit** move to `soak.yml` (nightly, on demand): same projects, same 3-way sharding, never gating, a per-shard summary and report artefacts. They stay out of the gating runner pool. ADR-005 section 7 still describes why they do not gate.
- **Unchanged.** Kernel cache, size budget, non-gating Lighthouse, perf gate.


### ADR-083 amendment — main only fast-forwards to commits that passed on the dev branch (owner, 2026-11-11)
- **Rule.** A `verified` job in `ci.yml` asks the Actions API, on pushes to `main`, for a completed run of this same workflow with `head_sha == github.sha`, `event == push`, `conclusion == success`, a `claude/**` branch and `head_repository == this repository`, other than the current run. If one exists, `main` skips lint, test, smoke, both e2e jobs, package-e2e, perf and Lighthouse, and runs only kernel (cache hit), build and the two deploys. The run URL goes to the job summary. Fork and pull request runs never count.
- **Fallback.** A direct push to `main`, a failed or cancelled dev run, or any API error gives `verified=false` and the full pipeline runs as before. The deploy `if:` is `!cancelled()` and build succeeded and (verified or all seven gating jobs succeeded), so a failed gating job never deploys.
- **Trade-off.** The dev run tested the commit, but on the dev branch's runners at that time: a merge commit that differs from every tested commit is unverified and runs in full, and a flake-free dev run is trusted even if the base image moved since. The build for deploy is still redone on main with the main-only base path settings. Perf now needs only `build` and package-e2e only `lint`, so both run beside smoke; smoke still gates the chromium and reference shards.

## ADR-084 — Large-part regen: cheap bounds, memoised sub-shape queries, mass properties off the critical path (2026-11-11)

The stress part (packages/test-fixtures/stress-part: 100 features, 409 faces, ABS) took about 175 s CPU for a cold regen and 7 s to edit its last feature (PLAN §10: 300 ms). A V8 profile put ~88 % of it in mass-property integration (`massProperties`: adaptive volume and area integration of a NURBS-converted copy of the body) called where nothing needed a volume. Geometry, naming and every golden stay identical; this changes when and how often things are computed. Checked by a state-by-state A/B of the stress part against the previous engine and kernel (fingerprints, bboxes, mesh positions, face and edge names, statuses, warnings, rebound and merged refs, final mass properties): byte-identical.

- **`bounds(shape)` (façade, new).** `massProperties`' bounding box (`exactBounds`: `BRepBndLib::AddOptimal` without the tolerance gap) and topology counts, with nothing integrated. The bounding-box prefilters of solid features and imports, the through-all depth of copied cuts and `sameSolid` read it (`EngineCore.boundsOf`, cached per handle). Same box, so the prefilters decide exactly as before. Against a kernel build without the entry point the worker falls back to `massProperties` (the entry is optional in `facade.ts`, so an older `dist` still loads).
- **`sameSolid` checks cheap invariants first.** Different face or edge counts (always "changed" before) or a box that moved by more than 1e-6 of its diagonal mean changed; only bodies that agree on all of them are integrated and their volumes compared, as before. The box test is loose on purpose: anything closer falls through to the old volume rule. One edge case does change: a cut with the same counts that shaves less than 1e-9·V off a body but moves its box by more than 1e-6 of the diagonal (a sliver at the box's extreme) used to count as "unchanged" and now counts as changed (the body takes the cut's result and the "does not touch" warning goes). That is the more correct answer; no golden has such a cut.
- **Per-sub-shape memo in the façade.** With the integrations gone, `exactBounds` and `fingerprints` of the growing body were the next cost (440 ms and 250 ms on the final body, every feature). A boolean's result shares most faces and edges (TShapes) with its input, so each face's `AddOptimal` contribution and each face's and edge's fingerprint JSON are memoised per oriented sub-shape (`std::hash<TopoDS_Shape>`, `IsEqual`), computed by the same code from the same sub-shape: byte-identical results (`packages/kernel/test/memo.golden.test.ts` builds a feature chain in a warm and a fresh instance and compares every answer as raw JSON). A face's contribution is `AddOptimal` on a compound holding only that face, which runs exactly that face's loop iteration; `Bnd_Box::Update` is min/max, so the union does not depend on order. Entries hold their TShape; the ones nothing else references are swept after releases and when the memo doubles. Caveat: a face or edge whose area / length is zero falls back to `boxCenter` for its centroid, and `BRepBndLib::Add` uses the triangulation when there is one, so that centroid depends on whether the sub-shape was meshed. The memo keeps the first value computed (before, each new handle recomputed it, so the value could differ by handle with meshing). Only degenerate zero-measure entities are affected; their centroids carry no area or length evidence for resolution anyway. Now 1 ms and 6 ms. Mass properties cannot be memoised this way: OCCT integrates each face about the whole shape's rough barycentre.
- **Fingerprints stay complete.** Fingerprinting only the referenced entities (or lazily) would also have changed `partDiag`'s box, and with it the resolution tolerances. The memo removes the cost and leaves resolution as it was.
- **Mass properties only where asked.** A regen integrates only its final bodies, and only as `RegenRequest.massProperties` says (contract, accepted with this ADR, commit 7f3aebf): omitted = when the part has a material, `true` = always, `false` = never, even with a material. The engine uses `request.massProperties ?? part.material !== undefined`. `ModelingApi.massProperties` goes through the engine: serialised with regens and, for regen-owned handles, served from the same per-handle cache. The app's live regen loop sends `true` only while mass properties are known to be cheap for the part (the last separate fetch took at most 40 ms and the last inline regen stayed within 300 ms; and always with a material when no density resolver is given). Otherwise it sends `false` and fetches them with `massProperties(shape, density)` at the material's density (resolved as the engine does) once nothing else is queued, after the fine pass (`RegenLoopOptions.onMass`, `density`; `whenIdle` waits, so test hooks and E2E still read volumes). The memo is keyed by shape and density, so a density edit (same shapes) never serves the old mass. Configuration builds and compare keep `true`.
- **Pending, never stale.** While the live result has a body without mass properties, `massSummary()` is undefined and `massPending()` true: the part inspector shows "Calculating mass properties…" (`aria-busy`, `MassReadout pending`) and the configurations' mass column "Calculating…", never a partial sum, a zero or the previous geometry's value. A finished fetch settles the revision even if it failed (no mass shown rather than an endless pending state). Compare and measure compute their own values and are unaffected; exports carry no mass. This costs 0.8 kB gzip on the initial route (247.8 of 250 kB).
- **Blocked features.** The 6-17 s each that features after a failure spent were these integrations. Now the 76 features blocked by an early shell failure take about 1 s together, so the walk is unchanged: skipping their planning would drop their `rebound` and `merged` reports and change cause attribution, for little gain.
- **Spare cache sized by the part.** The default `maxSpareResults` is now automatic: at least 128, or three earlier full states of the part (three times the latest regen's entries) when that is more, while the Wasm heap is under 1.5 GiB. With 128, a 100-feature part kept one earlier state, so the second undo of an early edit regenerated 32 features (51 s); now it is a cache hit. A configured value (tablet 4, phone 2) stays a hard bound. `memoryStats().regen.limits.maxSpareResults` reports the effective bound (with the automatic budget, the largest slot's; 128 with no part open).
- **Add-on: `FeatureStatus.grown` (M3.8, contract 2919e00).** Reported only when the resolved body face or edge is a merge survivor in this walk (it absorbed other names per the merge table, ADR-078) and its area / length is more than 1.5× the stored fingerprint's and more than 1 mm² / 1 mm larger; only for refs resolved by exact name or merge alias, never vertices, sketch regions or planes. Growth alone was not enough evidence: widening the demo bracket 80 → 130 mm grew sketch-plane faces 4000 → 6500 mm² and was reported (review N1); a parameter edit is meant to resize faces. Measured from the per-handle fingerprints, which the memo above makes cheap, so referenced sub-shapes only cost a lookup.
  - **Amendment (M3.8 follow-up, gate review N1): only names absorbed after the ref was made count.** "Survivor in this walk" was still too weak: a shell whose open face is the bracket's merged back face, picked after the merge (3840 mm²), reported 3840 → 6240 mm² on an ordinary width edit, and Accept (bound to the rounded size) never stuck. Now a ref is reported only when its survivor absorbed a name it had **not** absorbed when the ref was made, and it grew past the threshold. The baseline is session-local, with no document or contract change: `PartCache.absorbed` maps a ref's identity (kind, name, exact fingerprint) to the set of names its entity had absorbed. `refFor` records it from the latest walk's merge table (now kept in `pc.latest.merged`). Each regen in which the ref resolves without being reported adds to it (union, never removed, so a merge that an edit undoes and redoes is still the one picked). A reported ref keeps its baseline, so the note stays until it is re-picked (the app hides accepted notes). Bounded at 4096 refs, least recently used out.
  - Considered: comparing with the entity's measure in the last regen (a session `lastKnown` size). Rejected, because a parameter edit grows a merged face past 1.5× just as a merge does (3840 → 6240 is 1.63×). The absorbed-name set tells the two apart. A `Fingerprint.absorbed` count stored in the document would also cover reopened documents, but it is a schema change. It is not needed for the reported case, so it is not proposed now.
  - **Limit.** A ref first seen in a session (a reopened document, a version slot) has no baseline. Then any survivor grown past the threshold is reported, as before this amendment. So a document saved after a large parameter edit can show the note once more on reopening. Accept clears it for that size. The ADR-078 fillet case (picked at 8 mm before the upright existed, 48 mm after) is reported both in-session and on reopening. Goldens: `unify.golden.test.ts` (both cases, plus `closePart` for a fresh session), `apps/web/src/samples/bracket.test.ts` (the reviewer's repro on the demo), E2E `m38-ref-notes.spec.ts` (real, unstubbed).
- **Numbers** (Node, single-threaded kernel, CPU ms; before at load ~1 on 4 cores; inline = `massProperties: true`; deferred = `false` with the ABS material, the live loop's path, measured at load ~9.5): cold regen 177 123 → 17 577 inline / 10 415 deferred; edit the last feature 7 186 → 6 485 / **181** (+ 6 451 for the deferred fetch, off the critical path); a mid feature 121 486 → 9 949 / 3 981; the shell wall 173 798 → 13 131 / 7 196; cache hits unchanged (20-60 ms); the second undo of an early edit 51 404 (32 misses) → 21 (all hits).

## ADR-085 — Radial menu customisation: per-context rings, saved beside the keymap (owner, 2026-11-11)

Owner: "it would be good to allow users to customize" the quick access wheel (PLAN M3.8).

**Decision.**
- **Eight contexts**: empty space, face, edge, vertex, body or mixed, feature in the tree, sketch idle, sketch with a selection. Each ring has seven positions plus the fixed Repeat slot. A sketch-region selection keeps its built-in ring (not in the owner's list; cheap to add later).
- **No behaviour change by default.** A context with no stored ring runs today's `modelRadialIds` / `sketchRadialIds`, including the variants (curved face, several faces). The editor shows one representative default per context (for Face: one flat face). A stored ring is one fixed ring for the whole context. Its positions are the existing fill order (NE, E, SE, S, SW, W, NW), so slot N of a stored ring is where today's N-th item sits.
- **Stable positions.** Inapplicable items are disabled (`applies()` in `radial-config.ts`), never removed, and empty slots stay empty. The feature context falls back to a customised Empty space ring.
- **Registry only.** Ids are the tool ids, the bubble actions (`cut`, view and history) and `sketch:*` in sketch contexts. Anything else is dropped.
- **Persistence.** `wren.radial` in localStorage, per device, written only when something differs from the defaults. `version: 1`; version 0 (plain id lists with no gaps) migrates; newer versions are ignored and reported. Unknown ids, duplicates and surplus entries are dropped, and the unknown ids are listed in the editor. It is a separate key from `wren.keymap`, because the keymap's shape is command id to bindings, but it is read, reset, exported and imported with the same pattern. There is no app-wide settings export yet; the editor has its own Export and Import (JSON).
- **Flicks.** `flickWindow` 0 to 400 ms (default 250; 0 = off) and "Draw after a delay" (default off) map to `RadialMenu`'s `flickWindow` and `drawDelay` (= the window).
- **Editor.** A settings section (lazy chunk, no dialog): HTML drag and drop for pointers, "choose a slot, then a command" for keyboard and touch, a live region for the status. The ring is drawn as an ellipse so seven 44 px pills fit a 390 px panel.
- **Cost.** Everything new lives in lazy chunks (the layer, the settings panel); the initial route gains only a palette entry and a type widening.

## ADR-086 — Phone overlays get one home and a framed view; references that changed meaning get a quiet note (2026-11-11)

Owner screenshot: after "section by face" on a phone, the selection bubble, a floating section chip and the sheet's Section tab all stayed up, the view cube sat on the kernel pill and the model was mostly hidden. PLAN M3.8 items "Phone overlays stay out of the way" and "Show references that changed meaning".

**Overlays**
- **Bubble.** `ui.bubbleDismissed` holds the selection key whose bubble an action closed. The bubble shows again only for a different selection (the key is released when the selection changes, so reselecting the same face works). Its obstacle list now includes the view cube, the Library button and the bottom stack; it re-measures after commit, and a squeezed placement that still overlaps something hides it (it is the lowest priority).
- **One bottom stack.** Sketch toolbar or prompt, section chip and toast share one `overlay-stack` column above the sheet (`flex-col-reverse`), replacing three hand-tuned bottom offsets. They cannot intersect by construction.
- **One home.** Phone, sheet open on Section: the section chip hides; on Measure: the prompt chip hides. The tab already has the switch, Flip, the offset and the instruction. Collapsed, the chip shows.
- **Framing.** `ViewportEngine.setFrameInsets({top,right,bottom,left})` (packages/viewport) sizes and centres fits in the free canvas area (`fitInsetFrame`: the sphere fits the free width and height, the target shifts along the camera's right/up axes) and moves the view cube below the top inset. It does not move the camera. `apps/web/src/app/framing.ts` measures the insets from the top bar, the sheet height (`ShellProps.onSheetHeight`) and the bottom stack, then re-fits when a section or measure starts and when the sheet height changes. Phone only; tablet and desktop keep their fits. Because the contract `Viewport` does not declare it yet, the app reaches it through a local type; **proposed contract change:** add `setFrameInsets(insets: {top:number;right:number;bottom:number;left:number}): void` to `TouchViewport`.
- **Unit never truncated.** The section offset field is 12 rem wide (`w-48`); the slider gives way.
- Cost: collapsing or opening the sheet now re-fits the camera on a phone (keeps the view direction, resets zoom and pan).

**Reference notes**
- The UI reads `FeatureStatus.merged` and `.grown` (contract 2919e00). Tree row: a muted line "Uses a merged face or edge" / "Check this reference" (state `ok` only; an attention state wins). Inspector: a `RefNotes` list with the old and new size for grown refs, **Accept** and **Re-pick**.
- **Where Accept lives.** `localStorage` on this device, per document id, keyed by feature, kind, path and name, bound to the value it acknowledged (the surviving name, or the size rounded to 0.1). It clears again when that value changes. It is not in the document, so it does not sync and is not undoable. **Proposed contract change** for a synced version: `Feature.acknowledged?: { path: string; name: string; value: string }[]`, written by an undoable command; the app's `refAcks.apply` would read it instead of storage. Not done here because contracts are lead-owned.
- Re-pick reuses `wb.repick(featureId, path)`; nothing is re-picked silently and the regen is never blocked.
- kernel-client produces `grown` (ADR-084 add-on and amendment). The E2E covers it twice. The real kernel runs on the demo bracket: a fillet edge picked before the upright existed is flagged, Accept clears it, and a width edit flags nothing. The `stubRefNotes` test hook, an overlay applied wherever statuses are read, still drives the UI states the demo can't reach (a note that grows again, a merged edge).

- **Lead decisions (2026-11-11).**
  - **Accepted:** `TouchViewport.setFrameInsets?(insets: Partial<FrameInsets>)` and `FrameInsets` are in the contracts. The app no longer uses a local widening type.
  - **Declined for now:** a synced `Feature.acknowledged` field. Accepting a reference note stays per device (`localStorage`, per document and reference). A note that comes back on another device is harmless, and it is not worth a schema bump yet. Revisit if notes become common, for example once imported parts merge faces.

- **Amendment (owner, 2026-11-11): the sheet moves the view, it does not re-frame it.** The cost noted above (collapsing or opening the sheet reset zoom and pan) is gone. `setFrameInsets` now trucks the camera when the insets change after bodies exist: the camera and target move along the camera's right/up axes (`insetPan`, packages/viewport `views.ts`) by the shift of the free area's centre, so what the user was looking at stays at the centre of the uncovered area. Distance (zoom) and orientation are untouched; it is idempotent for equal insets and snaps (no tween, because the sheet is animating itself and repeated height reports must not lose partial moves; this also makes it reduced-motion safe). `framing.ts` `onSheetHeight` only calls `setFrameInsets`; no `fitAll`. A full re-frame happens only when a mode (section, measure) starts (`reframeSoon`). Contract unchanged (`setFrameInsets` keeps its signature; the behaviour is internal to the viewport). The phone visual-baseline E2E now waits for the sheet to settle itself, since the camera re-fit no longer gives it time.

## ADR-087 — Sketch input: implied constraints by click role, a right click finishes, two-point splines (M3.8, 2026-11-11)

Owner feedback: "putting a point over an existing visible point [should add] the coincident constraint", "no way to finish … one spline line with two points", "maybe a right click should finish the current tool".

**Decision.**
- **What is shown is what is committed.** `move()` (apps/web `sketch/draw.ts`) gives each click a role from the tool and how many clicks are placed (`nextRole`):
  - `point`: a corner, centre, end or pole. Every point snap is kept.
  - `curve`: the new curve passes through it without a point of its own (a circle's rim, the three points of a 3-point circle, a 3-point arc's middle, an ellipse's axis end). Only a snap onto an existing point is kept, as `pointOn(existing, curve)`.
  - `free`: a size or direction (a slot's width, a 3-point rectangle's depth, an ellipse's second radius, an elliptic arc's axis and ends). No snap at all.
  - A centre arc's end is projected onto its circle. It takes only a snap onto an existing point, or the origin, that lies on that circle within the snap tolerance. That point is reused (the match tolerance is `Anchor.near`). Reference parts rp03 and rp06 draw their arcs this way and need the binding to be fully defined (dev CI run 42976110170).
  
  `glyphs` lists exactly what the click commits. `bindAnchors` applies it to any tool fragment, and a per-tool test checks shown == committed (`sketch/implied.test.ts`).
- **Reuse, not coincident.** A `point` click on an existing point makes the fragment use that point (`reusePoints` in packages/sketch): no duplicate point, no `coincident`. Fragment points are matched by position, visible ones first, so construction points (a polygon's or centre rectangle's centre, a control spline's inner poles) bind too. They did not before. Pencil open ends reuse the same way. The Point tool on an existing point adds nothing and selects it.
- **Alignment guides commit unless redundant** (lead review). A guide level with another point, or the origin, snaps the cursor. It is committed as `horizontalPoints` / `verticalPoints`, with a solid glyph, unless `AlignmentClasses` says it is already implied. Only then is it drawn as a dashed preview line with no glyph. The same check drops a line's redundant H/V: a line rectangle whose fourth corner snapped level with the start closes with no extra `vertical` (H, V, H, `verticalPoints`).
- **No redundant H/V.** `AlignmentClasses` (packages/sketch `implied.ts`) is a union-find of points that share an x or a y through coincident, horizontal/vertical lines and pairs, axis `pointOn` and `fix`. A line's H/V snap whose two ends are already aligned shows no glyph and is not committed. This replaces the narrower "both ends on one axis" rule.
- **Finish without Esc.** `finishTool`: a spline is committed open with the points so far, a line chain ends where it is, and any other partly placed shape is dropped (it cannot be finished early). `gestureAction` maps a mouse `contextMenu` click to `finish` in sketch mode while a shape is in progress, under every preset and for a quick `rightOrbitRepeat` click too. Otherwise the radial menu opens as before. Right-drag is untouched, because the viewport only reports a click inside its drag threshold.
  - The toggle "Right click finishes the current sketch tool" (Settings → Navigation → Sketching, default on) is stored per device under `wren.sketchInput`. It is not in `NavigationOptions`, which is a contract. The shortcut overlay lists it as a fixed row (`ShortcutOverlay.extras`).
  - Touch shows **Finish** beside Done while a chain or spline is in progress.
  - Enter now also ends a line chain.
- **Two-point splines** were already valid in the tools and the solver (through: a clamped Bézier cubic with chord-direction end tangents and two free handles, 8 DOF; control: degree 1). Both now finish by Enter, a right click and Finish, and they regenerate (E2E).

**Not done.** An elliptic arc's start and end are projected onto the ellipse, so they never bind to a point.

**Contracts.** No change.

### ADR-087 amendment — links between separate shapes are kept, announced and removable (2026-11-23)

Owner report: dragging one shape moved lines of a separate one ("a hexagon that I drew next to a multiline region"). Owner decision: "Having them add constraints is fine as long as it's obvious that it's adding them and that we can easily remove them." A first plan (cross-shape inferences as snap only) was dropped before it landed.

- **Findings.** The solver moves nothing that no constraint links: seeded property test over mixed unlinked shapes (lines, rectangles, arcs, circles, ellipses, a spline), offset stages, and `polish` on shapes slightly off at drag start, all bit-identical (`packages/sketch/test/drag-separate*.test.ts`). The polygon tool stores its own constraints only: a construction centre and circle, six `pointOn` and five `equal`. Its two clicks infer like any `point` click, so a centre or first vertex level with another shape's corner stores `horizontalPoints` / `verticalPoints` to it. That stored link is what moves the other shape (`apps/web/src/sketch/hexagon-drag.test.ts`). The same holds for the lead's rectangle + line-tool scene. Before this change those alignment glyphs were never drawn on the sketch: `SketchLayer` drew no `horizontalPoints` / `verticalPoints` glyphs.
- **Pieces.** `ConnectedPieces` (packages/sketch `pieces.ts`): a piece is the entities joined by shared points, `coincident`, `pointOn`, `tangent` and `midpoint`, transitively. Any other constraint or dimension whose entities lie in two pieces is a *link*. The origin, the axes, `fix`ed geometry, linked (projected) geometry and points coincident with the origin belong to no piece: a relation to them links nothing.
- **Announced.** When a drawing click or a Pencil stroke commits a link, a toast says it in plain words ("Kept level with another shape"; no entity numbers, each kind said once, the highlighted glyphs show where) with **Remove**, which deletes just those constraints in one undo step (`app/sketch-links.ts`). Toasts can now carry one action (app state `Toast.action`, not a contract). Those links show highlighted for the toast's 6 s.
- **Always visible.** A link's glyph is drawn at each shape it links, whatever its kind, labelled "links two shapes" (`linkHosts`, `data-link`).
- **While dragging.** `PieceLinks.carriers` finds the links on the path from the dragged piece to each piece that moved. Their glyphs are highlighted during the drag (`hint` tone + accent ring, `data-carrying`), built once per drag.
- **Removal.** A click, tap, Pencil tap, right click or long press (context menu) on a glyph selects it. A **Remove constraint** chip then shows beside it (44 px on touch), next to Delete / Backspace. On touch and Pencil, a tap that picks no geometry selects the glyph within 22 px (`sketch/glyph-hit.ts`), so the target is 44 px but geometry always wins. A 44 px glyph box covered nearby points (m35-tablet "hold on a circle centre" failed with it). Glyphs take clicks only with no tool active. Link glyphs sit at end points, where a tool's clicks land; m3-sketch-edit "trim" clicked a glyph instead of the line.
- **Touch multi-select** (owner, iPad). With no tool, a touch or Pencil tap adds to the sketch selection. A tap on a selected entity removes it, and a tap on empty space clears it. The mouse is unchanged (click replaces, Shift/Ctrl/Cmd adds), plus click-on-selected deselects (the app-wide rule). Press-and-move still drags without changing the selection (`sketch/select.ts`).
- **Unchanged.** Inference and what is committed (ADR-087 above). Existing documents keep their constraints.

## ADR-088 — Sketch solver calls have a deadline; the edit queue always moves on (2026-11-11)

CI run 42966684008, shard 7: `sketch-touch.spec.ts` "a one-finger drag on empty space orbits…" hung twice in `sketchSettled()` after a Pencil line, Esc and deselecting the tool. Every await in the sketch session's edit queue (`serial`) is a solver call, and that sequence has no drag. So a settle can only hang there if a call to the sketch worker is never answered. Comlink never rejects a call to a worker that died or stopped responding, so the queue, `whenSettled` and the app's `idle()` waited forever. It did not reproduce locally: 22 repeats under load, 10 of them with 4× CPU throttling.

**Decision.**
- **A deadline on every call.** `createSketchSolverClient` gives each call a deadline (`timeoutMs`, default 20 s; a 200-entity solve measured 22–83 ms in Node). Past the deadline, or on the worker's `error` event, all of that worker's unanswered calls reject (`SketchSolverTimeout`). The worker is then terminated and the next call spawns a fresh one; old drag sessions reject.
- **Failures don't stall the queue.**
  - `commitEdit` lands an edit unsolved when its solve fails, so a click is never lost.
  - Redraw and DOF re-solves keep the last display, with no unhandled rejection.
  - `endDrag` keeps what the drag steps applied.
- **A latent drag hang, fixed.** A drag step that rejected left `inFlight` set forever. The release's queued task polled it and blocked every later edit. Drag steps are now one promise that always settles (`try/finally`), and `endDrag` and `whenSettled` await it instead of polling.
- **Diagnosable.** `SketchSession.settleState()` (test hook `sketchSettleState`) names the queued task that is running and for how long. The E2E `settled()` helper fails after 45 s with that state, instead of timing out the whole test silently.
- **Amendment (M3.8 follow-up, review N4/N5).**
  - **The deadline starts once planegcs is loaded.** The worker posts one plain message besides Comlink: `{ wrenSketch: 'ready' }`, or `{ wrenSketch: 'failed', message }` if planegcs can't load (`packages/sketch/src/worker-protocol.ts`; Comlink ignores messages without its `id`). `SketchSolverApi` is unchanged. A call to a loaded worker has the 20 s deadline from the call. A call made while the worker is loading has its deadline start at the ready message. Before, a cold, slow link could take longer than 20 s to download the Wasm, and each restart downloaded it again. A loading worker is never restarted. A call that has waited `loadTimeoutMs` (120 s) for it rejects, and the worker keeps loading for the next call, so the edit queue still moves on. A `failed` message fails the waiting calls at once, and the next call spawns a fresh worker. Custom `createWorker` workers count as ready at once unless `signalsReady` is set.
  - **A release applies the last move.** The drag step loop stopped at `this.drag === d`. A release during a slow solve cleared `this.drag`, so the pending last position was dropped, and the geometry ended where the previous step landed (the flaky "hold on a circle edge then move" under load). `DragSteps` (`apps/web/src/app/drag-steps.ts`) runs the steps, latest position wins. `finish(true)` on a release waits for the step in flight, then applies the pending position before `endDrag`. A cancel or a pinch taking over drops it.

## ADR-089 — Initial-route headroom pass: 249.3 to 234.7 kB gzip (2026-11-11)

The initial route sat at 249.3 of 250 kB (0.7 kB headroom), too tight for M4. Chunks are assigned per module, so a module that one eager caller imports for one small export drags its whole body, and everything it imports, into the entry chunk. Measured with a throwaway Rollup `generateBundle` module-size dump (not committed), then rebuilt after each step. Sizes are `pnpm size` (gzip).

| Change | Initial route (kB) |
| --- | ---: |
| Baseline | 249.33 |
| `packages/document` `"sideEffects": false`, and `codec.ts` split so `archive.ts` (zip read/write, `fromFiles`, `projectCodec`) and with it fflate stay out of the eager chunk (`slugify`, `canonicalJson` stay in `codec.ts`; `canonicalBytes` uses `TextEncoder`) | 242.28 |
| `config-export` imported inside `exportDoc` (already async) | 241.96 |
| Touch shells (`TabletShell`, `PhoneShell`, `BottomSheet`) are lazy chunks; `preloadShell(tier)` runs in `main.tsx` before the first render on phone and tablet, and a loaded shell renders synchronously (no Suspense fallback). Desktop is unchanged | 238.09 |
| `ConfigStatusLabel` moved out of `ConfigurationPill.tsx`, so the pill (already a lazy chunk) is no longer pulled in by the Part inspector | 235.73 |
| `ConfigNotices` lazy (rendered only when there is a notice) | 235.06 |
| `WhichOneChooserLazy` (idle prefetch with the radial chunk) | 234.69 |

Result: 234.7 kB, headroom 15.3 kB. No behaviour change. `sideEffects: false` on document is safe because it has no import-time registration (same rule as ADR-075).

**Time to interactive** (perf project, cold shell on fast 4G, three runs each): before 1262 to 1270 ms, after 1184 to 1196 ms (budget 2250). Warm shell visible 117 to 398 ms before, 189 to 224 ms after (noise). Phones and tablets now fetch one extra chunk before the first render (precached after the first visit); not measured on a throttled phone profile.

**Tried, no gain:** `sideEffects: false` on io, sync and viewport (0 kB).

**Not moved, and why:** `PushPullTool`, `SectionTool` and `MeasureTool` (about 6 kB gzip) are built in the `Workbench` constructor and called synchronously from the pointer path (first interaction), so they need an async facade first. `ConfigController` with config-model and config-commands (about 17 kB) is a `Workbench` member used by the inspector and tree on first paint. `test-hooks.ts` (8.8 kB raw) is read synchronously by E2E (`__wrenApp`). `workbox-window` is on the cross-origin-isolation boot path. motion-dom (11 kB) is what `m` components need. `react-dom` is the floor. These are the candidates if M4 needs more room.

### ADR-084 amendment — the no-overlap rule covers tablet and desktop (2026-11-11)
- The iPad tutorial broke because the inline extrude depth field (anchored at its profile) sat under the picking chip's Cancel button. The rule now holds on every tier: `apps/web/src/ui/obstacles.ts` measures the floating chrome (top bar, rail, sheets, view cube, Library, keypad, the bottom stack), and anchored overlays avoid it. Priority, high to low: shell chrome, bottom stack, inline value fields (extrude depth, push/pull `ValueChip`, new `obstacles` prop), context bubble. The lower one moves (`placeBubble`) or, for the bubble, hides.
- `ExtrudeDepth` moved to its own lazy chunk (initial route 231.9 kB gzip). E2E `m38-tablet-overlays.spec.ts` asserts the depth field is the `elementFromPoint` target and that no overlay boxes intersect.

## ADR-090 — M4 contracts: part-level annotations, flat id-keyed drawings, HLR in a drawing worker; schema v4 (2026-11-11)

Applied from the drawing-engineer's proposal (`docs/proposals/M4-contracts.md`, the rationale, migration and validation rules). New contract files `annotation.ts` (shared core, ADR-081) and `drawing.ts`; changes in `document.ts`, `store.ts`, `modeling.ts`, `sync.ts`. `SCHEMA_VERSION` is 4.

**Decisions (proposal §9):**
1. Annotations live on `Part.annotations`, id-keyed and sorted by id. `origin` records provenance. Drawings store placements, never copies.
2. All of an annotation's geometry is in `refs: EntityRef[]` with a parallel `at: RefPoint[]`: one resolution and one reattach path for every kind.
3. A dimension's value is `source`, else `nominal`, else measured. `AnnotationResolution.value` is absent whenever the state is not `ok`, so a stale number is never shown.
4. Datum references are ids, with an unbound `{ label }` form that needs attention.
5. GD&T and surface finish carry a standard. Illegal symbols are refused or flagged with an explanation, never converted.
6. Configuration overrides of annotations are keyed by annotation id (`Configuration.annotations`). This closes the M3.7 gate finding about list positions.
7. Suppression in a configuration shows as "not in this configuration", not as needs attention.
8. Drawing collections are flat, with `sheetId` / `viewId`. Only `sheets` is ordered.
9. Projected and section views are stored relative to their parent. The side follows the projection, so switching first/third angle needs no edit.
10. The view centre is the projected 3D bounding box.
11. Everything on a sheet is in sheet mm, origin bottom-left, y up. The style is stored in full and the template version is pinned, so app updates never move an existing drawing.
12. A missing configuration id needs attention, never a fallback.
13. ~~The v3 → v4 migration mints no ids. Feature-level `PmiAnnotation`s move to `Part.annotations`. Placeholder drawings (id + name only) are removed with a note.~~ Superseded by the amendment "no migrations before 1.0": files from an earlier schema are refused.
14. HLR runs in a separate drawing worker. `ModelingApi.shapeForDrawing` hands over BREP bytes plus persistent edge and face names. Draft (PolyAlgo) output comes first, then exact.
15. Formatting and layout are one worker-safe module, `@wren-cad/drawing/annotation`, shared with M5.

**Changes while applying:**
- The drawing's hole table is `DrawingHoleTable`, because `HoleTable` is already the standards hole-size table.
- `DrawingDefaults` lives in `drawing.ts`. `RegenRequest.annotations` and `RegenResult.annotations` are plain optional fields; the proposal's `*4` interfaces are folded into the real types.
- New commands not yet implemented return "not available yet" from `compileCommand`. `shapeForDrawing` returns `UNSUPPORTED_FEATURE` until the workstreams land.

**Owner decisions (2026-11-11):**
- **D4, DXF:** in-house writer, no new dependency. R12 CNC-safe profile first, then R2000.
- **D5, font:** Osifont, if its licence checks out upstream. Record it in DEPENDENCIES first. Fallback is Noto Sans (OFL-1.1). GD&T and hole symbols are vector glyphs in both cases.
- **D6:** drawing dimensions are read-only in M4.
- **D7:** PDF/A and PDF layers are deferred. M4 writes vector PDF 1.7 at true scale.
- **D8:** markup is local-first, in `Drawing.markup`.
- **D9, standards:** provisional for now. Goldens built from public and secondary sources are marked "provisional (secondary sources)". The owner buys or borrows ISO 1101 and ASME Y14.5 first, then we re-verify.
- **D10:** an explicit standard and projection choice at the first drawing, remembered in `drawingDefaults`.

**Lead answers to the open questions:**
- **Q1:** composite frames are rejected with a clear message until P2.
- **Q2:** placeholder drawings are removed (no file in the wild has one).
- **Q3:** an unreleased output shows the last release with `*` and "Not released".
- **Q4:** markup goes in its own `drawings/<slug>.markup.json` once markup ships.
- **Q5:** `direction` stays a `Vec3` for now; an additive change later if needed.
- **Q6:** plain arrays for now; packed polylines only if the budget needs them.
- **Q7:** custom title-block templates are P2.

### Amendment (2026-11-11, kernel workstream): the drawing kernel is a second, trimmed Wasm build

**Decision.** HLR runs in the drawing worker on its own build, `wren-drawing{,-st}.{js,wasm}`
(`packages/kernel/drawing/`), not on a second instance of the modeling kernel. It uses the same
toolchain (`@libcascade/toolchain` 3.1.0), the same digest-pinned images and the same flags, and
has two variants like the main kernel. Its façade (`drawing/cpp/wren_drawing.h`) binds six entry
points: `drawingInfo`, `loadShape`, `project`, `configureThreads`, `release` and
`liveHandleCount`. Its amalgamated TU reuses the main kernel's `whittle_core.cpp` (JSON,
`KernelError`, `guarded`, the handle table) unchanged. No OCCT class is bound, so the linker keeps
only what the façade reaches: TKBRep (BREP read), TKHLR, TKMesh (PolyAlgo's tessellation), TKBO and
TKPrim (the section cut) and the geometry toolkits under them. OCCT 8.0.1 has every API PLAN §3
assumed (HLRBRep_Algo, HLRBRep_PolyAlgo, HLRAlgo_Projector, BRepAlgoAPI); nothing had to change.

**Size estimate** (measured before the first CI build, so a projection, not a Wasm measurement).
I built OCCT 8.0.1 at the pinned commit natively. Both façades were linked with every bound entry
point as a root and `--gc-sections`, as embind roots them in the Wasm link. The code kept per
toolkit (x86-64, `-O2`, MB) was:

| | main façade | drawing façade |
|---|---|---|
| TKDESTEP, TKDEIGES, TKXSBase, TKXCAF/TKCAF/TKLCAF/TKCDF, TKDESTL | 9.35 | 0 |
| TKBool, TKFillet, TKOffset | 4.91 | 0 |
| TKGeomBase, TKGeomAlgo, TKTopAlgo, TKBO, TKMath, TKG3d, TKG2d | 13.76 | 12.04 |
| TKShHealing, TKMesh, TKBRep, TKernel, TKPrim, TKService | 3.68 | 2.36 |
| TKHLR | 0 | 0.80 |
| façade | 1.05 | 0.24 |
| **total** | **32.75** | **15.42** (47 %) |

Scaled by the main kernel's Wasm (single-threaded: 21.9 MB raw, 4.56 MiB brotli), the drawing
kernel comes to **about 10 MB raw and 2.1 MiB brotli** per variant. The likely range is 2.0 to
2.7 MiB, because the generated STEP code the drawing build drops compresses better than geometry
code. CI's `size-report.json` replaces this estimate with the measured value.

**Reuse instead (rejected).** A second instance of the main kernel would need no new download: the
browser and service-worker caches already hold the same URL. But it costs:
- every modeling user about 0.15 MiB brotli for HLR code (TKHLR plus the façade, about 3 % of the
  main kernel);
- a main-kernel rebuild in CI (two variants, about 10 min each) for every HLR change;
- twice the compiled code in the drawing worker. On the iPad tier, where the 1 GB peak budget is
  shared with the modeling worker, that matters more than one lazily loaded 2.1 MiB download for
  users who open a drawing. The trimmed build also compiles and instantiates in about half the time.

**Gate.** `drawing/scripts/size-report.mjs` fails above 4 MiB brotli per drawing `.wasm`. Above
that, the separate build would no longer clearly pay for itself against reuse, and the decision
must be revisited.

**Threads.** Both variants are built, and the drawing API picks threaded only under cross-origin
isolation, like the modeling kernel. Its pool is capped at min(4, cores), since the modeling worker
has its own. Only BRepMesh and the section boolean run in parallel; HLRBRep_Algo is sequential.

**CI** (`kernel.yml`). Both builds run in one job and share the images, so a double cache miss
pulls them once. Each has its own `actions/cache` key:
- **main kernel:** its C++ sources only (`src/*.cpp`, `src/*.h`), its scripts, config and
  `package.json`. TypeScript changes no longer rebuild it.
- **drawing kernel:** `drawing/cpp/**`, `drawing/scripts/**`, its config, `src/whittle_core.cpp`,
  `src/whittle_kernel.h` and `package.json`.

Each builds only on its own miss. The job prints and summarises both size reports, and its timeout
is 150 min because of the possible double build. `drawing-kernel-dist` is uploaded beside
`kernel-dist` and downloaded wherever `kernel-dist` is (ci.yml test/build/cloudflare, soak.yml).
HLR timing (`test-fixtures/test/hlr-timing.bench.test.ts`, bracket and stress part, report only)
runs in the kernel job whenever the drawing kernel was rebuilt, and nightly in soak.yml.

**How the façade works** (details in `packages/kernel/README.md`):
- **Classification.** The view's classes reproduce `HLRBRep_HLRToShape` and
  `HLRBRep_PolyHLRToShape` exactly. Those classes build new 2D edges and drop the link to the input
  edge, so their loops are re-implemented over `HLRBRep_Data`.
- **Names.** Every curve carries its input edge's TopExp index. Edges the outliner split map back
  through `HLRTopoBRep_Data::NewSOldS`, and section views map through the cut's history. Internal
  outlines stay unnamed. A shape whose `edgeNames`/`faceNames` counts do not match its BREP is
  refused at `loadShape`, never mapped by guess.
- **Exact curves.** They are projected from the edges' 3D geometry: lines; circles as `arc` when
  face-on; other conics as `ellipse` (start/end are its parameter); B-splines and Béziers pole by
  pole with flat, clamped knots. A conic seen edge-on becomes exact lines split at its turning
  points. Only offset and intersection curves are sampled (1e-5 of the part). Pieces of one edge
  that HLR split at outline vertices are joined, so a rim seen whole is one curve.
- **Draft.** PolyAlgo on a tessellation at 1/500 of the part, chained into polylines (a two-point
  chain is a line).
- **Sections.** Each cut-line segment not parallel to the viewing direction gets a prism tool (the
  quad from the segment towards the viewer, swept along `along`). Full, offset and half sections are
  then one boolean, with no special cases. `sectionFaces` are the images of the tools' segment
  faces. They have no model counterpart, so they are named `section:<segment>#<k>` (k from left to
  right, then bottom to top in the view): a view-local name, not a persistent one (contract note
  below). `slice` returns only the cut faces' boundaries. Section faces are not clipped by a detail
  circle; renderers clip the hatching.
- **Details.** Curves are clipped to the circle exactly (lines and arcs analytically, ellipses and
  B-splines by root finding and trimming).
- **Bounds and key.** Bounds are the projected 3D box (detail views: the circle). `key` is the
  shape key plus a 64-bit FNV-1a of the canonical request.

**Contract notes for the lead** (not applied; drawing.ts is lead-owned):
1. `ViewProjection.sectionFaces[].face` is documented as a persistent name. Cut faces have none,
   so the façade's `section:<segment>#<k>` is view-local.
2. `Curve2` `ellipse.start/end` are the ellipse's parameter (as in DXF), not polar angles. B-spline
   `knots` are the flat vector (`poles + degree + 1`, clamped). An arc piece may end past 2π
   (start in [0, 2π)). Worth one line each in drawing.ts.
3. `ViewProjectionRequest.smooth: false` drops smooth and sewn edges together.

**Same CI build, main kernel** (coordinator request):
- **(a) Plane normals.** `planeOf` reversed a plane's normal only for reversed faces. A plane with a
  left-handed `gp_Ax3` has the surface normal XDir × YDir = −Direction(). Chamfer faces and mirrored
  copies have such planes, so their fingerprint normals pointed inward, the chamfer-to-face angle
  read 135° instead of 45°, and sketches and holes on those faces took the wrong side. It now
  reverses for `!Position().Direct()` too. The open "mirrored copies report inward normals" bug had
  the same cause. Fingerprints of those faces change, deliberately: there is no compatibility shim.
  Goldens: `test/normals.golden.test.ts` covers all twelve box-edge chamfers (outward, 45° to both
  neighbours) and a mirrored body. Against the previous kernel build it fails exactly as reported.
- **(b) `subShapeGeometry(shape, kind, index)`.** Exact geometry of one sub-shape:
  - plane: origin, outward normal;
  - cylinder and cone: axis, radius, axial extent, `concave`;
  - sphere and torus;
  - line, circle and ellipse: centre, normal, radii and parameter range;
  - vertex: point.

  It is optional in `src/facade.ts` (like `bounds`), so older dists still load, and it is for the
  annotation resolver, which today probes each circle or cylinder ref with about 27 measurements.
  Goldens: `test/subshape-geometry.golden.test.ts`.

### ADR-090 amendment — kernel-client: annotation resolution and `shapeForDrawing` (2026-11-11)

Modeling workstream (packages/kernel-client). Details and numbers are in that package's README, "M4 annotations and drawings".

1. **When resolution runs.** After the walk, against the final state of the regenerated slot, only when `request.annotations ?? part.annotations.length > 0`. The engine reads annotations as the configuration-resolved document carries them, as it does for features. It does not apply `Configuration.annotations` a second time, because a background build's document is already that configuration's. Annotations never reach a feature's definition, values, cache key or walk entry. The old `/annotations/` filters (engine, attribution, `definition`) are gone.
2. **Suppressed, exactly.** The state is `suppressed` when the annotation is suppressed, when its source feature is, or when **every** unresolved ref has the structural cause `suppressed`. This also covers a suppressed datum or applied-to dimension. A dimension between a suppressed boss and the base plate is therefore "not in this configuration", not "needs attention". If any ref is missing for another reason, the state is `needsAttention`. Suppressed resolutions carry only `cause` (no anchors, value or unresolved list).
3. **Causes.** The annotation is a consumer after the last feature (cause.ts rules 1-3). Rule 2 applies only when the same stored ref resolved in the regen right before. A needs-attention resolution is therefore reused from that regen only. Datum letters and annotation ids are not persistent names and get no cause, so a label such as `BB` is never read as a body tag.
4. **Values.** `value` = source ?? nominal ?? measured, and is absent whenever the state is not ok (T1). A valued kind with no value at all (two points with no direction and no source or nominal, non-parallel faces) is `needsAttention` with an `error` that says why. `featureField` paths must be among the feature's `exprFields`. A missing constraint or field is `/source` missing with cause `changed`. A source feature that failed gives `cause: failed`. Radius and diameter sources are converted to the annotation's kind. A hole's value is its diameter; for a tapped hole it is the thread nominal. Ordinates are reported as absolute values.
5. **Hole instances** are the hole's `…:wall` faces in the final bodies, with pattern and mirror copies unwrapped. Split pieces count once, and the originals come first.
6. **Reuse and cost.** Resolutions are memoised per slot and annotation id. The key is the final state's content keys, the merge table, the feature states and keys, the parameters, and the annotation with its datums and applied-to dimension. Geometry probes are memoised per handle. On the stress part, 50 annotations add nothing to an unchanged regen and about 50 ms to the first regen after an edit. Last-feature edit: 191 ms CPU against 145 ms (budget 300 ms). Without annotations the stress benchmark is unchanged.
7. **`shapeForDrawing`.** It writes one BREP of the non-mesh bodies (a compound when there are several) through the existing `exportShapes(…, 'brep')`. No new façade entry is needed. The names are each body's primary names by TopExp index, concatenated, which is the BREP's `MapShapes` order. The round-trip test checks counts and per-index fingerprints. **Change from the proposal wording: `key` is not the app's `valueKey`** (that lives in apps/web and hashes the resolved document, annotations included). It is the hash of the final bodies' (id, content key). Equal `valueKey`s give equal keys; the key also stays equal across annotation-only edits and configurations that build the same geometry. So the drawing worker reloads only when the shape or its names may have changed.
8. **Kernel gap found (not edited here; for the kernel engineer).** `planeOf` ignores left-handed plane frames, so chamfer faces get an inward fingerprint normal and kernel face–face angles are reported as their supplement. Annotations take the sign from the render mesh meanwhile. The fix is one line, but it changes those faces' fingerprints. Also proposed: a minimal `subShapeGeometry(shape, kind, index)` that returns exact line, circle, cylinder, sphere and plane data, to replace about 27 probe measurements per round ref.

### ADR-090 amendment: no migrations before 1.0 (2026-11-11)

Owner decision: nobody uses the app yet, so there is no backwards compatibility. There is no v3 to v4 migration, and the old steps (unversioned, v1, v2, v3) are deleted with their fixtures and tests. `MIGRATIONS` is an empty registry; the framework and the "newer version" refusal stay because they cost nothing. A file whose `schemaVersion` is below `SCHEMA_VERSION` is refused on load with "This file was made by an earlier preview of Wren and can't be opened" and is never converted. Feature-level `PmiAnnotation` handling is gone entirely. The proposal's migration rules (§7) and its fixtures are void. Schema bumps before 1.0 do not migrate; the first bump after 1.0 adds the first step.

### ADR-090 amendment: document workstream choices (2026-11-11)

- **ISO 286 from the ISO 286-1 formulas, provisional (secondary sources).** `iso286.ts` computes IT grades (`i = 0.45 cbrt(D) + 0.001 D`, grade multipliers) and fundamental deviations from their closed formulas; no table is copied (superseded by ADR-107: the standard's own values). Results carry `provisional: true`. The printed tables round some cells by rules that are not published as formulas, so a few cells differ by one step (Ø20 d9 is -64/-116 here against -65/-117 printed; Ø10 H7 is +14 against +15). The goldens say so, and the owner re-verifies when the standards are bought. Letters without a closed formula (`c`, `cd`, `j`, `p`, `r`, and `s` up to 50 mm) are reported as unsupported and the formatter shows the symbol without deviations; nothing is guessed. Sizes above 500 mm are unsupported.
- **GD&T and datum rules are data** in `annotation-rules.ts`: characteristic and modifier refusals per standard, no MMC/LMC on surface controls, form frames take no datum, orientation and runout frames need one, datum letters never use I, O or Q (one to three capitals), unique per part. All marked provisional. The datum-count and MMC rules use the contract's `refsDoNotFit` kind because `AnnotationIssue` has no better one; a dedicated kind is a contract proposal.
- **`DocumentStore.load` returns `notes`** (what loading repaired, from `normalizeDrawings`) as an extra field next to `ApplyResult`, and `MigrateResult` carries `notes`. `ApplyResult` itself is lead-owned and unchanged.
- **Validation: `style` numbers are positive except `hatch.angle`**, which is any finite number (0 and -45 are normal angles). Precisions are integers 0 to 6.
- **`normalizeDrawings` repairs a little more than the proposal lists.** Tables, notes and markup whose sheet is missing move to the first sheet, like views. A markup anchor to a missing placement or view is cleared and the markup stays. Sheet numbers are rounded to 0.001 mm there too, so a text-merged drawing normalises to the same bytes. Notes are structured (`kind`, `drawingId`, `message`).
- **Command rules.** `addAnnotation` refuses an origin drawing that does not exist. `updateDrawing` refuses to change the subject part while the drawing has placements (the placements would be dropped on the next load). `addDrawing` refuses a drawing that `normalizeDrawings` would repair, instead of repairing it silently. `duplicateDrawing` inserts the copy right after its source. `setTitleBlockFields` stores `''` as a deliberate blank and `null` clears the slot; an empty `fields` object is removed. `applyTemplate` checks the version against `LATEST_TEMPLATE_VERSION` in `drawings.ts`, which the drawing package raises when it ships a new layout. `removeSheet` removes the sheet's own views, tables, notes and markup, and the placements, marks and hole tables hanging on those views; a view on another sheet that was derived from a removed view stays and needs attention (missing parent; changed by ADR-106: it goes in the same step). `removeAnnotation` with a drawing-origin annotation does not touch other annotations. `removeViews` clears markup anchors that pointed at removed placements or views.
- **`removeViews { dependents: 'detach' }` only detaches projected and iso children.** A section or detail view cannot be a base view (it would show the whole part, not the cut or the clip), so the command refuses and names it; the user removes it too. A detached child gets its resolved orientation (a standard view name when it is exactly one, else a matrix), its resolved sheet position, and any inherited scale and display baked in. The frame maths (`view-frames.ts`: Z-up, front = n -Y, projected views, iso from a corner of the parent, rotation CCW) is pure and exported; the drawing package should reuse it or replace it by one shared implementation. Section frames are not resolved (they follow the cut line), so a projected view of a section cannot be detached either.
- **Param usage** lists annotation expressions in the Params tab as `kind: 'feature'` entries without a `featureId` (labelled "Part: diameter dimension"), so the UI type did not change.
- **Sheet quantities are rounded to 0.001 mm by the commands** (`roundSheet`): positions, offsets, distances, strokes and style numbers. Part-mm fields (cut points, detail centre and radius, anchored offsets) and unit vectors are left alone.

### ADR-090 amendment: drawing support is a lazily loaded chunk (2026-11-11)

The M4 document work added about 16 kB gzip to the initial route (231.9 to 248.27 kB, budget 250), because the store statically reached the annotation and drawing validators, command compilers, `annotation-rules`, `iso286` and `view-frames`. They now load on demand and the initial route is 235.4 kB.

- **Registry.** `@wren-cad/document` (the core entry) keeps the core command switch, `validateDoc`, the configuration code and `annotation-fields.ts` (kinds, `annotationExprFields`, `ANNOTATION_CONFIGURABLE_OPTIONS`, `describeAnnotation`, which the Params tab and configurations need). Everything else is in `@wren-cad/document/drawing` (`src/drawing.ts`): annotation and drawing validation, both command compilers, `normalizeDrawings`, `annotationIssues` and the rule tables, ISO 286, `view-frames`, `planDuplicateDrawing`. `registerDrawingSupport()` installs the validators and compilers into `drawing-hooks.ts`.
- **Until registered, nothing misapplies.** Annotation and drawing commands fail with "Drawing support has not loaded yet", and `load`, `migrateDoc` and `validateDoc` refuse a document that has annotations, drawings, drawing defaults or annotation overrides, with the same message. A document without them loads as before.
- **App.** `apps/web/src/doc/drawing-support.ts` `ensureDrawingSupport()` is awaited by `createDocLibrary` (so stored documents), by opening a `.wrencad`, and by the sync controller's `openNew`. The workbench also starts it once the screen is ready. The M4 drawing UI must `await ensureDrawingSupport()` before its first annotation or drawing command. `__wrenApp.drawingSupport()` exposes it to E2E.
- **Tests.** The document suite registers the support in `test/setup.ts`; `drawing-support.test.ts` checks the unregistered behaviour on a fresh module copy. `e2e/drawing-support.spec.ts` adds an annotation, saves, reloads and reads it back. Other packages' tests are unchanged; they do not use annotated documents.
- **API change.** The core entry no longer exports the drawing modules; import them from `@wren-cad/document/drawing`.

### ADR-090 amendment: sync workstream, the drawing merge (2026-11-11)

Sync workstream (packages/sync), proposal §5. Code: `merge/tree.ts` (`COLLECTIONS`, `UNORDERED_COLLECTIONS`), `merge/drawing-merge.ts` (the dependent-edit rule and the notes), `merge/drawing-labels.ts`, `merge/drawing-diff.ts`. Tests: `test/drawings.test.ts` (one test per row of the §5 table) and `test/drawings-fuzz.test.ts`.

- **Collections.** The old feature-level `annotations` path is gone. `Part.annotations` and the drawing's `views`, `placements`, `centerMarks`, `tables`, `notes` and `markup` merge by id, are written sorted by id and never give an `order` conflict. `sheets` stays ordered: two different reorders are an `order` conflict.
- **Owners and closures.** The dependent-edit rule is applied to three kinds of owner. An annotation owns its placements in the drawings of its part. A view owns its placements, centre marks, hole tables and the views derived from it, transitively. A sheet owns its views (with their closures), tables and notes; the proposal only lists annotations and views, but `removeSheet` cascades the same way. When one side (D) deletes an owner the other side (K) keeps, the owner's closure is what K has under it that D no longer has.
  - If K changed the owner, or added or edited anything in its closure, the result is one `modifiedDeleted` conflict on the owner. The conflict lists its closure in `StructuralMergeConflict.dependents` (subject, pointer, K's value, and whether it was added, edited or unchanged). `text` reads "kept (1 dependent added: 1 placement)" against "deleted".
  - The closure follows the owner's resolution, so there is one decision and no separate conflict per placement. Kept: K's versions come back, including the unchanged placements that D's cascade removed. Deleted: they go. An owner inside the closure of another conflicted owner is decided with it, so deleting a view with an edited child is one conflict, on the view.
  - The decision is made before the walk, so the same rule holds when `resolve` re-runs the merge. A result patched by path (after a structured clone) applies `dependents` by pointer.
- **Unchanged closures go with the owner, with a note.** Notes: `placementRemovedWithAnnotation` (one per annotation and drawing) and `placementRemovedWithView` (one per outermost removed view; the summary also counts centre marks, hole tables and derived views). The notes come from comparing the sides with the normalised result, so they also cover what `normalizeDrawings` dropped. The normaliser's own drop notes are therefore not passed on. Its move and anchor notes (`viewMovedToFirstSheet`, `itemMovedToFirstSheet`, `markupAnchorCleared`) are passed on.
- **Annotation overrides are quiet dependents** (ADR-074 kind 1). They belong to the annotation's closure but never make it conflict. Without a conflict they are removed with the annotation, even when K edited them. This avoids a cell-level conflict about an override of something that is gone. The note `overrideRemovedWithAnnotation` (a `ConfigurationNote`) is given both when a dangling group is dropped and when a side's cascade removed groups the other side still had. If the annotation is kept by a conflict, its overrides come back. `Configuration.annotations` merges cell by cell like feature overrides: `annotations/<aid>/suppressed` and `annotations/<aid>/fields/<pointer>` are cells.
- **Markup is append-mostly.** Adds from both sides are kept. A delete against a resolve (only `resolved` became true) is a delete: both close the markup. A delete against a reopen or any other edit is a `modifiedDeleted` conflict. A markup is never a dependent: when its anchor goes, it only loses the anchor.
- **Duplicates.**
  - `duplicatePlacementDropped`: the normaliser keeps the smaller id. The note names the dropped id and `keptId`.
  - `duplicateDatumLabel` and `duplicatePromotion`: both annotations are kept and flagged when no single version already had all of them. A promotion is the same kind with the same `sketchDimension` or `featureField` source. The notes carry the annotation ids, so the panel's "Merge duplicates" can act on them; that command is not part of sync.
- **A drawing keeps a sheet.** If each side removed the sheets the other kept, the merge would leave none, which `validateDoc` refuses. The sheets either side still has are kept (base order, then id), with the note `lastSheetKept`, which is outside `DrawingMergeNoteKind`. A by-path resolution that empties `sheets` keeps the merged sheets.
- **After the walk:** annotations sorted by id, configurations reconciled, last sheets kept, then `normalizeDrawings` (injectable as `StructuralMergerOptions.normalizeDrawings`). `merge` and `resolve` call `registerDrawingSupport()`, so validating a merged document with drawings works without the app having loaded the chunk. The sync package is a lazy chunk itself, so importing `@wren-cad/document/drawing` adds nothing to the initial route.
- **Labels.** The labels use only what the document knows, never the kernel.
  - A dimension shows its nominal or its source expression, with lengths in the document's unit shown bare: "Dimension Ø6", "Dimension depth". A measured-only dimension reads "Diameter dimension".
  - Other annotations: "Datum A", "Position Ø0.1", "Note “…”".
  - Views: "View Front", "Section A–A", "Detail B". A projected view is named by `resolveViewFrame` and `namedViewOf` when it shows exactly one standard view ("View Top"), else "Projected view (top of View Front)".
  - Others: "Sheet 2"; a placement is "Dimension Ø6 in View Front".
  - In a document with more than one drawing, labels add "in <drawing>".
  - **There is no centre-mark subject kind,** so a centre mark is shown as part of its view (`kind: 'view'`, the view's id). Adding a `centerMark` kind is a possible contract change.
- **The drawing compare** (`drawingChanges`, `annotationChanges`) gives a line for each added, removed or changed sheet, view, placement, centre mark, table, note and markup. Annotation lines show value and tolerance changes ("Dimension Ø6: nominal 6 mm → 8 mm"). Layout changes read "moved", a `sheetId` or `viewId` change reads "moved to Sheet 2", and a refs change reads "reattached". Every subject carries `drawingId` and the item id.

### ADR-090 amendment — kernel-client: exact annotation geometry, hole callout anchors, anchor queries (2026-11-11)

Modeling workstream (packages/kernel-client), on the M4 kernel build with `subShapeGeometry` and the `planeOf` fix. Details are in the package README, "M4 annotations and drawings".

1. **Exact geometry.** Cylinders, cones, spheres, lines and circles are read with `subShapeGeometry`: one memoised call per sub-shape and handle, in place of about 27 probe measurements per round ref. Planes still use the fingerprint (its centroid and normal are exact and now outward), so they cost no call. The probes stay only as the fallback when the entry is missing (older dists, engine fakes); a golden checks that both paths give the same anchors and values. The render-mesh sign workaround for plane normals is removed.
   - **Canonical form.** Exact data is converted to the probes' form: line ends and arc ends in `compareKey` order, circle normals and axis directions by `canonicalDir`, an axis' origin at the foot of the world origin. So `at: 'start'` / `'end'` mean the same point on either path and do not depend on how OCCT parametrised the curve.
   - **New with the exact path.** Cone faces are axes (they have no single radius, so never a size). A partial cylinder's rim gets arc ends.
   - **Cost on the stress part, 50 annotations.** A fresh resolution takes 40 `subShapeGeometry` calls and 16 measurements, against 877 measurements before. Last-feature edit, CPU median, interleaved A/B on a loaded 4-core machine:

     | | with annotations | without | added |
     |---|---|---|---|
     | before | 222 to 240 ms | 169 to 200 ms | about +50 ms |
     | after | 192 to 205 ms | 186 to 191 ms | about +10 ms |

     The budget is 300 ms. The bench has a new opt-in group, `WREN_STRESS_ONLY=annotations`.
2. **Size refs on round faces are rims.** A radius or diameter whose ref is a cylindrical face (`at: 'self'`) is now anchored by a circle, not an axis, because the drawing lays out radius and diameter dimensions on circle anchors only. Before this, such model annotations were "not measurable" on the sheet. The rim is chosen as follows:
   - a hole wall's rim is at the hole's entry;
   - any other face's rim is at the far end of its canonical axis, which is a fixed choice between two equal circles, not a reference guess;
   - a partial face such as a fillet takes its arc ends from the one exact boundary arc at that end, and stays a full circle when that rim is in several pieces;
   - `at: 'axis'` and the plain anchor query still give the axis.
3. **Hole callout anchors (ADR-092 proposal 1).** A callout without refs gets `anchors: [rim]`, the first instance's rim at the entry face, with its normal pointing out of the hole. The rim is the counterbore's for a counterbored hole, the countersink's outer rim for a countersunk one, and otherwise the bore's. `measured` stays the bore diameter.
   - **Finding the entry.** It is read from the instance's own faces: a blind hole's `:bottom` or `:tip` is at the far end, and `:cbore.floor` or `:csink` is at the entry. Otherwise the hole's placement face decides, because its outward normal points out of the entry.
   - **Limit.** For a through-hole pattern copy that is mirrored or rotated, when every original is gone, the placement normal may pick the exit rim. That rim is the same circle on the same axis, so a face-on placement is unaffected.
   - **Threads.** A thread callout has no entry face in the model, so its rim is at the canonical far end.
   - With the anchor present, the app's `withHoleAnchors` is a no-op, because it only fills empty `anchors`. `apps/web/src/drawing/hole-anchors.ts` can be deleted.
4. **Anchor queries (ADR-092 proposal 2).** `annotationAnchors(partId, queries, slot = 'main')` is on `ModelingWorkerApi`, which is allowed because the worker API is a subtype of the contract.
   - **Resolution.** It resolves each `{ ref, at?, annotationKind? }` with the annotation rules against the slot's latest final state. The regen keeps its walk context in `PartCache.latest.context` for this, without attachment bytes. The handles in it are that regen's, and they stay live until the slot's next regen.
   - **Read-only.** It never writes the slot: the `lastKnown` and `grown` memories are copies. A golden checks that the next regen is all hits with equal resolutions.
   - **Answers.** An unresolved ref has `anchor: null` and its structural cause (`deleted`, `suppressed`, `failed`); it is never a guess. Merged, grown and rebound refs are reported as in resolutions, with paths `/<i>`.
   - **Batch call.** The planner's `resolveAnchor` is synchronous, so the app gathers the promotion refs (`F<fillet>:fillet(<edge 0>)`, `F<chamfer>:chamfer(<edge 0>)`, `F<revolve>:start` / `:end`), queries them in one call and hands the planner a map lookup.
5. **Contract proposal (not applied; contracts are lead-owned).** In `packages/contracts/src/modeling.ts`:

   ```ts
   /** M4: one anchor request: a ref, its point qualifier and the annotation kind it is for. */
   export interface AnchorQuery {
     ref: EntityRef;
     /** As `Annotation.at[i]`; default `'self'`. */
     at?: RefPoint;
     /**
      * The annotation kind the anchor is for, as in `AnnotationResolution.anchors`: `radius` and
      * `diameter` anchor a cylindrical face by its rim circle, `holeCallout` a hole wall by the
      * callout's entry rim. Omitted: the plain anchor (a cylindrical face is its axis).
      */
     annotationKind?: Annotation['kind'];
   }

   /** The answer to one `AnchorQuery`; `path` fields are `/<index in the query list>`. */
   export interface AnchorAnswer {
     /** Null when the ref did not resolve (`unresolved` says why): never a guessed entity. */
     anchor: AnnotationAnchor | null;
     unresolved?: UnresolvedRef;
     merged?: MergedRef;
     grown?: GrownRef;
     rebound?: { path: string; name: string; fingerprint?: Fingerprint };
   }

   // In ModelingApi:
   /**
    * M4: anchors of arbitrary refs in the latest regen of a part in `slot` (default `'main'`),
    * resolved with the annotation rules; one answer per query, in order. Reads the slot, never
    * changes it. `INVALID_INPUT` when the slot has not been regenerated.
    */
   annotationAnchors(
     partId: Id,
     queries: AnchorQuery[],
     slot?: RegenSlot,
   ): Promise<Result<AnchorAnswer[]>>;
   ```

   It also needs one line on `AnnotationResolution.anchors`: "Parallel to `refs` (null for refs that did not resolve). A hole callout without refs has one entry: the first instance's entry rim."
6. **For the drawing workstream (packages/drawing, not edited here).** A revolve's start and end faces have outward normals at π − θ from each other. The planner's promoted revolve angle should therefore set `measure: 'supplement'`, or its `measured` (π − θ) disagrees with its value θ. A golden here shows that with `measure: 'supplement'` both are θ.
7. **Fix found on the way.** Face outlines (`plane` anchors) chained the first edge in its curve's direction, not the wire's. The bracket's chamfer outline came out as six points out of order; it is now the four-corner loop.

## ADR-091 — M4 drawing package: one display list, in-house PDF and DXF writers, Osifont (2026-11-11)

`packages/drawing` (`@wren-cad/drawing`) is the drawing workstream's row of the M4 proposal (§12).

**Shape of the package.**
- It is DOM-free and Wasm-free. Kernel results (`ViewProjection`, `AnnotationResolution`) arrive as data. Model data arrives as data or injected functions: expression values, ISO 286 deviations, `annotationIssues` and title block data. The package is therefore built and tested against mocks and runs in any worker.
- Entries:
  - `.`: templates, styles, views, placement, import, needs attention, sheets;
  - `/annotation`: the worker-safe core shared with M5;
  - `/svg`, `/pdf`, `/dxf`, `/font`.
- `sideEffects: false`. The app does not import the package yet; the drawing route will load it lazily, so nothing lands on the initial route.
- Sizes (`pnpm --filter @wren-cad/drawing size`, minified / gzip):
  - annotation: 51.5 / 16.1 KB;
  - root: 122.2 / 35.6 KB;
  - svg: 18.2 / 5.8 KB;
  - pdf: 35.9 / 12.7 KB, with fflate;
  - dxf: 30.7 / 9.0 KB;
  - font file: 76.6 KB gzip, fetched only by the drawing route and the PDF export.

**One display list.**
- Every sheet is composed once into a list of primitives (line, polyline, arc, ellipse, spline, fill, text) in sheet mm, origin bottom-left, y up.
- Each primitive carries:
  - a line role (`visible`, `hidden`, `tangent`, `center`, `dimension`, `hatch`, `cuttingPlane`, `cuttingPlaneEnd`, `frame`, `thin`, `text`);
  - its source (view edge, placement, title block slot …);
  - the attention flag.
- SVG, PDF and DXF only translate the list; none of them lays anything out.
- One mapping, `roleStroke`, gives all three their widths and dash patterns:
  - widths from the ISO 128 line groups, ASME 0.6/0.3, and the ISO 5457 frame at 0.7 mm;
  - ISO 128-2 dash patterns in multiples of the line width d: dashed 12d/3d, long-dash dot 24d/3d/0.5d/3d.
- Symbols are never font glyphs. The symbol library draws them as paths in units of h: every GD&T characteristic and modifier, ⌴ ⌵ ↧, datum triangles, surface texture and projection symbols.

**Font (owner D5): Osifont, licence verified upstream.**
- The upstream README (github.com/hikikomori82/osifont) ships `osifont-lgpl3fe.ttf` under "GNU LGPL version 3 with GPL font exception". The font's own name table (ID 0) carries the same statement and the exception text.
- LGPL-3.0 is compatible with Wren's GPL-3.0-or-later. The exception covers documents that embed the font or unaltered portions of it, which is what the PDF writer does.
- A pinned copy (SHA-256 `81880ba0…320b6`, version 0.1.20221020) is self-hosted in `packages/drawing/assets/fonts` with its notice. The licence is in `licenses/LGPL-3.0.txt` and in the third-party notices script. The Noto Sans fallback was not needed.
- Text height is the ISO 3098 nominal height h, the cap height: font size = h · unitsPerEm / capHeight.
- Layout never reads the font file. It uses generated advance widths in `src/font/osifont-metrics.ts`, regenerated by `pnpm metrics` and checked against the TTF in a test.
- Kerning is off in every renderer, so text sits identically everywhere: SVG sets `font-kerning:none`, the PDF places glyphs by advance, and DXF has no kerning.
- Characters the font lacks are replaced before layout: − → -, ′ ″ → ' ".

**PDF 1.7 is written in-house, not with pdf-lib or jsPDF.**

Why:
- The requirements are a glyph-id-preserving subset of a TrueType font, `/ViewerPreferences << /PrintScaling /None /Enforce [/PrintScaling] >>`, exact point coordinates and byte-for-byte reproducible output.
- pdf-lib needs `@pdf-lib/fontkit`, which is large, to embed and subset TrueType, and it writes its own producer metadata. jsPDF embeds whole fonts.
- The writer is about 600 lines with no new dependency. fflate, already in the workspace, compresses the streams.

Decisions:
- **Coordinates.** The MediaBox is the sheet in points. mm → pt happens once, when numbers are written (× 72/25.4, three decimals), with no `cm` matrix. Content-stream coordinates are therefore directly measurable:
  - the 100 mm reference graduation is exactly 283.465 pt;
  - a 100 mm part edge is 283.465 pt at 1:1 and 141.732 pt at 1:2;
  - a 0.35 mm line is `0.992 w`.
- **Fonts.**
  - Type0 / CIDFontType2, Identity-H, `/CIDToGIDMap /Identity`, `/W` from the font's advances, and ToUnicode for copy and search.
  - The subset keeps every glyph id and empties unused glyphs; composites keep their components. GSUB/GPOS/GDEF are dropped, and `name` is kept because it carries the licence.
  - The subset tag and the file `/ID` are hashes of the content. There is no date unless the caller passes one.
- **Curves.** Arcs and ellipses are cubic Béziers of at most 90° each. Splines are flattened to 2 µm; an exact B-spline → Bézier conversion can come later if a reviewer wants it.
- **Scale bar.** It is the ISO 5457 metric reference graduation, 100 mm in 10 mm steps. The template draws it in the left filing margin, centred on the left centring mark and clear of the zone letters, with the sheet scale beside it. ASME sheets get the same graduation (it is not a Y14.1 item), so every export can be checked with a ruler.
- **Deferred.** PDF/A and layers stay deferred (D7).
- **Extra check.** When poppler (`pdfinfo`, `pdftotext`) is installed, a test reads the page size, version and text from the file.

**DXF is written in-house (owner D4).**
- **R12 (AC1009), "CNC-safe".**
  - Sections: HEADER, TABLES (LTYPE, LAYER, STYLE) and ENTITIES only; no handles.
  - Entities: LINE, ARC, CIRCLE, POLYLINE and TEXT.
  - Ellipses and splines are flattened (0.01 mm by default). Fills (arrowheads, datum triangles) become closed polylines. `geometryOnly` drops text.
- **R2000 (AC1015).**
  - Handles, owners and `$HANDSEED`.
  - Tables: VPORT, LTYPE, LAYER, STYLE, VIEW, UCS, APPID, DIMSTYLE and BLOCK_RECORD.
  - Model and paper space blocks; OBJECTS with the root dictionary, ACAD_GROUP and the Model/Layout1 layouts.
  - Header: `$INSUNITS = 4`, `$MEASUREMENT = 1`, `$LTSCALE = 1`, `$LWDISPLAY = 1`.
  - One layer per role with its lineweight. The ISO line types are in absolute mm at the thin width. The text style points at `osifont.ttf`; CAD substitutes its own font when that is absent.
  - Entities: LINE, ARC, CIRCLE, LWPOLYLINE, ELLIPSE, SPLINE (exact, rational when weighted), TEXT, and SOLID for fills.
  - Dimensions are exploded.
  - Hatching is exported as LINEs on the HATCH layer, not as HATCH entities: simpler, CAM-safe and identical in every reader. Revisit if users want editable hatches.
- **Both profiles.**
  - Doubles always carry a decimal point, at most 6 decimals and never an exponent.
  - Ø ° ± are written as `%%c %%d %%p`; other non-ASCII as `\U+XXXX`.
  - Attention items are colour 1.
- **Tests.** Goldens (`test/golden/*.dxf`) plus an audit written in the test. The audit checks:
  - section order and group code pairs;
  - unique hex handles;
  - that every 330/340/350 pointer resolves;
  - that `$HANDSEED` is above every handle;
  - that every referenced layer, line type and text style exists.
- **CI to do.** Python ezdxf and LibreCAD are not available offline here.
  - The ezdxf audit test is in place and skips without `ezdxf`. CI should `pip install ezdxf`.
  - CI should add a headless LibreCAD `dxf2pdf` conversion of both goldens (PLAN M4 accept).
  - QCAD stays best effort.

**Templates (provisional, secondary sources, owner D9).**
- **ISO 5457 v1.**
  - Margins 20/10 mm and a 0.7 mm frame.
  - Grid fields of 50 mm measured from the centring marks, with the end fields taking the rest. This rule reproduces the A0–A4 field counts, 24×16 … 6×4.
  - Numbers run left to right, letters top to bottom, without I and O.
  - Centring marks, and thin corner trim marks.
  - ISO 7200 title block, 180 × 56 mm, with all 21 slots.
- **ASME Y14.1 v1.**
  - Margins of 0.38/0.25 in on A and B, 0.5 in on C–E.
  - Equal zones, numbered right to left from the lower right and lettered bottom to top: A 2×2, B 4×2, C 6×4, D 8×4, E 10×6.
  - Title block 170 × 60 mm. It has no `language` cell; text for that slot is kept and listed as unused.
- **Versions.** The generator registry keeps every version. A version newer than the app is refused with "update Wren"; the sheet then falls back to v1 for display, and the problem is listed.

**Layout conventions.**
- **Linear dimensions.**
  - The measuring direction is made readable first: +x, else +y.
  - The offset is measured along that direction's left normal, from the outermost measured point on that side. A positive offset is therefore above a horizontal dimension and left of a vertical one.
  - A lane's side must match the measuring axis: top/bottom for horizontal, left/right for vertical. A mismatch is flagged.
- **Diameters and radii.** A diameter seen side-on (a cylinder) takes a lane or offset across its silhouettes. Radius and diameter radial layouts need the circle face-on.
- **Sizes.** Stacked deviations and limits are 0.7 h. A frame is 2 h high with a square symbol cell. Per-unit refinements are written on one line; stacking them, as ISO does, comes later.
- **Ordinates** are drawn one by one; the shared `0` label per group is a follow-up.
- **Presets.**
  - The ISO preset uses `.` as the decimal mark. ISO 80000-1 allows both, and the style can change it.
  - DMS angles: `anglePrecision` 0 shows degrees, 1–2 minutes, 3–4 seconds, and above 4 adds decimals of seconds.

**Import planner.**
- Existing annotations are checked by default. Promoted driving dimensions are unchecked, because they carry no tolerance.
- **Sketch dimensions:**
  - h/v distances become `linear` along the sketch's u/v;
  - point–point distances and lengths become `aligned` between the sketch points;
  - radius, diameter and angle keep their kind;
  - offsets are not promotable.
- **Extrude depth:** `linear` between `F:start` and `F:end`, along the profile sketch's normal.
- **Fillet, chamfer, hole and revolve** follow the ADR-090 table.
- **View choice.** For a promotion, the sketch frame decides. Where that is not enough (fillet, chamfer, revolve), the injected anchor resolver decides. Without a resolver the candidate is listed as "no geometry" and never placed on a guess.
- **Lanes** are packed per side, shortest first. Neighbours share a lane when their spans plus 4 h do not overlap. Existing lane placements reserve their whole lane.

**Needs attention.**
- **Severities.**
  - Attention:
    - unresolved refs;
    - value mismatch;
    - illegal for the standard;
    - unbound or duplicate datums;
    - missing configuration or part;
    - end-on geometry;
    - a layout that doesn't fit;
    - missing anchors or attach target.
  - Warning:
    - standard mismatch;
    - duplicate callout;
    - placed twice;
    - a view in another configuration.
  - Info: "not in this configuration".
- Each entry carries the sheet, the grid zone and the upstream `cause`.
- Placement-level kinds the contract does not have (`layoutDoesNotFit`, `anchorsMissing`, `attachTargetMissing`) are package types (`PlacementIssue`).
- **Proposal for the lead:** add them to `AnnotationIssue` if the UI wants one typed list.

**Not done in this step.**
- Automatic centre lines on cylinders seen side-on: `ViewProjection` has no axes. Centre marks on face-on circles are done.
- Ordinate groups.
- Exact B-spline → Bézier conversion in the PDF.
- The ezdxf and LibreCAD CI jobs (done later the same day, see the amendment below).
- Re-verifying every provisional golden against the standards (D9).

### ADR-091 amendment: import planner after the M4 gate (2026-11-11)

- **Stale text.** "The app does not import the package yet" no longer holds: the drawing route (ADR-092) imports it, lazily, so it is still not on the initial route.
- **Lanes keep clear of the sheet** (gate finding 1: the bracket's top-view lanes 4 and 5 lay inside the front view and over the A–A cut line). `src/import/lanes.ts`:
  - A lane dimension occupies a strip along its lane (line, text, flipped arrows, text pushed outside) and its two extension lines from the outline. Neither may cross another view's outline or label, a cutting plane or detail circle, a table, the title block or another planned dimension, and both stay inside the frame. Shapes come from the same display items the sheet draws (`sheetObstacles` in `src/sheet/obstacles.ts`), and the label size from the same label layout.
  - Outlines are grown by a headroom of 10 % first (`headroom`), so a later model edit of that size keeps the lanes clear too: lanes move out with their outline and are never re-laid out (trap T8).
  - Per view, shortest first: the first free lane on the side the geometry is on, else on the opposite side of the same axis (the free side), else, with `moveViews`, the aligned neighbour in the way (child or parent on that axis) is pushed out by what it takes and everything is planned again; a push that would leave the frame or land on something is not made. Otherwise the candidate is `layoutDoesNotFit`: unchecked, no placement, never an overlap.
  - Default leader and radial texts take the first clear option of a fixed list (the default first; radial leaders start from an arc's middle), else `layoutDoesNotFit`.
  - Pushed views are `plan.viewMoves` (the new `DrawingView` and the candidate keys that need it). `importCommands(plan, drawingId, checked)` returns their `updateView`s, then the `placeAnnotations`; the app applies them with one coalescing key, so the import stays one undo step. `importCommand` is unchanged. **Proposal for the lead:** `placeAnnotations.views?: DrawingView[]` would make it one command.
- **Duplicates** (gate finding 2: 20, 60, 80, 31, 11 placed twice). `measureKey` (`src/import/dedupe.ts`): linear, aligned and ordinate dimensions are the same when they measure along the same direction (sign-free) between the same two coordinates; radius and diameter when they have the same kind, radius and axis line. A placed annotation always wins; otherwise the driving (sourced) one, then an existing annotation, then the key order. The others are `reason: 'duplicate'` with `duplicateOf`. A kept candidate is checked when one it replaced was. An existing annotation's tolerance is not carried over to the kept driving one; it stays in the part, unplaced. The bracket's two 8s stay: one is the plate thickness along Z, the other the upright thickness along Y.
- **Anchors from one query** (gate finding 3). `importAnchorQueries(part, sketchFrames)` lists every ref the promotions can use (with the annotation kind); the app asks `ModelingApi.annotationAnchors(partId, queries, slot)` once and passes `anchors: anchorLookup(queries, answers)`. `resolveAnchor` still works when `anchors` is absent.
  - Promotions' views: the sketch frame or feature direction decides (as this ADR says); the anchors give the projected length for the tie-break and the lane span. Without answers, sketch dimensions use the sketch's own stored geometry on its regen frame for lanes and duplicates only.
  - **Extrude depth refs.** Two choices, measuring the same value: `[F:start, F:end]`, and `[the profile sketch's own placement (its \`on\` ref), F:end]` for a one-sided extrude. A new body prefers the first, an add or cut the second (its start face is fused away or cut). With answers, the first choice whose refs all resolve unmerged wins, then one that resolves merged; if none does, the preferred refs stay and the regen shows the honest needs-attention state. Nothing is guessed.
  - **Revolve angles** are promoted with `measure: 'supplement'`: the start and end faces' outward normals are π − θ apart (kernel-client golden).
- **Inputs added (all optional):** `anchors`, `evaluate` (tolerance sizes), `tables` (table sizes), `headroom`, `moveViews`. **Plan added:** `viewMoves`; reasons `duplicate` and `layoutDoesNotFit`; `duplicateOf`.
- **Size** (`pnpm --filter @wren-cad/drawing size`): root entry 146.8 / 42.9 KB min / gzip, from 122.7 / 35.8. It loads with the drawing route only.
- **Tests:** `test/import-bracket.test.ts` builds the demo bracket's three standard views and an A–A section (first and third angle), plans with the kernel's anchors, applies the commands, lays everything out with `buildDrawing`, and checks that no placed item crosses another view's outline or label, a cut line, the title block or the frame; again after a 10 % model resize, and for an import planned on the resized model. Also: the check sees a lane forced into the neighbour, `layoutDoesNotFit` without `moveViews`, the push with it, each bracket measurement once, a second import offering nothing, the driving dimension kept over an existing one, the upright's depth measured from its placement, fillet and chamfer promotions placed, a merged answer skipped, and the revolve's supplement.

### ADR-083 amendment: a verified main push reuses the dev run's kernel (2026-11-11)
- **Problem:** GitHub's cache is scoped by branch, so main cannot restore a kernel cached on a `claude/**` branch. The first main push after any kernel change therefore rebuilt OCCT in Docker, about 45 minutes, before the deploy.
- **Change:** the `verified` job now also outputs the id of the dev run that passed the commit. `kernel.yml` takes it as `from_run`. On a cache miss it downloads that run's `kernel-dist` artefact instead of building.
  - It skips `kernel:test`, because that run already tested the same commit.
  - The cache step's post job saves the downloaded dist to main's cache.
  - With no verified run, the old path runs unchanged.
- (Same day) Browser installs on CI now go through `scripts/ci-install-browsers.sh`. Run #81 lost six browser jobs at once when the runners could not resolve the Ubuntu mirrors. Retries made it worse: in run #83, apt hung on DNS timeouts until the jobs hit their limits. The script now gives `--with-deps` one attempt of at most 4 minutes, then installs the browser alone with a warning. The runner image already has Chromium's libraries; run #83's perf job passed on that path.

### ADR-091 amendment: the DXF interop checks run in CI (2026-11-11, M4 gate blocker)
PLAN §12 M4 Accept wants the DXF checked automatically for validity and for opening in LibreCAD. The goldens were in CI; the other two checks were not (the ezdxf audit skipped itself whenever ezdxf was missing, which on CI was always).
- **Job.** `dxf-interop`, "DXF interop (ezdxf, LibreCAD)", needs `build` and `verified`, runs only when `verified != 'true'` like the other gating jobs, and is in the `pages` and `cloudflare` `needs` and `if` lists. It needs no kernel or build output.
- **ezdxf.** Pinned `ezdxf==1.4.5`, installed into a venv with an `actions/cache` of `~/.cache/pip`. A venv, not `pip --user`, because the test runs `python3 -I`, which ignores the user site. The audit test is still `skipIf` locally, but `WREN_REQUIRE_EZDXF=1` (set in the job) turns a missing ezdxf into a failing test.
- **LibreCAD.** Ubuntu 24.04's apt package (2.2.0.2) has the headless mode, so no AppImage is needed. The working invocation is `xvfb-run -a librecad dxf2pdf -a <file.dxf>`, which needs a display and writes `<file>.pdf` beside the input. `-o` is **not** used: on a single file it printed "DONE" but wrote no file at the path given. The script treats a non-zero exit, a missing or empty PDF and `pdfinfo` reporting fewer than one page as failures. Inputs: both goldens, plus the bracket sheet exported as R12 and R2000 by `test/dxf-export.test.ts` (a no-op without `WREN_DXF_EXPORT_DIR`). Locally: one page each, 11 to 32 KB.
- **Install resilience.** `scripts/ci-install-dxf-tools.sh` installs `librecad xvfb poppler-utils` with two time-boxed (4 minutes) attempts, a 10 s pause between them and a message that names the mirrors, as `ci-install-browsers.sh` does (ADR-083 amendment). A mirror outage fails this one job with a clear infrastructure error. Unlike the browser script there is no fallback, because nothing works without LibreCAD.
- **Local.** `pnpm --filter @wren-cad/drawing dxf:interop` (`packages/drawing/scripts/dxf-interop.sh`) runs the same checks. A missing tool is named with its install hint and its check is skipped; `WREN_REQUIRE_INTEROP=1` (set in CI) makes that a failure.
- **Cost.** About 30 packages from apt (Qt5 and LibreCAD, roughly 100 MB), a minute or two per run. The job is not on the critical path of the other gates.

## ADR-092 — M4 drawing route: a lazy route over the model, a placeholder HLR kernel behind `DrawingKernelApi`, phone is review-only (2026-11-11)

UI workstream for M4 (apps/web `src/drawing`, packages/ui `src/drawing`). The drawing package (ADR-091), the document commands and the regen's annotation resolutions (ADR-090) were already in place. The HLR drawing worker was not, so the route runs against a placeholder.

**Route**
- `DrawingRoute` is a lazy chunk, rendered full-screen over the model when `ui.drawing` is set. The model stays mounted and `inert` underneath, so the regen keeps running (the route reads its resolutions) and focus cannot escape into it. `wb.openDrawing(id | null)` opens it (`null` = a new drawing). The app's own keys are ignored while it is open, except undo, redo, save and open.
- Entry points: ⌘K "New drawing", and a **Drawings** section in the part inspector (desktop, tablet) and in the phone's Parts tab. It lists, opens, renames and deletes (inline confirmation, no dialog) and makes a new one.
- All state shown is rebuilt from the document: `DrawingController` runs `runPipeline` (config data per configuration, then `solveViews`, then projections from the kernel, then `buildDrawing`) whenever the document or the regen changes. Every edit is a document command, so undo, redo, sync and save need nothing new. Drags share a coalescing key and close on release.
- `@wren-cad/ui/drawing` is a separate entry of packages/ui (presentational, like the rest of the package). Nothing from it is in the initial route.

**D10 (explicit standard and projection)**
- The first drawing of a project shows `StandardChoice` inline in the route, not in a dialog. Create stays disabled until a projection is chosen: ISO is preselected as a standard, but the projection is never defaulted from it. `setDrawingDefaults` stores the choice. Later drawings are created at once from it, and the template, sheet (A3 or ANSI B), style and projection follow the standard. The projection can be changed per drawing in the Sheet panel. Changing the family changes sheet and style, so it is a new drawing.

**Initial route: 235.4 kB gzip before, 235.96 after (the budget for this step was 236; the hard limit is 250)**
- A first build with the route wired in measured 244.6 kB. Nothing in it was eager. The cause was chunking. A lazy chunk that statically imports `@wren-cad/document/drawing` makes the bundler split about a dozen modules that the initial chunk shares with it (expressions, configurations, tools, …) into separate small chunks, and gzip of split chunks is worse than gzip of one: +9 kB. The route reads that module as `drawingDocument()` from `doc/drawing-support.ts` (set when `ensureDrawingSupport()` loads it) and never imports it. Direct imports of the core `@wren-cad/document` are fine.
- `resolveHoleSize` moved to its own module `hole-size.ts` (re-exported from the document index and from the drawing chunk; this and its test import are the document package's only changes). Used by the drawing route from the tables' module it would have pulled 0.75 kB gzip into the shared `hole-tables` chunk.
- One rolldown `codeSplitting` group in `vite.config.ts` keeps four small shared modules (`references`, `check`, `annotation-fields`, `hole-tables`) in one chunk (−0.4 kB).
- The route has its own `EmptyState`: importing the shell's dragged the shell's tool definitions into a shared chunk.
- A rule for future lazy routes: run `pnpm --filter @wren-cad/web size` after wiring one in. The cost of a lazy chunk is what it makes the bundler share, not its own size. `pnpm --filter @wren-cad/web bundle-report` lists the initial chunks.
- The Osifont TTF is a hashed asset, fetched by the sheet's `@font-face` and by the PDF export only. The service worker runtime-caches it (`isDrawingFont`, cache `whittle-font-v1`), so a drawing exports to PDF offline.

**The placeholder drawing kernel (not HLR)**
- `src/drawing/placeholder/`: a worker implementing `DrawingKernelApi` over Comlink. `ShapeForDrawing.brep` carries the regen's render meshes in a small binary layout (`WRENPH01`), not BREP. The real worker will refuse that layout and read real bytes. `drawing/kernel.ts` wraps either one with load-once, a projection cache (240 entries) and a reload when the worker evicted a shape.
- What it does: projects the meshes' B-rep edge polylines and the silhouettes of curved faces (tessellation edges whose two triangles face opposite ways). Visibility comes from a software depth buffer (700 px along the longer side, 3×3 neighbourhood, depth bias 0.4 % of the bounding diagonal). Edges are smooth when the dihedral angle is under 8°. Circles are fitted in 3D, and those seen face-on are returned as exact `arc` curves. Sections keep the far half space (stepped cuts take the nearest segment's plane per triangle), cap by the cut loops and return the loops for hatching. Details clip to the circle.
- Known approximations: visibility is ±1 px; silhouettes sit on tessellation facets; ellipses and splines are polylines; `quality: 'exact'` equals `'draft'`; a section does not mend the mesh. The route says so with an "Approximate edges" badge in the top bar. Dimensions are exact: they come from the real regen's `AnnotationResolution`s.
- **Swap**: `createDrawingKernel()` in `drawing/kernel.ts` returns the placeholder. The real worker replaces it there, and `shapeFor` (regen result to `ShapeForDrawing`) becomes `ModelingApi.shapeForDrawing(partId, slot)`. Nothing else depends on how projections are made. Unit tests (`placeholder/kernel.test.ts`) fix the placeholder's behaviour. The E2E asserts view structure and dimension values, not edge counts.

**Views and interaction (PLAN §9.2)**
- Tools: Select (default), Add view (panel), Section, Detail, Dimension, Datum, Tolerance frame, Surface finish, Note, Import. A prompt chip says what to pick and Esc leaves the tool.
- Views: base (the six standard orientations, one tap each), top and side views of a base, isometric, section (drag the cut line across a view; the viewing side and depth are in the inspector) and detail (drag a circle; the scale is the largest ISO series ratio above the parent's that makes it about 55 mm across). **Projected views are dragged out of a selected view** by one of four arrows. The side follows the projection (`sideForDirection`), the view stays on the axis (`aligned`), and a second view on the same side is refused with a message. Switching first and third angle changes the drawing's `projection` only: the stored views are byte-identical (E2E) and the aligned views mirror.
- Moving a view drags it (free) or slides it along its axis (aligned, never closer than 5 mm). The scale is an inline expression field (`1:2`, `2`, `1/4`; `1:2` is read as `1/2`). Label, display, configuration, position and distance are inline fields too, the alternative to dragging (WCAG 2.5.7).
- Configuration: the drawing's (Sheet panel) and each view's (view inspector). A view's own configuration is badged in the list, the header and the inspector. Each configuration is regenerated in its own `config:<id>` slot (as the configuration builds do, ADR-074) and memoised by what the regen reads. A configuration that no longer exists shows as "Missing configuration" and is a needs-attention entry; it never falls back to Default (T13). Limit: annotation expressions are evaluated in the drawing's configuration.
- **Dimension tool** picks named edges on a view. A circle is a diameter (Alt or Shift: radius; an arc is a radius). Two parallel straight edges are a linear dimension along the view's horizontal or vertical (the lane side follows where they were picked, in the next free lane), or their natural separation when they are not axis-aligned. An edge and a circle measure to the centre; two circles along the larger separation. One straight edge picked twice is its length (`aligned`, `start`/`end`). Non-parallel edges and curved edges are refused with the reason, never guessed. The tool creates a part annotation with `origin: drawing` and its placement in one `addAnnotation` with `place` (one undo step), and selects it.
- Datums, frames, surface finishes and notes attach to a picked **edge**, because the sheet cannot pick a face before the real HLR reports faces. The contract's `refs` kinds are not narrowed, so the kernel resolves them. M5 will want faces, and these are one reattach away. A frame defaults to flatness (position with a Ø zone and the first datum on a circle), a finish to Ra 1.6 µm, and datum letters skip I, O and Q. Everything else is edited inline in the annotation inspector: the characteristic (the drawing standard's refusals are disabled with their reason, never converted), zone, Ø, material condition, up to three datums chosen from the part, finish parameters, note text, and a hole callout's lines.
- **Tolerance field**: type it as written (`±0.1`, `+0.2/-0.1`, `H7`, `H7/g6`, `[10]`, `(10)`, `10 10.1/9.95`). `parseTolerance` reads it. The field shows what it understood, or why it could not, commits on Enter or blur and reverts on Esc. Empty clears.
- **Promoted driving dimensions are read-only (D6)**: no stated-value field, the source feature is named, and "change it there". Tolerance and text stay editable, because they belong to the annotation.
- **Dragging an annotation** between lanes: lane layouts follow the pointer's distance from the view outline and may flip to the opposite side of the same axis; offsets move along the dimension line's normal; radial leaders follow angle and distance from their circle; leader text keeps its offset. One undo step per drag ("Move annotation").
- **Import model annotations**: `planImport`, then a checklist (promoted driving dimensions start unchecked, existing ones checked; rows with no suitable view say why), then `importCommand`, which is one `placeAnnotations` step. A second import offers nothing: nothing is placed twice.
- **Title block**: the Title block panel lists every cell of the template with its source (From the model; text; Overrides the model, with the model's value and one tap back). Clicking a cell on the sheet opens an inline editor over it (Enter commits, Esc leaves; typing the model's own text clears the override). Text is stored where it already lives (the sheet's fields, else the drawing's).
- **Needs attention** (aggregation from packages/drawing; the entries of one annotation merge into one row): sheet, grid zone, plain-language message, search, select (which switches sheet), and **Reattach…**, which asks for the new edges in order and applies one `reattachAnnotation`. A resolution that is not `ok` never shows a value (T1). While the model has changed and its regen has not arrived (`pending`: the freshness key of the last regen against the current model, ignoring the drawings), the sheet is kept, its annotations are dimmed and the viewer is `aria-busy`. Export waits.
- **Export**: PDF (vector, true scale), SVG, DXF R12 and R2000, for the current sheet or all of them. The renderers and the font load on the first export. The E2E checks the PDF's MediaBox (A3 landscape: 1190.55 × 841.89 pt) and `PrintScaling None`, the DXF versions (`AC1009`, `AC1015`) and the SVG's size in mm.
- **Hole callouts** come from Hole features (import). The numbers are the feature's, from the ISO/ANSI tables (`resolveHoleSize`) and its expressions, so editing the hole updates every view (E2E: M6 to M8 turns Ø6.6 THRU into Ø9). Workaround: the regen resolves a hole callout's `instances` but gives it no `anchors`, so the leader had nothing to attach to. `hole-anchors.ts` reads the first instance's cylinder from the render mesh (normals perpendicular to the axis, points one radius from it). Remove it when the kernel reports the anchor (proposal 1 below).

**Phone and tablet (PLAN §9.1: phone editing is parameters and simple features)**
- Tablet: the same tools in a horizontal strip over the sheet, a bottom panel with the same tabs, 44 px targets. One finger moves a view or drags an arrow out, two fingers pinch and pan, a double tap fits.
- **Phone is review-only for drawings**: open from the Parts tab, pan, pinch, double-tap to fit, the Views list, the needs-attention list (no Reattach) and Export. There is no toolbar, undo, inspector, import, title block or settings, no new drawing, and the drawings list has no rename or delete. PLAN does not ask for editing drawings on a phone. Revisit if users ask.

**Accessibility**
- The sheet is an `application` group named with its content ("Sheet 1 of …: 3 views, 19 annotations, 2 needing attention"). It has keyboard pan (arrows), zoom (+, −) and fit (0), plus visible zoom buttons. Every drag has an inline alternative. The toolbar is a Radix toolbar (one tab stop). Axe (serious and critical) runs on every panel and state in the E2E and on every gallery state (about 240 baselines: desktop light and dark, phone, and the tablet where touch changes the layout).

**Not done, or approximate**
- Cut lines are two points (offset and half sections need vertex editing: the store and the layout already support more points). A new section is placed freely, not aligned.
- No ordinate groups, bolt circles, centre-line tool, weld symbols (P2), hole table or balloons (M6/P2). Part properties tables are composed, but the UI cannot add one yet. Sheets can be added and exported, but views cannot be moved between sheets in the UI.
- Promoted sketch dimensions measured from `@origin` (the sketch's origin) do not resolve in the kernel, so they show as needs attention, honestly. Neither does an extrude depth whose start face is merged into another body.
- Fillet, chamfer and revolve promotions list as "No geometry to place it on": they need an anchor resolver (a drawing-worker or regen query by `EntityRef`).

**Proposals for the lead**
1. kernel-client: give a hole callout's resolution `anchors` (the first instance's circle), then delete `hole-anchors.ts`.
2. contracts or kernel-client: an anchor-by-`EntityRef` query so import can place fillet, chamfer and revolve dimensions.
3. Drawing worker: when real HLR lands, name the silhouettes of cylinders (faces) so datums and finishes can attach to faces.
4. packages/drawing: `PlacementIssue` kinds in `AnnotationIssue` (already proposed in ADR-091) would remove the route's merge of two entries per annotation.

  - The drawing kernel (ADR-090 amendment) is reused the same way: on its own cache miss the job downloads that run's `drawing-kernel-dist`. A dev run from before the drawing kernel existed has no such artefact, so the first main push after it lands must come from a dev run that built it.

### ADR-092 amendment: the real HLR drawing kernel replaces the placeholder (2026-11-11)

The route now runs the drawing worker of `@wren-cad/kernel/drawing` (ADR-090 amendment). The placeholder (`src/drawing/placeholder/`, the `WRENPH01` mesh layout and its worker) and the "Approximate edges" badge are deleted.

**Wiring**
- `drawing/worker.ts` is a one-line entry (`import '@wren-cad/kernel/drawing/worker'`): Vite cannot take a bare specifier as a `new URL` argument, and the package's worker module exposes Comlink as a side effect of being imported. `createDrawingKernel()` starts it with a literal `new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' })`, so the worker, the two Emscripten glue files and the two `.wasm` files (7.8 and 7.9 MB) are hashed assets of the drawing chunk's graph and load on the drawing route only. The variant is the worker's own choice, as in kernel-client: threaded when `crossOriginIsolated` and `SharedArrayBuffer`, else single. The initial route is 235.95 kB gzip (was 235.96).
- `ConfigDataSource` takes `shapeFor(partId, slot)`, which is `ModelingApi.shapeForDrawing` (now in `ModelingPort`): slot `main` for the active configuration, `config:<id>` for another, asked for **before** that slot is closed. A failed `shapeForDrawing` is a lookup error with the kernel's message. Shape lookups are memoised with the config data (per regen result, or per resolved document).
- **Transfer**: the BREP's bytes are transferred to the drawing worker (`transfer: true`), but a copy of the buffer, not the buffer itself. The worker keeps an LRU of 8 shapes; one it evicted must load again, and the modelling slot it came from may be closed by then (other configurations regenerate in a slot that is closed at once). The route therefore keeps the bytes it was given (small: tens of kB for the bracket) and pays one `slice()` per load. The `INVALID_HANDLE` reload from ADR-092 stays.

**Draft first, exact when idle, exact for export**
- `runPipeline(…, quality)`; every document, drawing or regen change builds at `draft` (PolyAlgo). When a draft build is delivered and nothing changed, the controller schedules an `exact` build (HLRBRep_Algo) after 400 ms; any edit before that cancels it and starts again at draft. While it waits the sheet shows a quiet "Refining edges…" chip (not a live region: it would be announced on every edit).
- `Built.quality` is what is on screen. `buildExport` calls `ensureExact()`, which builds exact now if the current build is not, and refuses (with the kernel's message) when it cannot. If an exact projection fails for a view, the pipeline shows that view's draft, records the problem, and marks the build `draft`, so a draft can never be exported and the refinement does not retry in a loop.
- Seen on the bracket (Chromium, isolated, 3 standard views): draft 77 / 8 / 5 ms (the first includes the tessellation), exact 41 / 3 / 29 ms, a refinement settles in about 100 ms. The first drawing of a session builds in about 2.1 s including the Wasm fetch and compile (cold, from the local server).

**If the Wasm cannot load**: no fake edges. The projection of each view fails with the kernel's message, the route shows one `role="alert"` notice on the sheet ("N views could not be drawn: …. Dimensions and the rest of the sheet are unaffected. Reload the page to try the drawing kernel again."), the views stay empty, and `Built.problems` carries the messages. The placeholder is not kept as a fallback: it could only draw from the render mesh, so it would show geometry that is not the model's and the export would have to refuse it anyway. E2E: the hook `failKernel()` swaps in a kernel that fails, and the notice, empty views and intact title block are asserted.

**Service worker**: `*.wasm` was already runtime-cached (`CacheFirst`, `whittle-kernel-v1`), which covers both drawing `.wasm` files. The drawing glue (`wren-drawing*.js`, 60 kB each) was being precached, so it is now ignored by the precache (`globIgnores`) and matched by `isKernelAsset` next to `whittle-kernel*.js`; the cache's entry bound is 16 (a variant of each kernel, glue, planegcs). As for the modelling kernel, the first fetch needs the network; offline drawing works once a drawing has been opened online on that device.

**Hatching** reads `sectionFaces[].loops`, as before. Contract notes from the kernel engineer, and what the package does with them:
- `sectionFaces[].face` is a synthetic id (`section:<segment>#<k>`), not a persistent name. The hatch items no longer carry it as `source.edge`: a hatch is not an edge to pick, dimension or attach to. (Proposal for the lead: the contract comment on `sectionFaces.face` says "persistent name".)
- A loop's curves are in wire order but an arc or ellipse keeps its counter-clockwise form against the wire's direction, so flattened pieces could run backwards and zigzag the polygon. `chainLoop` joins them head to tail (the first piece against the last and the second, ties keep the listed direction).
- Ellipse `start`/`end` are parameters, flat B-spline knots and arcs ending past 2π were already what the flatteners, SVG, DXF (R12 and R2000), PDF and the centre-mark rule expect; `test/kernel-output.test.ts` pins this (parametric ellipse on a tilted axis, a clamped cubic and a two-span quadratic from a flat knot vector, an arc 5.5 to 7.2 rad in SVG and both DXF profiles).

**Not changed**
- Datums, frames and finishes still attach to edges. The real output names edges, not faces; cylinder outlines have no name (the kernel README). Faces need the drawing kernel to name outlines by face (proposal 3 of ADR-092 stands).
- `hole-anchors.ts` stayed at this commit and was deleted in the gate follow-ups amendment below.

**Tests (E2E, real kernel)**: the bracket's top view has at least four whole circles of radius 3 (the Ø6 holes), named after their model edge, no polylines in exact output; a section has `sectionFaces` with synthetic ids and hatch lines on the sheet; PDF and DXF come from the exact build, and the R2000 file has `CIRCLE` entities of radius 3; the phone review shows the same exact circles.

### ADR-092 amendment: M4 gate follow-ups and the P1 drawing tools (2026-11-11)

**Gate fixes**
- **Placement fields.** The lane, offset, radial, arc and leader fields are `ExpressionInput`s (`SheetValueField`), not `<input type="number">`. A value commits on Enter or blur, so one edit is one undo step ("Move annotation"); typing alone changes nothing. A bare number is sheet millimetres (leader angle: degrees) whatever the document's default length unit; anything with a unit or an operator is evaluated as written (`0.5in`, `10+2`). The placement stores the evaluated number, so a parameter name in the field is evaluated once and not kept: placements are sheet values, not model parameters (PLAN §9). The same field is used by the table position and the cut vertices below.
- **Drag cancel.** A cancelled drag (Escape, a pointer cancel, a second finger) now reverts. `DocumentStoreImpl.cancelGroup(key)` undoes the open coalescing group and drops its entry instead of pushing it to the redo stack, and gives the redo stack back that the group's first edit cleared: after a cancel the history is exactly what it was before the press. It is on the concrete store, not on `DocumentStore` in the contracts (lead-owned); proposal below. The viewer listens for Escape in the capture phase while a drag is live, so the route's own Escape (leave the tool, deselect) does not also run. Moving views, placements, tables and cut vertices all use it.
- **Hole anchors.** `hole-anchors.ts` and its test are deleted; `ConfigData.resolutions` is the regen's `annotations` as they come, with the kernel's `anchors` for hole callouts.
- **T1 in the tolerance field.** The inspector passes `measured` to the tolerance field only while the annotation's state is `ok`. A needs-attention dimension shows no number anywhere.
- **Popover layering (found by the touch E2E).** The drawing route sat at `z-index: 60`, above the popover layer (40), so the keypad, the parameter list and tooltips opened *under* the drawing on every tier and could not be tapped. The route is now `--z-drawing: 35` (above panels and sheets, below popovers and modals).

**P1 tools** (each: inline, mouse and touch, an E2E, axe)
- **Angular dimension.** A toolbar tool (Angle) picks two straight edges, and the Dimension tool now makes the same angle when its two edges are not parallel (it used to refuse). The arc is placed at half the nearer pick's distance from the vertex, clamped to 8 to 30 mm; the inspector has the radius as an inline field and an "Opposite angle" switch (the vertical sector, same value). Parallel edges, the same edge twice and curved edges are refused with the reason. An angle between edges that are not in the view plane stays a needs-attention placement ("not measurable here"), as the layout already decides; the tool does not guess a plane.
- **Print.** `Export` has a Print button and Ctrl/Cmd+P prints the sheet. The sheet is the display list the PDF and SVG are written from, as an inline SVG sized in millimetres inside a `#wren-print` root, with a print stylesheet (`@page { size: Wmm Hmm; margin: 0 }`, one named page per sheet, the app hidden); the browser's print dialog does the rest, and printing at 100% (actual size) is true scale. Chosen over printing a PDF through an iframe because the PDF viewer plugin is not in every browser and cannot be driven in a test; the PDF download stays for exact-size paper output. Always from the exact edges. The E2E stubs `window.print`, then emulates print media and measures the SVG at 420 mm = 1587 CSS px.
- **Part properties table.** A one-tap toolbar action adds the table (`partProperties`, one row for the drawing's configuration, top right inside the frame) as one undo step; a second tap selects the sheet's existing one. The inspector has the columns, the mass unit (g or kg), the corner and typed X and Y, and Delete; dragging it works with the same cancel. Headers read PART NO., MATERIAL and so on. Not done: one row per configuration (`rows.kind: 'configurations'`) needs each configuration's mass from the background builds in the table data; the contract allows it and the UI does not offer it, so no row can show another configuration's value as this one's.
- **Half and offset sections.** A selected section shows its cut line's vertices on the parent view as handles (drag: one undo step, Esc restores) and in the inspector as typed fields (the alternative to dragging). "Make a half section" turns a straight cut into an L (in to the middle, a right angle out towards the viewing side); "Make an offset section" adds one jog a quarter of the cut's length across and carries on parallel. Add and remove vertex. A vertex that follows a model edge is shown as such and not editable in the fields; dragging it makes it a free point. Pure edits are in `cutline.ts`.
- **Ordinate.** Pick an origin (an edge or a circle), then the features; the origin stays picked until Esc, so each further feature joins the group and takes the first one's lane. The direction is the view axis the two differ on (a pair that differs on neither is refused). Between two non-parallel straight edges there is no ordinate, only an angle.
- **Chamfer callout.** Pick an edge of a chamfer's face. The tool finds the Chamfer feature from the persistent name (`F<id>:chamfer(…)`) and attaches a callout bound to it, as the import does; an edge no Chamfer feature made is refused ("not on a chamfer"), and a chamfer that already has a callout is selected instead of duplicated. The numbers are the feature's.

**Later in the same pass (planner merge and the certification suite)**
- **Import** is async and uses the planner's anchors, view moves and duplicate detection: one `annotationAnchors` query in the drawing configuration's slot (`main` when it is the active one), then `importCommands` (view moves first, then the placements) applied under one `import:<ulid>` coalesce key and committed: one undo step, "Import model annotations". The panel gives reasons for `duplicate` (naming what it repeats) and `layoutDoesNotFit`. Found on the way: the controls that commit two sibling fields in a row (cut vertices X then Y) must read the document where the edit lands, not the last build, or the second overwrites the first; the inspector now sends one coordinate at a time.
- **Rotate a base view.** The inspector of a base view has a rotation field (an angle expression, counter-clockwise, `90`, `-90`, `a/2`), one undo step ("Rotate view"); views projected from it follow. The certification driver sets the spec's `rotation` through it, and its coordinate helper now turns drawn points by it.
- **Instance count.** The dimension inspector has an "Instance count (N×)" switch that sets `DimensionText.count`; the number comes from the resolution, never typed. Setting it on import for hole and pattern dimensions is the planner's (packages/drawing) and is not done here.
- **Chamfer callout.** The Chamfer tool is separate from the Dimension tool (picking a chamfer edge twice in the Dimension tool already means its length). Import also places chamfer callouts since the anchors landed (rp02's chamfer_c passes with no tool).

**Not done / proposals**
- Contracts: `DocumentStore.cancelGroup(key): boolean` (lead-owned); until then it is on `DocumentStoreImpl` and the workbench.
- packages/drawing: the angle layout needs both edges in the view plane (an oblique pair is a needs-attention placement; a plan-time check would need the 3D directions of the picked edges, which the view's projected curves do not carry).
- The pipeline now passes `features.chamfer` (`chamferCalloutData`: one distance is a 45° chamfer, a distance and angle are as stated). Before, a chamfer callout showed `2 × ?`, which also affected imported ones.

## ADR-093 — Reference geometry is drawn in the view, with a visibility toggle (2026-11-11)

**Owner report:** a reference plane made in the model view "isn't shown at all", and it should be possible to toggle whether it is visible.

**Cause:** the regen evaluates plane, axis and point features internally, for sketches and references, but never returned them, so the viewport had nothing to draw.

**Decisions:**
- **Regen output:** `RegenResult.references: ReferenceResult[]`, one per evaluated plane, axis or point feature. Each carries its final frame and a display `extent` in mm, sized to the part. Suppressed and failed features are left out.
- **Drawing:**
  - Planes are a translucent square with an outline and a name label, tinted with the reference-geometry token.
  - Axes are dash-dot lines; points are small crosshair dots.
  - They are drawn after the bodies, with no depth write, so they never hide geometry.
  - They are pickable as `F<id>:plane`, `F<id>:axis` and `F<id>:point`: sketch on a plane, use an axis for revolves and patterns, measure.
- **Visibility:**
  - Plane, axis and point features gain the sketches' `visibility` field. Absent or `'auto'` means shown, because reference geometry is not consumed away the way a profile sketch is. `'hidden'` persists in the document.
  - The existing `setSketchVisibility` command now also covers reference geometry, so the tree's eye toggle works the same for both. No new command.
- **Origin planes and axes** (XY, YZ, ZX and the X, Y, Z axes) are a per-device view toggle, not stored in the document. They are hidden by default and shown while the sketch plane chooser is open.
- **No backward compatibility** is needed (owner, 2026-11-11).

### ADR-090 amendment: second gate round, contract additions (2026-11-11)
The certification suite (PLAN §12A) reproduces 51 of 95 specified dimensions. For the gaps:
- `ProjectedCurve.face`: an outline (silhouette) curve names the face it outlines. A shaft's diameter seen side-on can then be dimensioned by picking its outline.
- `DimensionText.count` and `AnnotationResolution.count`: an automatic `N×` prefix taken from the instance count of the feature behind `refs[0]`. It is resolved, never typed by hand, for pattern counts such as `4× M6` and `6× Ø9`.
- Sketch-origin and construction-point refs in annotations resolve against the sketch's final frame. Import must not leave them needing attention. Kernel-client work; no contract change.

### ADR-093 amendment: how the view draws, picks and hides reference geometry (2026-11-11)

Implements ADR-093 in `kernel-client`, `document`, `viewport`, `ui` and `apps/web`. The owner's follow-up applies to all three kinds: an axis and a point get exactly the treatment of a plane (drawn at once, picked as `F<id>:axis`, an eye on every shell, hidden persists across a reload, hidden means not pickable).

- **Regen.** `references` is assembled once after the walk (`referenceResults`, `outputs.ts`) from the plane and datum state, in history order, so a suppressed, failed, blocked or rolled-back feature has no entry. `extent` is 0.6 × the bodies' bounding-box diagonal with a 50 mm minimum (a part-less document still shows its planes). `visibility` is stripped from the cache-key definition (`definition()`) and from the feature sent to the kernel, so showing or hiding a reference is a cache hit (golden-tested).
- **`setSketchVisibility`** covers sketch, plane, axis and point ids; every other id is still ignored. Labels: "Hide Plane 1" for one feature, "Show 3 sketches", "Hide 2 items" for a mix. `validateDoc` accepts `visibility` on the same four types (a box with one is still an error).
- **Drawing** (`viewport/src/references.ts`, `refgeom.ts`).
  - A plane is a translucent square (opacity 0.12) with a 1.8 px outline and a screen-sized name label in the corner. An axis is a dash-dot line (long dash, dot) over `[-extent, extent]`. A point is a screen-sized crosshair.
  - All use the new `reference` colour token (teal; `#0f766e` light, `#2dd4bf` dark, at least 3:1 on both viewport gradients, in `tokens.ts`, `tokens.css` and the viewport's mirror).
  - Render order 10, after the bodies (0) and before highlights (20). Depth test on, depth write off, so a body in front still hides them and they never hide a body. The origin planes and axes are quieter (0.07 fill, 1.2 px).
  - The layer is rebuilt only when the set or the theme changes. It adds no frame in an idle viewport. It adds one fill, one outline and one label per plane, one line per axis, and one crosshair and label per point (1M-triangle probe, 8 planes, 4 axes, 4 points and the origin set: +2.1 ms CPU per frame, total 3.7 ms against the 8 ms budget).
  - The engine gets `setReferences(refs)` and `setOriginReferences(show)`. What is not passed is neither drawn nor pickable: that is how "hidden is not pickable" holds (the app passes only shown references).
- **Picking.** A reference hit has `bodyId` = the persistent name (`F<id>:plane`, `origin:XY`, ...), `entity: 'reference'` and kind face / edge / vertex, so `refForHit` answers locally with `{ name: bodyId, kind }` (no kernel query).
  - A plane is picked by an exact ray-quad test, and only where no body face is under the pointer: a translucent plane never blocks the faces behind it (every existing face pick keeps working with planes in the model). A plane through a part is clicked in the open part of its square, which reaches well past the part (0.6 × the diagonal), or from the tree.
  - An axis is a thin hit (6 / 10 / 22 px by pointer), occluded by a body in front; the occlusion test never builds a BVH for a body above the orbit-start limit (a pick on 1M triangles stayed at 0.2 ms).
  - A point is a thin hit, never occluded (it is drawn over bodies).
  - None of them is picked while a sketch is active. Selection and hover highlight the plane, axis or point in the accent colour; a revolve or pattern being edited highlights the axis or plane it uses.
- **Visibility.** The tree's eye on plane, axis and point rows (`reference-eye`, 44 px on touch, same `SketchEye`) reads `shownReferenceIds`: shown = evaluated by the regen and not `'hidden'`, so the eye cannot disagree with the viewport. The row menu offers Hide / Show in viewport; there is no "reset to automatic" (nothing to reset to). It is one component on every shell (desktop panel, tablet History sheet, phone Features tab). Palette "Show all / Hide all sketches" stays sketch-only.
- **Origin planes and axes.** Shown by the palette toggle "Show origin planes" / "Hide origin planes" (`wren.view.originPlanes` in localStorage, per device, hidden by default) and, without changing the toggle, while the sketch plane chooser is open. They are not shown while a field picks a plane or axis: they would sit in front of the faces that field also accepts, and the XY / XZ / YZ and axis chips already offer them. They are sized by the scene (min 50 mm), named as in naming.ts (`origin:XZ`, not ZX) and picked like any reference.
- **A new plane is visible at once.** The palette's "Plane" (`addPlane`) no longer starts a pick: its `from` is already XY, and a field being picked rolls its own feature back, which hid the plane until the pick ended. The "Plane" tool of the command bar starts with an empty `from`, so it is drawn when that pick is made. A reference feature is always hidden while its own reference field is being picked, as any feature is.
- **Bundle.** Initial route 235.96 kB gzip before, 236.6 after (limit 250; step budget 236): the drawing and sync code (`reference-sync`, `references`) is a lazy chunk; what stays in the initial route is the names, selection and tree wiring.

### ADR-090 amendment: second gate round, kernel-client resolution (2026-11-11)
Kernel-client fixes for GAP-ORIGIN, GAP-EXTRUDE-DEPTH and counts. No contract change. Goldens: `packages/kernel-client/test/regen/reference-annotations.golden.test.ts` (reference parts from `buildDoc`, each re-run at a CSWP stage).

**Sketch refs (GAP-ORIGIN)**
- `S<id>:p(@origin)`, `S<id>:e(@x)`, `S<id>:e(@y)` and sketch points `S<id>:p(<point>)` (stored and construction points) in annotations and anchor queries resolve from the sketch's final solved entities and frame. They are exact names, not guesses.
- Cause found: sketch points used to resolve through the kernel's sketch vertices. Coincident points (the builder's construction origin `o` and a circle centre on it) share one location there, so each name had two candidates and was `ambiguous`. Sketch curves still resolve through the kernel's names.
- The origin and points are `point` anchors. An axis is a `line` through the origin along the frame's x or y. It spans the part (the bodies' bounding boxes and the sketch's points projected on it, at least ±1 mm), so a view can draw and pick it as a centre line. Only its position and direction measure.
- A sketch that is not in the final state (deleted, suppressed, failed, after the rollback bar) leaves the ref unresolved. Deleted, suppressed and failed come with that structural cause. Suppressed gives "not in this configuration"; the others need attention.
- `hDistance` / `vDistance` sources are signed (b − a, contracts sketch.ts). A dimension now shows `|value|`: `-length/2` from the origin to a corner is 60 mm, not −60.
- **API for the Dimension tool**: `ModelingApi.annotationAnchors(partId, queries, slot)` with, for each sketch to show, `{ ref: { name: 'S<id>:p(@origin)', kind: 'vertex' } }`, `{ ref: { name: 'S<id>:e(@x)', kind: 'edge' } }` and `{ ref: { name: 'S<id>:e(@y)', kind: 'edge' } }`. The answers are a `point` and two `line` anchors. A pick then stores the same names as annotation refs.

**Extrude depths (GAP-EXTRUDE-DEPTH)**
- After the planner's change (placement face to end face), rp01's pocket and rp03's stem already resolved. The cut's floor is `F<id>:end`; a cut has no `F<id>:start` (that is the opening it made), and that stays unresolved.
- A face ref of a `linear`, `ordinate` or `angle` annotation (`at: 'self'`) is measured as its plane, so it resolves **plane-like**, as sketch planes do. A face split into coplanar pieces is one plane, reported as `rebound` to a piece. This fixes rp06, where the groove splits the block top. An `aligned` dimension on the same face stays ambiguous.
- **Successor faces** (`refs.ts` `resolveSuccessor`, annotation refs only; feature refs keep the plain rules). A face name that no longer exists resolves to the face the kernel's names record as taking it over. It is reported as `merged`: the stored name is kept, and removing the successor restores it.
  - `F<b>:face(N)` of a Boolean: the same face, carried on from a consumed tool body. Any annotation kind.
  - `F<s>:rim(N)` of a Shell: the rim lies in the plane of the opened face N. Plane-like only, because the rim is not N's area. This fixes rp05.
  - Exactly one successor feature and role must name N; otherwise nothing resolves.
- **rp04 `boss_h` is not fixed, by design.** The Boolean successor resolves `F<boss>:end`, but the push/pull then moved that face. The dimension is `ok` with `value` 20 (`boss_h` as first extruded) and `measured` 26, so the drawing shows "differs from the model". No face in the model is 20 mm from the plate. The kernel never moves an anchor to make the two agree.

**Counts**
- `count` is set only when `text.count` is true (dimensions and hole callouts), and only when `ok`, like `value`.
- It counts the instances of what `refs[0]` resolved to that exist in the final bodies. Two sub-shapes are the same instance when their names are equal after these steps: split suffixes dropped, copy wrappers (`inst<k>(…)`, `mirror(…)`, at any depth) unwrapped, hole points made generic (a hole with N points is N instances), and edge components sorted. Split pieces count once.
- Sketch, plane and datum refs count 1. A hole callout without refs counts its `instances`.
- **A skipped pattern instance is not an instance.** rp08 gives 3 (a pattern of 4 with one skipped), rp09 gives 6 (8 with two skipped), rp10 gives 5 slots (6 with one skipped) and 2 ear holes (the mirror).
- **For the lead:** the spec drawings' `tap_n`, `bolt_n` and `slot_n` (4, 8, 6) are the pattern parameters, skipped positions included. A `4×` on three holes would be a false drawing, so the E2E should expect the instance count, or the spec should note the parameter as text.

**Not changed**
- A full 360° revolve has no `F<id>:start` / `F<id>:end`. The promoted revolve angle on rp02, rp03 and rp09 stays unresolved. The planner should not promote it, which is drawing work.

### ADR-090 amendment: lead decisions on counts and rp04 (2026-11-11)
- **Counts are instance counts.** An `N×` prefix counts the instances that exist in the final model; skipped pattern positions are not instances. A "4×" beside three holes would make the drawing false. Where the reference specs list the pattern setting instead (rp08 `tap_n` 4, rp09 `bolt_n` 8, rp10 `slot_n` 6), the certification round checks the spec SVG. If the SVG shows fewer holes, the spec value is corrected to the visible count. If the SVG shows all of them, the part builder is skipping positions it shouldn't, and the builder is corrected.
- **rp04 `boss_h`.** The promoted depth stays honest: value 20, measured 26, flagged "differs from the model". The model has no face 20 mm above the plate, so the anchor is never moved to agree. The certification round decides which is wrong, the spec (20) or the builder's push/pull (+6), from the spec drawing and the FreeCAD reference mass. The wrong side is corrected; the check is not relaxed.

### ADR-090 amendment: the drawing kernel names outlines by face (2026-11-11)
`ProjectedCurve.face` comes from the façade as a face index (TopExp order of the loaded BREP), which the worker maps through `faceNames`. A face past the names fails the call, like an edge.
- **Exact** (`HLRBRep_Algo`): an outline is an internal edge of one `HLRBRep_FaceData`, the outliner's copy of an input face. `HLRTopoBRep_OutLiner::ProcessFace` records both that copy and the outline edge against the input face (`HLRTopoBRep_Data::AddOldS`). The façade reads both; they must agree, or the outline stays unnamed.
- **Draft** (`HLRBRep_PolyAlgo`): `Hide` returns the input face of each outline segment.
- **Sections**: result faces map back through the cut's history (`Modified`), as edges already did, so an outline seen past the cut keeps its face.
- **Seams on a silhouette name their face too** (lead's decision, contract comment updated). The outliner drops an outline that coincides with an existing edge and flags that edge instead. A revolved part's seams lie in its profile plane, so in the view that looks through that plane (the front view of a profile sketched on XZ) each cylinder has one outline and, on the other side, its seam. The seam stays `sharp` with its edge `name` and also carries `face`, so a diameter is always two face-named sides, whichever way the part is turned. Exact: the sharp pass draws the seam from the face it is closed on (`HLRBRep_FaceIterator::OutLine` and `Double`), mapped back like an outline's face. Draft: PolyAlgo marks the segment `outl`, and the edge counts as a seam only when its one face is closed on it (`BRep_Tool::IsClosed`). Other edges that lie on a silhouette (between two faces) get no `face`.
- Section views through revolved parts already produce their cut faces (golden: a stepped shaft cut through its axis, 660 mm²). No fix was needed.

### ADR-090 / ADR-091 / ADR-092 amendment: third gate round, the certification drawing suite (2026-11-11)
The suite (`apps/web/e2e/m4-reference-drawings.spec.ts`) passes on all ten parts: 78 of the 94 specified dimensions and counts are made by Import or the drawing tools, the other 16 are 14 precise `test.fixme` gaps, and nothing needs attention (round 2: 51 of 95). Spec corrections (counts, rp04 `boss_h`, two anchors) and their evidence are in `packages/test-fixtures/reference-parts/README.md`.

**Planner (packages/drawing)**
- **Counts on pattern and mirror dimensions.** A size dimension of a copied extrude's profile (a profile circle's diameter or radius; a rectangle's `hDistance`/`vDistance` between two corners, through the one profile line perpendicular to the direction at each) is promoted between the extrude's side faces, `F<extrude>:side(S<sketch>:e(<curve>))`, with `text.count: true`, so the kernel counts the copies (`5× 24` for rp10's slots, `2× 24` for the mirrored ear). The sketch refs are the fallback choice; the count is dropped when the fallback is kept (`Promotion.countChoice`). A pattern that evaluates to one instance asks for no count. Hole callouts already count their instances and are unchanged.
- **Duplicates.** Same measured coordinates are one dimension, except for dimensions of parallel sketch planes whose measured geometry (anchors, and the sketch loops the measured entities belong to) lies apart across the direction: rp10's slot width and ear width are two features. Among duplicates the kept one is the driving one, then the one on the more principal view (base views first, then drawing order), then one that locates or sizes a circle, then the key order (rp06 `rod_y` and `ch_in` stay on Top).
- **Not offered:** a zero-length promotion (`zeroLength`: a centre on the origin's x = 0), and, with the kernel's anchors, a driving value the model no longer measures (`differsFromModel`: rp04's boss depth after the push/pull). Both are listed with the reason, unchecked.
- **Lanes along a stepped cut.** An extension line may run along a cutting-plane line that passes through the measured point (both mark the same location), and touch the cut's own items where that run ends; anything else still blocks it. rp08 `cb_y` fits on the left, as on the spec drawing. The right side was blocked by the cut's letter A, not by the lane choice.
- **Sphere diameters.** The kernel anchors a sphere by its centre (`point`); the layout draws it as a circle of its own radius, `SØ`/`SR`.
- **Display items** carry `face` (`ItemSource.view.face`) from `ProjectedCurve.face`.

**Drawing route (apps/web)**
- **Picks by face.** An outline (no edge name, `face` set) is picked as its face (`EdgePick.ref = 'face'`), on the side under the pointer; a seam on a silhouette keeps its edge name and carries `face`. Two sides of one face (outline + outline, or outline + seam) make a diameter of the face (one `face` EntityRef), laid out across the silhouettes in a lane; a face-named outline circle (a sphere) makes a radial diameter. A pick of an edge takes the run of that name nearest the pointer (an edge can be drawn as an arc and a blend piece).
- **Picking tools pick model geometry only** (`viewHit`): a dimension drawn over a fillet or seam no longer hides it from the Dimension, Angle, Chamfer and other picking tools (rp04 `top_r`). Selection still prefers annotations.
- Import reasons `zeroLength` and `differsFromModel` have panel text.

**Suite**
- A dimension is met only when its resolved value equals the spec's **and** the measured geometry (a sourced value the model no longer has is not met), it is on its view, and the sheet shows it. A count is met when a label on its view reads `N×`.
- Overlap is checked on real extents: hook `extents()` returns every placement's text boxes and line segments from the display list; no text box or line may enter another view's outline. Hooks `importPlan()` (the open plan's candidates and reasons) and `hit(at, tol)` (what a picking tool picks) were added for the driver.
- `ATTENTION_BUGS` is gone: every part asserts nothing needs attention.
- `WREN_CERT_ALL=1` tries every listed gap and reports met and unmet per part, for re-baselining.

**Open (fixme, with ids):** GAP-PICK-CONSTRUCTION (centre lines and planes, the pitch circle, a pre-push/pull level: rp03 `flat_h`, rp04 `boss_up`, rp08 `cs_x` `cs_y`, rp09 `pcd`, rp10 `slot_x0`), GAP-PICK-SECTION (section cut-face edges have no name or face: rp05 `wall` `draft_a`, rp08 `tap_depth`, rp09 `hub_h`), GAP-PICK-TANGENT (rp06 `rod_h` `rod_tail`), GAP-PICK-HIDDEN (rp07 `inset`), GAP-PICK-OUTLINE-SPLINE (rp02 `fillet_r`: the torus outline on the spec's side is a B-spline), GAP-PICK-EXTREMES (rp09 `flange_d` as a linear dimension across a circle), GAP-TOOL-CENTRES (rp08 `tap_dx`: the Dimension tool makes a diameter on the first circle, so two centres cannot be picked in turn).

**Proposals for the lead:** (1) the Dimension tool waits for a second pick after a circle (as it does after a line: "or the same circle again for its diameter"), which closes GAP-TOOL-CENTRES; (2) the drawing kernel names section cut-face edges by the model face they cut (GAP-PICK-SECTION); (3) centre lines and the sketch origin drawn as pickable construction geometry on the views (GAP-PICK-CONSTRUCTION).

## ADR-094 — Drawing usability round after M4 (owner feedback, 2026-11-11)

The owner tried M4 on the live site and reported five problems:
1. There is no way to go from one sheet to another.
2. Dimension text can't be moved, for example above or below the line.
3. Dragging on the sheet is slow and jittery.
4. Datums can only sit at a point; they must attach to surfaces and to features of size with leaders.
5. A detail view's circle can't be resized after placing.

**Contract.** `AnnotationPlacement.text.side` (`'above' | 'below' | 'inline'`) sits beside `shift`, so the text can be dragged along the dimension line (past the extension lines, where it gets a short leader) and to either side.

**Datums.** They use the existing `LeaderAttach` forms. A datum on a surface is a leader from the face's edge in the view, with the triangle on the face line or an extension of it (ISO 5459, ASME Y14.5 §6). A datum on a feature of size attaches to that size dimension's line (`kind: 'dimensionLine'`), in line with the dimension.

**Dragging.** A drag never writes to the store or rebuilds the drawing per pointer event:
- the moved item is drawn as a transient overlay at display rate;
- the sheet is rebuilt and committed once, on release (one undo step, coalesced);
- the budget is 16 ms per frame on the tablet tier, with a perf probe.

**Sheets.** Sheet tabs along the sheet edge on every tier: switch, add, rename, delete and reorder sheets, and move a view to another sheet. The phone is review-only and gets switching only.


### ADR-094 amendment: drag previews, dimension text placement and the detail circle's handles (2026-11-12)

The drawing-route half of ADR-094 (items 2, 3 and 5; sheet tabs and datum leaders are another workstream's).

**Where the time went (profile first).** A CDP CPU profile of dragging a view on the bracket drawing (standard views, imported dimensions) showed 6.0 s of a 6.8 s window in `(program)`, the browser's own style, layout and paint, and about 0.2 s of JavaScript. Per pointer move the route did all of this: `wb.apply` (a store write, every document subscriber), `schedule` and `runPipeline` (projections came from the kernel's cache, so no HLR), `buildDrawing` for every view, `svgModel`, a React render of the whole sheet (thousands of elements), and a `setAttribute` on every element of the moved view, then style, layout and paint of the big SVG. 71 builds in a 70-move drag. Nothing was slow in itself; doing it per move was.

**Metric.** Frame time is the growth of Chrome's cumulative main-thread `TaskDuration` (CDP `Performance.getMetrics`) over one paced pointer move and its frames: script, style, layout and paint recording, not raster or compositing. The probe is `apps/web/e2e/perf/drawing-drag.perf.ts` (desktop, and the tablet tier: 1180 × 820, touch input through CDP, CPU throttled 2×). It asserts p95 ≤ 16 ms / ≤ 33 ms times `PERF_FACTOR` (ADR-010), zero store writes before release, and reports the builds a drag caused.

| p95 per drag frame | before | after |
| --- | --- | --- |
| desktop: move a view | 192 to 305 ms (p50 134 to 150) | 5.4 to 8.0 ms |
| desktop: dimension line | 131 to 140 ms (a rebuild per lane crossed) | 5.6 to 7.3 ms |
| desktop: dimension text | not possible | 4.8 to 9.8 ms |
| desktop: cut-line vertex | 184 ms | 5.6 to 8.2 ms |
| desktop: detail circle | not possible | 5.4 to 9.1 ms |
| tablet: move a view | 289 ms (p50 220) | 10.3 to 12.2 ms |
| tablet: dimension line | 266 ms | 11.9 to 12.2 ms |
| tablet: cut-line vertex | 464 ms | 13.0 to 14.1 ms |
| tablet: dimension text, detail circle | not possible | 9.7 to 13.9 ms |

Builds during a drag: 71 (view) and 69 (cut vertex) before, 0 after. A drag's single worst frame stayed under 50 ms on the tablet tier (one 31 to 50 ms frame on the cut vertex and detail circle: the first frame of a preview that builds nodes).

**A drag is a preview, committed once.** `previewDrag` (interact.ts) is the one shape every drag takes.
- Nothing is written, and no build is delivered, until release: `DrawingController.hold()` defers builds (one that finishes after a drag began is dropped and made again from the document when the drag ends); `resume()` on release or cancel.
- `SheetViewer.transient(spec)` is the preview, drawn without React: whole groups are translated with `style.transform` and `will-change: transform` (the compositor moves them), groups are hidden by `data-source` (or one source in one view's space), and extra nodes are drawn in two layers React never touches (above the model, above the overlay). `update(frame)` per frame; `end('cancel')` restores at once; `end('hold')` keeps the preview until the rebuilt sheet replaces it (a layout effect on `model`, so there is no flash), with a 2.5 s fallback.
- Pointer moves are handed to a drag once per animation frame, newest position (`getCoalescedEvents` supplies it when the browser coalesced), flushed on release; the viewer's rectangle is read once per drag instead of per move.
- Release: one `updateView` / `updatePlacement` / `updateTable` with the existing coalescing key, then `commit()`: one undo step. A release that changes nothing writes nothing. Escape, a second finger or a cancel: `end('cancel')`, and the document was never touched, so there is nothing in history to take out.
- What moves with a dragged view: every group drawn in that view's space (`data-host`: its lines, its centre marks, its dimensions, the cutting planes and detail circles drawn on it, its selection handles) and its aligned descendants (`dependentsOf`). To make that selectable, `ItemSource` gained `view.on` (the view an item is drawn on when it is not its own: cutting planes and detail circles) and `placement.viewId`, and `svgModel` writes `data-host` (exports carry it too; it is harmless).
- A dimension drag is previewed with `DrawingBuild.relayout(placement)`: that one placement laid out again with the changed layout or text, from the last build's context. Cheap, and the same code that draws the committed result, so the preview is not an approximation. A table moves as a translated group. A cut-line vertex redraws the cutting plane and the vertex grips live; the section view itself is re-cut by the kernel on release (HLR is a worker round trip, and a half-cut preview would be a guess).

**Dimension text (item 2).**
- Pressing a dimension's text drags the text; pressing its line drags the line (the lane or offset), as before. `hitTest` reports the kind of item it found, and gives annotation text its own reach: 22 px on touch and pen (a 44 px target), the usual 6 px for a mouse.
- A linear dimension's text drag sets `text.shift` along the line (from the grab, so it does not jump) and `text.side` by where the text's centre is against the line: above past +0.45 text heights, below past −0.45, inline between. Within 0.5 mm of centred the shift is dropped (the text is auto-centred again). The hint while dragging is the three places drawn along the line, the chosen one solid, and its name by the pointer.
- Layout: `linearLayout` takes `side`. "Above" is the side the reading direction's up points to (so the same side whichever way the line runs); "below" mirrors it at the same 0.4 h gap; "inline" breaks the line. `side` overrides the style's `textPosition` in both directions (ASME text can go above, ISO text inline). Text that stays horizontal (ASME's unidirectional text) beside a line that is not horizontal is lifted off it sideways by its own extent. Past an extension line the text sits outside the measured span and the dimension line is drawn out to it (ADR-055: "a label beyond the extensions pulls the dimension line out to it"; that extension is the short leader, and the arrows stay on the extension lines). SVG, PDF and DXF render the display list, so they carry the side without their own code; the tests check the text position in all three.
- Angle dimensions: pressing the text moves it along the arc (`shift`) and the arc's radius with the pointer; pressing the arc changes the radius only. Radial and leader dimensions: the text and line drag as a whole, free (the radial layout's angle and distance; the leader layout's `text` offset).
- Keyboard: with a dimension selected, the arrow keys move its text one step (1 mm, Shift 5 mm): along the line and across it (below, inline, above), whichever way the arrow points against the line; an angle's text and radius; a radial or leader's text. A run of presses is one undo step (one coalescing key, no commit, the store's 10 s window). Steps are made from the stored placement, so a press before the sheet has rebuilt still adds up.
- Inspector (WCAG 2.5.7, a pointer-free alternative): "Text position" has Auto, Above, Inline and Below, and a typed shift (expressions, sheet millimetres). Auto removes `side`; zero removes `shift`.

**Detail circle (item 5).** A selected detail view gets two grips on its parent view: a radius handle on the circle's east side and a centre handle at its centre (only when the centre is a free point: one that follows a model entity is edited by re-attaching). They are 44 px targets on touch. While one is dragged the detail view is redrawn live: the parent's projection near the circle (a box test) at the detail's own scale (`detailWithCircle`, `viewItems`), clipped to the new circle with an SVG clip path, with its label and its circle on the parent; commit once on release ("Change detail size", "Move detail circle"), after which the kernel's own clipped projection replaces the preview (a draft first, as for any edit). The inspector has the radius and, new, the centre X and Y as typed fields (expressions, units).

**Tests.** drawing: side in the layout (above, below, inline, ASME, vertical, outside) and through SVG, PDF and DXF; `relayout`, `data-host`, `svgItems`. web: drag arithmetic, the drag life cycle (hold, one commit, cancel, no-op), the views that follow a view, the detail grips; the existing drag tests now assert the preview and an untouched store. ui: the viewer's transient layer, per-frame hand-off, text hit reach, the text position fields. E2E (m4-drawings, m4-touch): a drag writes nothing and rebuilds nothing until release and is one undo step (views, dimension lines, tables, the cut line); text along, across and outside, with the hint; arrow keys; inspector; radial, leader and angle text; the detail handles, live preview, Escape, typed fields; finger drags of a text and of the detail radius. Component baselines: the viewer mid-drag (view, dimension, detail) and the inspector's detail centre fields and text position.

**Known limits.** A leader attached to another placement does not follow while that placement is dragged (it does after release). The detail preview draws the parent's projection, which for a detail of a section has no hatching until the kernel's own projection arrives. Lanes planned around other views are not re-planned when a view is moved (as before).

### ADR-094 amendment: sheet tabs, and datums and frames on surfaces and features of size (2026-11-12)

Drawing workstream (packages/drawing, packages/ui/src/drawing, apps/web/src/drawing). Owner problems 1 and 4.

**Sheet tabs** (`SheetTabs`, `ops-sheets.ts`)
- **Where.** A strip along the bottom edge of the sheet on every tier (desktop under the canvas, tablet and phone between the sheet and the bottom panel). It replaces the top bar's sheet switcher, which only appeared with two sheets. Each tab shows the sheet's number and name. The accessible name starts with what it shows, "2 Details, sheet 2 of 3" (WCAG 2.5.3; axe flagged "Sheet 2 of 3: Details" as a label-content mismatch).
- **Desktop and tablet** edit on the strip, with nothing modal. Every action is one document command, so one undo step:
  - **Add** puts `Sheet N` (the first free number) after the last sheet and shows it. The template is per drawing, so the new sheet gets it; its format and scale are the first sheet's, so the frame, title block and size continue the drawing.
  - **Rename** is an input in the tab (the pencil, or a double-click). Enter or blur commits; Esc keeps the old name.
  - **Delete** asks inline: "Delete Details and its 3 views and a table?" with Delete and Keep. `removeSheet` cascades, and the neighbouring sheet is shown. The last sheet's delete is disabled, and its tooltip says why.
  - **Reorder** by dragging a tab (an insertion mark shows where it goes), or with the move-left and move-right buttons, which are the inline alternative to the drag.
  - The Sheet panel's add and delete now call the same functions.
- **Phone.** The same tabs, 44 px, for switching only.
- **Remembering the sheet.** Per drawing, in the route's memory and in the tab's `sessionStorage` (`wren:drawing-sheet:<id>`). Reopening the drawing or reloading the tab returns to the sheet shown last. The app's URL is not used: the drawing route has no URL state, and `ui.drawing` is outside this workstream.
- **Keyboard.** Ctrl/Cmd+PageUp and PageDown switch sheets on every tier, but not while a text field has focus.
- **Moving a view to another sheet.** Two ways: the view inspector's **On sheet** field, or dragging the view onto a tab (the tab lights up while the view is over it).
  - The view takes along every view aligned to it, transitively: they sit on its projection axis. The field names them.
  - A view that is itself aligned to its parent cannot move alone. The field is disabled and says to move the parent, or to make the view free first.
  - Free children stay where they are: iso, detail and free sections can live on another sheet. A section's cut line and a detail's circle are still drawn on the parent's sheet.
  - The group keeps its position when it fits clear of the target sheet's views; otherwise it takes the first free spot. The route then follows it to that sheet, with the view still selected.
  - It is one undo step: the `updateView`s share one coalescing key and are committed once.
  - The tab drop wraps whatever drag the press started (`sheet-drop.ts`) without changing interact.ts's drags. Released over a tab, it cancels the move (`cancelEdit`, so no history entry) and then moves the view to that sheet.
- **Title block.** It already showed `n / m`; a three-sheet golden now pins `1 / 3`, `2 / 3`, `3 / 3`.
- **Found while testing: a race in `controller.refresh`.** A build that started before a sheet was added came back without that sheet and reset the route to sheet 1. This happened on the tablet E2E. The route now keeps its sheet while the document still has it.

**Export across sheets** (`exports.ts`, `ExportPanel`, the new `@wren-cad/drawing/zip`)
- The PDF is the whole drawing: every sheet is one page, in sheet order, whatever the scope. A PDF is a multi-page document, and a single-sheet PDF was a surprise.
- SVG and DXF are one file per sheet. Scope "This sheet" gives that sheet's file. "All N sheets" gives one `.zip` (`<drawing>-svg.zip`, `-r12-dxf.zip`, `-r2000-dxf.zip`), because browsers block several downloads in a row.
- Print follows the scope.
- The zip uses fflate's `zipSync`. fflate is already a pinned dependency (the PDF's deflate), so there is no new dependency. The archive has fixed timestamps, so it is reproducible. The entry is lazy and loads on the first multi-sheet SVG or DXF export.

**Datums and frames: two leader forms each** (`placement/leader-forms.ts`, `ops-gdt.ts`)
- **On a surface.** The datum tool (and the frame tool) picks an edge line in a view.
  - **Picked edge to face.** The edge's name lists the faces that meet there: `edge(A|B)`, `#k`, the primitive `F…:edge(r|r)`, seams and free edges (`edgeFaceNames`). One `annotationAnchors` query, in the drawing configuration's slot, says which of those faces is a plane seen edge-on along the picked line in this view (`faceAlongLine`). The annotation refs that face. If no face qualifies, or two do, the pick is refused with the reason. A circle or a cylinder outline is also refused, with a pointer to its diameter dimension. Nothing is attached to a guessed entity, and an edge ref is never stored for a surface datum.
  - **Datum layout.** The triangle's base lies on the face's line, at `t` (where it was picked). Its axis runs across the line, towards the side the leader leaves on (ISO 5459, ASME Y14.5 §6.3). The leader runs from the apex through the bends to the letter box.
  - **Frame layout.** The leader ends in an arrow on the line (a dot on a surface seen face-on, as before).
  - **Default text offset.** Out of the material, along the face's outward normal as seen in the view.
- **On a feature of size.** The tool picks a size dimension on the sheet. The datum and frame tools hit placements first, then edges.
  - **What counts as a size.** A diameter, or a linear dimension between two straight refs (`at: self/self`). Centre distances, angles and the rest are refused with the reason.
  - **Datum.** It attaches to the dimension line (`dimensionLine`, `t` 0 or 1, the end nearer the pick). The triangle sits on the extension line at that end, pointing out along the dimension line; the leader carries on in line with it.
  - **What a diameter datum refs.** The cylinder, with `at: ['axis']`. If the diameter refs a circular edge, its cylinder is the edge's face whose `diameter` anchor is a rim of the same radius and normal. Exactly one must match.
  - **Frame.** It sits under the dimension's text (`placement`, `text [0, 0]`; dragging puts it beside), with `appliesTo` set to the dimension and empty `refs`, as `GeometricToleranceAnnotation` documents.
  - **Default frame characteristic.** Position, with the part's first datum that is not on this feature (not its own refs, nor a datum on this dimension's line). Otherwise the form of the axis or median plane, which takes no datum: straightness (Ø) for a diameter, flatness for a width.
- **A datum on a width is refused** (contract gap, proposal 2 below): "A datum on a width (its median plane) cannot be stored yet". `DatumFeatureAnnotation` takes exactly one ref (document validator), and no `RefPoint` names a median plane. Storing one face would declare a surface datum while the drawing shows a feature-of-size datum. Frames on widths work, through `appliesTo`.
- **Triangle fill.** `datumTriangleFilled(standard)` is the rule. ISO 5459:2011 and ASME Y14.5-2009/2018 both allow filled or open, and both show the filled triangle first, so Wren draws it filled for every supported standard. The open glyph exists and renders as a closed outline. A per-drawing choice would need a `DrawingStyle` field (proposal 4). Provisional (secondary sources, D9).
- **Renderers.**
  - SVG and PDF fill the triangle (`f*`); R2000 writes `SOLID`.
  - The R12 CNC-safe profile writes fills as closed polylines (ADR-091), so the triangle reads as an outline there. That profile is kept deliberately: it is for CAM.
  - Goldens for every form: on the line, on the extension, turning to the leader's side, at either end of a lane and a radial dimension line, the attach-target check, a frame's arrow and extension, a frame under and beside a size dimension. DXF tests check the triangle's vertices in `SOLID` and R12 `POLYLINE`. PDF tests check the filled path and one page per sheet.

**Interaction** (`interact-leader.ts`, the overlay)
- **Handles.** A selected leader shows three: its attach point (only when it sits on a line), each bend, and an "add a bend" handle in the middle of the last leg. The text drags as before. They are hit before what is under the pointer and use the viewer's `SheetDrag` API like every other drag: one coalescing key, committed on release, and Esc or a cancel restores. A leader drag is one undo step: "Move leader", or "Bend leader" when a bend is added.
- **Snapping.** The triangle or arrow stays on the line it was attached to, and its text keeps its offset.
  - On a surface's line, the attach point is projected onto the line and snaps to the ends and the middle within 6 px.
  - On a dimension line, it takes the nearer end. Flipping ends mirrors the text and bends along the line, so the datum keeps pointing out of the dimension.
- **Inline alternatives** (WCAG 2.5.7), in the inspector: "Triangle (Arrow) along the line (mm)", "End of the dimension line" (Start or End), the text offset X and Y, "Straighten the leader", and "Attached to …".
- **Extension lines are drawn but cannot be stored yet.** The layout draws a triangle or arrow on the extension of a surface's line (`t` outside [0, 1], with a thin extension line from the outline, tested). But the contract documents `t ∈ [0, 1]` and the document validator refuses anything else. The drag, the inspector field and the import therefore keep `t` in [0, 1] (`storableAttachT`) until proposal 1 lands.

**Import** (planner)
- **A datum on a surface seen edge-on.** It is placed across its line, out of the material. Its clearance options keep the leader across the line: the middle, then 0.25, 0.75, 0.1 and 0.9 along it, each further out. A frame starts along the outward normal too.
- **A datum on a cylinder's axis.** If the part (or the import) has a diameter on the same face, or on an edge of it, the datum is placed after it, in that dimension's view, at the end of its dimension line (`dimensionLine`, `t` 0), in line with it. Frames bound by `appliesTo` still go under their dimension.
- **Option attach points.** `LeaderRequest.froms` (optional) gives each clearance option its own attach point.

**Coordination with the drag-performance work.**
- interact.ts has three small hooks: the datum and frame tools ask `dimensionAt` before the edge pick, `onPick` calls the surface functions, and the selected-leader handles are checked first. Its drags were not restructured.
- The new leader drags write through `updatePlacement` per pointer event, like the existing drags. When those move to the transient overlay (ADR-094 "Dragging"), these should move with them.
- The overlay draws the handles from `leaderHandlesOf`.
- `PlacedAnnotation.leader` (attach kind, attach point, its line, bends, text point) is new in the layout output, for the handles and the hooks.
- dimension-layout.ts is untouched. In layout.ts only `leaderGeometry` and the output types changed.

**Contract proposals for the lead** (not applied: contracts and document are lead-owned)
1. Let `LeaderAttach.ref.t` go outside [0, 1]. Below 0 or above 1 would put the triangle or arrow on the line's extension (ISO 5459 and ISO 1101 both draw it there). Widen the validator to, say, [-1, 2]. The layout and renderers already handle it.
2. A datum on a width's median plane: either `DatumFeatureAnnotation.appliesTo?: Id` (as frames have; refs may be empty), or a `'median'` `RefPoint` over two face refs. The kernel-client resolution needs it too.
3. Anchors of a curved face's outline in a view. A frame or a datum on a cylinder's surface (cylindricity, runout) would then attach to its silhouette; today a cylinder face anchors as its axis.
4. Optionally, `DrawingStyle.datumTriangle?: 'filled' | 'open'`.

**Bundle.** Initial route 236.67 kB gzip, unchanged (limit 250). Everything here is in the lazy drawing chunk.

### ADR-094 amendment: datum `appliesTo`, leaders on an edge's extension, leader drags as previews (2026-11-12)

Follow-up round on the drawing workstream, after the lead accepted proposals 1 and 2 (d0a48b4).

**Datum on a feature of size: `DatumFeatureAnnotation.appliesTo`.**
- **Document.** A datum with `appliesTo` may have no refs, as a frame may (`annotationRefsProblem`). `appliesTo` must be non-empty.
- **Rules.** The target must exist, else "The dimension this datum applies to no longer exists". It must also be a feature of size: a diameter, or a linear dimension between two refs measured from themselves (a width). Anything else is refused with "…not an angle dimension" (`refsDoNotFit`, provisional D9). Frame and datum share one check, `appliesToProblem`.
- **Deleting the dimension** leaves the datum's `appliesTo` in place, as for a frame. The datum then needs attention, never a silent rebinding.
- **Kernel client.** Datums with `appliesTo` resolve in the second pass, with the frames. Their memo key includes the dimension's resolution.
  - A missing or non-dimension target is unresolved (`/appliesTo`).
  - A suppressed dimension makes the datum suppressed.
  - A dimension that needs attention makes the datum need attention too: "The dimension this datum applies to needs attention".
  - No refs means no anchors; the layout reads the dimension's.
  - Golden test: `annotations.golden.test.ts`, "a datum on a feature of size".
- **Drawing tool.** Picking a width or a diameter makes `{ refs: [], appliesTo: <dimension> }`. The width is no longer refused. A diameter no longer looks up its cylinder by name: the dimension is the binding, so the datum follows any edit to it. A second datum on the same dimension is refused, and the existing one is selected instead. A frame's default datum skips datums bound to its own dimension.
- **Layout.** The datum sits in line with the dimension line (`dimensionLine`, `t` 0 or 1), as before. On a `ref` attach (no dimension placed) it falls back to the dimension's anchors, as a frame does.
- **Import.** A datum with `appliesTo` is placed after its dimension, in that dimension's view, in line with its line. If the dimension is not on the drawing, the datum is not placed (`noSuitableView`), because it is never drawn on a guessed face. Frames and datums bound by `appliesTo` with no refs are matched to views through the dimension's anchors. Frames had no view before this.
- **Inspector.** "On the feature of size of the 80 width (its median plane). It follows that dimension.", or "…no longer exists". Shown for datums and frames.

**Leaders on an edge's extension (`LeaderAttach.ref.t` outside [0, 1]).**
- **Storage.** `ATTACH_T_RANGE` is now [-10, 11], the validator's range, so `storableAttachT` only bounds the value.
- **Drag.** The attach handle slides past either end onto the extension. It still snaps to 0, 0.5 and 1 within 6 px.
- **Layout.** The extension line runs from the end, one extension gap off the outline, to the triangle's far corner (or the arrow tip) plus the overshoot. At `t` 0 or 1 nothing extra is drawn. Goldens for t = 1.2, −0.1 and −0.5, and for t = 0 with no extension line.
- **Import.** The datum options include the extension again, 8 mm past either end, clear of a dimension that runs along the same side.

**Leader drags are previews.**
- **Same path as every other drag.** The attach-point, bend and add-a-bend drags now use `previewDrag`, in its own module `preview-drag.ts` (re-exported from interact.ts, so leader drags import it without a cycle). Leader text drags already did, through the placement drag.
- **Per frame:** `placementPreview` (`DrawingBuild.relayout`) lays the leader out again and draws it in the transient layer. The stored placement and its React overlay group (`overlay:leader:<id>`) are hidden, and the handles and the line they slide on are drawn at their new places.
- **Release:** one `updatePlacement` ("Move leader", "Bend leader"), one undo step. A release that changes nothing writes nothing. Escape leaves nothing behind.
- **Followers (optional item 4).** `DrawingBuild.relayout(placement, moved)` lays a placement out against placements that were laid out again. A dimension being dragged now carries the leaders attached to it in the preview: a frame under its text, a datum on its line. The same applies under a leader drag.
- **Perf probe** (`e2e/perf/drawing-drag.perf.ts`), leader scenarios on the bracket drawing, with zero store writes and zero rebuilds during each drag:

| p95 per drag frame | desktop | tablet (2× CPU throttle) |
| --- | --- | --- |
| leader attach point, onto the extension | 7.8 ms | 10.6 ms |
| leader text | 6.7 ms | 10.8 ms |
| add a leader bend | 7.8 ms | 10.5 ms |
| worst over the whole probe | 9.3 ms | 13.1 ms |

**Fixes found on the way.**
- **The tabs lagged the document.** The merged branch's sheet-tab E2E failed: after an undo of a reorder, clicking tab 2 opened sheet 1. The tabs were drawn from the last *build* (`b.drawing.sheets`), and a build can arrive after the next click: the drag work holds builds during a drag and drops one that finishes meanwhile. Until it landed, the old order was on screen, and Playwright clicked the tab that was still second. The tabs (and the delete confirmation's contents) now read the document, so an add, rename, reorder or undo shows at once. The test is unchanged and passes.
- **`ensureExact` could return a stale exact build.** It counted an exact build as current when the model's key matched, even if the drawing had changed since (an undo of a drawing edit). The next draft build then replaced it, and on the tablet a circle pick right after `exact()` saw polylines.
  - `ensureExact` now also requires the build's drawing to be the document's.
  - `resume()` rebuilds held-back work at the quality it was asked for, so a refinement to exact edges does not fall back to the draft because a press came in meanwhile.

### ADR-094 amendment: datums and frames as drawn and moved (owner report, 2026-11-18)

Owner: "the datums are not moved correctly or correctly shown with leaders to surfaces or features of size". The bug was reproduced in the built app on the demo bracket: top and front views, mouse and touch, with screenshots before and after.

**Defects found.**
1. A datum on a surface turned its triangle to the side the leader left on, so dragging the letter box onto the part drew the triangle inside the material (golden "turns to whichever side").
2. Leaders left the triangle or arrow at whatever angle the box was at. A datum's first leg was slanted off the surface's normal or off the dimension line. A frame's arrow lay almost along the surface: dragged into the part, it pointed along the face line.
3. A datum on a radial diameter took the end nearer the pick. The pick is the value, so the datum took the end where the dimension's leader runs out to its text: the triangle sat on that leader and the letter box covered "Ø6". A linear dimension with its text pushed past an extension line had the same fault.
4. While a selected leader's text was dragged, its handles stayed where they were (the overlay was not hidden or redrawn). Handle previews also looked different from the overlay's handles.
5. The inspector's "End of the dimension line" switched the end without mirroring the text, so the leader crossed the whole dimension. "Triangle along the line" was still clamped to [0, 1] after the extension landed.
6. Every release rebuilt at draft quality: arcs became polylines and centre marks disappeared until the exact edges came back, about a second later.

Nothing was wrong with the following: one undo step per drag, Escape, the attach point staying on its line (including the extension), and the preview matching the commit up to that layout. A frame bound to a size (under its text) was already correct.

**Rules** (packages/drawing, `leader-forms.ts`, `layoutPlacement`'s leaders):
- **Triangle side.** On a plane seen edge-on, the triangle's axis is the face's outward normal as seen in the view (`outwardOffset`), whatever side the box is on. This follows ISO 5459 §5 and ASME Y14.5 §6.3: the base is on the outline or its extension, and the triangle is outside the material. On another line (an edge, an axis), it is still the leader's side. In line with a dimension line, it points out of that end.
- **Square first leg.** `leaderCorners(from, axis, toward, stub)` gives the leader's corners:
  - no corner when the box (or the first user bend) is on the axis;
  - one corner when it is off the axis ahead: out to its level, then across;
  - two corners when it is behind or closer than `stub`: out a stub, across, back.
  - The stub is one text height for datums and max(h, 2 arrow lengths) for frames.
  - This applies to datums on a line (both forms) and to frames on a plane seen edge-on. ISO 1101 takes the zone's width from the arrow's direction, so the arrow meets the surface square.
  - Corners are not stored. They follow from the layout, so a moved box never leaves a stale corner. User bends are kept after them.
  - `LeaderGeometry` gained `axis`, `path` (the leader as drawn) and `layout`. "Add a bend" sits on the last leg as drawn.
- **Free end.** `dimensionTextEnd(line, textBox)` is the end its text's centre lies beyond; `freeDimensionLineEnd` avoids it. Several places use it:
  - The datum tool picks the free end.
  - The attach drag refuses the taken end (no edit).
  - The inspector's end switch refuses it with a toast. Otherwise it mirrors the text like a drag does (`flipDimensionLineEnd`, shared with the drag).
  - The layout draws a datum *stored* at the taken end at the free one, mirrored, and reports that layout as `leader.layout`. Drags, arrow keys and the inspector start from it (`drawnLeaderLayout`), so the next edit stores what is on the sheet. Existing drawings are therefore corrected without a migration. Nothing topological is guessed: `t` is presentation.
- **Snap.** A letter box or frame released within 6 px of its leader's axis (and with no bends) lands on it (`snapToAxis`), so the leader is straight rather than jogged by a fraction of a millimetre.

**App** (apps/web): a text drag of a selected leader hides `overlay:leader:<id>` and draws the handles at their new places. Preview handles use the overlay's look (filled attach, dashed "add a bend"). The drawing kernel client answers a draft request with the cached exact projection of the same view when it has one. A placement-only edit then rebuilds with the same arcs and centre marks. The build is still marked draft, and the refinement that follows is a cache hit.

**CI race: a build counted mid-drag (dev b217da9, the detail circle's radius drag, `builds` 9 for 8, on both tries).**
- The hold itself was sound. The only place a build is delivered checks `held` after the pipeline returns, so a build that finishes under a drag is deferred. A unit test (`controller.test.ts`) forces exactly that and passes on the old code too.
- The extra build came from upstream, between the test's count and its press. The controller rebuilt on *every* `wb.regen` notification. The regen view is set again for each pass of the same model: coarse, fine, the deferred mass fetch (`onMass` sets it even when nothing changed), and a drawing-only edit regenerated from the cache.
- On a slow runner one of these landed after `exact()` had settled. It delivered a needless draft build (then a refinement), and the test counted it.
- **Fixes.**
  - The regen subscription rebuilds only when `regenInputKey` changes. The key covers the source, the model key (drawings aside), the part, the body count, the failed-feature count and the mass (shown in the title block).
  - `ensureExact` is satisfied only when nothing is queued (no timer, no build in flight or held back). Before, it returned while a scheduled draft was about to replace the exact build. Exports and tests now wait for that build.
- Unit tests fail on the old controller (same-input regens rebuilt; `ensureExact` returned early). The E2E assertion is unchanged.

**Not changed.** The R12 profile still writes the filled triangle as an outline (ADR-091). A datum on a linear dimension whose arrows are outside overlaps the outside arrowhead at that end. ISO 5459 allows the triangle to replace that arrow, but the dimension is laid out before the datum and does not know about it. This is a known limit.

**Tests.**
- Goldens (`leader-forms.test.ts`): the triangle out of the material with the box inside the part, replacing the old "turns to the leader's side" golden, which pinned defect 1; corners ahead, behind and after a user bend; a datum stored at a radial diameter's text end drawn at the free end with its layout reported and its box clear of the value; in line then a corner on a lane dimension; a frame's arrow square to the surface; and the helpers.
- Web units: the taken end refused by the drag, the drawn layout, "add a bend" on the drawn last leg, and the inspector's end switch; the kernel client's exact-for-draft cache.
- E2E (m4-drawings): every move of a surface datum, a datum on a width, a datum on a Ø6 and a frame on a surface, with the mouse. Each drag stores nothing until release and is one step with its label; the preview's shapes equal the committed ones (`drawnShapes`/`sameShapes`, 0.01 mm); Escape leaves nothing; undo and redo work.
- E2E (m4-touch): the same for a finger, for the letter box and for the triangle onto the extension.

## ADR-095: M4.1 drawing pick gaps: construction refs, named section edges, extremes, torus radii (2026-11-12)

**Context.** The M4 certification suite placed 78 of 94 specified dimensions; 16 are named gaps (`apps/web/e2e/support/reference-drawing-gaps.ts`, PLAN M4.1). The owner asked for all 16.

**Decision.**

1. **Construction refs.** Origin planes/axes, sketch origins and axes, sketch points, plane/axis/point features and a new `F<pattern>:pitch` (pitch circle of a circular pattern of holes) are valid `EntityRef` names. They are drawn on a view as thin chain lines only when a placement there uses them, and offered as transient pick targets while a picking tool is active. Their geometry comes from `annotationAnchors`, projected in TS: no kernel change. Model edges outrank construction items in a hit. `F<p>:pitch` resolves only when every instance is a hole at one radius about the pattern axis; otherwise it is unresolved with an error, never guessed. No persisted per-view construction list (can come later as `ViewBase.construction`).
2. **Named section edges.** `ProjectedCurve.cutFace`: an edge of a cut face carries the persistent name of the model face the cut passes through along it (the cut face's other neighbour in the cut result, computed in the drawing kernel from the edge's face ancestors). A pick on it refs that model face, so dimensions in a section re-resolve like any face ref. Steps between cut segments, and edges whose neighbour is not exactly one named face, have none. `planDimension` sets a `direction` only when edges are exactly axis-aligned (1e-6), so a drafted wall measures its true normal thickness.
3. **Draft angles.** `at: 'axis'` on a planar face in an angle dimension is the face's normal. A draft angle is refs [drafted face, neutral face] at ['self', 'axis'].
4. **Extremes.** `RefPoint` gains `min` / `max`: an entity's extreme point along the dimension's `direction` (linear and ordinate only; a rule flags anything else). A diameter in linear form is refs [c, c] at ['min', 'max'].
5. **Torus radii.** `AnnotationAnchor` gains `torus`. A fillet at a shaft step, whose outline comes back as a B-spline, gets a radius on its torus face; the layout draws it on the meridian on the side of the stored leader angle.
6. **Centre to centre.** The Dimension tool waits for a second pick after a circle: the same circle again gives its diameter (Alt: radius), another circle the centre distance.
7. **Tangent and hidden lines** are pickable when the view draws them; visible outranks hidden at equal distance. The default tangent display does not change.
8. **Spec-side, two parts (lead decision, reported to the owner):** rp04 `boss_up` measured a level the part had only partway through its history, and rp10 `slot_x0` a slot centre the finished part has no entity for. Neither can be made without inventing a reference. The reference parts gain the honest model entity a designer would add: rp04 a reference plane `boss_lvl` at the push/pull's start level, rp10 a construction centre point in the slot sketch. The dimensions are then made from those.

**Consequences.** One drawing-kernel change (cut-face naming; CI build). Imported dimensions that already ref sketch origins or axes now draw their centre lines (golden churn). SCHEMA_VERSION stays 4: `RefPoint` only widens.

### ADR-095 amendment: workstream C, the drawing side of the pick gaps (2026-11-12)

**Construction geometry.**
- `constructionQueries(part)` (packages/drawing, pure) lists the candidates in a fixed priority: origin O/X/Y/Z, then history order (each sketch's `@origin`, `@x`, `@y` and its standalone points, plane/axis/point features, circular patterns' `:pitch`). Suppressed features are left out. A standalone point is a construction point or one no curve uses as an end, a centre, a pole or a through point; a profile corner is a model vertex and is not offered.
- `ConfigDataSource.make` asks for them with one `annotationAnchors` call, in the regen's slot before it closes, so the candidates are memoised with the regen result like the shape. A failed call offers nothing.
- Projection (`projectConstruction`): lines and axes seen end-on are skipped, planes not seen edge-on are skipped, a pitch circle is a circle face-on and a line across side-on. Lines are spanned across the view's projected part bounds plus 3 sheet mm (`CONSTRUCTION_OVERRUN`); a line that misses them is not shown. Points are a small cross.
- Dedupe (`constructionShapes`): identical geometry (same infinite line, point or circle within 1e-5 mm in the view plane) keeps one shape, the first by priority. Names are never merged: the kept shape's exact name is what a pick stores.
- Pick targets are shown only by the measuring tools (Dimension, Angle, Ordinate, Reattach). Datums, frames, finishes and notes need a surface, so they are not offered construction geometry, and their picks ignore drawn construction items.
- `buildDrawing` draws used construction refs from each placement's resolution anchors (`usedConstruction`), role `center`, source `view.construction`. A ref without an anchor draws nothing. Which names count is `isConstruction` (default: every construction name except non-origin sketch points; the app adds the standalone points), so imported sketch dimensions that ref a profile corner do not grow crosses.

**Picking.**
- Ranks in `hitTest` (packages/ui): model edges and cut edges 1, face outlines and other view items 2, construction 3, so a model edge always outranks construction. Within a rank, items closer than 1e-3 sheet mm are a tie, decided cut edge, then visible, tangent, hidden.
- `viewHit` (the picking tools) now considers only pickable view items (an edge, a face outline, a cut edge, construction). A view label or a cutting-plane line no longer swallows a pick near an edge.
- `pickEdge` takes `by: 'cut'`. It accepts tangent and hidden runs when `curveRole` says the view draws them. Among runs of one name it takes the nearest; at equal distance, visible before tangent before hidden. Distance to a spline, ellipse or polyline run is measured on its flattened run. Before, it was Infinity, so a fillet face's arc always beat its spline outline.
- A cut pick is `EdgePick { name: cutFace, ref: 'face', cut: true }`. A section's cut edge is also accepted by datums and frames as its face seen edge-on.

**Dimension tool.**
- A circle waits for a second pick. The same circle again (same name, view and ref kind) gives its diameter, with Alt a radius, with Shift the circle's size in linear form. A construction point also waits.
- Linear form: refs [c, c] at ['min', 'max'], direction the view's x or y. The axis is the one along which the second click lies further from the centre. The layout is a lane beside the view.
- Two cut edges of one face, parallel and apart (|cross| > 1e-6), are its diameter. Collinear ones, and non-parallel ones, are refused with the reason.
- `exactAxis` (1e-6) replaces the 0.98 snap everywhere in `planDimension`: two lines, a circle or point and a line, and a side-on face's two outlines. Off-axis picks get no `direction` between lines (natural separation) and an `offset` layout.
- A centre or construction point to a line always stores a `direction`: the view axis when exactly aligned, else the line's in-view normal. The kernel-client then never measures the 3D distance. A construction point is measured at `self`, a circle at `center`.
- A first pick on a curved outline that is not an arc, but has a face, asks `annotationAnchors({ ref: face, annotationKind: 'radius' })`. A torus, circle or sphere (point) anchor stores a radius on that face. On a torus the leader angle points at the picked side, so the layout picks that meridian. Anything else is refused, naming the face's shape.

**Angle tool.** Shift on the second pick, or the inspector's **From the normal of the second face** switch, stores at ['self', 'axis']. The second pick must be a cut edge, a face seen edge-on; a model edge is refused with the reason. The switch is shown for any angle whose second ref is a face.

**Inspector forms.** **Form: Ø / ↔ linear across / ↕ linear across** is shown for a diameter with one ref, and for a linear [c, c] at [min, max] whose direction is the view's x or y. Sourced (driven) annotations are excluded.
- `setDiameterForm` rewrites the annotation in place (same id; tolerance, stated value and text kept) and its placement, under one coalescing key, then commits: one undo step.
- Back to Ø is radial when the circle is seen face-on, else it keeps its lane.

**Layout.**
- min/max feet: `extremePoint` (a circle's tangent point along the direction, the centre when the direction is along its axis, else the anchor's lowest or highest point). B returns min/max anchors as points already at the extremes, which pass through unchanged.
- Torus radius: `torusMeridian`; seen along its axis it is not measurable in the view.
- A planar face at `axis` in an angle: its leg is the projected normal from where the edge-on lines meet, turned to the other leg's side, drawn as an extension line.

**Test hooks.** `edges(viewId, { construction? })` lists every pickable curve the view draws, with `role`, `edge`, `cut` and spline-like kinds. Visible named curves come first, in their old order, so existing callers see the same first entries. Construction candidates come only on request. `hit()` picks as a measuring tool does. `projection()` carries `cutFace`. `state().construction` lists the used construction refs drawn on the sheet.

### ADR-095 amendment: one rule for round outlines (2026-11-12, lead)

A curved outline that is not an arc (a fillet's torus, or a piece of a sphere's outline that HLR returns as a B-spline) used to give a radius on one pick, while an arc waited for a second pick. Under load the certification driver's first click on a sphere sometimes landed on a spline piece and made a radius where a diameter was meant, and the driver undid it and retried. That masked a product inconsistency, so it is fixed in the product and the retry is gone: a spline outline waits like a circle, and a second pick on the same entity *or on any piece of the same face's outline* (arc or spline) is the same round thing. With an arc among the picks it is the circle flow (diameter, Alt radius, Shift linear across); with spline pieces only it is a dimension on the face: diameter, Alt radius, and a torus always its radius. A spline followed by anything else is refused with the reason. Unit tests in `apps/web/src/drawing/m41-picks.test.ts`.

## ADR-096: 3D mice (6-DoF controllers) via WebHID (2026-11-12)

**Context.** Owner report: a 3D mouse in desktop Chrome/Edge zooms (its driver turns push/pull into wheel events) but does not pan or rotate. PLAN M4.5.

**Decision.**

1. **One motion event.** `MotionSample` (screen axes, rates in [-1, 1] after dead zone, sensitivity, inversion, dominant-axis filter) goes to `InteractiveViewport.motion()`, which drives the same navigation as the mouse: rotation about the mouse orbit's pivot rules and orbit mode, translation as pan, z as zoom toward the surface under the cursor. Motion is ignored while a pointer gesture is in flight. Rates are integrated over real elapsed time, capped.
2. **WebHID adapter in Wren's own code** (packages/viewport, pure report parsing plus a thin `navigator.hid` layer). Device ids are plain data. Pairing is a one-time permission from Settings (a user gesture); granted devices reconnect on load. Both report layouts are parsed: separate translation (id 1) and rotation (id 2) reports, and the combined 12-byte report; buttons from report id 3.
3. **Wheel double-counting.** A vendor driver that emulates the wheel would zoom twice while WebHID is live; while a 3D mouse is live, wheel events that arrive with motion within the same ~100 ms and no pointer movement are dropped, and the diagnostics panel says how to turn the driver's emulation off.
4. **Buttons map in Wren** (`MotionButtonCommand`, keymap editor), not through vendor per-app profiles. Settings are per device, like other navigation settings.
5. **Never silent.** `MotionInputState` drives a diagnostics panel: unsupported browser, not paired, disconnected, no reports (a driver may hold the device; how to fix), live with axis bars and buttons.
6. The vendor's own JS/driver bridge and a spacenavd WebSocket bridge stay P2 (PLAN M4.5).

**Amendment (UI, 2026-11-12).**

- **Where it lives.** Settings, Navigation gains a "3D mouse" section; the diagnostics panel is a "3D mouse" tab of the same Settings panel (also the palette command "3D mouse diagnostics"); the button mapping is a section at the end of the keymap editor (`KeymapEditor` takes a `footer`). All inline, no dialogs. Panels are in `packages/ui/src/panels/MotionPanels.tsx`, persistence and the mapping in `packages/ui/src/logic/motionSettings.ts`; the app side is `apps/web/src/app/motion.ts`.
- **Device-local storage**, like `wren.navigation`: `wren.motion` (settings, sanitised and clamped) and `wren.motionButtons` (button number to command). Not per physical device model: one set per browser profile, which is the same scope as the navigation settings.
- **The UI codes against a structural `MotionInputLike`** (the agreed `MotionInput` plus an optional `onButton(listener(button, down))`), so `packages/ui` never imports the viewport. Without `onButton`, presses are derived from `buttons` edges in the roughly 10 Hz state feed, which can miss a tap shorter than one tick; the device layer should offer `onButton` for exact presses.
- **Button numbers are discovered live:** the list shows buttons 1 and 2 plus any pressed so far or mapped. Unmapped buttons do nothing.
- **A button's radial menu** opens at the last pointer position (the canvas centre if none), like the key; pressing the button again closes it.
- **Axis bars use `role="meter"`** on a div (signed bar from the centre), since a native `<meter>` cannot draw from the middle.
- **Test hook:** `__wrenApp.motion.attach()` plugs in a fake `MotionInput` for E2E and `window.__wrenMotionFake` drives it.

### ADR-096 amendment: the device and viewport half (2026-11-12)

- **Where.** `packages/viewport/src/motion/`: `report.ts` (pure parsing and conditioning), `devices.ts` (id table), `hid.ts` (`createMotionInput`, WebHID layer), `integrate.ts` (rate x dt, session, wheel echo rule), `nav.ts` (applies motion to the camera). App: `motion-device.ts`, loaded by `regen-view.ts` only when `'hid' in navigator`, 1.5 s after the viewport is ready; it calls `wb.setMotionInput`.
- **Axis mapping** (device frame: x right, y toward the user, z down) to screen: `t = (x, -z, y)`, `r = (rx, ry, rz)`. Push right = +t.x, pull up = +t.y, pull toward you = +t.z, tilt forward = +r.x, tilt right = +r.y, twist clockwise = +r.z. The rotation signs are assumed "natural" and the report layouts are from the published formats, not captured from hardware: this is on the owner's real-device checklist; per-axis invert fixes a model that differs.
- **Conditioning order:** dead zone (rescaled to reach 1), dominant axis, rotate/translate switches, invert, sensitivity, clamp.
- **Viewport sense.** r.x > 0 tips the model's top away from the viewer (mouse orbit dragged down); r.y > 0 turns it right (drag right); r.z > 0 turns it clockwise on screen. Turntable cannot roll, so r.z adds to the yaw there; trackball rolls. Full deflection: 2 rad/s x `rotateSpeed`, one view width per second (measured at the pivot's depth), distance x e^1.2 per second.
- **Sessions.** A run of non-zero samples. The pivot (and zoom anchor) is resolved once at the start from the last pointer position over the canvas, exactly as a mouse orbit would (`resolveNavPivot`). Amounts are integrated per sample (dt capped at 50 ms, the first sample only starts the clock) and applied in one camera write per frame. A zero sample, 250 ms of silence, or any pointer press ends it. No easing, so reduced motion needs no special case.
- **Wheel echo.** A wheel event within 100 ms of non-zero motion and with no pointer move in that window is dropped. A wheel turn while the mouse moves is kept.
- **States.** `live` without `last` means opened and waiting for the first report; `noReports` is set 3 s after opening with nothing received, or at once when `open()` fails (a driver holds the device). `disconnected` after an unplug, or on load when `wren.motion.paired` is set and nothing is connected (`getDevices` lists only connected devices).
- **Test seam.** E2E defines a fake `navigator.hid` before load; its report bytes go through the real parser and adapter.

## ADR-097: the shell's start-up time is the gate; the initial-route JS cap is a 500 kB backstop (owner, 2026-11-12)

**Context.** PLAN §10 capped initial-route JS at 250 kB gzip as a proxy for "interactive shell within 1.5 s, cold, fast 4G, mid-range laptop". The cap was set by the lead, not by an outside constraint, and it became the thing optimised for: several ADRs (070, 075 and many bundle notes) exist only to stay under it, agents chased fractions of a kB against a 237 kB working target, and small panels were split into lazy chunks that flash "Loading…" on first open. Meanwhile a first visit downloads several MB of kernel Wasm (its own ≤ 6 s budget), repeat visits load the shell from the service-worker cache with V8's code cache, and roughly 250 kB more gzip costs about 0.2–0.4 s cold on fast 4G on a laptop (an estimate, not measured).

**Decision (owner).**

1. The release gate for start-up is the measured cold shell time-to-interactive (`apps/web/e2e/perf/shell.perf.ts`, fast 4G, budget 1.5 s × the CI factor of ADR-010), which already gates the deploy.
2. The initial-route JS cap becomes a **500 kB gzip backstop** (`apps/web/.size-limit.mjs`, bundle report). There is no tighter working target.
3. The structural rule stays: large editors and optional subsystems (drawings, simulation, 3D-mouse input, sync providers) load on demand, so start-up stays flat as Wren grows. Small panels no longer need to be split just to save bytes.
4. If the TTI probe starts failing, or real-device start-up regresses, trim the initial route first.

**Consequences.** Less engineering time on byte-shaving; fewer first-open loading flashes become acceptable to remove. The bundle report still lists every chunk, so growth stays visible.

### ADR-096 amendment: the owner's real-device check (2026-11-12)

- **Rotation signs.** On the owner's 3D mouse, the view's response to tilt forward/back and to twist (rotation about the vertical) was reversed. `deviceToScreen` now negates device rx and rz; tilt left/right is unchanged (not reported wrong). The per-axis invert settings still correct any further model differences.
- **Reconnect after a reload.** Paired once, the device was not there after a reload. Three hardening steps: (1) when the browser reports a device's collections, only the multi-axis interface (usage page 0x01, usage 0x08) is attached, never a sibling vendor-specific interface under the same product id; (2) the state follows the interface that is sending, not the first one granted; (3) a failed `open()` (another window or the driver holds it) is retried every 3 s, five times, and granted devices are rescanned when the window regains focus or becomes visible. Chrome does not keep a WebHID permission for some devices across a restart or an unplug (devices without a serial number), and only a user gesture can re-grant it, so the **disconnected** and **no reports** states now offer **Pair again**, and Settings says "Paired before, not connected now".

## ADR-098: orthographic view by default; perspective is a setting (owner, 2026-11-12)

**Context.** Owner: "our view shows too much perspective on the part. When I look on a hole straight on I shouldn't see the bottom of it." The viewport used a 35° vertical-FOV perspective camera only (ADR-046 era); ADR-090's overlay depth pull noted it was perspective-only.

**Decision.** `NavigationOptions.projection: 'orthographic' | 'perspective'`, default `orthographic`, per device like the other navigation settings, in Settings → Navigation and the command palette ("Orthographic view" / "Perspective view"). Every input behaves the same in both: wheel and pinch zoom toward the surface under the cursor (orthographic zoom changes the view height, anchored at the cursor), cursor-pivot orbit, pan with the cursor point staying under the cursor, fit with frame insets, standard views, the view cube, touch, Pencil and 3D-mouse motion. Picking (ID buffer and BVH rays), edge and silhouette rendering, the overlay depth pull (orthographic form: `clip.z += P[2][2] * delta`), section planes, markers and handle sizes (world-per-pixel) handle both. Switching keeps the same target and apparent size. Orthographic clipping planes are set from the scene bounds so nothing is cut when zoomed in.

**Consequences.** Visual baselines of the 3D viewport change once. Perf budgets unchanged.

## ADR-099: the tablet uses the desktop layout at touch size; the bottom sheet is for the phone only (owner, 2026-11-13)

**Context.** Owner: on iPad the slide-up sheet (shared with the phone) "always blocks the actual view when used, which is difficult for editing", and fewer layout variants should make future changes easier. The tablet shell (PLAN 9.1, Shapr3D-class) was a third layout: a tool rail, a floating bar and a peek/half/full bottom sheet for history, params and the inspector. About 13 app code paths and ~29 E2E files special-cased it, and it produced tier-only bugs (e.g. the lazy-shell remount in M4).

**Decision.**

1. Tablet renders the desktop shell structure with a `touch` density: top bar, collapsible left panel (feature tree, params), right context inspector shown while editing, floating command bar (`toolGroups`, as on desktop). 44 px targets and touch spacing come from the density, not a separate layout.
2. Where both docked panels would leave the view too narrow (portrait iPad, ~< 1024 CSS px), a side panel opens as an overlay over the view, one at a time, closed by a tap outside or its button; the viewport's frame insets follow what is actually covered (ADR-086) so fits stay framed.
3. Input stays touch-first on the tablet: gestures, Pencil, long-press, radial menu, context bubble, inline numeric keypad.
4. The phone keeps its bottom-sheet shell (review-first, too narrow for side panels).
5. App code stops branching on `tablet` for layout; remaining tier checks are about input or capability (tier-policy), not structure.

**Consequences.** Two layouts instead of three. Tablet E2E flows that drove the sheet are rewritten to the panels; tablet visual baselines are regenerated once. `DeviceTier` stays (input and capability policy still differ).
**Amendment (viewport implementation).** What was built, and what differs in orthographic.

- **One camera, a switched projection matrix.** `ViewCamera` (`packages/viewport/src/viewCamera.ts`) extends `PerspectiveCamera`; camera-controls, the wheel, orbit, pan, pinch and 3D-mouse code all keep working on position and target distance, unchanged. Orthographic only replaces the projection matrix, with the view height `2 * d * tan(fov / 2)` where `d` is the camera-to-target distance. Chosen over an `OrthographicCamera` (camera-controls then zooms by a separate `zoom` value, so the wheel's "slide the camera toward the anchor", the pinch dolly, the 3D-mouse zoom and the fit math would each need an ortho twin, and swapping camera objects drops controls state). With the view height tied to the target distance: switching is a pure matrix change that keeps the target and the size of what is at the target (no jump); scaling the camera position about an anchor scales the view height by the same factor, so the anchor stays under the cursor (wheel, pinch, 3D mouse); a pan of `w` px moves `w * 2 * halfHeight / height` in both. `setNavigation({ projection })` flips it; `syncProjection` (called before every render and before any ray or projection is read) keeps the matrix current.
- **The wheel's target depth.** In perspective the wheel moves the view-axis target to the anchor's depth (invisible); in orthographic that would rescale the view, so `zoomFrame` takes the current target distance and scales it by exactly the zoom ratio (`depthRatio`).
- **Clipping.** Orthographic near/far come from the scene bounds, not the camera distance: the scene centre's depth along the view direction plus or minus 10 scene radii (`orthoClipPlanes`; the ground grid reaches 9 radii). Near can be negative: the camera slides toward the cursor and can end up inside the part. Nothing is clipped at any zoom or orbit angle.
- **Picking.** Rays are parallel (`dir` = view direction) and start on the near plane (`rayAt`), so the BVH sees everything in depth range. Occlusion tests for edges, vertices and reference axes (`isVisiblePoint`) start straight back from the point along the view direction, just outside the scene's bounding sphere (`eyeFor`). `PickHit.depth` is the distance from the eye in perspective and from the near plane in orthographic (never negative; only the order matters). The ID buffer needs no change.
- **Overlay depth pull, orthographic form.** `clip.z += P[2][2] * delta` with `delta = max(0.005 * d, 4e-6 * (far - near))` (`orthoOverlayDelta`): the same 0.5 % of the zoom distance as perspective, never below about 60 steps of a 24-bit depth buffer. Two shader uniforms (`overlayDepthBias` for perspective, `overlayDepthDelta` for orthographic, the other is 0), so one compiled material serves both and switching does not recompile. `coplanar.spec.ts` pins both forms on every backend.
- **World per pixel.** `worldPerPixel(depth, p11, h, orthographic)` ignores depth in orthographic (handles, pan, 3D-mouse pan). Constant-pixel dots and labels: three's node sprite decides on the camera *object's* type (not the matrix) and multiplies `sizeAttenuation: false` sprites by view depth, which is wrong for a `PerspectiveCamera` with an orthographic matrix (first version drew screen-filling dots). `constantPixelScale()` divides the depth out again in orthographic via a shared uniform, so the CPU-side `px * 2 / (height * P11)` is the size in both.
- **One module.** Everything that depends on the projection lives in `packages/viewport/src/projection.ts` (plus the pure helpers in `views.ts` and `ViewCamera`): `syncProjection`, `screenRay`, `cameraWorldPerPixel`, `fitDistanceFor` / `fitInsetFrameFor` / `insetPanFor`, `zoomFrameAbout`, `inFrontOfEye`, `eyeFor` / `depthFromEye`, `applyProjectionUniforms` (the depth pull), `pixelScaleP11`, `projectionKey`. Callers never read `camera.fov` or `camera.orthographic`; a third projection touches that module and `ViewCamera` only.
- **Pivot and visibility.** In orthographic a point behind the camera plane but inside the clip range is on screen, so the orbit pivot's "in front" test is "inside near and far" (`PivotProjection.front`), and `worldToScreen(...).visible` likewise. The axis fallback pivot may sit behind the camera position.
- **Fit.** The orthographic fit uses `tan` where perspective uses `sin` (`fitDistance(..., orthographic)`): the bounding sphere's radius exactly meets the limiting half extent instead of leaving the perspective foreshortening margin, so an ortho fit is about 5 % closer. Insets, `zoomTo`, `keepInView` use the same per-pixel scale in both.
- **Shading.** The grid's grazing fade uses the camera's back axis instead of the direction to the camera. Body specular still uses three's per-fragment view vector (it does the same for its own `OrthographicCamera`); the difference is not visible on matte CAD materials.
- **Tests.** `packages/viewport/e2e/projection.spec.ts` runs the navigation, picking and overlay assertions once per projection, plus the owner's case (a block with an off-centre blind hole, top view: zero hole-wall pixels in the ID buffer in orthographic, walls present in perspective). `coplanar.spec.ts` and `references.spec.ts` run in both. Unit tests: `packages/viewport/test/projection.test.ts`. Orthographic and perspective frame times are the same within noise (the matrix is the only difference). Visual baselines: the 3D viewport has no compared screenshots; the 12 `m35-*-nav-*` Settings gallery baselines in `packages/ui` changed (the new View section) and were updated once.

### ADR-098 amendment: a shown sketch's regions never win over a nearer body face (2026-11-13, lead)

Found when merging: in orthographic, clicking a part's top face while its sketch was shown beside a feature being edited selected the sketch region underneath (regions outrank faces and were never occlusion-tested). Perspective had the same latent bug; its diverging ray just missed. When no sketch is being edited, a region hit farther along the pick ray than the face under the pointer is dropped (`picking.ts`). Viewport E2E in both projections (`projection.spec.ts`: hidden under the face never wins; above the face still wins); it fails without the fix in both.

### ADR-098 amendment: hits stacked at one screen spot resolve by depth (2026-11-13, lead)

CI on the orthographic view failed twice for one cause: an orthographic view straight onto a face stacks edges at different depths on one screen line (a plate's top and bottom front edges seen from above). The app treated them as a tie and opened "Which one?" (iPad tutorial: nothing selected), or took whichever came first (rp07: Convert projected the wrong edge). Perspective separated them by a fraction of a pixel. `resolvePick` now: (1) among hits within half a pixel of each other, the one nearer the eye wins; (2) the chooser only offers hits at the same depth (an edge and its vertex, a seam on a silhouette), since a hit clearly behind another at the same spot is hidden by it. Unit tests in `apps/web/src/selection/pick.test.ts`.

### ADR-099 amendment: how the tablet uses the desktop shell (2026-11-13)

- **One shell, two densities.** `DesktopShell` takes `tier: 'desktop' | 'tablet'`; `tablet` means touch density (44 px targets, 56 px top bar, no resize handle, 48 px flyout rows, the command bar centred in the free area). `TabletShell` and the tablet use of `ToolRail` are gone. `AppShell` keeps its lazy-load fix for the phone only (`PhoneShellHost` fixes the component type at mount); the desktop shell is in the initial route, so the tablet no longer has a lazy chunk at all.
- **Docking threshold (measured).** Both panels dock only if the view keeps at least **480 px** (the command bar is about 330 px, plus chips and the view cube): `DOCK_MIN_WIDTH` = 480 + 16 padding + 288 tree + 296 inspector + 16 gutters = **1096 CSS px** (`logic/dock.ts`, unit tested). So 1180 (view 564) and 1366 dock; 1024, 834, 820 and 744 overlay. Desktop always docks. The drawing route's side panel docks from 888 (56 rail + 352 panel + 480).
- **Overlay behaviour.** Below the threshold a panel slides over the view (the view does not resize), one at a time: opening one closes the other. It closes by its top-bar button, Escape (focus returns to the button), or a tap on the scrim outside. The scrim swallows that tap, so it never also selects. The inspector opens by itself while editing (a new feature, Measure, Section, a feature picked in the tree) and closes when that is done (`revealInspector(auto)` / `restoreSheet`); a feature picked in the tree hands the overlay from tree to inspector. The top bar drops labels to icons in overlay mode (`in-data-[narrow]`) so it fits 744.
- **Frame insets.** The shell reports the covered width per animation frame (`onOverlayInsets`); `framing.ts` passes it to `setFrameInsets`, so the camera trucks the model into the free area (zoom and orientation untouched, no re-fit, ADR-086 amendment) and fits (`fitAll`) frame in the free area. Docked panels resize the canvas and send nothing. The command bar and chips follow the free area through `--cover-left/right`.
- **State.** `ui.inspectorOpen` (desktop starts open, tablet closed) replaces the tablet's sheet snap and tab; `sheetSnap`, `sheetTab` and `onSheetHeight` are phone only.

## ADR-100: M5 STEP AP242 PMI exchange first; 3D MBD display second (owner, 2026-11-18)

**Context.** Owner: "Proceed with the STEP model dimensions and tolerancing." PLAN M5 has two halves: exchanging annotations in STEP AP242 (semantic + presentation PMI) and showing/editing them in 3D (MBD mode).

**Decision.**

1. **Exchange first (M5a).** Contract `packages/contracts/src/pmi.ts`: the worker resolves annotations to an index-based neutral description (`PmiExportItem`: dimension, datum, geometric tolerance; targets as body/kind/TopExp index; optional presentation polylines on an annotation plane); the kernel façade builds the XCAF document (`XCAFDoc_DimTolTool`) and writes AP242 with `STEPCAFControl_Writer`. `ExportOptions.pmi` turns it on; `exportPart` returns a `PmiExportReport` (exported count, skipped with reasons: needs attention, unsupported, unresolved). Import returns `PmiImportResult` (items + per-entity issues) on the imported bodies' indices; the app maps them to annotations on the import feature's face names. Annotation ids travel as PMI entity names so Wren round trips keep identity.
2. **Presentation** is generated in TS from the M4 layout code (lines + stroked text), never hand-built in C++.
3. **MBD 3D display (M5b)** follows once exchange is validated: annotation planes, saved model views, viewport rendering and picking.
4. **Validation:** Node round trips through the real kernel (counts, types, values, targets), NIST MBE PMI models imported with their issues listed, `docs/PMI_VALIDATION.md` for the NIST STEP File Analyzer and a third-party CAD check (owner's checklist).

### ADR-100 amendment: what OCCT 8.0.1 does with AP242 PMI (2026-11-18, kernel workstream)

- **Identity.** The writer hard-codes CAx-IF names for dimensions and writes empty names for tolerances and datums, so the annotation id travels in the presentation (`draughting_callout`) name and the `shape_aspect` name (`PMI <id>`). Without presentation PMI, ids do not survive a round trip. `PmiImportItem.annotationId` is therefore optional; `name` carries what the file holds.
- **ISO 286 grade bug.** `STEPCAFControl_GDTProperty::GetLimitsAndFits` writes the grade +2 (IT7 → "9"); the façade rewrites grades after transfer, guarded by `OCC_VERSION_HEX <= 0x080001`.
- **Angular deviations** come back in the file's angle unit; the import converts using the file's own unit.
- **Reader limits:** datums are read only through tolerances that reference them (others are reported as issues); a lower deviation above nominal comes back negated (absolute value read).
- **Report notes:** `PmiExportReport.notes` carries caveats (STEP holds one fit class per dimension: H8/f7 writes H8).

### ADR-100 amendment: the TypeScript side of the PMI exchange (2026-11-18, io workstream)

- **Where.** Pure mappings in `@wren-cad/io/pmi` (annotation → `PmiExportItem` and `PmiImportItem` → annotation, the export plan and report, a STEP PMI entity census). Presentation in `@wren-cad/drawing/pmi` (new modules only: `layoutView` is called, never changed). The worker side in `packages/kernel-client/src/regen/pmi.ts`, loaded on demand; the only place that names the façade is `src/pmi-facade.ts`. The app's report UI is a lazy chunk; the initial route is unchanged in practice (238.9 kB of 500 kB gzip).
- **Targets, never guessed.** Each ref is resolved with the annotation rules themselves (`annotationRefTargets`: the same `refGeometry`, kind and point qualifier as `resolveAnnotations`) on the latest `main` regen, then mapped to `{ body: index in the exported shapes, kind, index: TopExp + 1 }`. A frame or datum on a feature of size (`appliesTo`) takes its dimension's faces. Refs to sketch entities, sketch points, origin and reference geometry have no sub-shape: the annotation is skipped with that reason. **Consequence:** dimensions promoted from sketches by "Import model annotations" (refs `S…:p(…)`, `S…:e(…)`) are not exported. Mapping a sketch entity to the face its feature swept from it would be a rule of its own; left to the lead (see the report).
- **Values and tolerances.** Values are `AnnotationResolution.value` (absent unless `ok`); deviations are the annotation's `Expr`s evaluated in the exported configuration's scope. `basic`/`reference` are written untoleranced and `limits` as deviations, each with a note; anything the contract cannot carry (SØ, zone modifiers, projected/unequal/per-unit zones, all around, common datums, more than three datums) skips the frame with the reason, and a frame whose datum is skipped is skipped too. The worker's report and the façade's are merged (`exported` from the façade; skipped and notes from both).
- **Presentation.** The annotation's first placement in a drawing view of the exported configuration (base, projected, section, iso, detail; by id), laid out by the M4 code, curves flattened at 0.02 sheet mm, text stroked from Osifont's glyph outlines exactly where the PDF writer puts it, lifted onto the view's plane through the first anchor. Without a placement: a named model view chosen from the ref geometry (measured direction true length, circles face-on, datum faces edge-on) and a default placement. A layout that needs attention gives semantic PMI only, with a note. The font is fetched in the worker once, lazily.
- **Import.** A STEP import feature reads its PMI with its shapes (`importShapesWithPmi`, cached with the raw shapes). `importedPmi(partId, featureId)` maps targets to the feature's own names by running the kernel `import` op on each source body alone (the names are per body), with fingerprints, so the annotations resolve exactly. The app adds them in one undo step with `origin: { kind: 'import', file }`; ids are the PMI names when they are unused Wren ids, else new. Datum letters bind to the file's datums, then the part's, else stay `{ label }` (needs attention, noted). `nominal` is set from the file's value. When the kernel reads no PMI but the file has some (census), the report says so.
- **Proposed contract changes** (not made): dimension `direction?` and `at?` per target (`XCAFDimTolObjects_DimensionObject::SetDirection`/points), a `qualifier?: 'basic' | 'reference'`, `ModelingApi.importedPmi`, and `debugPmiFacade` stays E2E-only on the worker.

### ADR-100 amendment: NIST import recovery and contract v2 in the façade (2026-11-23, kernel workstream, ADR-101 phase 1b)

- **The STEP model is read where OCCT 8.0.1's XCAF reader drops what the file states** (`src/whittle_pmi_step.cpp`), never to guess: (1) a datum feature's faces given by an `item_identified_representation_usage` other than a `geometric_item_specific_usage`; (2) a typed `SET_REPRESENTATION_ITEM((…))` list, which OCCT's parser stores as one null item, read from the file text for that entity only; (3) datums no tolerance references (OCCT reads datums only through frames), their presentation through OCCT's own `readAnnotation` (external linkage, in no header; declared for `OCC_VERSION_HEX == 0x080001` only, otherwise reported `presentationNotRead`); (4) the `orientation` placement of a linear distance; (5) dimension modifiers in a `compound_representation_item` (same null-item parse); (6) complex GD&T entities OCCT has no class for (they vanished without a trace).
- **Datum without faces of its own.** Two presentation links are read: a shape aspect associated with the datum symbol's callout, and the tolerance or size dimension the symbol is attached to (`draughting_callout_relationship`, an undefined entity in OCCT 8.0.1). If both exist and name different faces, the datum is not imported (`datumAmbiguous`); a location dimension has two sides and gives none. A datum defined only by datum targets stays lost (`datumTarget`, a new annotation kind, ADR-101).
- **Linking an XCAF label to its STEP entity.** OCCT creates dimension and tolerance labels in entity order, so the first unmatched entity of the same kind and type on the same faces is the label's. Used for the direction, unparsed modifiers and the projected height; a direction that cannot be matched is reported (`directionNotRead`). Two OCCT traps on the way: `XCAFDimTolObjects_DimensionObject::GetDirection` always returns true ((1, 0, 0) when unset), and `NCollection_Sequence::Append(sequence)` splices (empties) its argument.
- **Not on the solid.** A target outside the returned bodies but in the document's free shapes is supplemental geometry beside the solid (`supplementalGeometry`): the import returns solids only and never moves an annotation onto a nearby edge.
- **No value.** A dimension without a `dimensional_characteristic_representation` has nothing to read; reported with its type and presentation name (`noValue`).
- **Contract v2 encodings.** Direction: the CAx-IF `axis2_placement_3d('orientation')` (direction as `ref_direction`) added to the linear distance's representation after transfer (OCCT writes it only for its unnamed oriented form, which other systems cannot type). Basic / reference: the CAx-IF dimensional note `theoretical` / `auxiliary` (a tolerance given with them is not written, noted). `at` and the ordinate form: Wren descriptions (`wren measured points`, `wren dimension form`) with an export note; another system reads a linear distance between the faces. Spherical: spherical diameter / radius, and the `spherical` zone form. Zone modifiers: XCAF modifiers; SZ is written as separate requirement (noted) and read back `approximated`. Projected: a `projected_zone_definition` added after transfer; on import its height is read from the entity (OCCT's value is scaled by its cascade unit). All around: an `all_around_shape_aspect` added after transfer (OCCT's writer drops the modifier). Unequal: not writable (no class in OCCT 8.0.1), written without it with a note. Triangles: faces holding a triangulation, written as `complex_triangulated_surface_set`, read back from the presentation's faces.
- **Writer bugs fixed after transfer.** With no dimension in the export, OCCT 8.0.1's `writeDGTsAP242` has no representation context: the presentation draughting model gets none (Write fails, so frames-only exports fell back to geometry only) and the tolerance values, written in mm, are tagged with a new `SI_UNIT(.METRE.)` (a 0.1 mm zone read as 0.1 m by other systems). The façade gives the draughting model the GD&T geometry's context and relabels those measures with its units. Entities added after transfer are each added to the model (OCCT's shared lists for zones and projected definitions miss members).
- **Issue codes** (contracts `PmiImportIssue.code`, severity in brackets): `targetNotInBodies`, `supplementalGeometry`, `noGeometry`, `wholeBody`, `noValue`, `noData`, `unknownType`, `notRead`, `readFailed`, `datumNoGeometry`, `datumAmbiguous`, `datumTarget`, `datumUnlabelled`, `presentationEmpty` (lost); `unsupportedEntity` (lost, or approximated when a tolerance without datums is read from the entity), `instanced`, `angleUnit`, `fitClass`, `fitAndDeviation`, `dimensionNote`, `dimensionForm`, `pointQualifier`, `qualifierWithTolerance`, `dimensionModifier`, `connectionPoints`, `toleranceModifier`, `separateRequirement`, `datumReferenceUnlabelled`, `datumModifier`, `datumFrameLength`, `directionNotRead` (approximated); `filledPresentation`, `presentationNoPlane`, `presentationNotRead` (cosmetic).

## ADR-101: Order after M5a, shared building blocks, PMI contract v2 (owner, 2026-11-23)

**Context.** After M5a the open work was: NIST import losses, sketch dimensions not exported, a `.wrencad` saved into git that could not be diffed, phones limited to review, M5b (MBD in 3D), M6 (assemblies). The owner asked for one order in which each piece builds on the last. Full plan: `docs/NEXT.md`.

**Decisions (owner approved).**

1. **Order:** finish PMI exchange → phone full editor, save as project folder, phone light edits (with a mate-solver spike alongside) → M6 assemblies → M5b → M7. M6 moves ahead of M5b: it does not depend on M5b (assembly STEP needs only per-part PMI export), more users need it, and M5b then works on parts and assemblies in one pass.
2. **Capabilities, not device names.** `TierPolicy` answers what a device may do (edit sketches, layout `review` or `full`). New code does not test `tier === 'phone'`; existing tests are replaced in Phase 2. The phone "Use full editor" setting is the desktop layout at touch density (as tablets, ADR-099).
3. **Assemblies ship in slices behind a "Preview: assemblies" setting** until mates work; no long-lived branch.
4. **Shared building blocks are built once and early:** a regen query from a sketch entity to the faces and edges it generated; a grouped issue report; the per-part-version cache; annotations owned by a part or an assembly; an instance path on `EntityRef`.
5. **PMI contract v2** (`packages/contracts/src/pmi.ts`), additive: dimension `direction`, `at`, `qualifier` (basic, reference), `ordinate`, `spherical`; tolerance `spherical`, `modifiers`, `projected`, `unequal`, `allAround`; `PmiPresentation.triangles`; `PmiImportIssue` with `code` and `severity` (`lost`, `approximated`, `cosmetic`). Not in v2: datum targets (they need a new annotation kind and drawing symbol), a maximum tolerance value, and `importedPmi` on `ModelingApi` (stays on the worker API until M5b needs it).

### ADR-101 amendment: the sketch entity query and sketch dimensions as PMI (2026-11-23, regen workstream, phase 1c)

- **Query.** `RegenEngine.sketchGenerated(partId, sketchId, entityId, slot = 'main'): Result<SketchGenerated>` (pure core `sketchEntityGenerated(ctx, sketchId, entityId)` in `kernel-client/src/regen/generated.ts`), on the worker surface as a proposed contract method. It reads the latest regen's walk (every ok feature's output containers with their naming maps, merge aliases included) and final state: no kernel call, nothing in the slot changes, the same answer for the same regen.
- **What an entity generates.** A curve: the faces `F<feat>:side(S<sk>:e(<id>))` (and `#k` pieces) of each feature that swept it. A point: the edge between two of that feature's side faces whose curves end at the point (shared end point, or a `coincident` constraint), so an extrude's straight edge and a revolve's circle. A hole at a sketch point: the hole's faces. A circle centre or a point on a revolve axis sweeps nothing (`notSwept`, with the circle); a revolve axis or sweep path makes no face of its own (`axisOrPath`); construction geometry and the sketch origin and axes generate nothing (`construction`). Pattern and mirror copies are the copy feature's, not counted.
- **Followed to the final state.** Each generated name is `present`, `merged` (the ADR-078 alias: a boolean merged it into a survivor that contains it), `split` (name family pieces), `conflict` (merged into different sub-shapes) or `removed`, with the first feature after which it was not there under its own name (`by`). The outcome is `unique` only for exactly one consumer that made exactly one sub-shape, present or merged; otherwise `nothing` (with why), `several` (consumers), `multiple` (sub-shapes of one consumer), `removed`, `split`, `conflict` or `unavailable`.
- **PMI.** A sketch ref (`S…:e(…)`, `S…:p(…)`; `start` / `end` of a line or arc as its end point) targets the `unique` sub-shape; anything else skips the annotation with the outcome's sentence ("The edge ‘Extrude’ made from S…:p(pa) was removed by ‘Fillet’"). A `merged` target is exported on the survivor with a report note, as annotation refs resolve through merges (reported, never healed). **Not done:** a point dimension whose swept edge is gone is not moved to the profile line through the corner perpendicular to the direction (the exact rule `copiedProfileRefs` in drawing/import/promote.ts uses for counts); that changes what is referenced and is left to the lead.
- **Owner approved (follow-up):** a corner whose swept edge a later feature removed, in a linear or ordinate dimension with a direction in the sketch plane, is attached to the planar side face of the one profile line through it across that direction (`profileLineAcross`, now shared by drawing/import/promote.ts and regen/pmi.ts via `@wren-cad/drawing/pmi`), only when that face is the query's `unique`, present and from the same feature; with a note ("attached to … next to the removed corner"); otherwise skipped with both reasons. Bracket: 26 → 28.
- **v2 `direction`** is written for linear dimensions that have one and read back on import (`io/src/pmi/export-map.ts`, `import-map.ts`, two small additions), so the simulated round trip stays lossless; the io workstream folds it into its v2 mapping. The real-Wasm round trip compares items without v2 fields (that build ignores them). The simulated façade now maps edge targets by centroid, as faces.
- **Bracket golden:** 23 → 26 exported (28 with the owner-approved follow-up above). The 9 import-planned sketch dimensions: both hole diameters (cut cylinders) and the upright thickness (swept corner edges, both merged into the plate's faces by the add: noted) export; plate width and depth (corner edges removed by the corner fillet) were skipped until the follow-up; the four from the sketches' construction origins are skipped with that reason.

## ADR-102: Agent workflow: delegate less, tier by task, small hand-backs (owner, 2026-11-23)

**Context.** The owner runs out of tokens. Anthropic's published numbers: an agent uses about 4× the tokens of a chat and a multi-agent run about 15×; fan-out suits independent breadth-first work, and most coding (shared context, many dependencies) is a poor fit. In this project the lead also spent heavily on raw CI logs.

**Decisions (owner approved).**

- **Delegate only** work that is self-contained, has a test that defines done, and would take the lead more than about ten tool calls. At most three writing agents at once, on different packages, in worktrees, after the contract is frozen.
- **Tiers** (set in `.claude/agents/*.md`; the lead moves a task up one tier after a failed attempt): opus at high effort for the kernel, regen and naming, the sketch solver, and the reviewer; sonnet at medium effort for UI, viewport, document, platform, tests, and now io, drawing and sync; haiku for docs, log triage and search. The strongest model only leads.
- **Brief:** goal and why, files to read, the contract excerpt, the tests that must pass, what is out of scope, the golden rules restated. **Hand-back:** at most 300 words (what changed, tests run with counts, open risks, proposed contract diffs); test output through `tail`, never whole logs.
- **Verification:** the lead runs the tests or reads CI; a report is not evidence. The reviewer runs at milestone gates and before risky merges, on the diff.
- **Context:** `docs/NEXT.md` is the state file; one session per phase; no model switch mid-session; CI checked once at its expected finish.

### ADR-101 amendment: PMI v2 mapping and the grouped report (Phase 1d)

- **Linear versus aligned on import.** The item carries `direction` for a linear dimension. Without one, an item on vertices or with any `at` other than `self` is an aligned dimension (the true distance between points); on faces and edges it stays linear (natural separation). A basic or reference `qualifier` wins over a tolerance in the file (noted). `spherical` on a radius or diameter has no annotation field: Wren derives the S from the sphere face, so export sets it from the sphere anchor and import ignores it.
- **Report.** `groupIssues` (`packages/ui`, pure) groups by `code`, else `reason`, ranks `lost`, `approximated`, `cosmetic` (a missing severity is `lost`), and `PmiReport` shows a counts line, the ranked groups, and cosmetic groups behind one line. Presentation-only items are one `lost` group (`presentationOnly`) until M5b draws them; nothing draws `PmiPresentation.triangles` yet.

### ADR-101 amendment: capabilities instead of tier checks (Phase 2a)

- **One derivation.** `capabilitiesFor(tier, { fullEditor })` in `platform/tier-policy.ts` is the only place a tier name becomes behavior. The Workbench holds it as an observable (`wb.capabilities`, `wb.review`); React reads it with `useObservable`. A unit test (`platform/no-tier-branches.test.ts`) fails if `=== 'phone'` or `case 'phone'` appears outside `diagnostics.ts` and `tier-policy.ts`.
- **Hardware stays by tier.** Regen budget, mesh quality and kernel boot are unchanged (a phone is still coarse and boots the kernel on the first edit through `Workbench.apply`); only what the UI offers follows capabilities.
- **Shells.** `AppShell` takes `layout` and `density` and keeps `tier` for reporting (`data-tier`, diagnostics). `DesktopShell` takes `density`; `DrawingShell` takes `layout` and `density`. A phone with the full editor is the desktop structure at touch density, as the tablet is (ADR-099).
- **Setting.** "Use full editor" is per device (`localStorage` `wren.fullEditor`), offered only when `TierPolicy.fullEditorOptional` (phone), in Settings and the command palette. Switching remounts the chrome (the shell is keyed by layout); the document, store and kernel are untouched.
- **Phone defaults.** `editValues` is false until phase 2c; it is one line in `capabilitiesFor`. (Turned on in phase 2c, below.)
- **Leaving the full editor mid-edit finishes the edit (review fix).** `setFullEditor` (now `app/edit-layout.ts`) first ends an open sketch (`exit(true)`, as "Finish sketch" does) and closes an open feature edit, its pick and prompt; nothing is discarded (edits are already document commands, one undo step each; an empty new sketch is dropped, as on any finish). Chosen over refusing the switch because it matches how the app already leaves a sketch when another document opens (`files.ts`). As defence in depth `ViewportOverlays` shows the sketch layer, toolbar and feature handles only while `editSketches` / `editFeatures` hold. The guard test now also catches `tier === 'desktop'`, `!== 'tablet'`, `case`, and tables indexed by `tier`; the only tier-keyed values left are hardware facts in `TierPolicy` (regen budget, mesh, kernel boot, pen, export timeout).
- **The command bar fits any width (review fix).** The bar is capped at the room it is given (the viewport, or the space between overlaid panels) and scrolls horizontally inside it, with scroll-snap and no scrollbar; buttons keep 58 x 52 px (never under 44), the group in use is scrolled into view, and a flyout is clamped to the viewport. The top bar does the same when its buttons cannot fit (the name shrinks first). Measured at 390 px the full-editor bar went from x -55..446 (Sketch and More off screen) to 8..382. Values mode (phone) uses `paramLinks="complete"`: it links an existing parameter by name but cannot make one.

### ADR-101 amendment: Save as project folder and the git notice (2026-11-23, sync workstream, phase 2b)

- **Where.** Planning and writing in `packages/sync/src/project-folder.ts` (own subpath export `@wren-cad/sync/project-folder`, so the app loads it without isomorphic-git); the picker call, the file set and the notice logic in `apps/web` (`doc/project-folder.ts`, `app/folder-notice.ts`). "Project folder" is a new export target beside `.wrencad` in the export form (`ExportTarget` in packages/ui, not contracts).
- **Same bytes.** The files are `projectCodec.toFiles` plus attachments, the set the `.wrencad` holds minus `.wren/`; `.wren-history/` is left out too, since a git repo is its own history. Identical files are not rewritten, so a second save changes nothing on disk or in `git status`.
- **Same project.** Identity is `meta.id` in `wren.project.json`. A different id, a missing id on either side, an unreadable manifest, or (no manifest) a file the save would overwrite refuses the whole save before anything is written. Stale-file removal covers only `parts/`, `drawings/`, `assemblies/` and `imports/`; `previews/` and `releases/` are user data and are never deleted. Writes go in manifest-last order.
- **Git notice: only what is known.** A browser gives no path for a download, and `showSaveFilePicker` returns a file handle with no route to its parent folder, so "this `.wrencad` is inside a git repo" is **not observable**; no guessing. The notice shows when the project is linked to a git connection (a git host, or a local folder that is a working tree; `ProjectKind` `git` or `localGit`), the directory picker exists, and the user has not chosen "Don't show again" (`localStorage`). It sits in the export form while `.wrencad` is chosen, inline and dismissible. Not shown for a project that only sits in a git folder the user saves into by hand.
- **Opening.** A saved folder opens through the existing folder connection path (`FolderProvider` listing and reads, then `fromFiles`); a test round-trips it to an identical document.
- **Proposed, not done:** a "Save as project folder" entry in the command palette and in the top-bar file menu; once the folder handle is kept (IndexedDB, as folder connections do), "save again" without the picker.

### ADR-101 amendment: light edits on the phone (Phase 2c)

- **Capability.** `capabilitiesFor('phone')` sets `editValues: true`; sketches, features and drawings stay false. Gates live in `platform/value-edit.ts` (`paramsModeFor`, `inlineFeatureValues`) and read capabilities only.
- **Feature values.** The feature list is `exprFields` (packages/document), the one list the inspector's fields, parameter usage and configurations already share; no second table per kind. Only labels are new (`featureValueLabel` in packages/ui, matching the inspector's). The pane (`FeatureValues`) is the existing `ExpressionInput` (expressions with units, numeric keypad on touch) and writes a JSON-pointer replace through `Workbench.updateFeature`, so it is one undo step per committed value, configuration-aware, and `apply` boots the kernel (the status chip shows it). Reached from a "Values" item in the row menu (`FeatureTreeProps.onValues`, kept in review mode; not on sketches) and shown above the tree. Delete, Edit, Rename, reordering and re-picks are still absent from the phone menu.
- **Params.** `ParamsTableProps.mode`: `edit` (default), `values` (expressions only: names, descriptions, add, delete and reorder are read-only; the phone), `view`.
- **Configuration and versions** needed no change: the chip already switches (never creates or manages) and the versions button opens the shared panel (save, compare, release) on the phone. They are covered by `phone-light-edits.spec.ts` and `m37-phone.spec.ts`.

### ADR-101 amendment: one definition table per annotation kind (2026-11-23, document workstream, slice 2d)

- **What.** `ANNOTATION_DEFS` (`packages/document/src/annotation-kinds.ts`) holds, per kind: inspector title, export name, `isDimension`, `valueForm`, expression fields, ref arity check and undo label. It is a mapped type over `Annotation['kind']`, so a missing entry fails typecheck. No behaviour, file format or merge change; existing tests pass unmodified.
- **Read from the table:** document (`describeAnnotation`, `annotationExprFields`, `annotationRefsProblem`, `DIMENSION_KINDS`), kernel-client (dimension and valued kinds), web (`valueText`).
- **Could not read it:** drawing, io and ui do not depend on document (dependency direction), so they keep their own tables. Each is now complete at compile time (`Record<kind, ...>` or a switch with every kind listed and no `default`), and a web test pins io's names to the table. Proposed contract diff: move the pure-data half (`title`, `exportName`, `isDimension`, `valueForm`) into `packages/contracts`, which every package imports; then those three packages could drop their copies.
- **Kept as code:** layout geometry, STEP mapping, inspector forms, creation ops, `annotationLabel` (value-dependent text).
- **Files a new kind must touch:** 12, 10 of them compile-forced (the audit counted 13 to 19, with about 6 silent `default` fall-throughs); see CONTRIBUTING.md.

### ADR-101 amendment: one definition table per feature kind (2026-11-23, document workstream, slice 2d, features)

- **What.** `FEATURE_DEFS` (`packages/document/src/feature-kinds.ts`) holds, per `FeatureType`: display label, `isReference`, value labels by pointer, configurable options, expression fields and topology refs. It is a mapped type, so a missing entry fails typecheck. No behaviour, file format or UI change; existing tests pass unmodified.
- **Read from the table:** document (`exprFields`, `entityRefs`, `CONFIGURABLE_OPTIONS`, which are now derived), web (`isReferenceFeature`, phone value labels via `fieldLabel`).
- **Could not read it:** ui and drawing do not depend on document, so ui keeps `featureMeta`, `featureValueLabel` and `isReferenceType`; a web test pins all three to the table (the value labels were the drift risk). Proposed contract diff: move the pure data (`label`, `isReference`, `valueLabels`) into `packages/contracts`.
- **Made exhaustive (no `default`):** `planFeature` (regen engine), `allBodiesFor`, the inspector form switch, `promoteFeature`, `consumedSketchRefs`. The regen engine keeps its run-time fallback for unknown types from newer documents.
- **Left as is:** radial/gesture/tool-id code (tool ids are not feature types), C++ dispatch, exec plan functions.
- **Files a new kind must touch:** 19, 9 compile-forced (before: 20 by the audit, 4 forced); see CONTRIBUTING.md.

### ADR-101 amendment: what a project-folder save may remove or replace (2026-11-23, lead, after the Phase 2 review)

- **Removes only what the folder's own manifest names.** The first version removed every file under `imports/` and every `parts|drawings|assemblies/*.json` the save did not write, once the project id matched, including files the user had put there. Now a save removes a file only if the manifest already in the folder names it (so Wren wrote it) and the new save does not have it. Cost: an attachment under `imports/` that the project dropped stays behind, because the manifest does not list attachments. Follow-up for 6.0 (file format): list attachments in the manifest so they can be removed too.
- **Another project id is replaceable, by the user.** Opening a folder or a clone gives the project a new library id on each device (`splitProject`), so "a different id" also means "this project, from another copy", which is the main git case. The save is still refused first, the message names the project found, and an inline "Replace what is there" writes into the same folder (no second picker). The same action retries a first save that stopped part-way (files but no manifest). An unreadable manifest is never replaceable.
- **The picker is the first thing awaited** after the click (no chunk load before it), so the user activation is still live.

### ADR-101 amendment: parameters stay fully editable on the phone (2026-11-23, lead, after CI)

Phase 2c put the phone's Params tab in a new expressions-only mode. That removed something the phone already had: `m2-phone.spec.ts` adds a description there, and PLAN §9.1 lists parameters as phone-editable. CI caught it. `paramsModeFor` now returns `edit` whenever the device has `editValues` or `editFeatures`; the `values` mode of `ParamsTable` stays in packages/ui, unused. Rule for the review layout: Phase 2 adds abilities and removes none. The inline feature values still cannot create a parameter (linking by name only), because that pane has no room for the naming step.

### ADR-101 amendment: owner decisions for M6 and the face ring (owner, 2026-11-23)

- **M6.** Sub-assemblies are rigid in their parent (flexible later). An instance with no configuration uses the part's Default, never the part's active configuration. A drag through a free degree of freedom is an undoable edit of the instance's stored placement, one step per drag. Details: `docs/m6-design.md`.
- **Radial menu, one face.** "Edit feature" and "Edit sketch" are in the default ring where the face's owner is known. The ring holds seven items, so Section gives way first, then Draft; this moves the flick positions on flat faces. Both stay in the command bar and can be placed in a custom ring.


## ADR-103: Change preview, slice 2e.1: tinted feature faces, extrude volume, Before (2026-11-23, viewport and app, owner request)

Owner: "show what a feature change will do". No kernel change; the exact tool body is 2e.2.

- **Made by the feature** means a face whose persistent name starts with `F<featureId>:` (outermost tag only, `naming.ts`): extrude and revolve caps and sides, boolean tool faces `F<id>:face(…)`, primitive faces, `F<id>:fillet(edge(…))`, `F<id>:chamfer(…)`, corner blends, `F<id>:unnamed#k`. A face that survives keeps its earlier feature's name (push/pull, boolean survivors) and is not owned, so a push/pull tints nothing; that is the honest reading of the grammar, not a guess. The prefix includes the colon, so one id never matches another that shares a prefix.
- **Effect** is decided from the feature: `op` new/add = add, cut = cut, intersect = modify; hole = cut; fillet, chamfer, draft, shell, push/pull = modify. Sketch, plane, axis, point, thread, mirror and patterns tint nothing (mirror and patterns take their effect from their sources, which is not in the feature).
- **Colours** reuse the compare overlay's pair for add (bluish green) and cut (vermillion), the same words and the same swatch tokens, and add one token, `previewModifySwatch` (violet `#7c3aed` light, `#b794ff` dark; >= 3:1 on surface and the viewport, tested). Selection and hover are blue, errors red, warnings amber, so no tint can be mistaken for them. The tint is a 0.5 fill drawn at order 19, below hover (21) and selection (22), so those still read on top. A unit test pins the viewport constants to the ui tokens.
- **Where it lives:** `setFeatureTint` and `setRegionPrism` are methods of the viewport engine (`ViewportEngine`, like `setReferences`), not of the frozen contract; the app calls them through optional methods, so any other viewport simply draws nothing. Proposed contract diff: fold both into `TouchViewport`.
- **Tint lifecycle:** it follows the displayed live result and is pushed at the end of `syncViewport`, in the frame the result arrives. It is gone when editing ends, a sketch or push/pull opens, the feature is not `ok`, on undo/redo (until the next result), and while Before is held.
- **Extrude volume:** blind end only, from the sketch region meshes already in the regen result and the evaluated depth (configuration scope), drawn by the push/pull prism with a new offset uniform (symmetric = starts half the depth behind). It reuses one geometry while the regions are unchanged, so a value change is a uniform write. Drawn from `Workbench.updateFeature` (typed value and inspector both go there) and dropped when the regen of the current document is shown. Nothing is drawn for up-to, through-all, a draft angle, intersect, an unresolved profile or regions on different planes. There is no depth drag handle for extrude in the app today; one would call the same path.
- **Before** is a UI flag (`ui.before`), not a document change. `viewDoc` rolls the part back to just before the edited feature, the same rollback the pick fields use, so the kernel work is a regen-cache rollback. The full result is stashed and put back in the same frame on release. While it is on: the tree statuses and the selection are not replaced by the rolled-back result, and highlights are empty (indices belong to other geometry). It ends when the feature closes, on window blur and on key release. Key: `H` (command `before`, model context, rebindable; free in every context, tested). Touch: a 44 px press-and-hold chip beside the inspector (touch density) and in the phone values pane.

### ADR-103 amendment: slice 2e.2, the exact solid a feature adds or removes (2026-11-23, regen, viewport and app)

Seen on the demo bracket after 2e.1: a cut's tinted faces are inside the pocket and can hardly be seen, and only a blind extrude showed a volume. The kernel Wasm cannot be built outside CI, so this slice changes no C++.

- **How it is evaluated.** For the one feature named in `RegenRequest.preview`, the regen engine runs the same feature with the same resolved inputs and another body op, through the façade entries the regen already uses (`regen/preview.ts`). So the solid is the kernel's own for the current values, end condition and configuration (the request is made for the displayed document, which is the active configuration's).
- **What is shown, per kind** (extrude, revolve, sweep, loft and primitive share this through `runSolid`'s `op`):

  | Feature op | Shown | How | Volume reported |
  | --- | --- | --- | --- |
  | cut, any end | the material removed, in the cut colour | the feature as `intersect` against each body it changed, as that body was before it | before − after |
  | intersect, any end | the material removed, in the cut colour | the feature as `cut` against each body before | before − after |
  | add: blind, symmetric, up to; revolve, sweep, loft | the tool solid, in the add colour | the feature as `new` | the tool's |
  | new, or an add that found no body | the body the feature made | its own shape, no kernel call | the body's |
  | cut that removes nothing | the tool solid, in the cut colour, where the kernel can make one | the feature as `new` | the tool's |

  A cut shows what is removed and not its tool because that was cheap and robust (one boolean, the same as the cut itself) and is what the owner asked for: a through-all tool is a prism more than twice the part's diagonal long, and a symmetric cut removes only the half inside the body. Intersect shows what it removes for the same reason; the part of its tool inside the body is the result already on screen. So the preview has two effects, add and cut; the modify colour stays with the 2e.1 tint of the faces an intersect makes.
- **Left out.** Through-all add: the kernel sizes a through-all tool from the body and refuses it as a new body, and the added material would need a boolean of the result against the body before it (two large solids sharing most faces: slow and the least robust case). A drafted extrude: the kernel refuses draft on extrude, so the feature errors and there is nothing to preview. Hole, boolean, mirror and patterns, fillet, chamfer, shell, draft and push/pull are not in this slice; hole and boolean can be done the same way with no C++ (the drill solids without a target, or the tool bodies, intersected with the body through the `boolean` entry: two kernel calls).
- **The real regen is not touched.** The scratch evaluation runs after the walk and after the outputs are read, so every handle of the result is allocated first. It resolves no reference, writes no model state and has a cache entry of its own, keyed by the feature's cache key under a `preview` tag. The request changes no name, status, body, mesh or cache counter (golden test on edit sequences). Handle numbers of later regens are higher, as after any other kernel call. The entry is kept while the latest regen asked for it and is a spare entry afterwards.
- **Cost.** One boolean, one small mesh and one volume integral for the edited feature; nothing without the request; the same inputs compute nothing again (the fine pass only meshes again). 50-feature part, edit of the last feature (the PLAN §10 budget of 300 ms): 33 ms without the request, 43 ms with it (fine pass 46 and 56 ms).
- **Scratch solids are meshed no finer than the bodies of the part, not by their own size.** OCCT keeps triangulations in the shared sub-shapes, and a pocket floor is the very face of the sketch region the tool was made from. Meshing the small plug by its own size left a much finer triangulation on that face; the kernel's mesh then cleared the whole body's triangulation at the next regen and built it again (50 ms instead of 43, fine 80 instead of 56). `EngineCore.meshOf` takes the extent to mesh for: the largest of the bodies the feature acted on, made, and the final bodies. The price: in a part with a small and a much larger body, the small body's plug is faceted more coarsely than its hole (the angular deflection still bounds it).
- **Failure.** The preview is part of the regen result and exists only when the feature is `ok` in that regen. A feature that errors, needs attention, is blocked, suppressed or rolled back has none, so the error state shows alone. A scratch evaluation the kernel refuses gives no preview and is cached as such.
- **Contract** (commit `contracts: …`): `RegenRequest.preview?: { featureId }`, `RegenResult.preview?: FeaturePreview { featureId, effect, shows, meshes, volume }`; `setFeatureTint` and `setRegionPrism` moved into `TouchViewport` as optional methods with their types. Proposed next: `setFeatureSolid(spec: { effect, meshes } | null)` on `TouchViewport`, today an optional method of the viewport engine.
- **App.** The regen loop asks for the preview of the feature open in the inspector when its kind has one (`hasSolidPreview`), also in the fine pass; opening a feature requests a regen when the result on screen does not carry its solid (it was made without the request). The solid counts as "showing", so no library thumbnail is taken with it. The solid follows the displayed live result like the tint: gone when editing ends, on undo and redo until the next result, on rollback, while Before is held (the stashed result brings it back on release), and when a result arrives without one. While the 2e.1 prism is up (a new blind depth, the regen on its way) the solid of the old value is hidden; the regen of the new value drops the prism and shows the exact solid.
- **Drawing** (`viewport/featureSolid.ts`): three layers without depth write, in the section-clipped body root and in the group order below the highlight group, so hover and selection read on top. A depth-tested fill at 0.5 with the coplanar depth pull (an added solid's faces are the body's new faces; a removed solid's walls are the hole's walls); the same fill drawn through the model at 0.34, which is what makes a pocket visible from outside the part and from its far side; and the solid's edges drawn through the model, dashed for removed material as in the compare overlay. Colours are the 2e.1 tokens. The first screenshots at 0.22 through the model were too pale against the light body; 0.34 is close to the compare overlay's removed fill (0.38).

### ADR-092 amendment: the tolerance editor is structured; inspection dimensions (owner, 2026-11-23)

The ADR-092 "Tolerance field" (one free-text input) told users nothing about which forms exist. The owner asked for a type choice first, then numbers or a fit, and for "circled" and "reference" to be choices.

- **Editor.** `ToleranceEditor` (packages/ui) replaces the field in the dimension inspector and the hole callout's diameter tolerance. A radio group of seven types (none, symmetric, deviation, limits, fit, basic, reference) is shown at once; each tile is the sheet's own label for a sample dimension, drawn by `layoutDimensionLabel`. Segmented cannot hold seven pictures at both densities, so the tiles are a 4-column grid with the same radio semantics (arrow keys, one tab stop) and 44 px on touch. The fields below are the type's own, then a live preview ("On the sheet", the same primitives the exports draw, so it cannot disagree with the sheet), the inspection switch, and "Type it" (the old field, still through `parseTolerance`) as the quick entry.
- **Type switching** (`switchTolerance`): symmetric to deviation is +v/−v; deviation to limits keeps the deviations (limits are stored as deviations, shown as `nominal + deviation`); deviation or limits to symmetric keeps the larger side; a fit with known deviations becomes those deviations; from none the default is 0.1 mm (0.5 deg). A fit starts at H7 if the size has it, and cannot be entered with no size or on an angle. The nominal is never touched. Each commit is one document edit.
- **Fit pickers** offer only letter and grade pairs for which `fitDeviations` returns a value at the dimension's size (`fitClassChoices`, document package); outside 0 to 500 mm there are none and the editor says so. The table stays in the lazy document chunk: the app hands it to the UI as `FitSupport`. Values are still provisional (ADR-090 D9).
- **Disabled forms explain themselves.** `fitRefusal` (document rules) is the one source of "a fit applies to a size, not to an angle"; `annotationIssues` and the Fit tile both use it.
- **Inspection** (`inspection?: boolean` on every dimension; contract, lead-owned): drawn as a frame with semicircular ends. It encloses the size symbol (Ø, R), the value and its tolerance (a basic box stays inside it). It does not enclose the instance count, the text before, the text after or the lines below: ISO 129-1 puts the inspection frame on the value and its tolerance, and the notes about a dimension (4×, TYP) are not what is inspected. I could not check the standard text itself (not owned), so this follows the common reading and is easy to change in `layoutInspection`. The frame is two lines and two arcs in the label's local frame, sized from the text metrics, so placement, collision and every export (SVG, PDF, DXF R12 and R2000) get it with no export change; the basic box and the reference parentheses draw as before. A reference dimension is not an inspection dimension: the document rule reports the pair (`refsDoNotFit`, no new issue kind), the editor disables the switch, and choosing Reference clears the flag in the same edit.
- **Merge.** The sync merge already treats unknown scalar fields of an annotation by key; a test pins it (both sides setting different values is `bothAdded`, setting the same is clean).
- **STEP.** AP242 has inspection concepts, but the PMI item contract has no field for one and the mapping is not extended without a contract change. An inspection dimension exports as a plain dimension with the note "The inspection frame is a drawing mark and is not written to the STEP file".


## ADR-104: Audit round: what the model, the view and the sketcher now promise (2026-12-22, lead)

An audit of the whole repo found about 60 defects. The fixes that changed a rule are recorded here and in
ADR-105 to ADR-107; the rest are ordinary bug fixes with tests.

- **Names.** A parameter or density may not be called after a unit or a built-in name. This is refused when
  the name is given, never on load: an older document with a parameter `m` opens and works. The evaluator
  and rename share one rule for "is this word a unit here" (straight after a number, or inside a compound
  unit), so a rename can never change a unit.
- **Kernel crashes.** A trap or a stack overflow leaves a Wasm instance in an unknown state, so it is
  dropped. The engine restarts, forgets every handle and regenerates. The input that crashed is noted by its
  content key, tried once more, then refused for the session, so a bad file cannot loop. The app treats a
  second `ready` as a restart and sends the attachments again. Only the kernel's own answer for an input is
  cached, never a failure of the machinery around it.
- **GLB up axis.** glTF is Y-up. New imports store `upAxis: 'y'` and are turned to +Z; absent means "as in
  the file", so older documents keep their geometry.
- **Holes.** On a flat face square to the drill the tool starts exactly at the face. Elsewhere it starts up to
  `max(1, 2r)` above it, but never more than half the way to the next material, so a slot's ceiling or a boss
  beside the hole is not cut. The tool that a mirror or pattern repeats keeps that extension, because the
  copy's face may be higher. Where a fillet runs onto the entry face inside the hole's rim, the tool starts just
  above the fillet's height there: starting at the face would leave its thin end (a few µm) hanging over the
  hole. A rim that goes past the fillet and under the wall behind it still starts at the face.
- **Extrude "up to"** is measured from the profile, not from the sketch's origin; regions in different planes
  each get their own distance. A tilted target behind the whole profile, and a parallel one behind any of its
  regions, is an error; so is a plane the extrude runs along (it would need an endless prism).
- **Self-crossing regions** (a looped spline) are refused. A boolean whose volume is impossible for its inputs
  is an error and is never stored: OCCT can report success for a body turned inside out.
- **Seams** of closed faces are neither drawn nor picked: they are not edges of the part.
- **Exports** (STL, 3MF, GLB) are meshed by the kernel at the chosen quality, never taken from the display
  mesh. So they need the kernel to be ready, and say so.
- **Sketch edits** that are still being solved when the sketch closes land in the document after the exit.
- **Camera.** camera-controls reports rest while it is still easing by up to 0.01. A wheel or 3D-mouse
  gesture lands the camera first (`landCamera`); before, the first notch after a view change was lost.
- **Wheel echoes** of a 3D mouse (ADR-096 item 3) are compared by when the events happened, not by when they
  were handled: below about 10 frames a second an echo arrived too late to be recognised and zoomed twice.
- **Sheet drop** follows the drag that moved the view (`viewMovedBy`), not where the pointer is.
- **Page zoom stays off** in the app shell, as decided before; the audit listed it, the decision stands.

## ADR-105: Library saves have revisions; two tabs and sync cannot overwrite each other (2026-12-22, lead)

- **Revisions.** Each save writes the document under a new blob key, and that key is the revision. One
  IndexedDB transaction checks that the entry still has the expected revision and switches it. The old blob
  is dropped afterwards; blobs nothing refers to are cleared after a day. An entry from an older version has
  no key and uses its id and save time.
- **Two tabs.** Web Locks only reduce retries: a tab waits 3 s and then goes ahead, because the check above
  is what makes it safe. Changes that merge cleanly are adopted as one undo step. A clash becomes a new
  entry, "Name (conflicting edits)", and the tab that saved second goes on there; its undo history starts
  again and it has no sync link. During a sketch or a drag the screen catches up afterwards.
- **Deleted elsewhere.** Unsaved edits bring the entry back; a save with nothing to save does not.
- **Sync deletions** are pushed only from a copy that still has its manifest and its link. In a merge, "ours"
  is the project as it is now, unsaved edits included. A hosted git project refuses to switch, branch or
  pull over edits that no version holds. Files the repository ignores are not such edits: they stay on this
  device through a switch or a pull, and saving a version says that they are left out. Release exports are
  frozen: a new version keeps them even when the working copy lacks them.
- **Kernel files.** The service worker checks the first bytes before it caches a kernel file, so an HTML
  error page is never kept as Wasm. The SPA fallback stays.
- **Limit.** A tab still running the previous version cannot open an entry the new one saved until it is
  reloaded.
- `fake-indexeddb` is a dev dependency for these tests; it does not ship.

## ADR-106: A drawing states what the model says, or says that it cannot (2026-12-22, lead)

- **Precision.** The style's decimals are the least a tolerance, limit or zone gets; it is printed with all
  it needs. The two values of a pair have the same number of decimals, and a zero is a plain `0`. A value
  that never ends stops at four decimals, or later if it would read as 0.
- **Unknown values** print `?` and need attention. A table value or THRU is never put in their place. "Up
  to" holes therefore print `↧?`: their depth is not a number the feature states.
- **Angles.** The value chooses which of the four sectors, or the reflex arc, is drawn; `measure` decides
  between equals. A new angle takes the sector between the picks.
- **Mismatch.** A stated or driving value more than 1e-4 mm or 1e-5 rad from the measured one needs
  attention. Hole callouts and chamfers are exempt: they are their feature's own numbers.
- **Configurations.** A view uses its own configuration's values, checks and box; one that cannot be built
  stays empty and blocks export. Views aligned with a parent share its centring box.
- **Deleting a sheet** also deletes the views on other sheets derived from its views, in the same step. They
  used to stay and could not be drawn.
- **Text** the font lacks is replaced by the closest characters in every renderer; what has none is listed
  before export. Inspector texts are stored on Enter or on leaving the field.
- **Fit.** The sheet fits clear of the zoom control and follows its box until the user pans or zooms.
- **A lost drawing worker is an answer.** A worker that crashes or whose script does not load never replies, and
  builds run one at a time, so the sheet stayed at "Refining edges…" and an export waited for good. Requests in
  flight now fail with a message on the sheet, and the next request starts a new worker.

## ADR-107: ISO 286 values are the standard's, step by step (2026-12-22, lead)

- Deviations use the standard's size steps, and the cells its rounding rules do not give are listed.
  Supersedes "no table is copied" in ADR-090: a formula alone was one step off in a number of cells.
- Every IT grade and every deviation offered was compared with tables 1, 2, 3 and 5 of IS 919 (Part
  1):1993, the openly published edition identical to ISO 286-1:1988. The notes on small sizes are applied
  too: `ef` and `fg` end at 10 mm; `a`, `b`, IT14 to IT18 and hole `N` above IT8 start above 1 mm.
- Results stay `provisional` (D9): the current edition is ISO 286-1:2010, which has not been checked.
- `c`, `cd`, `j`, `p`, `r`, and `s` up to 50 mm were added on 2026-12-23 (owner's decision). They are listed
  whole, because their formulas do not give the printed values. `j` (IT5 to IT7, and IT8 up to 3 mm) and `J`
  (IT6 to IT8) have no rule that links them, so each has its own table. Apart from `cd`, they also agree with
  an openly published transcription of the 2010 edition; that is a second source, not the standard itself.
- Holes K to ZC in IT1 above 3 mm are refused: their correction Δ needs IT0, which Wren does not have.

## ADR-108: What an assembly stores (M6 slices 6.0 and 6.1, 2026-12-25, lead)

Implements the owner's decisions of 2026-11-23 (`docs/m6-design.md` §9). Where it differs from the draft:

- **Members name their folder** (`folderId` on the instance or mate) instead of the folder listing them.
  Filing two things at once on two devices then never conflicts, and a folder needs no repair rules.
- **Sets and lists.** Mates, folders and annotations are sets sorted by id, so concurrent adds never
  conflict. Instances have an order (the tree's). Explode steps got ids so that they merge.
- **A placement merges whole, and so does a side of a mate:** one device's origin with the other's
  directions is a place nobody chose. Changing a mate's type is one field's edit.
- **Files say version 4 until there is an assembly.** Validation refuses unknown properties, so a new
  version number is needed; but writing it into every project would lock out devices that have not
  updated, for nothing. `fileSchemaVersion` writes the lowest version that can hold the document.
- **Dangling is not invalid.** A missing part, configuration or instance and a circular project open and are
  listed by `assemblyProblems`. Commands refuse to create them; a merge can still produce them (one side
  deletes the part the other inserted), and then its report says so.
- **`removePart`** is refused while an assembly or a drawing uses the part. Removing an instance takes its
  mates with it, in the same undo step, with the count in the label.
- **`flip` and `offset`** follow the S1 solver: without `flip` the z axes point the same way; the offset is
  along and about the z axis of side `b`.
- **Left out until used:** mate limits (P2), `collapsed` folders (a view setting), the assembly as a
  drawing's subject (6.6), the solver's result type (6.4), the part cache record (with the cache), and the
  Phase 1 leftovers. All are additive.

## ADR-109: One part is open at a time (M6 slice 6.1b, 2026-12-25, lead)

A project could hold several parts, but the app only ever showed and edited the first.

- **The open part** (`Workbench.part`) is the one on screen and the one edited. It is app state, not part of
  the document: two devices, or two people, can have different parts open. A project opens on its first part.
- **Opening another part starts from an empty view.** Selection, open tools, section, comparison and bodies
  belong to the part that was shown. A regen result or a picked reference that arrives for a part no
  longer open is dropped.
- **Undo and redo open the part they change.** Otherwise a step in another part would seem to do nothing.
- **A duplicate gets new ids for everything**, and its references are rewritten to them. The new ids sort
  in the same order as the old ones, because names of edges and vertices list their faces in id order;
  any other order would leave the copy's references unresolved.
- **The engine keeps two parts besides the open one**, so going back is quick; older ones are closed to
  free their shapes. The saved mesh cache holds the first part only, the one a project opens on (6.1c
  replaces it with a cache per part).
- **Generated part numbers include the part's name** when there are several parts, or every part would export
  and be drawn under the same number. Adding a second part therefore changes the first one's generated
  number; a number the user typed never changes.
- **A release holds one STEP file per part.** Parts that are not open are built for it, and one that has errors or
  needs attention stops the release, as the open part does. Parts without features are left out.
- **The parts list edits in place:** rename and the question before a delete are in the row, not in a dialog.
  The phone switches parts and does not edit them.

## ADR-110: The shape of every part is cached beside the library (M6 slice 6.1c, 2026-12-26, lead)

An assembly opens with its parts not built: it needs each part's meshes, names, mass and the geometry mates
attach to. The mesh cache held the first part only, and lived inside the project, so every autosave wrote all
of the meshes again.

- **One record per part and configuration** (`apps/web/src/doc/part-record.ts`): meshes with their names, mass
  properties, sketch curves, reference geometry and `BodyConnectors`. `PartRecords` keeps the last few in
  memory and the rest in IndexedDB (`wren-parts`, `RecordCache` in `packages/io`), as typed arrays.
- **The key is what the part is made from** (`partInputs`): its features, rollback position, density, units and
  only the parameters it reads, directly or through others. Editing another part, a name, a colour or an
  unrelated parameter leaves it valid. A record whose key differs is never shown. There is no kernel version
  in the key: `VERSION` in `part-record.ts` must be raised when the engine gives another result for the same
  inputs, or old shapes stay until their part is opened.
- **Not in the project.** A part modelled in Wren with 40 fine bodies: a save went from about 1450 to 900 ms and
  a cached open from about 560 to 420 ms. A project that is mostly an imported STEP file did not change: the
  file itself is still written. Entries saved before this keep their old meshes until the next save; the first
  open after the update has no instant frame.
- **Never at the user's cost.** The store has a limit per device (512, 256, 128 MB) and drops what was used longest
  ago. When a project cannot be saved for lack of space, all of it is given up and the save is tried again.
- **It goes with the project.** Shapes are stored only for projects the library has, and deleted with them; once
  per session, those of projects deleted elsewhere are removed.
- **A live result replaces a record once per session**, even with an equal key. A shape that came with a file, or
  that was made while a feature failed, is therefore not kept for good.
- **A `.wrencad` file carries the known shapes** of all parts, so it opens at once on another device.
- **Mate geometry of every entity is stored**, not only of those a mate uses, which was open in `m6-design.md` §4.
  Four NIST parts (439 to 560 faces and edges): 14 to 65 ms and 4 to 8 kB compressed, beside 188 to 615 kB of
  meshes. It is stored as geometry (plane, axis, circle, line, sphere, vertex) and not as frames, because
  a connector may name the start, middle or end of the same edge or axis; `connectorFrame` makes the frame.
  Free-form faces and edges have none.
- **Reading it is interruptible.** It costs about 0.1 ms per face or edge, so more than a second for a very large
  part. The engine reads 30 ms at a time, lets an edit go first, and refuses to answer for a part
  that changed meanwhile.
- **x follows from z alone** (`frameAlong`), by the rule sketches on faces use. Neither a resized face nor
  another parametrisation of it turns a fastened part.
- **Left for 6.3:** building the parts that have no current record when an assembly opens.

## ADR-111: Parts of an assembly are drawn together and picked one by one (M6 slice 6.2, 2026-12-26, lead)

An assembly draws the same part many times. One scene object per instance, as bodies have, took 1001 draw calls
and 6 to 8 ms of main-thread time per frame for 500 instances of 25 parts; drawing the copies of a part in one
call took 27 calls and 0.7 ms (software WebGL, same scene).

- **Shapes and instances** (`AssemblyViewport` in the contract). `setShape` gives the bodies of a part in its own
  coordinates; `setInstances` says what is where and replaces the whole set, so the app never works out
  differences; `placeInstances` moves some of them, for a drag. An instance whose shape is not known yet is not
  drawn. A sub-assembly is given as the parts inside it.
- **A pick says which instance**: `PickHit.path`, the same path an `EntityRef` stores (ADR-108), beside the body and
  face of the part. `HighlightItem.path` takes it back. Whole instances and sub-assemblies are highlighted by path.
- **One batch per body, colour and opacity** (`instances.ts`): an `InstancedMesh`, and all of its edges as
  one line object. A batch has its own material, so dimming, compare and the colour of section caps work as they
  do for a body. A batch is built again only when its members change, never by a move.
- **Edges are moved on the CPU** into one buffer per batch and drawn by the bodies' line material. A shader that
  places them would save memory (24 bytes per segment and instance now) but needs a second line material that must look
  the same, clip the same and be compiled on its own. Moving all 500 instances takes about 3 ms.
- **Picking works on `Placed` geometry** (`placed.ts`), which is a body or a body of an instance. Rays go into the
  part's coordinates, so one BVH serves every copy. What the ray or the pointer passes by is skipped by its
  box, and then needs no BVH at all.
- **ID image**: an instance adds its own offset to the face number in the vertex shader. Ids are 24 bits. When there
  are more visible faces than that, picking uses the BVHs alone, which is slower and still right; before, what did not
  fit could not be picked at all.
- **One section cap per batch.** The stencil counts all members at once, which is right because the count at a point
  of the plane is the number of solids around it.
- **During a drag the floor stays** at its height and only the shadow follows; the next `setInstances` puts the grid
  back under the assembly.
- Measured with 500 instances and 1M triangles (software WebGL): 54 draw calls, 19 ms to build, 4.5 ms per
  orbit frame, about 1 ms per pick. The probe is in `instances.spec.ts` and runs with the other viewport budgets.
- **Not done:** coarser meshes for small and distant parts (6.8, with the 500-instance test), and sorting translucent
  instances among themselves. The tests run on WebGL2; there is no WebGPU adapter here or in CI.

## ADR-112: An open assembly takes the place of the open part (M6 slice 6.3, 2026-12-26, lead)

The first slice of assemblies a user can see, behind "Preview: assemblies" in Settings: new assembly, insert, drag,
typed positions and turns, fasten with flip, distance and angle, suppress, hide, fix, rename, delete, undo.

- **One thing is open.** While an assembly is, `Workbench.part` is null and `Workbench.assembly` is what the app shows
  (`apps/web/src/assembly`, a lazy chunk; its panels are `@wren-cad/ui/assembly`). So nothing regenerates and no
  part tool can act, without a check in each of them. `openPartId` keeps the part to go back to. The tree, inspector,
  command bar, radial menu, palette and shortcuts have an assembly's version; the shells do not change.
- **Shapes come from the part cache** (ADR-110), one per part and configuration. A part without a current one is
  built once, in the background, one at a time. Until then its last shape stays on screen and its mates wait
  ("pending", not "needs attention"). A part that cannot be built says why, with "Try again".
- **The document is the truth, the solver's result is not stored on its own.** An edit in the assembly writes the
  solved placement of what it moved in the same undo step. A change in a part moves things on screen and writes
  nothing. A mate that stops working therefore lets its component go back to where the last edit of the assembly put
  it. That can look like a jump, but every device shows the same, whatever was open before.
- **Two picks make a mate**: what moves, then where it goes, or the assembly's own origin. The first component is moved
  the way that turns it least (`easiestFit`), stored as `flip`. There is no form to fill in first: the mate exists at once
  and its panel changes it. What a mate cannot use is refused at the pick, with the reason.
- **The first component is fixed at the origin**, the next ones are put to the right of everything.
- **A drag moves a component with everything fastened to it**, in the plane through the point under the pointer that
  faces the eye. Something fixed does not move and says what holds it. A finger moves only a component that is already
  selected, so it turns the view everywhere else. One undo step per drag;
  nothing is written while it moves.
- **Components are the selection**, faces and edges only while a mate is picked. `ui.selection` stays empty, so nothing
  that works on the faces of a part can meet a pick of an assembly.
- **The phone** opens and shows an assembly, and edits it only in the full editor.
- **Undo** opens the assembly (or the part) it changes, as for parts (ADR-109).
- **Not here yet:** other mates than fasten (6.4), mass and parts list (6.5), drawings of an assembly (6.6), export (6.7:
  the export menu says that a part has to be open), folders in the tree and assembly configurations (6.8).

## ADR-113: Accepting picks by touch, and "Normal to" (owner reports, 2026-12-26, lead)

Two gaps the owner found while modeling: a phone had no way to accept the edges of a fillet, and no device had a way
to look straight at a face.

- **A list of picks ends with a button on touch.** `Workbench.advancePicking` was reachable with Enter only. At touch
  density the prompt chip shows **Done**, or **Next** when the tool asks for something after it, as soon as there is a
  pick. At mouse density it does not: Enter does it, and a second "Done" beside the inspector's own would leave open
  which one closes the feature.
- **An inspector that lies over the view steps aside while a pick is due** (`awaitingPick` of the shells). It covered
  the model on phones and upright tablets. Opening it by hand during a pick is possible and not remembered.
- **"Normal to" is a view command, not a mode**: the ring on a flat face, the 8 key, the palette. It uses the camera
  move that opens a sketch (`lookAtPlane`, now with an optional face to centre). The scale stays, unless the face would
  not fit. In a sketch it goes back to the sketch plane.
- **The ring of a face had one place too few.** Section, Draft and Shell give way in that order. All three are in
  the command bar or the inspector's actions for a face.
- **While a tool waits for a pick, the ring only offers ways to look.** A right click used to select the face and clear
  the open feature under a running pick. It now leaves both alone, and it recognises a face even when the tool takes
  edges only.
- **`idle()` of the test hook waits for the search for a stored shape.** A phone boots the kernel only when there is
  none, so for a moment nothing was running and nothing was shown, and a test could go on without a model.

## ADR-114: Signing in to GitHub with a GitHub App (owner request, 2026-12-26, lead)

Connecting a repository took a fine-grained token made by hand: six steps on GitHub, on a phone too.

- **A GitHub App, not an OAuth App.** The user chooses the repositories on GitHub, the app can read and write their
  contents and nothing else, and tokens end after 8 hours. An OAuth App would ask for `repo`: every private repository.
- **One connection per account.** `Connection.app` marks it, `ProjectLink.path` is the clone URL. A token connection
  stays one per repository. Signing in again to the same account keeps the connection's id, and with it the links of its
  projects.
- **The Worker trades the code**, as for Google, because GitHub wants the client secret. The site never has it. Sign-in
  is offered only when client ID, app address and Worker are all configured; the access token stays the second way.
- **Refresh tokens work once.** Two tabs that renew together would sign each other out, so a renewal holds a Web Lock
  and looks first whether another tab has already done it. Without Web Locks, a refused renewal reads the vault again
  before it means "signed out".
- **GitHub refusing the account removes the stored tokens**, so that the connection says "Signed out" and offers to sign
  in again. Being offline does not.
- **Wren looks into a repository before it does anything**, and says which of two things will happen: open the project
  in it, or add the open one. A repository with other files is allowed: a version keeps files Wren does not own.
- **"Request user authorization during installation" is off.** Choosing repositories happens in a second tab; the first
  one reads the list again when it gets the focus. With the option on, GitHub would open a second Wren there.
- **A sign-in that was declined is said in the panel.** The page has been reloaded by then, so no step is open that
  could show it; before, nothing appeared, for Dropbox and OneDrive too.

## ADR-115: The other mates: solving, dragging, freedom (M6 6.4, 2026-12-26, lead)

Fasten is worked out in closed form (ADR-112). A hinge or a slider leaves something free, and a chain of them can close.

**Solving** (`packages/document/src/mates/`)
- **Our own solver, in TypeScript, on the main thread**, from spike S1. No new dependency and no Wasm. It runs while a
  value is typed and on every frame of a drag, and a round trip to a worker would cost more than it does.
- **What is fastened together is one body; every other mate is a joint** between two. Joints that do not affect each
  other are solved apart, by damped least squares over a sparse matrix.
- **What holds already is not touched.** Within 1e-6 mm and 1e-8 rad of its stored place, a component keeps exactly the
  stored numbers, so opening a file never changes it. A solution counts within 1e-4 mm and 1e-6 rad.
- **As little movement as possible from where things are.** That decides between the two ways a linkage can fold. What is
  joined to nothing fixed hangs on its first component in the tree, which stays.
- **A joint that cannot hold is set aside, the newest first**, and says how far off it is and which joints it disagrees
  with. The others hold. The search has a budget: with many conflicts in one very long loop, more joints may be set
  aside than necessary, never fewer, and nothing is placed where a joint that is shown as met is not.
- **A mate that adds nothing is information, not a warning.** Every flat linkage of hinges has some.
- **Freedom is counted beside the present pose too** when something is implied: a crank at its dead centre looks held.

**Dragging**
- **The point under the pointer goes towards the line of sight**, not to a point in the plane of the screen. A pin that
  slides towards the viewer lagged behind the pointer by a third in the default view. How deep the point lies still counts
  a little, so that something seen from its end does not race away.
- Every frame ends with all joints met. Out of reach, it stops at the nearest place.
- A drag is one undoable `placeInstances`. Nothing else stores a position: a mate has no "current angle" of its own.

**In the app**
- **Fasten stays a button; the five that leave a motion share one**, with the one used last on it.
- **What a mate holds and where it is are apart**: Placement has fields of the mate, Moves freely has where the
  component is now. A value typed there moves it once. Holding it is another type. Limits come later (P2).
- **Changing the type keeps the picks and the place.** What the new type does not hold is dropped; a fasten made from a
  hinge takes the nearest quarter turn. A name nobody changed follows the type.
- **What cannot be is refused with the reason**, at the pick, the typed value or the drag. Nothing half-solved is stored.

**Merging** (`packages/sync/src/merge/assembly-merge.ts`)
- **Two placements are no conflict when the mates decide it**: fastened, in all configurations, to something fixed, to
  the origin or to a component before it in the tree. The merge has no geometry, so a component held by several joints is
  still asked about. So is one whose mate is itself in conflict.
- Of the two, the merge takes the one that is first as text, whichever side merges: both devices write the same file.

**Measured** (this container, median, solve with freedom / a frame of a drag): 17 bodies with every type of mate 1.5 ms /
0.5 ms; 500 separate levers 11 ms / 0.02 ms; a chain of 100 links 4 ms a frame. One chain of 500 links is over a frame: 18 to
22 ms a frame, freedom 50 ms, once per edit.

## ADR-116: Kernel threads the browser refuses, and lists under a resting pointer (2026-12-27, lead)

Two faults the daily WebKit runs showed. Neither is WebKit's alone in effect; both are fixed at the cause.

**A new drawing that never finished building**
- WebKit now and then sends a worker's own requests past the service worker, straight to the server. On a host that
  cannot set headers (GitHub Pages) the script of the kernel's thread workers then arrives without
  `Cross-Origin-Embedder-Policy`, and an isolated page may not start it. wren-cad.app sets the headers itself and is not
  affected by this cause.
- Emscripten makes its thread workers first and listens to them only once the Wasm has compiled. The refusal comes
  before that, so nobody heard it and the kernel waited for ever.
- **Thread workers are listened to from the moment they are made** (`packages/kernel/src/threads.ts`, both kernels). One
  that fails while the kernel starts ends the start at once, stops the others, and **the single-threaded build takes
  over in the same worker**. It is slower on large parts and gives the same results. A build asked for by name is not
  replaced: that is an error.
- **The app no longer asks for the threaded build by name.** The worker picks it when it is isolated itself. After a crash
  the choice is made again.
- Not done: starting the threads from a `blob:` script, which would inherit the page's policy and keep the threads. It
  could not be tried in WebKit here.
- `e2e/kernel-threads.spec.ts` makes Chromium refuse the threads the same way.

**Enter took the parameter below the one highlighted**
- A list that opens under a resting pointer gets the same mouse events as one the pointer moves onto. The row under the
  pointer took the highlight from the arrow keys, and Enter took that row.
- **Only a pointer that was seen at two positions moves a highlight** (`usePointerMoved` in `packages/ui`), in the
  parameter list and the command palette.

## ADR-117: Mass, parts list and exploded views of an assembly (M6 6.5, 2026-12-27, lead)

All three work on the cached shapes; no part is loaded into the kernel for them.

**Mass**
- **Added up from the parts**, each at its solved place: masses, volumes, areas, and the centre weighted by mass. The
  figures of a part are those its own panel shows. A record made before now has none; the kernel weighs it once, after
  everything on screen is there.
- **What is not in the total is said by name**: parts without a material, and parts whose mass is not known. The total
  is of the others. When no part has a mass, the centre is weighted by volume.
- An exploded view does not change the mass or the centre.

**Parts list** (`packages/document/src/parts-list.ts`)
- **One row for each part or sub-assembly in one configuration**, numbered in the order of the tree. **Parts only**
  goes through the sub-assemblies and counts their parts. Suppressed components are not counted; hidden ones are.
- **It is worked out, never stored**, so it cannot go stale. The numbers change when the tree does; a row has an `id`
  that does not. The balloons of 6.6 use that.
- **A component whose part is gone has a row of its own that says so.** It is not left out and not guessed.
- **A row has a mass only when all of it is known.** Half a mass would look like a whole one.
- The CSV follows RFC 4180. A cell that a spreadsheet would run as a formula gets a leading apostrophe.
- **An assembly has a part number and a description** for the lists it is in, with the same generated number as a part.

**Exploded views**
- **A view is a list of steps**: components, a direction, a distance (an expression). It moves the picture and never a
  placement, so mates, mass and the parts list do not know of it. Offsets add up; a component that is gone is skipped.
- **The steps open one after the other**, in their order, as the slider goes from 0 to 100 %. That is how the thing is
  put together, and it keeps parts from passing through each other. How far a view is open is not stored.
- **Drag a component; it goes along the axis that looks most like the way the pointer went**: X, Y or Z of the assembly
  first, then the component's own. An axis that points at the eye is not offered. The same components dragged along
  the same axis again change their step instead of adding one; dragged back, it goes.
- **A view exists from its first step on.** Opening the tool and leaving it stores nothing, and undoing the first step
  leaves the tool open.
- **Delete puts the selected components back** while a view is open. It does not delete them from the assembly.
- Rejected: an automatic explosion. It guesses the order and the directions, and correcting a guess for 25 parts takes
  longer than dragging them. It can come later as a start to edit.

**In the app**
- Explode (E) and Parts list (T) are tools like the others: one at a time, Esc leaves them. They only look, so
  they are there on a device that may not edit.
- **The phone's Assembly tab has what the inspector has elsewhere**: the assembly below its tree, what is selected above
  it, and the parts list or a view in its place.

## ADR-118: Drawings of assemblies (M6 6.6, 2026-12-28, lead)

**One drawing kernel call per view, several placed parts**
- **The parts are drawn together** (`composeShape`: each part once, placed as often as it occurs), so what hides what is
  exact. Every line comes back with the path of its component. Drawing the parts one by one and stacking the results
  cannot know what is behind what.
- **Each part is built by the modelling kernel, one at a time, and kept by its content.** Moving a component, exploding a
  view or editing the sheet builds no part again; editing a part builds that part. The app and the drawing share one
  queue (`app/turns.ts`), because the kernel builds one part at a time.
- A part in the configuration that is active in the project is built where the part itself is built, so opening it later
  is free. Another configuration gets a slot of its own that is closed afterwards.
- Rejected: drawing from the meshes the assembly shows on screen. Their edges are polylines without names, and a hidden
  line is only as good as the mesh.

**A drawing has one subject**, a part or an assembly (file version 6, written only when a drawing needs it).
- **An exploded view belongs to a view of the sheet, not to the drawing**: a sheet usually has the assembly put together
  and apart. A base view has its own; a pictorial view has its own or follows the view it is made from; projected
  views, sections and details always follow, because they would not line up otherwise.
- An exploded view that a drawing uses cannot be deleted; the message names the drawing.
- Hidden components are drawn, as they are in the parts list. Suppressed ones are in neither.

**Balloons and the parts list**
- **A balloon stores the component and where the circle is, never the number.** The number is that of the component's row,
  so it cannot disagree with the list. Whether the list counts sub-assemblies or the parts in them is one setting of the
  drawing (`partsList.level`), for the table and the balloons together.
- **The leader finds its own end**: a point on the component's drawn outline near the circle, away from the lines of other
  components when there is one. No edge is named, so an edit of the part cannot break it.
- **A balloon whose component is gone, not visible in the view, or not in the list needs attention.** One without a
  row shows `?`. It never moves to a similar component, even when another copy of the same part is there.
- **Balloon all items** makes one per row that has none on the sheet, in the selected view, on the copy that shows
  best. They stand around the view in the order of the components, so leaders do not cross. Where the edge of the sheet
  leaves less than 4 mm for a leader, they go to another side.
- **The parts list is a table on the sheet** that grows upwards from the title block, as drawings have it (ISO 7573).

**What cannot be drawn is said**
- A part that does not build, or whose source is gone, is left out by name, and the drawing is not exported until it is
  fixed. A mesh part is left out by name too, but the rest can be exported: there is nothing to fix.
- A mate that does not hold is named, since components may not be where they belong.

**Hatching** of cut parts that touch differs in direction or spacing, and a part has the same one in every view.

**Not done**
- Dimensions and tolerances on views of an assembly. They need references with a component path in the drawing.
- Parts that are not cut in a section (shafts, bolts), quantities in a balloon, one balloon for several items.
- Lines where parts overlap. Parts that go through each other are drawn as they are, without the line between them.

## ADR-119: A sketch drag moves only what it has to (owner report, 2026-12-31, lead)

Dragging one corner of an under-constrained sketch made its other lines swim (owner's video of 2026-12-30). There are
many solutions for every cursor position, and planegcs takes whichever its step finds.

- **What may move is chosen before solving** (`packages/sketch/src/hold.ts`). The active equations and "the grab follows
  the cursor" are reduced to row-echelon form with the parameters nearest to the grab as pivots. Every other parameter is
  held, bit for bit. What is left is a smallest set: fixing one more point would make the drag impossible.
- **Points give way whole** (x and y), so one that has to move takes the shortest way. A parameter that would have to move
  more than ten times as far as another is passed over, even when it is nearer.
- **The rim of a circle changes its radius, an arc bends between its ends**, and the centre or the ends give way only when
  a constraint asks for it.
- **A drag that gets stuck chooses again from where it is** (a link stretched out, a right angle turned over), then frees
  everything as before. A held point that would leap more than six times the cursor's step counts as stuck.
- Rejected: weights that make far points reluctant. They still move a little, and a value that was 30 becomes 30.01.
- The held system is smaller, so steps got faster: 0.1 ms median for 200 entities.

## ADR-120: A failed feature stops only what needs it (engineer's review 2026-12-28, findings 1, 2, 17, 18; 2026-12-31, lead)

One failed fillet used to block every later feature on the same body, and the shape from before the failure lay over the
new one without a word. In a one-body part that meant: one bad radius, and the part was gone.

- **Later features run on the body as it is.** The body is remembered as *lacking* the failed feature. A later feature
  waits (`blocked`, naming the feature it waits for) only in three cases: a reference it needs was lost and the faces it
  named are all still there, so the failed feature would have made it; a reference would only match under another name;
  or the only body it could act on was never made.
- **Nothing is rebound on a body that lacks a feature.** A match under another name could be a stand-in for the entity
  the failed feature would have made. Repairing the failure must bring back the same model, so the stored name stays.
- **The last good shape is shown only where there is nothing else to show**: for a body that is missing because its
  feature failed. A line over the view says so and opens the feature. Where the body exists, what you see is the model.
- Rejected: stopping the whole part at the first failure (SolidWorks' old way). It hides which later features are fine.

**A feature made with a warning says so.** The kernel's warnings (the cut misses the body, the new material does not
touch it) were in the status but shown nowhere. They are now under the row in the tree and in full in the inspector.
- **A hole's points are projected onto its face** along the normal, however far away they lie. A sketch on the back of a
  plate places holes in its front.
- **A thread is judged by the side the material is on**: a shaft needs the major diameter, a bore the tap drill. Ø5 is
  an M5 shaft and an M6 bore; checking against both let M6 onto a Ø5 shaft. Diameter and side come from the mesh of the
  face (`cylinderOf`: the offset between two points along the change of normal is radius × change), which is exact at any
  mesh quality and needs no kernel call. A new thread takes the size that fits; an existing one is never changed, only
  warned about.

## ADR-121: Making a feature: tried at once, one undo step, Esc drops it (engineer's review 2026-12-28, findings 12, 15, 16, 32, 41, 42; 2026-12-31, lead)

A tool puts its feature into the document at once, and the picks fill it in. That keeps one source of truth and makes
the inspector the same for new and old features. But it showed: a pattern was red before anything could be picked, Undo
after Done left a broken half, and Esc left an empty feature in the tree.

- **A feature is "being made" from its tool to Done** (`apps/web/src/app/making.ts`). Opening another feature, a sketch,
  or editing anything else is Done too. Its steps stay separate meanwhile, so Undo takes back one pick. Done joins them
  (`DocumentStore.mark` / `squash`): afterwards one Undo removes the feature, and one Redo brings it back whole.
- **Esc and Cancel drop it.** Nothing is lost: Redo, or the button on the message, brings it back. An older feature
  has nothing to cancel; Esc closes it, as before.
- **What was never picked is not lost.** `missingPick` says what a feature still needs, in the order it is asked for.
  While it is being made, that is the prompt's job and nothing is marked. After Done the row says "Pick the axis to repeat
  around." instead of "its geometry is gone".
- **The feature is tried while its references are picked.** The view is rolled back to the feature's input then, so picks
  name what it starts from. The regen that shows it also runs the feature on a fork of the state
  (`RegenResult.trial`, with the change preview of ADR-103): the solid of a hole or a cut, the new faces of a fillet, or
  its error, straight after each pick. The fork's results stay in the cache, so Done computes nothing again.
- Rejected: a feature that stays outside the document until Done. Undo, autosave, sync and the inspector would all need
  a second path, and closing the tab would lose the work.

**A tooltip no longer takes the first Esc.** Radix marks the key press as used when it closes a tooltip, and after a
click in the toolbar one is usually open. `keyHandled` in packages/ui tells that apart from a press somebody used.

## ADR-122: Sketching to size (engineer's review 2026-12-28, findings 13, 14, 19, 20, 31 to 39, 69, 70, 72, 79; 2026-12-31, lead)

- **Sizes are typed while drawing** (`apps/web/src/sketch/sizes.ts`). Fields at the pointer show what the next click
  decides. A digit goes into the first one, Tab to the next, Enter places the shape. What was typed becomes a driving
  dimension, what was not stays under the pointer. Esc drops the typed values first.
- **A constraint can be chosen first**, and then asks for its picks (`constrain.ts`). Every constraint lists the
  picks it takes, so the menu, the prompt and the highlight under the pointer all say the same. Coincident of a point
  and a line puts the one on the other; Horizontal takes a line or two points.
- **Esc never leaves the sketch.** Pressed with nothing left to drop, it says that the sketch is still open and how to
  finish it. Losing the sketch mode by pressing Esc once too often was the most frequent annoyance in the review.
- **An angle is the one its label is put into**, always below 180°. The two values of four sectors need to be told apart
  in the file: `reversed` on `angle`, version 7.
- **A diameter across a centre line** is a `distance` with `across`: the label of a distance to a construction line or
  an axis is put beyond that line. The solver gets half the value. Not a kind of its own: every place that knows
  distances keeps working, and the flag can be switched on the label.
- **The edges of the face under a sketch can be used without Convert** (`model-edges.ts`, `sketch-face-edges.ts`).
  They are drawn faintly, under ids that never reach the document. The first constraint, dimension or curve that uses
  an edge brings the whole edge in as linked construction geometry, as Convert would. Only what this sketch and
  later features did not make is offered, and an edge that cannot be named is refused.
  - They give fewer hints than the sketch's own geometry: no parallel, tangent or level with, because on a part with
    many edges those hold by chance. At the same spot the sketch's own geometry wins.
  - Rejected: converting the outline when the sketch opens (SolidWorks' "auto-project"). It fills every sketch with
    references that nobody asked for, and each is one more thing to be lost.
- **The nearest thing under the pointer is picked, points before curves, and the origin and axes last** among equals.
- **The camera stays where it was put.** The view is fitted to a body once, when the first one arrives and nobody
  has moved the camera yet. After that only when nothing of the part would be visible.
- **A double-click opens** a feature from its row, and a sketch from its curves in the view. It used to rename;
  F2, Enter and the menu still do.
- **The grid lies on the plane you look along**, not always on the floor, and its chip shows the real step.

## ADR-123: Features and the 3D view (engineer's review 2026-12-28, findings 28, 29, 40, 43 to 50, 64, 67, 68, 71, 73, 74, 78; 2026-12-31, lead)

- **A click on the drilled face places a hole** (`apps/web/src/app/hole-points.ts`). The click becomes a point of a
  sketch on that face ("Hole 1 positions") that is made with the first one and used by this hole alone. The file does
  not change: a hole still refers to points of a sketch, so positions can be dimensioned, and old versions read it.
  A position is rounded to a tenth of the grid. Every click is one step for Undo, whatever it had to make.
  - A click on another face places nothing and says so. The hole would have to be projected from there, which is
    right for a point that was drawn on purpose but not for a stray click.
  - Rejected: coordinates in the hole feature. They could not be dimensioned to an edge.
- **The outline of a section comes from the mesh** (`packages/viewport/src/contour.ts`, `cutView.ts`): one segment for
  each triangle the plane cuts, in the main thread, because it is needed in the frame in which the plane moves. Above
  400,000 cut triangles it waits until the plane rests. The hatch is drawn by the cap's shader, with its own direction
  and spacing for each body.
  - **A cut edge stands for the face it runs in.** Measure picks that face, so the thickness of a wall is the exact
    distance the kernel gives, not one between mesh points. It never becomes a reference of its own: no feature may
    depend on a view setting.
- **A sketch is listed under the first feature that uses it** and stays there. It used to leave its parent when a second
  feature took it, and the rows jumped under the pointer. Deleting a feature offers to delete a sketch with it only if
  nothing else uses it, and moving one takes along only its own.
- **A group in the command bar always shows its own icon and name.** The tool used last is only where the arrow keys
  start. A slot that changes what it does cannot be learnt; the shortcut is for repeating a tool.
- **"Which one?" is not asked when the answer makes no difference** (`apps/web/src/selection/curves.ts`): all candidates
  are circles about one axis, or straight edges on one line, and the field takes an axis. That isn't a guess about a
  reference: the first candidate is taken because the result is the same for all of them.
- **A revolve takes its axis from the sketch** (`features/revolve-axis.ts`): the centre line, or else the origin axis,
  that the profile lies along. When two are equally likely, or the profile is on both sides of it, the axis is asked for.
- **Sizes of round things are diameters** when the whole circle is there, radii when it is an arc. The document package
  decides that (`cylinder.ts`), for Measure and for the size of a thread.

## ADR-124: Assemblies (engineer's review 2026-12-28, findings 6, 9, 10, 27, 30, 51 to 54, 65, 66, 77; 2026-12-31, lead)

- **A vertex nobody can see is not picked**, anywhere (`packages/viewport/src/hidden-vertices.ts`): where a circle
  starts and ends, where a seam meets its rim, the pole of a ball. Decided by the drawn lines through it: a closed line
  or a seam has no point there unless the lines have a corner or an end there. Rejected: a filter in the mate tool
  only, because Measure and box select would keep the wrong pick.
- **Where mates put a component is stored with the change that moved it.** Solved places used to be written by a drag
  or a mate edit only. When a part changed they were worked out on screen, and when the mate later broke, everything
  fell back to an older place. Now `AssemblySolver.unstored()` lists them and `DocumentStoreImpl.amend()` folds them into
  the last step: no step of its own, redo stays, undo gives back the exact old places.
  - A project that was only opened has no step to join, so nothing is written and it does not count as changed.
  - An assembly that is not open while a part changes keeps the place it had when it was last open.
  - Components on a hinge or a slider get their place written too. Two devices that change the same part differently
    can then get the question about placements that mate edits already cause (ADR-115).
- **Which way round a new mate goes is found out from the material** (`apps/web/src/assembly/fit.ts`). An edge has no
  outside, so the picks can't tell. Both sides are tried with the meshes on screen, along lines beside the axis, and
  the one where the two components are not inside each other wins. A tie takes the smallest turn. Rejected: a rule by the
  kind of edge, because the edge of a screw's head looks like the end of a pin.
- **The preview of a mate is the mate itself**, in one step that stays open until Done, like a feature being made
  (ADR-121). Rejected: a mate that lives in the session only. The tree, the solver and the save would each need a
  second path.
- **Why a mate lost its edge** comes from the persistent name, which says what made the edge. Only a feature that is in
  that name and failed, is suppressed, rolled back or deleted is given as the cause. Another failed feature of the part
  is said as a sentence of its own, because it is not known to be the cause. Cached shapes keep which features failed
  (`PartRecord` version 2).
- **Repeat on other holes** offers a hole of the same radius with a parallel axis whose rim has the same faces on the
  same sides, so the far end of a hole or the bottom of a counterbore is not offered for its mouth. Only for Fasten:
  with any other mate, where the copy ends up would be a guess.
- **The preview setting for assemblies stays**, but the first assembly switches it on. A feature that has to be turned
  on before it can be found is not found.
- **A narrow desktop window** gets the overlay panels of the tablet (amends ADR-099, "Desktop always docks"): with a
  mouse both panels dock from 936 px, where the view keeps 320 px. Not the phone layout, which is for reviewing.
- **One rule for masses** (`formatMass`): g below 1 kg, kg from there on, three decimals at most. A table on a sheet
  keeps the unit it was given.

## ADR-125: Drawings (engineer's review 2026-12-28, findings 3, 4, 5, 7, 10, 11, 21 to 25, 55 to 63, 75, 76, 80; 2026-12-31, lead)

- **A section line's ends follow the hole they were snapped to** (a reference with an offset). In a drawing of an
  assembly they are free points. Rejected: free points everywhere, which stay behind when the hole moves.
- **Centre lines are derived from what the view draws**: the two sides of a cylinder, where the mesh says that the face is
  one (`packages/drawing/src/sheet/rounds.ts`). Rejected: from the axes of all cylinders, which draws axes of holes that
  are hidden or cut away.
- **Cosmetic threads** come from the feature: the thread's other limit as a thin line and its end as a thick one
  (ISO 6410), dashed for ASME. A thread shorter than its face starts at the free end of the face, because the feature
  has no start side.
- **The Dimension tool offers the callout of a hole first**, and the plain diameter beside it. Rejected: the diameter
  first, which put Ø4.2 on the sheet for an M5 hole.
- **A new dimension stays on the pointer until it is put down.** Esc drops it and leaves nothing to redo. Any other
  tool or edit leaves it where it was placed by itself. Rejected: Esc keeps it, which leaves dimensions that nobody placed.
- **Callouts look for a clear place** (`placement/clear.ts`): a fixed set of places is scored against the lines and texts
  on the sheet. A crowded view can still end with an overlap, at the least bad place.
- **A new parts list goes to a free corner**, but does not move by itself when it grows: that would move a table the user
  has placed.
- **A lost dimension says its last value** when this session has shown it, or the value of the sketch dimension that
  drives it. The value is not stored in the file. The sheet never shows it, only the Attention list.
- **The projection symbol** has the cone's small end at the left in both methods, so the end view that shows both circles
  is the view from the left: at the right in first angle, at the left in third. The test derives this from the function
  that places projected views. The older drawing was its mirror image.
- **What an annotation of an assembly refers to is resolved in the part it is on** (`apps/web/src/drawing/assembly-annotations.ts`),
  in that part's own regen, and then put where the assembly has the component. Each reference names its component
  (`path`), so two copies of one part are never mixed up.
  - Between components the value is measured from the places in the assembly (`packages/drawing/src/placement/measure.ts`).
    Directions count as parallel within 2e-6 rad, because mates hold within 1e-6. Within a part it stays 1e-9.
  - What can't be measured exactly that way (the extreme of a ball or of a free curve, the distance between two curves)
    is refused with the reason, never approximated.
  - A dimension across components that an exploded view takes apart is refused, because the arrows would show another
    distance than the number.
- **"Do not section" is chosen, never guessed.** `Drawing.uncut` lists components for all sections of the drawing, not for
  one view: a shaft is whole in every section. The kernel leaves them whole before it removes hidden lines, so what is
  behind them is hidden correctly. Rejected: leaving out everything that looks like a shaft or a screw, because a wrong
  guess hides a cut that somebody relies on.
- **ISO 286:** every grade and deviation up to 500 mm is compared with the values printed in IS 919-1:1993, which has the
  text of ISO 286-1:1988. They were not compared with ISO 286-1:2010 itself, so the data keeps its mark "provisional";
  the sentence about it in the app is gone.

## ADR-126: New ISO drawings state "ISO 2768-m" (owner, 2026-12-31)

- The default was "ISO 2768-mK". The K is a class of ISO 2768-2 (general geometrical tolerances), which ISO lists as
  withdrawn since 2021, revised by ISO 22081:2021. Part 1 (the m, for sizes) stays.
- **What a new drawing no longer promises:** a general tolerance for flatness, squareness, symmetry and the like. Those need
  a tolerance of their own on the sheet.
- **Drawings that exist keep their text.** It is stored in the drawing and may have been agreed with somebody. It is changed in
  the **Sheet** panel.
- Rejected: a statement after ISO 22081. It needs a datum system and a tolerance value that only the designer can give.
