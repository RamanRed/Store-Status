"use client";

import { useParams } from "next/navigation";
import { useEffect, useState, useCallback } from "react";
import { getHeatmap, HeatmapResponse, HeatmapZone } from "@/lib/api";

/** Map normalised 0-100 score to a Tailwind green shade class */
function intensityClass(score: number): string {
  if (score >= 85) return "bg-green-400 text-black";
  if (score >= 65) return "bg-green-500/80 text-black";
  if (score >= 45) return "bg-green-600/70 text-green-100";
  if (score >= 25) return "bg-green-700/60 text-green-300";
  if (score >= 10) return "bg-green-800/60 text-green-400";
  return "bg-gray-800 text-green-400/50";
}

function intensityLabel(score: number): string {
  if (score >= 85) return "PEAK";
  if (score >= 65) return "HIGH";
  if (score >= 45) return "MED";
  if (score >= 25) return "LOW";
  if (score >= 10) return "COOL";
  return "IDLE";
}

function ZoneCell({ zone, selected, onClick }: { zone: HeatmapZone; selected: boolean; onClick: () => void }) {
  const cls = intensityClass(zone.visit_frequency);
  return (
    <button
      onClick={onClick}
      className={`relative rounded-lg p-3 border-2 transition-all hover:scale-[1.02] cursor-pointer text-left w-full ${cls} ${
        selected ? "border-white shadow-lg shadow-white/20 scale-[1.03]" : "border-transparent"
      }`}
    >
      <div className="text-xs font-bold tracking-wide mb-1 truncate">{zone.zone_id}</div>
      <div className="text-lg font-bold">{zone.visit_frequency}</div>
      <div className="text-xs opacity-70">{intensityLabel(zone.visit_frequency)}</div>
    </button>
  );
}

function Legend() {
  const steps = [
    { label: "IDLE",  cls: "bg-gray-800" },
    { label: "COOL",  cls: "bg-green-800/60" },
    { label: "LOW",   cls: "bg-green-700/60" },
    { label: "MED",   cls: "bg-green-600/70" },
    { label: "HIGH",  cls: "bg-green-500/80" },
    { label: "PEAK",  cls: "bg-green-400" },
  ];
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="text-green-400/40 mr-1">TRAFFIC →</span>
      {steps.map(({ label, cls }) => (
        <div key={label} className="flex items-center gap-1">
          <div className={`w-5 h-5 rounded ${cls}`} />
          <span className="text-green-400/50">{label}</span>
        </div>
      ))}
    </div>
  );
}

export default function HeatmapPage() {
  const { id } = useParams() as { id: string };
  const [data, setData]         = useState<HeatmapResponse | null>(null);
  const [loading, setLoading]   = useState(true);
  const [error, setError]       = useState<string | null>(null);
  const [selected, setSelected] = useState<HeatmapZone | null>(null);
  const [tick, setTick]         = useState(30);

  const load = useCallback(() => {
    getHeatmap(id)
      .then((h) => { setData(h); setError(null); setTick(30); })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, [id]);

  useEffect(() => {
    load();
    const r = setInterval(load, 30_000);
    const c = setInterval(() => setTick((t) => Math.max(0, t - 1)), 1_000);
    return () => { clearInterval(r); clearInterval(c); };
  }, [load]);

  const sortedZones = [...(data?.heatmap ?? [])].sort((a, b) => b.visit_frequency - a.visit_frequency);

  return (
    <div>
      {/* Toolbar */}
      <div className="flex items-center justify-between mb-6">
        <div className="text-xs text-green-400/40 tracking-widest">ZONE TRAFFIC HEATMAP</div>
        <div className="flex items-center gap-3 text-xs">
          {data && (
            <span className={`px-2 py-1 rounded border ${
              data.data_confidence === "HIGH"
                ? "border-green-500/50 text-green-400 bg-green-500/10"
                : "border-yellow-500/50 text-yellow-400 bg-yellow-500/10"
            }`}>
              {data.data_confidence === "HIGH" ? "● CONFIDENCE HIGH" : "⚠ LOW DATA — < 20 SESSIONS"}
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
          <div className="text-center"><div className="text-4xl animate-pulse mb-3">🗺</div><div className="text-sm tracking-widest">RENDERING HEATMAP...</div></div>
        </div>
      ) : data ? (
        <>
          {/* Legend */}
          <div className="mb-4"><Legend /></div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* Heat grid */}
            <div className="lg:col-span-2">
              <div className="bg-gray-900 rounded-xl border border-green-500/30 p-5">
                <div className="text-xs text-green-400/50 tracking-widest mb-4">VISIT FREQUENCY (0–100 normalised)</div>
                {sortedZones.length === 0 ? (
                  <div className="text-green-400/30 text-sm text-center py-12">
                    No zone data yet. Run the detection pipeline.
                  </div>
                ) : (
                  <div className="grid grid-cols-2 md:grid-cols-3 gap-3">
                    {sortedZones.map((zone) => (
                      <ZoneCell
                        key={zone.zone_id}
                        zone={zone}
                        selected={selected?.zone_id === zone.zone_id}
                        onClick={() => setSelected((s) => s?.zone_id === zone.zone_id ? null : zone)}
                      />
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Detail panel */}
            <div className="flex flex-col gap-4">
              {/* Selected zone detail */}
              <div className="bg-gray-900 rounded-xl border border-green-500/30 p-5 min-h-[200px]">
                <div className="text-xs text-green-400/50 tracking-widest mb-4">ZONE DETAIL</div>
                {selected ? (
                  <div>
                    <div className="text-lg font-bold text-green-400 mb-4">{selected.zone_id}</div>
                    <div className="space-y-3">
                      <div className="bg-gray-800 rounded-lg p-3">
                        <div className="text-xs text-green-400/50 mb-1">VISIT FREQUENCY (normalised)</div>
                        <div className="text-2xl font-bold text-green-400">{selected.visit_frequency}</div>
                        <div className="text-xs text-green-400/40">{intensityLabel(selected.visit_frequency)} traffic</div>
                      </div>
                      <div className="bg-gray-800 rounded-lg p-3">
                        <div className="text-xs text-green-400/50 mb-1">AVG DWELL TIME</div>
                        <div className="text-2xl font-bold text-green-400">
                          {selected.avg_dwell >= 60
                            ? `${Math.round(selected.avg_dwell / 60)}m ${Math.round(selected.avg_dwell % 60)}s`
                            : `${Math.round(selected.avg_dwell)}s`}
                        </div>
                      </div>
                    </div>
                    <div className="mt-4 text-xs text-green-400/30">Click another zone to compare</div>
                  </div>
                ) : (
                  <div className="flex items-center justify-center h-32 text-green-400/30 text-sm">
                    Click a zone cell to inspect
                  </div>
                )}
              </div>

              {/* Top zones ranking */}
              <div className="bg-gray-900 rounded-xl border border-green-500/30 p-5">
                <div className="text-xs text-green-400/50 tracking-widest mb-4">TOP ZONES BY TRAFFIC</div>
                {sortedZones.slice(0, 5).map((z, i) => (
                  <div key={z.zone_id} className="flex items-center justify-between mb-2 text-xs">
                    <div className="flex items-center gap-2">
                      <span className="text-green-400/40 w-4">{i + 1}.</span>
                      <span className="text-green-400/80 truncate max-w-[140px]">{z.zone_id}</span>
                    </div>
                    <span className={`font-bold ${intensityClass(z.visit_frequency).split(" ")[0].replace("bg-", "text-").replace("/80", "").replace("/70", "").replace("/60", "")}`}>
                      {z.visit_frequency}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
