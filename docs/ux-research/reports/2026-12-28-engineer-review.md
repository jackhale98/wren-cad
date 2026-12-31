# Wren review by a mechanical engineer

> Asked for by the owner on 2026-12-28. An independent reviewer used a build of `fd2ebc3` through the user interface only,
> without seeing the code or our notes. The report below is as they wrote it. Its screenshots are not kept in the repository.
>
> **Checked afterwards (lead):**
> - Seen on the screenshots as described: 1, 2, 3, 5, 6 and 8. The other findings are the reviewer's word.
> - **1** is how the engine is made, not a slip: every later feature on a body that a failed feature works on waits
>   (`packages/kernel-client/src/regen/engine.ts`, "Failure semantics"). Changing it needs a decision.
> - **2** is the last good model, drawn over the new one on purpose while something is in error (`syncViewport` in
>   `apps/web/src/app/regen-view.ts`, PLAN §9.2). Nothing on screen says so.
> - **8** has a plain cause: `runTool` in `apps/web/src/app/tools.ts` returns when no part is open, before it gets to Section.
> - **7** is a known gap of ADR-118; **51** is the preview switch, which goes after the M6 gate.
> - **The projection symbol** (last section) is the mirror image of the usual one, for first and third angle. By the end of
>   the cone that faces the circles it is right; by the side the cone is on it reads as the other method. To be checked
>   against figure 4 of ISO 5456-2, which the free preview of the standard leaves out.
>
> **Fixed since (2026-12-31):** all 80 findings, see ADR-119 to ADR-125. Of the missing features, 1, 2, 6, 8 and 9 are there,
> and "Do not section" of 10. The others are listed in `docs/NEXT.md`.

Built through the UI only: pillow block (sketch, counterbored holes, mirror, fillets, chamfer, tapped bolt circle), stepped shaft with keyway, retaining cap, M5 screw used 4 times, assembly with 6 mates and an exploded view, a drawing of the block and one of the assembly (both exported as PDF), STEP export, then the late change bore 40 to 42 and axis height 45 to 50. I never opened the user guide. Screenshot numbers are files in `shots/`; PDFs are in `downloads/`.

## Verdict

Yes, I finished the whole job, and the numbers I checked by hand were right (volume, mass, wall thickness, M10 and M5 hole sizes, parts-list masses). After I fixed one fillet, the late change went through all four parts, the mates and both drawings with nothing redrawn. I would not release work from it yet, because several faults give a wrong result without a warning: section cuts that are slightly tilted, tapped holes drawn as plain drilled holes, a chamfer callout on the wrong edge, a screw mated sideways, and a 3D view showing features that no longer exist. Adoption would also stop on three gaps: one failed feature switches off everything after it, assembly drawings cannot carry a single dimension or note, and there are no standard fasteners or bolt patterns in assemblies. Daily speed is held back most by the sketcher (no typed sizes while drawing) and by features that show no preview until you press Done.

## Findings

"Repro" says how often I saw it. Repeats were done with slow, human-like mouse input. "Once" means I saw it one time and did not repeat it.

### Blocker

**1. One failed feature switches off every feature after it, related or not**
- Steps: Params tab, set `bore_d` 40 to 42 and `axis_h` 45 to 50.
- Expected: only Fillet 1 fails (R4 no longer fits beside the counterbore, which is correct). SolidWorks, Fusion and Onshape carry on with the independent features.
- Happened: Fillet 2, Chamfer 1, Hole 2 and Circular pattern 1 all say "waiting because Fillet 1 failed", although the Fillet 1 panel says "Used by: None". The bore chamfer and the 4 tapped holes vanish, 2 mates break and 7 drawing dimensions are lost.
- Repro: once as a full run, state stayed until fixed. 312b, 315a, 311b, 313b.
- Suggestion: skip the failed feature and rebuild the rest; block only what really uses it.

**2. After suppressing a feature the 3D view still shows it**
- Steps: right-click Chamfer 1 (Circular pattern 1 uses its edge as axis), Suppress.
- Expected: no chamfer, one tapped hole.
- Happened: the view keeps the chamfer and all 4 holes, tinted brown with no explanation. The mass values are already the new ones. It stays wrong after switching to the assembly and back; a page reload corrects it.
- Repro: 2 of 2. 324a, 325a, 328a; correct after reload in 326a.
- Suggestion: show the last good step of the model, and label the tint.

**3. Drawing: a section cut drawn by mouse is silently tilted**
- Steps: Section tool, drag a vertical line through the bore centre of the front view.
- Expected: snaps to vertical and to the bore centre, as in every other CAD.
- Happened: no snap, and Shift does not help. The line ran from X 0.28 to X -0.14, so the section is a slanted cut and is drawn crooked on the sheet. No warning. I had to type 0 into both X fields. In the assembly drawing the cut was 0.08 mm off centre.
- Repro: tilted in 2 of 2 cuts on the block (257d, 260b); the assembly cut was off centre (302b).
- Suggestion: snap to horizontal, vertical and centres by default.

**4. Drawing: tapped holes are drawn as plain drilled holes**
- Steps: front view of the block with 4 x M5; click a hole with the Dimension tool.
- Expected: thread shown by the 3/4 arc (ISO 6410) and a callout "M5".
- Happened: plain circle, and the tool offers "Ø4.2". The right callout ("4x M5 depth 14") exists only under the Import tab. A workshop would drill 4.2 and stop.
- Repro: always. 271b, 271c, `block-v1.pdf`.
- Suggestion: draw the thread arc, and let the Dimension tool give the hole callout on holes made with the Hole tool.

**5. Drawing: "Import model annotations" puts the bore chamfer on the wrong edge**
- Steps: Import tab, place all.
- Expected: 1 x 45° on the section, at the bore.
- Happened: it lands on the top view with the arrow on the housing outline, where there is no chamfer. No choice of view is offered.
- Repro: 3 of 3, on two drawings. 274b, 383a, 387b.
- Suggestion: only place a callout in a view where the edge is visible, or let me choose the view in the list.

**6. Assembly: Fasten can grab an invisible point on a hole edge and puts the screw in sideways**
- Steps: Fasten, pick the screw's edge, then click the edge of the lower-left hole in the cap.
- Expected: hole centre, every time.
- Happened: the pick became "Vertex of Retaining cap 1", which is the seam point of the circle and is not visible. The screw sits off-centre and lies on its side; the assembly still reports 1 degree of freedom and no problem.
- Repro: bad mate once, same wrong snap again on hover 2 of 2. 235a, 235b, 237b (wrong), 237c (right).
- Suggestion: never offer seam points; prefer the circle centre.

**7. Assembly drawings have no dimensions and no notes**
- Steps: open the assembly drawing, look at the left toolbar.
- Expected: overall size, shaft height, tightening torque, assembly notes.
- Happened: only Select, Add view, Section, Detail, Balloon, Auto balloons and Parts list. An installation or general-arrangement drawing is impossible.
- Repro: always. 300a.
- Suggestion: offer the same Dimension, Note and Tolerance tools as in part drawings.

### Bug

**8. The Section button in an assembly does nothing**
- Steps: click Section in the bottom bar of an assembly. Also: More, type "section", choose "Section".
- Happened: no panel, no message. Only the palette entry "Section view" works.
- Repro: 5 of 5, also after a reload. 240a, 241a, 241c, 331a; working entry 242a.
- Suggestion: connect both to "Section view" and drop the duplicate.

**9. When a mate breaks, the parts jump to an old position**
- Steps: suppress Chamfer 1 of the block (or cause finding 1), open the assembly.
- Expected: parts stay where they were, with the mate flagged.
- Happened: shaft, cap and screws drop 5 mm to the axis height from before the design change.
- Repro: 2 of 2. 316b against 324b, 311b.
- Suggestion: update the stored position whenever the mates solve.

**10. Assembly and drawing do not say why something broke**
- Steps: as in finding 1, then open the assembly and the block drawing.
- Happened: the assembly says "'Pillow block 1' no longer has the edge it uses". It does not name Fillet 1, does not flag the component row, and shows the mass (2.2258 kg) as if valid. The drawing's Attention list does not say which dimension was lost or its old value, and doubles its text ("Linear dimension: ... Linear dimension: ..."). The badge says 14 while the text says 7 items.
- Repro: seen in all three places. 311b, 312a, 313b, 314b.
- Suggestion: pass the cause on with a link ("Fillet 1 in Pillow block failed"), and list each lost dimension with its old value.

**11. Drawing: the imported axis height arrives broken and cannot be repaired**
- Steps: new drawing of the block with front, top and left view. Import tab, place all 16.
- Expected: the 50 mm axis height, which is the most important size of a pillow block.
- Happened: a small red "?" inside the bore and "Linear dimension: choose a direction". Neither the Attention entry nor the Inspector has a control to choose a direction. I would have to remove it and dimension by hand.
- Repro: 2 of 2. 384a, 386a, 387b.
- Suggestion: take the direction from the sketch dimension, and add the control the message asks for.

**12. One Undo after a finished feature leaves a broken feature**
- Steps: Thread, pick a face, Done, then Undo once.
- Expected: the whole feature is gone, as in every other CAD.
- Happened: only the pick is undone. "Thread 2 - A reference needs re-picking" stays in the tree and marks the part as faulty. A second Undo removes it.
- Repro: 2 of 2. 378a, 379a.
- Suggestion: make everything up to Done one undo step.

**13. Trim deletes driving dimensions, depending on the order of clicks**
- Steps: circle Ø64 joined to two tangent lines. Trim left, right, then the bottom piece.
- Expected: the diameter dimension stays on the remaining arc.
- Happened: the last click deletes the Ø64 dimension and the tangents. Trimming the bottom first keeps them. Trimming the top line of the base also deleted its 120 dimension. The message is one long unreadable line and stays on screen after undo.
- Repro: 2 of 2. 071, 073; good order 076; 078; stale message 074.
- Suggestion: move dimensions and constraints to the piece that remains.

**14. The sketch origin cannot be selected if a line runs through it**
- Steps: rectangle with its lower edge through the origin. Select the edge, Shift+click the origin.
- Expected: line and origin selected, then Midpoint. This is how everybody centres a sketch.
- Happened: the click always picks the line, or deselects it. I had to use corner points plus the vertical axis with Symmetric.
- Repro: 3 of 3. 028, 032, 036, 037; way round 044, 045.
- Suggestion: points before curves when picking.

**15. Hole, Mirror and Circular pattern stay red after a valid pick**
- Steps: Hole, click a sketch point, or Mirror, pick feature and plane.
- Expected: error disappears and a preview shows.
- Happened: "Place at least one hole point" stays, with no preview, until you press Done.
- Repro: 4 of 4. 099, 100, 101, 105, 106, 139, 197a.
- Suggestion: check again after every pick.

**16. "Its geometry is gone" for something never picked**
- Steps: Circular pattern, do not choose an axis, Done. Same for a new Plane.
- Happened: "A reference needs your attention. Its geometry is gone..."
- Repro: 2 of 2. 172, 197b, 198a.
- Suggestion: "Pick an axis".

**17. Hole accepts a point that is not on the face**
- Steps: Hole, pick the front face, then a sketch point lying on the back plane of the plate.
- Expected: project the point, as SolidWorks does, or refuse the pick.
- Happened: accepted. After Done: "Hole point 1 is not on the hole's face", with no advice.
- Repro: once. 193b, 194a, 195b.
- Suggestion: project the point onto the face.

**18. Thread offers M6 on a Ø5 shank and accepts it**
- Steps: Thread, pick the Ø5 cylinder, Done.
- Expected: M5 taken from the diameter, or a warning.
- Happened: M6 is preset and saved with no warning.
- Repro: 2 of 2. A second thread on the same face is accepted too. 208b, 209a, 372a.
- Suggestion: take the size from the cylinder and warn on a mismatch.

**19. Angle dimension measures the wrong side**
- Steps: dimension a sloping line against the vertical axis with the label inside the small angle.
- Happened: 315.13° for a 45° wedge, and 311.01° for a 49° one. Typing 45 flips the line to the other side of the axis.
- Repro: 2 of 2. 137, 138, 375b, 375c.
- Suggestion: measure the sector the label is in.

**20. Constraint menu offers what cannot work**
- Steps: select a line and a circle; Equal and Concentric are active; click Equal.
- Happened: the sketch turns red with "Over-constrained" and "This constraint is not supported yet". The card does say what Equal needs and offers to remove it.
- Repro: 2 of 2. 058, 377b.
- Suggestion: grey them out.

**21. Drawing: the section line cannot start outside the view**
- Steps: Section tool, start the drag just above the part outline, which is the normal way.
- Happened: the sheet pans, no line, no message. Starting inside leaves the arrows and letters on top of the geometry.
- Repro: 2 of 2. 256b, 257a, 257d.
- Suggestion: accept a start anywhere near a view and put the arrows outside the outline.

**22. Drawing: sections are not aligned with their parent view**
- Steps: place A-A, then move the front view.
- Happened: the panel says "Placed freely". The top view follows but A-A stays behind, and there is no Align command. A new section B-B was dropped half off the sheet, and the isometric landed on top of B-B with free space beside it.
- Repro: 2 sections of 2. 259a, 262b, 261b, 286b.
- Suggestion: align by default, with "break alignment" as an option, and place new views in free space.

**23. Drawing: a deleted chamfer callout cannot be made again**
- Steps: delete the imported 1 x 45° with Del, then use the Chamfer callout tool on section A-A.
- Happened: "This chamfer already has a callout", but there is none on the sheet. Way round: import again, "Delete annotation from the part", then use the tool.
- Repro: 2 of 2, on two drawings. 278a, 280b, 384d.
- Suggestion: count only callouts that are on the sheet, or offer "Show it here".

**24. Drawing: symbols lose their meaning when dragged**
- A tolerance frame dragged away from its dimension floats with no leader (284b).
- The leader of the surface symbol strikes through "Ra 1.6" when the symbol is left of or below the surface (286a, 361-ra-1, PDF).
- The surface symbol goes to the middle of the edge and to the material side, not where I clicked (283b).
- The imported R6 arrow pointed away from the arc into empty space until I dragged its text (286a, 287b).
- Repro: each once; the Ra fault is also in the PDF.
- Suggestion: always draw a leader to the feature, and mirror the symbol to the free side.

**25. Drawing: the Undo button moves when Redo appears**
- Steps: click Undo twice on the same spot.
- Happened: the second click hits Redo, so nothing changes.
- Repro: tried it on purpose once, and it did. 265a against 265c.
- Suggestion: always show both, greyed if empty, as in the 3D view.

**26. Command palette collects dead entries**
- Steps: More, search several words.
- Happened: every search leaves one more "Plane" or "Section" row, even next to "No matching commands". I had 4 x "Section".
- Repro: always. 005, 200-pal, 241b.
- Suggestion: clear the list for every search.

**27. Fit (Home) ignores the exploded positions**
- Steps: open the exploded view, press Home.
- Happened: the screws stay outside the window.
- Repro: 2 of 2. 246c, 247a.

**28. Centre of mass: "-0" and cut-off values**
- Happened: "0, -0, 29.768 mm" on parts. In the assembly the last value is cut: "0.001, -2.65, 35.332 ...", without its unit.
- Repro: always. 066, 312b, 215a, 235b, 324b.
- Suggestion: round -0 to 0 and use three lines, X, Y and Z.

**29. STEP export report shows an internal code**
- Happened: "S01MAY2A51...:e(01MAY...) is construction geometry", also clipped.
- Repro: once. 295a.
- Suggestion: name the feature.

**30. Phone width (390 px): the model is hidden and the way out is off-screen**
- Steps: 390 x 844, reload.
- Happened: both side panels are open and cover the model. The buttons to close the Inspector and to export sit beyond the right edge. An open drawing shows only its side panel and no sheet. Tablet size (1180 x 820) is fine.
- Repro: 2 of 2, in a resized desktop browser, not a real phone. 343a, 343b, 344c; tablet 340a, 344b.
- Suggestion: start with panels closed and let the top bar wrap or scroll.

### Friction

Sketching
- **31. No sizes while drawing.** Rectangle and circle show no live width or diameter and take no typed value; Tab jumps to the bottom bar. In Fusion, Onshape and SolidWorks you type 120, Tab, 14. This costs the most time every day. (014 to 017, 047)
- **32. Esc keeps instead of cancels.** Esc in a new Extrude or Hole leaves the feature in the tree, the Hole as a red error, and there is no Cancel button. (065, 066, 092)
- **33. Esc with nothing selected leaves the sketch without a word.** The usual Esc-Esc throws you out. (039, 178)
- **34. Constraints work only if you select first.** The greyed menu does not say what it needs. Point and line need "Point on curve" while "Coincident" is greyed, and there is no "Collinear". (025, 026, 203x)
- **35. No snapping to model edges when sketching on a face,** and dimensioning a sketch point to a model edge fails with "Those can't be dimensioned together." with no hint about converting edges. (131, 182d)
- **36. Placing a dimension label over a curve picks that curve instead.** The dimension is lost silently, and the next Enter restarts the last tool. (137, 177a, 177b, 177d)
- **37. The Trim panel floats over the middle of the sketch,** with dimension text drawn over it, and hovering highlights the whole curve instead of the piece to be cut. (069, 070, 071)
- **38. Double-click does not edit.** On a feature row it renames; on a sketch curve it zooms and selects the face behind. SolidWorks, Fusion and Onshape open the feature. (040, 179)
- **39. The view zooms or pans by itself** when a preview starts, a region is picked or a sketch step is undone. A new sketch keeps the old camera instead of facing the plane. (063, 074, 165 to 168, 188d)

Features
- **40. Hole tool cannot place a hole by clicking the face.** The text says "Pick points on the face", but it needs an existing sketch with points, and offers no way to start one. (091)
- **41. Fillet, chamfer, hole and mirror give no preview** while you pick or change values. "Radius too large" also comes only after Done. (114, 115, 117, 171)
- **42. New features are red before you have done anything.** (089, 104, 141)
- **43. Four chips named "Edge of Extrude 1".** You cannot tell which edge to remove; region chips are also identical. Hovering should light up the edge. (064, 121, 171, 323a)
- **44. Revolve presets the Z axis,** wrong for a horizontal shaft profile, and makes you pick the only region there is. (165, 166)
- **45. "Which one?" chooser for two identical circles,** each "0.8 px away". Either gives the same axis. (198c)
- **46. A sketch used by two features leaves its parent in the tree,** and the rows jump under the mouse. (194a)
- **47. Bottom bar: tools hide behind small corner arrows,** the slot changes to the last tool used, and names are cut ("Circular ...", "Extruded..."). (103, 111, 141, 184)
- **48. Section view opens switched off, at the bottom of the part, with a slider about 60 px wide.** The cut face has no hatch, colour or outline, so shaft and cap merge into one grey. Its arrows catch clicks meant for Measure, and cut edges cannot be measured. (144 to 149, 243b)
- **49. Parameter table is slow to fill.** Add does not focus the name, Enter does not go to the next field, and Tab passes over Delete before the value. In a dimension field, Enter does nothing while one name suggestion is open. (008, 049 to 051)
- **50. Material list is thin for machine building:** no C45/1045, 42CrMo4/4140, ductile iron or bronze. Custom materials work. (186)

Assembly
- **51. Assemblies are hidden behind Settings, "Preview: assemblies".** Searching "assembly" finds nothing, and "New assembly" then sits in the part dropdown. Most evaluators will conclude there are none. (003, 005, 210, 211b)
- **52. Mates come in reversed.** I had to press Flip on nearly every one, and there is no preview before creating. A tooltip covers the prompt. (219b, 229b, 232c, 233a, 215a)
- **53. The part and assembly switch disappears on the Params tab.** (321a)
- **54. Undo is one unlabelled list for the whole project.** In the assembly, the fourth Undo reverted a drawing edit I could not see. After a reload the undo history is empty. Name the step in the tooltip. (320u3, 321a, 326a)

Drawings
- **55. Automatic placement collides everywhere.** Imported callouts land on outlines and letters, the R32 leader crosses the bore, the tolerance frame sits on the dimension text, the parts list grows over balloon 1, and the exploded view runs over the frame. I moved almost every item by hand. (271c, 274b, 282a, 302b, `asm-v1.pdf`)
- **56. Dimensions place themselves at once,** with no click for the position. Picking the base edge gave 108 (between the R6 corners) instead of 120 and put it inside the part. A click on a centre mark is silently ignored, so the next click makes a wrong dimension. (264a, 265c, 266b)
- **57. No centre lines for bores and holes seen from the side or in section,** no centre-line tool, and no pitch circle, so the arrows of the imported Ø52 end in empty space. (261b, `block-v1.pdf`)
- **58. Import list shows no values,** only "linear dimension - Sketch 2: distance". (273a)
- **59. Section hatches the shaft.** By ISO 128 shafts and bolts are not cut lengthwise, and there is no "do not section" option. (302b, `asm-v1.pdf`)
- **60. Title is the project name on every drawing,** not the part or assembly name. Each override also inserts a line and shifts the fields below, so I typed into the wrong one. (251, 291b, 300a)
- **61. Views at another scale than the sheet carry no scale label,** and "1:1" typed in comes back as "1/1". (287b, 303b)
- **62. H7 panel says the values are "provisional (computed from the standard's formulas)".** The values shown were right (+0.025/0), but nobody will release a fit with that sentence. Check the table and remove it. (269a)
- **63. "Looking to the left of the cut line" while the arrows point right.** (257d)

### Minor

- 64. Units: "48.26 mm mm", "360 deg °", "um" for µm, and a parameter showing "42" beside "50 mm". (022, 141, 283b, 330b)
- 65. Mass is 1116 g in one place, 1.116 kg in another and 2.043 kg in a third. The parts-list column "MASS (g)" does not say it is the total for the quantity. (205a, 238, `asm-v1.pdf`)
- 66. Mate angles show four decimals, and 180 appears as -180. (221a, 222a)
- 67. Measuring a bore headlines its area and R 20.00; I want Ø40. (152)
- 68. Dimension and Measure share one icon, tooltips show no shortcuts, and R and C do nothing in a sketch. (012, 019, 188d)
- 69. The dimension input is cut off by the left panel when the label is near the edge. (053, 068, 163b)
- 70. "N redundant" does not say which constraints. (079, 157)
- 71. Dark cast iron hides edges and holes in the front view. (088, 141)
- 72. The grid disappears in front view while the label still says "Grid 10". (011)
- 73. The sketch row is indented less than its parent feature. (094)
- 74. Done scrolls out of reach in long panels. (103)
- 75. New drawing card: Create jumps by its own height when you choose the projection. (249b, 250)
- 76. Datum A and section A get the same letter with no notice. (`block-v1.pdf`)
- 77. Deleting a part asks "Delete / Keep" first and only then says "'Shaft' is used by 'Assembly 1'". Say it straight away. (350a, 352b)
- 78. STL export closes with no message at all. (297a)
- 79. A circle in a sketch is drawn as a rough polygon with about 24 sides. (377b)
- 80. A second drawing of the same part gets the same name as the first. (388a)

## Missing features, in the order I missed them

1. Typed sizes while sketching (finding 31).
2. Diameter dimension across the centre line in a revolve sketch. (160)
3. Plane tangent to a cylinder, for the keyway. (172)
4. Standard parts: screws, washers, bearings, keys. (200-pal)
5. Threads visible in 3D. (209b)
6. Duplicate, pattern or "repeat on all holes" for components. I mated 4 screws one by one. (230b)
7. Measure in an assembly, and an interference or clearance check. (230c)
8. Hole callout and centre-line tools in drawings, and thread symbols (findings 4 and 57).
9. Dimensions and notes in assembly drawings (finding 7).
10. "Do not section" per component, and explosion lines in the drawing; the 3D view has them. (302b)
11. Text linked to parameters. After the change, descriptions and title block still say "bore D40". (317a, 330b)

## Better than the tools I know

- It never guesses a lost reference. It names the cause ("lost its edge because Chamfer 1 is suppressed"), says "Try 3.90 mm or less", and refuses an illegal reorder with the exact reason. (324a, 315a, 328c)
- After the fillet fix, mates, both drawings, tolerances and parts list all healed by themselves; undo and redo across the change were exact. (316b, 317a, 318b)
- Parameters shared by all parts, with a "Used by" list across parts; one-click balloons; STEP AP242 that lists honestly what was left out. (330b, 304b)

## Not covered, and what I am unsure of

- **STEP, STL and CSV files:** I could not confirm that a file is written. No download reached this headless browser, probably because the app opens a system save dialog. STEP did report "Exported 11 annotations as PMI (AP242)". I did not inspect any STEP content. PDF export works and I checked both files.
- **First-angle symbol:** drawn with circles left and cone right (360-projsym-1). The geometry is first angle, but the ISO symbol I know has the cone on the left. Worth checking, as it can be misread as third angle.
- **ISO 2768-mK as default:** part 2 (the "K") was withdrawn in 2021 in favour of ISO 22081, as far as I know. Not checked.
- **Interference:** there is no tool, so I judged alignment by eye in a section view. It looked right. (243b)
- Not tried: versions, configurations, importing files, shared or synced projects, a real touch device, ribs, detail views, multi-sheet drawings.
- I ignored slow 3D drawing, as asked. I saw no crash, no hang and no lost work. A reload kept everything except the undo history and the camera position.
