"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { getHealth, HealthResponse } from "@/lib/api";

const NAV = [
  { href: "/intelligence",            label: "⬡ OVERVIEW",    exact: true },
  { href: "/intelligence/cameras",    label: "📹 CAMERAS"                 },
  { href: "/intelligence/monitoring", label: "🖥️ MONITORING"               },
  { href: "/intelligence/live-metrics",       label: "⚡ LIVE METRICS"             },
  { href: "/intelligence/weapons",    label: "🔫 WEAPON ALERTS"           },
  { href: "/intelligence/webcam",     label: "📷 WEBCAM DETECT"            },
  { href: "/intelligence/logs",       label: "📋 SYSTEM LOGS"             },
  { href: "/intelligence/statistics", label: "📊 STATISTICS"              },
  { href: "/intelligence/event-logs", label: "📦 EVENT LOGS"              },
];

export default function IntelligenceLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [apiOk, setApiOk] = useState(true);

  const fetchHealth = () =>
    getHealth()
      .then((h) => { setHealth(h); setApiOk(true); })
      .catch(() => setApiOk(false));

  useEffect(() => {
    fetchHealth();
    const id = setInterval(fetchHealth, 30_000);
    return () => clearInterval(id);
  }, []);

  const storeIds = health?.stores?.map((s) => s.store_id) ?? [];

  return (
    <div className="min-h-screen bg-black text-green-400 font-mono flex">
      {/* ── Sidebar ─────────────────────────────────────────────────────── */}
      <aside className="w-60 shrink-0 bg-gray-900 border-r-2 border-green-500 flex flex-col">
        {/* Header */}
        <div className="p-4 border-b border-green-500/40">
          <div className="text-xs text-green-400/40 tracking-widest mb-1">PURPLLE RETAIL OS</div>
          <div className="text-lg font-bold tracking-wider">INTELLIGENCE</div>
          <div className="flex items-center gap-2 mt-2">
            <div className={`w-2 h-2 rounded-full ${apiOk ? "bg-green-500 animate-pulse" : "bg-red-500"}`} />
            <span className="text-xs text-green-400/60">{apiOk ? "API CONNECTED" : "API OFFLINE"}</span>
          </div>
        </div>

        {/* Main nav */}
        <nav className="p-3 space-y-1">
          {NAV.map(({ href, label, exact }) => {
            const active = exact ? pathname === href : pathname.startsWith(href);
            return (
              <Link
                key={href}
                href={href}
                className={`block px-3 py-2 rounded text-sm transition-all duration-150 ${
                  active
                    ? "bg-green-500 text-black font-bold"
                    : "text-green-400/70 hover:bg-green-500/10 hover:text-green-400"
                }`}
              >
                {label}
              </Link>
            );
          })}
        </nav>

        {/* Store list */}
        {storeIds.length > 0 && (
          <div className="px-3 pb-3 border-t border-green-500/20 pt-3 mt-1">
            <div className="text-xs text-green-400/40 tracking-widest mb-2 px-1">STORES</div>
            {storeIds.map((id) => {
              const storeActive = pathname.includes(`/stores/${id}`);
              const storeHealth = health?.stores?.find((s) => s.store_id === id);
              const stale = storeHealth?.feed_status === "STALE_FEED";
              return (
                <Link
                  key={id}
                  href={`/intelligence/stores/${id}/metrics`}
                  className={`flex items-center justify-between px-2 py-1.5 rounded text-xs mb-1 transition-all ${
                    storeActive
                      ? "bg-green-500/20 text-green-300 border border-green-500/50"
                      : "text-green-400/60 hover:bg-green-500/10 hover:text-green-400"
                  }`}
                >
                  <span>📍 {id}</span>
                  {stale && <span className="text-yellow-400 text-xs">●</span>}
                </Link>
              );
            })}
          </div>
        )}

        {/* Back to security */}
        <div className="mt-auto border-t border-green-500/20 p-3">
          <Link
            href="/"
            className="flex items-center gap-2 px-3 py-2 text-xs text-green-400/40 hover:text-red-400 transition-colors rounded hover:bg-red-500/10"
          >
            🛡️ SECURITY DASHBOARD
          </Link>
          <div className="mt-3 px-3 py-2 bg-gray-800 rounded border border-green-500/20">
            <div className="text-xs text-green-400/40">SYSTEM EVENTS</div>
            <div className="text-sm font-bold">{health?.total_events?.toLocaleString() ?? "—"}</div>
          </div>
        </div>
      </aside>

      {/* ── Content ─────────────────────────────────────────────────────── */}
      <main className="flex-1 overflow-auto bg-gradient-to-br from-gray-900 via-black to-gray-900">
        {children}
      </main>
    </div>
  );
}
