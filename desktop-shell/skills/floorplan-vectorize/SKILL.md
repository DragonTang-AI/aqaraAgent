---
name: floorplan-vectorize
description: Reconstruct a simplified, editable 2D floor plan from a floor-plan image or PDF, then revise it through conversation. Use for 户型图矢量化, room outlines and connections, walls and hosted doors and windows, and schematic SVG plus floor-plan JSON. Requires a plan view with spatial evidence or an existing floor-plan draft.
metadata:
  version: "1.3.0"
---

# Floor plan vectorization

Maintain a single editable [floor-plan JSON](references/geometry.md) through the conversation. Render SVG from that JSON after each accepted change. Use the original drawing and annotations as evidence. Existing vector files or segmentation can help when supplied.

Raster tracing requires a vision-capable agent that can inspect the input. The bundled scripts run with Python 3.9+ and its standard library.

## Default level of detail

Produce a schematic reconstruction of the spatial layout. Preserve the outer footprint, room arrangement and connections, meaningful partitions, and the placement of room or exterior doors and windows. Keep a balcony, bay window, column, glazed divider, or meaningful diagonal when it changes the usable outline, a room boundary, or an opening. Record uncertain spatial elements in `notes`.

Omit furniture, equipment symbols, drawing notes, hatches, finishes, trim, decorative contours, and small recesses or stubs unrelated to the layout. Represent each doorway by a hosted span and each wall by a single centerline. Use a straight or right-angle alignment where the source supports it. Keep jogs that materially change the footprint, an opening, or a requested detail. Match opening positions and room connectivity when simplifying a junction.

For a clearly rounded wall corner with perpendicular tangent walls and no opening on the curve, add an `arcs` entry as described in the [geometry reference](references/geometry.md). Keep a short chord chain in the room graph and render it as one continuous elliptic arc.

Leave wall thickness absent by default. Record a thickness only when it is supported by a dimension and relevant to an explicit request. SVG exports use one schematic line width for solid walls. Preserve a documented scale when it is available for coordinates and openings.

## Trace a new drawing

1. Inspect the original at full size and inspect crops around small features. For PDF input, render the requested plan page and record the rendered image size. Use image coordinates from the top left. Record an explicit dimension reference before assigning physical scale. An area caption alone leaves the scale in pixels.
2. Trace the outer wall centerlines first, then interior walls and their junctions. Use crops to distinguish a real change in layout from a graphic detail. Reuse a node for every shared junction and split a span at a junction. Closed room boundaries can use a `separator` at an open passage or an agreed open-plan division.
3. Assign rooms once the boundaries are connected. Group the illustrated parts of each door or window into a single hosted opening with center and width. Put ambiguous features in `notes`, with position and evidence. Use a generic `opening` where the drawing supports an opening but its type is unclear. Leave an unresolved room out of the closed room list until its boundary is supported.
4. Validate and render. Open the source overlay and inspect outer and shared walls, all openings, and any ambiguous area. Check edge offsets and topology even when the image looks close at full view. Deliver the JSON, standalone SVG, and overlay as applicable, and state actual uncertainties.

## Simplify continuous walls

Trace one centerline for each physical wall. Resolve duplicate or partially overlapping traces into a single chain before export. Split where a junction, a meaningful change of direction, a change of construction type, or an opening reference requires it. Preserve shared junction nodes and transfer room boundaries and opening hosts to the surviving spans.

For parts of the same straight wall that need separate spans at junctions, give them a shared `wall_group` ID. The validator checks continuity and collinearity, and checks explicitly recorded thickness values for consistency. The SVG draws the chain continuously while the JSON retains its individual spans and opening hosts.

A continuous room boundary can change construction along its length. Use `column_face` for a visible shaft or column face, and a closed `columns` footprint when its outline is supported. Use `glass` for a glazed divider and a hosted `door` for its operable part. Trace the visible return and outer edges of a bay window, and host its `bay_window` opening on the outer glazing line. Keep individual construction types where the drawing or user identifies them.

## Refine in conversation

Start from the last accepted JSON, preserving IDs and saving a new file for each accepted change. Resolve references by room, direction, or ID. Ask which object when plausible candidates would lead to materially different edits. Inspect the relevant source crop before changing geometry. Move shared nodes deliberately and preserve the coordinates, widths, and orientation of openings the user asked to keep fixed. If a hosted opening cannot remain fixed after the wall move, show the conflict or propose a local alternative for review. A user can undo by reopening the previous accepted JSON.

Update indices, references and room cycles together when you insert a junction. Compare revisions using the `diff` command. For instructions like “窗户别动”, pass the IDs of all protected openings as repeated `--keep` flags. Changes that fail validation or alter a protected object stay out of the accepted result.

## Run the bundled tools

Run from the skill folder, or use the full script path. See [the JSON and SVG interface](references/geometry.md) for field definitions and a small worked example.

```bash
python3 scripts/floorplan.py validate plan-v1.json
python3 scripts/floorplan.py render plan-v1.json --svg plan-v1.svg --preview plan-v1.html --image source.png
python3 scripts/floorplan.py diff plan-v1.json plan-v2.json --keep window-2
```

For SVG-only output, omit `--preview` and `--image`. For a multi-level plan, render each level with `--level` and the matching source image. `--keep` accepts a level-qualified ID such as `ground:window-2` if IDs repeat across levels. If tools are unavailable, keep the same schema and perform the checks manually, recording which checks you could verify.

## Deliver individual file links on AgentHub

When running in AgentHub and delivering approved files as links, validate and render the current revision, then run the bundled uploader. Use `--preview` even when the source image is unavailable. Use a vector-only preview for ordinary CDN links. Include the original image only where the project's delivery channel allows it.

```bash
python3 scripts/upload_agenthub.py plan-v1.json --svg plan-v1.svg --html plan-v1.html
```

The uploader uses the host's `AGENTHUB_BASE_URL` or the AgentHub sandbox default `http://127.0.0.1:8000`. It uploads the three files separately and prints JSON with `links.json_url`, `links.svg_url`, and `links.html_url`. Return those HTTPS links individually. If some transfers fail, return the successful links and report the `errors`; a nonzero exit can still have successful links. Use the same command after each accepted revision. On other hosts, use their file delivery mechanism or keep the files local.
