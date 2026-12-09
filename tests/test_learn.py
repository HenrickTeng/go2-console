"""Advanced-page planners. No robot, no ROS."""

import random
from array import array

from go2_console.grid import Grid
from go2_console.learn import (
    cost_png,
    local_command,
    path_ahead_blocked,
    path_blocked,
    plan_global,
    prepare_cost,
    stamp_circles,
)


def room() -> Grid:
    w, h = 40, 24
    data = array("b", [0]) * (w * h)
    for row in range(2, 20):
        data[row * w + 18] = 100
    return Grid(w, h, 0.1, 0.0, 0.0, data)


def test_erase_speck_removes_a_person_and_keeps_a_long_chain():
    from go2_console.grid import erase_speck

    w = h = 40
    data = array("b", [0]) * (w * h)
    for col, row in ((5, 5), (6, 5), (5, 6)):
        data[row * w + col] = 100
    for col in range(8, 36):
        data[20 * w + col] = 100
    grid = Grid(w, h, 0.05, 0.0, 0.0, data)
    assert erase_speck(grid, 0.28, 0.28).startswith("ok:")
    assert grid.data[5 * w + 5] == 0
    assert erase_speck(grid, 1.0, 1.02) == "long"
    assert grid.data[20 * w + 10] == 100


def test_astar_rounds_an_elbow_without_cutting_it():
    import math

    from go2_console.grid import cell_blocked, world_to_cell

    grid = prepare_cost(elbow(), [], [], 0.2)
    result = plan_global("astar", grid, (1.0, 2.1), (3.6, 5.0))
    path = result["path"]
    assert path and not path_blocked(grid, path)
    x, y, yaw = 1.0, 2.1, 0.0
    for _ in range(400):
        assert not cell_blocked(grid, *world_to_cell(grid, x, y))
        cmd = local_command("none", (x, y, yaw), path, grid, 0.22)
        if cmd["arrived"] or y > 4.2:
            break
        nx = x + math.cos(yaw) * cmd["vx"] * 0.1
        ny = y + math.sin(yaw) * cmd["vx"] * 0.1
        yaw += cmd["wz"] * 0.1
        if cell_blocked(grid, *world_to_cell(grid, nx, ny)):
            break
        x, y = nx, ny
    assert y > 3.6


def test_astar_and_dijkstra_round_the_wall():
    grid = prepare_cost(room(), [], [], 0.2)
    start, goal = (0.5, 1.2), (3.2, 1.2)
    star = plan_global("astar", grid, start, goal, record=True)
    dij = plan_global("dijkstra", grid, start, goal, record=True)
    assert star["path"] and dij["path"]
    assert star["frames"] and star["frames"][0]["t"] == "wave"
    assert star["expanded"] <= dij["expanded"]
    assert any(p[1] < 0.4 or p[1] > 2.2 for p in star["path"])


def test_rrt_finds_a_way_around():
    grid = prepare_cost(room(), [], [], 0.15)
    found = plan_global("rrt", grid, (0.5, 1.2), (3.2, 1.2), record=True, rng=random.Random(3))
    assert found["path"], "seeded RRT should get past the wall"
    assert any(frame.get("ok") for frame in found["frames"])
    star = plan_global("rrtstar", grid, (0.5, 1.2), (3.2, 1.2), record=False, rng=random.Random(3))
    assert star["path"]


def long_hall() -> Grid:
    """40 m hall with one wall and a door, the case the short RRT budget missed."""
    width, height = 200, 40
    data = array("b", [0]) * (width * height)
    for row in range(height):
        if abs(row - 6) > 3:
            data[row * width + 100] = 100
    return Grid(width, height, 0.2, 0.0, 0.0, data)


def test_rrt_crosses_a_long_hall():
    grid = prepare_cost(long_hall(), [], [], 0.2)
    start, goal = (1.0, 4.0), (38.0, 4.0)
    hits = 0
    for seed in range(6):
        found = plan_global("rrt", grid, start, goal, record=False, rng=random.Random(seed))
        star = plan_global("rrtstar", grid, start, goal, record=False, rng=random.Random(seed))
        hits += bool(found["path"]) + bool(star["path"])
    assert hits >= 10


def test_sealing_the_gap_blocks_then_opens():
    grid = room()
    circles = [{"x": 1.85, "y": 0.3, "r": 0.45}, {"x": 1.85, "y": 2.15, "r": 0.45}]
    blocked = prepare_cost(grid, circles, [], 0.2)
    result = plan_global("astar", blocked, (0.4, 1.2), (3.2, 1.2))
    assert result["path"] is None
    opened = prepare_cost(grid, [], [], 0.2)
    again = plan_global("astar", opened, (0.4, 1.2), (3.2, 1.2))
    assert again["path"]
    assert path_blocked(blocked, again["path"])
    assert not path_blocked(opened, again["path"])


def test_local_rollouts_stay_numbers():
    grid = prepare_cost(room(), [], [], 0.2)
    path = plan_global("astar", grid, (0.4, 1.2), (3.2, 1.2))["path"]
    pose = (0.4, 1.2, 0.0)
    for kind in ("dwa", "mppi", "avoid"):
        cmd = local_command(kind, pose, path, grid, 0.22, random.Random(1))
        assert abs(cmd["vx"]) <= 0.22
        assert abs(cmd["wz"]) <= 0.6
        assert cmd["rollouts"] and cmd["rollouts"][0]
    plain = local_command("none", pose, path, grid, 0.22, random.Random(1))
    assert plain["rollouts"] == [] and plain["chosen"] == []


def test_pair_blocks_more_than_one_person():
    base = Grid(40, 24, 0.1, 0.0, 0.0, array("b", [0]) * (40 * 24))
    person = base.copy()
    pair = base.copy()
    stamp_circles(person, [{"x": 2.0, "y": 1.2, "w": 0.50, "h": 0.28, "yaw": 0.0}])
    stamp_circles(pair, [{"x": 2.0, "y": 1.2, "w": 1.05, "h": 0.30, "yaw": 0.0}])
    assert sum(pair.data) > sum(person.data)


def test_demo_follows_preview_without_publishing():
    from go2_console.server import Console

    console = Console()
    console.saved_grid = room()
    console.places = []
    console.follow_live = False
    console.sim_pose = (0.5, 1.2, 0.0)
    traced = console.learn_trace({"planner": "astar", "x": 3.2, "y": 1.2, "animate": False})
    assert traced["ok"] and len(traced["path"]) >= 2
    started = console.learn_demo({"op": "start", "speed": 0.22, "local": "none", "planner": "astar"})
    assert started["ok"]
    assert console.nav["demo"] is True
    assert console.ros._publish is False
    pose_before = console.demo_pose
    console._demo_stamp -= 0.1
    console._tick()
    assert console.ros._publish is False
    assert console.demo_pose != pose_before


def open_hall() -> Grid:
    return Grid(80, 40, 0.1, 0.0, 0.0, array("b", [0]) * (80 * 40))


def elbow() -> Grid:
    width = height = 80
    data = array("b", [100]) * (width * height)

    def carve(x0, y0, x1, y1):
        c0, r0 = int(x0 / 0.1), int(y0 / 0.1)
        c1, r1 = int(x1 / 0.1), int(y1 / 0.1)
        for row in range(r0, r1):
            for col in range(c0, c1):
                data[row * width + col] = 0

    carve(0.2, 1.4, 4.4, 2.8)
    carve(2.8, 1.4, 4.4, 6.2)
    return Grid(width, height, 0.1, 0.0, 0.0, data)


def _walk_corner(kind, grid, path, pose):
    import math

    x, y, yaw = pose
    rng = random.Random(2)
    for _ in range(220):
        cmd = local_command(kind, (x, y, yaw), path, grid, 0.22, rng)
        if cmd["arrived"] or y > 4.2:
            break
        yaw += cmd["wz"] * 0.1
        x += math.cos(yaw) * cmd["vx"] * 0.1
        y += math.sin(yaw) * cmd["vx"] * 0.1
    return x, y


def test_local_planners_round_a_corner():
    grid = prepare_cost(elbow(), [], [], 0.2)
    path = [(1.0, 2.1), (3.6, 2.1), (3.6, 5.4)]
    for kind in ("dwa", "mppi", "avoid"):
        x, y = _walk_corner(kind, grid, path, (2.2, 2.1, 0.0))
        assert y > 3.6, kind
    person = prepare_cost(
        elbow(),
        [{"x": 4.15, "y": 2.2, "w": 0.5, "h": 0.28, "yaw": 0.0, "shape": "person"}],
        [],
        0.2,
    )
    x, y = _walk_corner("dwa", person, path, (2.2, 2.1, 0.0))
    assert y > 3.6


def test_local_planners_stay_out_of_walls_and_mppi_passes_a_person():
    import math

    from go2_console.grid import cell_blocked, world_to_cell

    grid = prepare_cost(elbow(), [], [], 0.2)
    path = [(1.0, 2.1), (3.6, 2.1), (3.6, 5.4)]
    for kind in ("dwa", "mppi", "avoid"):
        x, y, yaw = 3.15, 2.05, 0.0
        rng = random.Random(1)
        for _ in range(120):
            assert not cell_blocked(grid, *world_to_cell(grid, x, y)), kind
            cmd = local_command(kind, (x, y, yaw), path, grid, 0.22, rng)
            nx = x + math.cos(yaw) * cmd["vx"] * 0.1
            ny = y + math.sin(yaw) * cmd["vx"] * 0.1
            yaw += cmd["wz"] * 0.1
            if cell_blocked(grid, *world_to_cell(grid, nx, ny)):
                break
            x, y = nx, ny
            if y > 4.0:
                break
        assert y > 3.2, kind

    hall = prepare_cost(
        open_hall(),
        [{"x": 2.8, "y": 2.0, "w": 0.5, "h": 0.28, "yaw": 1.5708, "shape": "person"}],
        [],
        0.22,
    )
    path = [(1.2, 2.0), (6.0, 2.0)]
    x, y, yaw = 1.2, 2.0, 0.0
    rng = random.Random(4)
    for _ in range(280):
        assert not cell_blocked(hall, *world_to_cell(hall, x, y))
        cmd = local_command("mppi", (x, y, yaw), path, hall, 0.22, rng)
        nx = x + math.cos(yaw) * cmd["vx"] * 0.1
        ny = y + math.sin(yaw) * cmd["vx"] * 0.1
        yaw += cmd["wz"] * 0.1
        if cell_blocked(hall, *world_to_cell(hall, nx, ny)):
            break
        x, y = nx, ny
        if x > 4.2:
            break
    assert x > 3.6


def test_none_stops_and_dwa_aims_beside_a_person():
    base = open_hall()
    person = [{"x": 2.8, "y": 2.0, "w": 0.50, "h": 0.28, "yaw": 1.5708, "shape": "person"}]
    grid = prepare_cost(base, person, [], 0.22)
    path = [(1.2, 2.0), (6.0, 2.0)]
    pose = (1.2, 2.0, 0.0)
    assert path_ahead_blocked(grid, pose, path, 1.6)
    dwa = local_command("dwa", pose, path, grid, 0.22)
    assert dwa["clear"] is True
    assert abs(dwa["wz"]) > 0.05 or dwa["vx"] < 0.22


def test_drag_sticks_and_animation_does_not_pull_the_dog_back():
    from go2_console.server import Console

    console = Console()
    console.saved_grid = open_hall()
    console.places = []
    console.follow_live = False
    console.sim_pose = (1.2, 2.0, 0.0)
    console.demo_pose = (1.2, 2.0, 0.0)
    console.nav["active"] = True
    console.nav["demo"] = True
    console.nav["mode"] = "learn"
    console.nav["goal"] = [6.0, 2.0]
    moved = console.set_sim_pose(3.4, 2.0, False, 1)
    assert moved["ok"]
    assert abs(console.sim_pose[0] - 3.4) < 0.2
    assert abs(console.demo_pose[0] - console.sim_pose[0]) < 0.01
    traced = console.learn_trace({"planner": "astar", "x": 6.0, "y": 2.0, "animate": False})
    assert traced["ok"]
    assert console.nav["active"] is False
    assert abs(console.sim_pose[0] - 3.4) < 0.2


def test_delete_one_obstacle_and_resume_demo():
    from go2_console.server import Console

    console = Console()
    console.saved_grid = open_hall()
    console.places = []
    console.follow_live = False
    console.sim_pose = (1.2, 2.0, 0.0)
    traced = console.learn_trace({"planner": "astar", "x": 6.0, "y": 2.0, "animate": False})
    assert traced["ok"]
    console.learn_demo({"op": "start", "speed": 0.22, "local": "none", "planner": "astar"})
    placed = console.learn_obstacle({"op": "point", "x": 2.8, "y": 2.0, "shape": "person"})
    assert placed["ok"] and len(console.obstacles) == 1
    console.nav["paused"] = True
    removed = console.learn_obstacle({"op": "delete", "index": 0})
    assert removed["ok"] and console.obstacles == []
    assert console.nav["paused"] is False


def test_cost_overlay_is_png():
    base = room()
    thick = prepare_cost(base, [{"x": 1.0, "y": 1.0, "r": 0.25}], [], 0.2)
    blob = cost_png(base, thick, [{"x": 1.0, "y": 1.0, "r": 0.25}], 0.2)
    assert blob.startswith(b"\x89PNG")


def test_cost_overlay_is_darker_against_the_wall():
    import io

    from PIL import Image

    w = h = 12
    data = array("b", [0]) * (w * h)
    for row in range(h):
        data[row * w + 2] = 100
    base = Grid(w, h, 0.1, 0.0, 0.0, data)
    thick = prepare_cost(base, [], [], 0.3)
    im = Image.open(io.BytesIO(cost_png(base, thick, [], 0.3)))
    beside = im.getpixel((3, h - 1 - 6))
    outer = im.getpixel((5, h - 1 - 6))
    assert beside[3] > outer[3]
    assert beside[1] < outer[1]


if __name__ == "__main__":
    test_astar_and_dijkstra_round_the_wall()
    test_rrt_finds_a_way_around()
    test_sealing_the_gap_blocks_then_opens()
    test_local_rollouts_stay_numbers()
    test_pair_blocks_more_than_one_person()
    test_demo_follows_preview_without_publishing()
    test_local_planners_round_a_corner()
    test_local_planners_stay_out_of_walls_and_mppi_passes_a_person()
    test_none_stops_and_dwa_aims_beside_a_person()
    test_drag_sticks_and_animation_does_not_pull_the_dog_back()
    test_delete_one_obstacle_and_resume_demo()
    test_cost_overlay_is_png()
    print("ok")
