"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

export default function Hub() {
  const [time, setTime] = useState("");
  const [apiOk, setApiOk] = useState<boolean | null>(null);

  useEffect(() => {
    const tick = () => setTime(new Date().toLocaleTimeString());
    tick();
    const t = setInterval(tick, 1000);
    return () => clearInterval(t);
  }, []);

  useEffect(() => {
    fetch("/api/v1/health")
      .then((r) => setApiOk(r.ok))
      .catch(() => setApiOk(false));
  }, []);

  return (
    <div className="min-h-screen bg-black text-green-400 font-mono flex flex-col">
      {/* Header */}
      <header className="border-b-2 border-green-500 bg-black p-5 flex items-center justify-between">
        <div className="flex items-center gap-4">
          <span className="text-3xl">🛡️</span>
          <div>
            <h1 className="text-2xl font-bold tracking-widest text-green-400">
              PURPLLE STORE OS
            </h1>
            <p className="text-xs text-green-400/50 mt-0.5">
              Security & Retail Intelligence Platform
            </p>
          </div>
        </div>
        <div className="flex items-center gap-6 text-xs">
          <div className="flex items-center gap-2">
            <div
              className={`w-2 h-2 rounded-full ${
                apiOk === null
                  ? "bg-gray-500"
                  : apiOk
                  ? "bg-green-500 animate-pulse"
                  : "bg-red-500"
              }`}
            />
            <span className="text-green-400/60">
              {apiOk === null
                ? "CHECKING API..."
                : apiOk
                ? "API ONLINE"
                : "API OFFLINE — run docker compose up"}
            </span>
          </div>
          <div className="text-green-400/40">{time}</div>
        </div>
      </header>

      {/* Main */}
      <main className="flex-1 flex flex-col items-center justify-center p-10">
        <div className="text-xs text-green-400/30 tracking-widest mb-3 text-center">
          SELECT MODULE
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 w-full max-w-3xl">
          {/* Intelligence */}
          <Link
            href="/intelligence"
            className="group block bg-gray-900 border-2 border-green-500/40 hover:border-green-500 rounded-2xl p-8 transition-all hover:shadow-lg hover:shadow-green-500/10 hover:scale-[1.01]"
          >
            <div className="text-4xl mb-4">⬡</div>
            <h2 className="text-lg font-bold tracking-wider text-green-400 mb-2">
              RETAIL INTELLIGENCE
            </h2>
            <p className="text-xs text-green-400/50 leading-relaxed mb-5">
              Live visitor analytics, conversion funnel, zone heatmaps, anomaly
              detection, and store health — powered by the CV pipeline.
            </p>
            <div className="flex flex-wrap gap-2">
              {["METRICS", "FUNNEL", "HEATMAP", "ANOMALIES", "LIVE METRICS"].map(
                (tag) => (
                  <span
                    key={tag}
                    className="text-xs px-2 py-0.5 rounded border border-green-500/30 text-green-400/60"
                  >
                    {tag}
                  </span>
                )
              )}
            </div>
            <div className="mt-5 text-xs font-bold text-green-400 group-hover:text-green-300 transition-colors">
              OPEN →
            </div>
          </Link>

          {/* Security */}
          <Link
            href="/intelligence/weapons"
            className="group block bg-gray-900 border-2 border-green-500/40 hover:border-green-500 rounded-2xl p-8 transition-all hover:shadow-lg hover:shadow-green-500/10 hover:scale-[1.01]"
          >
            <div className="text-4xl mb-4">🔫</div>
            <h2 className="text-lg font-bold tracking-wider text-green-400 mb-2">
              WEAPON DETECTION
            </h2>
            <p className="text-xs text-green-400/50 leading-relaxed mb-5">
              Real-time CCTV threat detection with dual-model YOLO, alert
              notifications, and camera feed management.
            </p>
            <div className="flex flex-wrap gap-2">
              {["LIVE CCTV", "ALERTS", "EMAIL", "WEBHOOK"].map((tag) => (
                <span
                  key={tag}
                  className="text-xs px-2 py-0.5 rounded border border-green-500/30 text-green-400/60"
                >
                  {tag}
                </span>
              ))}
            </div>
            <div className="mt-5 text-xs font-bold text-green-400 group-hover:text-green-300 transition-colors">
              OPEN →
            </div>
          </Link>
        </div>

        {/* API status hint */}
        {apiOk === false && (
          <div className="mt-8 bg-red-500/10 border border-red-500/40 rounded-xl p-4 text-xs text-red-400 max-w-xl text-center">
            <strong>Backend not detected.</strong> Open a terminal and run:
            <code className="block mt-2 bg-black rounded p-2 text-green-400">
              docker compose up
            </code>
            Then refresh this page.
          </div>
        )}

        {apiOk === true && (
          <div className="mt-8 text-xs text-green-400/30 text-center">
            ✓ Backend healthy — open Intelligence to see live store data
          </div>
        )}
      </main>

      {/* Footer */}
      <footer className="border-t border-green-500/20 p-4 text-center text-xs text-green-400/20">
        Purplle Tech Challenge 2026 — Store Intelligence OS
      </footer>
    </div>
  );
}
