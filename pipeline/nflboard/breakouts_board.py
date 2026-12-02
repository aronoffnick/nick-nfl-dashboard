"""Homepage breakouts board.

The slate week has to be the active week. A board frozen for a game that
already kicked off is not written forward.
"""
from __future__ import annotations


def guard_active_week(board: dict, active_week: int) -> dict:
    """Return the board, dropping picks from a week that is already over.

    Raises when the slate itself is older than ``active_week``. Callers must
    not emit that document for the current week.
    """
    if not isinstance(board, dict):
        raise ValueError("breakouts board is missing")
    try:
        active = int(active_week)
    except (TypeError, ValueError) as exc:
        raise ValueError("active week is not a number") from exc
    slate = board.get("slate") if isinstance(board.get("slate"), dict) else {}
    try:
        slate_week = int(slate.get("week"))
    except (TypeError, ValueError) as exc:
        raise ValueError("breakouts board has no slate week") from exc
    if slate_week < active:
        raise ValueError(
            f"breakouts slate week {slate_week} is already over; active week is {active}"
        )
    picks = []
    for pick in board.get("picks") or []:
        if not isinstance(pick, dict):
            continue
        try:
            pick_week = int(pick.get("week", slate_week))
        except (TypeError, ValueError):
            pick_week = slate_week
        if pick_week < active:
            continue
        picks.append(pick)
    updated = dict(board)
    updated["picks"] = picks
    return updated
