import React, { useMemo, useState, useEffect, useRef, useCallback } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ReferenceArea,
  ReferenceLine,
  Customized,
} from "recharts";

// ---------- Math helpers ----------
function clamp01(x) {
  if (Number.isNaN(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

function normalizeNumericString(v) {
  if (v == null) return "";
  return String(v).trim().replace(/,/g, ".");
}

function parseProbInput(value) {
  const raw = normalizeNumericString(value);
  if (!raw) return NaN;
  const hasPct = /%$/.test(raw);
  const s = raw.replace(/%$/, "");
  let v = Number(s);
  if (!Number.isFinite(v)) return NaN;
  if (hasPct || v > 1) v = v / 100;
  return clamp01(v);
}

function parsePercentInput(value) {
  const sNorm = normalizeNumericString(value);
  const s = String(sNorm ?? "").trim();
  if (!s) return NaN;
  const hasPct = /%$/.test(s);
  const num = Number(s.replace(/%$/, ""));
  if (!Number.isFinite(num)) return NaN;
  let v = num;
  if (!hasPct && v <= 1 && s.includes(".")) v = v * 100;
  return Math.max(0, Math.min(100, v));
}

function lrPlus(Se, Sp) {
  const denom = 1 - Sp;
  if (denom <= 0) return Infinity;
  return Se / denom;
}

function ppvFromK(p, k) {
  if (!Number.isFinite(k)) return p <= 0 ? 0 : 1;
  return (k * p) / (1 + (k - 1) * p);
}

function iPPVRangeFromK(a, b, k) {
  const aC = clamp01(a);
  const bC = clamp01(b);
  if (bC <= aC) return NaN;
  if (!Number.isFinite(k)) return 1;
  if (Math.abs(k - 1) < 1e-12) return 0.5 * (aC + bC);
  const term =
    (k - 1) - (1 / (bC - aC)) * Math.log((1 + (k - 1) * bC) / (1 + (k - 1) * aC));
  return (k / (k - 1) ** 2) * term;
}

function iPPVGlobalFromK(k) {
  return iPPVRangeFromK(0, 1, k);
}

// ---------- Dev sanity tests (non-blocking) ----------
// NOTE: parsePercentInput must be defined BEFORE this IIFE runs.
(function runSelfTests() {
  try {
    const approxEq = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

    const k = 10;
    console.assert(approxEq(ppvFromK(0, k), 0), "PPV(0) should be 0");
    console.assert(approxEq(ppvFromK(1, k), 1), "PPV(1) should be 1");
    console.assert(
      approxEq(iPPVGlobalFromK(k), iPPVRangeFromK(0, 1, k), 1e-9),
      "Global iPPV must match range [0,1]"
    );

    console.assert(approxEq(parseProbInput("0.9"), 0.9), "parse 0.9");
    console.assert(approxEq(parseProbInput("90%"), 0.9), "parse 90%");
    console.assert(approxEq(parseProbInput("90"), 0.9), "parse 90");

    const a = 0, b = 0.2;
    let num = 0, N = 2000;
    for (let i = 0; i < N; i++) {
      const p = a + ((b - a) * (i + 0.5)) / N;
      num += ppvFromK(p, k);
    }
    num /= N;
    const closed = iPPVRangeFromK(a, b, k);
    console.assert(Math.abs(num - closed) < 5e-4, "iPPV closed-form ≈ numerical");

    const k1 = 5, k2 = 10;
    console.assert(
      iPPVRangeFromK(0.05, 0.15, k2) > iPPVRangeFromK(0.05, 0.15, k1),
      "iPPV should grow with LR+"
    );

    const kEq1 = 1;
    console.assert(approxEq(ppvFromK(0.3, kEq1), 0.3), "k=1: PPV(p)=p");
    console.assert(approxEq(iPPVGlobalFromK(kEq1), 0.5, 1e-12), "k=1: global iPPV=0.5");
    console.assert(approxEq(iPPVRangeFromK(0.1, 0.4, kEq1), 0.25, 1e-12), "k=1: range iPPV=(a+b)/2");

    const kInf = Infinity;
    console.assert(approxEq(ppvFromK(0, kInf), 0), "k=∞: PPV(0)=0");
    console.assert(approxEq(ppvFromK(0.3, kInf), 1), "k=∞: PPV(p>0)=1");
    console.assert(approxEq(iPPVGlobalFromK(kInf), 1), "k=∞: global iPPV=1");

    const kMono = 5;
    console.assert(ppvFromK(0.01, kMono) < ppvFromK(0.05, kMono), "PPV increases with prevalence");

    console.assert(parsePercentInput("0.5") === 50, "parsePercentInput 0.5 => 50%");
    console.assert(parsePercentInput("0.05") === 5, "parsePercentInput 0.05 => 5%");
    console.assert(parsePercentInput("5") === 5, "parsePercentInput 5 => 5%");
    console.assert(parsePercentInput("5%") === 5, "parsePercentInput 5% => 5%");
  } catch (e) {
    console.warn("Self-tests encountered an issue:", e);
  }
})();

// ---------- Curve data ----------
// BUG FIX 1: Instead of having each Line use its own data prop (which breaks
// Recharts' unified tooltip lookup), we build a single merged dataset where
// each row has pPct plus one key per study (e.g. "PPV_<id>").
// The tooltip then correctly reads all values from the same row.
function makeMergedData(studies, startPct = 0, endPct = 100, stepPct = 1) {
  const points = [];
  for (let pct = startPct; pct <= endPct + 1e-9; pct += stepPct) {
    const p = pct / 100;
    const row = { pPct: Number(pct.toFixed(3)) };
    for (const s of studies) {
      row[`PPV_${s.id}`] = ppvFromK(p, s.k);
    }
    points.push(row);
  }
  return points;
}

function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `id_${Math.random().toString(36).slice(2)}_${Date.now()}`;
}

// ---------- Export helpers ----------

/**
 * Export the chart SVG as a PNG download.
 * We grab the SVG from the DOM, inline a white background, render to canvas,
 * then trigger a download. Scale factor controls output resolution (2 = 2×).
 */
async function exportChartAsPng(svgWrapperRef, filename = "ppv-curves.png", scale = 2) {
  const svgEl = svgWrapperRef.current?.querySelector("svg");
  if (!svgEl) throw new Error("SVG element not found. Make sure at least one study is added.");

  // Clone so we can safely mutate without affecting the live chart
  const clone = svgEl.cloneNode(true);

  // Ensure explicit dimensions on the clone
  const { width, height } = svgEl.getBoundingClientRect();
  clone.setAttribute("width", width);
  clone.setAttribute("height", height);

  // Inject white background rect as first child
  const bg = document.createElementNS("http://www.w3.org/2000/svg", "rect");
  bg.setAttribute("width", "100%");
  bg.setAttribute("height", "100%");
  bg.setAttribute("fill", "white");
  clone.insertBefore(bg, clone.firstChild);

  // Recharts uses inline styles but some may reference external fonts/css.
  // We add a basic font fallback.
  const style = document.createElementNS("http://www.w3.org/2000/svg", "style");
  style.textContent = `* { font-family: ui-sans-serif, system-ui, sans-serif; }`;
  clone.insertBefore(style, clone.firstChild);

  const svgString = new XMLSerializer().serializeToString(clone);
  const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);

  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      const ctx = canvas.getContext("2d");
      ctx.scale(scale, scale);
      ctx.fillStyle = "white";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      URL.revokeObjectURL(url);

      canvas.toBlob((pngBlob) => {
        if (!pngBlob) { reject(new Error("Canvas toBlob failed")); return; }
        const a = document.createElement("a");
        a.href = URL.createObjectURL(pngBlob);
        a.download = filename;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        resolve();
      }, "image/png");
    };
    img.onerror = (e) => { URL.revokeObjectURL(url); reject(e); };
    img.src = url;
  });
}

/**
 * Copy table data to clipboard as both HTML (for Word/PowerPoint rich paste)
 * and plain TSV text (fallback for plain-text targets like Notepad).
 * Returns 'html' | 'text' depending on which method succeeded.
 */
async function copyTableToClipboard(studies, clinicalBand, rangeLabel) {
  if (studies.length === 0) throw new Error("No studies to copy.");

  const headers = ["#", "Title", "Se", "Sp", "LR+", "iPPV (0–100%)", rangeLabel];

  const rows = studies.map((s, idx) => {
    const k = lrPlus(s.Se, s.Sp);
    const iGlobal = iPPVGlobalFromK(k);
    const iRange = iPPVRangeFromK(clinicalBand[0] / 100, clinicalBand[1] / 100, k);
    return [
      String(idx + 1),
      s.name,
      `${(s.Se * 100).toFixed(1)}%`,
      `${(s.Sp * 100).toFixed(1)}%`,
      Number.isFinite(k) ? k.toFixed(2) : "∞",
      `${(iGlobal * 100).toFixed(1)}%`,
      Number.isFinite(iRange) ? `${(iRange * 100).toFixed(1)}%` : "—",
    ];
  });

  // --- HTML table (rich paste into Word, PowerPoint, Excel) ---
  const thStyle = `style="border:1px solid #cbd5e1;padding:6px 10px;background:#f1f5f9;font-weight:600;text-align:left;"`;
  const tdStyle = `style="border:1px solid #cbd5e1;padding:6px 10px;"`;
  const htmlTable = [
    `<table style="border-collapse:collapse;font-family:Calibri,Arial,sans-serif;font-size:11pt;">`,
    `<thead><tr>${headers.map(h => `<th ${thStyle}>${h}</th>`).join("")}</tr></thead>`,
    `<tbody>`,
    ...rows.map(r => `<tr>${r.map(cell => `<td ${tdStyle}>${cell}</td>`).join("")}</tr>`),
    `</tbody></table>`,
  ].join("");

  // --- Plain TSV (fallback: paste into text editors, bare spreadsheets) ---
  const tsvRows = [headers, ...rows].map(r => r.join("\t")).join("\n");

  // Try rich clipboard API first (Chrome, Edge, Firefox 127+)
  if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/html": new Blob([htmlTable], { type: "text/html" }),
          "text/plain": new Blob([tsvRows], { type: "text/plain" }),
        }),
      ]);
      return "html";
    } catch {
      // Fall through to text-only fallback
    }
  }

  // Fallback: plain text only (Safari, restricted contexts)
  await navigator.clipboard.writeText(tsvRows);
  return "text";
}

function safeDomain(domain) {
  const [a0, b0] = domain;
  const a = Math.max(0, Math.min(100, Number(a0)));
  const b = Math.max(0, Math.min(100, Number(b0)));
  if (!Number.isFinite(a) || !Number.isFinite(b)) return [0, 100];
  if (b - a < 1e-6) {
    const pad = 0.5;
    return [Math.max(0, a - pad), Math.min(100, b + pad)];
  }
  return [a, b];
}

const COLORS = [
  "#2563eb",
  "#16a34a",
  "#dc2626",
  "#9333ea",
  "#0891b2",
  "#6b7280",
  "#f59e0b",
  "#10b981",
];

/**
 * Pure-SVG legend rendered inside the Recharts SVG via <Customized>.
 * Supports multi-row wrapping so it never overflows the chart width.
 * Font size matches axis tick labels (13px).
 *
 * Recharts <Customized> injects: width (total SVG width),
 * offset ({ left, top, width, height }) = plot area,
 * margin ({ top, right, bottom, left }).
 */
function SvgLegend({ curves = [], width = 600, offset = {}, margin = {} }) {
  if (!curves.length) return null;

  const plotLeft  = offset.left  ?? (margin.left  ?? 0);
  const plotWidth = offset.width ?? (width - (margin.left ?? 0) - (margin.right ?? 0));
  const plotTop   = offset.top   ?? (margin.top   ?? 40);

  const FONT_SIZE  = 13;   // matches axis tick label size
  const CHAR_W     = 7.2;  // approximate px per character at 13px
  const SWATCH_W   = 22;
  const GAP        = 7;    // swatch → text
  const COL_SPACE  = 18;   // space between items on same row
  const ROW_H      = 20;   // vertical spacing between rows
  const PADDING_Y  = 6;    // top padding inside the legend area

  // Build items with computed widths
  const items = curves.map(c => ({
    color: c.color,
    label: c.name,
    itemW: SWATCH_W + GAP + c.name.length * CHAR_W,
  }));

  // Wrap items into rows that fit within plotWidth
  const rows = [];
  let currentRow = [];
  let currentRowW = 0;

  for (const item of items) {
    const needed = currentRow.length === 0
      ? item.itemW
      : currentRowW + COL_SPACE + item.itemW;

    if (currentRow.length > 0 && needed > plotWidth) {
      rows.push(currentRow);
      currentRow = [item];
      currentRowW = item.itemW;
    } else {
      currentRow.push(item);
      currentRowW = needed;
    }
  }
  if (currentRow.length) rows.push(currentRow);

  const legendH = rows.length * ROW_H + PADDING_Y;
  // Position legend block so its bottom aligns just above the plot area
  const legendTop = plotTop - legendH - 4;

  return (
    <g>
      {rows.map((row, rowIdx) => {
        // Center each row within the plot area
        const rowW = row.reduce((s, it) => s + it.itemW, 0) + COL_SPACE * (row.length - 1);
        const rowStartX = plotLeft + plotWidth / 2 - rowW / 2;
        let cursor = rowStartX;
        const rowY = legendTop + PADDING_Y + rowIdx * ROW_H;

        return row.map((item, colIdx) => {
          const x = cursor;
          cursor += item.itemW + COL_SPACE;
          return (
            <g key={`${rowIdx}-${colIdx}`}>
              <line
                x1={x} y1={rowY + FONT_SIZE / 2}
                x2={x + SWATCH_W} y2={rowY + FONT_SIZE / 2}
                stroke={item.color}
                strokeWidth={2.5}
                strokeLinecap="round"
              />
              <text
                x={x + SWATCH_W + GAP}
                y={rowY + FONT_SIZE / 2}
                fontSize={FONT_SIZE}
                fill="#334155"
                fontFamily="ui-sans-serif, system-ui, sans-serif"
                dominantBaseline="middle"
              >
                {item.label}
              </text>
            </g>
          );
        });
      })}
    </g>
  );
}

/**
 * Compute how many px of top margin the legend needs given the number of
 * legend rows. Called in the component so the LineChart margin stays in sync.
 */
function computeLegendTopMargin(numCurves, plotWidthEstimate = 700) {
  if (numCurves === 0) return 24;
  const CHAR_W = 7.2, SWATCH_W = 22, GAP = 7, COL_SPACE = 18, ROW_H = 20, PADDING_Y = 6;
  // Rough average item width — we don't know labels yet so use a heuristic
  // This is recalculated precisely inside SvgLegend; here we just need rows count
  // We'll use 120px as a comfortable average item width
  const avgItemW = 120;
  const itemsPerRow = Math.max(1, Math.floor((plotWidthEstimate + COL_SPACE) / (avgItemW + COL_SPACE)));
  const numRows = Math.ceil(numCurves / itemsPerRow);
  return numRows * ROW_H + PADDING_Y + 16; // 16px breathing room
}

export default function App() {
  useEffect(() => { document.title = "PPV Curves & iPPV - Clinical Visualizer"; }, []);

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
  const [showBands, setShowBands] = useState(false);

  const clinicalBand = useMemo(() => {
    const a = Math.max(0, Math.min(100, Number(bandStart)));
    const b = Math.max(0, Math.min(100, Number(bandEnd)));
    return a <= b ? [a, b] : [b, a];
  }, [bandStart, bandEnd]);

  const xDomainRaw = viewMode === "full" ? [0, 100] : clinicalBand;
  const xDomain = safeDomain(xDomainRaw);

  function computeRangeTicks(a, b) {
    const span = Math.max(1, b - a);
    const step = span / 4;
    const arr = [a, a + step, a + 2 * step, a + 3 * step, b];
    const ticks = arr.map((v) => Math.round(v * 10) / 10);
    return ticks.filter((v, i, out) => i === 0 || v > out[i - 1]);
  }

  const xTicks = viewMode === "full" ? [0, 25, 50, 75, 100] : computeRangeTicks(xDomain[0], xDomain[1]);
  const yTicks = [0, 0.25, 0.5, 0.75, 1];

  function addStudy() {
    const Se = parseProbInput(seInput);
    const Sp = parseProbInput(spInput);
    const name = title.trim() || `Study ${studies.length + 1}`;
    const errors = [];
    if (!Number.isFinite(Se)) errors.push("Please provide a valid sensitivity.");
    if (!Number.isFinite(Sp)) errors.push("Please provide a valid specificity.");
    if (errors.length) { alert(errors.join('\n')); return; }
    const k = lrPlus(Se, Sp);
    setStudies((s) => [...s, { id: uid(), name, Se, Sp, k }]);
    setSeInput(""); setSpInput(""); setTitle("");
  }

  function startEdit(s) {
    setEditingId(s.id);
    setEditTitle(s.name);
    setEditSe((s.Se * 100).toFixed(1) + "%");
    setEditSp((s.Sp * 100).toFixed(1) + "%");
  }
  function cancelEdit() { setEditingId(null); setEditTitle(""); setEditSe(""); setEditSp(""); }
  function saveEdit(id) {
    const Se = parseProbInput(editSe);
    const Sp = parseProbInput(editSp);
    const name = editTitle.trim() || "Untitled";
    const errors = [];
    if (!Number.isFinite(Se)) errors.push("Please provide a valid sensitivity.");
    if (!Number.isFinite(Sp)) errors.push("Please provide a valid specificity.");
    if (errors.length) { alert(errors.join('\n')); return; }
    setStudies((prev) =>
      prev.map((s) => s.id !== id ? s : { ...s, name, Se, Sp, k: lrPlus(Se, Sp) })
    );
    cancelEdit();
  }
  function removeStudy(id) { setStudies((s) => s.filter((x) => x.id !== id)); }

  // BUG FIX 1: Single merged dataset for chart — tooltip works correctly
  const { mergedData, curves } = useMemo(() => {
    const [start, end] = xDomain;
    const studiesWithColor = studies.map((s, index) => ({
      ...s,
      color: COLORS[index % COLORS.length],
      dataKey: `PPV_${s.id}`,
    }));
    const merged = makeMergedData(studiesWithColor, start, end, 1);
    return { mergedData: merged, curves: studiesWithColor };
  }, [studies, xDomain]);

  const rangeLabel = `iPPV (${clinicalBand[0]}–${clinicalBand[1]}%)`;

  // Export state
  const chartWrapperRef = useRef(null);
  const [exportStatus, setExportStatus] = useState(null); // null | 'exporting' | 'done' | 'error'
  const [copyStatus, setCopyStatus] = useState(null);     // null | 'copying' | 'done' | 'text' | 'error'

  const handleExportChart = useCallback(async () => {
    if (studies.length === 0) { setExportStatus("error"); setTimeout(() => setExportStatus(null), 2500); return; }
    setExportStatus("exporting");
    try {
      await exportChartAsPng(chartWrapperRef, "ppv-curves.png", 2);
      setExportStatus("done");
    } catch (e) {
      console.error("Chart export failed:", e);
      setExportStatus("error");
    } finally {
      setTimeout(() => setExportStatus(null), 2500);
    }
  }, [studies]);

  const handleCopyTable = useCallback(async () => {
    if (studies.length === 0) { setCopyStatus("error"); setTimeout(() => setCopyStatus(null), 2500); return; }
    setCopyStatus("copying");
    try {
      const mode = await copyTableToClipboard(studies, clinicalBand, rangeLabel);
      setCopyStatus(mode === "html" ? "done" : "text");
    } catch (e) {
      console.error("Copy failed:", e);
      setCopyStatus("error");
    } finally {
      setTimeout(() => setCopyStatus(null), 2500);
    }
  }, [studies, clinicalBand, rangeLabel]);

  // BUG FIX 2: Interpretation bands as a plain array (not a fragment) so
  // Recharts can properly mount/unmount them when showBands toggles.
  const interpretationBands = [
    { y0: 0.0, y1: 0.2, color: "#f44336" },
    { y0: 0.2, y1: 0.35, color: "#ff9800" },
    { y0: 0.35, y1: 0.5, color: "#ffeb3b" },
    { y0: 0.5, y1: 0.65, color: "#8bc34a" },
    { y0: 0.65, y1: 1.0, color: "#2e7d32" },
  ];
  const interpretationLines = [0.2, 0.35, 0.5, 0.65];

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900">
      <div className="max-w-7xl mx-auto px-4 py-6">
        <header className="mb-6">
          <h1 className="text-2xl font-semibold tracking-tight">PPV Curves & iPPV — Clinical Visualizer</h1>
          <p className="text-sm text-slate-600 mt-1">
            Enter per study a title, sensitivity, and specificity. The app draws the PPV curve (0–100% prevalence) and computes global and range-specific iPPV.
          </p>
        </header>

        {/* Input card */}
        <div className="bg-white rounded-2xl shadow p-4 mb-6 overflow-hidden">
          <div className="grid md:grid-cols-5 gap-3 items-end">
            <div className="md:col-span-2">
              <label className="block text-sm font-medium">Title (paper/model)</label>
              <input
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="e.g., Ameloblastoma CNN (Jansen 2024)"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-sm font-medium">Sensitivity (Se)</label>
              <input
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="e.g., 0.90 or 90%"
                value={seInput}
                onChange={(e) => setSeInput(e.target.value)}
              />
            </div>
            <div>
              <label className="block text-sm font-medium">Specificity (Sp)</label>
              <input
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                placeholder="e.g., 0.95 or 95%"
                value={spInput}
                onChange={(e) => setSpInput(e.target.value)}
              />
            </div>
            <div className="flex gap-2">
              <button
                className="w-full rounded-xl bg-blue-600 text-white px-4 py-2 font-medium hover:bg-blue-700 active:bg-blue-800"
                onClick={addStudy}
              >
                Add study
              </button>
            </div>
          </div>

          <div className="mt-5">
            <label className="block text-sm font-medium mb-2">Clinical prevalence range</label>
            <div className="grid grid-cols-2 gap-3 md:max-w-sm">
              <div>
                <label className="block text-xs text-slate-600">Start (%)</label>
                <input
                  type="number" min={0} max={100} step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandStart}
                  onChange={(e) => setBandStart(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={(e) => { const v = parsePercentInput(e.target.value); if (Number.isFinite(v)) setBandStart(v); }}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600">End (%)</label>
                <input
                  type="number" min={0} max={100} step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandEnd}
                  onChange={(e) => setBandEnd(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={(e) => { const v = parsePercentInput(e.target.value); if (Number.isFinite(v)) setBandEnd(v); }}
                />
              </div>
            </div>
            <p className="text-xs text-slate-500 mt-2">Current band: {clinicalBand[0]}–{clinicalBand[1]}%</p>
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex flex-wrap items-center gap-2 mb-3">
          <div className="inline-flex rounded-xl overflow-hidden border border-slate-200">
            <button
              className={`px-3 py-1.5 text-sm ${viewMode === "full" ? "bg-slate-900 text-white" : "bg-white"}`}
              onClick={() => setViewMode("full")}
            >
              Full view (0–100%)
            </button>
            <button
              className={`px-3 py-1.5 text-sm ${viewMode === "range" ? "bg-slate-900 text-white" : "bg-white"}`}
              onClick={() => setViewMode("range")}
            >
              Range view ({clinicalBand[0]}–{clinicalBand[1]}%)
            </button>
          </div>
          <div className="inline-flex items-center gap-2 ml-2">
            <label className="text-sm">Show interpretation bands</label>
            <button
              className={`px-3 py-1.5 text-sm rounded-xl border ${showBands ? "bg-green-600 text-white border-green-600" : "bg-white"}`}
              onClick={() => setShowBands((v) => !v)}
            >
              {showBands ? "On" : "Off"}
            </button>
          </div>
        </div>

        {/* Chart card */}
        <div className="bg-white rounded-2xl shadow p-4 mb-6 overflow-hidden">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold">PPV curves</h2>
            <div className="flex items-center gap-3">
              <p className="text-sm text-slate-500">Shaded area: {clinicalBand[0]}–{clinicalBand[1]}% prevalence</p>
              <button
                onClick={handleExportChart}
                disabled={exportStatus === "exporting" || studies.length === 0}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors
                  ${exportStatus === "done" ? "bg-green-50 border-green-300 text-green-700" :
                    exportStatus === "error" ? "bg-red-50 border-red-300 text-red-700" :
                    studies.length === 0 ? "bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed" :
                    "bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400"}`}
              >
                {exportStatus === "exporting" ? (
                  <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-slate-400 border-t-transparent rounded-full" />Exporting…</>
                ) : exportStatus === "done" ? (
                  <>✓ Saved!</>
                ) : exportStatus === "error" ? (
                  <>✗ Failed</>
                ) : (
                  <>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                    Export PNG
                  </>
                )}
              </button>
            </div>
          </div>
          <div className="w-full" ref={chartWrapperRef}>
            <div className="relative w-full" style={{ paddingTop: "60%" }}>
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  {/*
                    BUG FIX 1: Chart now uses mergedData (one row per x-value, all
                    PPV values as named keys). Each Line references its own dataKey.
                    This ensures Recharts' tooltip can look up all values from the
                    same data row, giving correct readings on hover.
                  */}
                  <LineChart
                    data={mergedData}
                    margin={{ top: computeLegendTopMargin(curves.length), right: 32, bottom: 64, left: 130 }}
                  >
                    <CartesianGrid strokeDasharray="3 3" />
                    <XAxis
                      type="number"
                      dataKey="pPct"
                      domain={xDomain}
                      ticks={xTicks}
                      interval={0}
                      allowDataOverflow
                      tickFormatter={(v) => `${v}%`}
                      label={{ value: "Prevalence", position: "bottom", offset: 10 }}
                    />
                    <YAxis
                      type="number"
                      domain={[0, 1]}
                      ticks={yTicks}
                      allowDataOverflow
                      tickFormatter={(v) => `${Math.round(v * 100)}%`}
                      label={{ value: "PPV", angle: -90, position: "insideLeft", offset: 10 }}
                    />
                    <Tooltip
                      formatter={(value, name) => {
                        if (typeof value === "number") return [`${(value * 100).toFixed(1)}%`, name];
                        return [value, name];
                      }}
                      labelFormatter={(label) => `Prevalence: ${Number(label).toFixed(1)}%`}
                      contentStyle={{ backgroundColor: "#ffffff", border: "1px solid #e2e8f0" }}
                      wrapperStyle={{ outline: "none" }}
                    />
                    {/* SVG-native legend: survives PNG export unlike Recharts <Legend>
                        which uses foreignObject and is silently dropped by canvas */}
                    <Customized component={(props) => <SvgLegend {...props} curves={curves} />} />

                    {/* Clinical band shading */}
                    <ReferenceArea
                      x1={clinicalBand[0]}
                      x2={clinicalBand[1]}
                      y1={0}
                      y2={1}
                      fill="#64748b"
                      fillOpacity={0.08}
                      strokeOpacity={0}
                    />

                    {/*
                      BUG FIX 2: Interpretation bands rendered as individual
                      conditional elements (not wrapped in a fragment). Recharts
                      iterates its direct children by type; a fragment is opaque
                      to it and prevents proper mount/unmount on toggle.
                    */}
                    {showBands && interpretationBands.map((band, i) => (
                      <ReferenceArea
                        key={`band-${i}`}
                        x1={xDomain[0]}
                        x2={xDomain[1]}
                        y1={band.y0}
                        y2={band.y1}
                        fill={band.color}
                        fillOpacity={0.1}
                        strokeOpacity={0}
                      />
                    ))}
                    {showBands && interpretationLines.map((y, idx) => (
                      <ReferenceLine key={`ref-${idx}`} y={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                    ))}

                    {/* Curves — no per-Line data prop needed anymore */}
                    {curves.map((c) => (
                      <Line
                        key={c.id}
                        type="monotone"
                        dataKey={c.dataKey}
                        name={c.name}
                        stroke={c.color}
                        strokeWidth={2}
                        dot={false}
                        isAnimationActive={false}
                      />
                    ))}
                  </LineChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>
          {studies.length === 0 && (
            <p className="text-sm text-slate-500 mt-2">Add at least one study to render the curves.</p>
          )}
        </div>

        {/* Studies table */}
        <div className="bg-white rounded-2xl shadow p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-lg font-semibold">Studies</h2>
            <button
              onClick={handleCopyTable}
              disabled={copyStatus === "copying" || studies.length === 0}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-sm font-medium border transition-colors
                ${copyStatus === "done" || copyStatus === "text" ? "bg-green-50 border-green-300 text-green-700" :
                  copyStatus === "error" ? "bg-red-50 border-red-300 text-red-700" :
                  studies.length === 0 ? "bg-slate-50 border-slate-200 text-slate-400 cursor-not-allowed" :
                  "bg-white border-slate-300 text-slate-700 hover:bg-slate-50 hover:border-slate-400"}`}
            >
              {copyStatus === "copying" ? (
                <><span className="animate-spin inline-block w-3.5 h-3.5 border-2 border-slate-400 border-t-transparent rounded-full" />Copying…</>
              ) : copyStatus === "done" ? (
                <>✓ Copied as table!</>
              ) : copyStatus === "text" ? (
                <>✓ Copied as text</>
              ) : copyStatus === "error" ? (
                <>✗ Failed</>
              ) : (
                <>
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                  </svg>
                  Copy table
                </>
              )}
            </button>
          </div>
          {studies.length === 0 ? (
            <p className="text-sm text-slate-600">No studies added yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="text-left border-b">
                    <th className="py-2 pr-3">#</th>
                    <th className="py-2 pr-3">Title</th>
                    <th className="py-2 pr-3">Se</th>
                    <th className="py-2 pr-3">Sp</th>
                    <th className="py-2 pr-3">LR+</th>
                    <th className="py-2 pr-3">iPPV (0–100%)</th>
                    <th className="py-2 pr-3">{rangeLabel}</th>
                    <th className="py-2 pr-3">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {studies.map((s, idx) => {
                    const k = lrPlus(s.Se, s.Sp);
                    const iGlobal = iPPVGlobalFromK(k);
                    const iRange = iPPVRangeFromK(clinicalBand[0] / 100, clinicalBand[1] / 100, k);
                    const isEditing = editingId === s.id;
                    return (
                      <tr key={s.id} className="border-b last:border-b-0 align-middle">
                        <td className="py-2 pr-3">{idx + 1}</td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input className="rounded-md border border-slate-300 px-2 py-1" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} />
                          ) : s.name}
                        </td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input className="w-24 rounded-md border border-slate-300 px-2 py-1" value={editSe} onChange={(e) => setEditSe(e.target.value)} placeholder="e.g., 90%" />
                          ) : `${(s.Se * 100).toFixed(1)}%`}
                        </td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input className="w-24 rounded-md border border-slate-300 px-2 py-1" value={editSp} onChange={(e) => setEditSp(e.target.value)} placeholder="e.g., 95%" />
                          ) : `${(s.Sp * 100).toFixed(1)}%`}
                        </td>
                        <td className="py-2 pr-3">{Number.isFinite(k) ? k.toFixed(2) : "∞"}</td>
                        <td className="py-2 pr-3">{(iGlobal * 100).toFixed(1)}%</td>
                        <td className="py-2 pr-3">{Number.isFinite(iRange) ? (iRange * 100).toFixed(1) + "%" : "—"}</td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <div className="flex gap-2">
                              <button className="px-3 py-1 rounded-md bg-green-600 text-white" onClick={() => saveEdit(s.id)}>Save</button>
                              <button className="px-3 py-1 rounded-md bg-slate-200" onClick={cancelEdit}>Cancel</button>
                            </div>
                          ) : (
                            <div className="flex gap-2">
                              <button className="px-3 py-1 rounded-md bg-slate-100 hover:bg-slate-200" onClick={() => startEdit(s)}>Edit</button>
                              <button className="px-3 py-1 rounded-md bg-slate-100 hover:bg-slate-200" onClick={() => removeStudy(s.id)}>Remove</button>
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

        {/* Footer */}
        <footer className="mt-10 text-xs text-slate-600 leading-relaxed">
          <h3 className="text-sm font-semibold mb-2">How this works</h3>
          <p className="mb-2">
            Enter sensitivity (Se) and specificity (Sp) for each study. We compute the positive likelihood ratio <code>LR⁺ = Se / (1 − Sp)</code> and draw the
            PPV curve across prevalence <code>p</code> using <code>PPV(p) = (LR⁺·p) / (1 + (LR⁺ − 1)·p)</code>.
          </p>
          <p className="mb-2">
            The integrated PPV (iPPV) is the mean PPV over a prevalence interval: over the full range [0,1],
            <code> iPPV = k/(k−1)² · [ (k−1) − ln(k) ] </code> (with <code>k = LR⁺</code>); over a custom band [a,b],
            <code> iPPV[a,b] = k/(k−1)² · [ (k−1) − (1/(b−a))·ln( (1+(k−1)b) / (1+(k−1)a) ) ] </code>.
          </p>
          <p className="mb-2">
            Clinical reading: pick a prevalence of interest on the x‑axis (or set a clinical band) and read the PPV on each curve. Use the range iPPV to get a
            one‑number summary inside your band (e.g., 5–15%). Interpretation bands can be toggled on/off to map PPV into simple categories.
          </p>
          <div className="mt-4">
            <h4 className="text-xs font-semibold mb-1">Interpretation bands legend</h4>
            <table className="text-xs">
              <tbody>
                <tr><td className="pr-2"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: "#f44336" }} /></td><td>Minimal: 0–20%</td></tr>
                <tr><td className="pr-2"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: "#ff9800" }} /></td><td>Weak: 20–35%</td></tr>
                <tr><td className="pr-2"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: "#ffeb3b" }} /></td><td>Moderate: 35–50%</td></tr>
                <tr><td className="pr-2"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: "#8bc34a" }} /></td><td>Good: 50–65%</td></tr>
                <tr><td className="pr-2"><span className="inline-block w-3 h-3 rounded-sm" style={{ background: "#2e7d32" }} /></td><td>Strong: ≥65%</td></tr>
              </tbody>
            </table>
          </div>
          <p className="mt-4 mb-6">Assumptions: fixed operating point (Se, Sp); PPV depends on prevalence; no harms/benefits weighting included.</p>
          <div className="mt-6 border-t border-slate-200 pt-3 text-[11px] text-slate-500">
            Developed by <span className="font-medium">Jonas Ver Berne</span> · © {new Date().getFullYear()}
          </div>
        </footer>
      </div>
    </div>
  );
}