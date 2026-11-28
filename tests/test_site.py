"""Offline tests for nl_housing.site (tiny synthetic mart Parquet files, no CBS data)."""

from __future__ import annotations

import json
from pathlib import Path

import duckdb
import pytest

from nl_housing import site

CONFIG_YAML = """
project:
  analysis_years: [2011, 2013]
  target_municipal_boundaries: 2026
  randstad_g4: [GM0363, GM0599, GM0518, GM0344]
  randstad_provinces: [PV26, PV27, PV28]
  low_reliability_max_households: 5000
tables:
  - id: 83625NED
    name: avg_sale_price_region
    title_en: "Existing own homes; average purchase prices, region"
"""

# Three municipalities, three years (2013 preliminary). GM0001 has no rank in 2011 (low reliability).
FACTS = [
    # code, year, price, income, income_owner, pti, pti_owner, price_g, income_g, rank, rank_owner, hh, harm, low_rel
    ("GM0363", 2011, 300000.0, 30000.0, 40000.0, 10.0, 7.5, 0.0, 0.0, 1, 1, 400000, False, False),
    ("GM0363", 2012, 330000.0, 31000.0, 41000.0, 10.646, 8.05, 10.0, 3.3, 1, 1, 401000, False, False),
    ("GM0363", 2013, 360000.0, 32000.0, 42000.0, 11.25, 8.57, 20.0, 6.7, 1, 1, 402000, True, False),
    ("GM0002", 2011, 200000.0, 32000.0, 44000.0, 6.25, 4.55, 0.0, 0.0, 2, 2, 50000, False, False),
    ("GM0002", 2012, 205000.0, 34000.0, 46000.0, 6.03, 4.46, 2.5, 6.25, 2, 2, 50000, False, False),
    ("GM0002", 2013, 210000.0, 36000.0, 48000.0, 5.83, 4.38, 5.0, 12.5, 3, 3, 50000, False, False),
    ("GM0001", 2011, 250000.0, 33000.0, 45000.0, 7.58, 5.56, 0.0, 0.0, None, None, 4000, False, True),
    ("GM0001", 2012, 260000.0, 33500.0, 45500.0, 7.76, 5.71, 4.0, 1.5, 3, 3, 5100, False, False),
    ("GM0001", 2013, 300000.0, 34000.0, None, 8.82, None, 20.0, 3.0, 2, None, 5200, False, False),
]

GROUPS = [
    # type, code, name, sort, year, pti, pti_owner, hh, owner_hh
    ("nl", "NL01", "Netherlands", 0, 2011, 7.0, 5.0, 1000.0, 600.0),
    ("nl", "NL01", "Netherlands", 0, 2012, 8.0, 5.5, 1000.0, 600.0),
    ("nl", "NL01", "Netherlands", 0, 2013, 7.5, 5.2, 1000.0, 600.0),
    ("region_group", "G4", "G4", 1, 2011, 10.0, 6.0, 400.0, 100.0),
    ("region_group", "G4", "G4", 1, 2012, 12.0, 6.6, 400.0, 100.0),
    ("region_group", "G4", "G4", 1, 2013, 11.0, 6.5, 400.0, 160.0),
    ("region_group", "REST_NL", "Rest of NL", 2, 2011, 8.0, 5.0, 600.0, 300.0),
    ("region_group", "REST_NL", "Rest of NL", 2, 2012, 8.0, 5.5, 600.0, 300.0),
    ("region_group", "REST_NL", "Rest of NL", 2, 2013, 10.0, 5.0, 600.0, 390.0),
    ("province", "PV27", "Noord-Holland", 10, 2011, 9.0, 6.0, 500.0, 250.0),
]


def _write_marts(marts: Path) -> None:
    marts.mkdir(parents=True)
    con = duckdb.connect()
    con.execute(
        """
        create table dim_year as
        select * from (values
          (2011, '2011', false, true, true, true, true),
          (2012, '2012', false, true, true, true, false),
          (2013, '2013*', true, true, true, false, false)
        ) t(year, year_label, is_preliminary, has_pti_data, x1, x2, x3)
        """
    )
    con.execute(
        """
        create or replace table dim_year as
        select year, year_label, is_preliminary, has_pti_data,
               year = 2013 as is_latest_data_year, year = 2012 as is_latest_final_year
        from dim_year
        """
    )
    con.execute(
        """
        create table dim_municipality as select * from (values
          ('GM0363', 'Amsterdam', 'PV27', 'Noord-Holland', true, 'G4', 'G4', 'Very strongly urban', 900000),
          ('GM0002', 'Beta', 'PV20', 'Groningen', false, 'Rest of NL', 'Rest of NL', 'Not urban', 120000),
          ('GM0001', 'Alpha', 'PV26', 'Utrecht', false, 'Rest of NL', 'Rest of Randstad provinces', 'Not urban', 11000)
        ) t(municipality_code, municipality_name, province_code, province_name, is_g4, region_group, region_group_3,
            urbanity_class_label_en, population_2026)
        """
    )
    con.execute("create table dim_province as select 'PV27' as province_code")
    con.execute(
        """
        create table fct_affordability (
          municipality_code varchar, year integer, avg_sale_price_eur double, median_disposable_income_eur double,
          median_disposable_income_owner_eur double, price_to_income_ratio double, price_to_income_owner_ratio double,
          price_growth_since_2011_pct double, income_growth_since_2011_pct double, pti_rank_desc bigint,
          pti_owner_rank_desc bigint, households_count bigint, is_harmonised boolean, low_reliability boolean)
        """
    )
    con.executemany("insert into fct_affordability values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)", FACTS)
    con.execute(
        """
        create table fct_group_affordability (
          group_type varchar, group_code varchar, group_name varchar, group_sort integer, year integer,
          price_to_income_ratio double, price_to_income_owner_ratio double, households_count double,
          owner_households_count double)
        """
    )
    con.executemany("insert into fct_group_affordability values (?,?,?,?,?,?,?,?,?)", GROUPS)
    con.execute(
        """
        create or replace table fct_group_affordability as
        select *, group_sort as group_name_sort, 100000.0 as avg_sale_price_eur,
               30000.0 as median_disposable_income_eur,
               40000.0 as median_disposable_income_owner_eur, 0.0 as price_growth_since_2011_pct,
               0.0 as income_growth_since_2011_pct, false as is_income_approximated
        from fct_group_affordability
        """
    )
    for name in site.MART_FILES:
        con.execute(f"copy {name} to '{(marts / f'{name}.parquet').as_posix()}' (format parquet)")
    con.close()


@pytest.fixture()
def repo(tmp_path: Path) -> Path:
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "cbs_tables.yaml").write_text(CONFIG_YAML, encoding="utf-8")
    _write_marts(tmp_path / "data" / "processed" / "marts")
    return tmp_path


def test_meta_uses_dim_year_flags(repo: Path) -> None:
    data = site.build_site_data(root=repo, generated_at="2026-01-01")
    meta = data["meta"]
    assert meta["years"] == [2011, 2012, 2013]
    assert meta["year_labels"] == ["2011", "2012", "2013*"]
    assert meta["preliminary_years"] == [2013]
    assert (meta["base_year"], meta["headline_year"], meta["latest_year"]) == (2011, 2012, 2013)
    assert meta["low_reliability_max_households"] == 5000
    assert meta["generated_at"] == "2026-01-01"
    assert meta["sources"][0] == {
        "id": "83625NED",
        "title": "Existing own homes; average purchase prices, region",
        "url": "https://opendata.cbs.nl/statline/#/CBS/nl/dataset/83625NED/table",
    }


def test_municipality_series_are_aligned_and_typed(repo: Path) -> None:
    data = site.build_site_data(root=repo)
    by_code = {m["code"]: m for m in data["municipalities"]}
    assert [m["name"] for m in data["municipalities"]] == ["Alpha", "Amsterdam", "Beta"]  # sorted by name
    ams = by_code["GM0363"]
    assert ams["is_g4"] is True
    assert ams["series"]["pti"] == [10.0, 10.65, 11.25]  # rounded to 2 decimals
    assert ams["series"]["price"] == [300000, 330000, 360000]
    assert ams["series"]["harmonised"] == [False, False, True]
    alpha = by_code["GM0001"]["series"]
    assert alpha["rank"] == [None, 3, 2]  # unranked year stays null
    assert alpha["income_owner"] == [45000, 45500, None]
    assert alpha["low_reliability"] == [True, False, False]


def test_headline_figures_follow_the_income_basis(repo: Path) -> None:
    head = site.build_site_data(root=repo)["headline"]
    all_hh, owner = head["all"], head["owner"]
    # headline year = latest final year (2012); the peak is searched up to that year only
    assert (all_hh["nl_pti_base"], all_hh["nl_pti_headline"]) == (7.0, 8.0)
    assert all_hh["nl_pti_change_pct"] == pytest.approx(14.3)
    assert (all_hh["nl_pti_peak_year"], all_hh["nl_pti_peak"]) == (2012, 8.0)
    assert (all_hh["g4_vs_rest_base"], all_hh["g4_vs_rest_headline"]) == (1.25, 1.5)
    assert owner["g4_vs_rest_headline"] == 1.2
    # prices outgrew incomes 2011 -> 2012: Amsterdam (+10 % vs +3.3 %), Alpha (+4 % vs +1.5 %); not Beta
    assert (all_hh["prices_outgrew_count"], all_hh["prices_outgrew_total"]) == (2, 3)
    assert [r["name"] for r in all_hh["least_affordable_top3"]] == ["Amsterdam", "Beta", "Alpha"]
    assert head["owner_share_pct"] == {"G4": 25, "Rest of NL": 50}


def test_groups_keep_type_and_code(repo: Path) -> None:
    groups = site.build_site_data(root=repo)["groups"]
    keys = [g["key"] for g in groups]
    assert keys[:3] == ["nl:NL01", "region_group:G4", "region_group:REST_NL"]
    assert "province:PV27" in keys
    pv27 = next(g for g in groups if g["key"] == "province:PV27")
    assert pv27["series"]["pti"] == [9.0, None, None]  # missing years are null


def test_write_site_data_and_missing_marts(repo: Path, tmp_path_factory: pytest.TempPathFactory) -> None:
    path = site.write_site_data(root=repo)
    assert path == repo / "site" / "data" / "site_data.json"
    assert json.loads(path.read_text(encoding="utf-8"))["meta"]["base_year"] == 2011

    empty = tmp_path_factory.mktemp("empty")
    with pytest.raises(FileNotFoundError, match="make export"):
        site.build_site_data(marts_dir=empty, root=repo)
