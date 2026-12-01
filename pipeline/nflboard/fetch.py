"""Download public nflverse release files. A failed download raises; nothing is invented."""
from __future__ import annotations

import urllib.request
from pathlib import Path

RELEASE = "https://github.com/nflverse/nflverse-data/releases/download"
SOURCES = {
    "games": f"{RELEASE}/schedules/games.csv",
    "stats": f"{RELEASE}/stats_player/stats_player_week_{{season}}.csv",
    "snaps": f"{RELEASE}/snap_counts/snap_counts_{{season}}.csv",
    "pbp": f"{RELEASE}/pbp/play_by_play_{{season}}.parquet",
    "players": f"{RELEASE}/players/players.csv",
}


def cache_dir(root: Path) -> Path:
    path = root / "pipeline" / ".cache"
    path.mkdir(parents=True, exist_ok=True)
    return path


def download(url: str, dest: Path, required: bool) -> Path | None:
    if dest.exists() and dest.stat().st_size > 1000:
        return dest
    dest.parent.mkdir(parents=True, exist_ok=True)
    print(f"downloading {url}")
    try:
        urllib.request.urlretrieve(url, dest)
    except Exception as exc:  # noqa: BLE001 — surface the real failure
        if required:
            raise SystemExit(f"Download failed for {url}: {exc}. No stats were invented.") from exc
        print(f"optional download failed for {url}: {exc}")
        if dest.exists():
            dest.unlink()
        return None
    if dest.stat().st_size < 1000:
        if required:
            raise SystemExit(f"Download failed for {url}: file is only {dest.stat().st_size} bytes.")
        dest.unlink()
        return None
    return dest


def load_espn_ids(path: Path | None) -> dict[str, str]:
    """gsis id → ESPN athlete id. An unreadable file matches on names only."""
    if path is None or not Path(path).exists():
        return {}
    import pandas as pd

    try:
        frame = pd.read_csv(path, usecols=lambda name: name in {"gsis_id", "espn_id"})
    except Exception as exc:  # noqa: BLE001 — ids are optional
        print(f"players.csv could not be read ({exc}). Matching on names only.")
        return {}
    if "gsis_id" not in frame.columns or "espn_id" not in frame.columns:
        return {}
    found = {}
    for gsis, espn in zip(frame["gsis_id"], frame["espn_id"]):
        if pd.isna(gsis) or pd.isna(espn):
            continue
        if isinstance(espn, float) and espn == int(espn):
            text = str(int(espn))
        else:
            text = str(espn).strip()
        if not text or text.lower() == "nan":
            continue
        found[str(gsis)] = text
    return found


def paths_for(season: int, root: Path, cache: Path | None = None, names: tuple[str, ...] | None = None) -> dict[str, Path | None]:
    folder = cache or cache_dir(root)
    out = {}
    for name in names or tuple(SOURCES):
        pattern = SOURCES[name]
        url = pattern.format(season=season)
        filename = url.rsplit("/", 1)[-1]
        required = name in {"games", "stats"}
        out[name] = download(url, folder / filename, required=required)
    return out
