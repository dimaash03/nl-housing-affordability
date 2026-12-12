# NL Housing Affordability

[![CI](https://github.com/dimaash03/nl-housing-affordability/actions/workflows/ci.yml/badge.svg)](https://github.com/dimaash03/nl-housing-affordability/actions/workflows/ci.yml)

**Live site: <https://dimaash03.github.io/nl-housing-affordability/>**

> **Status (2026-12-12): complete.** Ingestion from CBS, cleaning, harmonisation to the 2026 municipalities, a star
> schema (`fct_affordability`, `fct_group_affordability`, three dimensions) with 22 automated data checks, an analysis
> notebook with three asserted findings and their robustness checks ([Key insights](#key-insights)), a mortgage-rate
> and upfront-cost scenario notebook ([Mortgage scenarios](#mortgage-scenarios-question-4)), and a static website for
> non-technical readers ([Website](#website)). Power BI was dropped (D-042).
> Details: [docs/PROJECT_STATUS.md](docs/PROJECT_STATUS.md).

| Stage | State |
|---|---|
| 1. Scoping, data sourcing, metric definitions | done |
| 2. Ingestion & staging (CBS OData → DuckDB) | done |
| 3. Marts: star schema + group aggregates | done |
| 4. Analysis notebooks (questions 1–3, findings, sensitivity checks; question 4 scenarios) | done |
| 5. Presentation: static website | done, [published](https://dimaash03.github.io/nl-housing-affordability/) on GitHub Pages (D-041) |
| 6. Write-up (insights, limitations) | done |

How affordable is buying a home in the Netherlands, and how has that changed over the last decade?
This project relates average house prices to household income for every Dutch municipality (*gemeente*)
over roughly the last 10+ years, and compares the four big Randstad cities (Amsterdam, Rotterdam,
Den Haag, Utrecht) with the rest of the country. All data comes from official CBS open data; the
pipeline is fully reproducible from a single `make` command, and the results are presented on a static
website built from a star schema.

## Business questions

1. How has the **price-to-income ratio** (average sale price ÷ median disposable household income) developed per municipality and province from 2011 to 2025?
2. Which municipalities are the **least and most affordable**, and how has their ranking changed?
3. Where did **prices grow faster than incomes**, and has the gap between the **G4** (Amsterdam, Rotterdam, Den Haag, Utrecht) and the **rest of the Netherlands** widened or narrowed?
4. What does buying the average home mean for a median household: **years of saving for the upfront costs**, and the **monthly payment** under different mortgage rates?

Robustness checks: owner-occupier income instead of all households, a quality-adjusted price index for the G4 and provinces,
and 2024 (final) instead of 2025 (preliminary). Metric definitions: [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md);
the reasoning behind each choice: [docs/DECISIONS_LOG.md](docs/DECISIONS_LOG.md).

## Data sources

- **CBS StatLine** (Statistics Netherlands) via the public **OData API** (`opendata.cbs.nl`), licensed CC BY 4.0.
- The tables used, their columns and caveats are documented in [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md);
  the table research is in `docs/cbs_tables_research.md`, and the list the pipeline downloads is `config/cbs_tables.yaml`.

## Tech stack

| Layer | Tool |
|---|---|
| Ingestion | Python 3.11+, `requests`, `pandas`, `pyarrow` (raw data stored as Parquet) |
| Storage & transformation | DuckDB (schemas `raw` → `staging` → `marts`), SQL |
| Analysis | Jupyter, pandas, matplotlib, plotly |
| Presentation | static website: HTML, CSS, JavaScript, hand-written SVG charts (`site/`) |
| Quality | pytest (offline unit tests), SQL data tests (`make check`), ruff (lint + format), GitHub Actions CI |

## Architecture

```mermaid
flowchart LR
    A[CBS StatLine<br/>OData API] -->|nl_housing.ingest| B[(data/raw/*<br/>Parquet + metadata.json)]
    subgraph DB [DuckDB: data/nl_housing.duckdb]
        C[raw<br/>cbs_*] --> D[staging<br/>stg_*]
        D --> E[marts<br/>fct_* / dim_*]
    end
    B -->|nl_housing.load_duckdb| C
    E --> F[Notebooks<br/>EDA & analysis]
    E -->|Parquet export| G[nl_housing.site<br/>site_data.json] --> H[Static website<br/>site/]
```

## Data model (built)

| Table | Grain | Rows | Content |
|---|---|---:|---|
| `fct_affordability` | municipality (2026 division) × year 2011–2025 | 5 130 | average sale price, median income (all households and owner-occupiers), price-to-income ratio (PTI), real values (2025 euro), growth since 2011, PTI rank, quality flags |
| `fct_group_affordability` | group × year | 270 | the same metrics for NL, the 12 provinces, **G4 vs Rest of NL** and **G4 / Rest of Randstad provinces / Rest of NL** |
| `dim_municipality` | municipality | 342 | name, province, COROP, G4 flag, region groups, urbanity |
| `dim_province` | province | 12 | name, Randstad flag |
| `dim_year` | year | 15 | label (`2025*` = preliminary), data-availability flags, latest (final) year |

Group figures are never an average of municipal ratios: a group PTI is the group price divided by the group income
(D-016). How each group value is built, and which ones are approximations:

| Group | Price | Median income |
|---|---|---|
| NL, provinces | published by CBS | published by CBS |
| G4 | transaction-weighted mean of the four cities | household-weighted mean of municipal medians — **approximation** |
| Rest of NL, Rest of Randstad provinces | exact residual (NL or Randstad provinces minus G4, by transaction counts) | household-weighted mean of municipal medians — **approximation** |

The approximated rows carry `is_income_approximated = true` (and `income_method`); the method is validated at country
level, where it stays within +0.5 … +1.0 % of the official NL median in every year (`assert_income_weighted_median_vs_nl.sql`).
Definitions: [docs/DATA_DICTIONARY.md](docs/DATA_DICTIONARY.md); model notes: [sql/marts/README.md](sql/marts/README.md).

## Repository structure

```
nl-housing-affordability/
├── .github/workflows/ # CI: lint + unit tests (Python 3.11 and 3.13, geo extras); manual full pipeline run; Pages deploy
├── config/            # cbs_tables.yaml (tables to ingest) + an example file; scenarios.yaml (Q4 assumptions)
├── data/
│   ├── raw/           # CBS downloads, one folder per table (gitignored)
│   └── processed/     # exported marts, input of the website (gitignored)
├── docs/              # data dictionary, decisions log, project status
│   └── figures/       # charts saved by the analysis notebook
├── notebooks/         # 01_affordability_findings.ipynb (questions 1-3) and 02_mortgage_scenarios.ipynb (question 4)
├── site/              # static website (HTML/CSS/JS, no build step); data/site_data.json is generated by `make site`
├── sql/
│   ├── models.yaml    # execution order of the SQL models
│   ├── staging/       # stg_* models: clean & rename raw CBS tables
│   ├── marts/         # fct_* / dim_* models: the star schema
│   └── tests/         # data tests: each query returns the rows that violate an expectation
├── src/nl_housing/    # Python package: config, ingest, load_duckdb, harmonise, transform, check, export, report, scenarios, site, geo
├── tests/             # offline unit tests (network is mocked)
├── Makefile
├── requirements.txt      # dependency lower bounds
├── requirements.lock     # exact versions of the last tested environment
├── requirements-geo.txt  # optional geo extras (lower bounds)
└── requirements-geo.lock # exact versions of the geo extras
```

## How to run

### Quick start: reproduce everything from a fresh clone

Requirements: Python **3.11+** (DuckDB 2.x, D-032), `make`, internet access to `opendata.cbs.nl`
(no API key). Developed on macOS / Apple Silicon; CI runs on Linux with Python 3.11 and 3.13.

```bash
git clone https://github.com/dimaash03/nl-housing-affordability.git
cd nl-housing-affordability
make setup        # or: make setup-locked (exact versions, Python >= 3.12)
make reproduce    # = ingest -> load -> transform -> check -> export
make notebook     # run the analysis notebook: asserts, figures, README key findings
make test         # offline unit tests
```

The steps depend on each other in this order; `make check` needs the tables that `make transform` builds
(run earlier, it stops with "run `make transform` before `make check`").

| Step | Input | Output | Expected result (2026-11-27, CBS data as published that day) |
|---|---|---|---|
| `make ingest` | internet | `data/raw/<table>/` for 7 CBS tables (~14 MB) | `failed=[]`; a few minutes (86380NED has ~325 000 rows) |
| `make load` | `data/raw/`, `data/reference/municipality_mapping_2026.csv` (committed) | schemas `raw`, `reference` in `data/nl_housing.duckdb` | `Loaded 38 table(s)`, `Loaded 456 rows into reference.municipality_mapping_2026` |
| `make transform` | `raw`, `reference`, `config/cbs_tables.yaml` (`project:`) | schemas `staging`, `marts` | `Built 12 model(s)`; `fct_affordability` 5 130 rows, `fct_group_affordability` 270 |
| `make check` | built database | — | `22 check(s): 22 passed, 0 failed` |
| `make export` | `marts` | `data/processed/marts/*.parquet` (5 files, website input) | 5 files |
| `make site` | Parquet files | `site/data/site_data.json` (~0.5 MB, gitignored) | `wrote site/data/site_data.json (342 municipalities, 18 groups, ...)` |
| `make notebook` | built database | executed `notebooks/01_affordability_findings.ipynb`, `docs/figures/*.png`, `docs/KEY_FINDINGS.md`, README *Key insights* | no failing `assert`; on unchanged CBS data `git diff docs/KEY_FINDINGS.md README.md` is empty. Stop any open notebook kernel first, and stop it again before the next `make build` |
| `make test` | — (no network) | — | with the geo extras (`make setup-geo`): `212 passed`; without them: `197 passed, 1 skipped` (the geo simplification module) |

CBS revises figures, so a later download can move numbers slightly; the checks are written as tolerances and
rules, not as frozen values. If a check fails after a fresh download, its output lists the offending rows.
In a sandbox that blocks local sockets, run `make test PYTEST_ARGS='-m "not loopback"'` (skips 7 retry tests that
start a local HTTP server); CI runs the full suite.

### All targets

```bash
make setup       # create .venv, install requirements.txt and the nl_housing package
make ingest      # download all tables in config/cbs_tables.yaml to data/raw/ (FORCE=1 to refresh)
make load        # load data/raw/ into data/nl_housing.duckdb, schema `raw`
make transform   # build the SQL models into schemas `staging` / `marts` (order: sql/models.yaml)
make check       # run the SQL data tests in sql/tests/ against the database
make export      # write the marts tables to data/processed/marts/*.parquet (website input)
make build       # load + transform + check + export (data already downloaded)
make reproduce   # ingest + build
make notebook    # execute the analysis notebook in place (findings, figures, README key insights)
make notebook-scenarios  # execute the Q4 scenario notebook in place (parameters: config/scenarios.yaml)
make site        # build the website data from the Parquet export (site/data/site_data.json)
make serve-site  # serve the website at http://localhost:8000 (Ctrl+C to stop)
make test        # run unit tests (no network needed)
make lint        # ruff lint + format check (`make format` fixes)

# Optional: municipality boundaries for the map (PDOK, D-014)
make setup-geo   # install shapely / pyproj / topojson (requirements-geo.lock)
make geo         # download + simplify into data/reference/municipalities_2026.* (FORCE=1 to re-download)
```

Without `make`:

```bash
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt && pip install -e .
python -m nl_housing.ingest [--table 83625NED] [--force]
python -m nl_housing.load_duckdb
python -m nl_housing.transform
python -m nl_housing.check
pytest
```

**Reproducible environment.** `requirements.txt` holds lower bounds (what the code needs);
`requirements.lock` pins the exact versions the pipeline was last run and tested with
(`make setup-locked` installs it; `make lock` regenerates it from `.venv`). The lock file was generated on
Python 3.13 / Linux and some pins (e.g. numpy) need Python 3.12 or newer; on Python 3.11 use `make setup`.

**Analysis parameters** (years 2011–2025, base year, G4 codes, Randstad provinces, low-reliability threshold) are set
once in `config/cbs_tables.yaml` under `project:`; `make transform` writes them to `reference.project_settings`, which
every model reads (D-031).

Ingestion is idempotent: tables that are already downloaded are skipped unless `--force` is used.
Every table folder contains a `metadata.json` with the download timestamp (UTC), row count and source URL.
Requests to CBS are retried on HTTP 429/5xx and connection errors with exponential backoff (honouring `Retry-After`).
`make transform` rebuilds every model with `CREATE OR REPLACE TABLE` inside one transaction, so it can be re-run
safely and a failing model leaves the previous tables untouched.

## Tech choices

- **DuckDB instead of PostgreSQL** — zero setup on a Mac (no server, a single file), fast analytical SQL,
  reads Parquet natively. The marts are also exported as Parquet, the input of the website build.
- **A static website instead of a BI dashboard** (D-041, D-042) — a recruiter or policy reader opens one link, with
  no licence, sign-in or server; every number on the page is computed from the marts by `make site`.
- **Raw OData via `requests` instead of `cbsodata.get_data`** — `cbsodata` replaces dimension codes
  (e.g. `GM0363`) with labels (`Amsterdam`). Keeping the stable codes in the fact data and the labels in separate
  dimension tables gives reliable joins and maps directly onto the star schema. `cbsodata` remains available for
  quick exploration in notebooks.
- **Parquet for raw files** — typed, compact, and keeps the raw layer an exact, re-loadable copy of CBS.
- **Layered SQL (raw → staging → marts)** — raw is never edited; all cleaning is explicit and reviewable in SQL.

## Key insights

From [`notebooks/01_affordability_findings.ipynb`](notebooks/01_affordability_findings.ipynb). The text between the
markers below is generated by the notebook (section 6) from its computed and asserted numbers, and checked against
`docs/KEY_FINDINGS.md` by the unit tests (D-033); edit the notebook, not this block.

![PTI by region group](docs/figures/01_pti_by_group.png)

<!-- key-findings:start (generated by notebooks/01_affordability_findings.ipynb, section 6; do not edit) -->
_Generated by `notebooks/01_affordability_findings.ipynb` (section 6); do not edit by hand. Base year 2011,
headline year 2024 (final income), 2025* = preliminary income._

**How to read the PTI.** PTI = average sale price of existing homes ÷ median disposable income of **all** households
in the municipality, renters included. It compares prices with what *residents* earn, not with what *buyers* earn,
and it mixes a mean with a median, so it is a relative index, not "years of income needed to buy". The two differ
most where few households own their home (36 % of households in the G4 against
62 % elsewhere), so every finding is also shown with owner-occupier income.

1. **Homes became less affordable everywhere, most of all in the G4, but the G4's lead peaked in 2019.**
   The national PTI rose from 7.5 (2011) to
   9.2 (2024), +24 %, after a peak of
   10.0 in 2022. The G4 rose most (9.4 →
   12.1, +29 %); relative to the rest of NL it went from
   1.31× to 1.39×, below its 2019 peak of
   1.55×. With owner-occupier income the G4's lead is 1.11×: most of the
   gap reflects *who lives* in the cities (many renters and one-person households), not only what homes cost.
2. **The least affordable places are wealthy suburbs, not the G4, and the map hardly changes.**
   22 of the 25 least affordable municipalities in 2024 lie in the Randstad provinces outside the
   G4 (top 3: Laren (NH), Blaricum, Bloemendaal); Amsterdam (rank 5) is the only G4 city in the top 10.
   The 2011 and 2024 rankings correlate at 0.85. Ranked by owner-occupier income,
   three of the four G4 cities leave the least-affordable third (Rotterdam: rank 40 →
   234).
3. **Prices outgrew incomes in 97 % of municipalities.** In the G4 prices rose
   108 % against incomes 62 % (after inflation:
   +50 % vs +16 %); in the rest of NL
   +84 % vs +51 %, with real incomes up only
   9 % in 13 years. The G4 pulled ahead in
   2013–2019 (+68 % vs +41 %), the rest caught up in
   2019–2022, and after 2022 G4 prices stood still in euros (+0.6 %,
   a real fall of 6 %) while incomes rose 14 %.

**Robustness.** 26 re-measurements under alternative specifications, the preliminary year and a
data-quality control: 21 hold, 4 weaker, 1 reverse with the default
rule (lenient rule: 25 / 1 /
0; strict rule: 17 / 8 /
1). 6 real-vs-nominal identities are shown in the notebook but not
counted. The checks reuse the same CBS data, so they are not independent confirmations; every *weaker* and *reverses*
result is named in the notebook's finding texts.

| Headline by income basis | all households | owner-occupiers |
|---|---:|---:|
| G4 PTI ÷ rest-of-NL PTI, 2011 | 1.31× | 1.05× |
| G4 PTI ÷ rest-of-NL PTI, 2024 | 1.39× | 1.11× |
| NL PTI change 2011–2024 (points) | +1.76 | +1.03 |
| G4 cities in the least-affordable third, 2024 | 4 of 4 | 1 of 4 |
| Municipalities where prices outgrew incomes, 2011–2024 | 97 % | 94 % |

| Group | PTI 2011 | PTI 2024 | PTI 2025* | Price growth minus income growth 2011–2024 (pp) |
|---|---:|---:|---:|---:|
| Netherlands | 7.48 | 9.24 | 9.46 | 35.8 |
| G4 | 9.41 | 12.12 | 12.01 | 46.6 |
| Rest of Randstad provinces | 7.58 | 9.22 | 9.46 | 32.7 |
| Rest of NL | 6.86 | 8.39 | 8.65 | 33.5 |
<!-- key-findings:end -->

## Mortgage scenarios (question 4)

From [`notebooks/02_mortgage_scenarios.ipynb`](notebooks/02_mortgage_scenarios.ipynb) (D-040), 2024, all households.
These are **scenarios, not measured burdens**: every parameter is an assumption in
[`config/scenarios.yaml`](config/scenarios.yaml), each result is shown over a grid, and the finding texts are
rendered from asserted numbers.

- **Assumptions.** 30-year annuity on 100 % of the average sale price (Dutch LTV cap); rates 2–6 %. Upfront costs
  must be saved: transfer tax 2 % of the price (a starter pays 0 % only from 2021 and only if the price is at or below
  that year's cap, EUR 510 000 in 2024, sources in the config) plus EUR 5 000 of other costs in 2025 euro (an analyst
  assumption, CPI-adjusted to each year). Savings rate 5 / 10 / 15 % of median disposable income.
- **Payment.** The payment on the average G4 home takes 54 % of the median G4 household income at a 2 % rate and 87 % at
  6 %; in the Rest of NL 37 % to 60 %. The G4 ÷ Rest of NL ratio is the same 1.44× at every rate (1.15× on
  owner-occupier income): rates move the absolute gap, not relative affordability.
- **Break-even rate.** To keep the 2011 payment share at a 4 % rate, the 2024 rate would have had to be 2.0 % in the G4
  and 2.4 % in the Rest of NL.
- **Upfront costs.** At 10 % savings, a standard buyer needs 3.6 years in the G4 and 2.7 in the Rest of NL. The
  starters' exemption widens that gap: the average G4 home (EUR 516 000) is just above the 2024 cap, the average
  Rest of NL home is below it (starter: 3.6 vs 1.0 years). Within the G4, Amsterdam and Utrecht are above the cap,
  Rotterdam and The Hague below.

![Upfront saving years](docs/figures/04_upfront_saving_years.png)

Not modelled: mortgage-interest tax relief (the payment share is an upper bound), the income-based borrowing limit,
the 6 % transfer tax before mid-2011, the starters' age condition. Section 5 of the notebook lists them.

## Website

A static, interactive website ([live](https://dimaash03.github.io/nl-housing-affordability/), source in
[`site/`](site/README.md)) answers business questions 1–3 for a non-technical
reader: headline figures, G4 vs the rest of the Netherlands over time, sortable rankings with a CSV download, a
price-growth vs income-growth scatter, and a lookup for every municipality (PTI trend, rank, position among all
municipalities). Every chart follows the income-basis switch (D-038). It reads one JSON file built from the marts
(`make site`, D-041) and needs no server-side code. It is published by the manual workflow *Publish website*
(`.github/workflows/pages.yml`), which rebuilds the data from CBS, runs the data checks and deploys `site/` to
GitHub Pages; the JSON is never committed. Run it locally:
`make export && make site && make serve-site`, then open <http://localhost:8000>.

## Limitations

Each one has a decision in [docs/DECISIONS_LOG.md](docs/DECISIONS_LOG.md); section 5 of the notebook explains
them in plain language, with their measured size where possible.

- **PTI mixes a mean price with a median income** (D-004): CBS publishes no median sale price per municipality.
  Ratios are best read relative to each other and over time.
- **Price is not quality-adjusted:** the average reflects what was sold that year (size, type, location). Nationally
  this "mix effect" adds about 6 pp to price growth 2011–2024 (CBS quality-adjusted index 85792NED, notebook 3B).
- **Income of all households**, renters included (D-003); the owner-occupier sensitivity changes the G4 picture
  (findings 1–2).
- **No financing costs:** the PTI ignores mortgage rates; rate scenarios are business question 4 (`notebooks/02_mortgage_scenarios.ipynb`, D-013, D-040).
- **Nominal values** in the PTI (price and income share the deflator); real values in 2025 euro are available for growth.
- **Municipal reorganisations:** prices of merged municipalities are rebuilt on the 2026 map with owner-occupied-stock
  weights (D-007); 311 of 5 130 rows are harmonised. Group prices use each year's boundaries, so Weesp counts
  outside the G4 before 2022.
- **2025 income is preliminary** (CBS status "Voorlopig"); headline figures are re-checked on 2024.
- **Small municipalities** (< 5 000 households, 19 in 2024) are kept but not ranked; three have no 2025 income.
- **Group incomes are approximations** (household-weighted mean of municipal medians), see the table above.

## License & attribution

Data: © CBS (Statistics Netherlands), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
