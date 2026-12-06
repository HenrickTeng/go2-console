"""Choose a map and a slam mode before driving the real robot.

A new name is always mapping. An existing posegraph can be continued
(mapping) or used only to localize.
"""

from __future__ import annotations

import json
import re
from pathlib import Path

MODES = ("mapping", "localization")


def clean_map_name(name: str) -> str | None:
    text = (name or "").strip()
    if not text or len(text) > 40:
        return None
    if text in {".", ".."} or "/" in text or "\\" in text or ".." in text:
        return None
    if not re.fullmatch(r"[0-9A-Za-z_\-\u4e00-\u9fff]+", text):
        return None
    return text


def has_posegraph(directory: Path) -> bool:
    return (directory / "map.posegraph").is_file() and (directory / "map.data").is_file()


def write_slam_params(
    template: Path,
    dest: Path,
    mode: str,
    map_file: str | None,
    pose: tuple[float, float, float] | None,
) -> None:
    text = template.read_text(encoding="utf-8")
    text = re.sub(r"(?m)^(\s*)mode:\s*\S.*$", rf"\1mode: {mode}", text, count=1)
    text = re.sub(r"(?m)^\s*map_file_name:.*\n?", "", text)
    text = re.sub(r"(?m)^\s*map_start_pose:.*\n?", "", text)
    extra = []
    if map_file:
        extra.append(f"    map_file_name: {map_file}")
    if pose is not None:
        extra.append(
            "    map_start_pose: [{:.4f}, {:.4f}, {:.4f}]".format(pose[0], pose[1], pose[2])
        )
    if extra:
        text = text.rstrip() + "\n" + "\n".join(extra) + "\n"
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_text(text, encoding="utf-8")


def session_public(raw: dict | None) -> dict:
    if not raw:
        return {"ready": False, "mode": "", "map_id": "", "label": "", "detail": "还没选这次用的地图和模式。"}
    return {
        "ready": True,
        "mode": raw.get("mode") or "",
        "map_id": raw.get("map_id") or "",
        "label": raw.get("label") or "",
        "new": bool(raw.get("new")),
        "detail": raw.get("detail") or "",
    }
