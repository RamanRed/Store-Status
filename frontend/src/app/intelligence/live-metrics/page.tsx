"use client";

import { useEffect, useRef, useState, useCallback } from "react";
import { getHealth, getMetrics, HealthResponse, MetricsResponse } from "@/lib/api";

// ── types ─────────────────────────────────────────────────────────────────

interface HealthRow {
  id: number;
  ts: string;
  store_id: string;
  feed_status: "OK" | "STALE_FEED";
  lag_minutes: number;
  last_event_timestamp: string | null;
}

interface StoreSnapshot {
  store_id: string;
  metrics: MetricsResponse | null;
  prevVisitors: number | null;
  flash: boolean;
  last_updated: string;
  error: boolean;
}

// ── helpers ───────────────────────────────────────────────────────────────

let _id = 0;

const FEED_BADGES: Record<string, string> = {
  OK:         "bg-green-500/10 border-green-500/50 text-green-400",
  STALE_FEED: "bg-yellow-500/10 border-yellow-500/50 text-yellow-400",
};

function delta(cur: number, prev: number | null) {
  if (prev === null) return null;
  const d = cur - prev;
  if (d === 0) return null;
  return { n: Math.abs(d), up: d > 0 };
}

function MetricBadge({ label, value, sub, flash, warn }: {
  label: string; value: string; sub?: string; flash: boolean; warn?: boolean;
}) {
  return (
    <div className={`flex-1 bg-gray-800/60 rounded-lg px-3 py-2 transition-all duration-300 ${flash ? "bg-green-500/20 ring-1 ring-green-500/60" : ""}`}>
      <div className="text-xs text-green-400/40 tracking-widest mb-1">{label}</div>
      <div className={`text-lg font-bold tabular-nums ${warn ? "text-yellow-400" : flash ? "text-green-300" : "text-green-400"}`}>
        {value}
      </div>
      {sub && <div className="text-xs text-green-400/30 mt-0.5">{sub}</div>}
    </div>
  );
}

function StoreCard({ snap, health }: { snap: StoreSnapshot; health: HealthResponse | null }) {
  const storeHealth = health?.stores.find((s) => s.store_id === snap.store_id);
  const stale       = storeHealth?.feed_status === "STALE_FEED";
  const m           = snap.metrics;

  return (
    <div className={`bg-gray-900 rounded-xl border transition-all ${stale ? "border-yellow-500/40" : snap.error ? "border-red-500/30" : "border-green-500/30"}`}>
      <div className={`flex items-center justify-between px-4 py-2.5 border-b ${stale ? "border-yellow-500/20" : "border-green-500/15"}`}>
        <div className="flex items-center gap-2">
          <div className={`w-2 h-2 rounded-full ${stale ? "bg-yellow-500" : snap.error ? "bg-red-500" : "bg-green-500 animate-pulse"}`} />
          <span className="text-sm font-bold text-green-400">{snap.store_id}</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          {stale  && <span className="text-yellow-400 font-bold">⚠ STALE</span>}
          {snap.error && <span className="text-red-400">API ERR</span>}
          <span className="text-green-400/30">{snap.last_updated}</span>
        </div>
      </div>

      {m ? (
        <div className="flex gap-2 p-3">
          <MetricBadge
            label="VISITORS"
            value={m.unique_visitors.toLocaleString()}
            sub={(() => {
              const d = delta(m.unique_visitors, snap.prevVisitors);
              return d ? `${d.up ? "+" : "-"}${d.n} since last poll` : "no change";
            })()}
            flash={snap.flash}
          />
          <MetricBadge
            label="CONV RATE"
            value={`${(m.conversion_rate * 100).toFixed(1)}%`}
            sub={`${m.correlated_purchases} purchases`}
            flash={snap.flash}
            warn={m.conversion_rate < 0.05}
          />
          <MetricBadge
            label="QUEUE NOW"
            value={String(m.queue_depth_current)}
            sub="billing zone"
            flash={snap.flash}
            warn={m.queue_depth_current > 5}
          />
          <MetricBadge
            label="ABANDON"
            value={`${(m.abandonment_rate * 100).toFixed(1)}%`}
            flash={snap.flash}
            warn={m.abandonment_rate > 0.4}
          />
        </div>
      ) : (
        <div className="px-4 py-3 text-xs text-green-400/30 italic">
          {snap.error ? "Could not load metrics — is the backend running?" : "Loading metrics…"}
        </div>
      )}
    </div>
  );
}

// ── page ──────────────────────────────────────────────────────────────────

export default function LiveMetricsPage() {
  const [rows,        setRows]        = useState<HealthRow[]>([]);
  const [health,      setHealth]      = useState<HealthResponse | null>(null);
  const [snapshots,   setSnapshots]   = useState<StoreSnapshot[]>([]);
  const [running,     setRunning]     = useState(true);
  const [intervalMs,  setIntervalMs]  = useState(5000);
  const [storeFilter, setStoreFilter] = useState("ALL");
  const bottomRef = useRef<HTMLDivElement>(null);

  const flashTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});

  // ── poll health ──────────────────────────────────────────────────────────
  const pollHealth = useCallback(async () => {
    try {
      const h = await getHealth();
      setHealth(h);
      const now = new Date().toISOString();
      const newRows: HealthRow[] = h.stores.map((s) => ({
        id: ++_id,
        ts: now,
        store_id: s.store_id,
        feed_status: s.feed_status,   // already typed "OK" | "STALE_FEED" from API
        lag_minutes: s.lag_minutes,
        last_event_timestamp: s.last_event_timestamp,
      }));
      setRows((prev) => [...newRows, ...prev].slice(0, 300));
      return h;
    } catch {
      // Explicit cast prevents TS widening feed_status to `string`
      const errRow: HealthRow = {
        id: ++_id,
        ts: new Date().toISOString(),
        store_id: "—",
        feed_status: "STALE_FEED",
        lag_minutes: 0,
        last_event_timestamp: null,
      };
      setRows((prev) => [errRow, ...prev].slice(0, 300));
      return null;
    }
  }, []);

  // ── poll metrics ─────────────────────────────────────────────────────────
  const pollMetrics = useCallback(async (storeIds: string[]) => {
    for (const sid of storeIds) {
      try {
        const m = await getMetrics(sid);
        setSnapshots((prev) => {
          const existing     = prev.find((s) => s.store_id === sid);
          const prevVisitors = existing?.metrics?.unique_visitors ?? null;
          const changed      = prevVisitors !== null && m.unique_visitors !== prevVisitors;

          if (changed) {
            if (flashTimers.current[sid]) clearTimeout(flashTimers.current[sid]);
            flashTimers.current[sid] = setTimeout(() => {
              setSnapshots((ss) =>
                ss.map((s) => s.store_id === sid ? { ...s, flash: false } : s)
              );
            }, 1500);
          }

          const updated: StoreSnapshot = {
            store_id: sid,
            metrics: m,
            prevVisitors,
            flash: changed,
            last_updated: new Date().toLocaleTimeString(),
            error: false,
          };
          const idx = prev.findIndex((s) => s.store_id === sid);
          if (idx === -1) return [...prev, updated];
          const next = [...prev];
          next[idx] = updated;
          return next;
        });
      } catch {
        setSnapshots((prev) => {
          const idx = prev.findIndex((s) => s.store_id === sid);
          const placeholder: StoreSnapshot = {
            store_id: sid, metrics: null, prevVisitors: null,
            flash: false, last_updated: new Date().toLocaleTimeString(), error: true,
          };
          if (idx === -1) return [...prev, placeholder];
          const next = [...prev];
          next[idx] = { ...next[idx], error: true };
          return next;
        });
      }
    }
  }, []);

  // ── master poll loop ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!running) return;
    const tick = async () => {
      const h   = await pollHealth();
      const ids = h?.stores.map((s) => s.store_id) ?? [];
      if (ids.length > 0) await pollMetrics(ids);
    };
    tick();
    const t = setInterval(tick, intervalMs);
    return () => clearInterval(t);
  }, [running, intervalMs, pollHealth, pollMetrics]);

  const storeIds  = [...new Set(rows.map((r) => r.store_id).filter((s) => s !== "—"))];
  const shownRows = storeFilter === "ALL" ? rows : rows.filter((r) => r.store_id === storeFilter);

  return (
    <div className="p-6 flex flex-col h-[calc(100vh-72px)] gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-wider text-green-400">⚡ LIVE METRICS</h1>
          <p className="text-green-400/40 text-xs mt-1">
            Real-time metrics + feed health · polling every {intervalMs / 1000}s
          </p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <div className="flex items-center gap-1">
            <span className="text-green-400/40">POLL:</span>
            {[2000, 5000, 10000].map((ms) => (
              <button
                key={ms}
                onClick={() => setIntervalMs(ms)}
                className={`px-2 py-1 rounded border transition-all ${
                  intervalMs === ms
                    ? "bg-green-500 text-black border-green-400 font-bold"
                    : "border-green-500/30 text-green-400/60 hover:text-green-400"
                }`}
              >
                {ms / 1000}s
              </button>
            ))}
          </div>
          <button
            onClick={() => setRunning((r) => !r)}
            className={`px-4 py-2 rounded font-bold border transition-all ${
              running
                ? "bg-yellow-500/10 border-yellow-500/50 text-yellow-400"
                : "bg-green-500/10 border-green-500/50 text-green-400"
            }`}
          >
            {running ? "⏸ PAUSE" : "▶ RESUME"}
          </button>
          <button
            onClick={() => setRows([])}
            className="px-3 py-2 border border-red-500/30 rounded text-red-400/60 hover:text-red-400 hover:bg-red-500/10 transition-all"
          >
            ✕ CLEAR
          </button>
        </div>
      </div>

      {/* Live metric cards */}
      {snapshots.length > 0 && (
        <div>
          <div className="text-xs text-green-400/40 tracking-widest mb-2">
            LIVE METRICS
            {running && (
              <span className="ml-2 inline-flex items-center gap-1">
                <span className="w-1.5 h-1.5 rounded-full bg-green-500 animate-ping inline-block" />
                LIVE
              </span>
            )}
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-3">
            {snapshots.map((snap) => (
              <StoreCard key={snap.store_id} snap={snap} health={health} />
            ))}
          </div>
        </div>
      )}

      {/* Store filter */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="flex gap-1">
          {["ALL", ...storeIds].map((s) => (
            <button
              key={s}
              onClick={() => setStoreFilter(s)}
              className={`px-3 py-1 rounded border text-xs transition-all ${
                storeFilter === s
                  ? "bg-green-500 text-black border-green-400 font-bold"
                  : "border-green-500/30 text-green-400/60 hover:text-green-400"
              }`}
            >
              {s}
            </button>
          ))}
        </div>
        {health && (
          <span className="ml-auto text-xs text-green-400/40">
            TOTAL EVENTS: <strong className="text-green-400">{health.total_events.toLocaleString()}</strong>
          </span>
        )}
      </div>

      {/* Terminal health rows */}
      <div className="flex-1 bg-black rounded-xl border border-green-500/30 overflow-hidden flex flex-col min-h-0">
        <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-gray-900 border-b border-green-500/20 text-xs text-green-400/40 tracking-widest shrink-0">
          <div className="col-span-1">#</div>
          <div className="col-span-3">TIMESTAMP</div>
          <div className="col-span-3">STORE</div>
          <div className="col-span-2">STATUS</div>
          <div className="col-span-2">LAG</div>
          <div className="col-span-1">LAST EVT</div>
        </div>

        <div className="flex-1 overflow-y-auto">
          {shownRows.length === 0 ? (
            <div className="flex items-center justify-center h-32 text-green-400/20 text-sm">
              {running ? "Waiting for first poll…" : "Feed paused."}
            </div>
          ) : (
            shownRows.map((row) => {
              const stale = row.feed_status === "STALE_FEED";
              return (
                <div
                  key={row.id}
                  className={`grid grid-cols-12 gap-2 px-4 py-1.5 text-xs border-b border-green-500/5 hover:bg-green-500/5 transition-colors ${stale ? "text-yellow-400" : "text-green-400"}`}
                >
                  <div className="col-span-1 text-green-400/20 tabular-nums">{row.id}</div>
                  <div className="col-span-3 text-green-400/50 tabular-nums">
                    {new Date(row.ts).toLocaleTimeString()}
                  </div>
                  <div className="col-span-3 font-bold">{row.store_id}</div>
                  <div className="col-span-2">
                    <span className={`px-2 py-0.5 rounded border text-xs ${FEED_BADGES[row.feed_status]}`}>
                      {row.feed_status === "OK" ? "● LIVE" : "⚠ STALE"}
                    </span>
                  </div>
                  <div className="col-span-2 tabular-nums">
                    <span className={row.lag_minutes > 10 ? "text-yellow-400" : "text-green-400/70"}>
                      {row.lag_minutes.toFixed(1)}m
                    </span>
                  </div>
                  <div className="col-span-1 text-green-400/30 truncate tabular-nums">
                    {row.last_event_timestamp
                      ? new Date(row.last_event_timestamp).toLocaleTimeString()
                      : "—"}
                  </div>
                </div>
              );
            })
          )}
          <div ref={bottomRef} />
        </div>

        <div className="px-4 py-2 bg-gray-900 border-t border-green-500/20 flex items-center gap-4 text-xs text-green-400/30 shrink-0">
          <div className={`w-2 h-2 rounded-full ${running ? "bg-green-500 animate-pulse" : "bg-gray-600"}`} />
          <span>{running ? `POLLING every ${intervalMs / 1000}s` : "PAUSED"}</span>
          <span className="ml-auto">{shownRows.length} rows</span>
        </div>
      </div>
    </div>
  );
}
