# Floor-plan geometry and CLI

`floorplan-vector/1` is this skill's portable data format. [Machine-readable schema](../assets/floorplan.schema.json). The Python validator also checks geometric relationships that JSON Schema cannot express.

## Coordinates and entities

- `image.width` and `image.height` give the coordinate canvas in pixels. Points are two-number arrays `[x,y]` with origin at the top left and y increasing down. All levels in one file use this canvas size. For plans with different source dimensions, keep separate JSONs unless the images are explicitly registered to a common canvas.
- Optional `scale.mm_per_px` is a positive number with `scale.source` describing the known dimension and where it was measured. Store geometry in pixels regardless. A diagram without a known length can still be exported and edited in pixels. The standalone SVG uses absolute millimetres for its printed size when a scale is supplied.
- Level IDs are unique. Node, wall, room, and opening IDs are unique within each level. Use stable IDs regardless of display label.
- `nodes[].xy` is a shared junction. `walls` stores straight boundary spans between node IDs. `kind` defaults to `wall`. The optional `thickness` is a recorded physical width in source pixels. Omit it for a schematic. A recorded solid wall thickness is positive, a glass thickness is nonnegative, and a `column_face` or `separator` uses zero when this field is supplied. `glass` represents a glazed divider, `column_face` a visible column or shaft face, and `separator` a virtual boundary. A junction on a span splits it into separate edges.
- Optional `wall_group` identifies adjacent stretches of the same straight solid wall. Its member spans remain in the graph for room junctions and opening hosts. They must be collinear and consecutive. Recorded thickness values within the group agree. The SVG combines the solid rendering and preserves the opening gaps.
- An `opening` has a `kind` of `door`, `window`, `bay_window`, or `opening`, plus `host`, `center`, and `width`. The host is a solid wall or glass span and the center lies on its line. The full opening fits on that single host. Endpoints are computed from the host direction and width. For a bay window, trace the visible projection and its return edges, and host the glazing on the outer front. If a door meets a corner, keep its host intact through the opening whenever the graph permits it.
- A `room` has `name` and an ordered cycle of node IDs in `boundary`. Omit the repeated starting node. Each pair of consecutive nodes must have a boundary edge, including the last-to-first pair. Openings in a boundary retain the logical room cycle. A concave cycle is allowed. Rooms have disjoint interiors. Add optional `label` in the room interior for accurate placement.
- An optional `columns` list stores visible solid footprints such as an enclosed shaft, with `id` and `boundary` using the same closed node-cycle convention. Reuse shared wall edges where a footprint meets the enclosure. The footprint can occupy part of a room's perimeter area. The renderer fills it without adding a duplicate stroke on shared edges.
- An optional `arcs` list represents rounded wall corners. An entry has a stable `id`, a `center` point, and `nodes` listing the ordered chord nodes from the first tangent point to the last. The end points lie on perpendicular ellipse axes through `center`. Use at least one intermediate node that follows the visible curve. The chord walls are solid, have no openings or wall-group assignments, and have no branch junctions at intermediate nodes. SVG renders one native elliptical arc and uses it for both adjacent room fills. The node-and-edge graph and geometric validation use the chord approximation.
- Optional top-level `notes` contains plain-text observations or unresolved items. When working from an uncertain image, state what is ambiguous and where. Treat unconfirmed edits as proposed drafts.

## Editing and output

- `validate` exits nonzero and explains the issue for invalid input. It checks bounds, junctions, overlap between collinear walls, crossings, shared room boundaries, degenerate room footprints, and opening placement and overlap.
- `diff BEFORE AFTER` validates both files, then reports added, removed and changed objects in JSON. Room comparisons include the position of their boundary nodes, and opening comparisons include actual endpoints. Add `--keep ID` for each protected entity. A failed protection check returns nonzero. Opening protection compares presence, position, span, kind, and host ID. A wall can extend along its axis while a protected opening stays fixed.
- `render FILE --svg PLAN.svg` writes a standalone schematic vector drawing. The viewBox remains in source coordinates. Solid walls share one visual line width and are joined at solid corners. Opening gaps and curved transitions retain their dedicated rendering. Optional recorded physical thickness lives in the JSON. Add `--preview PLAN.html --image SOURCE.png` to compare in the original image's full coordinate frame. The offline preview starts with the schematic and provides a slider to reveal the source. Use the exact source image (PNG or JPEG), with orientation normalized when relevant. The preview checks pixel dimensions. Vector opacity and source opacity are independent.
- Always inspect the render before marking a new trace accepted. Validation establishes internal consistency. Image fidelity and visible room types require checking against the source. Room areas come from centerline polygons, so they are not net usable areas.

## Minimal example

```json
{
  "schema": "floorplan-vector/1",
  "image": {"width": 120, "height": 100},
  "levels": [{
    "id": "ground",
    "nodes": [{"id":"a","xy":[10,10]}, {"id":"b","xy":[110,10]}, {"id":"c","xy":[110,90]}, {"id":"d","xy":[10,90]}],
    "walls": [{"id":"north","nodes":["a","b"]}, {"id":"east","nodes":["b","c"]}, {"id":"south","nodes":["c","d"]}, {"id":"west","nodes":["d","a"]}],
    "openings": [{"id":"window-1","kind":"window","host":"north","center":[60,10],"width":25}],
    "rooms": [{"id":"room-1","name":"卧室","boundary":["a","b","c","d"]}]
  }]
}
```
