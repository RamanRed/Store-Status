"use client";

import { useParams, usePathname } from "next/navigation";
import Link from "next/link";

const TABS = [
  { key: "metrics",   label: "📊 METRICS"   },
  { key: "funnel",    label: "🔽 FUNNEL"    },
  { key: "heatmap",   label: "🗺 HEATMAP"   },
  { key: "anomalies", label: "⚠ ANOMALIES"  },
  { key: "analytics", label: "📈 ANALYTICS"  },
] as const;

export default function StoreLayout({ children }: { children: React.ReactNode }) {
  const params   = useParams();
  const pathname = usePathname();
  const storeId  = params?.id as string ?? "UNKNOWN";

  return (
    <div className="flex flex-col min-h-full">
      {/* Store header */}
      <div className="border-b-2 border-green-500/40 bg-gray-900/60 px-6 py-4">
        <div className="flex items-center justify-between mb-3">
          <div>
            <div className="text-xs text-green-400/40 tracking-widest mb-1">STORE DASHBOARD</div>
            <h1 className="text-xl font-bold tracking-wide text-green-400">📍 {storeId}</h1>
          </div>
          <Link
            href="/intelligence"
            className="text-xs text-green-400/40 hover:text-green-400 transition-colors"
          >
            ← ALL STORES
          </Link>
        </div>

        {/* Tab bar — scrollable on small screens */}
        <div className="flex gap-1 overflow-x-auto pb-px">
          {TABS.map(({ key, label }) => {
            const href   = `/intelligence/stores/${storeId}/${key}`;
            const active = pathname === href || pathname.startsWith(`${href}/`);
            return (
              <Link
                key={key}
                href={href}
                className={`shrink-0 px-4 py-2 rounded-t text-xs font-bold tracking-wide transition-all border-b-2 ${
                  active
                    ? "bg-green-500 text-black border-green-400"
                    : "text-green-400/60 hover:text-green-400 hover:bg-green-500/10 border-transparent"
                }`}
              >
                {label}
              </Link>
            );
          })}
        </div>
      </div>

      {/* Page content */}
      <div className="flex-1 p-6">
        {children}
      </div>
    </div>
  );
}
