"""Tell the refresh workflow whether staged data is worth a commit to main.

Every push to main is a Vercel deployment, and the Hobby plan allows 100 a
day. A refresh that only moved "as of" stamps, the slot record, the Odds API
ledger, or the pick tracker file should not deploy. Those state files go to
the data-sync branch instead (see .github/workflows/gameday-refresh.yml).

Exit 0 when at least one staged file has a real change, 1 when none does.
"""

from __future__ import annotations

import fnmatch
import json
import subprocess
import sys

# Keys that change on every run without changing what the site shows.
VOLATILE_KEYS = {
    "asOf",
    "asof",
    "game_asof",
    "props_asof",
    "fetched_at",
    "fetchedAt",
    "generatedAt",
    "generated_at",
    "updatedAt",
}

# Staged paths that never justify a deploy on their own.
STATE_ONLY = (
    "pipeline/state/*",
    "dashboard/src/data/picks-*.json",
)


def strip_volatile(value):
    if isinstance(value, dict):
        return {key: strip_volatile(item) for key, item in value.items() if key not in VOLATILE_KEYS}
    if isinstance(value, list):
        return [strip_volatile(item) for item in value]
    return value


def meaningful_change(before, after, path=""):
    """True when the two file texts differ in more than volatile keys."""
    if before == after:
        return False
    if before is None or after is None:
        return True
    if path.endswith(".json"):
        try:
            return strip_volatile(json.loads(before)) != strip_volatile(json.loads(after))
        except (json.JSONDecodeError, TypeError, ValueError):
            return True
    return True


def is_state_only(path):
    return any(fnmatch.fnmatch(path, pattern) for pattern in STATE_ONLY)


def _git(*args):
    result = subprocess.run(["git", *args], capture_output=True, text=True)
    return result.returncode, result.stdout


def _show(spec):
    code, out = _git("show", spec)
    return out if code == 0 else None


def staged_changes():
    code, out = _git("diff", "--cached", "--name-only")
    if code != 0:
        return []
    return [line for line in out.splitlines() if line.strip()]


def main():
    changed = []
    for path in staged_changes():
        if is_state_only(path):
            continue
        if meaningful_change(_show(f"HEAD:{path}"), _show(f":{path}"), path):
            changed.append(path)
    if changed:
        print("Data changed: " + ", ".join(changed))
        return 0
    print("No data changes that need a deploy.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
