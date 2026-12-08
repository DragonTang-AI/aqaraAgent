#!/usr/bin/env python3
"""Validate, render, and compare portable floor-plan revisions."""

import argparse
from base64 import b64encode
from collections import defaultdict
from html import escape
from itertools import combinations
import json
from pathlib import Path
import struct
import sys

from geometry import EPS, KINDS, arc_parameters, cross, cycle, distance, dot, require, validate

PALETTE = ("#daede8", "#e4e6f4", "#fbecd0", "#f2dfdd", "#d8eaf5", "#e2efe2")


def load(path):
    plan = json.loads(path.read_text(encoding="utf-8"))
    size, checked = validate(plan)
    return plan, size, checked


def label_point(polygon):
    rows = sorted({point[1] for point in polygon})
    candidates = []
    for lower, upper in zip(rows, rows[1:]):
        y = (lower + upper) / 2
        spans = sorted(a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
                       for a, b in cycle(polygon) if (a[1] > y) != (b[1] > y))
        for left, right in zip(spans[::2], spans[1::2]):
            candidates.append((right - left, (left + right) / 2, y))
    _, x, y = max(candidates)
    return x, y


def line(a, b, color, width, extra=""):
    return (f'<line x1="{a[0]:g}" y1="{a[1]:g}" x2="{b[0]:g}" y2="{b[1]:g}" '
            f'stroke="{color}" stroke-width="{width:g}" {extra}/>')


def wall_bounds(walls):
    xs, ys = zip(*(point for segment in walls.values() for point in segment))
    return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)


def schematic_width(span):
    return max(2, span * 0.009)


def svg_point(point):
    return f"{point[0]:g},{point[1]:g}"


def svg_arc(start, end, center):
    rx, ry, sweep = arc_parameters(start, end, center)
    return f"A {rx:g} {ry:g} 0 0 {sweep} {svg_point(end)}"


def boundary_shape(boundary, coordinates, arc_runs, arc_interiors):
    if not any(node in arc_interiors for node in boundary):
        return 'polygon points="' + " ".join(svg_point(coordinates[n]) for n in boundary) + '"'
    first = next(i for i, node in enumerate(boundary) if node not in arc_interiors)
    order = boundary[first:] + boundary[:first] + [boundary[first]]
    moves = [f"M {svg_point(coordinates[order[0]])}"]
    i = 0
    while i < len(order) - 1:
        arc = arc_runs.get((order[i], order[i + 1]))
        if arc is None:
            i += 1
            moves.append(f"L {svg_point(coordinates[order[i]])}")
        else:
            count, center = arc
            moves.append(svg_arc(coordinates[order[i]], coordinates[order[i + count]], center))
            i += count
    return 'path d="' + " ".join([*moves, "Z"]) + '"'


def wall_junctions(walls, wall_objects, coordinates, openings, curved, width, color):
    """Draw miter joins at shared solid nodes with clearance from openings."""
    rays = defaultdict(list)
    near_opening = set()
    for ident, (a, b) in walls.items():
        wall = wall_objects[ident]
        if ident in curved or wall.get("kind", "wall") != "wall":
            continue
        length = distance(a, b)
        fraction = min(1, width / (2 * length))
        for node, start, end in zip(wall["nodes"], (a, b), (b, a)):
            if any(distance(start, p) <= width + EPS for gap in openings[ident] for p in gap):
                near_opening.add(node)
            rays[node].append(tuple(x + (y - x) * fraction for x, y in zip(start, end)))
    for node, ends in rays.items():
        if node in near_opening:
            continue
        center = coordinates[node]
        for a, b in combinations(ends, 2):
            if abs(cross(center, a, b)) <= EPS:
                continue
            path = f"M {svg_point(a)} L {svg_point(center)} L {svg_point(b)}"
            yield (f'<path data-wall-junction="{node}" d="{path}" fill="none" stroke="{color}" '
                   f'stroke-width="{width:g}" stroke-linejoin="miter" stroke-miterlimit="2"/>')


def draw_plan(checked, overlay=False):
    objects, walls, apertures, rooms = checked
    _, _, plan_width, plan_height = wall_bounds(walls)
    solid_width = schematic_width(max(plan_width, plan_height))
    mark_scale = max(0.65, solid_width / 4)
    wall_width = max(1.2, solid_width * 0.46) if overlay else solid_width
    wall_color = "#008279" if overlay else "#233643"
    coordinates = {ident: node["xy"] for ident, node in objects["nodes"].items()}
    edge_ids = {frozenset(wall["nodes"]): ident for ident, wall in objects["walls"].items()}
    arc_runs, arc_interiors, arc_starts, arc_chords = {}, set(), {}, set()
    for arc in objects["arcs"].values():
        chain = arc["nodes"]
        segments = [edge_ids[frozenset(pair)] for pair in zip(chain, chain[1:])]
        arc_starts[segments[0]] = arc, segments
        arc_chords.update(segments[1:])
        arc_advance = len(chain) - 1, arc["center"]
        arc_runs[(chain[0], chain[1])] = arc_advance
        arc_runs[(chain[-1], chain[-2])] = arc_advance
        arc_interiors.update(chain[1:-1])
    layers = ['<g id="vector">', '<g id="rooms">']
    for index, (ident, room) in enumerate(objects["rooms"].items()):
        shape = boundary_shape(room["boundary"], coordinates, arc_runs, arc_interiors)
        opacity = "0.28" if overlay else "0.80"
        layers.append(f'<{shape} data-id="{ident}" fill="{PALETTE[index % len(PALETTE)]}" fill-opacity="{opacity}"/>')
    layers.append('</g><g id="columns">')
    column_opacity = "0.60" if overlay else "1"
    for ident, column in objects["columns"].items():
        shape = boundary_shape(column["boundary"], coordinates, arc_runs, arc_interiors)
        layers.append(f'<{shape} data-id="{ident}" fill="#ded0e8" fill-opacity="{column_opacity}"/>')
    layers.append('</g><g id="walls">')
    by_host = defaultdict(list)
    for ident, endpoints in apertures.items():
        by_host[objects["openings"][ident]["host"]].append(endpoints)
    groups = defaultdict(list)
    for ident, wall in objects["walls"].items():
        if "wall_group" in wall:
            groups[wall["wall_group"]].append(ident)
    for ident, (a, b) in walls.items():
        if ident in arc_chords:
            continue
        if ident in arc_starts:
            arc, segments = arc_starts[ident]
            start, end = coordinates[arc["nodes"][0]], coordinates[arc["nodes"][-1]]
            draw = f'M {svg_point(start)} {svg_arc(start, end, arc["center"])}'
            layers.append(f'<g data-id="{arc["id"]}" data-boundary-kind="wall" data-segment-ids="{" ".join(segments)}">'
                          f'<path d="{draw}" fill="none" stroke="{wall_color}" stroke-width="{wall_width:g}" stroke-linecap="round"/></g>')
            continue
        wall = objects["walls"][ident]
        kind = wall.get("kind", "wall")
        group = wall.get("wall_group")
        members = groups[group] if group else [ident]
        if members[0] != ident:
            continue
        attributes = f'data-id="{ident}" data-boundary-kind="{kind}"'
        if group:
            endpoints = [p for member in members for p in walls[member]]
            ordered_points = sorted(endpoints, key=lambda p: dot(a, b, p))
            a, b = ordered_points[0], ordered_points[-1]
            attributes += f' data-wall-group="{group}" data-segment-ids="{" ".join(members)}"'
        layers.append(f'<g {attributes}>')
        if kind == "separator":
            layers.append(line(a, b, "#617986", mark_scale, 'stroke-dasharray="3 3"'))
        elif kind == "column_face":
            layers.append(line(a, b, "#754e87", 2.3 * mark_scale))
        else:
            if kind == "glass":
                w, color = 2 * mark_scale, "#007f9e"
            else:
                w, color = wall_width, wall_color
            cursor = a
            gaps = [sorted(pair, key=lambda p: dot(a, b, p)) for member in members for pair in by_host[member]]
            for start, end in sorted(gaps, key=lambda pair: dot(a, b, pair[0])):
                if distance(cursor, start) > EPS:
                    layers.append(line(cursor, start, color, w))
                cursor = end
            if distance(cursor, b) > EPS:
                layers.append(line(cursor, b, color, w))
        layers.append("</g>")
    layers.append('<g id="wall-junctions">')
    layers.extend(wall_junctions(walls, objects["walls"], coordinates, by_host, arc_chords.union(arc_starts),
                                 wall_width, wall_color))
    layers.append('</g>')
    layers.append('</g><g id="openings">')
    for ident, (a, b) in apertures.items():
        opening = objects["openings"][ident]
        kind = opening["kind"]
        host_kind = objects["walls"][opening["host"]].get("kind", "wall")
        color, width, dash = {
            "window": ("#136eba", 2.4, ""),
            "bay_window": ("#075f9b", 3, ""),
            "door": ("#a35b33", 1.7, 'stroke-dasharray="5 2"'),
            "opening": ("#695c88", 1.5, 'stroke-dasharray="2 3"'),
        }[kind]
        if kind == "door" and host_kind == "glass":
            color, width = "#007f9e", 2.3
        layers.append(line(a, b, color, width * mark_scale, f'data-id="{ident}" data-opening-kind="{kind}" data-host-kind="{host_kind}" {dash}'))
    layers.append('</g><g id="room-labels" text-anchor="middle" dominant-baseline="central" '
                  f'font-family="system-ui,sans-serif" font-size="{max(10, 11 * mark_scale):g}" font-weight="600" fill="#203542" '
                  'stroke="#fff" stroke-width="2" paint-order="stroke">')
    for ident, polygon in rooms.items():
        room = objects["rooms"][ident]
        x, y = room["label"] if "label" in room else label_point(polygon)
        layers.append(f'<text data-id="{ident}" x="{x:g}" y="{y:g}">{escape(room["name"])}</text>')
    layers.append("</g></g>")
    return "\n".join(layers)


def plan_viewbox(checked):
    _, walls, _, _ = checked
    x, y, width, height = wall_bounds(walls)
    span = max(width, height)
    pad = max(schematic_width(span) / 2 + 5, span * .045)
    return x - pad, y - pad, width + pad * 2, height + pad * 2


def standalone_svg(checked, scale, name):
    x, y, width, height = plan_viewbox(checked)
    suffix = "mm" if scale else ""
    ratio = scale["mm_per_px"] if scale else 1
    return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="{x:g} {y:g} {width:g} {height:g}" '
            f'width="{width * ratio:g}{suffix}" height="{height * ratio:g}{suffix}" role="img">\n'
            f'<title>Floor plan {escape(name)}</title>\n{draw_plan(checked)}\n</svg>\n')


def image_dimensions(data):
    if data.startswith(b"\x89PNG\r\n\x1a\n") and data[12:16] == b"IHDR" and len(data) >= 24:
        return "png", struct.unpack(">II", data[16:24])
    if data.startswith(b"\xff\xd8"):
        frame_markers = {0xC0, 0xC1, 0xC2, 0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
        cursor = 2
        while cursor + 4 <= len(data) and data[cursor] == 0xFF:
            cursor += 1
            while cursor < len(data) and data[cursor] == 0xFF:
                cursor += 1
            if cursor + 3 > len(data):
                break
            marker = data[cursor]
            cursor += 1
            length = int.from_bytes(data[cursor:cursor + 2], "big")
            if length < 2 or cursor + length > len(data) or marker in (0xDA, 0xD9):
                break
            if marker in frame_markers and length >= 7:
                height, width = struct.unpack(">HH", data[cursor + 3:cursor + 7])
                return "jpeg", (width, height)
            cursor += length
    raise ValueError("preview source must be a readable PNG or JPEG")


def preview(checked, size, image, level):
    width, height = size
    plan_box = " ".join(f"{coordinate:g}" for coordinate in plan_viewbox(checked))
    source = ""
    controls = ""
    if image is not None:
        content = image.read_bytes()
        fmt, dimensions = image_dimensions(content)
        require(dimensions == size, f"source image is {dimensions[0]}×{dimensions[1]}, expected {width}×{height}")
        uri = f"data:image/{fmt};base64,{b64encode(content).decode('ascii')}"
        source = f'<image id="source" width="{width}" height="{height}" href="{uri}" opacity="0"/>'
        controls = '<label>原图 <input id="sourceOpacity" type="range" min="0" max="100" value="0"></label>'
    boundary_kinds = {wall.get("kind") for wall in checked[0]["walls"].values()}
    material_legend = ""
    if "column_face" in boundary_kinds:
        material_legend += '<span><b style="--swatch:#754e87">━</b> 柱面</span>'
    if "glass" in boundary_kinds:
        material_legend += '<span><b style="--swatch:#007f9e">━ ┄</b> 玻璃 / 玻璃边界上的门</span>'
    if any(opening["kind"] == "bay_window" for opening in checked[0]["openings"].values()):
        material_legend += '<span><b style="--swatch:#075f9b">━</b> 飘窗外侧窗线</span>'
    return f'''<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>户型图预览 · {escape(level)}</title><style>
*{{box-sizing:border-box}} body{{margin:0;background:#f1f5f4;color:#203542;font:16px system-ui,sans-serif}}
main{{max-width:1100px;margin:auto;padding:20px}} header{{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}}
h1{{font-size:24px;margin:0}} label{{display:inline-flex;align-items:center;gap:8px;margin:4px 10px 4px 0}}
button{{font:inherit;color:inherit;background:#fff;border:1px solid #c5d5d3;border-radius:6px;padding:4px 10px;cursor:pointer}}
button[aria-pressed="true"]{{background:#205957;color:#fff;border-color:#205957}}
svg{{width:100%;height:min(75vh,800px);background:#fff;border:1px solid #d5e0df;border-radius:12px;display:block;margin-top:12px}}
.legend{{margin-top:12px;display:flex;gap:16px;flex-wrap:wrap;font-size:14px}} .legend b{{color:var(--swatch)}}
</style></head><body><main><header><h1>户型图预览</h1><div>
{controls}<label>矢量 <input id="vectorOpacity" type="range" min="0" max="100" value="100"></label>
<button id="planFrame" type="button" aria-pressed="true">户型</button>
<button id="fullFrame" type="button" aria-pressed="false">全图</button>
</div></header><svg id="plan" xmlns="http://www.w3.org/2000/svg" viewBox="{plan_box}" role="img" aria-label="户型原图与矢量叠加">
{source}
{draw_plan(checked, overlay=bool(source))}</svg>
<div class="legend"><span><b style="--swatch:#008279">━</b> 墙</span><span><b style="--swatch:#136eba">━</b> 窗</span><span><b style="--swatch:#a35b33">┄</b> 门</span><span><b style="--swatch:#695c88">┄</b> 通道</span>{material_legend}</div>
</main><script>
for (const name of ['source', 'vector']) {{
  const control = document.getElementById(name + 'Opacity');
  if (control) control.addEventListener('input', () => document.getElementById(name).setAttribute('opacity', control.value / 100));
}}
const frames = {{planFrame: '{plan_box}', fullFrame: '0 0 {width} {height}'}};
for (const [id, box] of Object.entries(frames)) {{
  document.getElementById(id).addEventListener('click', () => {{
    document.getElementById('plan').setAttribute('viewBox', box);
    for (const key of Object.keys(frames)) document.getElementById(key).setAttribute('aria-pressed', key === id);
  }});
}}
</script></body></html>'''


def index(checked):
    indexed = {}
    for level, (objects, walls, apertures, rooms) in checked.items():
        for kind in KINDS:
            for ident, value in objects[kind].items():
                geometry = {"walls": walls, "openings": apertures, "rooms": rooms}.get(kind, {})
                coords = geometry.get(ident)
                if kind == "columns":
                    coords = [objects["nodes"][n]["xy"] for n in value["boundary"]]
                if kind == "arcs":
                    coords = [objects["nodes"][n]["xy"] for n in value["nodes"]]
                if kind == "openings":
                    coords = sorted(tuple(round(v, 7) for v in endpoint) for endpoint in coords)
                indexed[f"{level}:{ident}"] = (kind, value, coords)
    return indexed


def diff(before, after, protected):
    original, _, checked_before = load(before)
    revised, _, checked_after = load(after)
    first, second = index(checked_before), index(checked_after)
    changes = {"added": sorted(second.keys() - first.keys()), "removed": sorted(first.keys() - second.keys()),
               "changed": sorted(key for key in first.keys() & second.keys() if first[key] != second[key]),
               "levels_added": sorted(checked_after.keys() - checked_before.keys()),
               "levels_removed": sorted(checked_before.keys() - checked_after.keys()),
               "metadata_changed": sorted(key for key in ("image", "scale", "notes") if original.get(key) != revised.get(key))}
    for ident in protected:
        candidates = [key for key in first if key == ident or key.split(":", 1)[1] == ident]
        require(len(candidates) == 1, f"protected ID {ident} is missing or ambiguous in the original")
        key = candidates[0]
        require(key in second and first[key] == second[key], f"protected object {key} changed or was removed")
    return changes


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    commands = cli.add_subparsers(dest="command", required=True)
    check = commands.add_parser("validate")
    check.add_argument("plan", type=Path)
    render = commands.add_parser("render")
    render.add_argument("plan", type=Path)
    render.add_argument("--level")
    render.add_argument("--svg", type=Path, required=True)
    render.add_argument("--preview", type=Path)
    render.add_argument("--image", type=Path)
    compare = commands.add_parser("diff")
    compare.add_argument("before", type=Path)
    compare.add_argument("after", type=Path)
    compare.add_argument("--keep", action="append", default=[])
    args = cli.parse_args()
    try:
        if args.command == "diff":
            print(json.dumps(diff(args.before, args.after, args.keep), ensure_ascii=False, indent=2))
            return 0
        plan, size, levels = load(args.plan)
        if args.command == "validate":
            for ident, data in levels.items():
                print(f"{ident}: " + ", ".join(f"{len(group)} {kind}" for kind, group in data[0].items()))
            return 0
        require(not args.image or args.preview, "--image requires --preview")
        require(args.level or len(levels) == 1, "choose the level to render using --level")
        level = args.level or next(iter(levels))
        require(level in levels, f"unknown level: {level}")
        paths = [path.resolve() for path in (args.plan, args.image, args.svg, args.preview) if path]
        require(len(paths) == len(set(paths)), "input and output file paths must be distinct")
        html = preview(levels[level], size, args.image, level) if args.preview else None
        args.svg.write_text(standalone_svg(levels[level], plan.get("scale"), level), encoding="utf-8")
        if html is not None:
            args.preview.write_text(html, encoding="utf-8")
        return 0
    except (OSError, ValueError, OverflowError) as error:
        print(f"Floor plan error: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
