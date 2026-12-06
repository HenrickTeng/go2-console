"""Saved-map catalog. No robot and no ROS."""

from go2_console.server import list_saved_maps, resolve_saved_map


def test_catalog_includes_saved_scans_and_example():
    items = {item["id"]: item for item in list_saved_maps()}
    assert "data/map" in items
    assert "data/map_20261206_0617" in items
    assert "examples/office" in items
    assert items["examples/office"]["label"] == "办公室示例"
    assert items["data/map_20261206_0617"]["width"] == 924
    assert items["data/map_20261206_0617"]["height"] == 913


def test_resolve_rejects_paths_outside_the_catalog():
    assert resolve_saved_map("../etc") is None
    assert resolve_saved_map("data/../map") is None
    assert resolve_saved_map("data/map/../../etc") is None
    assert resolve_saved_map("examples/office") is not None
    assert resolve_saved_map("data/map") is not None
    assert resolve_saved_map("data/missing") is None
