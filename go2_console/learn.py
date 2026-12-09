"""Classroom demos for costmaps and classic global / local planners.

The four basic pages keep using grid.plan (A*) and grid.follow.
This module is only for the advanced page.
"""

from __future__ import annotations

import heapq
import io
import math
import random
import time
from array import array

from .grid import (
    Grid,
    _simplify,
    cell_blocked,
    cell_to_world,
    follow,
    in_bounds,
    inflate,
    nearest_free,
    stamp_keepouts,
    world_to_cell,
)

GLOBAL_PLANNERS = ("dijkstra", "astar", "rrt", "rrtstar")
LOCAL_PLANNERS = ("none", "dwa", "mppi", "avoid")

# A preview may spend a couple of seconds. The 10 Hz loop only calls this
# when the path is missing or blocked, and it stops at the shorter limit.


# Top-down footprints. Person: shoulder width × chest depth. Pair: two of those
# side by side. Box: a common large carton, 60 cm × 40 cm.
OBSTACLE_SHAPES = {
    "person": {"label": "一个人", "w": 0.50, "h": 0.28},
    "pair": {"label": "并排两个人", "w": 1.05, "h": 0.30},
    "box": {"label": "大纸箱 60×40 cm", "w": 0.60, "h": 0.40},
    "dot": {"label": "小圆点", "w": 0.36, "h": 0.36},
}


def stamp_circles(grid: Grid, circles: list[dict]) -> None:
    if not circles:
        return
    for circle in circles:
        cx, cy = float(circle["x"]), float(circle["y"])
        if "w" in circle and "h" in circle:
            half_w = max(0.05, float(circle["w"]) * 0.5)
            half_h = max(0.05, float(circle["h"]) * 0.5)
            yaw = float(circle.get("yaw") or 0.0)
            cosine, sine = math.cos(yaw), math.sin(yaw)
            reach = int(math.ceil(math.hypot(half_w, half_h) / grid.resolution)) + 1
            col, row = world_to_cell(grid, cx, cy)
            for rr in range(row - reach, row + reach + 1):
                for cc in range(col - reach, col + reach + 1):
                    if not in_bounds(grid, cc, rr):
                        continue
                    x, y = cell_to_world(grid, cc, rr)
                    dx, dy = x - cx, y - cy
                    local_x = cosine * dx + sine * dy
                    local_y = -sine * dx + cosine * dy
                    if abs(local_x) <= half_w and abs(local_y) <= half_h:
                        grid.data[rr * grid.width + cc] = 100
            continue
        radius = max(0.05, float(circle.get("r", 0.3)))
        reach = int(math.ceil(radius / grid.resolution)) + 1
        col, row = world_to_cell(grid, cx, cy)
        r2 = radius * radius
        for rr in range(row - reach, row + reach + 1):
            for cc in range(col - reach, col + reach + 1):
                if not in_bounds(grid, cc, rr):
                    continue
                x, y = cell_to_world(grid, cc, rr)
                if (x - cx) ** 2 + (y - cy) ** 2 <= r2:
                    grid.data[rr * grid.width + cc] = 100


def stamp_grown(base: Grid, obstacles: list[dict], radius_m: float) -> Grid:
    """Copy an already thickened map and stamp obstacles grown by the body radius."""
    work = base.copy()
    grown = []
    for item in obstacles:
        copy = dict(item)
        if "w" in copy and "h" in copy:
            copy["w"] = float(copy["w"]) + 2 * radius_m
            copy["h"] = float(copy["h"]) + 2 * radius_m
        else:
            copy["r"] = float(copy.get("r", 0.3)) + radius_m
        grown.append(copy)
    stamp_circles(work, grown)
    return work


def prepare_cost(
    grid: Grid,
    circles: list[dict],
    keepouts: list[list[tuple[float, float]]],
    radius_m: float,
) -> Grid:
    """Copy the occupancy grid, stamp lesson obstacles, thicken walls, then keepouts."""
    work = grid.copy()
    stamp_circles(work, circles)
    work = inflate(work, radius_m)
    stamp_keepouts(work, keepouts)
    return work


def segment_free(grid: Grid, a: tuple[float, float], b: tuple[float, float]) -> bool:
    dist = math.hypot(b[0] - a[0], b[1] - a[1])
    steps = max(1, int(dist / max(grid.resolution, 1e-3)))
    for i in range(steps + 1):
        t = i / steps
        x = a[0] + t * (b[0] - a[0])
        y = a[1] + t * (b[1] - a[1])
        if cell_blocked(grid, *world_to_cell(grid, x, y)):
            return False
    return True


def path_blocked(grid: Grid, path: list[tuple[float, float]]) -> bool:
    if not path:
        return True
    if cell_blocked(grid, *world_to_cell(grid, path[0][0], path[0][1])):
        return True
    for left, right in zip(path, path[1:]):
        if not segment_free(grid, left, right):
            return True
    return False


def _snap(grid: Grid, x: float, y: float, reach: float) -> tuple[int, int] | None:
    if not cell_blocked(grid, *world_to_cell(grid, x, y)):
        return world_to_cell(grid, x, y)
    snapped = nearest_free(grid, x, y, reach)
    if snapped is None:
        return None
    return world_to_cell(grid, snapped[0], snapped[1])


def _search_grid(
    grid: Grid,
    start: tuple[float, float],
    goal: tuple[float, float],
    heuristic: bool,
    record: bool,
) -> dict:
    sc = _snap(grid, start[0], start[1], 0.6)
    gc = _snap(grid, goal[0], goal[1], 0.8)
    if sc is None or gc is None:
        return {"path": None, "frames": [], "expanded": 0}
    sc_c, sc_r = sc
    gc_c, gc_r = gc
    w = grid.width
    start_i = sc_r * w + sc_c
    goal_i = gc_r * w + gc_c
    if start_i == goal_i:
        pt = cell_to_world(grid, gc_c, gc_r)
        return {"path": [pt], "frames": [], "expanded": 1}

    open_heap = [(0.0, start_i)]
    came: dict[int, int] = {}
    cost = {start_i: 0.0}
    seen: set[int] = set()
    expanded: list[list[int]] = []
    found = False
    while open_heap:
        _, cur = heapq.heappop(open_heap)
        if cur in seen:
            continue
        seen.add(cur)
        if record:
            expanded.append([cur % w, cur // w])
        if cur == goal_i:
            found = True
            break
        col, row = cur % w, cur // w
        for dc, dr, step in (
            (1, 0, 1.0),
            (-1, 0, 1.0),
            (0, 1, 1.0),
            (0, -1, 1.0),
            (1, 1, 1.414),
            (1, -1, 1.414),
            (-1, 1, 1.414),
            (-1, -1, 1.414),
        ):
            nc, nr = col + dc, row + dr
            if cell_blocked(grid, nc, nr):
                continue
            if dc and dr and (cell_blocked(grid, col + dc, row) or cell_blocked(grid, col, row + dr)):
                continue
            nxt = nr * w + nc
            ncost = cost[cur] + step
            if ncost < cost.get(nxt, 1e18):
                cost[nxt] = ncost
                came[nxt] = cur
                heur = math.hypot(nc - gc_c, nr - gc_r) if heuristic else 0.0
                heapq.heappush(open_heap, (ncost + heur, nxt))
    frames = _wave_frames(expanded) if record else []
    if not found:
        return {"path": None, "frames": frames, "expanded": len(expanded)}
    cells = [goal_i]
    while cells[-1] != start_i:
        cells.append(came[cells[-1]])
    cells.reverse()
    pts = [cell_to_world(grid, i % w, i // w) for i in cells]
    return {"path": _simplify(pts, grid=grid), "frames": frames, "expanded": len(expanded)}


def _wave_frames(expanded: list[list[int]]) -> list[dict]:
    if not expanded:
        return []
    buckets = 56
    step = max(1, math.ceil(len(expanded) / buckets))
    # Keep the picture readable if the search is huge.
    if step > 1 and len(expanded) > 8000:
        trimmed = expanded[:: max(1, len(expanded) // 8000)]
        step = max(1, math.ceil(len(trimmed) / buckets))
        expanded = trimmed
    frames = []
    for i in range(0, len(expanded), step):
        frames.append({"t": "wave", "cells": expanded[i : i + step]})
    return frames


def _free_points(grid: Grid) -> list[tuple[float, float]]:
    """Free cells to sample. Large maps keep every second or third cell."""
    stride = 1
    area = grid.width * grid.height
    if area > 250_000:
        stride = 2
    if area > 700_000:
        stride = 3
    points = []
    data = grid.data
    width = grid.width
    for row in range(0, grid.height, stride):
        base = row * width
        for col in range(0, width, stride):
            if data[base + col] == 0:
                points.append(cell_to_world(grid, col, row))
    return points


class _Near:
    """Bucket index so nearest-neighbor stays usable after thousands of nodes."""

    def __init__(self, cell: float) -> None:
        self.cell = cell
        self.bins: dict[tuple[int, int], list[int]] = {}

    def add(self, index: int, x: float, y: float) -> None:
        key = (math.floor(x / self.cell), math.floor(y / self.cell))
        self.bins.setdefault(key, []).append(index)

    def nearest(self, nodes: list[tuple[float, float]], x: float, y: float) -> int:
        best = 0
        best_d = 1e18
        for index, node in enumerate(nodes):
            dist = (node[0] - x) ** 2 + (node[1] - y) ** 2
            if dist < best_d:
                best_d = dist
                best = index
        return best

    def within(self, nodes: list[tuple[float, float]], x: float, y: float, radius: float, limit: int) -> list[int]:
        span = int(math.ceil(radius / self.cell))
        cx = math.floor(x / self.cell)
        cy = math.floor(y / self.cell)
        limit_sq = radius * radius
        found: list[tuple[float, int]] = []
        for ix in range(cx - span, cx + span + 1):
            for iy in range(cy - span, cy + span + 1):
                for index in self.bins.get((ix, iy), ()):
                    node = nodes[index]
                    dist = (node[0] - x) ** 2 + (node[1] - y) ** 2
                    if dist <= limit_sq:
                        found.append((dist, index))
        found.sort()
        return [index for _, index in found[:limit]]


def _steer(a: tuple[float, float], b: tuple[float, float], step: float) -> tuple[float, float]:
    dist = math.hypot(b[0] - a[0], b[1] - a[1])
    if dist <= step or dist < 1e-6:
        return b
    t = step / dist
    return (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]))


def _shift_cost(cost: list[float], children: list[list[int]], index: int, new_cost: float) -> None:
    delta = new_cost - cost[index]
    cost[index] = new_cost
    stack = list(children[index])
    while stack:
        child = stack.pop()
        cost[child] += delta
        stack.extend(children[child])


def _chain(nodes: list[tuple[float, float]], parent: list[int], index: int) -> list[tuple[float, float]]:
    chain = []
    guard = 0
    while index >= 0 and guard <= len(nodes):
        chain.append(nodes[index])
        index = parent[index]
        guard += 1
    chain.reverse()
    return chain


def _search_rrt(
    grid: Grid,
    start: tuple[float, float],
    goal: tuple[float, float],
    star: bool,
    record: bool,
    rng: random.Random,
) -> dict:
    sc = _snap(grid, start[0], start[1], 0.6)
    gc = _snap(grid, goal[0], goal[1], 0.8)
    if sc is None or gc is None:
        return {"path": None, "frames": [], "expanded": 0, "nodes": 0}
    origin = cell_to_world(grid, sc[0], sc[1])
    target = cell_to_world(grid, gc[0], gc[1])
    if segment_free(grid, origin, target):
        return {
            "path": _simplify([origin, target], 0.06),
            "frames": [],
            "expanded": 0,
            "nodes": 2,
        }
    free = _free_points(grid)
    if not free:
        return {"path": None, "frames": [], "expanded": 0, "nodes": 0}
    span = max(math.hypot(target[0] - origin[0], target[1] - origin[1]), grid.resolution * 8)
    step = max(grid.resolution * 6, min(1.6, max(0.45, span / 26)))
    reach = max(step * 2.2, 1.0)
    hops = max(4.0, span / step)
    budget = 4000 if star else 7000
    deadline = time.monotonic() + (2.8 if record else 2.2)
    frames: list[dict] = []

    def blank(point: tuple[float, float]) -> dict:
        return {
            "nodes": [point],
            "parent": [-1],
            "cost": [0.0],
            "children": [[]],
            "index": _Near(step),
        }

    start_tree = blank(origin)
    goal_tree = blank(target)
    start_tree["index"].add(0, origin[0], origin[1])
    goal_tree["index"].add(0, target[0], target[1])
    trees = (start_tree, goal_tree)
    linked: tuple[int, int] | None = None
    found_at = -1

    def extend(tree: dict, sample: tuple[float, float], allow_star: bool) -> int | None:
        nodes = tree["nodes"]
        parent = tree["parent"]
        cost = tree["cost"]
        children = tree["children"]
        near_i = tree["index"].nearest(nodes, sample[0], sample[1])
        cursor_i = near_i
        cursor = nodes[near_i]
        added = 0
        heading = None
        for _ in range(22):
            if heading is None:
                nxt = _steer(cursor, sample, step)
            else:
                nxt = (cursor[0] + math.cos(heading) * step, cursor[1] + math.sin(heading) * step)
            if math.hypot(nxt[0] - cursor[0], nxt[1] - cursor[1]) < 1e-4:
                break
            blocked = cell_blocked(grid, *world_to_cell(grid, nxt[0], nxt[1])) or not segment_free(grid, cursor, nxt)
            if blocked:
                if heading is not None or added:
                    break
                base = math.atan2(sample[1] - cursor[1], sample[0] - cursor[0])
                slid = False
                for delta in (0.7, -0.7, 1.4, -1.4, 2.1, -2.1):
                    ang = base + delta
                    alt = (cursor[0] + math.cos(ang) * step, cursor[1] + math.sin(ang) * step)
                    if cell_blocked(grid, *world_to_cell(grid, alt[0], alt[1])) or not segment_free(grid, cursor, alt):
                        continue
                    heading = ang
                    nxt = alt
                    slid = True
                    break
                if not slid:
                    break
            extra = math.hypot(nxt[0] - cursor[0], nxt[1] - cursor[1])
            nodes.append(nxt)
            parent.append(cursor_i)
            cost.append(cost[cursor_i] + extra)
            children.append([])
            children[cursor_i].append(len(nodes) - 1)
            tree["index"].add(len(nodes) - 1, nxt[0], nxt[1])
            cursor_i = len(nodes) - 1
            cursor = nxt
            added += 1
            if heading is None and math.hypot(sample[0] - nxt[0], sample[1] - nxt[1]) <= step * 0.55:
                break
        if added == 0:
            return None
        rewires: list[list[list[float]]] = []
        if allow_star:
            new_i = cursor_i
            new = nodes[new_i]
            ancestors: set[int] = set()
            walk = new_i
            guard = 0
            while walk >= 0 and guard <= len(nodes):
                ancestors.add(walk)
                walk = parent[walk]
                guard += 1
            near = tree["index"].within(nodes, new[0], new[1], reach, 10)
            best = parent[new_i]
            best_cost = cost[new_i]
            for candidate in near:
                if candidate in ancestors:
                    continue
                extra = math.hypot(nodes[candidate][0] - new[0], nodes[candidate][1] - new[1])
                if cost[candidate] + extra + 1e-6 < best_cost and segment_free(grid, nodes[candidate], new):
                    best = candidate
                    best_cost = cost[candidate] + extra
            if best != parent[new_i]:
                old = parent[new_i]
                children[old].remove(new_i)
                parent[new_i] = best
                children[best].append(new_i)
                _shift_cost(cost, children, new_i, best_cost)
            for candidate in near:
                if candidate in ancestors:
                    continue
                extra = math.hypot(nodes[candidate][0] - new[0], nodes[candidate][1] - new[1])
                offer = cost[new_i] + extra
                if offer + 1e-6 < cost[candidate] and segment_free(grid, new, nodes[candidate]):
                    old = parent[candidate]
                    if old >= 0:
                        children[old].remove(candidate)
                    parent[candidate] = new_i
                    children[new_i].append(candidate)
                    _shift_cost(cost, children, candidate, offer)
                    if len(rewires) < 4:
                        rewires.append([[new[0], new[1]], [nodes[candidate][0], nodes[candidate][1]]])
        if record and len(frames) < 360:
            frames.append(
                {
                    "t": "sample",
                    "x": sample[0],
                    "y": sample[1],
                    "ok": True,
                    "edge": [[nodes[near_i][0], nodes[near_i][1]], [nodes[cursor_i][0], nodes[cursor_i][1]]],
                    "rewires": rewires,
                }
            )
        return cursor_i

    for sample_i in range(budget):
        if sample_i % 30 == 0 and time.monotonic() > deadline:
            break
        grow = trees[sample_i % 2]
        other = trees[(sample_i + 1) % 2]
        sample = free[rng.randrange(len(free))]
        tip = extend(grow, sample, star and grow is start_tree)
        if tip is None:
            if record and len(frames) < 360:
                frames.append({"t": "sample", "x": sample[0], "y": sample[1], "ok": False, "edge": None, "rewires": []})
            continue
        other_tip = extend(other, grow["nodes"][tip], star and other is start_tree)
        if other_tip is None:
            continue
        a = grow["nodes"][tip]
        b = other["nodes"][other_tip]
        if math.hypot(a[0] - b[0], a[1] - b[1]) <= max(step * 5.0, 6.0) and segment_free(grid, a, b):
            if grow is start_tree:
                linked = (tip, other_tip)
            else:
                linked = (other_tip, tip)
            found_at = sample_i
            if not star:
                break
        if linked is not None and star and sample_i > found_at + 40:
            break
    path = None
    if linked is not None:
        left = _chain(start_tree["nodes"], start_tree["parent"], linked[0])
        right = _chain(goal_tree["nodes"], goal_tree["parent"], linked[1])
        right.reverse()
        path = _simplify(left + right, 0.06, grid)
    total = len(start_tree["nodes"]) + len(goal_tree["nodes"])
    return {"path": path, "frames": frames if record else [], "expanded": len(frames), "nodes": total}


def plan_global(
    kind: str,
    grid: Grid,
    start: tuple[float, float],
    goal: tuple[float, float],
    record: bool = False,
    rng: random.Random | None = None,
) -> dict:
    if kind not in GLOBAL_PLANNERS:
        kind = "astar"
    if kind == "dijkstra":
        return _search_grid(grid, start, goal, heuristic=False, record=record)
    if kind == "astar":
        return _search_grid(grid, start, goal, heuristic=True, record=record)
    rng = rng or random.Random()
    return _search_rrt(grid, start, goal, star=(kind == "rrtstar"), record=record, rng=rng)


def _roll(x: float, y: float, yaw: float, v: float, w: float, dt: float, n: int) -> list[list[float]]:
    pts = [[x, y]]
    for _ in range(n):
        x += v * math.cos(yaw) * dt
        y += v * math.sin(yaw) * dt
        yaw += w * dt
        pts.append([x, y])
    return pts


def _hits(grid: Grid, pts: list[list[float]], reach: float | None = None) -> bool:
    """True if the arc enters a blocked cell. reach limits the check to the near part."""
    if not pts:
        return False
    acc = 0.0
    prev = pts[0]
    for x, y in pts:
        acc += math.hypot(x - prev[0], y - prev[1])
        prev = [x, y]
        if reach is not None and acc > reach:
            break
        if cell_blocked(grid, *world_to_cell(grid, x, y)):
            return True
    return False


def _clearance_bonus(grid: Grid, pts: list[list[float]]) -> float:
    score = 0.0
    for x, y in pts[1:]:
        col, row = world_to_cell(grid, x, y)
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (-1, -1)):
            if cell_blocked(grid, col + dc, row + dr):
                score -= 0.35
    return score


def local_command(
    kind: str,
    pose: tuple[float, float, float],
    path: list[tuple[float, float]],
    grid: Grid,
    speed: float,
    rng: random.Random | None = None,
    tune: dict | None = None,
) -> dict:
    """One control cycle. vx, wz are what the 10 Hz loop would send."""
    if kind not in LOCAL_PLANNERS:
        kind = "none"
    knobs = clamp_tune(tune)
    # Only plain path following uses the wall to shorten the corner aim.
    # DWA, MPPI and avoid still take over when that aim would hit.
    arrived_cmd = follow(pose, path, speed, grid if kind == "none" else None)
    if arrived_cmd[2] or kind == "none":
        return _follow_pack(pose, grid, speed, arrived_cmd)
    if kind == "dwa":
        preview = _dwa(pose, path, grid, speed, arrived_cmd, knobs)
    elif kind == "mppi":
        preview = _mppi(pose, path, grid, speed, arrived_cmd, rng or random.Random(), knobs)
    else:
        preview = _avoid(pose, path, grid, speed, arrived_cmd, knobs)
    # Follow the bend when that arc itself stays in free cells. A clear path
    # polyline can still have a cutting chord; then the local planner has to steer.
    if not path_ahead_blocked(grid, pose, path, knobs["horizon"]):
        held = _follow_pack(pose, grid, speed, arrived_cmd)
        if held["clear"]:
            held["rollouts"] = preview.get("rollouts") or held["rollouts"]
            return held
    return preview


def _follow_pack(pose, grid, speed, arrived_cmd) -> dict:
    vx, wz, arrived = arrived_cmd
    if arrived:
        look = [[pose[0], pose[1]]]
    else:
        dt, n = _span(vx if abs(vx) > 0.05 else speed, 1.2)
        look = _roll(pose[0], pose[1], pose[2], max(vx, 0.0), wz, dt, n)
    return {
        "vx": vx,
        "wz": wz,
        "arrived": arrived,
        "rollouts": [],
        "chosen": [],
        "clear": not _hits(grid, look),
    }


def clamp_tune(raw: dict | None) -> dict:
    """Knobs for the three local planners. Out-of-range values are pulled back in."""
    src = raw or {}

    def num(key: str, default: float, lo: float, hi: float) -> float:
        try:
            value = float(src.get(key, default))
        except (TypeError, ValueError):
            value = default
        return max(lo, min(hi, value))

    return {
        "horizon": num("horizon", 1.6, 0.8, 2.4),
        "dwa_track": num("dwa_track", 5.0, 1.0, 8.0),
        "mppi_samples": int(round(num("mppi_samples", 24, 8, 40))),
        "mppi_yaw": num("mppi_yaw", 0.45, 0.1, 0.8),
        "mppi_keep": int(round(num("mppi_keep", 6, 1, 10))),
        "avoid_gain": num("avoid_gain", 0.55, 0.2, 1.0),
    }


def _span(v: float, reach: float = 1.6) -> tuple[float, int]:
    """Cover reach metres at this speed. A near-zero speed is a turn in place."""
    dt = 0.1
    speed = abs(v)
    if speed < 0.05:
        return dt, 8
    n = int(math.ceil(reach / speed / dt))
    return dt, min(320, max(4, n))


def _free_m(grid: Grid, pts: list) -> float:
    """Metres along the arc before the centre enters a blocked cell."""
    if len(pts) < 2:
        return 0.0
    acc = 0.0
    prev = pts[0]
    for x, y in pts[1:]:
        step = math.hypot(x - prev[0], y - prev[1])
        acc += step
        if cell_blocked(grid, *world_to_cell(grid, x, y)):
            return max(0.0, acc - step)
        prev = [x, y]
    return acc


def path_ahead_blocked(
    grid: Grid,
    pose: tuple[float, float, float],
    path: list[tuple[float, float]],
    reach: float = 1.6,
) -> bool:
    """True when the global path itself is blocked within reach metres of the dog."""
    if len(path) < 2:
        return False
    x, y = pose[0], pose[1]
    best_i = 0
    best_d = 1e18
    best_t = 0.0
    for i in range(len(path) - 1):
        ax, ay = path[i]
        bx, by = path[i + 1]
        dx, dy = bx - ax, by - ay
        seg2 = dx * dx + dy * dy
        if seg2 < 1e-8:
            t = 0.0
        else:
            t = max(0.0, min(1.0, ((x - ax) * dx + (y - ay) * dy) / seg2))
        dist = (x - (ax + t * dx)) ** 2 + (y - (ay + t * dy)) ** 2
        if dist < best_d:
            best_d = dist
            best_i = i
            best_t = t
    ax, ay = path[best_i]
    bx, by = path[best_i + 1]
    cx = ax + best_t * (bx - ax)
    cy = ay + best_t * (by - ay)
    remain = reach
    i = best_i
    while i < len(path) - 1 and remain > 0:
        nx, ny = path[i + 1]
        dx, dy = nx - cx, ny - cy
        seg = math.hypot(dx, dy)
        step = min(seg, remain)
        pieces = max(1, int(math.ceil(step / 0.12)))
        for k in range(1, pieces + 1):
            t = min(1.0, (step * k / pieces) / seg) if seg > 1e-6 else 1.0
            px, py = cx + t * dx, cy + t * dy
            if cell_blocked(grid, *world_to_cell(grid, px, py)):
                return True
        remain -= step
        cx, cy = nx, ny
        i += 1
    return False


def _track(path: list[tuple[float, float]], x: float, y: float) -> float:
    """Distance along the path, minus a penalty for leaving it. Standing still scores low."""
    if not path:
        return 0.0
    best_s = 0.0
    best_d = 1e18
    walked = 0.0
    prev = path[0]
    for pt in path:
        dx, dy = pt[0] - prev[0], pt[1] - prev[1]
        seg = math.hypot(dx, dy)
        if seg < 1e-6:
            dist = math.hypot(x - pt[0], y - pt[1])
            along = walked
        else:
            t = max(0.0, min(1.0, ((x - prev[0]) * dx + (y - prev[1]) * dy) / (seg * seg)))
            dist = math.hypot(x - (prev[0] + t * dx), y - (prev[1] + t * dy))
            along = walked + t * seg
        if dist < best_d:
            best_d = dist
            best_s = along
        prev = pt
        walked += seg
    return best_s - 1.4 * best_d


def _arc_score(path, origin, end, track_w: float, blocked: bool) -> float:
    """On a clear path, stay near it. Once it is blocked, reward getting closer to the goal."""
    track = _track(path, end[0], end[1])
    if not blocked or not path:
        return track_w * track
    gx, gy = path[-1]
    gain = math.hypot(gx - origin[0], gy - origin[1]) - math.hypot(gx - end[0], gy - end[1])
    return track_w * gain + 0.4 * track


def _pack(vx: float, wz: float, pts: list, rollouts: list, clear: bool) -> dict:
    return {
        "vx": max(0.0, vx),
        "wz": max(-0.6, min(0.6, wz)),
        "arrived": False,
        "rollouts": rollouts[:12],
        "chosen": pts,
        "clear": clear,
    }


def _commit_side(pose, path, grid, speed: float, horizon: float) -> float:
    """+1 turns left. Pick the side whose cruise arc stays free and ends nearer the goal."""
    x, y, yaw = pose
    dt, n = _span(speed, min(horizon, 1.2))
    gx, gy = path[-1] if path else (x + 1.0, y)
    best_sign = 1.0
    best_dist = 1e9
    for sign in (1.0, -1.0):
        pts = _roll(x, y, yaw, speed, 0.35 * sign, dt, n)
        if _hits(grid, pts):
            continue
        dist = math.hypot(gx - pts[-1][0], gy - pts[-1][1])
        if dist < best_dist - 0.05:
            best_dist = dist
            best_sign = sign
    return best_sign


def _recover(pose, grid, speed: float, horizon: float, options: list, side: float = 1.0) -> dict:
    """No full arc is free. Keep turning to the committed side instead of driving into the wall."""
    x, y, yaw = pose
    shown = [item[3] for item in options][:12]
    same = [item for item in options if item[2] * side > 0.05 and item[0] >= 0.28]
    if same:
        best = max(same, key=lambda item: item[0])
        v = min(best[1], speed * 0.45, max(0.0, best[0] - 0.15))
        dt, n = _span(v if v > 0.05 else 0.12, min(horizon, max(0.4, best[0])))
        pts = _roll(x, y, yaw, v, side * abs(best[2]), dt, n)
        if v > 0.02 and not _hits(grid, pts):
            return _pack(v, side * abs(best[2]), pts, shown or [pts], True)
    wz = 0.5 * side
    pts = _roll(x, y, yaw, 0.0, wz, 0.1, 6)
    return _pack(0.0, wz, pts, shown or [pts], True)


def _dwa(pose, path, grid, speed, nominal, tune: dict) -> dict:
    x, y, yaw = pose
    horizon = tune["horizon"]
    track_w = tune["dwa_track"]
    blocked = path_ahead_blocked(grid, pose, path, horizon)
    rollouts = []
    options = []
    best = None
    best_score = -1e18
    for v in (0.0, speed * 0.45, speed):
        dt, n = _span(v if v > 0.05 else speed, horizon)
        travelled = max(0.0, v) * dt * n
        for w in (-0.6, -0.3, -0.15, 0.0, 0.15, 0.3, 0.6):
            pts = _roll(x, y, yaw, v, w, dt, n)
            free = _free_m(grid, pts)
            open_arc = free + 0.04 >= travelled if v > 0.02 else abs(w) > 0.05
            score = _arc_score(path, (x, y), pts[-1], track_w, blocked)
            if v < 0.02 and abs(w) < 0.05:
                score -= 6.0
            if v > 0.02 and math.hypot(pts[-1][0] - x, pts[-1][1] - y) < 0.3:
                score -= 5.0
            score += 3.0 * v
            if not open_arc:
                score -= 80
            else:
                score = score + _clearance_bonus(grid, pts) - 0.08 * abs(w)
            rollouts.append(pts)
            options.append((free, v, w, pts))
            if open_arc and score > best_score:
                best_score = score
                best = (v, w, pts)
    if best is None:
        return _recover(pose, grid, speed, horizon, options, _commit_side(pose, path, grid, speed, horizon))
    return _pack(best[0], best[1], best[2], rollouts, True)


def _mppi(pose, path, grid, speed, nominal, rng: random.Random, tune: dict) -> dict:
    x, y, yaw = pose
    base_v, base_w, _ = nominal
    horizon = tune["horizon"]
    blocked = path_ahead_blocked(grid, pose, path, horizon)
    seeds = [(min(speed, max(0.0, base_v)), max(-0.6, min(0.6, base_w)))]
    for w in (-0.6, -0.3, 0.3, 0.6):
        seeds.append((min(speed, max(0.05, base_v)), w))
    seeds.append((speed * 0.4, max(-0.6, min(0.6, base_w))))
    samples = []
    while len(samples) < tune["mppi_samples"]:
        if seeds:
            v, w = seeds.pop(0)
        else:
            v = min(speed, max(0.0, base_v + rng.gauss(0, 0.08)))
            w = max(-0.6, min(0.6, base_w + rng.gauss(0, tune["mppi_yaw"])))
        dt, n = _span(v, horizon)
        pts = _roll(x, y, yaw, v, w, dt, n)
        travelled = v * dt * n
        free = _free_m(grid, pts)
        open_arc = free + 0.04 >= travelled if v > 0.02 else abs(w) > 0.05
        score = _arc_score(path, (x, y), pts[-1], 4.0, blocked) - 0.15 * w * w
        if v < 0.02 and abs(w) < 0.05:
            score -= 6.0
        if v > 0.02 and math.hypot(pts[-1][0] - x, pts[-1][1] - y) < 0.3:
            score -= 5.0
        score += 3.0 * v
        if open_arc:
            score += _clearance_bonus(grid, pts)
        else:
            score -= 80
        samples.append((score, v, w, pts, open_arc, free))
    open_samples = [item for item in samples if item[4]]
    rollouts = [item[3] for item in samples]
    side = _commit_side(pose, path, grid, speed, horizon)
    options = [(item[5], item[1], item[2], item[3]) for item in samples]
    if not open_samples:
        return _recover(pose, grid, speed, horizon, options, side)
    committed = [item for item in open_samples if item[2] * side > 0.05]
    pool = committed or open_samples
    pool.sort(key=lambda item: item[0], reverse=True)
    top = pool[: tune["mppi_keep"]]
    weights = [math.exp((item[0] - top[0][0]) / 6.0) for item in top]
    total = sum(weights) or 1.0
    vx = sum(weight * item[1] for weight, item in zip(weights, top)) / total
    wz = sum(weight * item[2] for weight, item in zip(weights, top)) / total
    vx = max(0.0, min(speed, vx))
    wz = max(-0.6, min(0.6, wz))
    dt, n = _span(vx, horizon)
    chosen = _roll(x, y, yaw, vx, wz, dt, n)
    if _hits(grid, chosen):
        vx, wz = top[0][1], top[0][2]
        chosen = top[0][3]
    return _pack(vx, wz, chosen, rollouts, not _hits(grid, chosen))


def _avoid(pose, path, grid, speed, nominal, tune: dict) -> dict:
    x, y, yaw = pose
    vx, wz, _ = nominal
    horizon = tune["horizon"]
    gain = tune["avoid_gain"]
    left = right = 0
    dists = [dist for dist in (0.4, 0.8, 1.2, 1.6, 2.0, 2.4) if dist <= horizon + 1e-6]
    for dist in dists or (horizon,):
        for side, sign in (("L", 0.55), ("R", -0.55), ("C", 0.0)):
            px = x + dist * math.cos(yaw + sign)
            py = y + dist * math.sin(yaw + sign)
            if cell_blocked(grid, *world_to_cell(grid, px, py)):
                if side == "L":
                    left += 1
                elif side == "R":
                    right += 1
                else:
                    left += 1
                    right += 1
                    vx = min(vx, speed * 0.2)
    if left or right:
        wz = max(-0.6, min(0.6, wz + (gain if right >= left else -gain)))
        vx = min(vx, speed * 0.55)
    dt, n = _span(vx if abs(vx) > 0.05 else speed, horizon)
    pts = _roll(x, y, yaw, max(0.0, vx), wz, dt, n)
    if not _hits(grid, pts):
        return _pack(vx, wz, pts, [pts], True)
    side = _commit_side(pose, path, grid, speed, horizon)
    return _recover(pose, grid, speed, horizon, [(_free_m(grid, pts), vx, wz, pts)], side)


def cost_png(base: Grid, thickened: Grid, circles: list[dict], radius_m: float) -> bytes:
    """Transparent overlay: orange where free cells were thickened, red on lesson obstacles."""
    from PIL import Image

    circle_cells = set()
    scratch = base.copy()
    before = array("b", scratch.data)
    stamp_circles(scratch, circles)
    w, h = base.width, base.height
    rad = max(1, int(round(radius_m / max(base.resolution, 1e-3))))
    for i, (old, new) in enumerate(zip(before, scratch.data)):
        if old == 0 and new != 0:
            circle_cells.add(i)
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    pix = img.load()
    # Distance is measured from the wall face, so the band is darkest against the wall
    # and fades toward the outer edge. The planner still blocks the whole band.
    sources = []
    for row in range(h):
        base_i = row * w
        for col in range(w):
            if base.data[base_i + col] == 0:
                continue
            if any(
                in_bounds(base, col + dc, row + dr) and base.data[(row + dr) * w + col + dc] == 0
                for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1))
            ):
                sources.append((col, row))
    for col, row in sources:
        r0, r1 = max(0, row - rad), min(h - 1, row + rad)
        c0, c1 = max(0, col - rad), min(w - 1, col + rad)
        for rr in range(r0, r1 + 1):
            for cc in range(c0, c1 + 1):
                dist = math.hypot(cc - col, rr - row)
                if dist > rad:
                    continue
                src = base.height - 1 - rr
                idx = rr * w + cc
                if idx in circle_cells:
                    pix[cc, src] = (225, 29, 72, 210)
                    continue
                if base.data[idx] != 0:
                    continue
                if thickened.data[idx] == 0:
                    continue
                near = 1.0 - dist / rad
                alpha = int(70 + 150 * near)
                existing = pix[cc, src]
                if existing[3] >= alpha:
                    continue
                pix[cc, src] = (255, int(150 + 80 * (dist / rad)), 48, alpha)
    # Paint lesson obstacles even if they sit on already occupied cells.
    for idx in circle_cells:
        col, row = idx % w, idx // w
        pix[col, base.height - 1 - row] = (225, 29, 72, 210)
    buf = io.BytesIO()
    img.save(buf, format="PNG")
    return buf.getvalue()


def step_dynamic(obstacles: list[dict], grid: Grid, dt: float) -> bool:
    moved = False
    for ob in obstacles:
        if not ob.get("dynamic"):
            continue
        vx = float(ob.get("vx", 0.0))
        vy = float(ob.get("vy", 0.0))
        nx = float(ob["x"]) + vx * dt
        ny = float(ob["y"]) + vy * dt
        if cell_blocked(grid, *world_to_cell(grid, nx, ny)):
            ob["vx"] = -vx
            ob["vy"] = -vy
        else:
            ob["x"] = nx
            ob["y"] = ny
        moved = True
    return moved
