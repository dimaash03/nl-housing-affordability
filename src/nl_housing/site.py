"""Build the data file of the static website (``site/``) from the exported marts.

The website answers the business questions in the browser without a server, so it can be hosted on GitHub
Pages. Its only input is ``site/data/site_data.json``, written by this module from the Parquet files of
``make export`` (``data/processed/marts/*.parquet``). Every number on the site is either a value from the marts
or computed here from them (D-041): the page itself only filters, sorts and draws.

Layout of the JSON (arrays under ``series`` are aligned with ``meta.years``)::

    meta           years, base / headline / latest year, preliminary years, sources, generated_at
    headline       key figures for the hero section (both income bases)
    groups         NL, G4 vs Rest of NL (two- and three-way split), provinces: yearly series
    municipalities one entry per 2026 municipality: attributes + yearly series

Usage::

    python -m nl_housing.site          # after `make export`; then `make serve-site`
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb
import yaml

from nl_housing import config
from nl_housing.export import export_dir

logger = logging.getLogger(__name__)

MART_FILES = ("dim_municipality", "dim_province", "dim_year", "fct_affordability", "fct_group_affordability")

#: CBS tables shown as sources on the site (ids as in ``config/cbs_tables.yaml``).
SOURCE_TABLE_IDS = ("83625NED", "86380NED", "86141NED", "86247NED", "70072ned", "85792NED")

REPO_URL = "https://github.com/dimaash03/nl-housing-affordability"

#: Group types of ``fct_group_affordability`` and the key prefix used on the site.
GROUP_TYPES = ("nl", "region_group", "region_group_3", "province")


def site_dir(root: Path = config.REPO_ROOT) -> Path:
    """Folder of the static website (``site/``)."""
    return root / "site"


def site_data_path(root: Path = config.REPO_ROOT) -> Path:
    """Location of the generated data file (``site/data/site_data.json``)."""
    return site_dir(root) / "data" / "site_data.json"


def _round(value: Any, digits: int) -> float | int | None:
    """Round a number for the JSON; ``None`` / NaN become ``None`` (``null``)."""
    if value is None:
        return None
    if isinstance(value, float) and math.isnan(value):
        return None
    if digits == 0:
        return int(round(value))
    return round(float(value), digits)


def _connect(marts_dir: Path) -> duckdb.DuckDBPyConnection:
    """In-memory DuckDB with one view per mart Parquet file."""
    missing = [name for name in MART_FILES if not (marts_dir / f"{name}.parquet").exists()]
    if missing:
        raise FileNotFoundError(f"missing mart export(s) in {marts_dir}: {', '.join(missing)}; run `make export` first")
    con = duckdb.connect()
    for name in MART_FILES:
        path = (marts_dir / f"{name}.parquet").as_posix().replace("'", "''")
        con.execute(f"create view {name} as select * from read_parquet('{path}')")
    return con


def _years(con: duckdb.DuckDBPyConnection) -> dict[str, Any]:
    """Year axis and the special years (base, latest final = headline, latest, preliminary)."""
    rows = con.execute(
        """
        select year, year_label, is_preliminary, is_latest_final_year, is_latest_data_year
        from dim_year
        where has_pti_data
        order by year
        """
    ).fetchall()
    if not rows:
        raise ValueError("dim_year has no year with PTI data")
    years = [r[0] for r in rows]
    headline = [r[0] for r in rows if r[3]]
    latest = [r[0] for r in rows if r[4]]
    return {
        "years": years,
        "year_labels": [r[1] for r in rows],
        "preliminary_years": [r[0] for r in rows if r[2]],
        "base_year": years[0],
        "headline_year": headline[0] if headline else years[-1],
        "latest_year": latest[0] if latest else years[-1],
    }


def _series(rows: list[tuple], years: list[int], columns: dict[str, tuple[int, int]]) -> dict[str, list]:
    """Yearly arrays aligned with ``years``; ``columns`` maps output name -> (row index, digits).

    ``digits`` < 0 marks a boolean column. Years without a row become ``None``.
    """
    by_year = {row[0]: row for row in rows}
    out: dict[str, list] = {}
    for name, (index, digits) in columns.items():
        values = []
        for year in years:
            row = by_year.get(year)
            raw = None if row is None else row[index]
            if digits < 0:  # boolean flag
                values.append(None if raw is None else bool(raw))
            else:
                values.append(_round(raw, digits))
        out[name] = values
    return out


def _groups(con: duckdb.DuckDBPyConnection, years: list[int]) -> list[dict[str, Any]]:
    """Yearly series of NL, the region groups and the provinces."""
    keys = con.execute(
        """
        select distinct group_type, group_code, group_name, group_sort, group_name_sort
        from fct_group_affordability
        order by group_sort, group_name_sort, group_name
        """
    ).fetchall()
    groups = []
    for group_type, code, name, _, _ in keys:
        if group_type not in GROUP_TYPES:
            continue
        rows = con.execute(
            """
            select year, price_to_income_ratio, price_to_income_owner_ratio, avg_sale_price_eur,
                   median_disposable_income_eur, median_disposable_income_owner_eur,
                   price_growth_since_2011_pct, income_growth_since_2011_pct, households_count,
                   owner_households_count, is_income_approximated
            from fct_group_affordability
            where group_type = ? and group_code = ?
            order by year
            """,
            [group_type, code],
        ).fetchall()
        groups.append(
            {
                "key": f"{group_type}:{code}",
                "type": group_type,
                "code": code,
                "name": name,
                "series": _series(
                    rows,
                    years,
                    {
                        "pti": (1, 2),
                        "pti_owner": (2, 2),
                        "price": (3, 0),
                        "income": (4, 0),
                        "income_owner": (5, 0),
                        "price_growth_pct": (6, 1),
                        "income_growth_pct": (7, 1),
                        "households": (8, 0),
                        "owner_households": (9, 0),
                        "income_approximated": (10, -1),
                    },
                ),
            }
        )
    return groups


def _municipalities(con: duckdb.DuckDBPyConnection, years: list[int]) -> list[dict[str, Any]]:
    """Attributes and yearly series of every municipality on the 2026 map."""
    dims = con.execute(
        """
        select municipality_code, municipality_name, province_code, province_name, is_g4, region_group,
               region_group_3, urbanity_class_label_en, population_2026
        from dim_municipality
        order by municipality_name
        """
    ).fetchall()
    facts: dict[str, list[tuple]] = {}
    for row in con.execute(
        """
        select municipality_code, year, price_to_income_ratio, price_to_income_owner_ratio, avg_sale_price_eur,
               median_disposable_income_eur, median_disposable_income_owner_eur, price_growth_since_2011_pct,
               income_growth_since_2011_pct, pti_rank_desc, pti_owner_rank_desc, households_count,
               is_harmonised, low_reliability
        from fct_affordability
        order by municipality_code, year
        """
    ).fetchall():
        facts.setdefault(row[0], []).append(row[1:])
    out = []
    for code, name, prov_code, prov_name, is_g4, rg, rg3, urbanity, population in dims:
        out.append(
            {
                "code": code,
                "name": name,
                "province_code": prov_code,
                "province": prov_name,
                "is_g4": bool(is_g4),
                "region_group": rg,
                "region_group_3": rg3,
                "urbanity": urbanity,
                "population_2026": _round(population, 0),
                "series": _series(
                    facts.get(code, []),
                    years,
                    {
                        "pti": (1, 2),
                        "pti_owner": (2, 2),
                        "price": (3, 0),
                        "income": (4, 0),
                        "income_owner": (5, 0),
                        "price_growth_pct": (6, 1),
                        "income_growth_pct": (7, 1),
                        "rank": (8, 0),
                        "rank_owner": (9, 0),
                        "households": (10, 0),
                        "harmonised": (11, -1),
                        "low_reliability": (12, -1),
                    },
                ),
            }
        )
    return out


def _headline_for_basis(con: duckdb.DuckDBPyConnection, base: int, year: int, owner: bool) -> dict[str, Any]:
    """Key figures for one income basis: NL PTI change, G4 ÷ Rest of NL ratio, share where prices outgrew."""
    pti = "price_to_income_owner_ratio" if owner else "price_to_income_ratio"
    income = "median_disposable_income_owner_eur" if owner else "median_disposable_income_eur"
    nl = dict(
        con.execute(
            f"select year, {pti} from fct_group_affordability where group_type = 'nl' and year <= ? order by year",
            [year],
        ).fetchall()
    )
    ratio = dict(
        con.execute(
            f"""
            select g4.year, g4.{pti} / rest.{pti}
            from fct_group_affordability g4
            join fct_group_affordability rest
              on rest.year = g4.year and rest.group_type = 'region_group' and rest.group_name = 'Rest of NL'
            where g4.group_type = 'region_group' and g4.group_name = 'G4' and g4.year <= ?
            order by g4.year
            """,
            [year],
        ).fetchall()
    )
    outgrew, total = con.execute(
        f"""
        with base as (
            select municipality_code, avg_sale_price_eur as p0, {income} as i0
            from fct_affordability where year = ?
        )
        select count(*) filter (where f.avg_sale_price_eur / b.p0 > f.{income} / b.i0), count(*)
        from fct_affordability f
        join base b using (municipality_code)
        where f.year = ? and f.{income} is not null and b.i0 is not null
          and f.avg_sale_price_eur is not null and b.p0 is not null
        """,
        [base, year],
    ).fetchone()
    least = con.execute(
        f"""
        select d.municipality_code, d.municipality_name, f.{"pti_owner_rank_desc" if owner else "pti_rank_desc"} as r,
               f.{pti}
        from fct_affordability f join dim_municipality d using (municipality_code)
        where f.year = ? and r is not null
        order by r
        limit 3
        """,
        [year],
    ).fetchall()
    nl_peak_year = max((y for y in nl if nl[y] is not None), key=lambda y: nl[y])
    ratio_peak_year = max((y for y in ratio if ratio[y] is not None), key=lambda y: ratio[y])
    return {
        "nl_pti_base": _round(nl[base], 2),
        "nl_pti_headline": _round(nl[year], 2),
        "nl_pti_change_pct": _round((nl[year] / nl[base] - 1) * 100, 1),
        "nl_pti_peak_year": nl_peak_year,
        "nl_pti_peak": _round(nl[nl_peak_year], 2),
        "g4_vs_rest_base": _round(ratio[base], 2),
        "g4_vs_rest_headline": _round(ratio[year], 2),
        "g4_vs_rest_peak_year": ratio_peak_year,
        "g4_vs_rest_peak": _round(ratio[ratio_peak_year], 2),
        "prices_outgrew_count": outgrew,
        "prices_outgrew_total": total,
        "prices_outgrew_pct": _round(outgrew / total * 100, 0) if total else None,
        "least_affordable_top3": [{"code": c, "name": n, "rank": r, "pti": _round(p, 2)} for c, n, r, p in least],
    }


def _owner_share(con: duckdb.DuckDBPyConnection, year: int) -> dict[str, float | None]:
    """Owner-occupier share of households in the G4 and the Rest of NL (explains the income-basis gap)."""
    rows = con.execute(
        """
        select group_name, owner_households_count / households_count
        from fct_group_affordability
        where group_type = 'region_group' and year = ?
        """,
        [year],
    ).fetchall()
    return {name: _round(share * 100, 0) if share is not None else None for name, share in rows}


def _sources(root: Path) -> list[dict[str, str]]:
    """CBS tables used on the site, with titles from ``config/cbs_tables.yaml``."""
    path = config.resolve_tables_config_path(root)
    titles: dict[str, str] = {}
    if path.exists():
        for table in (yaml.safe_load(path.read_text(encoding="utf-8")) or {}).get("tables", []):
            if isinstance(table, dict) and "id" in table:
                titles[str(table["id"])] = str(table.get("title_en") or table.get("title") or "")
    return [
        {
            "id": table_id,
            "title": titles.get(table_id, ""),
            "url": f"https://opendata.cbs.nl/statline/#/CBS/nl/dataset/{table_id}/table",
        }
        for table_id in SOURCE_TABLE_IDS
    ]


def build_site_data(
    marts_dir: Path | None = None, root: Path = config.REPO_ROOT, generated_at: str | None = None
) -> dict[str, Any]:
    """Read the mart Parquet files and return the website's data as a JSON-serialisable dict."""
    marts_dir = marts_dir or export_dir(root)
    low_reliability = config.load_project_settings(root=root).low_reliability_max_households
    con = _connect(marts_dir)
    try:
        meta = _years(con)
        base, headline = meta["base_year"], meta["headline_year"]
        data = {
            "meta": {
                **meta,
                "generated_at": generated_at or datetime.now(UTC).strftime("%Y-%m-%d"),
                "low_reliability_max_households": low_reliability,
                "repo_url": REPO_URL,
                "sources": _sources(root),
            },
            "headline": {
                "all": _headline_for_basis(con, base, headline, owner=False),
                "owner": _headline_for_basis(con, base, headline, owner=True),
                "owner_share_pct": _owner_share(con, headline),
            },
            "groups": _groups(con, meta["years"]),
            "municipalities": _municipalities(con, meta["years"]),
        }
    finally:
        con.close()
    return data


def write_site_data(root: Path = config.REPO_ROOT, marts_dir: Path | None = None) -> Path:
    """Build the site data and write it to ``site/data/site_data.json`` (compact, stable key order)."""
    data = build_site_data(marts_dir=marts_dir, root=root)
    path = site_data_path(root)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    logger.info(
        "wrote %s (%d municipalities, %d groups, %.0f kB)",
        path.relative_to(root) if path.is_relative_to(root) else path,
        len(data["municipalities"]),
        len(data["groups"]),
        path.stat().st_size / 1024,
    )
    return path


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: ``python -m nl_housing.site``."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--marts-dir", type=Path, default=None, help="folder with the mart Parquet files")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    try:
        write_site_data(marts_dir=args.marts_dir)
    except FileNotFoundError as exc:
        logger.error("%s", exc)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
