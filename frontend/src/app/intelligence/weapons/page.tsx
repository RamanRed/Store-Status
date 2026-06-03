"use client";

import { useEffect, useState } from "react";
import { getAlerts, WeaponAlert } from "@/lib/api";

function AlertCard({ alert }: { alert: WeaponAlert }) {
  const ts = new Date(alert.timestamp);
  return (
    <div className="bg-gray-900 rounded-xl border-l-4 border-l-red-500 border-t border-r border-b border-red-500/30 p-5 mb-4 shadow-lg shadow-red-500/10">
      <div className="flex items-start justify-between gap-4 mb-4">
        <div className="flex items-center gap-3">
          <span className="text-2xl animate-pulse">🚨</span>
          <div>
            <div className="font-bold tracking-wide text-sm text-red-400">
              {alert.alert_type.replace(/_/g, " ")}
            </div>
            <div className="text-xs text-green-400/40 mt-0.5">{ts.toLocaleString()}</div>
          </div>
        </div>
        <span className="shrink-0 text-xs font-bold px-2 py-1 rounded border bg-red-500/20 border-red-500/60 text-red-400 animate-pulse">
          CRITICAL
        </span>
      </div>

      <div className="grid grid-cols-2 gap-4 mb-4">
        <div className="bg-black/30 rounded-lg p-3 border border-red-500/20">
          <div className="text-xs text-green-400/40 tracking-widest mb-1">CAMERA ID</div>
          <div className="text-sm text-green-400 font-bold">{alert.camera_id}</div>
        </div>
        <div className="bg-black/30 rounded-lg p-3 border border-red-500/20">
          <div className="text-xs text-green-400/40 tracking-widest mb-1">STORE ID</div>
          <div className="text-sm text-green-400 font-bold">{alert.store_id}</div>
        </div>
        <div className="bg-black/30 rounded-lg p-3 border border-red-500/20">
          <div className="text-xs text-green-400/40 tracking-widest mb-1">CONFIDENCE</div>
          <div className="text-sm text-green-400 font-bold">{(alert.confidence * 100).toFixed(1)}%</div>
        </div>
        <div className="bg-black/30 rounded-lg p-3 border border-red-500/20">
          <div className="text-xs text-green-400/40 tracking-widest mb-1">FRAME</div>
          <div className="text-sm text-green-400 font-bold">{alert.frame_number}</div>
        </div>
      </div>
      
      <div className="mt-2 text-xs text-red-400/80">
        Bounding Box: {alert.bbox.map(n => Math.round(n)).join(", ")}
      </div>
    </div>
  );
}

export default function WeaponsPage() {
  const [alerts, setAlerts] = useState<WeaponAlert[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  const load = () => {
    getAlerts()
      .then(data => { setAlerts(data); setError(null); })
      .catch(e => setError(String(e)))
      .finally(() => setLoading(false));
  };
  
  useEffect(() => {
    load();
    const interval = setInterval(load, 3000);
    return () => clearInterval(interval);
  }, []);

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold tracking-wider text-green-400">🔫 WEAPON ALERTS</h1>
          <p className="text-green-400/40 text-xs mt-1">Real-time threat detection history</p>
        </div>
        <div className="flex gap-3">
          <div className="flex items-center gap-2 text-xs text-red-400">
            <span className="w-2 h-2 rounded-full bg-red-500 animate-pulse"></span>
            LIVE MONITORING
          </div>
        </div>
      </div>

      {error && <div className="mb-4 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">⚠ {error}</div>}

      <div className="grid grid-cols-3 gap-4 mb-8">
        <div className="bg-gray-900 rounded-xl border border-red-500/40 p-4">
          <div className="text-xs text-red-400/70 tracking-widest mb-1">TOTAL ALERTS</div>
          <div className="text-3xl font-bold text-red-400">{alerts.length}</div>
        </div>
      </div>

      {loading && alerts.length === 0 ? (
        <div className="text-center py-20 text-green-400/30 text-sm tracking-widest animate-pulse">CONNECTING TO DETECTION ENGINE...</div>
      ) : alerts.length === 0 ? (
        <div className="flex flex-col items-center justify-center py-24 text-green-400/30">
          <div className="text-5xl mb-4">🛡️</div>
          <div className="text-sm font-bold tracking-widest">STORE SECURE</div>
          <div className="text-xs mt-2">No weapon threats detected.</div>
        </div>
      ) : (
        <div className="max-w-4xl">
          {alerts.map(a => <AlertCard key={a.id} alert={a} />)}
        </div>
      )}
    </div>
  );
}
