# Changelog

## Unreleased

- **New ISO drawings state "ISO 2768-m"** as their general tolerance, no longer "ISO 2768-mK" (owner, ADR-126). The K was a class of ISO 2768-2, which was withdrawn in 2021. General tolerances for flatness, squareness and the like are therefore no longer promised by default: give those their own tolerance. Existing drawings keep their text; change it in the **Sheet** panel.
- **Findings of an engineer's review, fixed** (`docs/ux-research/reports/2026-12-28-engineer-review.md`).
  - **A failed feature stops only what needs it** (ADR-120). One bad fillet used to block every later feature on the body. Now the rest of the part is made, and only a feature that needs the failed one waits.
  - **An old shape no longer lies over the new one.** The faded last good shape is shown only when a body is missing, and a line over the view says what it is.
  - **Making a feature** (ADR-121): each pick and value is tried at once, so you see the hole, the cut or the rounded faces, or the reason it doesn't work, before Done. Done makes it **one undo step**. **Esc** or the new **Cancel** drops it, and Redo brings it back. Nothing is red any more before you had a chance to pick, and a missing pick says "Pick the axis to repeat around" instead of "its geometry is gone".
  - **Esc works the first time.** An open tooltip used to swallow it.
  - **Warnings are visible.** A cut that misses the body or a thread that doesn't fit is marked orange in the tree and explained in the inspector.
  - **Threads** take their size from the shaft or bore you pick, and a size that doesn't fit is named with the one that does. A second thread on the same face is pointed out.
  - **Holes** take points from any sketch and project them onto the face.
  - **Section** in the toolbar works in an assembly, and is in the command palette only once.
- **Sketching to size** (the same review, ADR-122).
  - **Type sizes while you draw**: start typing with a rectangle, circle, line, arc, slot or polygon in hand, Tab to the next size, Enter to place it. Each typed size becomes a dimension.
  - **Constraints before or after the picks.** Choose one first and it asks for what it needs, as often as you like. The menu says what each one takes.
  - **Snap and dimension to the edges of the face** a sketch lies on, without converting them first. What you used stays linked to the model.
  - **Diameters of turned parts**: dimension half the profile to its centre line, and put the label beyond that line.
  - **Angles** are measured where you put the label, never 300° for 60°. A dimension shows where it will go before you click, also over other geometry. From a hole to an edge, it measures to the centre.
  - **Trim** shows the piece it will take in red.
  - **Esc no longer leaves the sketch**, and a message about an edit goes when you undo it.
  - **Double-click** a feature in the tree, or a line of a sketch in the view, to edit it. Rename with F2.
  - **"2 redundant"** can be pressed: it lists the constraints that say nothing new.
  - **The view stays where you turned it** when the first body appears or a preview changes. The grid follows the plane you look at.
  - Circles are round at any zoom.
- **Features and the 3D view** (the same review, ADR-123).
  - **Place holes by clicking on the face.** The places are kept in a sketch under the hole, where you can dimension them.
  - **Section view** cuts at once, through the middle. The cut is hatched and outlined body by body, its edges can be measured, and the handles are out of the way while you measure.
  - **Measuring a bore or a shaft gives its diameter.** Cut-off numbers, "−0" and doubled units ("48 mm mm") are gone.
  - **Revolve** takes the only region there is, and turns around the sketch's centre line instead of always the Z axis.
  - **Which edge is it?** Picks of the same feature are numbered and light up when you point at them. "Which one?" tells its candidates apart by size and place, and no longer asks when all give the same axis.
  - **The command bar stays put.** A group no longer turns into the tool you used last, names are not cut, and groups show that they open.
  - **The tree stays put.** A sketch used by two features stays under the first one.
  - **Parameters are filled from the keyboard**: Enter goes from the name to the value to the next parameter.
  - **Sketch keys** R (rectangle), C (circle), S (slot) and G (polygon). Dimension and Measure have different icons.
  - **Materials**: C45 (1045), 42CrMo4 (4140), ductile iron and bearing bronze. Dark materials no longer hide edges and holes.
  - **Done stays in reach** in long panels, and an STL export says that it is finished.
- **Assemblies** (the same review, ADR-124).
  - **A new mate goes the right way round and shows itself at once.** A screw picked by its head goes into the hole, two plates lie on each other. Flip it or give it a distance, then **Done** or Enter keeps it and Esc takes all of it back.
  - **Mates find the centre of a hole**, also where its circle starts and ends. That invisible point is no longer picked anywhere.
  - **Components stay where you last saw them** when a changed part costs a mate its edge. They used to jump back to an older place.
  - **Why a mate broke** is said by name ("Fillet 1 in Pillow block failed"), with a link to that feature. Components whose part has errors are marked, and the mass says that it is incomplete.
  - **Duplicate** (Ctrl/Cmd+D) copies components with the mates between them. **Repeat on other holes** puts a copy of a fastened screw on every other hole like its own, in one step.
  - **New assembly** is always offered, in the list of parts and in the command palette. The first one turns the preview on.
  - **Undo and Redo name their step**, and say so when it was somewhere you are not looking.
  - **Home** fits everything in the view, also an exploded one.
  - **Masses follow one rule**: g below 1 kg, kg from there on. The centre of mass has a line for each axis, and half a turn is 180°, not −180°.
  - **A part that is used** says where when you try to delete it, instead of asking first.
  - **A narrow desktop window** shows the model first. The panels open over it, and Export stays in reach.
- **Drawings** (the same review, ADR-125).
  - **A section line goes through the middle.** Drawn by mouse it is straight, snaps to the centre of a hole, an arc or the view (Alt: no snapping), and follows its hole when that moves. The section stands in line with the view it is cut from and moves with it.
  - **Threads are drawn** (ISO 6410, ASME Y14.6), and the Dimension tool offers the hole's callout first: `4× M5 ↧14`. The plain diameter is beside it, and is called a tap drill where it is one.
  - **Centre lines** on holes, bores and shafts seen from the side, a **Centre line** tool, and the pitch circle of a bolt pattern.
  - **A new dimension follows the mouse** until you click where it goes. An edge between two rounded corners offers its overall size too.
  - **Import** puts a callout only where what it points at can be seen, and shows each value, what it is on and why something can't be placed. Callouts keep clear of outlines, texts and tables.
  - **Lost dimensions are named with the value they had** ("radius dimension, was R6 mm") and with the feature that broke them.
  - **The symbol for the projection method** is drawn the usual way round: cone at the left for first angle, circles at the left for third. It was the mirror image, which can be misread as the other method, so export drawings again that others work from.
  - **Notes** go anywhere on a sheet. The title is the name of the part, a second drawing is called "drawing 2", sections and datums don't share letters, and a view at another scale says so.
  - **Undo and Redo** are always there in a drawing, and name their step.
- **Dragging in a sketch moves only what it has to** (owner report, ADR-119). An under-constrained sketch no longer swims when you pull one corner: everything a constraint doesn't force to follow stays exactly where it is. Pulling the rim of a circle changes its radius, and pulling an arc bends it between its ends.
- **Drawings of assemblies** (preview, ADR-118). **New drawing** works in an assembly too.
  - **Views** show the components where they are, with hidden lines exact between parts. An isometric or base view can show an exploded view instead, while the others stay together.
  - **Parts list** puts the table on the title block, one row per item, and it follows the assembly. You choose the columns, and whether sub-assemblies or the parts in them are counted.
  - **Balloons** (B): click a component, or drag to where the balloon goes. **Balloon all items** adds one for every row in one step. The numbers are those of the parts list and cannot go stale. A balloon whose component is gone says so.
  - **Sections** hatch parts that touch differently.
  - **Dimensions, tolerances and notes** work on views of an assembly, also from one component to another. They follow the components.
  - **Bolts and shafts stay whole in a section** when you say so: **Do not section** on the component.
- **Assemblies: mass, parts list and exploded views** (preview, ADR-117).
  - **Mass and centre of mass** of the assembly, or of the components you select. Parts without a material are named, and the total is of the others.
  - **Parts list** (T): what the assembly is made of, with quantity, part number, material and mass. Press a row to see its components in the view, or a component to find its row. **Parts only** counts through sub-assemblies. **Save as CSV** writes it for a spreadsheet.
  - **Exploded views** (E): drag a component out along an axis. A slider opens and closes the view step by step, and distances take expressions. Nothing in the assembly moves: it is only a view.
  - **On the phone** the Assembly tab now shows all of this, and what is selected.
- **Phone: the tabs of the bottom bar are as wide as their labels need** (owner report). "Assembly" used to fill its button from edge to edge.
- **Assemblies: all six mates** (preview, ADR-115). Beside **Fasten** there are **Revolute** (R), **Slider** (S), **Cylindrical** (C), **Planar** (P) and **Ball** (B), each with two picks.
  - **Dragging moves a component the way its mates allow**, and what hangs together moves together. It stays under the pointer from any direction you look.
  - **What can still move is shown**: in words for a component, as degrees of freedom for the assembly, and with a mark in the tree.
  - **Moves freely** in a mate's panel shows where the component is, and a typed value puts it there exactly. **Type** changes one mate into another.
  - **Mates that disagree** say how far off they are and with which other mate. A mate that adds nothing says so.
  - **Merging versions** no longer asks about the position of a component that its mates hold in place anyway.
- **Safari: a new drawing no longer hangs while it is built** (ADR-116). When the browser refuses the geometry engine's threads, the engine now goes on without them instead of waiting for ever. That holds for the 3D view too.
- **Enter takes the parameter or command you highlighted with the keys** (ADR-116). A list that opened under the resting mouse pointer could move the highlight to the row below the pointer.
- **Sign in to GitHub** (owner, ADR-114). **Connections → Add connection → GitHub** signs you in on GitHub's own page, and you choose there which repositories Wren may use. No access token to make. Then pick a repository from a list: Wren opens the project in it, or adds the open one beside the files that are there. It has to be set up once for the site (docs/SYNC_SETUP.md §5); until then GitHub takes an access token as before.
- **A sign-in that was declined or failed is now said** in the Connections panel, for Dropbox and OneDrive too. Signing in from a new, untouched part no longer comes back with "That document is no longer in the library".
- **Look straight at a face** (owner, ADR-113). **Normal to** in the right-click ring of a flat face, the **8** key and the command palette turn the view to it. It also works while a tool is picking, in an assembly, and in a sketch, where it goes back to the sketch plane.
- **Phones and tablets: accept your picks** (owner report, ADR-113). While you pick edges for a fillet, or anything else that takes several picks, the prompt has a **Done** button (**Next** when another pick follows). The inspector no longer covers the model during a pick on narrow screens.
- **Right-clicking during a pick no longer interrupts it.** It used to select the face and close the feature being made.
- **Drawings: datums and tolerance frames are drawn and moved correctly** (owner report, ADR-094 amendment 2026-11-18).
  - **A datum on a surface keeps its triangle outside the part.** The base sits on the surface's line (or its extension) and the triangle points away from the material, wherever the letter box is dragged. It used to flip into the part when the box was moved to that side.
  - **Leaders leave square.** A datum's leader leaves its triangle across the surface, or in line with the dimension line for a feature of size. A frame's arrow meets a surface at right angles. A box dragged off that line is reached through a corner instead of a slanted line. A box dropped close to the straight position snaps onto it.
  - **A datum on a diameter no longer sits on the dimension's own leader and value.** It takes the end of the dimension line that has no text beyond it, both when it is placed and when its triangle is dragged. Datums already stored at the wrong end are drawn at the free end, and the next edit stores that.
  - **Moving:** while a selected datum's letter box or frame is dragged, its handles move with it. The inspector's **End of the dimension line** flips the leader like a drag does. **Triangle (Arrow) along the line** also reaches the line's extension.
  - **No flicker on release:** after a drag, the sheet keeps its exact arcs and centre marks. It no longer falls back to polylines for a moment.
  - **Fewer needless rebuilds:** the sheet is no longer rebuilt each time the model's regeneration reports the same result again (a finer mesh pass, mass figures that did not change).
- **STEP with model dimensions and tolerances (PMI)** (M5a, ADR-100).
  - **Export:** the STEP option **AP242 with model dimensions and tolerances (PMI)** is on when the part has annotations. Dimensions (linear, diameter, radius, angle, with ± deviations or ISO 286 fits), datums and feature control frames go into the file as semantic PMI on the exact faces, plus the annotations as drawn (presentation), so viewers that only show graphics show them too. Leave the presentation out with its switch (then annotation ids do not survive a re-import, and the summary says so).
  - **After the export** a summary in the corner says how many went across and lists every annotation left out, with the reason: needs attention, on sketch or construction geometry, a kind not exported yet, or a modifier STEP cannot carry here. Notes say what was written differently (an H8/f7 fit writes H8). It never blocks the model; close it when done.
  - **Import:** a STEP file's PMI becomes the part's annotations on the imported faces, in one undo step, keeping the ids of files Wren wrote. The same kind of summary lists what could not be read. If this version cannot read a file's PMI, it says so instead of saying nothing.
- **iPad uses the desktop layout at touch size** (owner, ADR-099). No more slide-up sheet over the model: the iPad has the top bar, a feature tree and params panel on the left, a context inspector on the right that opens while you edit, and the floating command bar, all with 44 px targets. On a landscape iPad the panels sit beside the view. On a portrait iPad (under 1096 px wide) a panel opens over the view, one at a time, and closes with its button, Escape or a tap outside; the model shifts into the free area but is not zoomed or re-fitted. The drawing page does the same. Gestures, Pencil, long-press, the radial menu, the context bubble and the keypad are unchanged. The phone keeps its bottom sheet. The iPad's visual baselines changed once.
- **Orthographic 3D view by default** (owner, ADR-098). The part is no longer drawn with perspective: parallel edges stay parallel, so a hole seen straight on shows no wall and size does not change with depth. Perspective is a setting.
  - **Settings, Navigation, View, Projection** (Orthographic or Perspective), remembered on this device, and the palette commands **Orthographic view** and **Perspective view**. Switching keeps the target and the size of what you are looking at, with no jump.
  - Everything works the same in both: wheel and pinch zoom toward the surface under the cursor, orbit about the cursor pivot (turntable and trackball), pan with the grabbed point under the cursor, fit with the sheet open, the standard views and the view cube, touch, Pencil and 3D mouse. Picking, box select, section planes, previews, handles, markers and the sketch and reference overlays follow.
  - The 3D view's screenshots change once (the part is drawn parallel).
- **3D mouse: clearer reverse switches.** Settings → Navigation → 3D mouse → "Reverse a direction" names each move in plain words (slide left/right, lift/press, push/pull, tilt forward/back, tilt left/right, twist) with its axis code (X, Y, Z, Rx, Ry, Rz, as in diagnostics). Owner feedback: the per-axis invert switches were not found.
- **3D mouse fixes from the first real-device check:** tilting forward/back and twisting now turn the model the right way; after a reload the mouse reconnects more reliably (only its motion interface is used, a busy device is retried, and coming back to the window rescans), and when the browser has forgotten the permission the diagnostics and Settings offer **Pair again**.
- **3D mouse navigation** (M4.5, ADR-096 amendment; the device and viewport half).
  - **A 3D mouse now orbits, pans and zooms in the viewport**, not just zooms. Pair it in Settings; it reconnects on later visits. Chrome and Edge only (WebHID); Safari and Firefox say so plainly.
  - **Orbit** turns about the same pivot as a mouse orbit (the surface under the cursor, else the model's centre), with the pivot marker, and follows the turntable or trackball setting. **Pan** moves the model in the view plane at about one view width per second at full push, at any zoom. **Push and pull** zoom toward the surface under the cursor, like the wheel.
  - **Never fights a drag:** while a mouse, pen or finger gesture is in progress the device is ignored. If the vendor driver also sends wheel events for push and pull, those echoes are dropped so the zoom does not double.
  - Loaded only when the browser has WebHID, after the first paint.


- **Start-up budget** (owner, ADR-097): the release gate for start-up is the measured cold shell start (1.5 s on fast 4G); the initial-route JavaScript cap is raised from 250 to 500 kB gzip as a backstop. Large editors still load on demand.
- **3D mouse settings, diagnostics and buttons** (M4.5, ADR-096 amendment; the UI half, the device layer is separate).
  - **Settings, Navigation, 3D mouse:** **Pair a 3D mouse** (one click, the browser asks once), the paired device's name, sensitivity 0.25 to 4, a dead zone, rotate and pan/zoom on or off, dominant axis, and an invert switch for each of the six axes. Values change in place and are remembered on this device.
  - **3D mouse diagnostics** (Settings, or the command palette): always says what is going on and the fix. A browser that cannot read a 3D mouse, a device not yet paired, one that is unplugged, one a vendor driver may be holding (close the driver's app or allow browser access in its settings), and a live device with six axis bars and the buttons pressed. It also explains doubled zoom: turn off the driver's wheel emulation for the browser.
  - **Buttons:** the keymap editor lists the 3D mouse's buttons as you press them, each with a command: fit, radial menu, repeat last, front, top, right or isometric view, toggle rotation or dominant axis, or nothing. Button 1 opens the radial menu and button 2 fits by default. The mapping is remembered on this device.

- **Drawings: more things to dimension** (M4.1, ADR-095 amendment).
  - **Centre lines while measuring:** with the Dimension, Angle or Ordinate tool on, the origin's axes, each sketch's origin and axes, construction points, reference planes, axes and points, and a circular pattern's pitch circle show as thin chain lines over the views. Pick one like an edge. A dimension that uses one draws it on the sheet. A model edge always wins over a centre line under the pointer.
  - **Circles wait for a second pick:** pick another circle for the centre distance, or the same circle again for its diameter (Alt for a radius, Shift for its size as a plain linear dimension across it). The inspector switches a diameter between **Ø**, **↔ linear across** and **↕ linear across**, one undo step each.
  - **Section views:** the edges of a cut face pick the model face the cut runs through, so a wall thickness or a bore's diameter in a section follows the model. A drafted wall measures its true thickness.
  - **Draft angles:** in the Angle tool, Shift on the second cut edge (or **From the normal of the second face** in the inspector) measures from that face's normal.
  - **Fillets and spheres drawn as curves:** a curved outline waits like a circle. Pick it again, or another piece of the same face's outline, for its size: a fillet's radius, a round face's diameter (Alt: radius). A face that is not round is refused with the reason.
  - **Hidden and tangent lines** can be picked when the view shows them. Visible lines win where they overlap.

- **Drawings: datums on widths, leaders on an edge's extension, smooth leader drags** (ADR-094 amendment).
  - **A datum on any feature of size:** pick a width or a diameter dimension. The datum names that dimension (its median plane or axis) and follows it. The inspector says what it is bound to. Import places such datums in line with their dimension.
  - **Extension lines:** a datum's triangle and a frame's arrow slide past the end of the surface's line onto its extension, which is drawn as an extension line.
  - **Leader drags** (attach point, bends, text) are drawn at display rate and write nothing until you let go: about 8 ms per frame on the desktop and 11 ms on a throttled tablet. Leaders attached to a dimension follow it while it is dragged.
  - **Fixes:** the sheet tabs show an add, rename, reorder or undo at once (they waited for the sheet to rebuild). Exact edges are no longer replaced by draft ones after a drawing undo.

- **Drawing sheet: dragging is smooth, dimension text moves, a detail circle can be resized** (owner feedback after M4, ADR-094 amendment).
  - **Drags:** a drag is drawn at display rate and writes nothing until you let go: one undo step, Escape leaves nothing. Frame time on the bracket drawing fell from about 190 to 300 ms to under 10 ms (p95), on the tablet tier from about 290 ms to about 13 ms. Views, dimensions, tables, cut-line vertices and detail circles.
  - **Dimension text:** drag it along its line (past an extension line it goes outside), or across the line to snap above, inline or below, with a hint. Arrow keys move the selected dimension's text; the inspector has the same as Text position and a typed shift. Angle, radial and leader text drag freely. Touch: a 44 px target. SVG, PDF and DXF carry the side.
  - **Detail circle:** a selected detail view has a radius handle and a centre handle on its parent, the detail redraws live, one undo step; the inspector has radius and centre fields.

- **Drawings: sheet tabs, and datums and frames on surfaces and features of size** (owner feedback after M4; ADR-094 amendment).
  - **Sheet tabs** along the sheet's edge on every tier, each with its number and name. Desktop and tablet add a sheet, rename it inline, delete it with an inline confirmation, reorder by dragging a tab (or with the move buttons), and move a view to another sheet: from the view inspector's **On sheet** field, or by dragging the view onto a tab. A view takes the views aligned to it along. Ctrl/Cmd+PageUp/PageDown switch sheets, and the drawing reopens on the sheet shown last. The phone switches only. Every action is one undo step.
  - **Export:** the PDF has every sheet, one page each. SVG and DXF export the current sheet, or every sheet as one .zip.
  - **Datums and tolerance frames on a surface:** pick the line a face is seen as. The annotation refs that face. The datum triangle sits on the face's line, and a frame's arrow ends on it.
  - **On a feature of size:** pick its diameter dimension. The datum (the hole's or shaft's axis) sits at the end of the dimension line, in line with it. A frame sits under the dimension's text and applies to it.
  - **Leaders:** the attach point slides along its line, bends can be added and dragged, and the text drags. Each has an inline field.
  - **Import** places the model's datums and frames in the same forms.
  - **Not yet:** a datum on a width's median plane, and a triangle on an extension of the face's line. Both wait on contract changes, and the tool says so.

- **Reference planes, axes and points are drawn in the model view** (owner report: a plane made in the model view was not shown). A plane is a translucent square with an outline and its name, an axis is a dash-dot line, a point a crosshair, in a teal reference colour in both themes, drawn after the bodies without ever hiding them. Click one to select it: a plane starts a sketch, an axis feeds a revolve or a pattern, a point is a point reference. Every plane, axis and point row in the feature tree has an eye (every shell, 44 px on touch); hiding is document data, survives a reload and makes the reference not pickable in the view. **Show origin planes** / **Hide origin planes** in the palette (per device) draws the XY, XZ, YZ planes and the X, Y, Z axes; they also appear while the sketch plane chooser is open. The palette's Plane command no longer starts a pick that hid the new plane. ADR-093.

- M4 gate follow-ups (ADR-092 amendment):
  - **New drawing tools:**
    - angular dimensions between two edges that meet;
    - ordinate dimensions sharing a lane;
    - chamfer callouts (`2 × 45°`) bound to the chamfer feature;
    - an `N×` instance count on a dimension, drawn from the resolved count, never typed;
    - half and offset sections, by dragging or typing the cut line's corner points;
    - a rotation for a base view;
    - a part properties table.
  - **Print at true scale:** Export → Print, or Ctrl/Cmd+P.
  - **Editing:** layout values are typed inline as expressions with units, one undo step each. Escape during a drag undoes it and leaves no history entry.
  - **Import:**
    - never draws a dimension over another view;
    - never places one twice;
    - places fillet, chamfer and revolve values from exact anchors;
    - skips full-turn revolve angles;
    - measures hole callout leaders from the real hole rim.
  - **Fix:** the drawing route sat above pop-overs (keypad, parameter lists).
  - **Initial route:** 236.67 kB gzip with ADR-093 (limit 250 kB).

- M4 in the app: **drawings**. A lazily loaded drawing route over the model: ⌘K "New drawing", or the Drawings section of the inspector (the phone's Parts tab lists them for review). The first drawing of a project asks for the standard (ISO or ASME) and the projection method (first or third angle) inline, never as a dialog, and remembers the choice; the sheet, template and style follow it. Base views in one tap, top and side views, an isometric, section views (drag a cut line) and detail views (drag a circle). Drag an arrow out of a selected view to add an aligned view, which follows the projection method (switching first and third angle edits nothing). Scales are inline expressions (`1:2`), and the drawing and each view can show a configuration, badged. **Import model annotations** places the model's dimensions on the views that show them true-length as one undo step. A dimension tool picks edges on a view, tolerances are typed inline as written (`±0.1`, `H7/g6`), and datums, tolerance frames, surface finishes and hole callouts are added the same way; dimensions drag between lanes. A promoted driving dimension is read-only. The title block is edited inline: bound values show, overrides are badged and reversible. A needs-attention list (search, grid zone, **Reattach…**) never shows a stale value. Export PDF (vector, true scale), SVG and DXF R12/R2000. The edges of the views and the dimensions come from the exact hidden-line engine in the drawing kernel (OCCT, lazy, 2.09 MiB brotli). Phone: review only. ADR-092. The initial route grew by 0.56 kB gzip (235.4 to 235.96 kB).

- Parameters you can find and apply (ADR-080). Every value field (sketch dimensions, inspector fields, the on-canvas chip) now offers matching parameters, with their values, as you type a name (↑/↓, Enter or Tab to accept, Esc closes the list and keeps your edit; it works mid-formula and never gets in the way of numbers or units). **fx**, a leading `=` or Alt+↓ list them all, and **Make parameter** turns the current value into a named parameter and links the field to it in one undo step. A field or dimension driven by a parameter shows it (`width = Ø80`, an `fx` badge), and the Params tab says **Used by N**, expandable to the features and sketch dimensions that use it (choosing one selects it, opening the sketch if needed). A parameter can also be dragged from the Params tab onto a dimension label or a field with a mouse, finger or Pencil. The initial route grew by 1.07 kB gzip; the rest loads on demand.

- M3.7 in the app: **part configurations**. A configuration pill in the top bar (desktop and tablet always, so "New configuration…" is one tap away; on the phone a chip, only once the part has a configuration) switches the active configuration and shows each one's status (OK, failed, needs attention, not yet built) from a background rebuild-all check that runs on idle in separate regen slots and is cached by resolved values (never on save). New configurations start from Default or the active one. A **configuration table** (Manage…, a panel over the viewport, lazy-loaded) edits parameters, every feature's expression and option fields, suppression per feature, material, colour, part number and description inline; a pasted TSV block creates configurations in one undo step; the mass column comes from the background builds. **Edit scope is decided at the point of edit**: editing an inherited value edits Default and shows an undoable "Changed in all N configurations"; an overridden value, or one with the one-shot "This configuration only" chip, writes only the active configuration; override markers carry "Reset to default" in the inspector, the Params tab and the table. The feature tree suppresses in this configuration only or in all (the phone: this configuration only). Overrides that no longer apply mark the feature "needs attention" in that configuration with the cause; a missing active configuration is "needs attention", never a silent Default. Export STEP, STL, 3MF or GLB for the active configuration or all, one file each named by part number (else document name and configuration name); name collisions warn and write nothing. Part number and description are editable in the part inspector, which also lists the mass of every configuration. The merge panel names configuration conflicts in plain words. ADR-074, ADR-079.
- Section view fixes: a persistent **Section** chip (Exit section, Flip, Edit) in the viewport on every shell for as long as the cut is on (Esc exits too; closing the panel no longer leaves an invisible cut), and a **rotatable cut plane**: two tilt fields in the panel that take angles with units (`15deg`, `0.2rad`), a numeric offset, and an in-view manipulator with an offset arrow and two rotation arcs (snap to 15 degrees with Shift or a held finger, and onto the X/Y/Z planes within 3 degrees). Face planes tilt too; caps stay filled. The section is still view state, not document data. On the phone the rollback bar now has its own row-height gap, so tapping the row above it selects that row. The plane handles are hidden during push/pull and sketch mode and return afterwards, exiting resets both tilts, and the phone's arcs and offset arrow are covered by touch E2E. ADR-073.
- M3.6 in the app: **feature tree folders** (select features, Add to new folder from the tree menu, the ⌘K palette or the radial menu; inline rename; collapse and expand, remembered per document on this device; drag a folder's run to a new position; suppress, show or hide sketches, or roll back to before a folder; one undo step each), **per-sketch eye toggles** (document data: a consumed sketch can be shown, an unconsumed one hidden, "Reset to automatic"; Show all / Hide all / Reset sketch visibility in the palette), and a **phone Features tab**: a review-only feature tree with a draggable **rollback bar** (a real, undoable rollback edit; no stepper or preview mode). A long press on a row offers Suppress / Unsuppress, Roll to here and the sketch Show / Hide; folders collapse and expand; there is no Delete, Edit, Rename, reordering or folder editing on the phone. The tablet and desktop trees are unchanged. The merge panel shows merge notes (a folder kept in one piece) and names folder and visibility conflicts in plain words. Sketch visibility now treats a sketch whose consuming feature is rolled back as unconsumed. ADR-068.
- Pencil press-and-hold grabs sketch geometry (no tool selected): hold still about 0.3 s on a point, a circle or arc centre or edge, or a line to drag it with the solver (one undo step); a quick stroke still draws, and one that starts at a corner joins it. Pencil hover preselects what a hold would grab.
- Tablet fixes: the sketch toolbar starts with an explicit **Select** tool (arrow) that drops the active drawing tool, and on touch the active tool shows a plain ✕ "Done with <tool>"; the Pencil still draws freehand when no tool is active. A ✕ "Clear selection" sits on the context bubble and the selection inspector, and tapping empty space clears the selection. Sketches consumed by a feature (extrude, cut, revolve, cut-revolve, sweep, loft, hole) hide again on every path once that feature is no longer being edited; a revolve's axis counts as consumed too. The feature tree reveals a nested sketch that the selected feature is built from.
- M3.5 in the app (navigation, input and sketch curves): the left mouse button picks and box-selects (left to right = window, right to left = crossing; Shift adds, Ctrl/Cmd toggles) and never orbits; orbit turns about the surface point under the cursor with a pivot marker; four mouse presets, turntable or trackball, invert zoom and orbit speed in a new **Settings** panel (gear, ⌘K; also on tablet and phone), kept in `wren.navigation`.
- Radial menu on a right click, a finger or Pencil long press, or a held Q: at most seven commands for the selection plus a fixed Repeat slot, flick before it draws, Space repeats; the context bubble stays on tap-select.
- "Which one?" lists overlapping candidates in a stable order (kind, depth, id); Tab and Shift+Tab step the preselection under a still pointer, Enter picks it.
- Shortcuts bind the physical key (`KeyboardEvent.code`) through a keymap you can edit in Settings (conflicts with each other and with browser shortcuts such as Ctrl+W are flagged; `wren.keymap`); holding Ctrl, Cmd or Alt for 0.6 s shows the shortcuts available now. The sketch toolbar follows the same keymap.
- Errors at their cause: needs-attention, error and blocked features name the upstream feature ("Fillet 2 lost its edge because Extrude 1 changed (depth 10 mm → 4 mm)"), the name selects it, blocked chains lead to the root, a deleted cause offers Undo; conflicts name their constraints and geometry, highlight the whole set on hover and mark the last-added constraint's removal as the suggestion.
- Sketch curves in the app: ellipse (Shift+E), elliptic arc (Shift+A), control-point spline (B) and through-point spline (Shift+B), with previews; Enter, a double-click or a double-tap ends a spline, tapping its first point closes it; Pencil ovals and smooth strokes become ellipses and splines.
- Sketch dimensions are drawn with extension lines, a dimension line with arrows, leaders and angle arcs, and their labels drag (one undo step "Move dimension"; the value never changes).
- Feature lineage: a selected face, edge or vertex shows "Made by" its feature and sketch with Edit buttons; a feature selected in the history shows what it is built from and what uses it.
- Convert Entities and linked re-projection ask the kernel for exact curves: ellipses, elliptic arcs and B-splines become exact linked entities instead of polylines.
- The feature inspector, sketch toolbar and overlay, radial menu, settings panel and shortcut overlay load on demand: the initial route is 243.6 kB gzip (it had grown past 250 kB with the M3.5 packages).
- IGES import end to end (M3 gate B1): `.igs` / `.iges` from the Open/Import pickers, drag and drop and the installed app's file handler. Surface models are sewn into solids; an open surface model comes in as a surface body with a warning and is refused as an add/cut/intersect tool.
- Imports are placed and named by the kernel's `import` feature instead of the M1 TypeScript workaround (BREP rewrite, re-import, naming by a no-op intersect). Persistent names of imported faces, edges and vertices and the body ids are unchanged, checked against a golden recorded with the old path, so existing references keep resolving.
- M3 in the app: every M3 tool is wired — extruded and revolved cut, sweep, loft, shell, draft, hole wizard (ISO by default, sizes from the tables, counterbore and countersink overrides), cosmetic thread, mirror, linear and circular patterns (sources from the tree or the model, skip toggles), reference plane, axis and point. Tools ask for each reference in turn with a prompt; reference chips for origin planes and axes and reference features; M3 shortcuts and context actions (inspector and touch bubble).
- Sketch Edit menu in the app: offset, convert entities (projected in the kernel worker, linked), trim / extend, sketch fillet / chamfer and mirror, each one undo step named after the operation; Linked panel with Unlink and Re-pick for lost sources; a Point tool (P); labelled sketch toolbar on touch.
- Linked sketch entities follow their edges on regen through packages/sketch's `reprojectLinked` (kernel-client default).
- Fillet / chamfer with "Propagate along tangent edges" off: the refusal names the tangent edges it would pull in.
- Draft inspector explains the angle (positive: inward away from the neutral plane, on the faces' side).
- M3 acceptance E2E: the ten reference parts built entirely through the UI from their spec steps, mass checked within 0.1 % at the baseline and every CSWP stage.
- Sketch editing (M3 workstream 1, `@wren-cad/sketch/edit`): offset entities (one driving signed `offset` dimension, joins, caps, solved downstream of planegcs), convert entities (linked, fixed, re-projected in place, lost sources reported), trim/extend, fillet/chamfer with virtual sharps, mirror tied by symmetric constraints; linked geometry named in conflict explanations.
- Test fixtures: the M3 reference-part suite (PLAN 12A), 10 original parts with specs, drawings, derived masses, CSWP stages, a spec-to-`WrenDoc` builder, real-kernel goldens (parts using M3 features are skipped until they merge) and independent FreeCAD checks (all 40 cases within 3e-12 of the analytic volume).

### M0 — Foundations

- Plan, project memory (`CLAUDE.md`), subagent definitions, ADR-001 (stack), ADR-002 (kernel toolchain).
- `packages/contracts`: document schema, naming grammar, kernel/viewport/runtime APIs; C++ façade header.
- Kernel: OCCT 8.0.1 Wasm façade (`execFeature` box, `mesh`, `massProperties`), threaded and single-threaded builds (≈ 1.3 MB brotli each), Comlink worker with transferable meshes, golden tests.
- Viewport: three.js WebGPU/WebGL2 engine, studio look, fat-line edges, fading grid, camera-controls orbit/pan/zoom on mouse and touch.
- UI: tokens (light/dark, WCAG AA), Inter, motion presets, primitives, desktop/tablet/phone shells, ⌘K palette.
- Platform: PWA (injectManifest), single SW with COOP/COEP injection, offline kernel cache, CI, Pages deploy.
- App: shell + lazy viewport + kernel worker integrated; OCCT box on screen in ≈ 1 s warm, offline, and in single-threaded fallback.
- Materials and density on parts (ADR-004); GPL-3.0-or-later (ADR-003).

### M1 — Parametric part modeling
- Kernel: sketch regions, extrude/revolve/fillet/chamfer/boolean/plane with history-based persistent naming; STEP (AP214/AP203/AP242), STL, BREP export; STEP/BREP import; mass + inertia from density.
- Regen engine: incremental, hash-cached regeneration in the kernel worker; reference resolution name → fingerprint → needs attention (never guesses); ghosts; multi-body.
- Sketcher: PlaneGCS solver worker with verified residuals, per-entity DOF, minimal conflict sets with plain-language fixes, inference.
- Document: expressions with units (incl. compound), undo/redo with coalescing, deterministic project folder + `.wrencad`, materials library, JSON Schema, FILE_FORMAT.md.
- App: welcome card + demo bracket, library with autosave, feature tree/params/inspector, picking, sketch mode, features, export (STEP/STL/3MF/GLB/BREP/.wrencad), ⌘K check for updates.
- Licence notices shipped with the site (THIRD_PARTY_NOTICES.txt).
- Import: STEP/BREP as solids, STL/OBJ/3MF/GLB as reference meshes, from Open…, ⌘O, drag and drop or the OS; bytes stored in the project (`imports/`) by sha256.
- Healing: rebound references persist with the next edit (ADR-008); needs-attention references show a ghost at their last position, one-click re-pick and a "Which one?" chooser.
- Sketch dimensions: horizontal/vertical by label placement, aligned with Shift, Ø ↔ R, driving ↔ reference.
- Files: cached meshes in `.wren/meshes/` (cached open ≈ 0.4 s); extra project files survive library and `.wrencad` round trips; opening an older copy never overwrites a different library entry; a pending autosave is written with its own document's files when another document loads.
- Published JSON Schemas at `/wren-cad/schema/`; the fake engine is dev/test only.
- Acceptance: the PLAN §12 bracket built through the UI on the real engine, three parameter edits, STEP export and re-import (volume within 1e-6; holes checked to move).
- Fixes: fast clicks close a sketch loop on its start point; several-group expressions convert Ø ↔ R correctly; CI E2E runs on one worker with real waits.

### M2 — Touch & tablet excellence

- Brand: the perched-bird logo and whittling loader (brand kit in `brand/`). App icons, maskable icons, Apple touch icon and an adaptive favicon; the bird in the top bar and on the welcome card; a boot splash with the loader until the app renders; the loader in the view while the kernel streams in with nothing cached. Theme-aware: one inline SVG follows light/dark, the wing takes the app accent, and reduced motion shows the still bird.

- Platform: installed iPad/iPhone PWA hardening (no page zoom or scroll, no callouts or rubber-banding, safe-area variables), iPadOS-as-Mac tier detection, tier policy (regen cache, mesh quality, phone lazy kernel boot); CI performance gate (shell TTI, memory, viewport probes with a SwiftShader factor), non-gating Lighthouse job, failure-only Playwright traces.
- Sketch: Pencil stroke recognition (`recognizeStroke`, `@wren-cad/sketch/recognize`, pure TS, ≈ 0.2 ms for 500 samples): line, polyline, rectangle (rotated or snapped axis-aligned), circle, arc (CCW), scribble; snaps H/V, right angles and closure; `strokeFragment` turns it into entities + constraints. Solver polish: driving dimensions and coincidences hold to ≤ 1e-10 mm, so sketches dimensioned to meet are exactly coplanar (ADR-011).
- UI: tablet shell reworked (PLAN §9.1): slim tool rail with Sketch / Solid / Modify / Inspect groups and flyouts, a context bubble that follows the selection (flips at the edges, never covers the anchor), and a three-snap bottom sheet (peek / half / full) with drag, fling and an accessible handle. Phone shell gains real Parts, Measure and Section panels (lazy). Inline keypad now has units, an expression row and parameter names, never covers its field, and hands over to the OS keyboard and back. Push/pull value chip, non-modal bracket tutorial coach marks (`useTutorial`, `bracketTutorial`), long-press menus on history rows, 44 px targets throughout, `overflow-clip` stages, motion presets mirrored as CSS tokens (ADR-012).

- Kernel: push/pull of planar faces (`PushPullFeature`): prism + fuse/cut. Seams the move creates are merged, so a pulled box stays a six-face box and a pocket pulled flush closes. Names per naming.ts M2: moved faces keep their names, walls are `F…:side(<edge>)`, swallowed faces disappear. The result is always BRepCheck-valid (ShapeFix only when needed). Clear errors for curved faces and for pushes that remove the whole body (ADR-013).
- Kernel: exact `measure`: distance with closest points, angle between planar faces or straight edges, edge length, face area, radius of circles/cylinders/spheres, vertex position.
- Regen engine: push/pull end to end (faces resolved like any ref, on one body; downstream refs to moved faces and walls survive upstream edits). `ModelingApi.measure(partId, a, b?)` on the latest regen, with targets resolved exactly as `refFor` resolves them.
- Viewport: `TouchViewport` — twist-roll plus tap/double-tap/long-press/two- and three-finger-tap gestures with palm rejection (`setInputPolicy`), throttled `onCamera`, `zoomTo`, section planes with stencil caps (WebGPU and WebGL2), same-frame push/pull prism previews, constant-size arrow handles picked before geometry, tone/dash markers and `SketchResult.points`; idle shader warm-up and a 1M-triangle frame-time assertion (`WREN_PERF_ASSERT=1`).
- App integration (ADR-016): gestures (tap selects, double-tap zooms, long-press bubble, two/three-finger undo/redo); context bubble at the selection; push/pull tool with arrow drag, same-frame preview, value chip and keypad, recorded as an undoable `PushPullFeature`; Measure (desktop/tablet Inspect, phone tab) with markers and labels; Section (axis or face, offset, flip, caps); Pencil strokes recognised live in sketch mode, palm-safe; the bracket tutorial from the welcome card and ⌘K, completed touch-only on iPad emulation; tier policy and the phone's lazy kernel; attention markers as viewport markers; orphaned import attachments never saved; overlays clear of the rail, top bar and sheet.
- UI: the desktop command bar is grouped (PLAN §9.1): Sketch, Solid, Modify, Hole, Inspect and More, rendered from the same `toolGroups` as the tablet rail (the flat `commandBarTools` list is gone). A category button shows its last-used tool (per user, localStorage) with a flyout indicator; click opens the flyout, a long press or an upward drag does the same on touch, Escape/arrows/Enter work from the keyboard, shortcuts still run tools directly. Disabled tools carry their own hint ("Coming in M3") instead of a blanket "Coming in M1". Hole is its own category, so the tablet rail gains a Hole button too.
- UI: sketches that exactly one feature uses nest under it in the feature tree (ADR-015): collapsible, collapsed by default, `aria-level`/`aria-expanded`; shared sketches stay top-level with "used by N"; a feature moves with its sketch (one undo step); the rollback bar skips the gap between them; deleting a feature with a nested sketch asks inline ("Delete sketch too" / "Keep sketch"); "Show sketches in the history" (tree menu and palette, remembered per user) restores the flat list. The nesting is computed from the features' references (`computeNesting`, unit-tested); the document is unchanged.
- Sketch reference geometry (ADR-017 item 1): every sketch has a fixed origin and axes (`@origin`, `@x`, `@y`). Constraints and dimensions can reference them (coincident, point on, horizontal/vertical alignment, midpoint, symmetric, parallel, perpendicular, tangent; distance, h/v distance, angle; driven dimensions measured); they carry no DOF, conflicts name them in plain words, and regen solves them identically. Drawing snaps to the origin and onto the axes; sketch mode draws them (dashed axes across the view, origin glyph), and the dimension and constraint tools pick them, behind the user's own geometry. Sketches no longer need `fix` to be fully constrained (the bracket acceptance anchors to the origin).
- Gate fixes (D1, D2, D9): in sketch mode a second finger cancels the one-finger draw/drag/pick and both navigate (pinch, pan, twist; two/three-finger tap undo/redo with no stray anchor or line); a double-tap with a drawing or dimension tool active is a tool click, never fit; presses are tracked per pointer id (a pen tap with a resting finger selects); the tutorial's rectangle step completes when the sketch contains a closed loop, stray lines or not.
- Fix (M2 gate): push/pull of faces facing different ways runs one step per normal group, in a fixed order, re-finding later faces by name; a plate's top + side pulled +5 is now the uniform offset (63750 mm³, was 62500 with a notch at the corner), a face swallowed by an earlier step fails the feature with the face named, and the preview fills the corner too (ADR-013 addendum).
- Fix (M2 gate): phone export: STEP and STL are only unavailable when the kernel failed to start. Choosing one (or pressing Export) boots the lazy kernel, the form shows its loading progress, then the file is written; a target that becomes unavailable is never shown checked-but-disabled. Phone E2E for STL/STEP export and for a parameter edit that boots the kernel.
- Fix (M2 gate): 44 px touch targets on touch tiers for the welcome card actions and its Close button, the floating Library button, the prompt chip's Esc and the Params "Add description" (ADR-012 item 6), measured in the tablet and phone E2E; the landscape bubble-overlap check in m2-touch is now a real overlap assertion.
- Fix (M2 gate): measure picks follow edits: after each regen face and edge picks are found again by persistent name (vertices by position), and picks that no longer resolve are dropped, so an undo while measuring never silently measures another face.
- Fix (M2 gate): the bubble's Sketch action and undo/redo deferred behind a busy sketch are tracked, so `idle()` waits for them.
- Fix (M2 gate): the keypad never covers its field on landscape phones (844 × 390): it also goes beside the field or docks at the top, and when even the compact layout would cover it, the field is scrolled up within its sheet to just above the keypad (ADR-012 item 5).
- M2.5 (platform): sync Worker in `worker/` (git proxy, OAuth token exchange, WebDAV relay; ported from Mycelium), typed provider configuration from `VITE_*` repository variables, service-worker rules for provider traffic and OAuth redirects, `docs/SYNC_SETUP.md`.


### M2.5 — Connections, sync & version control

- Regen engine: regen slots (`RegenRequest.slot`: `'main'` or `version:<id>`, each with its own cache, latest state and revision; at most 2 version slots per part, LRU, tunable with `configureRegen({ maxVersionSlots })`; `closePart(partId, slot?)`) and `ModelingApi.compare`: geometric diff B − A / A − B from the existing boolean feature (multi-body sides unioned first), meshed and transferred, with volumes and each side's mass and bounding box; golden tests on the 5 acceptance fixture pairs (volumes to 1e-6).


### M2.5 — Connections, sync & version control

- Sync: `@wren-cad/sync` providers (local folder, Dropbox, OneDrive/SharePoint, WebDAV with the Worker relay; Google Drive sign-in, provider stubbed), encrypted `CredentialVault`, OAuth PKCE by full-page redirect, and a `SyncEngine` that pulls deltas, merges project JSON by stable id, pushes against revisions (never overwrites), debounces, polls, syncs on focus and reconnect and keeps an offline queue; ported from Mycelium.


### M2.5 — Connections and versions
- UI: connections panel (inline add flow), sync status chip, versions, compare and merge panels with compare colour tokens; visual baselines for all tiers and themes.


### M2.5 — Connections, sync & version control

- Sync: structural three-way merge keyed by stable ids (`docMerger`, with conflicts and `resolve`), one-line feature diffs (`docDiffer`), snapshot history in `.wren-history/` and git history on isomorphic-git (`createSnapshotHistory`, `createGitHistory`); a seeded 1,000-pair concurrent-edit fuzz test never loses an edit.
- Sync (ADR-029, package layer): local git repo mode. `fsaGitFs` runs isomorphic-git over a picked folder (File System Access); `openLocalGitRepo` finds `.git/`, `.git` files and worktrees inside the folder, reports read-only states (merge, rebase, detached HEAD, bare…) and keeps `.wren/` gitignored; `GitHistory` takes `projectPath` (several projects per repo), commits only the project's files, never forces a checkout over uncommitted edits, leaves LFS pointers alone and writes reflog entries; tested against the real `git` CLI, including `git gc` packs and a seeded Wren/CLI interleaving test (ADR-pending).

- Viewport (M2.5): `setCompare` overlay for geometric compare: added material green, removed red (translucent fills, solid vs dashed edges, colour-vision-safe palette, light and dark), live bodies fade to `ghostOpacity` and restore exactly on `null`; clipped by section views, never pickable; `fitAll(animate, { includeOverlay })` frames it (ADR-pending).

### M2.5 — Integration (apps/web)

- App: Connections and Versions panel on every tier (top-bar version button and sync status chip; ⌘K "Versions", "Connections"); `@wren-cad/sync` and isomorphic-git load only when it opens, a linked project or one with history opens, or the page is an OAuth callback.
- Connections: Dropbox/OneDrive by full-page redirect (completed on boot, query stripped only after the token exchange, place restored), WebDAV with the relay switch, git hosts by token plus a repository field (GitHub authenticates as `x-access-token`; no empty usernames stored), folder picking, link the open project or open a remote project into the library.
- Background sync: one `SyncEngine` per open linked project over the library entry (compare-and-swap with autosave); another device's changes arrive as one undo step ("Changes from another device"), deferred while a sketch or drag is in progress; conflicts open the merge panel from the chip, with 3D previews of each choice.
- Versions: snapshot history in the project's `.wren-history/` (syncs with it), automatic snapshots every 10 minutes of editing with hourly pruning, branches ("Try an idea"), switch, restore, releases (STEP AP214 frozen into `releases/<slug>/`), diverged-branch merge; git hosts commit, push and pull.
- Local git repo mode (ADR-029, desktop Chromium): "Open a local git repo…"; the project folder on disk is the working copy, versions are commits, branches and tags are the repo's, uncommitted changes listed, refresh on focus, read-only banners for merges/rebases/detached HEAD, inline `.gitignore` offer, branch switches refused over uncommitted changes.
- Compare: "Compare with current" regenerates the version in a `version:<id>` slot and shows the feature diff, mass/size deltas and the viewport overlay with Both/Added/Removed bound to the panel; the slot is released on exit. The compare legend swatches are now the viewport's exact fills (`compare-*-swatch` tokens, parity-tested); removed-text tokens moved to the same vermillion family.
- E2E `m25.spec.ts` (acceptance a–g) with a fake Dropbox, a real git smart-HTTP server and an OPFS repo; `gitRemoteHeads` in `@wren-cad/sync`.

### M3 — Advanced part features (modeling workstream)

- Regen engine: inputs for shell, draft, sweep (path edges chained in order), loft, mirror, linear/circular patterns (cached tool solids of the copied features, `skip` and counts validated), hole (frames on the face into the material, sizes from the new ISO/ANSI hole tables in `@wren-cad/document`, explicit values override) and cosmetic threads; reference geometry (`axis`, `point`, the new plane definitions and `flip`) computed in TypeScript from fingerprints and exact measurement; linked sketch entities re-projected before each solve, a lost source "needs attention" with the entity id; fillet/chamfer `propagate` passes through; pattern instances never rebind to another instance (ADR-pending).

### M3 — UI

- UI: Extruded cut and Revolved cut tools, count-and-chevron group buttons on the tablet rail, labelled touch sketch toolbar; inspectors for shell, draft, sweep, loft, mirror, patterns (skip toggles), hole wizard (table-resolved, diameter override), thread, axis, point and the new plane definitions; fillet/chamfer propagate switch; Pattern and Reference tool groups; sketch offset/convert/trim/extend/fillet/chamfer/mirror chrome and linked-geometry panel (ADR-pending).

### M3 — Advanced part features (kernel)

- Kernel: shell (inward/outward, open faces or a closed hollow solid; sharp joins, rounded fallback with a warning), draft about a neutral plane or face, sweep along a chained path (follow path / fixed; new, add, cut, intersect), loft through regions, closed curves and end points (ruled, closed; guides reported as ignored), mirror, linear (two directions, `skip`) and circular (step or equal spacing) patterns of features or bodies, hole wizard (simple, counterbore, countersink, tapped; blind with drill point, through all, up to), cosmetic threads, reference axes, points and the new plane definitions, all with names per naming.ts M3 and golden tests.
- Kernel: the `import` feature places and names imported shapes in C++ (no BREP round trip); IGES import (bounded surfaces are sewn into solids).
- Kernel: `projectEdges` / `projectFaceOutline` for "convert entities" (lines, circles, counter-clockwise arcs, polylines for oblique curves and splines); wired through `KernelLowLevelApi`.
- Kernel: fillet/chamfer `propagate: false` blends exactly the selection, or refuses with the tangent edges OCCT would add (OCCT cannot stop a blend inside a tangent chain; ADR-pending).
- Kernel: patterns cut or fuse every instance in one multi-tool boolean; a 10 × 10 hole pattern regenerates within the 300 ms budget.
