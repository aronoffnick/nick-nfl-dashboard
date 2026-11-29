"""Skip a Vercel backup dispatch when its half-hour slot was already refreshed.

The workflow concurrency group runs one refresh at a time. A second dispatch
for the same slot waits, then this check sees the slot the first run committed
and skips the rest. Schedule, workflow_dispatch, and any dispatch without a
slot always continue.
"""

from __future__ import annotations

import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

STATE_PATH = Path(__file__).resolve().parent / "state" / "last_refresh_slot.json"


def normalize_slot(value):
    """Canonical ISO UTC half-hour slot, or '' when value is not one."""
    if not isinstance(value, str):
        return ""
    text = value.strip()
    if not text:
        return ""
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        parsed = datetime.fromisoformat(text)
    except ValueError:
        return ""
    if parsed.tzinfo is None:
        return ""
    parsed = parsed.astimezone(timezone.utc).replace(tzinfo=None)
    if parsed.minute not in (0, 30) or parsed.second != 0 or parsed.microsecond != 0:
        return ""
    return parsed.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def read_recorded_slot(path):
    try:
        data = json.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError, UnicodeError, TypeError):
        return ""
    if not isinstance(data, dict):
        return ""
    return normalize_slot(data.get("slot"))


def slot_already_handled(slot, recorded):
    """True only when both sides are the same half-hour slot.

    A missing, blank, or invalid slot is not a duplicate. Those dispatches run.
    """
    incoming = normalize_slot(slot)
    if not incoming:
        return False
    if isinstance(recorded, dict):
        previous = normalize_slot(recorded.get("slot"))
    else:
        previous = normalize_slot(recorded)
    return bool(previous) and incoming == previous


def should_skip(slot, path):
    return slot_already_handled(slot, read_recorded_slot(path))


def record_slot(slot, path):
    incoming = normalize_slot(slot)
    if not incoming:
        return False
    destination = Path(path)
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".json.tmp")
    temporary.write_text(json.dumps({"slot": incoming}, indent=2) + "\n", encoding="utf-8")
    temporary.replace(destination)
    return True


def main(argv=None):
    args = list(sys.argv[1:] if argv is None else argv)
    slot = os.environ.get("REFRESH_SLOT", "")
    state = Path(os.environ.get("REFRESH_SLOT_STATE") or STATE_PATH)
    if "--record" in args:
        record_slot(slot, state)
        return 0
    incoming = normalize_slot(slot)
    skip = should_skip(slot, state)
    if skip:
        print(f"Slot {incoming} was already refreshed.", file=sys.stderr)
    lines = f"skip={'true' if skip else 'false'}\nslot={incoming}\n"
    output = os.environ.get("GITHUB_OUTPUT")
    if output:
        with open(output, "a", encoding="utf-8") as handle:
            handle.write(lines)
    else:
        sys.stdout.write(lines)
    return 0


if __name__ == "__main__":
    sys.exit(main())
