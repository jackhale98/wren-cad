# Wren user guide

This guide covers the app as it is deployed today (M1). It is task-oriented: find the task you want
and follow the steps. Shortcuts and gestures are taken from the code, not from the plan. Features
that are planned but not in the app are marked **Coming in M2** or **Planned**.

Live app: <https://jackhale98.github.io/wren-cad/>

Contents: [Getting started](#getting-started) · [The interface](#the-interface) · [Sketching](#sketching) ·
[Building features](#building-features) · [Feature tree](#feature-tree-rollback-edit-suppress) ·
[Parameters and expressions](#parameters-and-expressions) · [Materials and mass](#materials-and-mass) ·
[When a reference needs attention](#when-a-reference-needs-attention) · [Import and export](#import-and-export) ·
[Files and the library](#files-and-the-library) · [Offline, install and updates](#offline-install-and-updates) ·
[Drawings](#drawings-of-parts) ·
[Tolerances on drawings](#drawings-tolerances-and-inspection-dimensions) ·
[Keyboard shortcuts](#keyboard-shortcuts) · [Touch and pen](#touch-and-pen)

## Getting started

1. Open <https://jackhale98.github.io/wren-cad/>. The welcome card appears.
2. Choose **Open the demo bracket** to see a finished part. It has a base plate with holes, an
   upright, fillets and a chamfer. Every size is a parameter, and the material is aluminium 6061-T6.
   Try changing `width` in the **Params** tab and watch the part update.
3. Or choose **New part** to start a blank part.
4. Your work saves on this device as you go. Reopen the app and the last document comes back.

To find things quickly, press **⌘K** (Ctrl+K on Windows and Linux) and type a command. The palette
has Welcome and samples, the demo bracket, New document, Open library, Open or import file, Save as
`.wrencad`, Box, Cylinder, Plane, Boolean, Undo, Redo, Check for updates and About.

## The interface

### Desktop

- **Top bar.** The feature-panel toggle, the document name, undo and redo, the version menu, an export
  menu, **Settings** (the gear), the theme toggle, and the inspector toggle.
- **Left panel.** Two tabs: **Features** (the feature tree with its rollback bar) and **Params**. Drag
  the edge to resize it.
- **Viewport (centre).** The 3D view. The units chip and the kernel status are at the top left. The
  command bar is at the bottom: Sketch, Solid, Modify, Hole, Inspect and More. Solid, Modify and Inspect have a small arrow and open a flyout of
  their tools (arrow keys work inside it, and start at the tool you used last); shortcuts such as **E** run a tool directly. The
  **Library** button is under the top bar. A view cube in the top-right corner sets the standard
  views: click a face, edge or corner, and the camera animates to it.
- **Right panel.** The **Inspector** for whatever you have selected. A **Runtime** section at the
  bottom shows the kernel variant and the render backend.

### Tablet

- The viewport fills the screen. The document name, undo and redo, the search (command palette),
  theme and export sit in a floating bar at the top left.
- A tool rail on the left holds the command bar tools.
- A bottom sheet holds **History** (the feature tree), **Params** and **Inspector**. Pull it up to
  see them.

### Phone

- The phone is a viewer. You can orbit and zoom, open the library, edit parameters, measure, cut a
  section, review the history, and export.
- The bottom sheet has six tabs, and all of them work: **Parts**, **Features**, **Params**,
  **Measure**, **Section** and **Export**.
- **Features** shows the feature tree with a draggable rollback line, for review only; see
  [Reviewing on the phone](#reviewing-on-the-phone).
- You can change a feature's values and edit parameters on a phone, switch configuration and save,
  compare or release versions. You cannot create or restructure features (no sketching, push/pull,
  delete, rename or reordering). Use a desktop or tablet, or turn on **Use full editor** in Settings.

## Navigating and selecting

### The mouse

The left button **never moves the camera**. It picks and box-selects. Navigation is on the other buttons,
and you choose the layout in **Settings** (the gear in the top bar, or ⌘K, **Settings**). Settings opens as a
panel over the view, not as a dialog: the model stays live behind it, and Esc or **Close** dismisses it.
On a phone, open it from ⌘K (the More button).

| Preset (named by what it does) | Orbit | Pan | Right click |
| --- | --- | --- | --- |
| **Right button orbits** (default) | Right-drag | Middle-drag | Radial menu |
| **Middle button orbits** | Middle-drag | Ctrl + middle-drag, or right-drag | Radial menu. A middle click on the model sets the pivot. |
| **Middle button pans** | Right-drag, or Shift + middle-drag | Middle-drag | Radial menu |
| **Right click repeats** | Right-drag | Middle-drag | A quick click repeats the last command. Hold it for the radial menu. |

The wheel zooms toward the cursor in every preset. Under **Orbit** you can also choose:

- **Turntable** (the +Z axis stays up) or **Trackball** (free rotation);
- the pivot: the **surface point under the cursor** when the drag starts (default), or always the
  centre of the model. Orbiting turns the view about that point, so the point you grabbed stays under
  the cursor. If you start on empty space it falls back to the centre of what is on screen, never to a
  stale point off screen;
- whether the **pivot marker** (a dot at the pivot) shows while you orbit;
- invert zoom, and orbit speed. A drag follows the pointer one to one: there is no smoothing.

The settings are kept on this device (`wren.navigation`).

### Clearing a selection

Tap or click empty space to clear the selection. On a tablet, the context bubble and the selection
inspector also have a ✕ **Clear selection** button, so you never need Esc.

### Box select

Drag with the left button on empty space (or on the model) to draw a box.

- **Left to right** is a **window**: it selects what lies entirely inside the box. The box has a solid
  edge.
- **Right to left** is a **crossing**: it selects everything the box touches. The box has a dashed
  edge.
- A plain drag replaces the selection, **Shift** adds to it, and **Ctrl** (⌘ on a Mac) toggles what the
  box covers. A drag over nothing clears the selection.

Box select is for the mouse and the Pencil. A finger drag still orbits. A click still picks one item,
and dragging a push/pull arrow or a sketch point is not a box.

### The radial menu

A **right click** (mouse), a **long press** (finger or Pencil), or a **held Q** opens a ring of up to seven
commands for what is under the pointer, with **Repeat** always at the top. If you right-click an
unselected face, edge or region it is selected first, so the ring fits it:

| Selection | The ring offers |
| --- | --- |
| Nothing | Sketch, Measure, Section, Fit view, Isometric, Undo, Redo |
| Several features picked in the feature tree (nothing selected in the model) | Add to new folder, Measure, Section, Fit view, Isometric, Undo, Redo |
| One flat face | Sketch, Push/pull, Hole, Normal to, Shell, Draft, Measure; when Wren knows what made the face, Edit feature and Edit sketch take the place of Draft and Shell |
| A curved face | Thread, Shell, Draft, Measure |
| Several flat faces | Push/pull, Shell, Draft, Measure |
| Edges | Fillet, Chamfer, Measure |
| A vertex | Measure, Plane, Axis, Point |
| A sketch region | Extrude, Cut, Revolve, Sweep |
| Anything, while a tool waits for a pick | Normal to (on a flat face), Fit view, Isometric, Undo, Redo. The pick goes on. |
| In a sketch | Line, Circle, Arc, Rectangle, Dimension, Spline, Finish sketch |

Inside a sketch the ring opens with a right click or a held Q; a finger long-press or a Pencil hold there selects or grabs geometry instead.

Items sit in fixed places, so you can learn them: Repeat is at the top, the rest fill clockwise from the
upper right. **Flick** toward an item right after the click, before the ring is drawn (a quarter of a
second), and the command runs without the ring ever showing. Once it is drawn, moving the mouse only
highlights; click an item, or use the arrow keys and Enter, or the digits 1 to 8, to choose. The ring
appears when you release the button and ignores a click that started before it appeared, so it never
catches the next click. A press outside it closes it, and that press does not click through.

- **Space** repeats the last command (unless a button or list row has focus: Space then activates that, as usual). In a sketch it brings back the last sketch tool.
- With a finger or the Pencil, hold on the spot for half a second; the ring draws at once, and you can
  drag onto an item and lift. Lifting without a direction leaves it open for a tap.
- **Hold Q**: the ring opens at the pointer; point and release to choose; releasing with no direction
  cancels. Q is a keymap entry (**Radial menu**) and can be moved.

### Looking straight at a face

**Normal to** turns the view until a flat face lies straight in front of you and centres it. The zoom stays
as it is, unless the face would not fit. Three ways:

- Right-click the face (or press and hold it with a finger) and choose **Normal to**. It is also there while a tool
  is asking for edges or faces, and on a component of an assembly.
- Press **8**: it takes the selected face, or else the one under the pointer. In a sketch, **8** turns back to the
  sketch after you have looked around.
- The command palette: **Normal to the selected face**, or **Normal to the sketch**.

### Customising the radial menu

Open **Settings → Radial menu** (or the command palette, "Radial menu settings"). It is a panel, not a dialog.

1. Choose a **context**: empty space, face, edge, vertex, body or mixed selection, feature in the tree, sketch, or sketch with a selection.
2. The ring shows seven slots around the fixed **Repeat** slot. **Drag** a command from the list onto a slot, or choose a slot and then a command (the keyboard and touch way: Tab to a slot, Enter, type to search, Tab to the command, Enter). **Delete** on a slot, or **Clear slot**, empties it.
3. Commands come only from Wren's own list. A command that does not fit the current selection stays in its slot, dimmed, so the directions keep working from memory.
4. **Reset this ring** and **Reset all** return to the built-in rings, which are the ones in the table above.

Under **Flicks**, the *flick window* (0 to 400 ms, default 250) is how long after the ring opens a quick move picks an item; 0 turns flicks off. **Draw after a delay** (off by default) holds back drawing the mouse and pen ring until that window has passed, so a blind flick never shows it. Settings are saved on this device with the keymap; **Export** and **Import** move them between devices. Commands that no longer exist are dropped on import and listed.

**Add to new folder** only appears when the features you picked in the tree can be grouped (they
form one run in the history and none is in a folder yet). The ring has no room to say why not; the
tree's menu and the command palette do.

The **context bubble** on touch is unchanged: it appears after you tap to select. The long press is the
radial menu.

### Which one?

When several things overlap under the pointer (a vertex, the edges meeting there, the faces around it), a
click on a close tie lists them in a **Which one?** list: vertices first, then edges, faces and bodies, nearest
first, with a fixed order for equal distances. Hover a row to see it highlighted. With a still pointer
over overlapping geometry you can also press **Tab** and **Shift+Tab** to step the highlight through the
same list, and **Enter** (or a click) to pick it. Tab only does this when no control has focus, so
keyboard navigation of the panels is unchanged.

## Sketching

A sketch is a 2D drawing on a plane. You extrude or revolve it into a solid.

### Start a sketch

1. Press **S**, or choose **Sketch** in the command bar. The prompt says "Select a plane or a
   planar face".
2. Choose one of the origin planes from the plane chooser (**Top** is XY, **Front** is XZ and
   **Right** is YZ), or click a flat face of the model.
3. Draw. Press **Esc** to leave the current tool, and press **Esc** again to finish the sketch.

### Tools

The sketch toolbar has these tools. Press the shortcut again to cycle through a tool's variants, or
open its menu with the arrow key or a long press.

| Tool | Shortcut | Variants |
| --- | --- | --- |
| Line | L | Line, polyline |
| Rectangle | R | Corner, centre, 3-point |
| Circle | C | Centre, 3-point |
| Arc | A | 3-point, tangent, centre-point |
| Slot | S | none |
| Polygon | G | none |
| Point | P | none |
| Dimension | D | none |
| Spline (control points) | B | Open or closed |
| Spline (through points) | Shift+B | Open or closed |
| Ellipse | Shift+E | none |
| Elliptic arc | Shift+A | none |

The four curve tools are under **Curves** on the toolbar.

**Point** places a lone sketch point: a hole centre for the hole wizard, or a reference to
dimension from. On touch devices every tool has a text label under its icon.

### Ellipses and splines

- **Ellipse** (Shift+E): click the centre, click the end of an axis, then click a point whose distance
  from that axis sets the other radius. The axis can be either one: the longer radius becomes the major
  axis.
- **Elliptic arc** (Shift+A): the same three clicks for the ellipse (it is drawn dashed), then click the
  start and the end of the arc. The arc runs counter-clockwise from the start.
- **Spline, control points** (B) and **through points** (Shift+B): click the points. The curve shows as you
  go. A **right click**, **Enter**, a **double-click**, a **double-tap** or **Finish** on a touch screen ends
  the open curve; clicking the **first point again** closes it. A through-point spline passes through every
  point you clicked, and dragging one of those points reshapes the curve. A control-point spline is pulled
  by its poles (shown as construction points). Both are cubic when they have enough points.
- **Two points are enough.** A through-point spline with two points is a straight cubic whose end tangents
  are free: drag its two construction handles, or constrain them, to bend it later. A control-point spline
  with two poles is a straight degree-1 segment.
- The Pencil turns an oval into an ellipse and a smooth stroke into a spline. Dimension, constrain and
  extrude them like any other geometry. Tangent works between any two curves; a curvature-continuous
  constraint that the solver cannot hold is reported as unsupported rather than dropped.
- Inference and snapping work as for the other tools: the cursor snaps to points, midpoints and curves.

Press **X** to toggle construction geometry. Construction lines guide the sketch but do not make
regions. While you draw, Wren snaps to horizontal, vertical, parallel, perpendicular and tangent
directions, and to existing points.

### Typing sizes while you draw

While a shape is in progress, small fields at the pointer show the size the next click gives it: width and
height, diameter, or length and angle. Start typing and the value goes into the first field. **Tab** goes to
the next one, **Enter** places the shape. Expressions, units and parameter names work here too.

Each size you type becomes a dimension. What you don't type stays under the pointer, so you can type a
line's length and still choose its direction with the mouse. **Esc** drops what you typed, and the pointer
decides again.

### Drawing on a face of the part

A sketch on a face shows the edges of that face as thin lines. Snap to their ends, middles and edges, dimension
to them, or use them in a constraint, just like lines of the sketch. The edge you used then comes into the sketch
as linked construction geometry (dashed) and follows the model: a hole 10 mm from an edge stays 10 mm from
it when the part gets wider. Edges you don't use leave nothing behind.

To draw with an edge, or to use edges of other faces, convert them first ([Editing sketches](#editing-sketches)).

### Implied constraints: what you see is what you get

The small glyphs next to the cursor while you draw are the constraints the click will add. Nothing else
is added, and nothing they show is left out. This holds for every tool and for Pencil shapes.

- **On an existing point** (a corner, an end, a centre, the origin) the new point *is* that point: no
  second point is made on top of it. The glyph shows coincident. This works for a circle's or polygon's
  centre, a rectangle's corners or centre, an arc's ends and every spline point. With the Point tool, a
  click on an existing point adds nothing and selects it.
- **On a curve or a line's midpoint**, the point gets *on curve* or *midpoint*. On an axis it gets *on
  the axis*.
- **Horizontal and vertical** are added to a line exactly when the glyph shows. When the two ends are
  already level (for example both on the horizontal axis), no glyph shows and nothing redundant is added.
- **Clicks that only set a size** (a circle's rim, a slot's width, the depth of a 3-point rectangle, an
  ellipse's second radius, an elliptic arc's ends) do not snap to curves. A circle's rim, a 3-point
  circle's points, a 3-point arc's middle point and an ellipse's axis end still snap to an existing point,
  and the curve then passes through it (*on curve*).
- **Level with another point** (or the origin), the cursor snaps into line with it and the glyph shows
  *horizontal* or *vertical points*: that alignment is added. If it is already implied, a dashed guide
  line shows instead and nothing is added.
- A **centre-point arc** can end on an existing point that lies on its circle: the arc then ends on that
  point.

### Finishing a line chain or spline

The line tool keeps chaining segments, and a spline keeps adding points, until you finish:

- **Mouse:** a **right click** (press and release without moving) ends the line chain where it is, or
  finishes the spline with the points placed so far. The tool stays selected. With nothing in progress, a
  right click opens the radial menu as before, and dragging with the right button still navigates. Turn
  this off in **Settings → Navigation → Sketching** ("Right click finishes the current sketch tool").
- **Keyboard:** **Enter** finishes too; **Esc** drops what is in progress, and a second **Esc** leaves the
  tool. A **double-click** still works. Esc never closes the sketch: use **Finish sketch** for that.
- **Touch and Pencil:** a **Finish** button (✓) appears beside **Done** on the sketch toolbar while a
  chain or spline is in progress. A double-tap still works.
- A shape that needs more clicks (a rectangle with one corner placed, say) cannot be finished early: a
  right click or Finish drops it, as Esc does.

### Leaving a tool

The **Select** tool (arrow) is the first button of the sketch toolbar. It is pressed when no drawing tool
is active, and tapping it drops the current tool and returns to selecting. On a touch screen the active
tool also shows a ✕ **Done with <tool>** beside it. With no tool active, the Pencil draws freehand
strokes that Wren recognises.

### Pencil: draw, or hold to grab

With no tool selected, the Pencil does two things, depending on how you press.

- **Move at once** and you draw a freehand stroke that Wren recognises. If the stroke starts on an existing
  corner or end point, its start *is* that point (no duplicate point) and the point does not move, so
  you can chain strokes from a corner quickly.
- **Press and hold still** for about 0.3 s on sketch geometry and it is grabbed: the target lights up and
  then follows the Pencil as a normal solver drag (one undo step; constraints and dimensions are kept). You
  can grab a point (a rectangle corner, a line or arc end), a circle's or arc's centre (the circle moves), a
  circle's or arc's edge (its radius changes) or a line's body (the line moves).
- **Hover** the Pencil over geometry (on an iPad with Pencil hover) and what a hold would grab is
  highlighted.
- Geometry that is already selected drags at once, a tap selects, a drawing tool in use takes the Pencil
  as before, and fingers are unchanged.

### Dragging geometry

Drag a point, line or curve to reshape a sketch. What you grab follows the pointer, and beyond that only
what a constraint forces moves: the corner of a level line takes the other end up and down with it, and the
rest of the sketch stays where it is. Dragging the rim of a circle changes its radius, dragging its centre
moves it, and dragging an arc bends it between its ends. Fully constrained geometry does not move.

### Editing sketches

The **Edit** button on the sketch toolbar opens the editing tools. Each one is a small panel over
the view, never a dialog. **Apply** (or Enter) makes the change as one undo step, named after what
it did, such as "Offset 4 entities by 5 mm". **Esc** first clears the picks, then leaves the tool.

| Tool | Shortcut | How it works |
| --- | --- | --- |
| Offset | O | Click the lines and arcs of a chain (or select them first), type the distance (an expression), and choose the side or **Both sides**. The copy stays parallel and follows its source: one driving dimension controls it. |
| Convert entities | V | Click model edges, or switch to **Face** and click a face for its whole outline. **Convert** projects them into the sketch as linked, fixed curves. |
| Trim / extend | T / E | Each click trims the part of a curve up to its nearest crossings, or extends a curve's nearest end to the next boundary. |
| Sketch fillet / chamfer | F / Shift+F | Click corner points, type the radius or distance, then Apply. |
| Mirror | M | Click the entities, switch to **Mirror line** and click a line or an axis, then Apply. |

**Linked geometry.** Converted curves update when the model changes upstream. Select one to see the
**Linked geometry** panel: where it comes from, and **Unlink** to keep it as plain sketch geometry.
If its source edge is gone, the sketch needs attention: the panel shows the old source, a ghost marks
where it was, and **Re-pick** lets you click the edge it should follow now. Wren never picks another
edge by itself.

### Constraints

Open the constraints menu on the toolbar and choose a constraint: the prompt then asks for what it takes,
such as two lines, and it stays for the next pair until you press **Esc**. Or select the entities first; the
constraint is then applied to them at once. The list includes coincident, horizontal, vertical, parallel,
perpendicular, tangent, equal, midpoint, concentric, symmetric, fix and point on curve. Horizontal and
vertical take a line or two points.

### Dimensions

Choose **Dimension** (D), then:

- click a line to dimension its length, a circle for its diameter, or an arc for its radius;
- click two points for their distance, or two lines for an angle;
- click a point and a line, or two points, and move the mouse to place the label. Wren makes a
  horizontal or vertical distance depending on where you place the label. Hold **Shift** to keep the
  dimension aligned instead;
- click a circle and an edge, a point or another circle: the distance is to the centre;
- for an **angle**, put the label into the corner you mean. You get the angle of that corner.

**Turned parts.** Draw half of the profile and dimension a line or point to the centre line (a construction
line or an axis). Put the label on the other side of the centre line and it becomes the **diameter**. The
**→ Ø** button on a selected label switches between the two.

Dimension values accept expressions and units, such as `25mm + 1/8in` or a parameter name. Click a
dimension to select it. Click it again, double-click it, or press Enter to edit its value. Press
**Delete** (or use the bin button under the selected label) to remove it.

**Use a parameter as a dimension.** While you edit a dimension, start typing a parameter name: a list of
matching parameters appears under the field with their current values. Press ↑ or ↓ to move, then Enter
or Tab to accept. Or press **fx** in the field to list them all. You can also drag a parameter from the
**Params** tab and drop it on a dimension label (see
[Parameters and expressions](#parameters-and-expressions)). A dimension set by a parameter shows its name:
a circle driven by `width` reads **width = Ø80**, and one driven by a formula such as `width/2` carries a
small **fx** badge. To turn a dimension you already typed into a parameter, press **fx** while editing it
and choose **Make parameter**.

A placed label moves with its geometry: drag a dimensioned circle by its centre and the dimension
comes along.

A dimension is drawn the way other sketchers draw it: **extension lines** from the measured geometry, a
**dimension line with arrows** between them, a **leader** for a radius or diameter, and an **arc** for an
angle, so you can see what it measures. They highlight when you hover them and when the dimension is
selected, and a reference dimension is dashed.

**Drag a label** (mouse, finger or Pencil) to move the dimension line where you want it. A drag only moves
the label: the value never changes, a plain tap still selects it, and the move is one undo step, "Move
dimension".

Each dimension label has small toggles:

- **Driving** or **(Reference)**. A driving dimension sets the geometry. A reference dimension
  only measures it, and you cannot type a value into it.
- **R → Ø** or **Ø → R**, for circles and arcs.

### Reading the colours and status

- **Blue** geometry still has free degrees of freedom, so it can still move.
- **Near-black** geometry (white in dark mode) is fully constrained.
- Geometry that is partly constrained is a blend of the two.
- **Red** geometry is part of a conflict.
- The status chip at the top left shows the state: "N degrees of freedom" (blue), "Fully
  constrained", "Over-constrained" (red), or "Solver failed". Press **N redundant** to see which
  constraints say nothing that the others don't; you can remove them there, but they do no harm.

### Fixing conflicts

When constraints conflict, a panel appears at the top right. It names the constraints that cannot all
hold and says why, in plain words, for example "Line 2 can't be both horizontal and at 30 degrees".
Each conflict has suggested fixes. Click a fix to apply it, or dismiss the panel and fix the sketch
by hand. Wren lists a minimal set of conflicting constraints, so you can usually remove just one.

Constraints and geometry are named ("Line 2", "Angle 30° (Line 1, Line 2)"), never numbered. Hovering or
focusing a conflict highlights the whole set on the canvas. The first fix is marked **Suggested**: it
removes the constraint you added last, which is usually the one that broke the sketch.

## Building features

Wren has two ways to start a feature.

- **Act first, select second.** Press a tool's shortcut, or choose it in the command bar. The prompt
  chip says what to select, such as "Select a sketch region to extrude". Click it. The feature is
  created as soon as the pick is made.
- **Select first, act second.** Select the geometry, and the tools that fit appear. Selected regions
  offer Extrude, Revolve, Extruded cut, Sweep and Loft. Selected edges offer Fillet and Chamfer. A
  selected flat face offers Sketch, Push/pull, Hole, Shell and Draft.

The tools added in M3 (sweep, loft, shell, draft, hole, thread, mirror, patterns and reference
geometry) open their feature at once and then ask for each reference in turn. The prompt chip says
what to pick next, such as "Select the path curves, in order". A field that takes several picks
(the faces to taper, the sections of a loft) stays open until you press **Enter** or click the next
field in the inspector. On a phone or tablet, tap **Done** beside the prompt (**Next** when the tool
needs another pick after it). Where the inspector would lie over the model, it steps aside while you
pick and comes back with the values. If you selected something that fits the first field before choosing the
tool, it is used.

**Which one?** When several things lie under the pointer, a list asks which you mean. Each row says what it is, its
size and where it is, and lights up in the view. Two edges that give the same axis are not asked about.

**What is picked** is listed in the inspector. Several edges of one feature are numbered; point at one and it lights
up in the view, so you know which one to remove.

**While you make a feature** you see what it does. Each pick and each value is tried on the model: a
hole or a cut shows the material it takes, a fillet or chamfer its new faces. If it does not work, the
inspector says why straight away, for example "Fillet radius is too large for this edge".

- **Done**, or **Enter** when everything is picked, finishes it. From then on it is one undo step: ⌘Z
  removes the whole feature.
- **Esc** or **Cancel** drops it. Changed your mind? The message has **Bring it back**, and Redo does the
  same.
- **⌘Z** before that takes back the last pick or value only.

Some references have no shape you can click: the origin planes and axes, and reference planes, axes
and points. When a field takes one, chips such as **Top (XY)**, **Z axis** or **Plane 1** appear
beside the prompt. Tap one to pick it.

### Extrude

Select a sketch region (a closed area), then press **E**. Type the depth in the depth field on the
viewport, or edit it in the inspector. The end condition is **Blind** (a depth), **Up to** (a
face), or **Through all**. The direction can be normal, reverse or symmetric. The operation is
**New**, **Add**, **Cut** or **Intersect**.

The **Draft angle** field exists, but a non-zero draft is rejected for now ("Draft on extrude is
not available yet"). Leave it empty.

### Revolve

Select a sketch region, then press **R**. It turns around the centre line of
the sketch (a construction line the profile lies along), or around the origin axis the profile lies along. If the
sketch doesn't say, you are asked. You can always pick a sketch line or a straight edge as the axis instead. Set the angle (default 360
degrees), the direction and the operation in the inspector.

To make a **sphere**, sketch a semicircle (an arc closed by a line along its diameter) and revolve it
360 degrees about that line. The same approach gives domes, balls on a shaft, and other turned shapes.

### Fillet and chamfer

Select one or more edges, then press **F** (fillet, default radius 2 mm) or **C** (chamfer, default
1 mm). In the inspector, change the radius, or choose a chamfer by **Distance** or **Distance and
angle**.

**Propagate along tangent edges** is on by default: the blend carries on along edges that continue
the selection smoothly, such as the arcs of a slot. If you turn it off, the selection must already
end where the tangent chain ends. Otherwise the feature turns red and names the tangent edges it
would have to include ("2 tangent edges continue the selection: the edge between …"). Turn the
option back on, or add those edges.

### Extruded and revolved cut

**Shift+E** and **Shift+R** (Solid group) are Extrude and Revolve with the operation already set to
**Cut**. An extruded cut goes into the material (reverse direction) by default.

### Sweep and loft

**Sweep** (W): pick the profile region, then the path curves (sketch curves or model edges) in
order, and press Enter. **Follow path** turns the profile with the path; **Fixed** keeps its
orientation. **Loft** (Shift+W): pick the section regions in order and press Enter. **Ruled** gives
straight faces between sections. Guide curves are stored but not used yet.

### Shell and draft

**Shell** (T): pick the faces to remove and press Enter, then set the wall thickness and whether it
goes inward or outward. **Draft** (Shift+T): pick the faces to taper, press Enter, then pick the
neutral plane or face, and type the angle. A positive angle leans the faces inward as they move away
from the neutral plane, on the side where the faces are, so the part gets narrower, as a moulded
part needs. **Reverse direction** flips that.

### Hole wizard and threads

**Hole** (O): pick the flat face, then **click where each hole goes** and press Enter. The places are kept in a
sketch on that face, **Hole 1 positions**, which is under the hole in the tree: open it to dimension them.
Points you have already can be picked too: sketch points, or reference points from the chips. They don't have to
lie on the face: they are projected onto it, so a sketch on the back of a plate works too. The default is an ISO M6 clearance hole through everything. Choose the
standard (ISO or ANSI), the type (simple, counterbore, countersink or tapped), the size and the fit;
the dimensions come from the standard's table and are shown read-only. Switch on **Override
diameter**, **Override counterbore** or **Override countersink** to type your own values. A size the
standard doesn't cover is reported, never guessed. **Thread** (Shift+O) records a cosmetic thread on
a cylindrical face; it doesn't change the geometry. It takes the size that fits the shaft or bore
you pick: a Ø5 shaft gets M5, a Ø5 bore gets M6. Choose a size that doesn't fit, and the inspector says
which one would.

### Mirror and patterns

Select the feature to copy in the feature tree, then press **I** (mirror), **N** (linear pattern) or
**Shift+N** (circular pattern). To copy more features, click **Add** under "Features to copy" and
click them in the tree or on the model. Then pick the mirror plane, the direction (an edge, an axis or
a plane) or the axis, often from the chips. Set the count and spacing, or the count and angle. Click an
instance under **Instances** to skip it; the others keep their numbers.

### Reference geometry

**Plane** (G): an offset plane; pick the plane or face to offset from and type the distance. The
**Definition** list has the other kinds: through three points, at an angle about a line, normal to a
curve, midway between two planes, and through a point. **Axis** (Shift+G): along a straight edge by
default; also through two points, the axis of a cylinder, where two planes meet, or through a point
normal to a plane. **Point** (Shift+P): by coordinates by default; also at a vertex, the centre of a
circle or sphere, along an edge, or where two things cross. Sketch on a reference plane from the
plane chooser; pick axes and points from the chips.

### Primitives

From the command palette, choose **Box** (40 × 30 × 20 mm by default) or **Cylinder** (radius
10 mm, height 20 mm). They are created as new bodies, and you can change their dimensions in the
inspector.

### Plane from the palette

**Plane** in the palette creates an offset plane 20 mm from the XY plane (see
[Reference geometry](#reference-geometry) for the Plane tool).

### Boolean

Choose **Boolean** from the palette. It needs at least two bodies. The first body is the target
and the rest are tools, and the default operation is **Cut**. In the inspector, change the operation
(Add, Cut or Intersect), the target and tools, and choose **Keep tool bodies** if you want to keep
them.

### Import

See [Import and export](#import-and-export). An imported file becomes a feature, and you can set its
operation (New, Add, Cut or Intersect) like any other solid.

### Several parts in one project

A project can hold several parts. You see and edit one at a time, the open part. They share the
project's parameters, so one value can drive two parts.

- **Switch.** The button above the feature tree names the open part. Press it for the list of parts,
  and choose one to open it. On the phone, use the **Parts** tab.
- **New part**, **Duplicate**, **Rename** and **Delete** are in the same list (desktop and tablet), and
  **New part**, **Duplicate part** and **Open** are in the command palette. A duplicate is independent:
  changing it leaves the original as it is. A part that a drawing or an assembly uses cannot be deleted; Wren says
  at once which ones use it.
- **Undo** opens the part or assembly it changes, so you always see what it did. The tooltip of Undo and Redo
  names the step, and a message says what was undone when it was somewhere else, such as in a drawing.
- **Export** writes the open part. Drawings, configurations and materials belong to one part each.

### Assemblies (preview)

An assembly shows several parts together, each as often as you need it. Choose **New assembly** in the list of
parts or in the command palette (Ctrl/Cmd+K). The first one switches **Preview: assemblies** on in Settings. This is
an early version: an assembly cannot be exported as a 3D file yet.

- **New assembly** is in the list above the feature tree, below the parts. The assembly takes the place of
  the open part on screen. The same list leads back to a part.
- **Insert** (I) lists the project's parts and its other assemblies. Every press adds one. The first
  component is fixed in place; the next ones appear beside it.
- **Move.** Drag a component, or select it and type its position in the inspector. **Turn by** turns it
  about X, Y or Z. On a touch screen, tap a component first, then drag it. What its mates hold, stays, and a
  message says what holds it.
- **Fasten** (F) takes two picks: a face, edge or vertex of the component to move, then the place it goes
  to on another component, or the assembly's origin. For a pin in a hole, pick the side of the pin, then the
  edge of the hole. It moves there at once. **Flip** turns it over, and **Distance** and **Angle** set it off; they
  take expressions and parameters. Press **Done** (Enter) to keep the mate, or Esc to take it back.
- **The other mates** leave a motion. They work the same way, with two picks:

  | Mate | Key | What it leaves free | Pick |
  | --- | --- | --- | --- |
  | **Revolute** | R | turning about an axis, like a hinge | a hole, a shaft or an edge on both |
  | **Slider** | S | sliding along an axis | a hole, a shaft or an edge on both |
  | **Cylindrical** | C | turning about an axis and sliding along it, like a pin in a hole | a hole or shaft on both |
  | **Planar** | P | sliding on a face and turning on it | a flat face on both |
  | **Ball** | B | swivelling about a point | a ball, a round edge or a vertex on both |

- **Drag a component** to move it the way its mates allow. What hangs together moves together: pull the
  slider of a crank and the crank turns. The drag is one undo step.
- **Moves freely** in a mate's panel shows where the component is on what the mate leaves free. Type a value
  to put it there exactly. It is not held there: dragging moves it on. To hold it, choose another **Type**.
- **Duplicate** (Ctrl/Cmd+D, or the menu of a component) puts a copy beside the assembly. Several selected
  components are copied together, with the mates between them.
- **Repeat on other holes** is offered for a component that is fastened to a hole, such as a screw. The holes of
  the same size that point the same way are listed, and those on the same face are already chosen. Click holes in
  the view or tick them in the list, then press **Place copies** (Enter).
- **What can still move** is in the inspector: "Can turn about 1 axis" for a component, the number of degrees
  of freedom for the whole assembly when nothing is selected. A small cross of arrows marks a component in the
  tree that can move.
- **When mates disagree**, the newest one is marked and says how far off it is and which mates it disagrees
  with. Nothing moves to a wrong place. A mate that adds nothing to the others says so; that is no error.
- **The tree** lists components and mates. Right-click a row, or press its **…** button, to rename, hide,
  suppress, fix or delete it, or to open the part it shows.
- **Edit a part** and its assemblies follow. When a mate loses the face or edge it was on, its row says so, and the
  components stay where you last saw them. The message names the feature that caused it; click the name to open that
  feature. Or open the mate and choose **Pick again**.
- **Mass and centre of mass** are in the inspector, for the whole assembly when nothing is selected, or for the
  components you select. A part needs a material for that. Parts without one are named, and the mass is that of
  the others.
- **Parts list** (T) shows what the assembly is made of: every part and sub-assembly once, with its quantity,
  part number, description, material and mass. Press a row to mark its components in the view, or a component
  in the view to find its row. If there are sub-assemblies, **Parts only** counts the parts inside them.
  **Save as CSV** writes the list for a spreadsheet.
- **Exploded view** (E) shows the components apart. Drag one, and it goes along the axis nearest to the way you
  drag: X, Y or Z, or its own. Select several to drag them together. On a touch screen, tap first, then drag.
  - The slider **Apart** opens and closes the view, one step after the other.
  - Every step has a direction and a distance in the inspector. The distance takes expressions and parameters.
  - **Delete** puts the selected components back. An assembly can have several views; the inspector lists them.
  - It is only a view. No component moves, and mates and mass stay as they are.
- **New drawing** in the inspector puts the assembly on a sheet: see [Drawings of assemblies](#drawings-of-assemblies-preview).
- On the phone, the **Parts** tab opens an assembly to look at. The **Assembly** tab has its components, mass,
  parts list and exploded views.

### Bodies

A part can have several bodies. A new feature with the **Add** operation joins the bodies it
touches. **Cut** and **Intersect** work the same way. **New** creates a separate body.

## Feature tree: rollback, edit, suppress

The **Features** tab lists your features in order, with an icon and a name for each one.

- **Select** a feature to see its settings in the inspector.
- **Rollback bar.** Drag the bar between features, or choose **Roll to here** from a feature's
  actions. Features below the bar are not evaluated. Drag the bar back to the end to restore them.
- **Edit.** Double-click a feature, or choose **Edit** from its actions. For a sketch, this opens the
  sketch again; so does double-clicking one of its lines in the 3D view.
- **Suppress and unsuppress.** Choose **Suppress** from a feature's actions to leave it out of the
  model without deleting it.
- **Reorder.** Drag a feature by its grip, or use **Alt+Up** and **Alt+Down**. Wren refuses a move
  that would put a feature before something it depends on.
- **Rename.** Press Enter or F2 on a feature, or choose **Rename** from its actions.
- **Delete.** Choose **Delete** from a feature's actions, or press Delete or Backspace on a selected
  row. Deleting takes effect at once, and you can undo it.

### Folders

Group related features (a bracket's mounting holes, say) into a folder to keep a long tree tidy.

- **Create.** Select two or more features (Ctrl/Cmd-click toggles, Shift-click selects a range), open
  the menu on one of them and choose **Add to new folder**. The folder is named "Folder 1", "Folder
  2" and so on, and its name opens for editing at once. A sketch that sits under a selected feature
  comes with it. On a touch screen, long-press a row for its menu and tap **Add to new folder**.
  The ⌘K palette has **Add selection to new folder**, and the radial menu offers it when several
  features are picked in the tree.
- **A folder holds a run.** Its features are next to each other in the history, because the order of
  features matters. A feature can be in one folder. If the features you picked are not a run, or one
  is already in a folder, the item is disabled and says why.
- **Rename.** Press F2 on the folder or double-click its name; Enter keeps the name, Esc cancels.
- **Collapse and expand** with the chevron or the Left and Right arrow keys. This is remembered for
  the document on this device. It is not part of the file and is not an undo step. The rollback bar
  skips a collapsed folder as one unit.
- **Move.** Drag the folder's grip, or press **Alt+Up** / **Alt+Down**, to move the whole run. Wren
  validates the move like any reorder and refuses one that would put a feature before something it
  depends on.
- **Take a feature out** by dragging it out of the folder (Wren asks first: "Take Fillet 3 out of
  Mounting?"). Dropping a feature between two members adds it.
- **Folder actions** (the folder's menu): **Suppress all** / **Unsuppress all** (one undo step),
  **Show sketches** / **Hide sketches** for the sketches inside, **Roll back to before folder**,
  **Ungroup** (the features stay) and **Rename**.

Folders are saved with the document. Versions keep them, and a merge combines a rename on one
branch with a move on another. If two branches both move features in and out so that a run would be
split, the merge keeps the folder in one piece and says so in the merge notes.

### Showing and hiding sketches

A sketch that a feature used (an extrude, a cut, a revolve…) is hidden, as before. Every sketch row
in the tree has an **eye**. A sketch is listed under the first feature that uses it, and says **used by 2** when
there are more. It shows or hides
that sketch in the viewport whatever the default is, and the choice is saved with the document.

- A small dot on the eye means **automatic**: shown until a feature uses it, hidden after. Clicking
  the eye replaces that with an explicit **shown** or **hidden**.
- **Reset to automatic** (the sketch's menu) goes back to the default.
- **Show all sketches**, **Hide all sketches** and **Reset sketch visibility** are in the ⌘K palette,
  each one undo step. A folder's menu has **Show sketches** / **Hide sketches** for its sketches.
- A hidden sketch still shows while you pick a profile from it, and the sketch you are editing is
  always shown.
- With the rollback bar above a sketch's feature, nothing uses the sketch yet, so it shows.

### Reviewing on the phone

The phone's **Features** tab is a review-only feature tree: just the tree and the line that sets
what is suppressed and rolled back to. It shows folders (tap to collapse or expand), nested
sketches and the eye on each sketch. It cannot delete, edit, rename, reorder or add to folders;
the tablet and desktop trees can.

- **Drag the line.** The rollback bar sits in its own row-height gap between the rows (it never
  covers the row above, so tapping a row's middle always selects that row). It has a grab handle in
  the middle and a 44 px touch target. Drag it up to roll the model back to that point and down to bring features back; the
  model follows your finger. Each stop is an ordinary rollback edit, so **Undo** puts it back (a
  feature and the sketch under it count as one stop; a collapsed folder is skipped as a unit).
- **Touch and hold a row** to open its menu: **Suppress** or **Unsuppress** (an undoable edit),
  **Roll to here**, and, on a sketch, **Show** or **Hide** in the viewport (also the eye on the row).
  There is no Delete, Edit or Rename on the phone, and a folder has no menu.
- **Change a value.** Choose **Values** in a feature's menu (not on a sketch). Its numbers (an
  extrude's depth, a fillet's radius, a hole's diameter, a pattern's count) appear above the tree as
  fields. Type or use the keypad; values take expressions with units (`12 mm`, `thickness * 2`).
  Each committed value is one undo step. The first edit starts the geometry kernel, and the status
  chip shows it working. **Done** closes the fields.
- **Params** edits the expression of each parameter; adding, deleting, renaming and reordering
  parameters are for the tablet and desktop.
- **Versions.** The versions button in the top bar opens the same panel as on the desktop: save a
  version, compare with the current model, mark a release.
- A change that arrives while you work (a sync from another device) is applied as usual.

A feature that fails is marked in the tree with a short explanation, as on the desktop
([When a feature fails](#when-a-feature-fails)).

## Configurations

A part can have several **configurations**, such as a Long and a Short version, that differ in parameter values, feature settings, which features are suppressed, material and part number. **Default** is the part as you drew it; a configuration stores only what differs from it.

- **The pill.** The configuration pill in the top bar shows the active configuration and turns amber with a coloured edge whenever it is not Default. Tap it to switch. Each entry shows its status: OK, Failed, Needs attention, or Not yet built. Wren checks the other configurations in the background while you work; saving never rebuilds them. On the phone the pill appears once the part has a configuration, and only switches.
- **New configuration…** (pill, desktop and tablet). Name it and choose **From Default** or **From Active** (Active is preselected). The new configuration becomes active.
- **Where an edit lands.** Wren decides at the moment you edit, and remembers nothing.
  - Changing a value the active configuration does **not** override changes Default, so every configuration that inherits it changes too. A notice says "Changed in all N configurations" and has **Undo**.
  - Changing a value marked **Override** changes only the active configuration.
  - Turn on **This configuration only** next to a value to override it in the active configuration. It applies to that one edit and switches itself off afterwards.
  - **Reset to default** on an Override marker removes the override.
- **Suppressing.** In the feature tree's actions choose **Suppress in this configuration only** or **Suppress in all configurations**. A new feature is never suppressed in the other configurations. On the phone, Suppress affects the active configuration only.
- **The table.** **Manage…** in the pill opens the configuration table (desktop and tablet). Rows are configurations, columns are parameters, each feature's expressions and options, suppression, material, colour, part number and description. Cells that differ from Default are highlighted. Type expressions with units in a cell, press Delete to reset it, double-click a feature value to jump to it in the inspector, and paste a block from a spreadsheet (configuration names in the first column, optional header row) to create configurations in one undo step. The Status and Mass columns come from the background check.
- **Part properties.** The part inspector has Part number and Description. Without a part number, the name is the document name plus the configuration name, such as "Bracket-Long" (with several parts, the part's name comes between them). The inspector also lists the mass of every configuration.
- **Exporting.** The Export form offers **Active** or **All**: one file per configuration, named by part number. If two configurations would write the same file name, Wren warns and exports nothing. Give them different part numbers.
- **Needs attention.** An override that no longer fits (for example a field that was removed) marks that feature "needs attention" in that configuration only, with the reason; the override is kept. If the active configuration itself is missing, Wren says so and shows Default only until you choose a configuration. It never switches silently.
- **Versions.** Compare lists configuration changes ("Long: width 45 mm"); merges combine edits to different configurations and flag the same cell edited on both sides.

## Section view

A section slices the model open so you can look inside. Turn it on with **Section view** in the
command palette (Ctrl/Cmd+K), the radial menu, the Inspect tools, or the **Section** tab on the
phone. It cuts at once, through the middle of the part; pick X, Y, Z or **Face** (a flat face of the model)
for another plane.

- **The cut** is hatched and outlined, and every body has its own hatch, so a shaft and the cap around it stay
  apart.
- **Measure on it.** The edges of the cut can be picked like edges of the model, for example both sides of a wall
  for its thickness. The handles of the plane step aside while you measure.

- **Leaving the section.** While a section is on, a floating **Section** chip stays over the view
  with three buttons: **Exit section**, **Flip** (cut away the other side) and **Edit** (open or
  close the section panel). It stays when you close the panel, and it sits clear of the view cube,
  the top bar and the sheet. **Esc** also exits (the first Esc closes the panel, the next one
  exits). Exiting removes the cut, the cap, the chip and the plane handles.
- **Moving and tilting the plane.** While a section is on, the plane shows a small dashed outline
  with three handles that keep their size on screen at any zoom:
  - the **arrow** along the plane's normal slides the plane (offset);
  - the two **arcs**, one at each edge, tilt it about the plane's two in-plane axes. For an X, Y or Z
    plane the axes are the other two world axes; for a face they are two axes in the face.
  - Drag with the mouse or a finger. The plane snaps onto the X, Y and Z planes when you get within
    about 3 degrees. Hold **Shift** (or keep a second finger down on a touch screen) to snap both
    angles to 15 degree steps.
- **Typing it.** The panel has an **Offset** (slider and value) and two **Tilt** fields. They take
  angles with units, for example `15deg`, `-30` (degrees by default) or `0.2rad`. The offset takes
  lengths with units (`12mm`, `0.5in`). A face plane measures its offset from the face's centre; an
  axis plane tilts about the middle of the part.
- **On a phone,** the bubble that offers **Section** closes when you choose it, and it does not
  come back until you select something else. While the sheet shows the **Section** tab, the tab
  holds the switch, **Flip** and the offset, so the floating chip hides. Collapse the sheet and the
  chip returns above it. The view re-frames so the model sits in the space the sheet leaves free.
  **Measure** works the same way: its tab holds the instruction and the results.
- The section is a view setting. It is not saved in the document and it does not change the model.

## Parameters and expressions

Parameters are named values you can reuse. They live in the **Params** tab.

- **Add parameter** creates `param1`, `param2`, and so on, with the value 10 mm, ready for you to type its name.
  **Enter** goes on to the value, to the next parameter, and from the last one to **Add**, so a table is filled
  without the mouse. A description is optional.
- **Rename a parameter** and every reference to it updates in one undo step: features, sketch and drawing
  dimensions, configurations, and material densities. Units are left alone.
- **Names.** Letters, digits and `_`, starting with a letter. A name must be free, not a unit (`m`, `mm`,
  `in`, `g`) and not a built-in name (`sin`, `pi`); the reason shows under the field.
- **Delete a parameter** that is in use asks you to confirm.

### Using a parameter in a value

Every value field accepts a parameter: a sketch dimension, an inspector field such as an extrude depth,
the on-canvas value chip. There are four ways to apply one. None of them opens a dialog.

- **Type it, and pick from the list.** Start typing a name. Matching parameters appear in a list under the
  field with their values, for example `width  80 mm`. Press **↑** or **↓** to move, **Enter** or **Tab**
  to accept, and **Esc** to close the list without cancelling your edit (a second Esc cancels the edit).
  It works in the middle of a formula too: put the cursor where the name goes, and only that word is
  replaced. Plain numbers are never held up. The list appears only when you type a name, not a number or a
  unit such as the `mm` in `25mm`.
- **Open the whole list.** Press **fx** at the right of the field, type **=** at the start of the field
  (the `=` is dropped), or press **Alt+↓**. On a touch device with the numeric keypad, the parameters are
  keys on the keypad; **fx** opens the same list.
- **Make a parameter from a value.** Press **fx**, choose **Make parameter from ...**, and type a name. The
  name is checked as you type: it must be free, not a unit (`mm`, `in`) and not a built-in name (`sin`,
  `pi`). Press Enter. The field now holds the new name, and the parameter holds the old value. Creating the
  parameter and linking the field is **one undo step**.
- **Drag it.** Drag a parameter's link button (the chain icon in the **Params** tab) onto a dimension label
  or onto a field. Mouse, finger and Pencil all work. Valid targets get a dashed outline while you drag.
  The value is replaced by the parameter name, in one undo step. A parameter of the wrong kind, such as an
  angle onto a length, is put in the field with its error instead.

### Seeing where a parameter is used

A field that uses a parameter shows a small **fx** badge, and screen readers announce "Linked to parameter
width". A dimension label shows **width = 80**.

In the **Params** tab each parameter says **Used by N**. Press it to list the features and sketch
dimensions that use it (and other parameters that refer to it). Choose an entry to select that feature
(in a project with several parts this opens its part). For
a sketch dimension, the sketch opens if needed and the dimension is selected. A parameter nothing uses says
**Not used yet**.

### Expressions

A value can be a number, a unit, a parameter name, or a formula.

- Units: `um` or `µm`, `mm`, `cm`, `m`, `in`, `ft`, `deg` (or `°`), `rad`, `g`, `kg`, `lb`, `s`,
  `N`, `Pa`, `kPa`, `MPa`, `GPa`. Compound units work too, such as `2.70 g/cm^3`.
- Functions: `sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sqrt`, `abs`, `min`, `max`,
  `round`, `floor`, `ceil`.
- Constants: `pi` and `π`. These are plain numbers, not angles. Write `pi rad` for radians.
- Examples: `width/2 + 3mm`, `25mm + 1/8in`, `sin(30deg)`, `2*hole_d`.

Bare numbers take the default unit of what they stand for. In a document that uses millimetres and
degrees, `5` as a length means 5 mm, and `30` as an angle means 30 degrees. Next to a value with a
unit, a bare number takes that unit: `width + 5` means 5 mm when `width` is in millimetres.

A unit straight after a number is always the unit, so a parameter cannot take a unit's name. A document
from an earlier version that has such a parameter (`m`, say) still opens and works: `2 m` and
`2.7 g/cm^3` read as units, `2 * m` as the parameter. Rename it when you can; the units stay as they are.

Document units are millimetres and degrees. The app has no control to change them yet.

## Materials and mass

With nothing selected, the inspector shows the part: its name, material and mass.

- **Assign material** (or **Change material**) opens the material picker.
- The **Library** tab has 20 built-in materials, for example structural steel, C45 and 42CrMo4,
  aluminium 6061-T6, ductile iron, bearing bronze, stainless steel 304, titanium Ti-6Al-4V, ABS, PLA, PETG and nylon PA12, and oak and pine. Search
  by name or category.
- The **Custom** tab takes a name and a density expression, for example `1.2 g/cm^3`. If the density
  stops working later, for example because you deleted a parameter it uses, a message says so, and the part
  has no mass until you correct it.
- Choose **Apply material**.

The **Mass properties** section shows volume, surface area, mass and centre of mass. Without a
material, you see the geometry and a prompt to assign one. Inertia is calculated but not shown yet.

### Measuring

**Measure** (M): click one thing for its size, or two for the distance and angle between them. A bore or a shaft
gives its **diameter**, a rounded corner its radius. Everything else that is known, such as the area, is below it.

## When a feature fails

A feature that cannot be made is red in the tree, with the reason under its name. The rest of the part
is still there: later features are made on the body as it is. Only a feature that needs the failed one
waits, for example a chamfer on an edge of a failed extrude, and it says which one it waits for.

If the failed feature was the one that makes a body, there is nothing to show for it. You then see the
faded shape of when it last worked, and a line over the view says so. **Open** goes to the feature.

An orange note means that the feature was made, but perhaps not as you meant: "The cut does not touch the
body", or "The shaft is 5 mm across; M6 needs 6 mm". The inspector shows the note in full.

## When a reference needs attention

A feature refers to faces, edges or sketch regions by name. When you change an upstream feature, a
name might no longer match the geometry it meant. Wren does not guess. It marks the feature
**needs attention**.

What you see:

- The feature row says **needs attention**.
- Its inspector shows a banner with a **Re-pick** button (or **Choose** when there are several
  candidates).
- The old location of the reference is drawn as a translucent ghost in the viewport, so you can see
  where it used to be.
- If several things match, the **Which one?** list shows them. Choose the right one.
- When Wren can tell which upstream change did it, the message says so: **"Fillet 2 lost its edge because
  Extrude 1 changed (depth 10 mm → 4 mm)."** The name of the cause is a button: click it, in the tree or in
  the inspector, to select that feature and fix it there. A feature that is waiting on a broken one
  follows the chain to the root ("Fillet 3 is waiting because Fillet 2 failed"). If the cause was deleted,
  the message says **"Extrude 1 was deleted"** and the inspector offers **Undo**. When Wren cannot tell what
  caused it, it says only that a reference needs attention; it never invents a cause.

What to do:

1. Click **Re-pick** (or the **Re-pick** button next to the reference in the pick field).
2. The model rolls back to the feature's input, so you pick geometry that exists before the feature.
3. Click the new face, edge or region.

If Wren can match the reference again by its name and location, it updates the reference quietly
with your next edit, in the same undo step. You do not need to do anything.

### References that changed meaning

Some references still work but now mean something different. The feature rebuilds as usual and the
history row shows a quiet note, not a warning:

- **Uses a merged face or edge.** A boolean merged a face or edge you picked into a neighbour. Wren
  follows the merge, and keeps the name you picked.
- **Check this reference.** A reference now covers much more than when you picked it, for example a
  fillet edge that grew from 8 mm to 48 mm.

Select the feature to see the detail (for a grown reference, the old and the new size) with two
buttons. **Accept** keeps the reference as it is and hides the note until it changes again (a
different size, or a different merged face). It is remembered on this device, not in the document.
**Re-pick** starts the re-pick flow for that field. Wren never changes the reference on its own.

## Where geometry came from

Select a face, an edge or a vertex and the inspector shows **Made by**: the latest feature that created
or changed it, and that feature's sketch, each with an **Edit** button (a fillet's face names the fillet;
an extrude's side names the extrude and its sketch). **Edit** opens the feature in the inspector, or the
sketch for editing.

Select a feature in the history and the inspector lists **Built from** (the sketch and the features whose
geometry it uses) and **Used by** (the features that use it). The history marks them with a coloured edge
on the left, and the chips select those features.

## Import and export

### Import

Use any of these:

- Press **⌘O** (Ctrl+O on Windows and Linux) or choose **Open or import file…** from the palette.
- Drag files onto the viewport.
- Open a file from your computer with the app, when your system supports it.
- Use **Open or import…** in the library or on the welcome card. This starts a new document for the
  file.

| Format | Extensions | What you get |
| --- | --- | --- |
| STEP | `.step`, `.stp` | Solid bodies, one per solid. Assemblies are flattened. |
| IGES | `.iges`, `.igs` | Solid bodies. Surface models are sewn into solids where their faces close. |
| BREP | `.brep`, `.brp` | Solid bodies |
| STL | `.stl` | A reference mesh body |
| OBJ | `.obj` | A reference mesh body |
| 3MF | `.3mf` | A reference mesh body |
| GLB | `.glb` | A reference mesh body |
| `.wrencad` | `.wrencad` | Opens a project |

Mesh files (STL, OBJ, 3MF, GLB) come in as reference bodies. You can see and export them, but you
cannot use them in booleans, fillets or chamfers. Mesh files can only be imported as **New**.

Many programs export IGES as separate surfaces. Wren sews them together, and every closed set of
faces becomes a solid. If the surfaces leave a gap, you get a surface body and a warning. You can
see, measure and export a surface body, but its volume and mass are not meaningful, and it cannot
add to, cut or intersect other bodies. Close the gap in the other program, or export a solid or a
STEP file.

Imported faces, edges and corners keep their names from one regeneration to the next, so a fillet
or a sketch on an imported face stays attached.

A damaged file can crash the geometry engine. The engine restarts by itself, the import says that the
file could not be read, and the rest of the model stays usable. Export the file again from the other
program, or try another format. A feature that crashes the engine is reported and left out the same way
until you change it.

### Export

Choose the export control in the top bar (on a phone, in the **Export** tab). Then choose a format.

| Format | Options |
| --- | --- |
| STEP | AP214 |
| STL | Binary or ASCII. One merged file, or one file per body. |
| 3MF | Units in millimetres, with the body colour |
| GLB | For web and AR viewers |
| Wren project (`.wrencad`) | The whole document, with its imported files and cache |
| Project folder | The same files as plain text, for git (see below). Needs Chrome or Edge on a computer. |

For STL, 3MF and GLB, choose the tessellation quality: **Coarse** (0.1 mm), **Standard** (0.02 mm)
or **Fine** (0.005 mm). If the part has several bodies, you can choose which ones to export.

STEP, STL, 3MF and GLB are made by the geometry kernel, so they need it to be ready. Until it is, the
export says that the kernel is still loading.

BREP export is not offered in the export menu yet.

## Files and the library

### Autosave

Wren saves your document to the library on this device about half a second after your last edit,
and again when you leave the page. You do not need to save manually.

If your edits cannot be saved (the browser blocks storage, or it is full), a **Not being saved** notice
stays on screen until they are. Wren keeps trying; choose **Retry** to try now, or **Save a file** to keep
your work as a `.wrencad` file.

You can have the same document open in several tabs. When two tabs change different things, both changes
are kept and Wren says so. When they change the same thing, nothing is overwritten: the tab that saved
second goes on in its own library entry, named "Name (conflicting edits)", and its undo history starts
again there.

### The library

Open it with the **Library** button in the viewport, or with **Open library** in the palette. It lists
your documents with thumbnails. You can:

- click a document to open it (the one open now is marked "Open now");
- search by name;
- rename a document with the pencil button;
- delete a document with the trash button, then confirm with **Delete**. If the document is linked to a
  connected folder or cloud, the files there stay; only the copy on this device goes.

The library lives in your browser's storage on this device. Clearing the site's data removes it. If
you need a copy, save a `.wrencad` file.

### Project folder (for git)

A `.wrencad` is a zip, so git cannot show what changed in it or merge two edits. **Export → Project
folder → Save as project folder** writes the project as plain text files into a folder you pick:
the same bytes every time, so a commit shows only what you changed.

- Saving again into the same folder replaces the project files and removes the part and drawing
  files the project no longer has (one you renamed or deleted). Everything else in the folder is
  left alone, including `.git`, the version history and any file you added yourself. An imported
  file the project no longer uses is also left; delete it by hand.
- A folder that already holds a Wren project saved from another copy (a clone, another device, or
  a different project), or files Wren would overwrite, is refused first with a message in the
  export panel that names the project found. **Replace what is there** then writes into it.
- Open the folder again by connecting it as a folder in **Connections**.
- Where the browser cannot pick a folder (Safari, Firefox), the option is greyed out with a note;
  connect a git host or a cloud drive instead.
- If the project is linked to a git repository, the export panel says so when you choose
  `.wrencad` and offers the folder. Wren cannot see where a downloaded file goes, so it only
  knows this from the connection. **Don’t show again** turns the note off.

### `.wrencad` files

- **Save as .wrencad file** (⌘S, or Ctrl+S on Windows and Linux) saves the project as a file. It
  contains the document, the imported files, and the finished shapes of its parts, so it opens at once
  on another device.
- Open a `.wrencad` file with ⌘O, or drag it onto the viewport.
- If the file is the same project as one in your library, Wren reuses that entry. If it has the
  same ID but different content, Wren opens it as a new library entry, named "Name (copy)" when
  the name is already taken. Your existing entry is never overwritten.

## Connections, versions and compare

The branch button and the sync chip in the top bar open the **Versions** and **Connections**
panel (also ⌘K → "Versions" or "Connections"). Everything works by touch; nothing opens a
dialog.

### Connections

- **Add connection** → choose a service. Dropbox and OneDrive open their sign-in page and bring you
  back to where you were. WebDAV (Nextcloud) asks for the server, user name and an app password;
  turn on **Use relay** if the server refuses requests from Wren (CORS). Git hosts take a
  repository (`owner/name` or its address) and an access token limited to that repository.
- **GitHub: sign in.** Where the site is set up for it, **Add connection → GitHub** offers **Sign in to
  GitHub**. You sign in on GitHub's own page. **Choose repositories on GitHub** opens the page where you
  decide which repositories Wren may use; come back to Wren afterwards and they are in the list. Wren can
  read and change files in those repositories and nothing else.
  - Choose a repository. Wren says what is in it first: a Wren project opens as a project of its own; in a
    repository without one, **Put ‘…’ here** adds the open project as a new version. Files that are there
    already stay as they are.
  - **Repositories** on the connection opens the list again, for another project.
  - You stay signed in. After six months without Wren, or when you withdraw access on GitHub, the
    connection shows **Signed out** with **Sign in again**; your projects stay linked.
  - **Use an access token instead** is still there.
- Then pick a folder. **Open** on a Wren project folder copies it into your library; **Use** on
  any other folder links the open project to it and uploads it.
- **Open a local git repo…** (Chrome or Edge on a computer): pick the repository's top folder. The
  project's files on disk are the working copy, and versions are real commits your own git tools
  see. Wren offers to add `.wren/` to `.gitignore`, lists uncommitted changes, and won't
  switch branches while there are any. Push and pull with your own git, or sign in to the
  repository's host in Connections to push from Wren.
- Tokens and passwords are stored encrypted on this device only.

### Background sync

A linked project saves locally at once and uploads a few seconds later. It checks for changes
from other devices every minute or so, whenever you come back to the app, and when you reconnect.
Changes from another device arrive as one step you can undo; while you are sketching or dragging
they wait until you finish. Offline edits queue up and upload when you're back online.

If both devices changed the same thing, the chip shows **Resolve**. The merge panel lists each
conflict side by side: keep yours, take theirs, or type a value, with a 3D preview of each choice.
Nothing is uploaded until you finish. If the project changed while you were choosing, Wren shows the
conflicts again instead of using choices that no longer fit.

### Versions

- **Save version** with a short message. Automatic snapshots are taken every 10 minutes while you
  edit (show them with the switch) and thinned out over time. Named versions are never removed.
- **Try an idea** starts a branch; switch branches with the Branch menu. In a git project, save a version
  first: Wren won't switch, branch or pull while there are edits that no version holds.
  Files that the repository's `.gitignore` covers stay on this device; saving a version tells you which
  were left out.
- **Merge**, offered when another device saved versions too, combines them with the project as it is now,
  including edits you have not saved as a version.
- **Restore** brings an old version back as one undoable step.
- **Mark as release** freezes a STEP export (AP214) into `releases/<name>/`. Releases are
  read-only. Restore a version first if you want to release an older one.
- Versions live in the project's `.wren-history/` folder, so they sync with it. Git projects use
  the repository's commits, branches and tags instead.

### Compare

Open a version and choose **Compare with current**. The panel lists what changed by feature
("Pocket: depth 4 mm → 5 mm") and how mass and size moved. The viewport shows material the
current model adds in green and material it removes in red, over a ghost of the model; the
**Added** and **Removed** switches show one side at a time, and the swatches in the panel are the
exact colours drawn. **Done** leaves compare.

## Offline, install and updates

### Offline

After your first visit, the app and the geometry kernel are stored in your browser. You can open
the app, your library and your documents without a connection. The first visit needs a connection.

### Install

- **Chrome and Edge:** choose **Install app** on the welcome card, or use the install icon in the
  address bar.
- **iPhone and iPad (Safari):** tap the Share button, then **Add to Home Screen**. The welcome card
  shows this hint.

### Updates

When a new version is ready, a banner says **Update available · Reload**. If you have not touched the
page yet, Wren updates by itself. If you update in one tab, other open tabs show the banner too. Wren checks for updates when you come back to the page and
every 30 minutes. To check now, choose **Check for updates** in the palette.

## Drawings of parts

Choose **New drawing** in the inspector or the command palette, then the standard and the projection method,
and press **Create drawing**. The title is the name of the part, and everything on the sheet follows the model.

- **Add view** (W) adds base and isometric views. To add a view that stays in line, select a view and drag an arrow out
  of its edge.
- **Section view** (S): drag a cut line across a view. The line goes straight, and through the centre of a hole, an arc
  or the view when it comes near one; hold **Alt** for no snapping. The section goes in line with its view and moves with
  it. In its inspector, **What the section shows** turns the arrows round, and **Break alignment** lets you put it
  anywhere.
- **Detail view** (E): drag a circle on a view. A view at another scale than its sheet says so under its label.
- **Dimension** (D): pick a circle, two edges, or one edge twice for its length. The dimension follows the pointer; click
  to put it down, or press Esc to drop it. On a touch screen it goes on the sheet at once, and you drag it from there.
  - On a **hole**, the prompt offers its callout first (`4× M5 ↧14`) and the plain diameter beside it. For a tapped hole that
    is called the tap drill.
  - On an **edge between two rounded corners**, it offers the overall size too.
- **Angular dimension**, **Ordinate dimension**, **Chamfer callout**, **Datum**, **Tolerance frame** and **Surface finish**
  are beside it.
- **Note**: click an edge for a note with a leader, or a free place for text on the sheet. Drag it to move it, and edit it in
  the inspector.
- **Centre line**: pick a circle or an arc for a centre mark, two edges for a line midway between them, or holes on a
  circle for their pitch circle. Holes and cylinders seen from the side have their centre line already, and threads are
  drawn as ISO 6410 or ASME Y14.6 says.
- **Import model annotations** (I) lists the dimensions of the model with their values and the view each one goes to. You
  can choose another view. What can't be placed says why.
- **When a dimension loses its geometry** it isn't put on something else. The **Attention** panel names it with the value it
  had, such as "radius dimension, was R6 mm", and with the feature that broke it. **Reattach** lets you pick again.

## Drawings of assemblies (preview)

Open the assembly and choose **New drawing** in the inspector or the command palette. The first view shows every
component where it is. The parts are prepared one after the other, so the first time takes a moment; after that only
what you change is prepared again.

- **Views, sections and details** work as on a drawing of a part. In a section, parts that touch are hatched
  differently.
- **Leave shafts and bolts whole.** Shafts, pins, screws and nuts are usually not cut in a section. Click one on the
  section view and switch on **Do not section** in the inspector, or choose it under **Not sectioned**, in **Leave a
  component whole…**. It is then whole in every section of the drawing. **Section** beside its name cuts it again.
- **Exploded view.** Select a base or isometric view and choose one under **Exploded view** in the inspector. You make
  them in the assembly, with **Explode**. Projected views, sections and details show what the view they are made from
  shows.
- **Parts list** puts the table on the title block, or in a free corner of the frame when something is there. Select it to choose its columns, the unit of the mass and its place.
  If there are sub-assemblies, **Top level** counts them and **Parts only** counts the parts in them.
- **Balloon** (B): click a line of a component, and the balloon goes where there is room. Or drag from the line to where
  you want it. The number is that of the component's row in the parts list and changes with it.
- **Balloon all items** adds a balloon for every row that has none yet, around the selected view.
- **Move a balloon** by dragging it, with the arrow keys (hold Shift for larger steps), or by typing its place in the
  inspector. **Arrange balloons** in the inspector of a view puts all its balloons in order again.
- **What needs attention.** A balloon whose component is gone or cannot be seen in its view is listed in the
  **Attention** panel. So is a part that could not be built; the drawing is not exported until that is fixed. A part that
  is a mesh is left out, and the panel says so.
- **Dimension**, **Angular dimension**, **Ordinate dimension**, **Datum**, **Tolerance frame**, **Surface finish** and
  **Note** work as on a drawing of a part, on one component or between two. They follow when a component moves or its part
  changes. If the component is removed, they are listed under **Attention**, where **Reattach…** puts them on something
  else. Between two components that an exploded view takes apart there is no dimension: put it in a view that isn't
  exploded.
- **Chamfer callout**, **Centre line**, **Part properties table** and **Import model annotations** are for drawings of
  parts.

## Drawings: tolerances and inspection dimensions

Select a dimension on the sheet and open the inspector. Under **Value and tolerance** the
**Tolerance** control shows the seven kinds at once, each drawn as it will look on the sheet:

| Kind | What you fill in |
| --- | --- |
| None | nothing: the sheet's general tolerance applies |
| Symmetric (±) | one value: 25 ±0.1 |
| Deviation (+/−) | an upper and a lower deviation, each with its sign; the upper one cannot be below the lower one |
| Limits | the two limit sizes (25.2 and 24.9); Wren stores them as deviations from the dimension |
| Fit | a hole class, a shaft class or both, picked as a letter and a grade. Only classes ISO 286 has a value for at this size are offered, and the deviations are shown as you pick. Choose how the sheet writes it: the symbol, the symbol with its deviations, or the limits with the symbol |
| Basic | nothing: a theoretically exact size, drawn in a box |
| Reference | nothing: for information only, drawn in parentheses |

Values accept expressions with units, and every change is one undo step. Changing the kind keeps
what it can: ±0.1 becomes +0.1/−0.1, which becomes the limits 25.1 and 24.9. The dimension's value
is never changed. **On the sheet** under the fields previews the dimension exactly as it is drawn,
and **Type it** is a quick entry: type `±0.1`, `+0.2/−0.1`, `H7/g6`, `[10]` or `(10)` and the fields
follow. A kind that cannot apply says why (a fit on an angle, limits on a dimension with no value).

**Inspection dimension** draws the size and its tolerance in a frame with rounded ends (ISO 129-1):
this size is checked at inspection. The frame holds the diameter or radius symbol, the value and
the tolerance. A count such as 4× and any text before it stay in front of the frame, and text after
it stays behind. A reference dimension cannot be an inspection dimension, so the switch is off and
disabled for one. The frame is drawn in SVG, PDF and DXF exports. It is not written to STEP files.

**Decimals** sets how many decimals this dimension's value has; otherwise the drawing's style
decides. A tolerance, a limit or a tolerance zone always shows as many decimals as it needs (±0.005
is never ±0.01), and the two deviations of a pair show the same number.

**Angle shown** appears on a measured angle: the two angles the lines make (60° and 120°). The arc on
the sheet moves to the one you choose. A new angle takes the side you pick the lines on.

**Text before**, **Text after**, a note and a datum letter are stored when you press Enter or leave the
field: one edit is one undo step, and Esc puts the old text back. In a note, Shift+Enter starts a new
line.

**What needs attention.** A number Wren cannot work out prints as `?`, and the **Attention** panel says
why: a tolerance that does not evaluate, or the depth of a hole that ends at a face. A stated value
that differs from the model is listed with both numbers. A view that shows another configuration has
that configuration's own numbers; when it cannot be built, the view stays empty and the drawing is not
exported.

**Deleting a sheet** also deletes the views on other sheets that were made from its views (a section
or a detail, for example). The confirmation says how many, and one undo brings everything back.

**Before exporting**, the Export panel names any characters the drawing font cannot draw. Curly quotes,
dashes and similar characters are replaced by the closest ones it has.

## Keyboard shortcuts

These are the default shortcuts. On a Mac, ⌘ is the Command key. On Windows and Linux, use Ctrl.

**Shortcuts follow the physical key**, not the letter on it: **S** is whichever key sits where QWERTY's S is,
so the layout (AZERTY, Dvorak, ...) does not move them, and the editor labels each one with what that key
types on your keyboard where the browser says so (Chrome and Edge).

**Change them in Settings → Keyboard.** Press **Add shortcut** next to a command and press the keys. The
editor warns you when the key is already another command's in the same mode, and when the browser owns
it: Ctrl+W, Ctrl+T, Ctrl+N and a few others never reach a web page and cannot be assigned; others (Ctrl+P,
F5, Ctrl+F ...) can be used if you choose **Use anyway**, and then the browser's own action is lost
while Wren has focus. **Reset** puts a command back, and the keymap is kept on this device
(`wren.keymap`). Esc and Space (repeat) are fixed. Keep Ctrl and Alt off sketch tool keys: the sketch
toolbar reads plain letters and Shift.

### Anywhere

| Shortcut | Action |
| --- | --- |
| ⌘K | Open the command palette |
| ⌘Z | Undo |
| ⇧⌘Z or ⌘Y | Redo |
| ⌘O | Open or import a file |
| ⌘S | Save as a `.wrencad` file |
| Esc | Cancel the innermost thing: the radial menu, settings, a chooser, a pick, a prompt, the selection, the open feature, the library or the welcome card |
| Space | Repeat the last command |
| Q (hold) | Radial menu at the pointer; flick or point, then release |
| Hold Ctrl, ⌘ or Alt for 0.6 s | Show the shortcuts available right now |

### Model (when no sketch is open and no text field has focus)

| Key | Action |
| --- | --- |
| S | Start a sketch |
| E | Extrude |
| R | Revolve |
| F | Fillet |
| C | Chamfer |
| P | Push/pull |
| W / Shift+W | Sweep / loft |
| T / Shift+T | Shell / draft |
| O / Shift+O | Hole / thread |
| I | Mirror |
| N / Shift+N | Linear / circular pattern |
| G / Shift+G / Shift+P | Plane / axis / point |
| Shift+E / Shift+R | Extruded / revolved cut |
| M | Measure |
| Enter | Done with the field being picked: on to the tool's next one; or pick Tab's highlighted candidate |
| Ctrl/Cmd+D | Duplicate the selected components (assembly) |
| Tab / Shift+Tab | Step the highlight through the overlapping candidates under a still pointer |
| Home | Fit everything in the view |
| 0 or 7 | Isometric view |
| 1 | Front view |
| 2 | Back view |
| 3 | Left view |
| 4 | Right view |
| 5 | Top view |
| 6 | Bottom view |
| 8 | Normal to the selected face, or the one under the pointer; in a sketch, to the sketch |

Shift with a letter gives the second tool of a pair (see above).

### Sketch

| Key | Action |
| --- | --- |
| L | Line |
| A | Arc |
| R | Rectangle |
| C (or Shift+C) | Circle |
| S | Slot |
| G | Polygon |
| P | Point |
| D | Dimension |
| B / Shift+B | Spline: control points / through points |
| Shift+E / Shift+A | Ellipse / elliptic arc |
| Enter | End the open spline being drawn |
| Space | Bring back the last sketch tool |
| O, V, T, E, F, Shift+F, M | Edit tools: offset, convert, trim, extend, fillet, chamfer, mirror |
| X | Toggle construction geometry |
| Delete or Backspace | Delete the selected sketch entities |
| Esc | Drop what is being drawn, then leave the tool, then clear the selection. The sketch stays open. |

### Feature tree (when a row has focus)

| Key | Action |
| --- | --- |
| Up, Down, Home, End | Move between features |
| Space | Select the feature |
| Enter or F2 | Rename |
| Alt+Up, Alt+Down | Move the feature up or down |
| Delete or Backspace | Delete the feature |
| Shift+F10 or the Menu key | Open the feature's actions |

### Selection

Hold **Shift**, **Ctrl** or **⌘** while you click to add to the selection. A click on empty space
clears it. Drag a box to select several things at once (see **Box select**).

Keys are ignored while you type in a field.

Not in the app yet: the plan's H (Hide) key.

## 3D mouse

Wren reads a 3D mouse (3Dconnexion SpaceMouse and similar) directly in desktop Chrome and Edge.
Pair it once in **Settings → 3D mouse → Pair a 3D mouse**; the browser asks for permission.

### Why it may need pairing again after a restart

Chrome and Edge keep that permission across restarts only for a device that reports a serial
number. Many 3D mice report none, so the browser forgets them when it closes, or when the device
is unplugged. Wren cannot change this. When it happens, a **3D mouse not connected · Reconnect**
chip appears in the view when Wren opens: one click, then pick the device in the browser's list.
The × on the chip stops it from being offered until the next time a 3D mouse is connected.

To see what your device reports, open `chrome://device-log` and look for the "HID device added"
line.

### Making it permanent (optional)

A browser policy can grant Wren the device with no prompt at all. It is a setting of your
computer, not of Wren. The policy is `WebHidAllowDevicesForUrls` (Chrome and Edge). Its value
for 3Dconnexion devices (vendor ids 9583 and 1133) on wren-cad.app:

```json
[
  {
    "devices": [{ "vendor_id": 9583 }, { "vendor_id": 1133 }],
    "urls": ["https://wren-cad.app"]
  }
]
```

- **Windows:** registry value `WebHidAllowDevicesForUrls` (type string, the JSON above on one
  line) under `HKLM\SOFTWARE\Policies\Google\Chrome` (Edge: `…\Policies\Microsoft\Edge`).
- **macOS:** the same key in the `com.google.Chrome` managed preferences (a configuration
  profile).
- **Linux:** a JSON file in `/etc/opt/chrome/policies/managed/` containing
  `{ "WebHidAllowDevicesForUrls": [ … ] }`.

Restart the browser and check `chrome://policy`. Vendor id 1133 is Logitech's and covers older
3Dconnexion devices; it also covers other Logitech HID devices for this one site, so leave it out
if your 3D mouse is listed under 9583 (0x256F). Wren has not tested this policy on every
platform; the browser's policy list is the reference.

## Touch and pen

These gestures work today on a touch device.

| Gesture | Action |
| --- | --- |
| One finger on the model | Orbit |
| Two fingers, pinch | Zoom |
| Two fingers, drag | Pan |
| Three fingers, drag | Pan |
| Tap a face, edge or vertex | Select it. A tap on a face picks the face unless an edge or vertex is very close. |
| Tap empty space | Clear the selection |
| Double-tap | Fit the whole model in view |
| Long press (half a second) | The radial menu. Drag onto an item and lift, or lift and tap one. |
| Pencil, hold still | The radial menu |

Several things are close together? A **Which one?** list appears. Choose the one you mean.

Number fields open an on-screen keypad on touch devices, so you can type expressions with units.
Wren also stops page-level pinch zoom and double-tap zoom, so only the model and panels move.

**Coming in M2:**

- Pencil drawing, with pen input for sketching and primitive recognition
- Push and pull (dragging a face to change a feature)
- Two- or three-finger tap for undo and redo
- A guided bracket tutorial for new users
