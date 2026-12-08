from nflboard.store import load_adjustments, write_json


def test_load_adjustments_skips_partial_week(tmp_path):
    data = tmp_path / "dashboard" / "src" / "data"
    write_json(
        data / "calibration-wk12.json",
        {"week": 12, "partial": False, "adjustments": {"source": "complete"}},
    )
    write_json(
        data / "calibration-wk13.json",
        {"week": 13, "partial": True, "adjustments": {"source": "partial"}},
    )

    assert load_adjustments(tmp_path, 14) == {"source": "complete"}


def test_load_adjustments_uses_latest_complete_week(tmp_path):
    data = tmp_path / "dashboard" / "src" / "data"
    write_json(
        data / "calibration-wk12.json",
        {"week": 12, "partial": False, "adjustments": {"source": "week12"}},
    )
    write_json(
        data / "calibration-wk13.json",
        {"week": 13, "partial": False, "adjustments": {"source": "week13"}},
    )

    assert load_adjustments(tmp_path, 14) == {"source": "week13"}
