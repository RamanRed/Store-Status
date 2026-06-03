"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { getMetrics, MetricsResponse, ZoneDwell } from "@/lib/api";

function KpiCard({ label, value, sub, color = "text-green-400", blink = false }: {
  label: string; value: string | number; sub?: string; color?: string; blink?: boolean;
}) {
  return (
    <div className="bg-gray-900 rounded-xl border border-green-500/30 p-5 hover:border-green-500/60 transition-all">
      <div className="text-xs text-green-400/50 tracking-widest mb-3">{label}</div>
      <div className={`text-3xl font-bold ${color} ${blink ? "animate-pulse" : ""}`}>{value}</div>
      {sub && <div className="text-xs text-green-400/40 mt-2">{sub}</div>}
    </div>
  );
}

function DwellBar({ zone, maxMs }: { zone: ZoneDwell; maxMs: number }) {
  const pct = maxMs > 0 ? Math.round((zone.avg_dwell_ms / maxMs) * 100) : 0;
  const secs = Math.round(zone.avg_dwell_ms / 1000);
  return (
    <div className="mb-3">
      <div className="flex justify-between text-xs mb-1">
        <span className="text-green-400/80 truncate max-w-[200px]">{zone.zone_id}</span>
        <span className="text-green-400/60 ml-4 shrink-0">{secs}s avg</span>
      </div>
      <div className="h-2 bg-gray-800 rounded-full overflow-hidden">
        <div
          className="h-full bg-green-500 rounded-full transition-all duration-700"
          style={{ width: `${pct}%` }}
        />
      </div>
    </div>
  );
}

export default function MetricsPage() {
  const { id } = useParams() as { id: string };
  const [data, setData] = useState<MetricsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());
  const [tick, setTick] = useState(0);  // countdown visual

  const load = useCallback(() => {
    getMetrics(id)
      .then((m) => { setData(m); setError(null); setLastRefresh(new Date()); setTick(30); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
    const refresh = setInterval(load, 30_000);
    const countdown = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(refresh); clearInterval(countdown); };
  }, [load]);

  const maxDwell = Math.max(...(data?.avg_dwell_per_zone ?? []).map((z) => z.avg_dwell_ms), 1);

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-6">
        <div className="text-xs text-green-400/40 tracking-widest">REAL-TIME STORE METRICS</div>
        <div className="flex items-center gap-3 text-xs">
          {data && (
            <span className={`px-2 py-1 rounded border text-xs ${
              data.data_confidence === "HIGH"
                ? "border-green-500/50 text-green-400 bg-green-500/10"
                : "border-yellow-500/50 text-yellow-400 bg-yellow-500/10"
            }`}>
              {data.data_confidence === "HIGH" ? "● HIGH CONFIDENCE" : "⚠ LOW CONFIDENCE"}
            </span>
          )}
          <button onClick={load} className="px-3 py-1 border border-green-500/40 rounded text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all">
            ↻ REFRESH
          </button>
          <span className="text-green-400/30">AUTO ↻ {tick}s</span>
        </div>
      </div>

      {error && (
        <div className="mb-6 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">
          ⚠ {error}
        </div>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center py-32 text-green-400/30">
          <div className="text-center">
            <div className="text-4xl animate-pulse mb-3">📊</div>
            <div className="text-sm tracking-widest">LOADING METRICS...</div>
          </div>
        </div>
      ) : data ? (
        <>
          {/* KPI row */}
          <div className="grid grid-cols-2 xl:grid-cols-4 gap-4 mb-8">
            <KpiCard
              label="UNIQUE VISITORS"
              value={data.unique_visitors}
              sub="non-staff, today"
              color="text-green-400"
            />
            <KpiCard
              label="CONVERSION RATE"
              value={`${(data.conversion_rate * 100).toFixed(1)}%`}
              sub={`${data.correlated_purchases} purchases`}
              color={data.conversion_rate > 0.1 ? "text-green-400" : "text-yellow-400"}
            />
            <KpiCard
              label="QUEUE DEPTH NOW"
              value={data.queue_depth_current}
              sub="billing zone"
              color={data.queue_depth_current > 5 ? "text-red-400" : "text-green-400"}
              blink={data.queue_depth_current > 8}
            />
            <KpiCard
              label="ABANDONMENT RATE"
              value={`${(data.abandonment_rate * 100).toFixed(1)}%`}
              sub="billing zone exits before purchase"
              color={data.abandonment_rate > 0.4 ? "text-yellow-400" : "text-green-400"}
            />
          </div>

          {/* Dwell time chart */}
          <div className="bg-gray-900 rounded-xl border border-green-500/30 p-6">
            <div className="flex items-center justify-between mb-5">
              <div className="text-xs text-green-400/50 tracking-widest">AVG DWELL TIME PER ZONE</div>
              <div className="text-xs text-green-400/30">(longer = more engagement)</div>
            </div>
            {data.avg_dwell_per_zone.length === 0 ? (
              <div className="text-green-400/30 text-sm text-center py-8">No zone dwell data yet</div>
            ) : (
              data.avg_dwell_per_zone
                .sort((a, b) => b.avg_dwell_ms - a.avg_dwell_ms)
                .map((z) => <DwellBar key={z.zone_id} zone={z} maxMs={maxDwell} />)
            )}
          </div>

          {/* Footer */}
          <div className="mt-4 text-xs text-green-400/30 text-right">
            Last updated: {lastRefresh.toLocaleTimeString()} · Auto-refresh every 30s
          </div>
        </>
      ) : null}
    </div>
  );
}
