"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import {
  getTraffic, getZoneFlow, getSkuCorrelation, getVisitPatterns,
  TrafficResponse, ZoneFlowResponse, SkuCorrelationResponse, VisitPatternsResponse,
} from "@/lib/api";

// ── helpers ────────────────────────────────────────────────────────────────

function fmtHour(iso: string) {
  try { return new Date(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }); }
  catch { return iso; }
}
function fmtMs(ms: number) {
  const s = Math.round(ms / 1000);
  return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
}
function fmtInr(v: number) {
  return `₹${v.toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
}

// ── sub-section wrapper ────────────────────────────────────────────────────

function Section({ title, loading, empty, children }: {
  title: string; loading: boolean; empty: boolean; children: React.ReactNode;
}) {
  return (
    <div className="bg-gray-900 rounded-xl border border-green-500/30 p-5">
      <div className="text-xs text-green-400/50 tracking-widest mb-4">{title}</div>
      {loading ? (
        <div className="flex items-center justify-center py-12 text-green-400/20 text-sm animate-pulse">
          LOADING…
        </div>
      ) : empty ? (
        <div className="flex items-center justify-center py-12 text-green-400/20 text-sm">
          No data yet — run the detection pipeline.
        </div>
      ) : children}
    </div>
  );
}

// ── Traffic bar chart (CSS-only horizontal bars) ──────────────────────────

function TrafficChart({ data }: { data: TrafficResponse }) {
  const max = Math.max(...data.traffic_distribution.map((p) => p.unique_visitors), 1);
  return (
    <div>
      {data.peak_hour && (
        <div className="mb-3 text-xs text-green-400/50">
          Peak: <span className="text-green-400 font-bold">{fmtHour(data.peak_hour)}</span>
        </div>
      )}
      <div className="space-y-2 max-h-64 overflow-y-auto pr-1">
        {data.traffic_distribution.map((pt, i) => {
          const pct = Math.round((pt.unique_visitors / max) * 100);
          return (
            <div key={i} className="flex items-center gap-3 text-xs">
              <span className="w-12 shrink-0 text-green-400/50 text-right tabular-nums">
                {fmtHour(pt.timestamp)}
              </span>
              <div className="flex-1 h-5 bg-gray-800 rounded overflow-hidden">
                <div
                  className="h-full bg-green-500 rounded transition-all duration-700 flex items-center justify-end pr-1"
                  style={{ width: `${Math.max(pct, 2)}%` }}
                >
                  {pct > 20 && (
                    <span className="text-black font-bold text-xs">{pt.unique_visitors}</span>
                  )}
                </div>
              </div>
              {pct <= 20 && (
                <span className="w-5 shrink-0 text-green-400/70 font-bold tabular-nums">
                  {pt.unique_visitors}
                </span>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

// ── Visit patterns KPI cards ──────────────────────────────────────────────

function VisitPatterns({ data }: { data: VisitPatternsResponse }) {
  const repeatPct = (data.repeat_visitor_ratio * 100).toFixed(1);
  const firstTime = data.unique_visitors - data.repeat_visitors_count;
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3">
        {[
          { label: "UNIQUE VISITORS",  value: data.unique_visitors.toLocaleString(),      color: "text-green-400"  },
          { label: "REPEAT VISITORS",  value: data.repeat_visitors_count.toLocaleString(), color: "text-blue-400"   },
          { label: "REPEAT RATIO",     value: `${repeatPct}%`,                             color: Number(repeatPct) > 30 ? "text-green-400" : "text-yellow-400" },
          { label: "AVG SESSION",      value: `${data.avg_session_duration_minutes.toFixed(1)} min`, color: "text-green-400" },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-gray-800 rounded-lg p-3">
            <div className="text-xs text-green-400/40 tracking-widest mb-1">{label}</div>
            <div className={`text-xl font-bold ${color}`}>{value}</div>
          </div>
        ))}
      </div>
      {/* First-time vs repeat bar */}
      <div>
        <div className="flex justify-between text-xs text-green-400/40 mb-1">
          <span>REPEAT ({data.repeat_visitors_count})</span>
          <span>FIRST-TIME ({firstTime})</span>
        </div>
        <div className="h-3 bg-gray-800 rounded-full overflow-hidden flex">
          <div
            className="h-full bg-blue-500/70 rounded-l-full transition-all duration-700"
            style={{ width: `${data.repeat_visitor_ratio * 100}%` }}
          />
          <div className="flex-1 bg-green-500/30 rounded-r-full" />
        </div>
      </div>
    </div>
  );
}

// ── Zone flow transition list ─────────────────────────────────────────────

function ZoneFlow({ data }: { data: ZoneFlowResponse }) {
  const sorted    = [...data.transitions].sort((a, b) => b.count - a.count).slice(0, 15);
  const maxCount  = sorted[0]?.count ?? 1;
  return (
    <div className="space-y-3 max-h-72 overflow-y-auto pr-1">
      {sorted.map((t, i) => {
        const pct = Math.round((t.count / maxCount) * 100);
        return (
          <div key={i} className="text-xs">
            <div className="flex items-center gap-2 mb-1">
              <span className="text-green-400/30 w-4 shrink-0 tabular-nums">{i + 1}.</span>
              <span className="text-green-400/80 truncate max-w-[110px]">{t.from_zone}</span>
              <span className="text-green-400/30 shrink-0">→</span>
              <span className="text-green-300/80 truncate max-w-[110px]">{t.to_zone}</span>
              <span className="ml-auto shrink-0 font-bold text-green-400 tabular-nums">{t.count}</span>
              <span className="shrink-0 text-green-400/40 w-9 text-right tabular-nums">
                {(t.probability * 100).toFixed(0)}%
              </span>
            </div>
            <div className="h-1.5 bg-gray-800 rounded-full overflow-hidden ml-5">
              <div
                className="h-full bg-green-500/50 rounded-full transition-all duration-700"
                style={{ width: `${Math.max(pct, 2)}%` }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ── SKU / basket-value correlation ────────────────────────────────────────

function SkuCorrelation({ data }: { data: SkuCorrelationResponse }) {
  const sorted    = [...data.correlations].sort((a, b) => b.avg_basket_value_inr - a.avg_basket_value_inr);
  const maxBasket = Math.max(...sorted.map((c) => c.avg_basket_value_inr), 1);
  const maxDwell  = Math.max(...sorted.map((c) => c.avg_dwell_ms), 1);
  return (
    <div className="space-y-4 max-h-72 overflow-y-auto pr-1">
      {sorted.map((c) => {
        const bPct = Math.round((c.avg_basket_value_inr / maxBasket) * 100);
        const dPct = Math.round((c.avg_dwell_ms / maxDwell) * 100);
        return (
          <div key={c.zone_id} className="text-xs">
            <div className="flex justify-between mb-1.5">
              <span className="text-green-400/80 font-bold truncate max-w-[150px]">{c.zone_id}</span>
              <div className="flex gap-3 shrink-0 text-green-400/60">
                <span>{fmtMs(c.avg_dwell_ms)}</span>
                <span className="text-green-400 font-bold">{fmtInr(c.avg_basket_value_inr)}</span>
              </div>
            </div>
            <div className="flex items-center gap-2 mb-1">
              <span className="w-10 text-green-400/30 text-right shrink-0">basket</span>
              <div className="flex-1 h-2 bg-gray-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-green-500 rounded-full transition-all duration-700"
                  style={{ width: `${Math.max(bPct, 2)}%` }}
                />
              </div>
            </div>
            <div className="flex items-center gap-2">
              <span className="w-10 text-green-400/30 text-right shrink-0">dwell</span>
              <div className="flex-1 h-2 bg-gray-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-blue-500/50 rounded-full transition-all duration-700"
                  style={{ width: `${Math.max(dPct, 2)}%` }}
                />
              </div>
            </div>
          </div>
        );
      })}
      <div className="pt-2 flex gap-4 text-xs text-green-400/30">
        <span><span className="inline-block w-3 h-2 bg-green-500 rounded-sm mr-1 align-middle" />basket value</span>
        <span><span className="inline-block w-3 h-2 bg-blue-500/50 rounded-sm mr-1 align-middle" />dwell time</span>
      </div>
    </div>
  );
}

// ── page ──────────────────────────────────────────────────────────────────

export default function AnalyticsPage() {
  const { id } = useParams() as { id: string };

  const [traffic,  setTraffic]  = useState<TrafficResponse | null>(null);
  const [flow,     setFlow]     = useState<ZoneFlowResponse | null>(null);
  const [sku,      setSku]      = useState<SkuCorrelationResponse | null>(null);
  const [patterns, setPatterns] = useState<VisitPatternsResponse | null>(null);

  const [loadingT, setLoadingT] = useState(true);
  const [loadingF, setLoadingF] = useState(true);
  const [loadingS, setLoadingS] = useState(true);
  const [loadingP, setLoadingP] = useState(true);

  const [granularity, setGranularity] = useState<"hour" | "day">("hour");
  const [tick, setTick] = useState(60);

  const loadAll = useCallback(() => {
    setTick(60);
    setLoadingT(true); setLoadingF(true); setLoadingS(true); setLoadingP(true);
    getTraffic(id, granularity)
      .then(setTraffic).catch(console.error).finally(() => setLoadingT(false));
    getZoneFlow(id)
      .then(setFlow).catch(console.error).finally(() => setLoadingF(false));
    getSkuCorrelation(id)
      .then(setSku).catch(console.error).finally(() => setLoadingS(false));
    getVisitPatterns(id)
      .then(setPatterns).catch(console.error).finally(() => setLoadingP(false));
  }, [id, granularity]);

  useEffect(() => {
    loadAll();
    const r = setInterval(loadAll, 60_000);
    const c = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(r); clearInterval(c); };
  }, [loadAll]);

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-6">
        <div className="text-xs text-green-400/40 tracking-widest">DEEP ANALYTICS</div>
        <div className="flex items-center gap-3 text-xs">
          <div className="flex gap-1">
            {(["hour", "day"] as const).map((g) => (
              <button
                key={g}
                onClick={() => setGranularity(g)}
                className={`px-3 py-1 rounded border transition-all ${
                  granularity === g
                    ? "bg-green-500 text-black border-green-400 font-bold"
                    : "border-green-500/30 text-green-400/60 hover:text-green-400"
                }`}
              >
                {g.toUpperCase()}
              </button>
            ))}
          </div>
          <button
            onClick={loadAll}
            className="px-3 py-1 border border-green-500/40 rounded text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all"
          >
            ↻ REFRESH
          </button>
          <span className="text-green-400/30">AUTO ↻ {tick}s</span>
        </div>
      </div>

      {/* 2×2 grid */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        <Section
          title={`TRAFFIC TIMELINE — BY ${granularity.toUpperCase()}`}
          loading={loadingT}
          empty={!traffic || traffic.traffic_distribution.length === 0}
        >
          {traffic && <TrafficChart data={traffic} />}
        </Section>

        <Section
          title="VISIT PATTERNS — REPEAT vs FIRST-TIME"
          loading={loadingP}
          empty={!patterns}
        >
          {patterns && <VisitPatterns data={patterns} />}
        </Section>

        <Section
          title="ZONE FLOW — TOP CUSTOMER PATHS"
          loading={loadingF}
          empty={!flow || flow.transitions.length === 0}
        >
          {flow && <ZoneFlow data={flow} />}
        </Section>

        <Section
          title="ZONE DWELL vs BASKET VALUE"
          loading={loadingS}
          empty={!sku || sku.correlations.length === 0}
        >
          {sku && <SkuCorrelation data={sku} />}
        </Section>
      </div>

      {/* Reading guide */}
      <div className="mt-5 bg-gray-900 border border-green-500/20 rounded-xl p-4">
        <div className="text-xs text-green-400/40 tracking-widest mb-2">HOW TO READ</div>
        <div className="grid grid-cols-2 gap-2 text-xs text-green-400/40">
          <div>📈 Traffic — spot rush hours and dead periods</div>
          <div>🔁 Repeat ratio &gt; 30% = strong loyalty signal</div>
          <div>→ Zone flow — high SKINCARE→BILLING = strong funnel</div>
          <div>💚 High dwell + low basket = merchandising gap</div>
        </div>
      </div>
    </div>
  );
}
