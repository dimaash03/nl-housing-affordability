"""Offline tests for the Q4 scenario formulas and config (nl_housing.scenarios)."""

from __future__ import annotations

import copy
import math
from pathlib import Path

import pandas as pd
import pytest
import yaml

from nl_housing import scenarios as sc

REPO_CONFIG = sc.scenarios_config_path()


@pytest.fixture
def raw_config() -> dict:
    with REPO_CONFIG.open(encoding="utf-8") as fh:
        return yaml.safe_load(fh)


def test_repo_config_is_valid() -> None:
    params = sc.load_scenarios()
    assert params.reference_rate_pct in params.rate_grid_pct
    assert params.reference_savings_rate in params.savings_rate_grid
    assert {p.key for p in params.profiles} >= {"starter", "standard"}


def test_annuity_textbook_value() -> None:
    # 100 000 at 5 % for 30 years: the standard textbook annuity is 536.82 per month.
    assert sc.annuity_monthly_payment(100_000, 5.0, 30) == pytest.approx(536.82, abs=0.01)


def test_annuity_zero_rate_is_straight_line() -> None:
    assert sc.annuity_monthly_payment(360_000, 0.0, 30) == pytest.approx(1_000.0)


def test_annuity_repays_the_loan() -> None:
    loan, rate, years = 400_000.0, 4.0, 30
    pay = sc.annuity_monthly_payment(loan, rate, years)
    balance = loan
    for _ in range(12 * years):
        balance = balance * (1 + rate / 100 / 12) - pay
    assert abs(balance) < 1e-6


def test_annuity_keeps_series_index() -> None:
    loans = pd.Series([100_000.0, 200_000.0], index=["a", "b"])
    out = sc.annuity_monthly_payment(loans, pd.Series([5.0, 5.0], index=["a", "b"]), 30)
    assert list(out.index) == ["a", "b"]
    assert out["b"] == pytest.approx(2 * out["a"])


def test_payment_share_and_saving_years() -> None:
    assert sc.payment_to_income_pct(1_000, 40_000) == pytest.approx(30.0)
    assert sc.upfront_cost_eur(400_000, 0.02, 5_000) == pytest.approx(13_000)
    assert sc.saving_years(13_000, 40_000, 0.10) == pytest.approx(3.25)


def test_rate_for_payment_share_inverts_the_annuity() -> None:
    price, income = 450_000.0, 40_000.0
    target = sc.payment_to_income_pct(sc.annuity_monthly_payment(price, 3.7, 30), income)
    assert sc.rate_for_payment_share(price, income, target, 30) == pytest.approx(3.7, abs=1e-9)


def test_rate_for_payment_share_unreachable_target_is_nan() -> None:
    # At 0 % the payment is price / 360 per month = 37.5 % of income; a 30 % target cannot be met.
    assert math.isnan(sc.rate_for_payment_share(450_000, 40_000, 30.0, 30))


def test_rate_grid_frame_shape_and_monotonic() -> None:
    params = sc.load_scenarios()
    df = pd.DataFrame(
        {"g": ["x", "y"], "avg_sale_price_eur": [300_000.0, 500_000.0], "median_disposable_income_eur": [40_000.0] * 2}
    )
    out = sc.rate_grid_frame(df, params)
    assert len(out) == 2 * len(params.rate_grid_pct)
    for _, part in out.groupby("g"):
        assert part.sort_values("rate_pct")["payment_to_income_pct"].is_monotonic_increasing


def test_upfront_frame_profiles_and_savings() -> None:
    params = sc.load_scenarios()
    df = pd.DataFrame(
        {
            "year": [2024],
            "avg_sale_price_eur": [400_000.0],
            "median_disposable_income_eur": [40_000.0],
            "cpi_2025_index": [100.0],
        }
    )
    out = sc.upfront_frame(df, params)
    assert len(out) == len(params.profiles) * len(params.savings_rate_grid)
    starter = out[out["profile"] == "starter"]
    standard = out[out["profile"] == "standard"]
    assert starter["exemption_applies"].all()
    assert (standard["upfront_cost_eur"].to_numpy() > starter["upfront_cost_eur"].to_numpy()).all()


def _starter() -> sc.BuyerProfile:
    return sc.load_scenarios().profile("starter")


def test_starter_exemption_respects_price_cap_and_first_year() -> None:
    starter = _starter()
    # 2024 cap is EUR 510 000 (config/scenarios.yaml): at the cap exempt, above it the fallback rate.
    assert starter.tax_rate(510_000.0, 2024) == 0.0
    assert starter.tax_rate(516_000.0, 2024) == pytest.approx(0.02)
    # No exemption before 2021.
    assert starter.tax_rate(200_000.0, 2020) == pytest.approx(0.02)
    rates = starter.tax_rate(pd.Series([300_000.0, 600_000.0]), pd.Series([2025, 2025]))
    assert rates.tolist() == [0.0, pytest.approx(0.02)]


def test_other_costs_are_cpi_adjusted() -> None:
    params = sc.load_scenarios()
    df = pd.DataFrame(
        {
            "year": [2011, 2025],
            "avg_sale_price_eur": [200_000.0, 200_000.0],
            "median_disposable_income_eur": [30_000.0, 30_000.0],
            "cpi_2025_index": [70.0, 100.0],
        }
    )
    out = sc.upfront_frame(df, params).query("profile == 'standard'").drop_duplicates("year").set_index("year")
    assert out.loc[2025, "other_costs_eur"] == pytest.approx(params.other_costs_eur)
    assert out.loc[2011, "other_costs_eur"] == pytest.approx(0.7 * params.other_costs_eur)


@pytest.mark.parametrize(
    ("section", "key", "value"),
    [
        ("mortgage", "rate_grid_pct", [4.0, 3.0]),
        ("mortgage", "reference_rate_pct", 4.25),
        ("mortgage", "term_years", 0),
        ("upfront_costs", "other_costs_eur", -1),
        ("upfront_costs", "other_costs_price_year", 2024),
        ("upfront_costs", "reference_savings_rate", 0.2),
        ("upfront_costs", "savings_rate_grid", [0.1, 1.5]),
    ],
)
def test_invalid_config_is_rejected(raw_config: dict, section: str, key: str, value: object) -> None:
    bad = copy.deepcopy(raw_config)
    bad[section][key] = value
    with pytest.raises(ValueError):
        sc.parse_scenarios(bad)


def test_historical_rates_not_configured_returns_none() -> None:
    assert sc.load_historical_rates(sc.load_scenarios().historical_rates) is None


def test_historical_rates_yearly_mean(tmp_path: Path) -> None:
    (tmp_path / "rates.csv").write_text(
        "period;series;rate\n2023-01;total;4,0\n2023-02;total;5,0\n2023-01;10y;9,9\n2024-01;total;3,5\n",
        encoding="utf-8",
    )
    spec = sc.HistoricalRatesSpec(
        file="rates.csv",
        source="test",
        downloaded_on="2026-11-28",
        date_column="period",
        rate_column="rate",
        series_column="series",
        series_value="total",
        sep=";",
        decimal=",",
    )
    out = sc.load_historical_rates(spec, root=tmp_path)
    assert out is not None
    assert out.set_index("year")["rate_pct"].to_dict() == {2023: pytest.approx(4.5), 2024: pytest.approx(3.5)}
    assert out.set_index("year")["months"].to_dict() == {2023: 2, 2024: 1}


def test_historical_rates_duplicate_periods_rejected(tmp_path: Path) -> None:
    (tmp_path / "rates.csv").write_text("period,rate\n2023-01,4.0\n2023-01,5.0\n", encoding="utf-8")
    spec = sc.HistoricalRatesSpec("rates.csv", None, None, "period", "rate", None, None)
    with pytest.raises(ValueError, match="more than one rate"):
        sc.load_historical_rates(spec, root=tmp_path)
