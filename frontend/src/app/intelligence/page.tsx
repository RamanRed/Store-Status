"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getHealth, HealthResponse, StoreHealth } from "@/lib/api";

function ago(ts: string | null): string {
  if (!ts) return "never";
  const diff = (Date.now() - new Date(ts).getTime()) / 1000;
  if (diff < 60) return `${Math.round(diff)}s ago`;
  if (diff < 3600) return `${Math.round(diff / 60)}m ago`;
  return `${Math.round(diff / 3600)}h ago`;
}

function StoreCard({ store }: { store: StoreHealth }) {
  const stale = store.feed_status === "STALE_FEED";
  return (
    <div className={`bg-gray-900 rounded-xl border-2 transition-all hover:scale-[1.01] ${stale ? "border-yellow-500/60" : "border-green-500/50 hover:border-green-500"}`}>
      {/* Card header */}
      <div className={`flex items-center justify-between p-4 border-b ${stale ? "border-yellow-500/30" : "border-green-500/20"}`}>
        <div className="flex items-center gap-3">
          <div className={`w-3 h-3 rounded-full ${stale ? "bg-yellow-500" : "bg-green-500 animate-pulse"}`} />
          <span className="font-bold text-sm tracking-wide">{store.store_id}</span>
        </div>
        <span className={`text-xs px-2 py-1 rounded font-bold border ${stale ? "bg-yellow-500/10 border-yellow-500/50 text-yellow-400" : "bg-green-500/10 border-green-500/50 text-green-400"}`}>
          {stale ? "⚠ STALE" : "● LIVE"}
        </span>
      </div>

      {/* Stats */}
      <div className="p-4 grid grid-cols-2 gap-3 text-xs">
        <div>
          <div className="text-green-400/50 mb-1">LAST EVENT</div>
          <div className="font-bold">{ago(store.last_event_timestamp)}</div>
        </div>
        <div>
          <div className="text-green-400/50 mb-1">FEED LAG</div>
          <div className={`font-bold ${store.lag_minutes > 10 ? "text-yellow-400" : "text-green-400"}`}>
            {store.lag_minutes.toFixed(1)} min
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="px-4 pb-4 grid grid-cols-2 gap-2">
        {(["metrics", "funnel", "heatmap", "anomalies"] as const).map((tab) => (
          <Link
            key={tab}
            href={`/intelligence/stores/${store.store_id}/${tab}`}
            className="text-center py-1.5 text-xs rounded border border-green-500/30 text-green-400/70 hover:bg-green-500/10 hover:text-green-400 hover:border-green-500 transition-all uppercase tracking-wide"
          >
            {tab}
          </Link>
        ))}
      </div>
    </div>
  );
}

export default function IntelligenceHub() {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date());

  const load = () => {
    getHealth()
      .then((h) => { setHealth(h); setError(null); setLastRefresh(new Date()); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, []);

  const totalStores   = health?.stores?.length ?? 0;
  const okStores      = health?.stores?.filter((s) => s.feed_status === "OK").length ?? 0;
  const staleStores   = totalStores - okStores;

  return (
    <div className="p-6">
      {/* Page header */}
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-bold tracking-wider text-green-400">⬡ INTELLIGENCE HUB</h1>
          <p className="text-green-400/50 text-sm mt-1">Real-time retail analytics across all stores</p>
        </div>
        <div className="flex items-center gap-4 text-xs font-mono">
          <button
            onClick={load}
            className="px-4 py-2 border border-green-500/50 rounded text-green-400/70 hover:bg-green-500/10 hover:text-green-400 transition-all"
          >
            ↻ REFRESH
          </button>
          <div className="text-green-400/40">
            UPDATED {lastRefresh.toLocaleTimeString()}
          </div>
        </div>
      </div>

      {/* System status bar */}
      <div className="grid grid-cols-4 gap-4 mb-8">
        {[
          { label: "SYSTEM STATUS", value: health ? (staleStores > 0 ? "DEGRADED" : "HEALTHY") : "—", color: health ? (staleStores > 0 ? "text-yellow-400" : "text-green-400") : "text-green-400/40" },
          { label: "TOTAL STORES",  value: totalStores, color: "text-green-400" },
          { label: "FEEDS LIVE",    value: okStores, color: "text-green-400" },
          { label: "STALE FEEDS",   value: staleStores, color: staleStores > 0 ? "text-yellow-400" : "text-green-400" },
        ].map(({ label, value, color }) => (
          <div key={label} className="bg-gray-900 rounded-lg border border-green-500/30 p-4">
            <div className="text-xs text-green-400/50 mb-2 tracking-widest">{label}</div>
            <div className={`text-2xl font-bold ${color}`}>{loading ? "..." : value}</div>
          </div>
        ))}
      </div>

      {/* Error banner */}
      {error && (
        <div className="mb-6 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">
          ⚠ API ERROR: {error}
          <span className="ml-4 text-xs text-red-400/60">Is the backend running? (docker compose up)</span>
        </div>
      )}

      {/* Total events */}
      {health && (
        <div className="mb-6 bg-gray-900 border border-green-500/30 rounded-lg p-4 flex items-center gap-6">
          <div className="text-xs text-green-400/50 tracking-widest">TOTAL EVENTS IN SYSTEM</div>
          <div className="text-3xl font-bold text-green-400">{health.total_events.toLocaleString()}</div>
          <div className="ml-auto text-xs text-green-400/40">
            as of {new Date(health.checked_at).toLocaleTimeString()}
          </div>
        </div>
      )}

      {/* Store grid */}
      {loading && !health ? (
        <div className="flex items-center justify-center py-24 text-green-400/40">
          <div className="text-center">
            <div className="text-4xl mb-4 animate-pulse">⬡</div>
            <div className="text-sm tracking-widest">CONNECTING TO BACKEND...</div>
          </div>
        </div>
      ) : health?.stores?.length === 0 ? (
        <div className="text-center py-24 text-green-400/40">
          <div className="text-4xl mb-4">📭</div>
          <div className="text-sm">No stores detected. Run the detection pipeline to generate events.</div>
        </div>
      ) : (
        <>
          <div className="text-xs text-green-400/40 tracking-widest mb-4">STORE FEEDS</div>
          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {(health?.stores ?? []).map((store) => (
              <StoreCard key={store.store_id} store={store} />
            ))}
          </div>
        </>
      )}

      {/* Quick links */}
      <div className="mt-10 border-t border-green-500/20 pt-6">
        <div className="text-xs text-green-400/40 tracking-widest mb-4">QUICK ACCESS</div>
        <div className="grid grid-cols-3 gap-3">
          {[
            { href: "/intelligence/cameras", label: "📹 CAMERA REGISTRY",    sub: "Register & control cameras" },
            { href: "/intelligence/live-metrics", label: "⚡ LIVE METRICS",    sub: "Real-time metrics & feed health" },
            { href: "/intelligence/logs",    label: "📋 SYSTEM LOGS",         sub: "API & pipeline logs" },
          ].map(({ href, label, sub }) => (
            <Link
              key={href}
              href={href}
              className="bg-gray-900 border border-green-500/30 hover:border-green-500 rounded-lg p-4 transition-all group"
            >
              <div className="font-bold text-sm text-green-400 group-hover:text-green-300 mb-1">{label}</div>
              <div className="text-xs text-green-400/50">{sub}</div>
            </Link>
          ))}
        </div>
      </div>
    </div>
  );
}
