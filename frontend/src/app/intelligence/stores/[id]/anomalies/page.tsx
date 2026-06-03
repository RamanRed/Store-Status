"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { getAnomalies, AnomalyResponse, Anomaly } from "@/lib/api";

const SEV_CONFIG = {
  CRITICAL: { border: "border-red-500",    bg: "bg-red-500/10",    text: "text-red-400",    badge: "bg-red-500/20 border-red-500/60 text-red-400",    icon: "🔴" },
  WARN:     { border: "border-yellow-500", bg: "bg-yellow-500/10", text: "text-yellow-400", badge: "bg-yellow-500/20 border-yellow-500/60 text-yellow-400", icon: "🟡" },
  INFO:     { border: "border-blue-500",   bg: "bg-blue-500/10",   text: "text-blue-400",   badge: "bg-blue-500/20 border-blue-500/60 text-blue-400",   icon: "🔵" },
} as const;

type Sev = keyof typeof SEV_CONFIG;

function AnomalyCard({ anomaly }: { anomaly: Anomaly }) {
  const sev = (anomaly.severity as Sev) in SEV_CONFIG ? (anomaly.severity as Sev) : "INFO";
  const c   = SEV_CONFIG[sev];
  const ts  = new Date(anomaly.detected_at);

  return (
    <div className={`rounded-xl border-l-4 ${c.border} ${c.bg} p-5 mb-4`}>
      <div className="flex items-start justify-between gap-4 mb-3">
        <div className="flex items-center gap-3">
          <span className="text-xl">{c.icon}</span>
          <div>
            <div className={`font-bold tracking-wide text-sm ${c.text}`}>
              {anomaly.anomaly_type.replace(/_/g, " ")}
            </div>
            <div className="text-xs text-green-400/40 mt-0.5">{ts.toLocaleString()}</div>
          </div>
        </div>
        <span className={`shrink-0 text-xs font-bold px-2 py-1 rounded border ${c.badge}`}>
          {anomaly.severity}
        </span>
      </div>

      <p className="text-sm text-green-400/80 mb-3 leading-relaxed">{anomaly.detail}</p>

      <div className="bg-black/30 rounded-lg p-3 border border-green-500/10">
        <div className="text-xs text-green-400/40 tracking-widest mb-1">SUGGESTED ACTION</div>
        <div className="text-xs text-green-400/80">{anomaly.suggested_action}</div>
      </div>

      {Object.keys(anomaly.metadata).length > 0 && (
        <div className="mt-3 flex flex-wrap gap-2">
          {Object.entries(anomaly.metadata).map(([k, v]) => (
            <span key={k} className="text-xs bg-gray-900 border border-green-500/20 px-2 py-1 rounded">
              <span className="text-green-400/40">{k}: </span>
              <span className="text-green-400/70">{String(v)}</span>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function AnomaliesPage() {
  const { id } = useParams() as { id: string };
  const [data, setData]       = useState<AnomalyResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState<string | null>(null);
  const [filter, setFilter]   = useState<"ALL" | Sev>("ALL");
  const [tick, setTick]       = useState(30);

  const load = useCallback(() => {
    getAnomalies(id)
      .then((a) => { setData(a); setError(null); setTick(30); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
    const r = setInterval(load, 30_000);
    const c = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(r); clearInterval(c); };
  }, [load]);

  const all      = data?.anomalies ?? [];
  const critical = all.filter((a) => a.severity === "CRITICAL");
  const warn     = all.filter((a) => a.severity === "WARN");
  const info     = all.filter((a) => a.severity === "INFO");
  const shown    = filter === "ALL" ? all : all.filter((a) => a.severity === filter);

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-6">
        <div className="text-xs text-green-400/40 tracking-widest">ACTIVE ANOMALIES</div>
        <div className="flex items-center gap-3 text-xs">
          {data && (
            <span className="text-green-400/40">
              as of {new Date(data.checked_at).toLocaleTimeString()}
            </span>
          )}
          <button onClick={load} className="px-3 py-1 border border-green-500/40 rounded text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all">
            ↻ REFRESH
          </button>
          <span className="text-green-400/30">AUTO ↻ {tick}s</span>
        </div>
      </div>

      {error && (
        <div className="mb-6 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">⚠ {error}</div>
      )}

      {loading && !data ? (
        <div className="flex items-center justify-center py-32 text-green-400/30">
          <div className="text-center"><div className="text-4xl animate-pulse mb-3">⚠</div><div className="text-sm tracking-widest">SCANNING FOR ANOMALIES...</div></div>
        </div>
      ) : data ? (
        <>
          {/* Summary badges */}
          <div className="grid grid-cols-4 gap-3 mb-6">
            {[
              { label: "TOTAL",    count: all.length,      color: "text-green-400",  bg: "bg-gray-900 border-green-500/30" },
              { label: "CRITICAL", count: critical.length, color: "text-red-400",    bg: "bg-red-500/10 border-red-500/40" },
              { label: "WARN",     count: warn.length,     color: "text-yellow-400", bg: "bg-yellow-500/10 border-yellow-500/40" },
              { label: "INFO",     count: info.length,     color: "text-blue-400",   bg: "bg-blue-500/10 border-blue-500/40" },
            ].map(({ label, count, color, bg }) => (
              <div key={label} className={`rounded-xl border p-4 ${bg}`}>
                <div className="text-xs text-green-400/40 tracking-widest mb-1">{label}</div>
                <div className={`text-2xl font-bold ${color} ${count > 0 && label === "CRITICAL" ? "animate-pulse" : ""}`}>{count}</div>
              </div>
            ))}
          </div>

          {/* Filter tabs */}
          <div className="flex gap-2 mb-6">
            {(["ALL", "CRITICAL", "WARN", "INFO"] as const).map((f) => (
              <button
                key={f}
                onClick={() => setFilter(f)}
                className={`px-3 py-1.5 rounded text-xs font-bold transition-all border ${
                  filter === f
                    ? "bg-green-500 text-black border-green-400"
                    : "border-green-500/30 text-green-400/60 hover:text-green-400 hover:bg-green-500/10"
                }`}
              >
                {f}
              </button>
            ))}
          </div>

          {/* Anomaly list */}
          {shown.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-24 text-green-400/30">
              <div className="text-5xl mb-4">✓</div>
              <div className="text-sm font-bold tracking-widest">ALL CLEAR</div>
              <div className="text-xs mt-2">
                {all.length === 0 ? "No anomalies detected." : `No ${filter} anomalies.`}
              </div>
            </div>
          ) : (
            <div>
              {shown.map((a, i) => <AnomalyCard key={i} anomaly={a} />)}
            </div>
          )}

          {/* Legend */}
          <div className="mt-6 bg-gray-900 border border-green-500/20 rounded-xl p-4">
            <div className="text-xs text-green-400/40 tracking-widest mb-3">ANOMALY TYPES</div>
            <div className="grid grid-cols-2 gap-2 text-xs text-green-400/50">
              <div>🔴 BILLING_QUEUE_SPIKE — queue &gt; 2× 7-day avg</div>
              <div>🟡 CONVERSION_DROP — rate below 7-day avg</div>
              <div>🔵 DEAD_ZONE — no visits in 30+ minutes</div>
              <div>⚠ STALE_FEED — no events in 10+ minutes</div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
