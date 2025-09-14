import React, { useMemo, useState, useEffect } from "react";
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  Legend,
  ReferenceArea,
  ReferenceLine,
} from "recharts";

/**
 * PPV Curves Web App (Single-file React)
 * — Clean working build (no export features)
 * — Fixed bugs & added robustness
 *
 * Fixes & improvements
 * - Robust number parsing (handles commas and %)
 * - Safe X-domain when start === end (avoids Recharts zero-span crash)
 * - Chart-level base data to stabilize axes/tooltip with per-series data
 * - Minor UI polish; kept requested aspect (≈10:7) and ticks
 */

// ---------- Math helpers ----------
function clamp01(x) {
  if (Number.isNaN(x)) return 0;
  return Math.max(0, Math.min(1, x));
}

// Normalize number-like strings: allow comma decimal and %
function normalizeNumericString(v) {
  if (v == null) return "";
  return String(v).trim().replace(/,/g, ".");
}

// Parse user input such as "0.9", "90%", or "90"
function parseProbInput(value) {
  const raw = normalizeNumericString(value);
  if (!raw) return NaN;
  const hasPct = /%$/.test(raw);
  const s = raw.replace(/%$/, "");
  let v = Number(s);
  if (!Number.isFinite(v)) return NaN;
  if (hasPct || v > 1) v = v / 100; // interpret as percent
  return clamp01(v);
}

// LR+ from Se, Sp
function lrPlus(Se, Sp) {
  const denom = 1 - Sp;
  if (denom <= 0) return Infinity; // Sp == 1 → ideal
  return Se / denom;
}

// PPV(p) given LR+ k and prevalence p ∈ [0,1]
function ppvFromK(p, k) {
  if (!Number.isFinite(k)) return p <= 0 ? 0 : 1; // ideal test
  return (k * p) / (1 + (k - 1) * p);
}

// iPPV over [a,b] given LR+ k (closed form)
function iPPVRangeFromK(a, b, k) {
  const aC = clamp01(a);
  const bC = clamp01(b);
  if (bC <= aC) return NaN;
  if (!Number.isFinite(k)) return 1; // ideal test → iPPV = 1
  if (Math.abs(k - 1) < 1e-12) return 0.5 * (aC + bC); // PPV(p)=p
  const term =
    (k - 1) - (1 / (bC - aC)) * Math.log((1 + (k - 1) * bC) / (1 + (k - 1) * aC));
  return (k / (k - 1) ** 2) * term;
}

// iPPV over [0,1]
function iPPVGlobalFromK(k) {
  return iPPVRangeFromK(0, 1, k);
}

// Generate PPV curve data for recharts (x in %, y in [0,1])
function makeCurveData(k, startPct = 0, endPct = 100, stepPct = 1) {
  const data = [];
  for (let pct = startPct; pct <= endPct + 1e-9; pct += stepPct) {
    const p = pct / 100;
    data.push({ pPct: Number(pct.toFixed(3)), PPV: ppvFromK(p, k) });
  }
  return data;
}

// Fallback-safe id
function uid() {
  if (typeof crypto !== "undefined" && crypto.randomUUID) return crypto.randomUUID();
  return `id_${Math.random().toString(36).slice(2)}_${Date.now()}`;
}

// Color palette for multiple lines
const COLORS = [
  "#2563eb", // blue-600
  "#16a34a", // green-600
  "#dc2626", // red-600
  "#9333ea", // purple-600
  "#0891b2", // cyan-600
  "#6b7280", // gray-500
  "#f59e0b", // amber-500
  "#10b981", // emerald-500
];

// ---------- Dev sanity tests (non-blocking) ----------
(function runSelfTests() {
  try {
    const approxEq = (a, b, eps = 1e-9) => Math.abs(a - b) < eps;

    // Base checks with k=10
    const k = 10;
    console.assert(approxEq(ppvFromK(0, k), 0), "PPV(0) should be 0");
    console.assert(approxEq(ppvFromK(1, k), 1), "PPV(1) should be 1");
    console.assert(
      approxEq(iPPVGlobalFromK(k), iPPVRangeFromK(0, 1, k), 1e-9),
      "Global iPPV must match range [0,1]"
    );

    // parseProbInput tests
    console.assert(approxEq(parseProbInput("0.9"), 0.9), "parse 0.9");
    console.assert(approxEq(parseProbInput("90%"), 0.9), "parse 90%");
    console.assert(approxEq(parseProbInput("90"), 0.9), "parse 90");

    // Numerical integration vs closed-form iPPV on [0,0.2]
    const a = 0, b = 0.2;
    let num = 0, N = 2000;
    for (let i = 0; i < N; i++) {
      const p = a + ((b - a) * (i + 0.5)) / N;
      num += ppvFromK(p, k);
    }
    num /= N;
    const closed = iPPVRangeFromK(a, b, k);
    console.assert(Math.abs(num - closed) < 5e-4, "iPPV closed-form ≈ numerical");

    // Monotonicity: iPPV increases with k
    const k1 = 5, k2 = 10;
    console.assert(
      iPPVRangeFromK(0.05, 0.15, k2) > iPPVRangeFromK(0.05, 0.15, k1),
      "iPPV should grow with LR+"
    );

    // k = 1 → PPV(p)=p and global iPPV = 0.5
    const kEq1 = 1;
    console.assert(approxEq(ppvFromK(0.3, kEq1), 0.3), "k=1: PPV(p)=p");
    console.assert(approxEq(iPPVGlobalFromK(kEq1), 0.5, 1e-12), "k=1: global iPPV=0.5");
    console.assert(approxEq(iPPVRangeFromK(0.1, 0.4, kEq1), 0.25, 1e-12), "k=1: range iPPV=(a+b)/2");

    // k = ∞ → PPV(p)=1 for p>0 en iPPV=1
    const kInf = Infinity;
    console.assert(approxEq(ppvFromK(0, kInf), 0), "k=∞: PPV(0)=0");
    console.assert(approxEq(ppvFromK(0.3, kInf), 1), "k=∞: PPV(p>0)=1");
    console.assert(approxEq(iPPVGlobalFromK(kInf), 1), "k=∞: global iPPV=1");

    // PPV monotone in prevalence (k>0)
    const kMono = 5;
    console.assert(ppvFromK(0.01, kMono) < ppvFromK(0.05, kMono), "PPV increases with prevalence");

    // parsePercentInput tests
    console.assert(parsePercentInput("0.5") === 50, "parsePercentInput 0.5 => 50%");
    console.assert(parsePercentInput("0.05") === 5, "parsePercentInput 0.05 => 5%");
    console.assert(parsePercentInput("5") === 5, "parsePercentInput 5 => 5%");
    console.assert(parsePercentInput("5%") === 5, "parsePercentInput 5% => 5%");
  } catch (e) {
    // Do not throw in UI
    // eslint-disable-next-line no-console
    console.warn("Self-tests encountered an issue:", e);
  }
})();

// Parse percent inputs for clinical band (accepts 0–100 or proportions like 0.05)
function parsePercentInput(value) {
  const sNorm = normalizeNumericString(value);
  const s = String(sNorm ?? "").trim();
  if (!s) return NaN;
  const hasPct = /%$/.test(s);
  const num = Number(s.replace(/%$/, ""));
  if (!Number.isFinite(num)) return NaN;
  let v = num;
  // If user typed a small decimal (e.g., 0.5 or 0.05) without %, interpret as proportion
  if (!hasPct && v <= 1 && s.includes(".")) v = v * 100;
  return Math.max(0, Math.min(100, v));
}

// Safe X domain (avoid zero-span which can break scales)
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

export default function App() {
  // Set browser tab title
  useEffect(() => { document.title = "PPV Curves & iPPV - Clinical Visualizer"; }, []);
  // Inputs
  const [title, setTitle] = useState("");
  const [seInput, setSeInput] = useState("");
  const [spInput, setSpInput] = useState("");

  // Studies list
  const [studies, setStudies] = useState([]);
  const [editingId, setEditingId] = useState(null);
  const [editTitle, setEditTitle] = useState("");
  const [editSe, setEditSe] = useState("");
  const [editSp, setEditSp] = useState("");

  // Clinical band (manual inputs)
  const [bandStart, setBandStart] = useState(5); // %
  const [bandEnd, setBandEnd] = useState(15); // %

  // View & overlays
  const [viewMode, setViewMode] = useState("full"); // 'full' | 'range'
  const [showBands, setShowBands] = useState(false);

  // Ordered band for display/logic
  const clinicalBand = useMemo(() => {
    const a = Math.max(0, Math.min(100, Number(bandStart)));
    const b = Math.max(0, Math.min(100, Number(bandEnd)));
    return a <= b ? [a, b] : [b, a];
  }, [bandStart, bandEnd]);

  // Axis domains & ticks per view
  const xDomainRaw = viewMode === "full" ? [0, 100] : clinicalBand;
  const xDomain = safeDomain(xDomainRaw);

  function computeRangeTicks(a, b) {
    // Aim for ~5 ticks including ends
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
    if (Number.isFinite(Se) && (Se < 0 || Se > 1)) errors.push("Sensitivity must be between 0 and 1 or 0–100%.");
    if (Number.isFinite(Sp) && (Sp < 0 || Sp > 1)) errors.push("Specificity must be between 0 and 1 or 0–100%.");
    if (errors.length) {
      alert(errors.join('\n'));
      return;
    }

    const k = lrPlus(Se, Sp);
    const study = { id: uid(), name, Se, Sp, k };
    setStudies((s) => [...s, study]);

    // Clear all inputs after add
    setSeInput("");
    setSpInput("");
    setTitle("");
  }

  function startEdit(s) {
    setEditingId(s.id);
    setEditTitle(s.name);
    setEditSe((s.Se * 100).toFixed(1) + "%");
    setEditSp((s.Sp * 100).toFixed(1) + "%");
  }
  function cancelEdit() {
    setEditingId(null);
    setEditTitle("");
    setEditSe("");
    setEditSp("");
  }
  function saveEdit(id) {
    const Se = parseProbInput(editSe);
    const Sp = parseProbInput(editSp);
    const name = editTitle.trim() || "Untitled";

    const errors = [];
    if (!Number.isFinite(Se)) errors.push("Please provide a valid sensitivity.");
    if (!Number.isFinite(Sp)) errors.push("Please provide a valid specificity.");
    if (Number.isFinite(Se) && (Se < 0 || Se > 1)) errors.push("Sensitivity must be between 0 en 1 or 0–100%.");
    if (Number.isFinite(Sp) && (Sp < 0 || Sp > 1)) errors.push("Specificity must be between 0 en 1 or 0–100%.");
    if (errors.length) {
      alert(errors.join('\n'));
      return;
    }

    setStudies((prev) =>
      prev.map((s) => {
        if (s.id !== id) return s;
        const k = lrPlus(Se, Sp);
        return { ...s, name, Se, Sp, k };
      })
    );
    cancelEdit();
  }

  function removeStudy(id) {
    setStudies((s) => s.filter((x) => x.id !== id));
  }

  // Build curves per view
  const curves = useMemo(() => {
    const [start, end] = xDomain;
    return studies.map((s, index) => ({
      id: s.id,
      name: s.name,
      color: COLORS[index % COLORS.length],
      data: makeCurveData(s.k, start, end, 1),
      k: s.k,
      Se: s.Se,
      Sp: s.Sp,
    }));
  }, [studies, xDomain]);

  // Chart-level base data improves axis stability & tooltip behavior
  const baseData = useMemo(() => {
    const [start, end] = xDomain;
    // Use k=1 to generate a simple array of x points; y is irrelevant
    return makeCurveData(1, start, end, 1).map(({ pPct }) => ({ pPct }));
  }, [xDomain]);

  const rangeLabel = `iPPV (${clinicalBand[0]}–${clinicalBand[1]}%)`;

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

          {/* Clinical range manual inputs */}
          <div className="mt-5">
            <label className="block text-sm font-medium mb-2">Clinical prevalence range</label>
            <div className="grid grid-cols-2 gap-3 md:max-w-sm">
              <div>
                <label className="block text-xs text-slate-600">Start (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandStart}
                  onChange={(e) => setBandStart(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={(e) => {
                    const v = parsePercentInput(e.target.value);
                    if (Number.isFinite(v)) setBandStart(v);
                  }}
                />
              </div>
              <div>
                <label className="block text-xs text-slate-600">End (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  step={0.1}
                  className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  value={bandEnd}
                  onChange={(e) => setBandEnd(e.target.value === "" ? 0 : Number(e.target.value))}
                  onBlur={(e) => {
                    const v = parsePercentInput(e.target.value);
                    if (Number.isFinite(v)) setBandEnd(v);
                  }}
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
            <p className="text-sm text-slate-500">Shaded area: {clinicalBand[0]}–{clinicalBand[1]}% prevalence</p>
          </div>
          {/* Aspect-controlled container: width/height ≈ 10:7 */}
          <div className="w-full">
            <div className="relative w-full" style={{ paddingTop: "70%" }}>
              <div className="absolute inset-0">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart
                    data={baseData}
                    margin={{ top: 16, right: 32, bottom: 64, left: 130 }}
                  >
                    {/* Grid */}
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
                      label={{ value: "PPV", angle: -90, position: "left", offset: 10 }}
                    />

                    {/* Tooltip: solid white background and 1-decimal PPV */}
                    <Tooltip
                      formatter={(value, name) => {
                        if (typeof value === "number") {
                          return [`${(value * 100).toFixed(1)}%`, name];
                        }
                        return [value, name];
                      }}
                      labelFormatter={(label) => `Prevalence: ${Number(label).toFixed(0)}%`}
                      contentStyle={{ backgroundColor: "#ffffff", border: "1px solid #e2e8f0" }}
                      wrapperStyle={{ outline: "none" }}
                    />

                    {/* Legend at top to prevent overlap with X label */}
                    <Legend verticalAlign="top" align="center" wrapperStyle={{ paddingBottom: 8 }} />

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

                    {/* Optional interpretation bands */}
                    {showBands && (
                      <>
                        {[
                          { y0: 0.0, y1: 0.2, color: "#f44336" },
                          { y0: 0.2, y1: 0.35, color: "#ff9800" },
                          { y0: 0.35, y1: 0.5, color: "#ffeb3b" },
                          { y0: 0.5, y1: 0.65, color: "#8bc34a" },
                          { y0: 0.65, y1: 1.0, color: "#2e7d32" },
                        ].map((band, i) => (
                          <ReferenceArea
                            key={i}
                            x1={xDomain[0]}
                            x2={xDomain[1]}
                            y1={band.y0}
                            y2={band.y1}
                            fill={band.color}
                            fillOpacity={0.1}
                            strokeOpacity={0}
                          />
                        ))}
                        {[0.2, 0.35, 0.5, 0.65].map((y, idx) => (
                          <ReferenceLine key={idx} y={y} stroke="#e2e8f0" strokeDasharray="3 3" />
                        ))}
                      </>
                    )}

                    {/* Curves */}
                    {curves.map((c) => (
                      <Line
                        key={c.id}
                        type="monotone"
                        data={c.data}
                        name={c.name}
                        dataKey="PPV"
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
          <h2 className="text-lg font-semibold mb-3">Studies</h2>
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
                    const iRange = iPPVRangeFromK(
                      clinicalBand[0] / 100,
                      clinicalBand[1] / 100,
                      k
                    );
                    const isEditing = editingId === s.id;
                    return (
                      <tr key={s.id} className="border-b last:border-b-0 align-middle">
                        <td className="py-2 pr-3">{idx + 1}</td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input
                              className="rounded-md border border-slate-300 px-2 py-1"
                              value={editTitle}
                              onChange={(e) => setEditTitle(e.target.value)}
                            />
                          ) : (
                            s.name
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input
                              className="w-24 rounded-md border border-slate-300 px-2 py-1"
                              value={editSe}
                              onChange={(e) => setEditSe(e.target.value)}
                              placeholder="e.g., 90%"
                            />
                          ) : (
                            `${(s.Se * 100).toFixed(1)}%`
                          )}
                        </td>
                        <td className="py-2 pr-3">
                          {isEditing ? (
                            <input
                              className="w-24 rounded-md border border-slate-300 px-2 py-1"
                              value={editSp}
                              onChange={(e) => setEditSp(e.target.value)}
                              placeholder="e.g., 95%"
                            />
                          ) : (
                            `${(s.Sp * 100).toFixed(1)}%`
                          )}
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

        {/* Footer explanation */}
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

          {/* Interpretation bands legend */}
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
