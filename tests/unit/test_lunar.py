"""Tests for the lunar package, its API router and the ``oure moon`` command."""

import math
from datetime import UTC, datetime, timedelta, timezone
from unittest.mock import MagicMock, patch

import httpx
import pytest
from click.testing import CliRunner
from fastapi.testclient import TestClient

from oure.api.main import app
from oure.cli.main import cli
from oure.core.exceptions import DataFetchError, LunarError
from oure.lunar.moon import (
    MU_MOON_KM3_S2,
    R_MOON_KM,
    moon_state,
    next_phase,
    phase_name_from_elongation,
)
from oure.lunar.orbiters import (
    fetch_orbiter_state,
    orbiter_from_state_vector,
    parse_horizons_vectors,
)
from oure.lunar.sites import LANDING_SITES, get_site

client = TestClient(app)


def _utc(*args: int) -> datetime:
    return datetime(*args, tzinfo=UTC)


# ── Moon state ──────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "elong, expected",
    [
        (0.0, "New Moon"),
        (359.0, "New Moon"),
        (35.0, "Waxing Crescent"),
        (90.0, "First Quarter"),
        (135.0, "Waxing Gibbous"),
        (180.0, "Full Moon"),
        (225.0, "Waning Gibbous"),
        (270.0, "Last Quarter"),
        (315.0, "Waning Crescent"),
    ],
)
def test_phase_names(elong: float, expected: str) -> None:
    assert phase_name_from_elongation(elong) == expected


def test_moon_state_invariants() -> None:
    s = moon_state(_utc(2026, 11, 12, 12, 0))
    assert 356_000 < s.distance_km < 407_000
    assert 0.0 <= s.illuminated_fraction <= 1.0
    assert s.light_time_s == pytest.approx(s.distance_km / 299_792.458)
    assert 0.48 < s.angular_diameter_deg < 0.57
    assert -29.5 < s.sublunar_lat_deg < 29.5  # Moon's declination never exceeds ~29 deg
    assert -180.0 <= s.sublunar_lon_deg <= 180.0
    assert s.phase_name == "Waxing Crescent"  # 3 days after the 9 Nov 2026 new moon


def test_moon_state_naive_datetime_is_treated_as_utc_and_default_is_now() -> None:
    naive = moon_state(datetime(2026, 11, 12, 12, 0))
    aware = moon_state(_utc(2026, 11, 12, 12, 0))
    assert naive.distance_km == pytest.approx(aware.distance_km)
    assert moon_state().time.tzinfo is not None


def test_moon_state_non_utc_timezone_is_converted() -> None:
    plus5 = datetime(2026, 11, 12, 17, 0, tzinfo=timezone(timedelta(hours=5)))
    assert moon_state(plus5).time == _utc(2026, 11, 12, 12, 0)


def test_to_dict_has_percent_and_name() -> None:
    d = moon_state(_utc(2026, 11, 12, 12, 0)).to_dict()
    assert d["phase_name"] == "Waxing Crescent"
    assert 0.0 <= d["illuminated_percent"] <= 100.0  # type: ignore[operator]


@pytest.mark.parametrize(
    "after, target, published",
    [
        # Published times (UTC): total solar eclipse new moon, total lunar eclipse full moon,
        # and the November 2026 full moon.
        (_utc(2026, 8, 1), 0.0, _utc(2026, 8, 12, 17, 37)),
        (_utc(2025, 9, 1), 180.0, _utc(2025, 9, 7, 18, 9)),
        (_utc(2026, 11, 12), 180.0, _utc(2026, 11, 24, 14, 53)),
    ],
)
def test_next_phase_matches_published_times(
    after: datetime, target: float, published: datetime
) -> None:
    found = next_phase(after, target)
    assert abs((found - published).total_seconds()) < 600


def test_phase_extremes_and_supermoon() -> None:
    full = moon_state(next_phase(_utc(2026, 11, 12), 180.0))
    new = moon_state(next_phase(_utc(2026, 11, 1), 0.0))
    assert full.illuminated_fraction > 0.99
    assert new.illuminated_fraction < 0.01
    assert full.phase_name == "Full Moon"
    assert 360_000 < full.distance_km < 361_500  # 24 Nov 2026 supermoon


def test_quarters_are_between_new_and_full() -> None:
    start = _utc(2026, 11, 10)
    first_q = next_phase(start, 90.0)
    full = next_phase(start, 180.0)
    last_q = next_phase(start, 270.0)
    assert start < first_q < full < last_q
    assert moon_state(first_q).phase_name == "First Quarter"


# ── Sites ───────────────────────────────────────────────────────────────


def test_sites_catalogue_is_sane() -> None:
    names = [s.name for s in LANDING_SITES]
    assert len(names) == len(set(names))
    for s in LANDING_SITES:
        assert -90.0 <= s.lat_deg <= 90.0
        assert -180.0 <= s.lon_deg <= 180.0


def test_get_site_by_name_and_mission_case_insensitive() -> None:
    assert get_site("tranquility base").mission == "Apollo 11"
    assert get_site("APOLLO 17").name == "Taurus-Littrow"
    assert get_site("Tranquility Base").to_dict()["lat_deg"] == pytest.approx(0.67)


def test_get_site_unknown_raises() -> None:
    with pytest.raises(LunarError):
        get_site("Atlantis")


# ── Orbit geometry ──────────────────────────────────────────────────────


def test_circular_orbit_100_km() -> None:
    r = R_MOON_KM + 100.0
    v = math.sqrt(MU_MOON_KM3_S2 / r)
    o = orbiter_from_state_vector(
        "TEST", _utc(2026, 1, 1), (r, 0.0, 0.0), (0.0, v, 0.0)
    )
    assert o.altitude_km == pytest.approx(100.0)
    assert o.speed_km_s == pytest.approx(v)
    assert o.eccentricity == pytest.approx(0.0, abs=1e-9)
    assert o.semi_major_axis_km == pytest.approx(r)
    expected_min = 2 * math.pi * math.sqrt(r**3 / MU_MOON_KM3_S2) / 60.0
    assert o.period_min == pytest.approx(expected_min)
    assert 117.0 < o.period_min < 118.5  # a 100 km lunar orbit takes about 118 minutes
    assert o.to_dict()["altitude_km"] == pytest.approx(100.0)


def test_elliptical_orbit_eccentricity() -> None:
    rp, ra = R_MOON_KM + 100.0, R_MOON_KM + 1000.0
    a = 0.5 * (rp + ra)
    vp = math.sqrt(MU_MOON_KM3_S2 * (2.0 / rp - 1.0 / a))
    o = orbiter_from_state_vector(
        "TEST", _utc(2026, 1, 1), (rp, 0.0, 0.0), (0.0, vp, 0.0)
    )
    assert o.semi_major_axis_km == pytest.approx(a)
    assert o.eccentricity == pytest.approx((ra - rp) / (ra + rp))
    assert o.altitude_km == pytest.approx(100.0)


def test_unbound_and_zero_position_raise() -> None:
    with pytest.raises(LunarError):
        orbiter_from_state_vector("X", _utc(2026, 1, 1), (2000.0, 0, 0), (0, 5.0, 0))
    with pytest.raises(LunarError):
        orbiter_from_state_vector("X", _utc(2026, 1, 1), (0, 0, 0), (0, 1.0, 0))


# ── Horizons parsing and client (mocked, no network) ────────────────────

# Synthetic reply laid out like a Horizons VECTORS/CSV table (VEC_TABLE=2).
_R, _V = 1837.4, math.sqrt(MU_MOON_KM3_S2 / 1837.4)
SAMPLE_RESULT = (
    "header text\n$$SOE\n"
    f"2461000.500000000, A.D. 2026-Nov-12 00:00:00.0000, {_R}, 0.0, 0.0, 0.0, {_V}, 0.0,\n"
    "$$EOE\nfooter\n"
)


def test_parse_horizons_vectors() -> None:
    r, v = parse_horizons_vectors(SAMPLE_RESULT)
    assert r == pytest.approx((_R, 0.0, 0.0))
    assert v == pytest.approx((0.0, _V, 0.0))


@pytest.mark.parametrize(
    "text",
    ["no table here", "$$SOE\n\n$$EOE", "$$SOE\n1, date, a, b, c, d, e, f,\n$$EOE"],
)
def test_parse_horizons_vectors_errors(text: str) -> None:
    with pytest.raises(DataFetchError):
        parse_horizons_vectors(text)


def _mock_client(handler) -> httpx.Client:
    return httpx.Client(transport=httpx.MockTransport(handler))


def test_fetch_orbiter_state_builds_request_and_parses() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen.update(dict(request.url.params))
        return httpx.Response(200, json={"result": SAMPLE_RESULT})

    o = fetch_orbiter_state("lro", _utc(2026, 11, 12), client=_mock_client(handler))
    assert seen["COMMAND"] == "'-85'"
    assert seen["CENTER"] == "'500@301'"
    assert seen["START_TIME"] == "'2026-11-12 00:00'"
    assert o.name == "LRO"
    assert o.altitude_km == pytest.approx(1837.4 - R_MOON_KM)


def test_fetch_orbiter_state_uses_and_closes_own_client() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"result": SAMPLE_RESULT})

    real_client = _mock_client(handler)
    with patch("oure.lunar.orbiters.httpx.Client", return_value=real_client):
        o = fetch_orbiter_state("LRO")
    assert o.name == "LRO"
    assert real_client.is_closed


def test_fetch_orbiter_state_errors() -> None:
    with pytest.raises(LunarError):
        fetch_orbiter_state("NOPE")

    def server_error(request: httpx.Request) -> httpx.Response:
        return httpx.Response(500, text="boom")

    with pytest.raises(DataFetchError):
        fetch_orbiter_state("LRO", client=_mock_client(server_error))

    def not_json(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html>")

    with pytest.raises(DataFetchError):
        fetch_orbiter_state("LRO", client=_mock_client(not_json))


# ── API ─────────────────────────────────────────────────────────────────


def test_api_moon_now_and_time_parameter() -> None:
    r = client.get("/moon/now", params={"time": "2026-11-12T12:00:00Z"})
    assert r.status_code == 200
    assert r.json()["phase_name"] == "Waxing Crescent"
    assert client.get("/moon/now").status_code == 200
    assert (
        client.get("/moon/now", params={"time": "2026-11-12T12:00:00"}).status_code
        == 200
    )
    assert client.get("/moon/now", params={"time": "garbage"}).status_code == 422


def test_api_next_phase() -> None:
    r = client.get(
        "/moon/next-phase", params={"phase": "full", "after": "2026-11-12T00:00:00Z"}
    )
    assert r.status_code == 200
    assert r.json()["time"].startswith("2026-11-24T14:5")
    assert client.get("/moon/next-phase", params={"phase": "bogus"}).status_code == 422


def test_api_sites_and_orbiters_list() -> None:
    sites = client.get("/moon/sites").json()
    assert any(s["mission"] == "Apollo 11" for s in sites)
    assert client.get("/moon/orbiters").json()[0]["name"] == "LRO"


def test_api_orbiter_state_paths() -> None:
    r = _R
    state = orbiter_from_state_vector("LRO", _utc(2026, 11, 12), (r, 0, 0), (0, _V, 0))
    with patch("oure.api.moon.fetch_orbiter_state", return_value=state):
        ok = client.get("/moon/orbiters/LRO")
    assert ok.status_code == 200
    assert ok.json()["name"] == "LRO"
    assert client.get("/moon/orbiters/UNKNOWN").status_code == 404
    with patch("oure.api.moon.fetch_orbiter_state", side_effect=DataFetchError("down")):
        assert client.get("/moon/orbiters/LRO").status_code == 502


# ── CLI ─────────────────────────────────────────────────────────────────


@pytest.fixture
def runner() -> CliRunner:
    return CliRunner()


@patch("oure.cli.main.OUREContext")
def test_cli_moon(mock_ctx, runner: CliRunner) -> None:
    mock_ctx.return_value = MagicMock()
    result = runner.invoke(
        cli,
        [
            "--st-username",
            "u",
            "--st-password",
            "p",
            "moon",
            "--time",
            "2026-11-12T12:00:00Z",
            "--sites",
        ],
    )
    assert result.exit_code == 0, result.output
    assert "Waxing Crescent" in result.output
    assert "Tranquility Base" in result.output
    assert "Next full" in result.output


@patch("oure.cli.main.OUREContext")
def test_cli_moon_bad_time(mock_ctx, runner: CliRunner) -> None:
    mock_ctx.return_value = MagicMock()
    result = runner.invoke(
        cli, ["--st-username", "u", "--st-password", "p", "moon", "--time", "nope"]
    )
    assert result.exit_code == 2


@patch("oure.cli.main.OUREContext")
def test_cli_moon_orbiter(mock_ctx, runner: CliRunner) -> None:
    mock_ctx.return_value = MagicMock()
    state = orbiter_from_state_vector("LRO", _utc(2026, 11, 12), (_R, 0, 0), (0, _V, 0))
    base = ["--st-username", "u", "--st-password", "p", "moon", "--orbiter", "LRO"]
    with patch("oure.cli.cmd_moon.fetch_orbiter_state", return_value=state):
        ok = runner.invoke(cli, base)
    assert ok.exit_code == 0, ok.output
    assert "LRO" in ok.output and "period" in ok.output
    with patch(
        "oure.cli.cmd_moon.fetch_orbiter_state", side_effect=DataFetchError("down")
    ):
        bad = runner.invoke(cli, base)
    assert bad.exit_code == 1
