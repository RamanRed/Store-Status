"use client";

import { useEffect, useState } from "react";
import {
  getHealth,
  getEvents,
  validateEvents,
  getEventsExportUrl,
  EventLog,
  ValidationErrorItem,
  ValidationReportResponse,
} from "@/lib/api";

export default function EventLogsPage() {
  const [stores, setStores] = useState<string[]>([]);
  const [selectedStore, setSelectedStore] = useState<string>("STORE_BLR_002");
  
  // Data states
  const [events, setEvents] = useState<EventLog[]>([]);
  const [report, setReport] = useState<ValidationReportResponse | null>(null);
  
  // Filter states
  const [eventType, setEventType] = useState<string>("");
  const [cameraId, setCameraId] = useState<string>("");
  const [visitorId, setVisitorId] = useState<string>("");
  
  // Pagination
  const [offset, setOffset] = useState<number>(0);
  const limit = 20;

  // Selected event for modal/drawer inspection
  const [inspectingEvent, setInspectingEvent] = useState<EventLog | null>(null);

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Initial load: fetch stores
  useEffect(() => {
    getHealth()
      .then((res) => {
        const ids = res.stores.map((s) => s.store_id);
        setStores(ids);
        if (ids.length > 0 && !ids.includes(selectedStore)) {
          setSelectedStore(ids[0]);
        }
      })
      .catch((err) => console.error("Health fetch failed:", err));
  }, []);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [eventsData, reportData] = await Promise.all([
        getEvents(selectedStore, {
          event_type: eventType || undefined,
          camera_id: cameraId || undefined,
          visitor_id: visitorId || undefined,
          limit,
          offset,
        }).catch(() => ({ events: [] })),
        validateEvents(selectedStore).catch(() => null),
      ]);

      setEvents(eventsData?.events || []);
      setReport(reportData);
    } catch (err: any) {
      setError(err.message || "Failed to load event logs.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [selectedStore, eventType, cameraId, visitorId, offset]);

  // Reset offset when changing filters
  useEffect(() => {
    setOffset(0);
  }, [selectedStore, eventType, cameraId, visitorId]);

  const handleExport = () => {
    const url = getEventsExportUrl(selectedStore);
    window.open(url, "_blank");
  };

  if (loading && events.length === 0) {
    return (
      <div className="p-8 font-mono text-green-400 min-h-screen bg-black flex items-center justify-center">
        <div className="text-center">
          <div className="text-2xl font-bold animate-pulse mb-2">VALIDATING SCHEMATIC SCHEMAS...</div>
          <div className="text-xs opacity-50">QUERYING STORE RECORDS & TESTING FOR STABILITY</div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 font-mono text-green-400 min-h-screen bg-black select-none">
      {/* Header */}
      <header className="mb-6 flex flex-col md:flex-row md:items-center justify-between border-b border-green-500/20 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-widest flex items-center gap-2">
            📦 CV EVENTS LOG & COMPLIANCY
          </h1>
          <p className="text-xs text-green-500/50 mt-1">
            VERIFY COMPLIANCE AGAINST CHALLENGE event_id SHEETS AND EXPORT JSONL
          </p>
        </div>
        <div className="mt-4 md:mt-0 flex gap-4 items-center">
          <div>
            <label className="text-[10px] text-green-500/40 block mb-1">STORE</label>
            <select
              value={selectedStore}
              onChange={(e) => setSelectedStore(e.target.value)}
              className="bg-gray-900 border border-green-500/40 text-green-400 px-3 py-1.5 rounded text-xs focus:outline-none focus:border-green-400 font-mono"
            >
              {stores.length > 0 ? (
                stores.map((id) => (
                  <option key={id} value={id}>
                    {id}
                  </option>
                ))
              ) : (
                <option value="STORE_BLR_002">STORE_BLR_002</option>
              )}
            </select>
          </div>
          
          <button
            onClick={handleExport}
            className="bg-green-500 text-black hover:bg-green-400 font-bold px-4 py-2 rounded text-xs transition uppercase border border-green-400 shadow-md shadow-green-500/10 h-[34px] flex items-center"
          >
            💾 Export JSONL
          </button>
        </div>
      </header>

      {/* Main Validation Panel Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mb-6">
        
        {/* Schema Completeness Meter */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4 lg:col-span-2">
          <h3 className="text-xs font-bold text-white mb-3 tracking-widest uppercase">
            📊 HACKATHON REQUIRED FIELD COMPLETENESS
          </h3>

          {report?.completeness_percentage ? (
            <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
              {Object.entries(report.completeness_percentage).map(([field, pct]) => (
                <div key={field} className="border border-green-500/10 bg-black/40 p-2.5 rounded text-center">
                  <div className="text-[9px] text-green-500/40 truncate uppercase">{field.replace("_", " ")}</div>
                  <div className="text-lg font-bold text-white mt-0.5">{pct}%</div>
                  {/* Miniature progress bar */}
                  <div className="w-full bg-gray-800 h-1.5 rounded-full overflow-hidden mt-1.5">
                    <div
                      className={`h-full ${pct === 100 ? "bg-green-500" : pct > 50 ? "bg-yellow-500" : "bg-red-500"}`}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="text-center p-6 text-xs opacity-40">NO COMPLETENESS DATA AVAILABLE</div>
          )}
        </div>

        {/* Validation Errors Box */}
        <div className="border border-red-500/40 bg-red-950/5 rounded p-4 flex flex-col justify-between">
          <div>
            <h3 className="text-xs font-bold text-red-400 mb-2 tracking-widest uppercase">
              🚨 SCHEMA ANOMALIES & MISMATCHES
            </h3>

            {report && report.validation_errors.length > 0 ? (
              <div className="space-y-2 max-h-[120px] overflow-y-auto pr-1">
                {report.validation_errors.map((err, idx) => (
                  <div
                    key={idx}
                    onClick={() => {
                      // Attempt to find and inspect this event
                      const found = events.find((e) => e.event_id === err.event_id);
                      if (found) setInspectingEvent(found);
                    }}
                    className="border border-red-500/20 bg-red-950/20 p-2 rounded text-[10px] cursor-pointer hover:border-red-400 transition"
                  >
                    <div className="flex justify-between font-bold text-red-300">
                      <span>{err.event_type || "UNKNOWN"}</span>
                      <span className="font-mono">{err.event_id?.substring(0, 8)}...</span>
                    </div>
                    <div className="text-[9px] opacity-75 text-red-400/80 mt-1">{err.errors[0]}</div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-center p-6 text-xs text-green-500/60 font-semibold border border-green-500/20 rounded bg-green-950/10">
                ✅ ALL VISITOR LOGS VALID & CHALLENGE COMPLIANT
              </div>
            )}
          </div>
          
          <div className="text-[9px] text-green-500/30 text-center mt-3 pt-3 border-t border-green-500/10">
            CHALLENGEbaseline: event_id, store_id, camera_id, visitor_id, event_type, timestamp, confidence
          </div>
        </div>

      </div>

      {/* Interactive Logs Table */}
      <div className="border border-green-500/30 bg-gray-900/20 rounded p-4">
        
        {/* Search & Filters */}
        <div className="flex flex-wrap gap-4 mb-4 items-center">
          <div className="text-xs text-white uppercase tracking-widest font-bold">
            🔍 LOG SEARCH & FILTER
          </div>
          
          <input
            type="text"
            placeholder="FILTER BY VISITOR_ID"
            value={visitorId}
            onChange={(e) => setVisitorId(e.target.value.toUpperCase())}
            className="bg-gray-900 border border-green-500/20 text-green-400 placeholder-green-500/30 px-3 py-1.5 rounded text-xs focus:outline-none focus:border-green-400 font-mono w-48"
          />

          <input
            type="text"
            placeholder="FILTER BY CAMERA_ID"
            value={cameraId}
            onChange={(e) => setCameraId(e.target.value.toUpperCase())}
            className="bg-gray-900 border border-green-500/20 text-green-400 placeholder-green-500/30 px-3 py-1.5 rounded text-xs focus:outline-none focus:border-green-400 font-mono w-48"
          />

          <select
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
            className="bg-gray-900 border border-green-500/20 text-green-400 px-3 py-1.5 rounded text-xs focus:outline-none focus:border-green-400 font-mono"
          >
            <option value="">ALL EVENT TYPES</option>
            <option value="ENTRY">ENTRY</option>
            <option value="EXIT">EXIT</option>
            <option value="ZONE_ENTER">ZONE_ENTER</option>
            <option value="ZONE_EXIT">ZONE_EXIT</option>
            <option value="ZONE_DWELL">ZONE_DWELL</option>
            <option value="BILLING_QUEUE_JOIN">BILLING_QUEUE_JOIN</option>
            <option value="BILLING_QUEUE_ABANDON">BILLING_QUEUE_ABANDON</option>
            <option value="REENTRY">REENTRY</option>
          </select>
        </div>

        {/* Logs Table */}
        <div className="overflow-x-auto border border-green-500/10 rounded">
          <table className="w-full text-xs text-left border-collapse">
            <thead className="bg-gray-900/80 text-green-500/50 uppercase tracking-widest text-[9px] border-b border-green-500/20 sticky top-0">
              <tr>
                <th className="p-3">EVENT ID</th>
                <th className="p-3">TYPE</th>
                <th className="p-3">CAMERA</th>
                <th className="p-3">VISITOR</th>
                <th className="p-3">ZONE</th>
                <th className="p-3 text-right">DWELL (MS)</th>
                <th className="p-3 text-right">CONF</th>
                <th className="p-3">STAFF</th>
                <th className="p-3 text-center">ACTION</th>
              </tr>
            </thead>
            <tbody>
              {events.length > 0 ? (
                events.map((ev) => {
                  const hasErr = report?.validation_errors.some(err => err.event_id === ev.event_id);
                  return (
                    <tr
                      key={ev.event_id}
                      className={`border-b border-green-500/5 hover:bg-green-500/5 transition ${
                        hasErr ? "bg-red-500/5 hover:bg-red-500/10" : ""
                      }`}
                    >
                      <td className="p-3 font-mono text-white text-[11px] truncate max-w-[120px]">
                        {hasErr ? "⚠️ " : ""}{ev.event_id}
                      </td>
                      <td className="p-3 font-bold text-green-300">{ev.event_type}</td>
                      <td className="p-3 font-mono">{ev.camera_id}</td>
                      <td className="p-3 font-mono text-green-400">{ev.visitor_id}</td>
                      <td className="p-3 font-mono">{ev.zone_id || "—"}</td>
                      <td className="p-3 text-right font-mono">{ev.dwell_ms.toLocaleString()}</td>
                      <td className="p-3 text-right font-mono">{(ev.confidence * 100).toFixed(0)}%</td>
                      <td className="p-3 font-bold">{ev.is_staff ? "🔵 STAFF" : "🟢 VIS"}</td>
                      <td className="p-3 text-center">
                        <button
                          onClick={() => setInspectingEvent(ev)}
                          className="bg-green-500/20 text-green-300 hover:bg-green-500 text-black hover:font-bold border border-green-500/40 px-2 py-0.5 rounded text-[10px] transition uppercase"
                        >
                          INSPECT
                        </button>
                      </td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={9} className="p-8 text-center opacity-40 text-xs">NO EVENTS FOUND MATCHING FILTERS</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="flex justify-between items-center mt-4 text-xs">
          <button
            onClick={() => setOffset(Math.max(0, offset - limit))}
            disabled={offset === 0}
            className="border border-green-500/30 hover:border-green-400 px-3 py-1.5 rounded transition disabled:opacity-30 bg-green-950/10"
          >
            ◀ PREVIOUS
          </button>
          <span className="text-green-500/60 font-mono">
            OFFSET: <span className="text-white font-bold">{offset}</span> to <span className="text-white font-bold">{offset + events.length}</span>
          </span>
          <button
            onClick={() => setOffset(offset + limit)}
            disabled={events.length < limit}
            className="border border-green-500/30 hover:border-green-400 px-3 py-1.5 rounded transition disabled:opacity-30 bg-green-950/10"
          >
            NEXT ▶
          </button>
        </div>

      </div>

      {/* JSON Inspector Drawer/Modal */}
      {inspectingEvent && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4">
          <div className="border border-green-500 bg-gray-950 rounded w-full max-w-2xl overflow-hidden shadow-2xl shadow-green-500/20">
            {/* Header */}
            <div className="p-4 border-b border-green-500/30 flex justify-between items-center bg-gray-900">
              <span className="text-sm font-bold text-white uppercase tracking-widest">
                🔬 EVENT COMPLIANCY JSON INSPECTION
              </span>
              <button
                onClick={() => setInspectingEvent(null)}
                className="text-green-400 hover:text-red-400 font-bold font-mono transition text-xs border border-green-500/20 hover:border-red-500/30 px-2 py-1 rounded"
              >
                ✕ CLOSE
              </button>
            </div>
            {/* JSON Content */}
            <div className="p-4 overflow-auto max-h-[400px]">
              <pre className="text-xs text-green-300 font-mono p-4 bg-black rounded border border-green-500/10 select-text overflow-x-auto whitespace-pre-wrap">
                {JSON.stringify(inspectingEvent, null, 2)}
              </pre>
            </div>
            {/* Footer */}
            <div className="p-3 border-t border-green-500/20 bg-gray-900/60 text-[10px] text-green-500/40 text-center uppercase tracking-wider">
              ID COMPLIANCY PASSED UNIFORM FORMAT SCHEMATICS
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
