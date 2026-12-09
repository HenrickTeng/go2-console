"""Map and mode choice before a real-robot session. Never launches slam."""

import json
import shutil

from go2_console.server import DATA, SESSION_FILE, SLAM_PARAMS, SLAM_TEMPLATE, Console
from go2_console.session import clean_map_name, write_slam_params


def test_clean_map_name():
    assert clean_map_name("下午走廊") == "下午走廊"
    assert clean_map_name("  hall_2  ") == "hall_2"
    assert clean_map_name("../map") is None
    assert clean_map_name("a/b") is None
    assert clean_map_name("") is None
    assert clean_map_name("x" * 41) is None


def test_write_slam_params_sets_mode_and_pose(tmp_path):
    dest = tmp_path / "slam.yaml"
    write_slam_params(SLAM_TEMPLATE, dest, "localization", "/tmp/map", (1.5, -2.0, 0.3))
    text = dest.read_text(encoding="utf-8")
    assert "mode: localization" in text
    assert "mode: mapping" not in text
    assert "map_file_name: /tmp/map" in text
    assert "map_start_pose: [1.5000, -2.0000, 0.3000]" in text


def test_session_rules_do_not_launch(tmp_path):
    previous_session = SESSION_FILE.read_text(encoding="utf-8") if SESSION_FILE.is_file() else None
    previous_params = SLAM_PARAMS.read_text(encoding="utf-8") if SLAM_PARAMS.is_file() else None
    folder = DATA / "session_test_tmp"
    if folder.exists():
        shutil.rmtree(folder)
    console = Console()
    try:
        maze = console.begin_session(
            {"new": False, "id": "data/maze_20x20", "mode": "mapping"},
            apply_robot=False,
        )
        assert maze["ok"] is False
        assert "位姿图" in maze["error"]

        missing = console.begin_session(
            {"new": False, "id": "data/map", "mode": "localization"},
            apply_robot=False,
        )
        assert missing["ok"] is False
        assert "位置" in missing["error"]

        created = console.begin_session(
            {"new": True, "name": "session_test_tmp", "mode": "localization"},
            apply_robot=False,
        )
        assert created["ok"] is True
        assert created["mode"] == "mapping"
        assert (folder / "note.json").is_file()
        note = json.loads((folder / "note.json").read_text(encoding="utf-8"))
        assert note["mode"] == "mapping"
        params = SLAM_PARAMS.read_text(encoding="utf-8")
        assert "mode: mapping" in params
        assert "\n    map_file_name:" not in params

        kept = console.begin_session(
            {"new": False, "id": "data/map", "mode": "localization", "x": 1, "y": 2, "yaw_deg": 90},
            apply_robot=False,
        )
        assert kept["ok"] is True
        assert kept["mode"] == "localization"
        params = SLAM_PARAMS.read_text(encoding="utf-8")
        assert "mode: localization" in params
        assert "map_file_name:" in params
        record = json.loads(SESSION_FILE.read_text(encoding="utf-8"))
        assert record["map_id"] == "data/map"
        assert record["mode"] == "localization"

        gate = Console()
        virtual = gate.enter({"kind": "virtual", "id": "data/maze_20x20"}, apply_robot=False)
        assert virtual["ok"] is True
        assert virtual["kind"] == "virtual"
        assert gate.enter({"kind": "robot", "new": True, "name": "another"}, False)["ok"] is False
        assert gate.select_map("data/map")["ok"] is False
        assert gate.start_nav({})["ok"] is False

        real = Console()
        missing_pose = real.enter({"kind": "robot", "new": False, "id": "data/map"}, False)
        assert missing_pose["ok"] is False
        assert "出发点" in missing_pose["error"]
        started = real.enter(
            {"kind": "robot", "new": False, "id": "data/map", "x": 1.5, "y": -2, "yaw_deg": 90},
            False,
        )
        assert started["ok"] is True
        assert started["kind"] == "robot"
        params = SLAM_PARAMS.read_text(encoding="utf-8")
        assert "mode: mapping" in params
        assert "map_start_pose:" in params
    finally:
        if folder.exists():
            shutil.rmtree(folder)
        if previous_session is None:
            SESSION_FILE.unlink(missing_ok=True)
        else:
            SESSION_FILE.write_text(previous_session, encoding="utf-8")
        if previous_params is None:
            SLAM_PARAMS.unlink(missing_ok=True)
        else:
            SLAM_PARAMS.write_text(previous_params, encoding="utf-8")
