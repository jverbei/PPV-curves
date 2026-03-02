import React, { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip,
  ResponsiveContainer, ReferenceArea, ReferenceLine, Customized,
  ScatterChart, Scatter, ZAxis, Cell,
} from "recharts";

const EPS = 1e-9;
function clamp(x, lo = 0, hi = 1) { if (Number.isNaN(x)) return lo; return Math.max(lo, Math.min(hi, x)); }
function clamp01(x) { return clamp(x, 0, 1); }
function normalizeNumericString(v) { if (v == null) return ""; return String(v).trim().replace(/,/g, "."); }
function parseProbInput(value) {
  const raw = normalizeNumericString(value); if (!raw) return NaN;
  const hasPct = /%$/.test(raw); const s = raw.replace(/%$/, ""); let v = Number(s);
  if (!Number.isFinite(v)) return NaN; if (hasPct || v > 1) v = v / 100; return clamp01(v);
}
function parsePercentInput(value) {
  const s = String(normalizeNumericString(value) ?? "").trim(); if (!s) return NaN;
  const hasPct = /%$/.test(s); const num = Number(s.replace(/%$/, ""));
  if (!Number.isFinite(num)) return NaN; let v = num;
  if (!hasPct && v <= 1 && s.includes(".")) v = v * 100; return clamp(v, 0, 100);
}
function lrPlus(Se, Sp) { const d = 1 - Sp; if (d <= EPS) return Infinity; return Se / d; }
function lrMinus(Se, Sp) { if (Sp <= EPS) return Infinity; return (1 - Se) / Sp; }
function ppvFromK(p, k) {
  if (!Number.isFinite(k)) return p <= EPS ? 0 : 1;
  const pc = clamp01(p); return (k * pc) / (1 + (k - 1) * pc);
}
function npvDirect(p, Se, Sp) {
  const pc = clamp(p, EPS, 1 - EPS);
  const num = Sp * (1 - pc); const den = (1 - Se) * pc + Sp * (1 - pc);
  if (den <= EPS) return 1; return num / den;
}
function integrate(f, a, b, n = 1000) {
  const ac = clamp01(a), bc = clamp01(b); if (bc <= ac + EPS) return NaN;
  const N = n % 2 === 0 ? n : n + 1; const h = (bc - ac) / N;
  let sum = f(ac) + f(bc);
  for (let i = 1; i < N; i++) { const x = ac + i * h; sum += (i % 2 === 0 ? 2 : 4) * f(x); }
  return (h / 3) * sum;
}
function calcIPPV(Se, Sp, a = 0, b = 1) {
  const k = lrPlus(Se, Sp); const len = b - a;
  if (len <= EPS) return NaN; return integrate(p => ppvFromK(p, k), a, b) / len;
}
function calcINPV(Se, Sp, a = 0, b = 1) {
  const len = b - a; if (len <= EPS) return NaN;
  return integrate(p => npvDirect(p, Se, Sp), a, b) / len;
}
function distToIdeal(ippv, inpv) { return Math.sqrt((1 - ippv) ** 2 + (1 - inpv) ** 2); }
function computePareto(points) {
  const dominated = new Set();
  for (let i = 0; i < points.length; i++) {
    for (let j = 0; j < points.length; j++) {
      if (i === j) continue; const a = points[i], b = points[j];
      if (b.ippv >= a.ippv && b.inpv >= a.inpv && (b.ippv > a.ippv || b.inpv > a.inpv)) { dominated.add(a.id); break; }
    }
  }
  return new Set(points.map(p => p.id).filter(id => !dominated.has(id)));
}
function makeMergedData(studies, startPct = 0, endPct = 100, stepPct = 1) {
  const points = [];
  for (let pct = startPct; pct <= endPct + EPS; pct += stepPct) {
    const p = clamp(pct / 100, EPS, 1 - EPS); const row = { pPct: Number(pct.toFixed(3)) };
    for (const s of studies) { row[`PPV_${s.id}`] = ppvFromK(p, s.k); row[`NPV_${s.id}`] = npvDirect(p, s.Se, s.Sp); }
    points.push(row);
  }
  return points;
}
function uid() { if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID(); return `id_${Math.random().toString(36).slice(2)}_${Date.now()}`; }
function safeDomain(domain) {
  const [a0, b0] = domain; const a = clamp(Number(a0), 0, 100); const b = clamp(Number(b0), 0, 100);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return [0, 100];
  if (b - a < EPS) return [Math.max(0, a - 0.5), Math.min(100, b + 0.5)]; return [a, b];
}
const COLORS = ["#2563eb", "#16a34a", "#dc2626", "#9333ea", "#0891b2", "#b45309", "#db2777", "#10b981"];

async function exportChartAsPng(svgWrapperRef, filename = "chart.png", scale = 2) {
  const svgEl = svgWrapperRef.current?.querySelector("svg");
  if (!svgEl) throw new Error("SVG element not found.");
  const clone = svgEl.cloneNode(true);
  const { width, height } = svgEl.getBoundingClientRect();
  clone.setAttribute("width", width); clone.setAttribute("height", height);
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", "100%"); bg.setAttribute("height", "100%"); bg.setAttribute("fill", "white");
  clone.insertBefore(bg, clone.firstChild);
  const styleEl = document.createElementNS("http://www.w3.org/2000/svg", "style");
  styleEl.textContent = "* { font-family: ui-sans-serif, system-ui, sans-serif; }";
  clone.insertBefore(styleEl, clone.firstChild);
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(clone)], { type: "image/svg+xml;charset=utf-8" }));
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale); canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d"); ctx.scale(scale, scale);
      ctx.fillStyle = "white"; ctx.fillRect(0, 0, width, height); ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => {
        if (!blob) { reject(new Error("toBlob failed")); return; }
        const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = filename; a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000); resolve();
      }, "image/png");
    };
    img.onerror = e => { URL.revokeObjectURL(url); reject(e); }; img.src = url;
  });
}

async function copyTableToClipboard(rows, headers) {
  if (!rows.length) throw new Error("No data.");
  const thS = `style="border:1px solid #cbd5e1;padding:6px 10px;background:#f1f5f9;font-weight:600;text-align:left;"`;
  const tdS = `style="border:1px solid #cbd5e1;padding:6px 10px;"`;
  const html = [`<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;">`,
    `<thead><tr>${headers.map(h => `<th ${thS}>${h}</th>`).join("")}</tr></thead><tbody>`,
    ...rows.map(r => `<tr>${r.map(c => `<td ${tdS}>${c}</td>`).join("")}</tr>`),
    `</tbody></table>`].join("");
  const tsv = [headers, ...rows].map(r => r.join("\t")).join("\n");
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([new ClipboardItem({
        "text/html": new Blob([html], { type: "text/html" }),
        "text/plain": new Blob([tsv], { type: "text/plain" }),
      })]);
      return "html";
    } catch {}
  }
  await navigator.clipboard.writeText(tsv); return "text";
}

function SvgLegend({ curves = [], width = 600, offset = {}, margin = {} }) {
  if (!curves.length) return null;
  const plotLeft = offset.left ?? (margin.left ?? 0);
  const plotWidth = offset.width ?? (width - (margin.left ?? 0) - (margin.right ?? 0));
  const plotTop = offset.top ?? (margin.top ?? 40);
  const FS = 13, CW = 7.2, SW = 22, GAP = 7, CS = 18, RH = 20, PY = 6;
  const items = curves.map(c => ({ color: c.color, label: c.label ?? c.name, style: c.style ?? "solid", itemW: SW + GAP + (c.label ?? c.name).length * CW }));
  const rows = []; let cur = [], curW = 0;
  for (const item of items) {
    const needed = cur.length === 0 ? item.itemW : curW + CS + item.itemW;
    if (cur.length > 0 && needed > plotWidth) { rows.push(cur); cur = [item]; curW = item.itemW; }
    else { cur.push(item); curW = needed; }
  }
  if (cur.length) rows.push(cur);
  const legendTop = plotTop - (rows.length * RH + PY) - 4;
  return (
    <g>
      {rows.map((row, ri) => {
        const rowW = row.reduce((s, it) => s + it.itemW, 0) + CS * (row.length - 1);
        const rx = plotLeft + plotWidth / 2 - rowW / 2; let cursor = rx;
        const ry = legendTop + PY + ri * RH;
        return row.map((item, ci) => {
          const x = cursor; cursor += item.itemW + CS;
          return (
            <g key={`${ri}-${ci}`}>
              <line x1={x} y1={ry + FS / 2} x2={x + SW} y2={ry + FS / 2}
                stroke={item.color} strokeWidth={2.5} strokeLinecap="round"
                strokeDasharray={item.style === "dashed" ? "5 3" : undefined} />
              <text x={x + SW + GAP} y={ry + FS / 2} fontSize={FS} fill="#334155"
                fontFamily="ui-sans-serif, system-ui, sans-serif" dominantBaseline="middle">
                {item.label}
              </text>
            </g>
          );
        });
      })}
    </g>
  );
}
function computeLegendTopMargin(n, pw = 700) {
  if (n === 0) return 24;
  const ipr = Math.max(1, Math.floor((pw + 18) / (120 + 18)));
  return Math.ceil(n / ipr) * 20 + 6 + 16;
}

function ToggleBtn({ active, onClick, children }) {
  return (
    <button onClick={onClick} className={`px-3 py-1.5 text-sm rounded-xl border transition-colors ${active ? "bg-slate-900 text-white border-slate-900" : "bg-white text-slate-700 border-slate-200 hover:bg-slate-50"}`}>
      {children}
    </button>
  );
}

function ExportBtn({ status, onClick, disabled, label = "Export PNG" }) {
  const base = "inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors";
  const cls = status === "done" ? "bg-green-50 border-green-300 text-green-700" :
    status === "error" ? "bg-red-50 border-red-300 text-red-700" :
    disabled ? "bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed" :
    "bg-white border-slate-300 text-slate-700 hover:bg-slate-50";
  return (
    <button onClick={onClick} disabled={disabled || status === "exporting"} className={`${base} ${cls}`}>
      {status === "exporting" ? <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-slate-400 border-t-transparent rounded-full" />Exporting…</> :
       status === "done" ? <>✓ Saved!</> : status === "error" ? <>✗ Failed</> : <>
         <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
           <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
         </svg>{label}</>}
    </button>
  );
}

function ModelDot({ cx, cy, payload, highlightId, paretoIds, showPareto }) {
  const isH = payload?.id === highlightId, isP = paretoIds?.has(payload?.id), r = isH ? 9 : 7;
  return (
    <g>
      {showPareto && isP && <circle cx={cx} cy={cy} r={r + 4} fill="none" stroke="#f59e0b" strokeWidth={2} />}
      <circle cx={cx} cy={cy} r={r} fill={payload?.color ?? "#888"}
        stroke={isH ? "#1e293b" : "#fff"} strokeWidth={isH ? 2.5 : 1.5} style={{ cursor: "pointer" }} />
    </g>
  );
}

function ScatterTip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const d = payload[0]?.payload; if (!d) return null;
  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-lg p-3 text-xs leading-relaxed min-w-[180px]">
      <p className="font-semibold text-slate-800 mb-1">{d.name}</p>
      <p>Se: <b>{(d.Se * 100).toFixed(1)}%</b> · Sp: <b>{(d.Sp * 100).toFixed(1)}%</b></p>
      <p>LR+: <b>{Number.isFinite(d.kp) ? d.kp.toFixed(2) : "∞"}</b> · LR−: <b>{Number.isFinite(d.km) ? d.km.toFixed(3) : "∞"}</b></p>
      <hr className="my-1 border-slate-100" />
      <p>iPPV: <b>{(d.ippv * 100).toFixed(1)}%</b></p>
      <p>iNPV: <b>{(d.inpv * 100).toFixed(1)}%</b></p>
      <p>Distance to (1,1): <b>{Number.isFinite(d.dist) ? d.dist.toFixed(3) : "—"}</b></p>
      <p className="text-slate-400 mt-1 italic">Equal weighting of iPPV and iNPV assumed.</p>
    </div>
  );
}

export default function App() {
  useEffect(() => { document.title = "PPV/NPV Decision Framework"; }, []);

  const [title, setTitle] = useState("");
  const [seInput, setSeInput] = useState("");
  const [spInput, setSpInput] = useState("");
  const [studies, setStudies] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSe, setEditSe] = useState("");
  const [editSp, setEditSp] = useState("");
  const [bandStart, setBandStart] = useState(5);
  const [bandEnd, setBandEnd] = useState(15);
  const [viewMode, setViewMode] = useState("full");
  const [showPPV, setShowPPV] = useState(true);
  const [showNPV, setShowNPV] = useState(true);
  const [showInterpBands, setShowInterpBands] = useState(false);
  const [scatterMode, setScatterMode] = useState("global");
  const [showQuadrants, setShowQuadrants] = useState(false);
  const [showPareto, setShowPareto] = useState(true);
  const [ippvThresh, setIppvThresh] = useState(0.70);
  const [inpvThresh, setInpvThresh] = useState(0.95);
  const [sortKey, setSortKey] = useState("name");
  const [sortDir, setSortDir] = useState(1);
  const [highlightId, setHighlightId] = useState(null);
  const [exportCurveStatus, setExportCurveStatus] = useState(null);
  const [exportScatterStatus, setExportScatterStatus] = useState(null);
  const [copyStatus, setCopyStatus] = useState(null);
  const curveChartRef = useRef(null);
  const scatterChartRef = useRef(null);

  const clinicalBand = useMemo(() => {
    const a = clamp(Number(bandStart), 0, 100), b = clamp(Number(bandEnd), 0, 100);
    return a <= b ? [a, b] : [b, a];
  }, [bandStart, bandEnd]);

  const xDomain = useMemo(() => safeDomain(viewMode === "full" ? [0, 100] : clinicalBand), [viewMode, clinicalBand]);
  function computeRangeTicks(a, b) {
    const step = Math.max(1, b - a) / 4;
    return [a, a + step, a + 2 * step, a + 3 * step, b].map(v => Math.round(v * 10) / 10).filter((v, i, arr) => i === 0 || v > arr[i - 1]);
  }
  const xTicks = viewMode === "full" ? [0, 25, 50, 75, 100] : computeRangeTicks(xDomain[0], xDomain[1]);
  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  const studyMetrics = useMemo(() => {
    const ba = clinicalBand[0] / 100, bb = clinicalBand[1] / 100;
    return studies.map((s, index) => {
      const kp = lrPlus(s.Se, s.Sp), km = lrMinus(s.Se, s.Sp);
      const ippvG = calcIPPV(s.Se, s.Sp, 0, 1), inpvG = calcINPV(s.Se, s.Sp, 0, 1);
      const ippvB = calcIPPV(s.Se, s.Sp, ba, bb), inpvB = calcINPV(s.Se, s.Sp, ba, bb);
      return {
        ...s, color: COLORS[index % COLORS.length], kp, km,
        ippvGlobal: ippvG, inpvGlobal: inpvG, distGlobal: distToIdeal(ippvG, inpvG),
        ippvBand: ippvB, inpvBand: inpvB,
        distBand: (Number.isFinite(ippvB) && Number.isFinite(inpvB)) ? distToIdeal(ippvB, inpvB) : NaN,
      };
    });
  }, [studies, clinicalBand]);

  const paretoGlobal = useMemo(() => computePareto(studyMetrics.map(s => ({ id: s.id, ippv: s.ippvGlobal, inpv: s.inpvGlobal }))), [studyMetrics]);
  const paretoBand = useMemo(() => computePareto(studyMetrics.filter(s => Number.isFinite(s.ippvBand)).map(s => ({ id: s.id, ippv: s.ippvBand, inpv: s.inpvBand }))), [studyMetrics]);
  const activePareto = scatterMode === "global" ? paretoGlobal : paretoBand;

  const { mergedData, curveItems } = useMemo(() => {
    const [start, end] = xDomain;
    const merged = makeMergedData(studyMetrics, start, end, 1);
    const items = [];
    if (showPPV) studyMetrics.forEach(s => items.push({ color: s.color, label: `${s.name} PPV`, style: "solid" }));
    if (showNPV) studyMetrics.forEach(s => items.push({ color: s.color, label: `${s.name} NPV`, style: "dashed" }));
    return { mergedData: merged, curveItems: items };
  }, [studyMetrics, xDomain, showPPV, showNPV]);

  const scatterData = useMemo(() =>
    studyMetrics.map(s => ({
      id: s.id, name: s.name, color: s.color, Se: s.Se, Sp: s.Sp, kp: s.kp, km: s.km,
      x: scatterMode === "global" ? s.ippvGlobal : s.ippvBand,
      y: scatterMode === "global" ? s.inpvGlobal : s.inpvBand,
      ippv: scatterMode === "global" ? s.ippvGlobal : s.ippvBand,
      inpv: scatterMode === "global" ? s.inpvGlobal : s.inpvBand,
      dist: scatterMode === "global" ? s.distGlobal : s.distBand,
    })).filter(d => Number.isFinite(d.x) && Number.isFinite(d.y)),
    [studyMetrics, scatterMode]);

  const sortedMetrics = useMemo(() => {
    const copy = [...studyMetrics];
    copy.sort((a, b) => {
      const va = sortKey === "name" ? a.name.toLowerCase() : a[sortKey];
      const vb = sortKey === "name" ? b.name.toLowerCase() : b[sortKey];
      if (typeof va === "string") return sortDir * va.localeCompare(vb);
      if (!Number.isFinite(va)) return 1; if (!Number.isFinite(vb)) return -1;
      return sortDir * (va - vb);
    });
    return copy;
  }, [studyMetrics, sortKey, sortDir]);

  function toggleSort(key) { if (sortKey === key) setSortDir(d => -d); else { setSortKey(key); setSortDir(1); } }
  const rangeLabel = `${clinicalBand[0]}–${clinicalBand[1]}%`;
  const fmt = v => Number.isFinite(v) ? `${(v * 100).toFixed(1)}%` : "—";

  function addStudy() {
    const Se = parseProbInput(seInput), Sp = parseProbInput(spInput);
    const name = title.trim() || `Study ${studies.length + 1}`;
    const errors = [];
    if (!Number.isFinite(Se)) errors.push("Please provide a valid sensitivity.");
    if (!Number.isFinite(Sp)) errors.push("Please provide a valid specificity.");
    if (errors.length) { alert(errors.join("\n")); return; }
    setStudies(s => [...s, { id: uid(), name, Se, Sp, k: lrPlus(Se, Sp) }]);
    setSeInput(""); setSpInput(""); setTitle("");
  }
  function startEdit(s) { setEditingId(s.id); setEditTitle(s.name); setEditSe((s.Se * 100).toFixed(1) + "%"); setEditSp((s.Sp * 100).toFixed(1) + "%"); }
  function cancelEdit() { setEditingId(null); setEditTitle(""); setEditSe(""); setEditSp(""); }
  function saveEdit(id) {
    const Se = parseProbInput(editSe), Sp = parseProbInput(editSp), name = editTitle.trim() || "Untitled";
    const errors = [];
    if (!Number.isFinite(Se)) errors.push("Please provide a valid sensitivity.");
    if (!Number.isFinite(Sp)) errors.push("Please provide a valid specificity.");
    if (errors.length) { alert(errors.join("\n")); return; }
    setStudies(prev => prev.map(s => s.id !== id ? s : { ...s, name, Se, Sp, k: lrPlus(Se, Sp) }));
    cancelEdit();
  }
  function removeStudy(id) { setStudies(s => s.filter(x => x.id !== id)); if (highlightId === id) setHighlightId(null); }

  function makeExportHandler(ref, setStatus, filename) {
    return async () => {
      if (!studies.length) { setStatus("error"); setTimeout(() => setStatus(null), 2500); return; }
      setStatus("exporting");
      try { await exportChartAsPng(ref, filename, 2); setStatus("done"); }
      catch (e) { console.error(e); setStatus("error"); }
      finally { setTimeout(() => setStatus(null), 2500); }
    };
  }
  const handleExportCurve = useCallback(makeExportHandler(curveChartRef, setExportCurveStatus, "ppv-npv-curves.png"), [studies]);
  const handleExportScatter = useCallback(makeExportHandler(scatterChartRef, setExportScatterStatus, "model-space.png"), [studies]);

  const handleCopyTable = useCallback(async () => {
    if (!studies.length) { setCopyStatus("error"); setTimeout(() => setCopyStatus(null), 2500); return; }
    setCopyStatus("copying");
    try {
      const headers = ["#", "Name", "Se", "Sp", "LR+", "LR−",
        "iPPV global", "iNPV global", "Dist global", "Pareto global",
        `iPPV ${rangeLabel}`, `iNPV ${rangeLabel}`, `Dist ${rangeLabel}`, `Pareto ${rangeLabel}`];
      const rows = sortedMetrics.map((s, idx) => [
        String(idx + 1), s.name, `${(s.Se * 100).toFixed(1)}%`, `${(s.Sp * 100).toFixed(1)}%`,
        Number.isFinite(s.kp) ? s.kp.toFixed(2) : "∞", Number.isFinite(s.km) ? s.km.toFixed(3) : "∞",
        fmt(s.ippvGlobal), fmt(s.inpvGlobal), s.distGlobal.toFixed(3), paretoGlobal.has(s.id) ? "Yes" : "No",
        fmt(s.ippvBand), fmt(s.inpvBand), Number.isFinite(s.distBand) ? s.distBand.toFixed(3) : "—", paretoBand.has(s.id) ? "Yes" : "—",
      ]);
      const mode = await copyTableToClipboard(rows, headers);
      setCopyStatus(mode === "html" ? "done" : "text");
    } catch (e) { console.error(e); setCopyStatus("error"); }
    finally { setTimeout(() => setCopyStatus(null), 2500); }
  }, [sortedMetrics, paretoGlobal, paretoBand, rangeLabel]);

  const interpBands = [
    { y0: 0.0, y1: 0.2, color: "#f44336" }, { y0: 0.2, y1: 0.35, color: "#ff9800" },
    { y0: 0.35, y1: 0.5, color: "#ffeb3b" }, { y0: 0.5, y1: 0.65, color: "#8bc34a" }, { y0: 0.65, y1: 1.0, color: "#2e7d32" },
  ];
  const interpLines = [0.2, 0.35, 0.5, 0.65];

  const paretoSegs = useMemo(() => {
    if (!showPareto || scatterData.length < 2) return [];
    const pts = scatterData.filter(d => activePareto.has(d.id)).sort((a, b) => a.x - b.x);
    return pts.slice(1).map((pt, i) => ({ x1: pts[i].x, y1: pts[i].y, x2: pt.x, y2: pt.y }));
  }, [scatterData, activePareto, showPareto]);

  const SortInd = ({ col }) => <span className="ml-1 text-slate-400 font-normal">{sortKey === col ? (sortDir === 1 ? "↑" : "↓") : "↕"}</span>;

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="max-w-7xl mx-auto px-4 py-6">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">PPV / NPV Decision Framework</h1>
          <p className="text-sm text-slate-500 mt-1">Multi-study comparison of predictive values, integrated metrics, and Pareto-optimal model selection.</p>
        </header>

        <div className="bg-white rounded-2xl shadow p-4 mb-6">
          <div className="grid md:grid-cols-5 gap-3 items-end">
            <div className="md:col-span-2">
              <label className="block text-sm font-medium">Title (paper / model)</label>
              <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="e.g., Ameloblastoma CNN (Jansen 2024)" value={title}
                onChange={e => setTitle(e.target.value)} onKeyDown={e => e.key === "Enter" && addStudy()} />
            </div>
            <div>
              <label className="block text-sm font-medium">Sensitivity (Se)</label>
              <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="0.90 or 90%" value={seInput}
                onChange={e => setSeInput(e.target.value)} onKeyDown={e => e.key === "Enter" && addStudy()} />
            </div>
            <div>
              <label className="block text-sm font-medium">Specificity (Sp)</label>
              <input className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="0.95 or 95%" value={spInput}
                onChange={e => setSpInput(e.target.value)} onKeyDown={e => e.key === "Enter" && addStudy()} />
            </div>
            <div>
              <button className="w-full rounded-xl bg-blue-600 text-white px-4 py-2 font-medium hover:bg-blue-700 active:bg-blue-800" onClick={addStudy}>Add study</button>
            </div>
          </div>
          <div className="mt-5">
            <label className="block text-sm font-medium mb-2">Clinical prevalence band</label>
            <div className="grid grid-cols-2 gap-3 md:max-w-sm">
              <div>
                <label className="block text-xs text-slate-500">Start (%)</label>
                <input type="number" min={0} max={100} step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandStart} onChange={e => setBandStart(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={e => { const v = parsePercentInput(e.target.value); if (Number.isFinite(v)) setBandStart(v); }} />
              </div>
              <div>
                <label className="block text-xs text-slate-500">End (%)</label>
                <input type="number" min={0} max={100} step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandEnd} onChange={e => setBandEnd(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={e => { const v = parsePercentInput(e.target.value); if (Number.isFinite(v)) setBandEnd(v); }} />
              </div>
            </div>
            <p className="text-xs text-slate-400 mt-2">Active band: {clinicalBand[0]}–{clinicalBand[1]}%</p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="inline-flex rounded-xl overflow-hidden border border-slate-200">
            <ToggleBtn active={viewMode === "full"} onClick={() => setViewMode("full")}>Full (0–100%)</ToggleBtn>
            <ToggleBtn active={viewMode === "range"} onClick={() => setViewMode("range")}>Band ({clinicalBand[0]}–{clinicalBand[1]}%)</ToggleBtn>
          </div>
          <div className="inline-flex rounded-xl overflow-hidden border border-slate-200">
            <ToggleBtn active={showPPV} onClick={() => setShowPPV(v => !v)}>PPV</ToggleBtn>
            <ToggleBtn active={showNPV} onClick={() => setShowNPV(v => !v)}>NPV</ToggleBtn>
          </div>
          <ToggleBtn active={showInterpBands} onClick={() => setShowInterpBands(v => !v)}>Interpretation bands</ToggleBtn>
        </div>

        <div className="bg-white rounded-2xl shadow p-4 mb-6 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold">PPV & NPV curves</h2>
            <div className="flex items-center gap-3">
              <span className="text-sm text-slate-400">Band: {clinicalBand[0]}–{clinicalBand[1]}%</span>
              <ExportBtn status={exportCurveStatus} onClick={handleExportCurve} disabled={!studies.length} />
            </div>
          </div>
          <div className="w-full" ref={curveChartRef}>
            <div className="relative w-full" style={{ paddingTop: "62%" }}>
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={mergedData} margin={{ top: computeLegendTopMargin(curveItems.length), right: 32, bottom: 64, left: 130 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="pPct" domain={xDomain} ticks={xTicks} interval={0} allowDataOverflow
                      tickFormatter={v => `${v}%`} label={{ value: "Prevalence", position: "bottom", offset: 10 }} />
                    <YAxis type="number" domain={[0, 1]} ticks={yTicks} allowDataOverflow
                      tickFormatter={v => `${Math.round(v * 100)}%`}
                      label={{ value: "Predictive Value", angle: -90, position: "insideLeft", offset: 10 }} />
                    <Tooltip formatter={(v, n) => typeof v === "number" ? [`${(v * 100).toFixed(1)}%`, n] : [v, n]}
                      labelFormatter={l => `Prevalence: ${Number(l).toFixed(1)}%`}
                      contentStyle={{ backgroundColor: "#fff", border: "1px solid #e2e8f0" }} wrapperStyle={{ outline: "none" }} />
                    <Customized component={props => <SvgLegend {...props} curves={curveItems} />} />
                    <ReferenceArea x1={clinicalBand[0]} x2={clinicalBand[1]} y1={0} y2={1} fill="#64748b" fillOpacity={0.08} strokeOpacity={0} />
                    {showInterpBands && interpBands.map((b, i) => (
                      <ReferenceArea key={`ib-${i}`} x1={xDomain[0]} x2={xDomain[1]} y1={b.y0} y2={b.y1} fill={b.color} fillOpacity={0.1} strokeOpacity={0} />
                    ))}
                    {showInterpBands && interpLines.map((y, i) => (
                      <ReferenceLine key={`il-${i}`} y={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                    ))}
                    {showPPV && studyMetrics.map(s => (
                      <Line key={`ppv-${s.id}`} type="monotone" dataKey={`PPV_${s.id}`} name={`${s.name} PPV`}
                        stroke={s.color} strokeWidth={2} dot={false} isAnimationActive={false}
                        strokeOpacity={highlightId === null || highlightId === s.id ? 1 : 0.15} />
                    ))}
                    {showNPV && studyMetrics.map(s => (
                      <Line key={`npv-${s.id}`} type="monotone" dataKey={`NPV_${s.id}`} name={`${s.name} NPV`}
                        stroke={s.color} strokeWidth={2} strokeDasharray="5 3" dot={false} isAnimationActive={false}
                        strokeOpacity={highlightId === null || highlightId === s.id ? 1 : 0.15} />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
          {!studies.length && <p className="text-sm text-slate-400 mt-2">Add at least one study to render curves.</p>}
          <p className="text-xs text-slate-400 mt-2">Solid lines = PPV · Dashed lines = NPV · Click a table row to highlight a study.</p>
        </div>

        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="inline-flex rounded-xl overflow-hidden border border-slate-200">
            <ToggleBtn active={scatterMode === "global"} onClick={() => setScatterMode("global")}>Global (0–100%)</ToggleBtn>
            <ToggleBtn active={scatterMode === "band"} onClick={() => setScatterMode("band")}>Band ({clinicalBand[0]}–{clinicalBand[1]}%)</ToggleBtn>
          </div>
          <ToggleBtn active={showQuadrants} onClick={() => setShowQuadrants(v => !v)}>Clinical quadrants</ToggleBtn>
          <ToggleBtn active={showPareto} onClick={() => setShowPareto(v => !v)}>Pareto frontier</ToggleBtn>
        </div>

        <div className="bg-white rounded-2xl shadow p-4 mb-6 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <div>
              <h2 className="text-lg font-semibold">Model Space — iPPV vs iNPV</h2>
              <p className="text-xs text-slate-400 mt-0.5">Each point = one study/model. Ideal = top-right (1,1).{showPareto && <> <span className="text-amber-500 font-semibold">○</span> = Pareto-optimal.</>}</p>
            </div>
            <ExportBtn status={exportScatterStatus} onClick={handleExportScatter} disabled={!studies.length} />
          </div>
          {showQuadrants && (
            <div className="flex flex-wrap gap-4 mb-3 p-3 bg-slate-50 rounded-xl text-sm">
              <div className="flex items-center gap-2">
                <label className="text-slate-600">iPPV threshold:</label>
                <input type="number" min={0} max={1} step={0.01} className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  value={ippvThresh} onChange={e => setIppvThresh(Number(e.target.value))} />
              </div>
              <div className="flex items-center gap-2">
                <label className="text-slate-600">iNPV threshold:</label>
                <input type="number" min={0} max={1} step={0.01} className="w-20 rounded-lg border border-slate-300 px-2 py-1 text-sm"
                  value={inpvThresh} onChange={e => setInpvThresh(Number(e.target.value))} />
              </div>
            </div>
          )}
          <div className="w-full" ref={scatterChartRef}>
            <div className="relative w-full" style={{ paddingTop: "55%" }}>
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <ScatterChart margin={{ top: 24, right: 40, bottom: 64, left: 80 }}>
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis type="number" dataKey="x" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]}
                      tickFormatter={v => `${Math.round(v * 100)}%`}
                      label={{ value: `iPPV (${scatterMode === "global" ? "0–100%" : rangeLabel})`, position: "bottom", offset: 10 }} />
                    <YAxis type="number" dataKey="y" domain={[0, 1]} ticks={[0, 0.25, 0.5, 0.75, 1]}
                      tickFormatter={v => `${Math.round(v * 100)}%`}
                      label={{ value: `iNPV (${scatterMode === "global" ? "0–100%" : rangeLabel})`, angle: -90, position: "insideLeft", offset: 10 }} />
                    <ZAxis range={[60, 60]} />
                    <Tooltip content={<ScatterTip />} />
                    {showQuadrants && <ReferenceLine x={ippvThresh} stroke="#94a3b8" strokeDasharray="4 3" />}
                    {showQuadrants && <ReferenceLine y={inpvThresh} stroke="#94a3b8" strokeDasharray="4 3" />}
                    {paretoSegs.map((seg, i) => (
                      <ReferenceLine key={`pf-${i}`} segment={[{ x: seg.x1, y: seg.y1 }, { x: seg.x2, y: seg.y2 }]}
                        stroke="#f59e0b" strokeWidth={1.5} strokeDasharray="4 2" />
                    ))}
                    <Scatter data={scatterData} isAnimationActive={false}
                      shape={props => <ModelDot {...props} highlightId={highlightId} paretoIds={activePareto} showPareto={showPareto} />}
                      onClick={d => setHighlightId(id => id === d.id ? null : d.id)}>
                      {scatterData.map
                      (d => <Cell key={d.id} fill={d.color} />)}
                    </Scatter>
                  </ScatterChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
          {showQuadrants && studies.length > 0 && (
            <div className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-slate-500 border-t border-slate-100 pt-3">
              <div className="text-right">↖ <span className="font-medium text-slate-600">Rule-out oriented</span> — High iNPV, Low iPPV</div>
              <div>↗ <span className="font-medium text-slate-600">All-round strong</span> — High iNPV, High iPPV</div>
              <div className="text-right">↙ <span className="font-medium text-slate-600">Weak / context-dependent</span> — Low iNPV, Low iPPV</div>
              <div>↘ <span className="font-medium text-slate-600">Rule-in oriented</span> — Low iNPV, High iPPV</div>
            </div>
          )}
          {!studies.length && <p className="text-sm text-slate-400 mt-2">Add at least one study to render the model space.</p>}
        </div>

        <div className="bg-white rounded-2xl shadow p-4 mb-6">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold">Studies</h2>
            <div className="flex items-center gap-2">
              {highlightId && (
                <button onClick={() => setHighlightId(null)} className="text-xs text-slate-500 hover:text-slate-700 border border-slate-200 rounded-lg px-2 py-1">Clear highlight</button>
              )}
              <button onClick={handleCopyTable} disabled={copyStatus === "copying" || !studies.length}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors
                  ${copyStatus === "done" || copyStatus === "text" ? "bg-green-50 border-green-300 text-green-700" :
                    copyStatus === "error" ? "bg-red-50 border-red-300 text-red-700" :
                    !studies.length ? "bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed" :
                    "bg-white border-slate-300 text-slate-700 hover:bg-slate-50"}`}>
                {copyStatus === "copying" ? <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-slate-400 border-t-transparent rounded-full" />Copying…</> :
                 copyStatus === "done" ? <>✓ Copied!</> : copyStatus === "text" ? <>✓ Copied as text</> :
                 copyStatus === "error" ? <>✗ Failed</> : <>
                   <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                     <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                   </svg>Copy table</>}
              </button>
            </div>
          </div>
          {!studies.length ? (
            <p className="text-sm text-slate-500">No studies added yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left border-b text-xs text-slate-500 uppercase tracking-wide">
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("name")}>Name <SortInd col="name" /></th>
                    <th className="py-2 pr-3">Se</th>
                    <th className="py-2 pr-3">Sp</th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800" onClick={() => toggleSort("kp")}>LR+ <SortInd col="kp" /></th>
                    <th className="py-2 pr-3">LR−</th>
                    <th className="py-2 pr-3 border-l border-slate-100 pl-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("ippvGlobal")}>iPPV <span className="text-slate-400 font-normal">global</span> <SortInd col="ippvGlobal" /></th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("inpvGlobal")}>iNPV <span className="text-slate-400 font-normal">global</span> <SortInd col="inpvGlobal" /></th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("distGlobal")}>Dist <span className="text-slate-400 font-normal">global</span> <SortInd col="distGlobal" /></th>
                    <th className="py-2 pr-3">Pareto</th>
                    <th className="py-2 pr-3 border-l border-slate-100 pl-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("ippvBand")}>iPPV <span className="text-slate-400 font-normal">{rangeLabel}</span> <SortInd col="ippvBand" /></th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("inpvBand")}>iNPV <span className="text-slate-400 font-normal">{rangeLabel}</span> <SortInd col="inpvBand" /></th>
                    <th className="py-2 pr-3 cursor-pointer hover:text-slate-800 normal-case" onClick={() => toggleSort("distBand")}>Dist <span className="text-slate-400 font-normal">{rangeLabel}</span> <SortInd col="distBand" /></th>
                    <th className="py-2 pr-3">Pareto</th>
                    <th className="py-2 pr-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedMetrics.map((s, idx) => {
                    const isEditing = editingId === s.id, isH = highlightId === s.id;
                    return (
                      <tr key={s.id} onClick={() => !isEditing && setHighlightId(id => id === s.id ? null : s.id)}
                        className={`border-b last:border-b-0 align-middle cursor-pointer transition-colors ${isH ? "bg-blue-50" : "hover:bg-slate-50"}`}>
                        <td className="py-2 pr-2"><span className="inline-block w-2.5 h-2.5 rounded-full mr-1.5" style={{ background: s.color }} />{idx + 1}</td>
                        <td className="py-2 pr-3">{isEditing ? <input className="rounded-md border border-slate-300 px-2 py-1" value={editTitle} onChange={e => setEditTitle(e.target.value)} /> : s.name}</td>
                        <td className="py-2 pr-3">{isEditing ? <input className="w-20 rounded-md border border-slate-300 px-2 py-1" value={editSe} onChange={e => setEditSe(e.target.value)} placeholder="90%" /> : `${(s.Se * 100).toFixed(1)}%`}</td>
                        <td className="py-2 pr-3">{isEditing ? <input className="w-20 rounded-md border border-slate-300 px-2 py-1" value={editSp} onChange={e => setEditSp(e.target.value)} placeholder="95%" /> : `${(s.Sp * 100).toFixed(1)}%`}</td>
                        <td className="py-2 pr-3">{Number.isFinite(s.kp) ? s.kp.toFixed(2) : "∞"}</td>
                        <td className="py-2 pr-3">{Number.isFinite(s.km) ? s.km.toFixed(3) : "∞"}</td>
                        <td className="py-2 pr-3 border-l border-slate-100 pl-3">{fmt(s.ippvGlobal)}</td>
                        <td className="py-2 pr-3">{fmt(s.inpvGlobal)}</td>
                        <td className="py-2 pr-3">{Number.isFinite(s.distGlobal) ? s.distGlobal.toFixed(3) : "—"}</td>
                        <td className="py-2 pr-3">{paretoGlobal.has(s.id) ? <span className="inline-flex items-center gap-1 text-amber-600 font-medium text-xs"><span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />Yes</span> : <span className="text-slate-300">—</span>}</td>
                        <td className="py-2 pr-3 border-l border-slate-100 pl-3">{fmt(s.ippvBand)}</td>
                        <td className="py-2 pr-3">{fmt(s.inpvBand)}</td>
                        <td className="py-2 pr-3">{Number.isFinite(s.distBand) ? s.distBand.toFixed(3) : "—"}</td>
                        <td className="py-2 pr-3">{paretoBand.has(s.id) ? <span className="inline-flex items-center gap-1 text-amber-600 font-medium text-xs"><span className="w-2 h-2 rounded-full bg-amber-400 inline-block" />Yes</span> : <span className="text-slate-300">—</span>}</td>
                        <td className="py-2 pr-3" onClick={e => e.stopPropagation()}>
                          {isEditing ? (
                            <div className="flex gap-2">
                              <button className="px-3 py-1 rounded-md bg-green-600 text-white text-xs" onClick={() => saveEdit(s.id)}>Save</button>
                              <button className="px-3 py-1 rounded-md bg-slate-200 text-xs" onClick={cancelEdit}>Cancel</button>
                            </div>
                          ) : (
                            <div className="flex gap-2">
                              <button className="px-3 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs" onClick={() => startEdit(s)}>Edit</button>
                              <button className="px-3 py-1 rounded-md bg-slate-100 hover:bg-slate-200 text-xs" onClick={() => removeStudy(s.id)}>Remove</button>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>

        <footer className="mt-4 text-xs text-slate-500 leading-relaxed">
          <h3 className="text-sm font-semibold text-slate-700 mb-2">How this works</h3>
          <p className="mb-2">
            For each study, Se and Sp determine two prevalence-dependent curves:
            <code className="mx-1 bg-slate-100 px-1 rounded">PPV(p) = LR⁺·p / (1 + (LR⁺−1)·p)</code> (solid, increases with prevalence) and
            <code className="mx-1 bg-slate-100 px-1 rounded">NPV(p) = Sp·(1−p) / ((1−Se)·p + Sp·(1−p))</code> (dashed, decreases with prevalence).
          </p>
          <p className="mb-2"><strong>iPPV and iNPV</strong> are mean predictive values integrated over a prevalence range via Simpson's rule. <strong>Distance to (1,1)</strong> = √((1−iPPV)² + (1−iNPV)²), assuming equal weighting of rule-in and rule-out.</p>
          <p className="mb-2"><strong>Pareto-optimal</strong> models: no other model achieves both higher iPPV and higher iNPV simultaneously. Shown with an amber ring in the Model Space.</p>
          <p className="mb-2"><strong>LR− = (1−Se)/Sp.</strong> Values near 0 = strong rule-out; values near 1 = no discriminative value.</p>
          <div className="mt-3">
            <p className="font-medium text-slate-600 mb-1">Interpretation bands:</p>
            <div className="flex flex-wrap gap-3">
              {[["#f44336", "Minimal 0–20%"], ["#ff9800", "Weak 20–35%"], ["#ffeb3b", "Moderate 35–50%"], ["#8bc34a", "Good 50–65%"], ["#2e7d32", "Strong ≥65%"]].map(([c, l]) => (
                <span key={l} className="inline-flex items-center gap-1"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: c }} />{l}</span>
              ))}
            </div>
          </div>
          <p className="mt-3">Assumptions: fixed operating point (Se, Sp); uniform prior over integration range; no harms/benefits weighting.</p>
          <div className="mt-5 border-t border-slate-200 pt-3 text-[11px] text-slate-400">
            Developed by <span className="font-medium">Jonas Ver Berne</span> · © {new Date().getFullYear()}
          </div>
        </footer>
      </div>
    </div>
  );
}