"use client";

import { useEffect, useState, useCallback } from "react";
import { getLogs, SystemLogOut } from "@/lib/api";

const LEVEL_CONFIG: Record<string, { badge: string; row: string; text: string }> = {
  INFO:     { badge: "bg-blue-500/20 border-blue-500/50 text-blue-400",    row: "",                             text: "text-green-400/80" },
  WARN:     { badge: "bg-yellow-500/20 border-yellow-500/50 text-yellow-400", row: "bg-yellow-500/5",              text: "text-yellow-400/90" },
  ERROR:    { badge: "bg-red-500/20 border-red-500/50 text-red-400",       row: "bg-red-500/5",                 text: "text-red-400/90"   },
  CRITICAL: { badge: "bg-red-600/30 border-red-600/60 text-red-300",       row: "bg-red-500/10 border-l-2 border-red-500", text: "text-red-300"     },
  DEBUG:    { badge: "bg-gray-700/50 border-gray-600/50 text-gray-400",    row: "",                             text: "text-green-400/40" },
};

function LogRow({ log }: { log: SystemLogOut }) {
  const c = LEVEL_CONFIG[log.level] ?? LEVEL_CONFIG.DEBUG;
  return (
    <div className={`px-4 py-2.5 border-b border-green-500/5 hover:bg-green-500/5 transition-colors ${c.row}`}>
      <div className="flex items-start gap-3">
        {/* Level badge */}
        <span className={`shrink-0 text-xs px-1.5 py-0.5 rounded border font-bold ${c.badge} w-16 text-center`}>
          {log.level}
        </span>

        {/* Time */}
        <span className="shrink-0 text-xs text-green-400/30 w-20">
          {new Date(log.logged_at).toLocaleTimeString()}
        </span>

        {/* Service/component */}
        <span className="shrink-0 text-xs text-green-400/40 w-24 truncate">
          {log.service}{log.component ? `/${log.component}` : ""}
        </span>

        {/* Store */}
        {log.store_id ? (
          <span className="shrink-0 text-xs text-green-400/50 w-28 truncate">{log.store_id}</span>
        ) : (
          <span className="shrink-0 text-xs text-green-400/20 w-28">—</span>
        )}

        {/* Message */}
        <span className={`flex-1 text-xs leading-relaxed ${c.text}`}>{log.message}</span>
      </div>
    </div>
  );
}

export default function LogsPage() {
  const [logs, setLogs]           = useState<SystemLogOut[]>([]);
  const [loading, setLoading]     = useState(true);
  const [error, setError]         = useState<string | null>(null);
  const [levelFilter, setLevel]   = useState("ALL");
  const [storeFilter, setStore]   = useState("");
  const [limit, setLimit]         = useState(100);
  const [search, setSearch]       = useState("");
  const [autoRefresh, setAuto]    = useState(true);
  const [tick, setTick]           = useState(15);

  const load = useCallback(() => {
    getLogs({
      level:    levelFilter === "ALL" ? undefined : levelFilter,
      store_id: storeFilter || undefined,
      limit,
    })
      .then((l) => { setLogs(l); setError(null); setTick(15); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [levelFilter, storeFilter, limit]);

  useEffect(() => {
    load();
    if (!autoRefresh) return;
    const r = setInterval(load, 15_000);
    const c = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(r); clearInterval(c); };
  }, [load, autoRefresh]);

  const storeIds   = [...new Set(logs.map((l) => l.store_id).filter(Boolean))] as string[];
  const levels     = ["ALL", "INFO", "WARN", "ERROR", "CRITICAL", "DEBUG"];

  const shown = logs.filter((l) => {
    if (!search) return true;
    const q = search.toLowerCase();
    return l.message.toLowerCase().includes(q) || (l.store_id ?? "").toLowerCase().includes(q);
  });

  const counts: Record<string, number> = {};
  logs.forEach((l) => { counts[l.level] = (counts[l.level] ?? 0) + 1; });

  return (
    <div className="p-6 flex flex-col h-[calc(100vh-72px)]">
      {/* Header */}
      <div className="flex items-center justify-between mb-4">
        <div>
          <h1 className="text-xl font-bold tracking-wider text-green-400">📋 SYSTEM LOGS</h1>
          <p className="text-green-400/40 text-xs mt-1">API request logs & pipeline events</p>
        </div>
        <div className="flex items-center gap-3 text-xs">
          <button
            onClick={() => setAuto((a) => !a)}
            className={`px-3 py-2 rounded border transition-all ${autoRefresh ? "bg-green-500/10 border-green-500/50 text-green-400" : "border-green-500/30 text-green-400/60"}`}
          >
            {autoRefresh ? `⏳ AUTO ↻ ${tick}s` : "↻ MANUAL"}
          </button>
          <button onClick={load} className="px-3 py-2 border border-green-500/40 rounded text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all">
            ↻ REFRESH
          </button>
        </div>
      </div>

      {error && <div className="mb-4 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">⚠ {error}</div>}

      {/* Summary counts */}
      <div className="flex gap-3 mb-4 flex-wrap">
        {Object.entries(counts).map(([level, n]) => {
          const c = LEVEL_CONFIG[level] ?? LEVEL_CONFIG.DEBUG;
          return (
            <span key={level} className={`text-xs px-3 py-1 rounded border ${c.badge}`}>
              {level} · {n}
            </span>
          );
        })}
      </div>

      {/* Filter bar */}
      <div className="flex flex-wrap gap-3 mb-4 items-center text-xs">
        {/* Level filter */}
        <div className="flex gap-1">
          {levels.map((lv) => (
            <button key={lv} onClick={() => { setLevel(lv); }}
              className={`px-2 py-1 rounded border transition-all ${levelFilter === lv ? "bg-green-500 text-black border-green-400 font-bold" : "border-green-500/30 text-green-400/60 hover:text-green-400"}`}>
              {lv}
            </button>
          ))}
        </div>

        {/* Store filter */}
        <select
          value={storeFilter}
          onChange={(e) => setStore(e.target.value)}
          className="bg-gray-900 border border-green-500/30 rounded px-2 py-1 text-green-400/70 focus:outline-none focus:border-green-500"
        >
          <option value="">ALL STORES</option>
          {storeIds.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>

        {/* Limit */}
        <select
          value={limit}
          onChange={(e) => setLimit(Number(e.target.value))}
          className="bg-gray-900 border border-green-500/30 rounded px-2 py-1 text-green-400/70 focus:outline-none focus:border-green-500"
        >
          {[50, 100, 200, 500].map((n) => <option key={n} value={n}>{n} rows</option>)}
        </select>

        {/* Search */}
        <input
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search messages..."
          className="flex-1 min-w-[200px] bg-gray-900 border border-green-500/30 rounded px-3 py-1 text-green-400/70 placeholder-green-400/20 focus:outline-none focus:border-green-500 text-xs"
        />
      </div>

      {/* Log table */}
      <div className="flex-1 bg-black rounded-xl border border-green-500/30 overflow-hidden flex flex-col">
        {/* Table header */}
        <div className="grid grid-cols-12 gap-2 px-4 py-2 bg-gray-900 border-b border-green-500/20 text-xs text-green-400/30 tracking-widest">
          <div className="col-span-1">LEVEL</div>
          <div className="col-span-1">TIME</div>
          <div className="col-span-2">SERVICE</div>
          <div className="col-span-2">STORE</div>
          <div className="col-span-6">MESSAGE</div>
        </div>

        {/* Rows */}
        <div className="flex-1 overflow-y-auto">
          {loading && logs.length === 0 ? (
            <div className="flex items-center justify-center h-40 text-green-400/20 text-sm animate-pulse">
              FETCHING LOGS...
            </div>
          ) : shown.length === 0 ? (
            <div className="flex items-center justify-center h-40 text-green-400/20 text-sm">
              No logs match current filters.
            </div>
          ) : (
            shown.map((log) => <LogRow key={log.log_id} log={log} />)
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2 bg-gray-900 border-t border-green-500/20 flex items-center gap-4 text-xs text-green-400/30">
          <span>{shown.length} / {logs.length} entries shown</span>
          <span className="ml-auto">Last updated: {new Date().toLocaleTimeString()}</span>
        </div>
      </div>
    </div>
  );
}
