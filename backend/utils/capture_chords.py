"""Platform defaults for capture hotkey chords."""

from __future__ import annotations

import sys


def default_push_to_talk_chord() -> list[str]:
    return ["MetaRight", "AltGr"] if sys.platform == "darwin" else ["ControlRight", "ShiftRight"]


def default_toggle_to_talk_chord() -> list[str]:
    return [*default_push_to_talk_chord(), "Space"]
