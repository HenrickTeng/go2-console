"""Offline 20x20 maze and dragging the simulated dog."""

import time

from go2_console.grid import cell_blocked, inflate, plan, world_to_cell
from go2_console.learn import plan_global
from go2_console.maze import CELL_M, CELLS, RESOLUTION, SIZE_M, WALL_M, build_maze, cell_center
from go2_console.server import Console, list_saved_maps


def test_maze_is_80m_with_open_corridors_and_a_route_to_the_middle():
    grid = build_maze()
    assert grid.width == int(SIZE_M / RESOLUTION)
    assert grid.height == grid.width
    assert abs(grid.width * grid.resolution - SIZE_M) < 1e-6
    assert CELLS * CELL_M == SIZE_M

    def blocked(x, y):
        col, row = world_to_cell(grid, x, y)
        return cell_blocked(grid, col, row)

    # Outer wall, and a cell center in the start corridor.
    assert blocked(0.1, 2.0)
    start = cell_center(0, 0)
    assert not blocked(*start)
    center = (SIZE_M / 2, SIZE_M / 2)
    assert not blocked(*center)
    # Clear width between the outer wall and the first internal wall line.
    assert not blocked(WALL_M + 0.05, start[1])
    thick = inflate(grid, 0.22)
    t0 = time.perf_counter()
    path = plan(thick, start, center)
    elapsed = time.perf_counter() - t0
    assert path, "entrance should reach the center"
    assert elapsed < 3.0
    far = plan_global("astar", thick, cell_center(0, 0), (SIZE_M - 2.0, SIZE_M - 2.0), record=False)
    assert far["path"], "entrance should reach the far exit"


def test_saved_maze_is_in_the_catalog():
    items = {item["id"]: item for item in list_saved_maps()}
    maze = items["data/maze_20x20"]
    assert maze["label"] == "20×20迷宫"
    assert maze["width"] == int(SIZE_M / RESOLUTION)
    assert items["data/maze_5x5_single"]["label"] == "5×5迷宫·单路"
    assert items["data/maze_5x5_loops"]["label"] == "5×5迷宫·多路"
    assert items["data/maze_10x10_single"]["label"] == "10×10迷宫·单路"
    assert items["data/maze_10x10_loops"]["label"] == "10×10迷宫·多路"
    assert items["data/maze_5x5_single"]["width"] == int(5 * CELL_M / RESOLUTION)
    assert items["data/maze_10x10_single"]["width"] == int(10 * CELL_M / RESOLUTION)


def test_smaller_mazes_have_one_route_and_a_looped_twin():
    for cells, seed in ((5, 5), (10, 10)):
        single = build_maze(cells=cells, seed=seed, loops=False)
        looped = build_maze(cells=cells, seed=seed, loops=True)
        assert single.width == int(cells * CELL_M / RESOLUTION)
        assert sum(1 for v in looped.data if v != 0) < sum(1 for v in single.data if v != 0)
        start = cell_center(0, 0)
        end = cell_center(cells - 1, cells - 1)
        assert plan(inflate(single, 0.22), start, end)
        assert plan(inflate(looped, 0.22), start, end)


def test_drag_moves_the_offline_dog_and_live_pose_refuses():
    console = Console()
    chosen = console.select_map("data/maze_20x20")
    assert chosen["ok"]
    moved = console.set_sim_pose(SIZE_M / 2, SIZE_M / 2, hold=False)
    assert moved["ok"]
    pose = console._grid()[1]
    assert abs(pose[0] - SIZE_M / 2) < 1.0
    assert abs(pose[1] - SIZE_M / 2) < 1.0
    assert console.ros._publish is False

    console.follow_live = True
    console.ros._grid = console.saved_grid
    console.ros._pose = None
    allowed = console.set_sim_pose(8.0, 8.0, hold=False)
    assert allowed["ok"]
    console.ros._pose = (2.0, 2.0, 0.0)
    refused = console.set_sim_pose(10.0, 10.0, hold=False)
    assert refused["ok"] is False
