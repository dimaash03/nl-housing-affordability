"""Mortgage-rate and upfront-cost scenarios (business question 4, D-013, D-040).

Pure functions on top of the marts: no data is downloaded here. The parameters live in
``config/scenarios.yaml``; every one of them is a scenario assumption, so the notebook shows each result
over a grid of values instead of a single number.

Formulas (docs/DATA_DICTIONARY.md, *Q4 scenario metrics*)::

    monthly_payment_eur        = L * r / (1 - (1 + r) ** -n)      L = LTV * price, r = rate / 12, n = 12 * term
    payment_to_income_pct      = 100 * 12 * monthly_payment_eur / income
    upfront_cost_eur           = transfer_tax_rate * price + other_costs_eur * cpi_2025_index / 100
    upfront_cost_saving_years  = upfront_cost_eur / (savings_rate * income)

``income`` is the median disposable household income (net of income tax), and the payment is gross of
mortgage-interest tax relief, so the payment share is an upper bound of the net burden (a stated limitation).
A profile with an exemption (the starters' exemption from transfer tax) pays its ``transfer_tax_rate`` only in
years with a price cap and when the price is at or below that cap; otherwise its ``fallback_transfer_tax_rate``.

The optional historical rate series (DNB, downloaded by the owner) is read by :func:`load_historical_rates`
with the column mapping from the config, because the published file format is not known in advance.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import yaml

from nl_housing import config

logger = logging.getLogger(__name__)

SCENARIOS_CONFIG_NAME = "scenarios.yaml"
CPI_BASE_YEAR = 2025  # cpi_2025_index in the marts: yearly average CPI, 2025 = 100


def scenarios_config_path(root: Path = config.REPO_ROOT) -> Path:
    """Location of the scenario parameters (``config/scenarios.yaml``)."""
    return root / config.CONFIG_DIR_NAME / SCENARIOS_CONFIG_NAME


# --- Parameters --------------------------------------------------------------


@dataclass(frozen=True)
class BuyerProfile:
    """One upfront-cost profile (e.g. a starter with the transfer-tax exemption)."""

    key: str
    label: str
    transfer_tax_rate: float
    exemption_price_cap_eur: dict[int, float] | None = None
    fallback_transfer_tax_rate: float | None = None

    def tax_rate(self, price_eur: Any, year: Any) -> Any:
        """Transfer-tax rate this profile pays on a home of ``price_eur`` bought in ``year`` (element-wise)."""
        price = np.asarray(price_eur, dtype=float)
        if self.exemption_price_cap_eur is None:
            out = np.full(price.shape, self.transfer_tax_rate)
        else:
            years = np.broadcast_to(np.asarray(year, dtype=int), price.shape)
            cap = np.array([self.exemption_price_cap_eur.get(int(y), np.nan) for y in years.ravel()]).reshape(
                price.shape
            )
            applies = ~np.isnan(cap) & (price <= np.nan_to_num(cap, nan=-1.0))
            out = np.where(applies, self.transfer_tax_rate, self.fallback_transfer_tax_rate)
        if isinstance(price_eur, pd.Series):
            return pd.Series(out, index=price_eur.index)
        return out.item() if out.ndim == 0 else out


@dataclass(frozen=True)
class HistoricalRatesSpec:
    """Where the optional historical rate file is and how to read it."""

    file: str | None
    source: str | None
    downloaded_on: str | None
    date_column: str | None
    rate_column: str | None
    series_column: str | None
    series_value: str | None
    sep: str = ","
    decimal: str = "."

    @property
    def is_configured(self) -> bool:
        """True when a file and the two required columns are set."""
        return bool(self.file and self.date_column and self.rate_column)


@dataclass(frozen=True)
class ScenarioParams:
    """All scenario parameters, validated."""

    rate_grid_pct: tuple[float, ...]
    term_years: int
    loan_to_value: float
    reference_rate_pct: float
    profiles: tuple[BuyerProfile, ...]
    other_costs_eur: float
    other_costs_price_year: int
    savings_rate_grid: tuple[float, ...]
    reference_savings_rate: float
    historical_rates: HistoricalRatesSpec

    def profile(self, key: str) -> BuyerProfile:
        """Return the profile with this key (``KeyError`` if unknown)."""
        for p in self.profiles:
            if p.key == key:
                return p
        raise KeyError(key)


def parse_scenarios(raw: dict[str, Any]) -> ScenarioParams:
    """Validate the parsed YAML and return :class:`ScenarioParams` (``ValueError`` on a bad value)."""
    m = raw.get("mortgage") or {}
    u = raw.get("upfront_costs") or {}
    h = raw.get("historical_rates") or {}

    grid = tuple(float(x) for x in m.get("rate_grid_pct", []))
    if not grid or any(x <= 0 or x >= 20 for x in grid) or list(grid) != sorted(set(grid)):
        raise ValueError("mortgage.rate_grid_pct must be a non-empty, strictly increasing list of rates in (0, 20) %")
    term = int(m.get("term_years", 0))
    if not 1 <= term <= 50:
        raise ValueError("mortgage.term_years must be between 1 and 50")
    ltv = float(m.get("loan_to_value", 0))
    if not 0 < ltv <= 1.2:
        raise ValueError("mortgage.loan_to_value must be in (0, 1.2]")
    ref_rate = float(m.get("reference_rate_pct", 0))
    if ref_rate not in grid:
        raise ValueError("mortgage.reference_rate_pct must be one of rate_grid_pct")

    profiles_raw = u.get("profiles") or {}
    if not profiles_raw:
        raise ValueError("upfront_costs.profiles must define at least one buyer profile")
    profiles = []
    for key, p in profiles_raw.items():
        rate = float(p.get("transfer_tax_rate", -1))
        if not 0 <= rate < 0.2:
            raise ValueError(f"upfront_costs.profiles.{key}.transfer_tax_rate must be in [0, 0.2)")
        caps_raw = p.get("exemption_price_cap_eur")
        caps = None
        fallback = None
        if caps_raw is not None:
            caps = {int(y): float(c) for y, c in caps_raw.items()}
            if not caps or any(c <= 0 for c in caps.values()):
                raise ValueError(f"upfront_costs.profiles.{key}.exemption_price_cap_eur must map years to caps > 0")
            fallback = float(p.get("fallback_transfer_tax_rate", -1))
            if not 0 <= fallback < 0.2:
                raise ValueError(
                    f"upfront_costs.profiles.{key}.fallback_transfer_tax_rate must be in [0, 0.2) "
                    "when exemption_price_cap_eur is set"
                )
        profiles.append(
            BuyerProfile(
                key=str(key),
                label=str(p.get("label", key)),
                transfer_tax_rate=rate,
                exemption_price_cap_eur=caps,
                fallback_transfer_tax_rate=fallback,
            )
        )

    other = float(u.get("other_costs_eur", -1))
    if other < 0:
        raise ValueError("upfront_costs.other_costs_eur must be >= 0")
    price_year = int(u.get("other_costs_price_year", 0))
    if price_year != CPI_BASE_YEAR:
        raise ValueError(f"upfront_costs.other_costs_price_year must be {CPI_BASE_YEAR} (the base of cpi_2025_index)")
    s_grid = tuple(float(x) for x in u.get("savings_rate_grid", []))
    if not s_grid or any(not 0 < x < 1 for x in s_grid) or list(s_grid) != sorted(set(s_grid)):
        raise ValueError("upfront_costs.savings_rate_grid must be a strictly increasing list in (0, 1)")
    ref_s = float(u.get("reference_savings_rate", 0))
    if ref_s not in s_grid:
        raise ValueError("upfront_costs.reference_savings_rate must be one of savings_rate_grid")

    hist = HistoricalRatesSpec(
        file=h.get("file"),
        source=h.get("source"),
        downloaded_on=None if h.get("downloaded_on") is None else str(h.get("downloaded_on")),
        date_column=h.get("date_column"),
        rate_column=h.get("rate_column"),
        series_column=h.get("series_column"),
        series_value=None if h.get("series_value") is None else str(h.get("series_value")),
        sep=str(h.get("sep", ",")),
        decimal=str(h.get("decimal", ".")),
    )
    return ScenarioParams(
        rate_grid_pct=grid,
        term_years=term,
        loan_to_value=ltv,
        reference_rate_pct=ref_rate,
        profiles=tuple(profiles),
        other_costs_eur=other,
        other_costs_price_year=price_year,
        savings_rate_grid=s_grid,
        reference_savings_rate=ref_s,
        historical_rates=hist,
    )


def load_scenarios(path: Path | None = None) -> ScenarioParams:
    """Read and validate ``config/scenarios.yaml``."""
    path = path or scenarios_config_path()
    with path.open(encoding="utf-8") as fh:
        raw = yaml.safe_load(fh) or {}
    params = parse_scenarios(raw)
    logger.info("Loaded scenario parameters from %s", path)
    return params


# --- Formulas ----------------------------------------------------------------


def annuity_monthly_payment(loan_eur: Any, rate_pct: Any, term_years: int) -> Any:
    """Monthly annuity payment for a loan at a nominal yearly rate (% per year), compounded monthly.

    Works element-wise on scalars, NumPy arrays and pandas Series. A rate of 0 gives ``loan / n``.
    """
    loan = np.asarray(loan_eur, dtype=float)
    r = np.asarray(rate_pct, dtype=float) / 100 / 12
    n = 12 * term_years
    with np.errstate(divide="ignore", invalid="ignore"):
        payment = np.where(r == 0, loan / n, loan * r / (1 - (1 + r) ** -n))
    if isinstance(loan_eur, pd.Series):
        return pd.Series(payment, index=loan_eur.index)
    return payment.item() if payment.ndim == 0 else payment


def payment_to_income_pct(monthly_payment_eur: Any, income_eur: Any) -> Any:
    """Yearly mortgage payment as % of yearly income."""
    return 100 * 12 * monthly_payment_eur / income_eur


def upfront_cost_eur(price_eur: Any, transfer_tax_rate: float, other_costs_eur: float) -> Any:
    """Costs the buyer has to pay from savings: transfer tax on the price plus fixed other costs."""
    return transfer_tax_rate * price_eur + other_costs_eur


def other_costs_nominal_eur(other_costs_eur: float, cpi_2025_index: Any) -> Any:
    """Other upfront costs, given in 2025 euro, expressed in euro of the year with this CPI (2025 = 100)."""
    return other_costs_eur * cpi_2025_index / 100


def saving_years(cost_eur: Any, income_eur: Any, savings_rate: float) -> Any:
    """Years needed to save ``cost_eur`` when ``savings_rate`` of the yearly income is put aside."""
    return cost_eur / (savings_rate * income_eur)


def rate_for_payment_share(
    price_eur: float, income_eur: float, target_pct: float, term_years: int, loan_to_value: float = 1.0
) -> float:
    """Mortgage rate (% per year) at which the payment is ``target_pct`` % of income.

    Solved by bisection on [0, 30] %; the payment is strictly increasing in the rate. Returns NaN when even a
    0 % rate gives a larger share than the target (the price alone is too high for that share).
    """
    loan = loan_to_value * price_eur

    def share(rate: float) -> float:
        return payment_to_income_pct(annuity_monthly_payment(loan, rate, term_years), income_eur)

    lo, hi = 0.0, 30.0
    if share(lo) > target_pct:
        return float("nan")
    if share(hi) < target_pct:
        return float("inf")
    for _ in range(100):
        mid = (lo + hi) / 2
        if share(mid) < target_pct:
            lo = mid
        else:
            hi = mid
    return (lo + hi) / 2


# --- Frames for the notebook -----------------------------------------------


def rate_grid_frame(
    df: pd.DataFrame,
    params: ScenarioParams,
    price_col: str = "avg_sale_price_eur",
    income_col: str = "median_disposable_income_eur",
) -> pd.DataFrame:
    """Cross ``df`` (one row per region x year) with the rate grid and add payment columns.

    Adds ``rate_pct``, ``loan_eur``, ``monthly_payment_eur`` and ``payment_to_income_pct``.
    """
    grid = pd.DataFrame({"rate_pct": list(params.rate_grid_pct)})
    out = df.merge(grid, how="cross")
    out["loan_eur"] = params.loan_to_value * out[price_col]
    out["monthly_payment_eur"] = annuity_monthly_payment(out["loan_eur"], out["rate_pct"], params.term_years)
    out["payment_to_income_pct"] = payment_to_income_pct(out["monthly_payment_eur"], out[income_col])
    return out


def upfront_frame(
    df: pd.DataFrame,
    params: ScenarioParams,
    price_col: str = "avg_sale_price_eur",
    income_col: str = "median_disposable_income_eur",
    year_col: str = "year",
    cpi_col: str = "cpi_2025_index",
) -> pd.DataFrame:
    """Cross ``df`` with every buyer profile and savings rate and add the saving-years columns.

    Adds ``transfer_tax_rate`` (the rate the profile pays on that price in that year), ``exemption_applies``,
    ``other_costs_eur`` (CPI-adjusted to the year), ``upfront_cost_eur`` and ``upfront_cost_saving_years``.
    """
    sav = pd.DataFrame({"savings_rate": list(params.savings_rate_grid)})
    parts = []
    for p in params.profiles:
        part = df.assign(profile=p.key, profile_label=p.label)
        part["transfer_tax_rate"] = p.tax_rate(part[price_col], part[year_col])
        part["exemption_applies"] = (
            part["transfer_tax_rate"] == p.transfer_tax_rate if p.exemption_price_cap_eur is not None else False
        )
        parts.append(part)
    out = pd.concat(parts, ignore_index=True).merge(sav, how="cross")
    out["other_costs_eur"] = other_costs_nominal_eur(params.other_costs_eur, out[cpi_col])
    out["upfront_cost_eur"] = upfront_cost_eur(out[price_col], out["transfer_tax_rate"], out["other_costs_eur"])
    out["upfront_cost_saving_years"] = saving_years(out["upfront_cost_eur"], out[income_col], out["savings_rate"])
    return out


# --- Historical rates (optional) --------------------------------------------


def load_historical_rates(spec: HistoricalRatesSpec, root: Path = config.REPO_ROOT) -> pd.DataFrame | None:
    """Read the owner's DNB download and return yearly mean rates, or ``None`` when not configured.

    Returns one row per calendar year with ``year``, ``rate_pct`` (mean of the monthly rates) and
    ``months`` (number of monthly observations in that year). The file itself is never modified.
    """
    if not spec.is_configured:
        logger.info("historical_rates not configured in %s; skipping", SCENARIOS_CONFIG_NAME)
        return None
    path = root / str(spec.file)
    if not path.exists():
        raise FileNotFoundError(f"historical_rates.file not found: {path}")
    raw = pd.read_csv(path, sep=spec.sep, decimal=spec.decimal)
    missing = [c for c in (spec.date_column, spec.rate_column, spec.series_column) if c and c not in raw.columns]
    if missing:
        raise ValueError(f"columns {missing} not in {path.name}; columns are {list(raw.columns)}")
    if spec.series_column:
        raw = raw[raw[spec.series_column].astype(str).str.strip() == spec.series_value]
        if raw.empty:
            raise ValueError(f"no rows with {spec.series_column} == {spec.series_value!r} in {path.name}")
    monthly = pd.DataFrame(
        {
            "period": pd.to_datetime(raw[spec.date_column].astype(str).str.strip(), errors="raise"),
            "rate_pct": pd.to_numeric(raw[spec.rate_column], errors="coerce"),
        }
    ).dropna(subset=["rate_pct"])
    if monthly["period"].duplicated().any():
        raise ValueError("more than one rate per period: set series_column / series_value")
    yearly = (
        monthly.assign(year=monthly["period"].dt.year)
        .groupby("year", as_index=False)
        .agg(rate_pct=("rate_pct", "mean"), months=("rate_pct", "size"))
    )
    logger.info("Read %d monthly rates (%d years) from %s", len(monthly), len(yearly), path.name)
    return yearly
