"""First-name aliases. Keep in step with dashboard/src/nameAliases.js.

Used only after an ESPN id and the exact name both miss, and only inside one team.
"""
from __future__ import annotations

# Each group is one given name. Robert also matches Rob and Bob.
GROUPS = (
    ("joshua", "josh"),
    ("matthew", "matt"),
    ("christopher", "chris"),
    ("michael", "mike"),
    ("nicholas", "nick"),
    ("william", "will"),
    ("robert", "rob", "bob"),
    ("kenneth", "ken"),
    ("daniel", "dan"),
    ("benjamin", "ben"),
    ("zachary", "zach"),
)


def alias_keys(normalized: str) -> list[str]:
    """Other name keys for a name that is already normalized. The rest of the name stays."""
    parts = str(normalized or "").split()
    if len(parts) < 2:
        return []
    first, rest = parts[0], parts[1:]
    for group in GROUPS:
        if first not in group:
            continue
        return [" ".join((alt, *rest)) for alt in group if alt != first]
    return []
