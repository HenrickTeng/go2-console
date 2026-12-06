"""Micromouse-style mazes for offline navigation tests.

Each cell is 4 m. Walls are 0.2 m thick, so the clear corridor is 3.8 m.
A 20×20 maze is 80 m on a side, 10×10 is 40 m, and 5×5 is 20 m.
"""

from __future__ import annotations

import random
from array import array

from .grid import Grid

CELLS = 20
CELL_M = 4.0
WALL_M = 0.2
SIZE_M = CELLS * CELL_M
RESOLUTION = 0.2
SEED = 20


def _open_loops(vwall: list[list[bool]], hwall: list[list[bool]], rng: random.Random, fraction: float) -> None:
    """Knock extra doorways through a perfect maze so more than one route exists."""
    closed: list[tuple[str, int, int]] = []
    for col, column in enumerate(vwall):
        for row, standing in enumerate(column):
            if standing:
                closed.append(("v", col, row))
    for row, line in enumerate(hwall):
        for col, standing in enumerate(line):
            if standing:
                closed.append(("h", row, col))
    rng.shuffle(closed)
    for kind, a, b in closed[: int(len(closed) * fraction)]:
        if kind == "v":
            vwall[a][b] = False
        else:
            hwall[a][b] = False


def carve(cells: int, rng: random.Random, loops: bool = False) -> tuple[list[list[bool]], list[list[bool]]]:
    """Recursive backtracker. True means the wall is still there.

    vwall[c][r] sits between cell (c, r) and (c + 1, r).
    hwall[r][c] sits between cell (c, r) and (c, r + 1).
    """
    visited = [[False] * cells for _ in range(cells)]
    vwall = [[True] * cells for _ in range(cells - 1)]
    hwall = [[True] * cells for _ in range(cells - 1)]
    stack = [(0, 0)]
    visited[0][0] = True
    while stack:
        c, r = stack[-1]
        options = []
        for dc, dr in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nc, nr = c + dc, r + dr
            if 0 <= nc < cells and 0 <= nr < cells and not visited[nr][nc]:
                options.append((dc, dr, nc, nr))
        if not options:
            stack.pop()
            continue
        dc, dr, nc, nr = options[rng.randrange(len(options))]
        if dc == 1:
            vwall[c][r] = False
        elif dc == -1:
            vwall[nc][r] = False
        elif dr == 1:
            hwall[r][c] = False
        else:
            hwall[nr][c] = False
        visited[nr][nc] = True
        stack.append((nc, nr))
    # Open the middle 2x2 so the center is one room, like a micromouse goal.
    mid = cells // 2 - 1
    for r in (mid, mid + 1):
        vwall[mid][r] = False
    for c in (mid, mid + 1):
        hwall[mid][c] = False
    if loops:
        _open_loops(vwall, hwall, rng, 0.35)
    return vwall, hwall


def _stamp(data: array, width: int, height: int, resolution: float, x0: float, y0: float, x1: float, y1: float) -> None:
    c0 = max(0, int(round(x0 / resolution)))
    c1 = min(width, int(round(x1 / resolution)))
    r0 = max(0, int(round(y0 / resolution)))
    r1 = min(height, int(round(y1 / resolution)))
    for row in range(r0, r1):
        base = row * width
        for col in range(c0, c1):
            data[base + col] = 100


def build_maze(
    cells: int = CELLS,
    cell_m: float = CELL_M,
    wall_m: float = WALL_M,
    resolution: float = RESOLUTION,
    seed: int = SEED,
    loops: bool = False,
) -> Grid:
    size = cells * cell_m
    n = int(round(size / resolution))
    data: array = array("b", bytes(n * n))
    vwall, hwall = carve(cells, random.Random(seed), loops=loops)
    _stamp(data, n, n, resolution, 0.0, 0.0, wall_m, size)
    _stamp(data, n, n, resolution, size - wall_m, 0.0, size, size)
    _stamp(data, n, n, resolution, 0.0, 0.0, size, wall_m)
    _stamp(data, n, n, resolution, 0.0, size - wall_m, size, size)
    for col in range(cells - 1):
        x = (col + 1) * cell_m
        for row in range(cells):
            if not vwall[col][row]:
                continue
            y0 = row * cell_m
            _stamp(data, n, n, resolution, x - wall_m, y0, x, y0 + cell_m)
    for row in range(cells - 1):
        y = (row + 1) * cell_m
        for col in range(cells):
            if not hwall[row][col]:
                continue
            x0 = col * cell_m
            _stamp(data, n, n, resolution, x0, y - wall_m, x0 + cell_m, y)
    return Grid(n, n, resolution, 0.0, 0.0, data)


def cell_center(col: int, row: int, cell_m: float = CELL_M) -> tuple[float, float]:
    return (col + 0.5) * cell_m, (row + 0.5) * cell_m
