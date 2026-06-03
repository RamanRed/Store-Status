"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { getFunnel, FunnelResponse, FunnelStage } from "@/lib/api";

const STAGE_ICONS: Record<string, string> = {
  entry:   "🚪",
  zone:    "🛍",
  billing: "🧾",
  purchase:"💳",
};

const STAGE_COLORS: Record<number, string> = {
  0: "border-green-500 bg-green-500/20",
  1: "border-blue-500 bg-blue-500/20",
  2: "border-yellow-500 bg-yellow-500/20",
  3: "border-green-400 bg-green-400/20",
};

const BAR_COLORS: Record<number, string> = {
  0: "bg-green-500",
  1: "bg-blue-500",
  2: "bg-yellow-500",
  3: "bg-green-400",
};

const TEXT_COLORS: Record<number, string> = {
  0: "text-green-400",
  1: "text-blue-400",
  2: "text-yellow-400",
  3: "text-green-300",
};

function FunnelStageRow({ stage, idx, maxCount }: { stage: FunnelStage; idx: number; maxCount: number }) {
  const pct    = maxCount > 0 ? Math.round((stage.count / maxCount) * 100) : 0;
  const icon   = STAGE_ICONS[stage.stage] ?? "▸";
  const barCol = BAR_COLORS[idx] ?? "bg-green-500";
  const txtCol = TEXT_COLORS[idx] ?? "text-green-400";
  const border = STAGE_COLORS[idx] ?? "border-green-500 bg-green-500/10";

  return (
    <div className="mb-6">
      {/* Stage header */}
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-3">
          <span className="text-xl">{icon}</span>
          <div>
            <div className={`font-bold text-sm ${txtCol}`}>{stage.label}</div>
            <div className="text-xs text-green-400/40">{stage.stage.toUpperCase()}</div>
          </div>
        </div>
        <div className="text-right">
          <div className={`text-2xl font-bold ${txtCol}`}>{stage.count.toLocaleString()}</div>
          <div className="text-xs text-green-400/40">visitors</div>
        </div>
      </div>

      {/* Bar */}
      <div className="h-6 bg-gray-800 rounded-full overflow-hidden border border-green-500/20">
        <div
          className={`h-full ${barCol} rounded-full transition-all duration-700 flex items-center justify-end pr-2`}
          style={{ width: `${pct}%` }}
        >
          {pct > 15 && <span className="text-xs font-bold text-black">{pct}%</span>}
        </div>
      </div>

      {/* Drop-off indicator */}
      {stage.drop_off_pct > 0 && (
        <div className="flex items-center gap-2 mt-2 text-xs text-green-400/40">
          <span className="text-red-400/70">↓ {stage.drop_off_pct.toFixed(1)}% dropped off from previous stage</span>
        </div>
      )}
    </div>
  );
}

export default function FunnelPage() {
  const { id } = useParams() as { id: string };
  const [data, setData]     = useState<FunnelResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError]   = useState<string | null>(null);
  const [tick, setTick]     = useState(30);

  const load = useCallback(() => {
    getFunnel(id)
      .then((f) => { setData(f); setError(null); setTick(30); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
    const r = setInterval(load, 30_000);
    const c = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(r); clearInterval(c); };
  }, [load]);

  const maxCount = Math.max(...(data?.stages ?? []).map((s) => s.count), 1);
  const convPct  = data && data.total_entries > 0
    ? ((data.total_purchases / data.total_entries) * 100).toFixed(1)
    : "0.0";

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-6">
        <div className="text-xs text-green-400/40 tracking-widest">CONVERSION FUNNEL — SESSION LEVEL</div>
        <div className="flex items-center gap-3 text-xs">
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
          <div className="text-center"><div className="text-4xl animate-pulse mb-3">🔽</div><div className="text-sm tracking-widest">COMPUTING FUNNEL...</div></div>
        </div>
      ) : data ? (
        <>
          {/* Summary row */}
          <div className="grid grid-cols-3 gap-4 mb-8">
            <div className="bg-gray-900 rounded-xl border border-green-500/30 p-4">
              <div className="text-xs text-green-400/50 tracking-widest mb-2">TOTAL ENTRIES</div>
              <div className="text-2xl font-bold text-green-400">{data.total_entries.toLocaleString()}</div>
            </div>
            <div className="bg-gray-900 rounded-xl border border-green-500/30 p-4">
              <div className="text-xs text-green-400/50 tracking-widest mb-2">TOTAL PURCHASES</div>
              <div className="text-2xl font-bold text-green-400">{data.total_purchases.toLocaleString()}</div>
            </div>
            <div className="bg-gray-900 rounded-xl border border-green-500/30 p-4">
              <div className="text-xs text-green-400/50 tracking-widest mb-2">CONVERSION RATE</div>
              <div className={`text-2xl font-bold ${Number(convPct) > 10 ? "text-green-400" : "text-yellow-400"}`}>
                {convPct}%
              </div>
            </div>
          </div>

          {/* Funnel stages */}
          <div className="bg-gray-900 rounded-xl border border-green-500/30 p-6">
            <div className="text-xs text-green-400/50 tracking-widest mb-6">FUNNEL STAGES</div>
            {data.stages.length === 0 ? (
              <div className="text-green-400/30 text-sm text-center py-8">No funnel data yet. Run the detection pipeline.</div>
            ) : (
              data.stages.map((stage, idx) => (
                <FunnelStageRow key={stage.stage} stage={stage} idx={idx} maxCount={maxCount} />
              ))
            )}
          </div>

          {/* Drop-off guide */}
          <div className="mt-6 bg-gray-900 rounded-xl border border-green-500/20 p-4">
            <div className="text-xs text-green-400/40 tracking-widest mb-3">READING THE FUNNEL</div>
            <div className="grid grid-cols-2 gap-3 text-xs text-green-400/50">
              <div>🚪 Entry → Zone — are visitors exploring the store?</div>
              <div>🛍 Zone → Billing — are they finding what they need?</div>
              <div>🧾 Billing → Purchase — is the queue driving abandonment?</div>
              <div>⚠ High drop-off at entry = store presentation issue</div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
