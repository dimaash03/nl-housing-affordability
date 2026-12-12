# Website

A static, single-page website that answers the project's business questions for a non-technical reader
(recruiters, hiring managers, policy readers). Plain HTML, CSS and JavaScript: no framework, no build step, no
chart library, no external requests. It can be served by any static host, including GitHub Pages.

## Run it locally (macOS)

From the repository root, with the pipeline already built (`make build`, or at least `make export`):

```bash
make site          # data/processed/marts/*.parquet -> site/data/site_data.json
make serve-site    # serves site/ at http://localhost:8000  (Ctrl+C to stop; SITE_PORT=8001 to change the port)
```

Open <http://localhost:8000> in Safari or Chrome. Opening `index.html` by double-click does **not** work: browsers
block `fetch()` of the JSON file from `file://` URLs, so the page needs the small local server.

After a new CBS download: `make build && make site`, then reload the page.

## What is on the page

| Section | Business question | What it shows |
|---|---|---|
| Hero | summary | 4 headline figures for the headline year (latest final income year) |
| Trends | Q1, Q3 | PTI of NL / G4 / Rest of NL (optional three-way split), G4 ÷ Rest ratio, price vs income indexed to the base year, provinces |
| Rankings | Q2 | 10 least / most affordable, a sortable and filterable table of all ranked municipalities, rank change since the base year (panel method, D-035), CSV download |
| Prices vs incomes | Q3 | scatter of income growth vs price growth per municipality with the "prices = incomes" diagonal |
| Municipality | Q1, Q2 | lookup of any municipality: KPIs, PTI vs its province and NL, price and income index, position among all municipalities, rank over time |
| Mortgage | Q4 | placeholder until the mortgage-scenario analysis is merged |
| Method | — | pipeline, key choices, limitations, CBS sources |

The **income basis** switch (all households / owner-occupiers, D-038) at the top changes every figure, chart and
ranking on the page. Default: all households. The selected basis and municipality are kept in the URL
(`?gm=GM0363&basis=owner`), so a link opens the same view.

## Where the numbers come from

`python -m nl_housing.site` (`src/nl_housing/site.py`) reads the five exported mart files and writes one JSON file
(D-041):

- `meta`: years, base / headline / latest year, preliminary years, CBS source tables (from `config/cbs_tables.yaml`)
- `headline`: hero figures computed in SQL for both income bases (national PTI change and peak, G4 ÷ Rest of NL
  ratio and its peak, share of municipalities where prices outgrew incomes, top 3 least affordable)
- `groups`: yearly series for NL, G4 / Rest of NL (two- and three-way split) and the 12 provinces
- `municipalities`: attributes and yearly series (PTI, prices, incomes, growth, ranks, flags) for all 342

The page only filters, sorts, divides and draws these values; it never estimates or types a number. Values derived in
the browser: the G4 ÷ Rest ratio line, the 2011 = 100 indices, the owner-occupier income growth (from the owner
income levels), the panel rank change, and counts over the filtered table. The figures on the page match
`docs/KEY_FINDINGS.md` (for example: national PTI 7.5 → 9.2, G4 ÷ Rest 1.31× → 1.39×, prices outgrew incomes in
97 % of municipalities, build of 2026-11-28).

`site/data/` is gitignored like all generated data. Publishing on GitHub Pages therefore needs either a deploy
workflow that builds the data, or a decision to commit the generated JSON for the published version (open
question in D-041).

## Files

```
site/
├── index.html         # page structure and texts
├── assets/style.css   # layout, light / dark theme, colour roles
├── assets/charts.js   # small SVG line, scatter and strip charts with hover tooltips
├── assets/app.js      # loads the JSON, state (income basis, filters, municipality), renders every section
└── data/              # site_data.json (generated, gitignored)
```

Colours follow entities, not ranks: G4 = orange, Rest of Randstad provinces = aqua, Rest of NL = blue, the
selected municipality = violet, the Netherlands = grey dashed. The three regional colours were checked for colour-
vision deficiencies in light and dark mode; every chart with more than one series also has a legend or direct labels.
