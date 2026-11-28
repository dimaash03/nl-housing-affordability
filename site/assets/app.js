/* NL Housing Affordability: page logic. Reads data/site_data.json (built by `python -m nl_housing.site`
   from the exported marts) and only filters, sorts and draws it; every figure comes from that file. */
(function () {
  "use strict";

  const { esc } = window.Charts;
  const COLORS = {
    nl: "var(--s-nl)",
    g4: "var(--s-g4)",
    rest: "var(--s-rest)",
    randstad: "var(--s-randstad)",
    muni: "var(--s-muni)",
    prov: "var(--s-prov)",
  };
  const PAGE_SIZE = 25;

  const state = {
    basis: "all",
    split3: false,
    rankYear: null,
    provYear: null,
    growthYear: null,
    rankProvince: "",
    rankRegion: "",
    rankSearch: "",
    sortKey: "rank",
    sortDir: 1,
    showAll: false,
    muni: null,
  };
  let D = null; // site data
  let Y = null; // helpers around the year axis

  // ---- formatting ----------------------------------------------------------------------------------
  const nf0 = new Intl.NumberFormat("en-GB", { maximumFractionDigits: 0 });
  const nf1 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const nf2 = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const isNum = (v) => v !== null && v !== undefined && !Number.isNaN(v);
  const fmtPti = (v) => (isNum(v) ? nf2.format(v) : "–");
  const fmtPti1 = (v) => (isNum(v) ? nf1.format(v) : "–");
  const fmtEur = (v) => (isNum(v) ? "€" + nf0.format(v) : "–");
  const fmtEurK = (v) => (isNum(v) ? "€" + nf0.format(Math.round(v / 1000)) + "k" : "–");
  const fmtPct = (v, signed = true) => (isNum(v) ? (signed && v > 0 ? "+" : "") + nf0.format(v) + " %" : "–");
  const fmtPp = (v) => (isNum(v) ? (v > 0 ? "+" : "") + nf0.format(v) + " pp" : "–");
  const yl = (year) => Y.label(year);

  // ---- data access --------------------------------------------------------------------------------------
  const ptiKey = () => (state.basis === "owner" ? "pti_owner" : "pti");
  const incomeKey = () => (state.basis === "owner" ? "income_owner" : "income");
  const rankKey = () => (state.basis === "owner" ? "rank_owner" : "rank");
  const basisLabel = () => (state.basis === "owner" ? "owner-occupier income" : "income of all households");

  function group(key) { return D.groups.find((g) => g.key === key); }
  function at(series, key, year) { const v = series[key]; return v ? v[Y.idx(year)] : null; }

  /** Growth since the base year in %: price from the mart column; income from the mart (all) or the levels (owner). */
  function priceGrowth(s, year) { return at(s, "price_growth_pct", year); }
  function incomeGrowth(s, year) {
    if (state.basis === "all") return at(s, "income_growth_pct", year);
    const a = at(s, "income_owner", D.meta.base_year), b = at(s, "income_owner", year);
    return isNum(a) && isNum(b) && a ? (b / a - 1) * 100 : null;
  }
  function indexSeries(s, key) {
    const base = s[key][0];
    return s[key].map((v) => (isNum(v) && isNum(base) && base ? (v / base) * 100 : null));
  }
  function regionColor(m) {
    return m.is_g4 ? COLORS.g4 : m.region_group_3 === "Rest of Randstad provinces" ? COLORS.randstad : COLORS.rest;
  }
  function regionClass(m) { return m.is_g4 ? "is-g4" : m.region_group_3 === "Rest of Randstad provinces" ? "is-randstad" : ""; }

  /** Ranked municipalities of a year (mart rank, D-009), for the current income basis. */
  function ranked(year) {
    const rk = rankKey(), pk = ptiKey();
    return D.municipalities
      .filter((m) => isNum(at(m.series, rk, year)))
      .map((m) => ({ m, rank: at(m.series, rk, year), pti: at(m.series, pk, year) }))
      .sort((a, b) => a.rank - b.rank);
  }

  /** Rank change base -> year on the panel ranked in both years, re-ranked within the panel (D-035). Up = less affordable. */
  function panelMoves(year) {
    const base = D.meta.base_year, rk = rankKey(), pk = ptiKey();
    const panel = D.municipalities.filter((m) => isNum(at(m.series, rk, base)) && isNum(at(m.series, rk, year)));
    const order = (y) => {
      const sorted = panel.slice().sort((a, b) => at(b.series, pk, y) - at(a.series, pk, y) || a.code.localeCompare(b.code));
      return new Map(sorted.map((m, i) => [m.code, i + 1]));
    };
    const r0 = order(base), r1 = order(year);
    return new Map(panel.map((m) => [m.code, r0.get(m.code) - r1.get(m.code)]));
  }

  // ---- hero ---------------------------------------------------------------------------------------------
  function kpi(label, value, note) {
    return `<div class="kpi"><div class="kpi__label">${label}</div><div class="kpi__value">${value}</div><div class="kpi__note">${note}</div></div>`;
  }

  function renderHero() {
    const h = D.headline[state.basis], b = D.meta.base_year, y = D.meta.headline_year;
    const top = h.least_affordable_top3;
    document.getElementById("kpis").innerHTML = [
      kpi(`National PTI, ${y}`, fmtPti1(h.nl_pti_headline),
        `<span class="delta-up">${fmtPct(h.nl_pti_change_pct)}</span> since ${b} (${fmtPti1(h.nl_pti_base)}); peak ${fmtPti1(h.nl_pti_peak)} in ${h.nl_pti_peak_year}`),
      kpi(`G4 PTI ÷ rest of NL, ${y}`, `${nf2.format(h.g4_vs_rest_headline)}<small>×</small>`,
        `${nf2.format(h.g4_vs_rest_base)}× in ${b}; peaked at ${nf2.format(h.g4_vs_rest_peak)}× in ${h.g4_vs_rest_peak_year}`),
      kpi("Prices outgrew incomes", `${nf0.format(h.prices_outgrew_pct)}<small> %</small>`,
        `of municipalities (${h.prices_outgrew_count} of ${h.prices_outgrew_total}), ${b}–${y}`),
      kpi(`Least affordable, ${y}`, esc(top[0].name),
        `PTI ${fmtPti1(top[0].pti)}; then ${esc(top[1].name)} and ${esc(top[2].name)}`),
    ].join("");
  }

  // ---- trends (Q1 / Q3) -------------------------------------------------------------------------------------
  function renderTrends() {
    const pk = ptiKey(), b = D.meta.base_year, y = D.meta.headline_year;
    const nl = group("nl:NL01"), g4 = group("region_group:G4"), rest = group("region_group:REST_NL");
    const series = [{ name: "Netherlands", color: COLORS.nl, values: nl.series[pk], dash: true }, { name: "G4", color: COLORS.g4, values: g4.series[pk] }];
    if (state.split3) {
      series.push({ name: "Rest of Randstad provinces", label: "Rest of Randstad", color: COLORS.randstad, values: group("region_group_3:REST_RANDSTAD").series[pk] });
      series.push({ name: "Rest of NL (outside Randstad provinces)", label: "Other provinces", color: COLORS.rest, values: group("region_group_3:REST_NL").series[pk] });
    } else {
      series.push({ name: "Rest of NL", color: COLORS.rest, values: rest.series[pk] });
    }
    const prelim = D.meta.preliminary_years[0];
    const common = { x: D.meta.years, xLabels: D.meta.year_labels, prelimFrom: prelim };
    Charts.line(document.getElementById("chart-groups"), { ...common, series, yFormat: fmtPti1, tipFormat: fmtPti });

    const ratio = g4.series[pk].map((v, i) => (isNum(v) && isNum(rest.series[pk][i]) ? v / rest.series[pk][i] : null));
    Charts.line(document.getElementById("chart-ratio"), {
      ...common, series: [{ name: "G4 ÷ Rest of NL", color: COLORS.g4, values: ratio }], directLabels: false,
      yFormat: (v) => nf2.format(v) + "×", ref: { value: 1, label: "equal" },
    });

    Charts.line(document.getElementById("chart-index"), {
      ...common,
      series: [
        { name: "G4 sale price", label: "G4 price", color: COLORS.g4, values: indexSeries(g4.series, "price") },
        { name: "G4 income", label: "G4 income", color: COLORS.g4, dash: true, values: indexSeries(g4.series, incomeKey()) },
        { name: "Rest of NL sale price", label: "Rest price", color: COLORS.rest, values: indexSeries(rest.series, "price") },
        { name: "Rest of NL income", label: "Rest income", color: COLORS.rest, dash: true, values: indexSeries(rest.series, incomeKey()) },
      ],
      yFormat: (v) => nf0.format(v), ref: { value: 100, label: `${b} = 100` },
    });

    const h = D.headline[state.basis];
    document.getElementById("trend-lede").innerHTML =
      `Measured against the ${basisLabel()}, the national PTI went from <strong>${fmtPti1(at(nl.series, pk, b))}</strong> in ${b} to ` +
      `<strong>${fmtPti1(at(nl.series, pk, y))}</strong> in ${y}. The G4 went from ${fmtPti1(at(g4.series, pk, b))} to ${fmtPti1(at(g4.series, pk, y))}, ` +
      `the rest of the country from ${fmtPti1(at(rest.series, pk, b))} to ${fmtPti1(at(rest.series, pk, y))}. ` +
      `The G4's lead over the rest peaked at ${nf2.format(h.g4_vs_rest_peak)}× in ${h.g4_vs_rest_peak_year} and was ${nf2.format(h.g4_vs_rest_headline)}× in ${y}.`;
    renderProvinces();
  }

  function renderProvinces() {
    const pk = ptiKey(), year = state.provYear;
    const provs = D.groups.filter((g) => g.type === "province").map((g) => ({ g, v: at(g.series, pk, year) })).filter((p) => isNum(p.v));
    provs.sort((a, b) => b.v - a.v);
    const nlv = at(group("nl:NL01").series, pk, year);
    const max = Math.max(...provs.map((p) => p.v), nlv) * 1.05;
    document.getElementById("province-bars").className = "bars bars--prov";
    document.getElementById("province-bars").innerHTML = provs.map((p) =>
      `<div class="bar" title="${esc(p.g.name)}: PTI ${fmtPti(p.v)}"><span class="bar__name">${esc(p.g.name)}</span>` +
      `<span class="bar__track"><span class="bar__fill" style="width:${(p.v / max) * 100}%"></span><span class="bar__ref" style="left:${(nlv / max) * 100}%" title="Netherlands ${fmtPti(nlv)}"></span></span>` +
      `<span class="bar__value">${fmtPti1(p.v)}</span></div>`).join("") +
      `<p class="note">Dashed line = Netherlands (${fmtPti1(nlv)}). ${Y.isPrelim(year) ? "Preliminary income year." : ""}</p>`;
  }

  // ---- rankings (Q2) ------------------------------------------------------------------------------------------
  function barRow(r, max) {
    return `<button type="button" class="bar" data-code="${r.m.code}" title="Open ${esc(r.m.name)}">` +
      `<span class="bar__rank">${r.rank}</span><span class="bar__name">${esc(r.m.name)}${r.m.is_g4 ? '<span class="tag tag--g4">G4</span>' : ""}</span>` +
      `<span class="bar__track"><span class="bar__fill ${regionClass(r.m)}" style="width:${(r.pti / max) * 100}%"></span></span>` +
      `<span class="bar__value">${fmtPti1(r.pti)}</span></button>`;
  }

  function filteredRanked() {
    const q = state.rankSearch.trim().toLowerCase();
    return ranked(state.rankYear).filter(({ m }) =>
      (!state.rankProvince || m.province_code === state.rankProvince) &&
      (!state.rankRegion || m.region_group_3 === state.rankRegion) &&
      (!q || m.name.toLowerCase().includes(q)));
  }

  function rankRows() {
    const year = state.rankYear, moves = panelMoves(year), ik = incomeKey();
    return filteredRanked().map(({ m, rank, pti }) => {
      const pg = priceGrowth(m.series, year), ig = incomeGrowth(m.series, year);
      return {
        m, rank, pti, name: m.name, province: m.province,
        price: at(m.series, "price", year), income: at(m.series, ik, year),
        gap: isNum(pg) && isNum(ig) ? pg - ig : null,
        move: moves.has(m.code) ? moves.get(m.code) : null,
      };
    });
  }

  function renderRankings() {
    const year = state.rankYear, all = ranked(year), rows = filteredRanked();
    const max = Math.max(...all.map((r) => r.pti));
    document.getElementById("top-least").innerHTML = rows.slice(0, 10).map((r) => barRow(r, max)).join("") || "<p class='note'>No municipality matches.</p>";
    document.getElementById("top-most").innerHTML = rows.slice(-10).reverse().map((r) => barRow(r, max)).join("") || "";

    const top25 = all.slice(0, 25);
    const suburbs = top25.filter((r) => r.m.region_group_3 === "Rest of Randstad provinces").length;
    const g4in10 = all.slice(0, 10).filter((r) => r.m.is_g4).map((r) => `${r.m.name} (${r.rank})`);
    document.getElementById("rank-lede").innerHTML =
      `In ${yl(year)}, measured against the ${basisLabel()}, <strong>${esc(all[0].m.name)}</strong> is the least affordable of ${all.length} ranked municipalities ` +
      `(PTI ${fmtPti1(all[0].pti)}) and <strong>${esc(all[all.length - 1].m.name)}</strong> the most affordable (${fmtPti1(all[all.length - 1].pti)}). ` +
      `${suburbs} of the 25 least affordable lie in the Randstad provinces outside the G4; ` +
      (g4in10.length ? `G4 cities in the top 10: ${esc(g4in10.join(", "))}.` : "no G4 city is in the top 10.") +
      (Y.isPrelim(year) ? " Income for this year is preliminary." : "");
    renderTable();
  }

  function renderTable() {
    const k = state.sortKey, dir = state.sortDir;
    const rows = rankRows().sort((a, b) => {
      const va = a[k], vb = b[k];
      if (!isNum(va) && typeof va !== "string") return 1;
      if (!isNum(vb) && typeof vb !== "string") return -1;
      return (typeof va === "string" ? va.localeCompare(vb) : va - vb) * dir;
    });
    state.lastRows = rows;
    const shown = state.showAll ? rows : rows.slice(0, PAGE_SIZE);
    const mv = (v) => (!isNum(v) ? "–" : v === 0 ? "0" : v > 0 ? `<span class="delta-up">▲ ${v}</span>` : `<span class="delta-down">▼ ${-v}</span>`);
    document.querySelector("#rank-table tbody").innerHTML = shown.map((r) =>
      `<tr data-code="${r.m.code}" tabindex="0"><td class="num">${r.rank}</td><td>${esc(r.name)}${r.m.is_g4 ? '<span class="tag tag--g4">G4</span>' : ""}</td>` +
      `<td>${esc(r.province)}</td><td class="num"><strong>${fmtPti(r.pti)}</strong></td><td class="num">${fmtEur(r.price)}</td>` +
      `<td class="num">${fmtEur(r.income)}</td><td class="num">${fmtPp(r.gap)}</td><td class="num">${mv(r.move)}</td></tr>`).join("");
    document.getElementById("rank-count").textContent = `(${rows.length} shown of ${ranked(state.rankYear).length}, ${yl(state.rankYear)})`;
    const more = document.getElementById("rank-more");
    more.hidden = rows.length <= PAGE_SIZE;
    more.textContent = state.showAll ? "Show top 25" : `Show all ${rows.length}`;
    document.querySelectorAll("#rank-table th").forEach((th) => {
      if (th.dataset.sort === k) th.setAttribute("aria-sort", dir > 0 ? "ascending" : "descending");
      else th.removeAttribute("aria-sort");
    });
  }

  function downloadCsv() {
    const year = state.rankYear;
    const head = ["rank", "municipality_code", "municipality", "province", "region_group_3", "year", "income_basis", "pti", "avg_sale_price_eur",
      "median_income_eur", "price_minus_income_growth_pp", "panel_rank_change_since_" + D.meta.base_year];
    const q = (s) => `"${String(s).replace(/"/g, '""')}"`;
    const lines = [head.join(",")].concat(state.lastRows.map((r) => [r.rank, r.m.code, q(r.name), q(r.province), q(r.m.region_group_3), year, state.basis,
      r.pti, r.price, r.income, isNum(r.gap) ? r.gap.toFixed(1) : "", isNum(r.move) ? r.move : ""].join(",")));
    const blob = new Blob([lines.join("\n") + "\n"], { type: "text/csv" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `nl_affordability_ranking_${year}_${state.basis}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }

  // ---- growth scatter (Q3) ----------------------------------------------------------------------------------------
  function renderGrowth() {
    const year = state.growthYear, b = D.meta.base_year;
    const pts = D.municipalities.map((m) => {
      const x = incomeGrowth(m.series, year), y = priceGrowth(m.series, year);
      return {
        id: m.code, x, y, color: regionColor(m), front: m.is_g4, label: m.name, r: m.is_g4 ? 6 : 4,
        tip: `<b>${esc(m.name)}</b><div class="row"><span>Price growth</span><span>${fmtPct(y)}</span></div>` +
          `<div class="row"><span>Income growth</span><span>${fmtPct(x)}</span></div>` +
          `<div class="row"><span>Gap</span><span>${isNum(x) && isNum(y) ? fmtPp(y - x) : "–"}</span></div>`,
      };
    }).filter((p) => isNum(p.x) && isNum(p.y));
    document.getElementById("growth-legend").innerHTML =
      `<span><i style="background:${COLORS.g4}"></i>G4</span><span><i style="background:${COLORS.randstad}"></i>Rest of Randstad provinces</span><span><i style="background:${COLORS.rest}"></i>Rest of NL</span>`;
    Charts.scatter(document.getElementById("chart-scatter"), {
      points: pts, diagonal: true, highlightId: state.muni,
      xLabel: `Income growth ${b}–${yl(year)} (${state.basis === "owner" ? "owner-occupiers" : "all households"})`,
      yLabel: `Sale price growth ${b}–${yl(year)}`,
      xFormat: (v) => nf0.format(v) + "%", yFormat: (v) => nf0.format(v) + "%",
      onClick: (id) => selectMuni(id, true),
    });
    const above = pts.filter((p) => p.y > p.x).length;
    const g4 = group("region_group:G4").series, rest = group("region_group:REST_NL").series;
    document.getElementById("growth-lede").innerHTML =
      `Between ${b} and ${yl(year)}, sale prices rose faster than the ${basisLabel()} in <strong>${above} of ${pts.length}</strong> municipalities. ` +
      `In the G4 prices rose ${fmtPct(priceGrowth(g4, year))} against incomes ${fmtPct(incomeGrowth(g4, year))}; ` +
      `in the rest of the country ${fmtPct(priceGrowth(rest, year))} against ${fmtPct(incomeGrowth(rest, year))}.`;
  }

  // ---- municipality drill-down -------------------------------------------------------------------------------------
  function selectMuni(code, scroll) {
    if (!D.municipalities.some((m) => m.code === code)) return;
    state.muni = code;
    writeUrl();
    renderMuni();
    renderGrowth();
    if (scroll) document.getElementById("municipality").scrollIntoView({ behavior: "smooth" });
  }

  function renderMuni() {
    const m = D.municipalities.find((x) => x.code === state.muni);
    if (!m) return;
    const s = m.series, pk = ptiKey(), ik = incomeKey(), rk = rankKey();
    const b = D.meta.base_year, y = D.meta.headline_year;
    const nl = group("nl:NL01"), prov = group(`province:${m.province_code}`);
    document.getElementById("muni-search").value = m.name;
    document.querySelectorAll("#muni-chips .chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.code === m.code)));
    document.getElementById("muni-name").textContent = m.name;
    document.getElementById("muni-meta").textContent =
      [m.province, m.region_group_3, m.urbanity, isNum(m.population_2026) ? `population ${nf0.format(m.population_2026)} (2026)` : null, m.code].filter(Boolean).join(" · ");

    const flags = [];
    if (m.is_g4) flags.push("G4 city");
    if (s.harmonised.some(Boolean)) flags.push("Merged municipality: earlier years rebuilt on the 2026 map");
    if (s.low_reliability[Y.idx(y)]) flags.push(`Fewer than ${nf0.format(D.meta.low_reliability_max_households)} households: not ranked`);
    document.getElementById("muni-flags").innerHTML = flags.map((f) => `<span class="flag">${esc(f)}</span>`).join("");

    const pti = at(s, pk, y), nlPti = at(nl.series, pk, y);
    const vsNl = isNum(pti) && isNum(nlPti) ? (pti / nlPti - 1) * 100 : null;
    const rank = at(s, rk, y), n = ranked(y).length, rank0 = at(s, rk, b), n0 = ranked(b).length;
    const pg = priceGrowth(s, y), ig = incomeGrowth(s, y);
    document.getElementById("muni-kpis").innerHTML = [
      kpi(`PTI, ${y}`, fmtPti1(pti), isNum(vsNl) ? `<span class="${vsNl > 0 ? "delta-up" : "delta-down"}">${fmtPct(vsNl)}</span> vs the Netherlands (${fmtPti1(nlPti)}); ${fmtPti1(at(s, pk, b))} in ${b}` : "No PTI for this year"),
      kpi(`Rank, ${y}`, isNum(rank) ? `${rank}<small> of ${n}</small>` : "–",
        isNum(rank) ? `1 = least affordable. ${isNum(rank0) ? `Rank ${rank0} of ${n0} in ${b}.` : `Not ranked in ${b}.`}` : "Not ranked (too few households)"),
      kpi(`Average sale price, ${y}`, fmtEurK(at(s, "price", y)), `<span class="delta-up">${fmtPct(pg)}</span> since ${b} (${fmtEurK(at(s, "price", b))})`),
      kpi(`Median income, ${y}`, fmtEurK(at(s, ik, y)), `${fmtPct(ig)} since ${b} · ${state.basis === "owner" ? "owner-occupiers" : "all households"}`),
    ].join("");

    const prelim = D.meta.preliminary_years[0];
    const common = { x: D.meta.years, xLabels: D.meta.year_labels, prelimFrom: prelim };
    document.getElementById("muni-pti-sub").textContent = `Compared with ${m.province} and the Netherlands, ${basisLabel()}.`;
    Charts.line(document.getElementById("chart-muni-pti"), {
      ...common, yFormat: fmtPti1, tipFormat: fmtPti,
      series: [
        { name: m.name, color: COLORS.muni, values: s[pk], width: 2.5 },
        { name: `${m.province} (province)`, label: m.province === m.name ? "Province" : m.province, color: COLORS.prov, values: prov ? prov.series[pk] : [] },
        { name: "Netherlands", color: COLORS.nl, values: nl.series[pk], dash: true },
      ],
    });
    Charts.line(document.getElementById("chart-muni-index"), {
      ...common, yFormat: (v) => nf0.format(v), ref: { value: 100, label: `${b} = 100` },
      series: [
        { name: `${m.name} price`, label: "Price", color: COLORS.muni, values: indexSeries(s, "price"), width: 2.5 },
        { name: `${m.name} income`, label: "Income", color: COLORS.muni, dash: true, values: indexSeries(s, ik), width: 2.5 },
        { name: "Netherlands price", label: "NL price", color: COLORS.nl, values: indexSeries(nl.series, "price") },
        { name: "Netherlands income", label: "NL income", color: COLORS.nl, dash: true, values: indexSeries(nl.series, ik) },
      ],
    });
    document.getElementById("muni-strip-year").textContent = y;
    Charts.strip(document.getElementById("chart-muni-strip"), {
      values: D.municipalities.filter((x) => isNum(at(x.series, rk, y)) || x.code === m.code).map((x) => ({ id: x.code, v: at(x.series, pk, y), label: x.name })),
      highlightId: m.code, format: fmtPti1, refs: [{ value: nlPti, label: "NL" }],
      onClick: (id) => selectMuni(id, false),
    });
    const counts = D.meta.years.map((yy) => ranked(yy).length);
    Charts.line(document.getElementById("chart-muni-rank"), {
      ...common, invertY: true, directLabels: false, yFormat: (v) => nf0.format(v),
      tipFormat: (v) => `${nf0.format(v)}`,
      series: [{ name: `${m.name} rank (of ${Math.min(...counts)}–${Math.max(...counts)})`, color: COLORS.muni, values: s[rk], width: 2.5 }],
    });
  }

  function setupLookup() {
    const list = document.getElementById("muni-list");
    list.innerHTML = D.municipalities.map((m) => `<option value="${esc(m.name)}">${esc(m.province)}</option>`).join("");
    const input = document.getElementById("muni-search");
    const pick = () => {
      const v = input.value.trim().toLowerCase();
      if (!v) return;
      const hit = D.municipalities.find((m) => m.name.toLowerCase() === v) ||
        D.municipalities.find((m) => m.name.toLowerCase().startsWith(v));
      if (hit) selectMuni(hit.code, false);
    };
    input.addEventListener("change", pick);
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") pick(); });
    // quick picks: the G4, the least and the most affordable municipality of the headline year (computed)
    const y = D.meta.headline_year;
    const r = D.municipalities.filter((m) => isNum(at(m.series, "rank", y))).sort((a, b) => at(a.series, "rank", y) - at(b.series, "rank", y));
    const picks = D.municipalities.filter((m) => m.is_g4).concat([r[0], r[r.length - 1]]);
    document.getElementById("muni-chips").innerHTML = picks.map((m) => `<button type="button" class="chip" data-code="${m.code}" aria-pressed="false">${esc(m.name)}</button>`).join("");
    document.getElementById("muni-chips").addEventListener("click", (e) => { const c = e.target.closest(".chip"); if (c) selectMuni(c.dataset.code, false); });
  }

  // ---- URL state (shareable links) ---------------------------------------------------------------------------------
  function readUrl() {
    const p = new URLSearchParams(location.search);
    if (p.get("basis") === "owner") state.basis = "owner";
    if (p.get("gm")) state.muni = p.get("gm").toUpperCase();
  }
  function writeUrl() {
    const p = new URLSearchParams(location.search);
    if (state.muni) p.set("gm", state.muni);
    if (state.basis === "owner") p.set("basis", "owner"); else p.delete("basis");
    history.replaceState(null, "", `${location.pathname}?${p.toString()}${location.hash}`);
  }

  // ---- wiring -----------------------------------------------------------------------------------------------------------
  function fillYearSelect(id, value) {
    const el = document.getElementById(id);
    el.innerHTML = D.meta.years.map((y, i) => `<option value="${y}"${y === value ? " selected" : ""}>${D.meta.year_labels[i]}</option>`).join("");
    return el;
  }

  function bindStatic() {
    const m = D.meta, h = D.headline;
    const set = (name, value) => document.querySelectorAll(`[data-bind="${name}"]`).forEach((el) => { el.textContent = value; });
    set("year-range", `${m.base_year}–${m.latest_year}`);
    set("municipality-count", String(D.municipalities.length));
    set("headline-year", String(m.headline_year));
    set("latest-year", String(m.latest_year));
    set("base-year", String(m.base_year));
    set("generated-at", m.generated_at);
    set("low-rel", nf0.format(m.low_reliability_max_households));
    set("owner-share-g4", String(h.owner_share_pct["G4"]));
    set("owner-share-rest", String(h.owner_share_pct["Rest of NL"]));
    set("prelim-note", m.preliminary_years.length ? `${m.preliminary_years.join(", ")}* = preliminary income (CBS). Shaded.` : "");
    document.querySelectorAll('[data-bind="repo-link"]').forEach((a) => { a.href = m.repo_url + (a.dataset.path || ""); });
    document.getElementById("sources").innerHTML = m.sources.map((s) =>
      `<li><a href="${esc(s.url)}"><code>${esc(s.id)}</code></a> ${esc(s.title)}</li>`).join("") +
      `<li><a href="https://www.pdok.nl/"><code>PDOK</code></a> Municipal boundaries (planned for a map view)</li>`;
  }

  function renderAll() {
    document.querySelectorAll(".seg").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.basis === state.basis)));
    renderHero();
    renderTrends();
    renderRankings();
    renderGrowth();
    renderMuni();
  }

  function wire() {
    document.querySelectorAll(".seg").forEach((b) => b.addEventListener("click", () => {
      state.basis = b.dataset.basis; writeUrl(); renderAll();
    }));
    document.getElementById("split3").addEventListener("change", (e) => { state.split3 = e.target.checked; renderTrends(); });
    fillYearSelect("province-year", state.provYear).addEventListener("change", (e) => { state.provYear = +e.target.value; renderProvinces(); });
    fillYearSelect("rank-year", state.rankYear).addEventListener("change", (e) => { state.rankYear = +e.target.value; renderRankings(); });
    fillYearSelect("growth-year", state.growthYear).addEventListener("change", (e) => { state.growthYear = +e.target.value; renderGrowth(); });
    const provSel = document.getElementById("rank-province");
    D.groups.filter((g) => g.type === "province").sort((a, b) => a.name.localeCompare(b.name)).forEach((g) => {
      provSel.insertAdjacentHTML("beforeend", `<option value="${g.code}">${esc(g.name)}</option>`);
    });
    provSel.addEventListener("change", (e) => { state.rankProvince = e.target.value; state.showAll = false; renderRankings(); });
    document.getElementById("rank-region").addEventListener("change", (e) => { state.rankRegion = e.target.value; state.showAll = false; renderRankings(); });
    document.getElementById("rank-search").addEventListener("input", (e) => { state.rankSearch = e.target.value; renderRankings(); });
    document.getElementById("rank-more").addEventListener("click", () => { state.showAll = !state.showAll; renderTable(); });
    document.getElementById("rank-csv").addEventListener("click", downloadCsv);
    document.querySelectorAll("#rank-table th button").forEach((btn) => btn.addEventListener("click", () => {
      const k = btn.parentElement.dataset.sort;
      if (state.sortKey === k) state.sortDir *= -1;
      else { state.sortKey = k; state.sortDir = k === "name" || k === "province" || k === "rank" ? 1 : -1; }
      renderTable();
    }));
    const openRow = (e) => { const el = e.target.closest("[data-code]"); if (el) selectMuni(el.dataset.code, true); };
    document.querySelector("#rank-table tbody").addEventListener("click", openRow);
    document.querySelector("#rank-table tbody").addEventListener("keydown", (e) => { if (e.key === "Enter") openRow(e); });
    document.getElementById("top-least").addEventListener("click", openRow);
    document.getElementById("top-most").addEventListener("click", openRow);
  }

  function init(data) {
    D = data;
    const idx = new Map(D.meta.years.map((y, i) => [y, i]));
    Y = {
      idx: (y) => idx.get(y),
      label: (y) => D.meta.year_labels[idx.get(y)],
      isPrelim: (y) => D.meta.preliminary_years.includes(y),
    };
    state.rankYear = state.provYear = state.growthYear = D.meta.headline_year;
    readUrl();
    if (!D.municipalities.some((m) => m.code === state.muni)) state.muni = "GM0363";
    if (!D.municipalities.some((m) => m.code === state.muni)) state.muni = D.municipalities[0].code;
    document.getElementById("split3").checked = state.split3;
    bindStatic();
    setupLookup();
    wire();
    renderAll();
  }

  fetch("data/site_data.json")
    .then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then(init)
    .catch((err) => {
      document.getElementById("kpis").innerHTML =
        `<div class="kpi"><div class="kpi__label">Data not found</div><div class="kpi__note">Could not load <code>data/site_data.json</code> (${esc(err.message)}). ` +
        `Run <code>make site</code> and serve the folder with <code>make serve-site</code>; opening index.html from the file system does not allow loading data.</div></div>`;
    });
})();
