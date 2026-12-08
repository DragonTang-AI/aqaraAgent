"""Validate the shared floor-plan graph and compute derived coordinates."""

from collections import Counter, defaultdict
from itertools import combinations
from math import hypot, isfinite
import re

EPS = 1e-6
IDENTIFIER = re.compile(r"[A-Za-z0-9][A-Za-z0-9_-]*\Z")
KINDS = ("nodes", "walls", "openings", "rooms", "columns", "arcs")
BOUNDARY_KINDS = ("wall", "glass", "column_face", "separator")
OPENING_HOST_KINDS = ("wall", "glass")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return type(value) in (float, int) and isfinite(value)


def point(value, label, size):
    require(isinstance(value, list) and len(value) == 2, f"{label}: expected [x,y]")
    require(all(number(v) and 0 <= v <= bound for v, bound in zip(value, size)), f"{label}: invalid or out of bounds")
    return tuple(value)


def lookup(items, label):
    require(isinstance(items, list), f"{label}: expected a list")
    result = {}
    for item in items:
        ident = item.get("id") if isinstance(item, dict) else None
        require(isinstance(ident, str) and IDENTIFIER.fullmatch(ident), f"{label}: invalid ID {ident!r}")
        require(ident not in result, f"{label}: duplicate ID {ident}")
        result[ident] = item
    return result


def cross(a, b, p):
    return (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0])


def dot(a, b, p):
    return (b[0] - a[0]) * (p[0] - a[0]) + (b[1] - a[1]) * (p[1] - a[1])


def distance(a, b):
    return hypot(b[0] - a[0], b[1] - a[1])


def on_segment(a, b, p):
    length = distance(a, b)
    along = dot(a, b, p) / length
    return abs(cross(a, b, p)) / length <= EPS and -EPS <= along <= length + EPS


def intersects(a, b, c, d):
    if any(on_segment(u, v, p) for u, v, p in ((a, b, c), (a, b, d), (c, d, a), (c, d, b))):
        return True
    return cross(a, b, c) * cross(a, b, d) < 0 and cross(c, d, a) * cross(c, d, b) < 0


def cycle(points):
    return zip(points, points[1:] + points[:1])


def signed_area(points):
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in cycle(points)) / 2


def inside(point, polygon):
    x, y = point
    hits = 0
    for a, b in cycle(polygon):
        if on_segment(a, b, point):
            return False
        if (a[1] > y) != (b[1] > y):
            crossing = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1])
            hits += crossing > x
    return hits % 2 == 1


def interior_probes(polygon):
    sign = 1 if signed_area(polygon) > 0 else -1
    for a, b in cycle(polygon):
        length = distance(a, b)
        shift = min(length * 0.1, 0.001) * sign / length
        yield ((a[0] + b[0]) / 2 - (b[1] - a[1]) * shift, (a[1] + b[1]) / 2 + (b[0] - a[0]) * shift)


def opening_endpoints(opening, a, b):
    length = distance(a, b)
    half = opening["width"] / (2 * length)
    x, y = opening["center"]
    dx, dy = (b[0] - a[0]) * half, (b[1] - a[1]) * half
    return (x - dx, y - dy), (x + dx, y + dy)


def boundary_polygon(boundary, nodes, edges, ident):
    require(isinstance(boundary, list) and len(boundary) >= 3, f"{ident}: expected at least three boundary nodes")
    require(all(isinstance(n, str) and n in nodes for n in boundary), f"{ident}: unknown boundary node")
    require(len(boundary) == len(set(boundary)), f"{ident}: repeated boundary node")
    for ab in cycle(boundary):
        require(frozenset(ab) in edges, f"{ident}: no boundary edge between {ab[0]} and {ab[1]}")
    polygon = [nodes[n] for n in boundary]
    require(abs(signed_area(polygon)) > EPS, f"{ident}: degenerate boundary")
    return polygon


def arc_parameters(start, end, center):
    rx = max(abs(start[0] - center[0]), abs(end[0] - center[0]))
    ry = max(abs(start[1] - center[1]), abs(end[1] - center[1]))
    return rx, ry, int(cross(center, start, end) > 0)


def check_arcs(objects, nodes, edges, size):
    arc_edges = set()
    degrees = Counter(node for edge in edges for node in edge)
    hosts = {opening.get("host") for opening in objects["openings"].values() if isinstance(opening.get("host"), str)}
    for ident, arc in objects["arcs"].items():
        chain = arc.get("nodes")
        require(isinstance(chain, list) and len(chain) >= 3, f"{ident}: expected a chain of at least three nodes")
        require(all(isinstance(n, str) and n in nodes for n in chain), f"{ident}: unknown arc node")
        require(len(chain) == len(set(chain)), f"{ident}: repeated arc node")
        require(all(degrees[n] == 2 for n in chain[1:-1]), f"{ident}: a junction cannot sit inside the arc")
        center = point(arc.get("center"), ident, size)
        start, end = nodes[chain[0]], nodes[chain[-1]]
        a = start[0] == center[0] and end[1] == center[1]
        b = start[1] == center[1] and end[0] == center[0]
        rx, ry, _ = arc_parameters(start, end, center)
        require((a or b) and min(rx, ry) > EPS, f"{ident}: endpoints must define a quarter ellipse")
        last_progress = 0
        axis = 0 if a else 1
        for node in chain[1:-1]:
            p = nodes[node]
            progress = (p[axis] - start[axis]) / (end[axis] - start[axis])
            inside_box = all(min(u, v) <= w <= max(u, v) for u, v, w in zip(start, end, p))
            radial_error = abs(hypot((p[0] - center[0]) / rx, (p[1] - center[1]) / ry) - 1)
            require(inside_box and last_progress < progress < 1 and radial_error <= 0.08,
                    f"{ident}: chord nodes must follow the arc in order")
            last_progress = progress
        for p, q in zip(chain, chain[1:]):
            wall_id = edges.get(frozenset((p, q)))
            require(wall_id is not None, f"{ident}: arc chord needs an existing wall span")
            wall = objects["walls"][wall_id]
            require(wall.get("kind", "wall") == "wall" and "wall_group" not in wall,
                    f"{ident}: arc chords must be ungrouped solid walls")
            require(wall_id not in arc_edges and wall_id not in hosts, f"{ident}: arc chord is already claimed or hosts an opening")
            arc_edges.add(wall_id)


def check_level(level, size):
    objects = {kind: lookup(level.get(kind, [] if kind in ("columns", "arcs") else None), kind) for kind in KINDS}
    identifiers = [ident for group in objects.values() for ident in group]
    require(len(identifiers) == len(set(identifiers)), "an ID is reused across object types")
    nodes = {ident: point(node.get("xy"), ident, size) for ident, node in objects["nodes"].items()}
    require(len(set(nodes.values())) == len(nodes), "coincident nodes must share one ID")

    edges = {}
    walls = {}
    groups = defaultdict(list)
    for ident, wall in objects["walls"].items():
        endpoints = wall.get("nodes")
        require(isinstance(endpoints, list) and len(endpoints) == 2, f"{ident}: expected two node IDs")
        require(all(isinstance(n, str) and n in nodes for n in endpoints), f"{ident}: unknown node")
        a, b = map(nodes.__getitem__, endpoints)
        require(distance(a, b) > EPS, f"{ident}: zero-length wall")
        edge = frozenset(endpoints)
        require(edge not in edges, f"{ident}: duplicate wall span")
        edges[edge] = ident
        walls[ident] = a, b
        kind, width = wall.get("kind", "wall"), wall.get("thickness")
        require(kind in BOUNDARY_KINDS, f"{ident}: unknown boundary kind")
        if "thickness" in wall:
            require(number(width), f"{ident}: invalid thickness")
            if kind == "wall":
                require(width > 0, f"{ident}: recorded solid wall thickness must be positive")
            elif kind == "glass":
                require(width >= 0, f"{ident}: invalid glass thickness")
            else:
                require(width == 0, f"{ident}: a face or separator requires zero thickness")
        if "wall_group" in wall:
            group = wall["wall_group"]
            require(kind == "wall" and isinstance(group, str) and IDENTIFIER.fullmatch(group),
                    f"{ident}: wall_group requires a solid wall and a valid ID")
            groups[group].append(ident)
    require(walls, "at least one wall is required")

    for (first, (a, b)), (second, (c, d)) in combinations(walls.items(), 2):
        shared = {a, b} & {c, d}
        if shared:
            origin = shared.pop()
            p = b if a == origin else a
            q = d if c == origin else c
            require(abs(cross(origin, p, q)) / distance(origin, p) > EPS or dot(origin, p, q) <= 0,
                    f"{first}, {second}: overlapping wall spans")
        else:
            require(not intersects(a, b, c, d), f"{first}, {second}: crossing or unsplit junction")

    for group, members in groups.items():
        first = members[0]
        a, b = walls[first]
        length = distance(a, b)
        recorded_thicknesses = {objects["walls"][ident]["thickness"] for ident in members
                                if "thickness" in objects["walls"][ident]}
        require(len(recorded_thicknesses) <= 1, f"{group}: inconsistent wall-group thickness")
        intervals = []
        for ident in members:
            p, q = walls[ident]
            require(max(abs(cross(a, b, endpoint)) / length for endpoint in (p, q)) <= EPS,
                    f"{group}: wall-group members must be collinear")
            intervals.append(sorted(dot(a, b, endpoint) / length for endpoint in (p, q)))
        ordered = sorted(intervals)
        for (_, right), (left, _) in zip(ordered, ordered[1:]):
            require(abs(left - right) <= EPS, f"{group}: wall-group members must be contiguous")

    by_host = defaultdict(list)
    apertures = {}
    for ident, opening in objects["openings"].items():
        host, width = opening.get("host"), opening.get("width")
        require(isinstance(host, str) and host in walls, f"{ident}: unknown host wall")
        require(objects["walls"][host].get("kind", "wall") in OPENING_HOST_KINDS,
                f"{ident}: an opening requires a solid wall or glass host")
        require(opening.get("kind") in ("door", "window", "bay_window", "opening"), f"{ident}: unknown opening kind")
        require(number(width) and width > EPS, f"{ident}: invalid opening width")
        a, b = walls[host]
        center = point(opening.get("center"), ident, size)
        require(on_segment(a, b, center), f"{ident}: center is off its host wall {host}")
        left, right = opening_endpoints(opening, a, b)
        require(on_segment(a, b, left) and on_segment(a, b, right), f"{ident}: span extends beyond {host}")
        by_host[host].append((dot(a, b, left), dot(a, b, right), ident))
        apertures[ident] = left, right
    for host, spans in by_host.items():
        ordered = sorted(spans)
        for (_, right, first), (left, _, second) in zip(ordered, ordered[1:]):
            require(right - left <= EPS * distance(*walls[host]), f"{first}, {second}: overlapping openings on {host}")

    check_arcs(objects, nodes, edges, size)
    rooms = {}
    for ident, room in objects["rooms"].items():
        name = room.get("name")
        require(isinstance(name, str) and name.strip(), f"{ident}: missing room name")
        polygon = boundary_polygon(room.get("boundary"), nodes, edges, ident)
        if "label" in room:
            require(inside(point(room["label"], ident, size), polygon), f"{ident}: label is outside its room")
        rooms[ident] = polygon
    for (first, a), (second, b) in combinations(rooms.items(), 2):
        require(not any(inside(p, b) for p in interior_probes(a)) and not any(inside(p, a) for p in interior_probes(b)),
                f"{first}, {second}: overlapping room interiors")
    for ident, column in objects["columns"].items():
        boundary_polygon(column.get("boundary"), nodes, edges, ident)
    return objects, walls, apertures, rooms


def validate(plan):
    require(isinstance(plan, dict) and plan.get("schema") == "floorplan-vector/1", "expected schema floorplan-vector/1")
    image = plan.get("image")
    require(isinstance(image, dict), "missing image dimensions")
    size = image.get("width"), image.get("height")
    require(all(type(v) is int and v > 0 for v in size), "image width and height must be positive integers")
    if "scale" in plan:
        scale = plan["scale"]
        require(isinstance(scale, dict), "invalid scale")
        ratio, source = scale.get("mm_per_px"), scale.get("source")
        require(number(ratio) and ratio > 0 and isinstance(source, str) and source.strip(), "scale requires mm_per_px and a source")
    require(isinstance(plan.get("notes", []), list) and all(isinstance(s, str) for s in plan.get("notes", [])), "notes must be text entries")
    levels = lookup(plan.get("levels"), "levels")
    require(levels, "at least one level is required")
    result = {}
    for ident, level in levels.items():
        try:
            result[ident] = check_level(level, size)
        except ValueError as error:
            raise ValueError(f"{ident}: {error}") from error
    return size, result
