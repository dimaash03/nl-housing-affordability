/* Minimal SVG charts for the site: line, scatter and strip plots with hover tooltips.
   No dependencies, so the site works offline and on GitHub Pages without a build step. */
(function () {
  "use strict";

  const NS = "http://www.w3.org/2000/svg";

  function svgEl(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === undefined || v === null) continue;
      if (k === "style") node.setAttribute("style", v);
      else if (k === "text") node.textContent = v;
      else node.setAttribute(k, v);
    }
    if (parent) parent.appendChild(node);
    return node;
  }

  function ticks(min, max, count) {
    if (min === max) { min -= 1; max += 1; }
    const raw = (max - min) / Math.max(count, 1);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const norm = raw / mag;
    const step = (norm > 5 ? 10 : norm > 2 ? 5 : norm > 1 ? 2 : 1) * mag;
    const lo = Math.floor(min / step) * step;
    const hi = Math.ceil(max / step) * step;
    const out = [];
    for (let v = lo; v <= hi + step / 2; v += step) out.push(Math.round(v / step) * step);
    return { lo, hi, values: out, step };
  }

  // ---- Tooltip -----------------------------------------------------------------------------------
  const tip = {
    node: null,
    get el() { return this.node || (this.node = document.getElementById("tooltip")); },
    show(html, x, y) {
      const el = this.el;
      if (!el) return;
      el.innerHTML = html;
      el.hidden = false;
      const pad = 14;
      const w = el.offsetWidth, h = el.offsetHeight;
      let left = x + pad, top = y + pad;
      if (left + w > window.innerWidth - 8) left = x - w - pad;
      if (top + h > window.innerHeight - 8) top = y - h - pad;
      el.style.left = Math.max(8, left) + "px";
      el.style.top = Math.max(8, top) + "px";
    },
    hide() { if (this.el) this.el.hidden = true; },
  };

  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function textWidth(s, px) { return String(s).length * (px || 12) * 0.58; }

  // Re-render on resize; one observer per element.
  const observers = new WeakMap();
  function mount(el, render) {
    el._render = render;
    render();
    if (!observers.has(el) && "ResizeObserver" in window) {
      let last = el.clientWidth;
      const ro = new ResizeObserver(() => {
        if (Math.abs(el.clientWidth - last) > 4) { last = el.clientWidth; el._render(); }
      });
      ro.observe(el);
      observers.set(el, ro);
    }
  }

  function legendHtml(series) {
    return series
      .map((s) => {
        const swatch = s.dash
          ? `<svg width="18" height="10" aria-hidden="true"><line x1="0" y1="5" x2="18" y2="5" style="stroke:${s.color};stroke-width:2;stroke-dasharray:4 3"/></svg>`
          : `<i style="background:${s.color}"></i>`;
        return `<span>${swatch}${esc(s.name)}</span>`;
      })
      .join("");
  }

  // ---- Line chart -----------------------------------------------------------------------------------
  /**
   * opts: { x: number[], xLabels: string[], series: [{name, color, values, dash, width, label}],
   *         yFormat, invertY, yMin, yMax, includeZero, prelimFrom (x value), ref: {value, label},
   *         legend (default true for >= 2 series), directLabels (default true) }
   */
  function line(el, opts) {
    mount(el, () => drawLine(el, opts));
  }

  function drawLine(el, o) {
    el.innerHTML = "";
    const fmt = o.yFormat || ((v) => v.toFixed(1));
    const series = o.series.filter((s) => s.values.some((v) => v !== null && v !== undefined));
    const showLegend = o.legend !== false && series.length >= 2;
    if (showLegend) {
      const lg = document.createElement("div");
      lg.className = "legend";
      lg.innerHTML = legendHtml(series);
      el.appendChild(lg);
    }
    const W = el.clientWidth || 600;
    const lgEl = el.querySelector(".legend");
    const H = (el.clientHeight || 300) - (lgEl ? lgEl.offsetHeight + 6 : 0);
    const wide = W > 520;
    const labelW = o.directLabels === false || !wide ? 0 : Math.min(150, Math.max(...series.map((s) => textWidth(s.label || s.name))) + 14);
    const m = { top: 12, right: 12 + labelW, bottom: 28, left: 44 };
    const iw = Math.max(50, W - m.left - m.right), ih = Math.max(50, H - m.top - m.bottom);

    const all = series.flatMap((s) => s.values.filter((v) => v !== null && v !== undefined));
    if (o.ref) all.push(o.ref.value);
    let lo = o.yMin !== undefined ? o.yMin : Math.min(...all);
    let hi = o.yMax !== undefined ? o.yMax : Math.max(...all);
    if (o.includeZero) lo = Math.min(lo, 0);
    const padY = (hi - lo) * 0.06 || 1;
    const t = ticks(o.yMin !== undefined ? lo : lo - padY, o.yMax !== undefined ? hi : hi + padY, ih > 220 ? 5 : 4);
    const y0 = t.lo, y1 = t.hi;
    const xs = o.x;
    const xPos = (i) => m.left + (xs.length === 1 ? iw / 2 : (i / (xs.length - 1)) * iw);
    const yPos = (v) => o.invertY ? m.top + ((v - y0) / (y1 - y0)) * ih : m.top + ih - ((v - y0) / (y1 - y0)) * ih;

    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H, preserveAspectRatio: "none" }, el);

    // preliminary shading
    if (o.prelimFrom !== undefined) {
      const i = xs.indexOf(o.prelimFrom);
      if (i > 0) {
        const xa = (xPos(i - 1) + xPos(i)) / 2;
        svgEl("rect", { class: "prelim", x: xa, y: m.top, width: m.left + iw - xa + 6, height: ih }, svg);
        svgEl("text", { x: m.left + iw + 2, y: m.top + 10, "text-anchor": "end", text: "prelim.", style: "font-size:10px" }, svg);
      }
    }
    // grid + y axis
    for (const v of t.values) {
      const y = yPos(v);
      svgEl("line", { class: "gridline", x1: m.left, x2: m.left + iw, y1: y, y2: y }, svg);
      svgEl("text", { x: m.left - 8, y: y + 4, "text-anchor": "end", text: fmt(v) }, svg);
    }
    svgEl("line", { class: "baseline", x1: m.left, x2: m.left + iw, y1: m.top + ih, y2: m.top + ih }, svg);
    // x axis labels (thin out when narrow)
    const every = iw / xs.length < 34 ? (iw / xs.length < 18 ? 4 : 2) : 1;
    xs.forEach((_, i) => {
      if (i % every !== 0 && i !== xs.length - 1) return;
      svgEl("text", { x: xPos(i), y: m.top + ih + 18, "text-anchor": "middle", text: (o.xLabels || xs)[i] }, svg);
    });
    // reference line
    if (o.ref) {
      const y = yPos(o.ref.value);
      svgEl("line", { class: "ref", x1: m.left, x2: m.left + iw, y1: y, y2: y }, svg);
      if (o.ref.label) svgEl("text", { x: m.left + 6, y: y - 6, text: o.ref.label, style: "font-size:11px" }, svg);
    }
    // lines
    for (const s of series) {
      let d = "", pen = false;
      s.values.forEach((v, i) => {
        if (v === null || v === undefined) { pen = false; return; }
        d += (pen ? "L" : "M") + xPos(i).toFixed(1) + "," + yPos(v).toFixed(1);
        pen = true;
      });
      svgEl("path", {
        d, fill: "none",
        style: `stroke:${s.color};stroke-width:${s.width || 2};stroke-linejoin:round;stroke-linecap:round;${s.dash ? "stroke-dasharray:6 4;" : ""}`,
      }, svg);
    }
    // direct labels at the end, nudged apart
    if (labelW) {
      const ends = series.map((s) => {
        let i = s.values.length - 1;
        while (i >= 0 && (s.values[i] === null || s.values[i] === undefined)) i--;
        return { s, i, y: yPos(s.values[i]) };
      }).filter((e) => e.i >= 0).sort((a, b) => a.y - b.y);
      for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 14) ends[k].y = ends[k - 1].y + 14;
      for (const e of ends) {
        svgEl("circle", { cx: xPos(e.i), cy: yPos(e.s.values[e.i]), r: 3, style: `fill:${e.s.color}` }, svg);
        svgEl("text", { class: "label", x: m.left + iw + 8, y: e.y + 4, text: e.s.label || e.s.name }, svg);
      }
    }
    // hover layer
    const guide = svgEl("line", { class: "guide", y1: m.top, y2: m.top + ih, visibility: "hidden" }, svg);
    const dots = series.map((s) => svgEl("circle", { r: 4.5, visibility: "hidden", style: `fill:${s.color};stroke:var(--surface);stroke-width:2` }, svg));
    const hit = svgEl("rect", { class: "hit", x: m.left - 10, y: m.top, width: iw + 20, height: ih }, svg);
    const move = (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(xs.length - 1, Math.round(((px - m.left) / iw) * (xs.length - 1))));
      guide.setAttribute("x1", xPos(i)); guide.setAttribute("x2", xPos(i)); guide.setAttribute("visibility", "visible");
      const rows = [];
      series.forEach((s, k) => {
        const v = s.values[i];
        if (v === null || v === undefined) { dots[k].setAttribute("visibility", "hidden"); return; }
        dots[k].setAttribute("cx", xPos(i)); dots[k].setAttribute("cy", yPos(v)); dots[k].setAttribute("visibility", "visible");
        rows.push({ s, v });
      });
      rows.sort((a, b) => (o.invertY ? a.v - b.v : b.v - a.v));
      const html = `<b>${esc((o.xLabels || xs)[i])}</b>` + rows.map(({ s, v }) =>
        `<div class="row"><span><i style="background:${s.color}"></i>${esc(s.name)}</span><span>${esc((o.tipFormat || fmt)(v))}</span></div>`).join("");
      tip.show(html, ev.clientX, ev.clientY);
    };
    hit.addEventListener("mousemove", move);
    hit.addEventListener("touchstart", (ev) => move(ev.touches[0]), { passive: true });
    hit.addEventListener("mouseleave", () => {
      tip.hide(); guide.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden"));
    });
  }

  // ---- Scatter -----------------------------------------------------------------------------------------
  /**
   * opts: { points: [{id, x, y, color, r, tip (html), front}], xLabel, yLabel, xFormat, yFormat,
   *         diagonal (y = x line), highlightId, onClick(id) }
   */
  function scatter(el, opts) { mount(el, () => drawScatter(el, opts)); }

  function drawScatter(el, o) {
    el.innerHTML = "";
    const W = el.clientWidth || 600, H = el.clientHeight || 500;
    const m = { top: 14, right: 16, bottom: 44, left: 68 };
    const iw = W - m.left - m.right, ih = H - m.top - m.bottom;
    const pts = o.points.filter((p) => p.x !== null && p.y !== null && p.x !== undefined && p.y !== undefined);
    const xv = pts.map((p) => p.x), yv = pts.map((p) => p.y);
    const tx = ticks(Math.min(...xv), Math.max(...xv), W > 520 ? 6 : 4);
    const ty = ticks(Math.min(...yv), Math.max(...yv), 6);
    const xPos = (v) => m.left + ((v - tx.lo) / (tx.hi - tx.lo)) * iw;
    const yPos = (v) => m.top + ih - ((v - ty.lo) / (ty.hi - ty.lo)) * ih;
    const xf = o.xFormat || String, yf = o.yFormat || String;
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H }, el);
    for (const v of ty.values) {
      svgEl("line", { class: "gridline", x1: m.left, x2: m.left + iw, y1: yPos(v), y2: yPos(v) }, svg);
      svgEl("text", { x: m.left - 8, y: yPos(v) + 4, "text-anchor": "end", text: yf(v) }, svg);
    }
    for (const v of tx.values) {
      svgEl("line", { class: "gridline", y1: m.top, y2: m.top + ih, x1: xPos(v), x2: xPos(v) }, svg);
      svgEl("text", { x: xPos(v), y: m.top + ih + 18, "text-anchor": "middle", text: xf(v) }, svg);
    }
    svgEl("text", { x: m.left + iw / 2, y: H - 4, "text-anchor": "middle", text: o.xLabel, class: "label" }, svg);
    svgEl("text", { x: 14, y: m.top + ih / 2, "text-anchor": "middle", text: o.yLabel, class: "label", transform: `rotate(-90 14 ${m.top + ih / 2})` }, svg);
    if (o.diagonal) {
      const a = Math.max(tx.lo, ty.lo), b = Math.min(tx.hi, ty.hi);
      if (a < b) {
        svgEl("line", { class: "ref", x1: xPos(a), y1: yPos(a), x2: xPos(b), y2: yPos(b) }, svg);
        svgEl("text", { x: xPos(b) - 6, y: yPos(b) + 16, "text-anchor": "end", text: "prices = incomes", style: "font-size:11px" }, svg);
      }
      svgEl("text", { x: m.left + 8, y: m.top + 14, text: "↑ prices outgrew incomes", style: "font-size:11px" }, svg);
    }
    const ordered = pts.slice().sort((a, b) => (a.front ? 1 : 0) - (b.front ? 1 : 0) || (a.id === o.highlightId) - (b.id === o.highlightId));
    for (const p of ordered) {
      const isHi = p.id === o.highlightId;
      const c = svgEl("circle", {
        class: "dot", cx: xPos(p.x), cy: yPos(p.y), r: isHi ? 7 : p.r || 4,
        style: `fill:${p.color};fill-opacity:${isHi || p.front ? 0.95 : 0.55};stroke:${isHi ? "var(--ink)" : "var(--surface)"};stroke-width:${isHi ? 2 : 1}`,
      }, svg);
      c.addEventListener("mousemove", (ev) => tip.show(p.tip, ev.clientX, ev.clientY));
      c.addEventListener("mouseleave", () => tip.hide());
      if (o.onClick) c.addEventListener("click", () => { tip.hide(); o.onClick(p.id); });
      if (isHi && p.label) {
        svgEl("text", { class: "label", x: xPos(p.x) + 10, y: yPos(p.y) - 8, text: p.label }, svg);
      }
    }
  }

  // ---- Strip plot ----------------------------------------------------------------------------------------
  /** opts: { values: [{id, v, label}], highlightId, format, refs: [{value, label}], onClick } */
  function strip(el, opts) { mount(el, () => drawStrip(el, opts)); }

  function drawStrip(el, o) {
    el.innerHTML = "";
    const W = el.clientWidth || 600, H = el.clientHeight || 110;
    const m = { top: 40, right: 16, bottom: 26, left: 16 };
    const iw = W - m.left - m.right;
    const vals = o.values.filter((d) => d.v !== null && d.v !== undefined);
    const t = ticks(Math.min(...vals.map((d) => d.v)), Math.max(...vals.map((d) => d.v)), W > 520 ? 8 : 4);
    const xPos = (v) => m.left + ((v - t.lo) / (t.hi - t.lo)) * iw;
    const fmt = o.format || ((v) => v.toFixed(1));
    const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, width: W, height: H }, el);
    const yA = m.top, yB = H - m.bottom;
    for (const v of t.values) svgEl("text", { x: xPos(v), y: H - 6, "text-anchor": "middle", text: fmt(v) }, svg);
    svgEl("line", { class: "baseline", x1: m.left, x2: m.left + iw, y1: yB, y2: yB }, svg);
    for (const d of vals) {
      if (d.id === o.highlightId) continue;
      const tick = svgEl("line", { x1: xPos(d.v), x2: xPos(d.v), y1: yA + 8, y2: yB, style: "stroke:var(--s-rest);stroke-opacity:.35;stroke-width:1.5" }, svg);
      tick.addEventListener("mousemove", (ev) => tip.show(`<b>${esc(d.label)}</b>PTI ${fmt(d.v)}`, ev.clientX, ev.clientY));
      tick.addEventListener("mouseleave", () => tip.hide());
      if (o.onClick) { tick.style.cursor = "pointer"; tick.addEventListener("click", () => { tip.hide(); o.onClick(d.id); }); }
    }
    for (const r of o.refs || []) {
      svgEl("line", { class: "ref", x1: xPos(r.value), x2: xPos(r.value), y1: yA, y2: yB }, svg);
      svgEl("text", { x: xPos(r.value), y: yA - 4, "text-anchor": "middle", text: r.label, style: "font-size:11px" }, svg);
    }
    const h = vals.find((d) => d.id === o.highlightId);
    if (h) {
      const x = xPos(h.v);
      svgEl("line", { x1: x, x2: x, y1: yA - 2, y2: yB, style: "stroke:var(--s-muni);stroke-width:3.5;stroke-linecap:round" }, svg);
      const anchor = x < 80 ? "start" : x > W - 80 ? "end" : "middle";
      svgEl("text", { class: "label", x, y: 14, "text-anchor": anchor, text: `${h.label} ${fmt(h.v)}` }, svg);
    }
  }

  window.Charts = { line, scatter, strip, tip, esc };
})();
