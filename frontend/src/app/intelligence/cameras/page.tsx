"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import {
  getCameras, registerCamera, deactivateCamera, pauseCamera, resumeCamera,
  testCameraConnection, CameraOut, CameraIn, ConnectionTestResult,
} from "@/lib/api";

// ── Constants ─────────────────────────────────────────────────────────────
const CAMERA_POLL_MS = 10_000;

// ── Helpers ───────────────────────────────────────────────────────────────
const SOURCE_ICON: Record<string, string> = {
  webcam: "📷", rtsp: "🌐", http: "⚡", video_file: "📁",
};
const TYPE_ICON: Record<string, string> = {
  entry: "🚪", floor: "🛍️", billing: "💳",
};
const CONN_BADGE: Record<string, string> = {
  connected:    "text-green-400 border-green-500/50 bg-green-500/10",
  disconnected: "text-red-400   border-red-500/50   bg-red-500/10",
  unknown:      "text-gray-400  border-gray-600/40  bg-gray-800/40",
};

function StatusBadge({ cam }: { cam: CameraOut }) {
  if (!cam.is_active) return (
    <span className="px-2 py-0.5 text-xs rounded border border-gray-600/50 bg-gray-800 text-gray-400">
      INACTIVE
    </span>
  );
  if (cam.is_paused) return (
    <span className="px-2 py-0.5 text-xs rounded border border-yellow-500/50 bg-yellow-500/10 text-yellow-400">
      ⏸ PAUSED
    </span>
  );
  return (
    <span className="px-2 py-0.5 text-xs rounded border border-green-500/50 bg-green-500/10 text-green-400">
      <span className="inline-block w-1.5 h-1.5 bg-green-500 rounded-full animate-ping mr-1 align-middle" />
      LIVE
    </span>
  );
}

// ── Camera Card — admin only, no video ────────────────────────────────────
function CameraCard({ cam, onRefresh }: { cam: CameraOut; onRefresh: () => void }) {
  const [busy,       setBusy]       = useState(false);
  const [testing,    setTesting]    = useState(false);
  const [testResult, setTestResult] = useState<ConnectionTestResult | null>(null);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); } catch (e) { console.error(e); }
    finally { setBusy(false); onRefresh(); }
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const r = await testCameraConnection(cam.camera_id);
      setTestResult(r);
      onRefresh();
    } catch (e: unknown) {
      setTestResult({ success: false, error: e instanceof Error ? e.message : String(e) });
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className={`bg-gray-900 rounded-xl border flex flex-col transition-all ${
      cam.is_active ? "border-green-500/25 hover:border-green-500/40" : "border-gray-700/40"
    }`}>
      {/* Identity */}
      <div className="flex items-start justify-between gap-3 p-4 pb-3 border-b border-green-500/10">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-xl shrink-0">{TYPE_ICON[cam.camera_type] ?? "📹"}</span>
          <div className="min-w-0">
            <div className="font-bold text-sm text-green-400 truncate">{cam.label ?? cam.camera_id}</div>
            <div className="text-xs text-green-400/40 truncate">{cam.camera_id} · {cam.store_id}</div>
          </div>
        </div>
        <StatusBadge cam={cam} />
      </div>

      {/* Config info */}
      <div className="px-4 py-3 space-y-1.5 border-b border-green-500/10">
        <div className="flex items-center gap-2 text-xs">
          <span className="text-green-400/40 w-16 shrink-0">TYPE</span>
          <span className="px-1.5 py-0.5 rounded border border-green-500/20 bg-green-500/5 text-green-400/70 capitalize">
            {SOURCE_ICON[cam.source_type] ?? "📁"} {cam.source_type}
          </span>
        </div>
        <div className="flex items-start gap-2 text-xs">
          <span className="text-green-400/40 w-16 shrink-0 pt-0.5">SOURCE</span>
          <span className="text-green-400/60 font-mono break-all leading-relaxed">{cam.video_source}</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-green-400/40 w-16 shrink-0">CAMERA</span>
          <span className="text-green-400/60 capitalize">{cam.camera_type}</span>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <span className="text-green-400/40 w-16 shrink-0">TZ</span>
          <span className="text-green-400/60">{cam.timezone}</span>
        </div>
        {cam.clip_start_time && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-green-400/40 w-16 shrink-0">CLIP START</span>
            <span className="text-green-400/50 font-mono text-[10px]">{cam.clip_start_time}</span>
          </div>
        )}
      </div>

      {/* Connection status */}
      <div className="px-4 pt-3 pb-2">
        <div className={`px-3 py-2 rounded border text-xs flex items-center justify-between ${
          CONN_BADGE[cam.connection_status] ?? CONN_BADGE.unknown
        }`}>
          <span>
            ● {cam.connection_status?.toUpperCase() ?? "UNKNOWN"}
            {cam.last_connected_at && (
              <span className="ml-2 opacity-50">
                {new Date(cam.last_connected_at).toLocaleTimeString()}
              </span>
            )}
          </span>
          <button
            onClick={handleTest}
            disabled={testing}
            className="px-2 py-0.5 rounded bg-black/30 border border-current hover:bg-current/10 text-[10px] font-bold transition-all disabled:opacity-40"
          >
            {testing ? "TESTING…" : "TEST"}
          </button>
        </div>

        {testResult && (
          <div className={`mt-2 px-3 py-2 rounded border text-[10px] font-mono ${
            testResult.success
              ? "border-green-500/30 bg-green-950/20 text-green-300"
              : "border-red-500/30 bg-red-950/20 text-red-300"
          }`}>
            {testResult.success
              ? `✅ OK — ${testResult.width}×${testResult.height}px${testResult.source_type ? ` · ${testResult.source_type}` : ""}`
              : `✕ FAILED — ${testResult.error ?? "Could not open source"}`}
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="px-4 pb-3 flex gap-2 flex-wrap">
        {cam.is_active && !cam.is_paused && (
          <button
            onClick={() => act(() => pauseCamera(cam.camera_id, "Manual pause via UI"))}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded border border-yellow-500/40 text-yellow-400/80 hover:bg-yellow-500/10 hover:text-yellow-400 transition-all disabled:opacity-40"
          >
            ⏸ PAUSE
          </button>
        )}
        {cam.is_active && cam.is_paused && (
          <button
            onClick={() => act(() => resumeCamera(cam.camera_id))}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded border border-green-500/40 text-green-400/80 hover:bg-green-500/10 hover:text-green-400 transition-all disabled:opacity-40"
          >
            ▶ RESUME
          </button>
        )}
        {cam.is_active && (
          <button
            onClick={() => act(() => deactivateCamera(cam.camera_id))}
            disabled={busy}
            className="px-3 py-1.5 text-xs rounded border border-red-500/30 text-red-400/60 hover:bg-red-500/10 hover:text-red-400 transition-all disabled:opacity-40"
          >
            ✕ DEACTIVATE
          </button>
        )}
        {/* Link to monitoring — no video on this page */}
        <Link
          href="/intelligence/monitoring"
          className="ml-auto px-3 py-1.5 text-xs rounded border border-green-500/20 text-green-400/50 hover:text-green-400 hover:border-green-500/50 hover:bg-green-500/5 transition-all"
        >
          🖥️ WATCH →
        </Link>
      </div>

      {cam.pause_reason && (
        <div className="px-4 pb-3 text-[10px] text-yellow-400/50 italic border-t border-yellow-500/10 pt-2">
          Paused: {cam.pause_reason}
        </div>
      )}
    </div>
  );
}

// ── Register Form ─────────────────────────────────────────────────────────
const DEFAULT_FORM: CameraIn = {
  camera_id:    "",
  store_id:     "STORE_BLR_002",
  camera_type:  "entry",
  label:        "",
  video_source: "data/CAM_1.mp4",
  source_type:  "video_file",
  timezone:     "Asia/Kolkata",
};

function RegisterForm({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [form,           setForm]       = useState<CameraIn>({ ...DEFAULT_FORM });
  const [sourceMode,     setSourceMode] = useState<"webcam" | "rtsp" | "video_file">("video_file");
  const [customFilePath, setCustomPath] = useState("");
  const [submitting,     setSubmitting] = useState(false);
  const [error,          setError]      = useState<string | null>(null);

  useEffect(() => {
    if (sourceMode === "webcam") {
      setForm((f) => ({ ...f, video_source: "0", source_type: "webcam" }));
    } else if (sourceMode === "video_file") {
      setForm((f) => ({ ...f, video_source: customFilePath || "data/CAM_1.mp4", source_type: "video_file" }));
    } else {
      setForm((f) => ({ ...f, source_type: "rtsp" }));
    }
  }, [sourceMode, customFilePath]);

  const handleSubmit = async () => {
    const camera_id = form.camera_id.trim();
    const store_id = form.store_id.trim();
    const video_source = form.video_source.trim();
    const label = form.label?.trim() || "";

    if (!camera_id || !store_id || !video_source) {
      setError("Camera ID, Store ID, and video source are required."); return;
    }
    setSubmitting(true); setError(null);
    try {
      await registerCamera({
        ...form,
        camera_id,
        store_id,
        video_source,
        label: label || undefined,
      });
      onDone();
    }
    catch (e: unknown) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setSubmitting(false); }
  };

  return (
    <div className="mb-6 bg-gray-900 rounded-xl border border-green-500/50 p-6">
      <div className="text-xs text-green-300 font-bold tracking-widest mb-5">▶ REGISTER NEW CAMERA</div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">

        {/* Left: identity */}
        <div className="space-y-4">
          {([
            { label: "CAMERA ID",    key: "camera_id" as const,  ph: "CAM_ENTRY_01",   upper: true  },
            { label: "STORE ID",     key: "store_id"  as const,  ph: "STORE_BLR_002",  upper: true  },
            { label: "LABEL",        key: "label"     as const,  ph: "Main Entrance",  upper: false },
          ] as const).map(({ label, key, ph, upper }) => (
            <div key={key}>
              <label className="block text-xs text-green-400/50 tracking-widest mb-1">{label}</label>
              <input
                value={(form[key] as string) ?? ""}
                onChange={(e) => setForm((f) => ({ ...f, [key]: upper ? e.target.value.toUpperCase() : e.target.value }))}
                placeholder={ph}
                className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 placeholder-green-400/20 focus:outline-none focus:border-green-500"
              />
            </div>
          ))}
          <div>
            <label className="block text-xs text-green-400/50 tracking-widest mb-1">CAMERA TYPE</label>
            <select
              value={form.camera_type}
              onChange={(e) => setForm((f) => ({ ...f, camera_type: e.target.value as CameraIn["camera_type"] }))}
              className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 focus:outline-none focus:border-green-500"
            >
              <option value="entry">🚪 Entry / Exit</option>
              <option value="floor">🛍️ Floor Zone</option>
              <option value="billing">💳 Billing Area</option>
            </select>
          </div>
          <div>
            <label className="block text-xs text-green-400/50 tracking-widest mb-1">TIMEZONE (IANA)</label>
            <input
              value={form.timezone ?? ""}
              onChange={(e) => setForm((f) => ({ ...f, timezone: e.target.value }))}
              placeholder="Asia/Kolkata"
              className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 placeholder-green-400/20 focus:outline-none focus:border-green-500"
            />
          </div>
        </div>

        {/* Right: source */}
        <div className="border-l border-green-500/10 pl-6 space-y-4">
          <div>
            <label className="block text-xs text-green-300 font-bold tracking-widest mb-2">VIDEO SOURCE</label>
            <div className="flex rounded border border-green-500/30 overflow-hidden text-xs">
              {(["webcam", "rtsp", "video_file"] as const).map((mode) => (
                <button key={mode} type="button" onClick={() => setSourceMode(mode)}
                  className={`flex-1 py-2 font-bold transition-all ${
                    sourceMode === mode ? "bg-green-500 text-black" : "bg-gray-800 text-green-400 hover:bg-green-500/10"
                  }`}>
                  {mode === "webcam" ? "📷 WEBCAM" : mode === "rtsp" ? "🌐 RTSP" : "📁 FILE"}
                </button>
              ))}
            </div>
          </div>

          {sourceMode === "webcam" && (
            <div>
              <label className="block text-xs text-green-400/50 tracking-widest mb-1">DEVICE INDEX</label>
              <select value={form.video_source}
                onChange={(e) => setForm((f) => ({ ...f, video_source: e.target.value }))}
                className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 focus:outline-none focus:border-green-500">
                <option value="0">Device 0 — Primary webcam</option>
                <option value="1">Device 1 — USB camera</option>
                <option value="2">Device 2</option>
              </select>
            </div>
          )}

          {sourceMode === "rtsp" && (
            <div>
              <label className="block text-xs text-green-400/50 tracking-widest mb-1">RTSP / HTTP URL</label>
              <input
                value={["0","1","2","3"].includes(form.video_source) || form.video_source.startsWith("data/") ? "" : form.video_source}
                onChange={(e) => setForm((f) => ({ ...f, video_source: e.target.value }))}
                placeholder="rtsp://admin:pass@192.168.1.100:554/stream1"
                className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 placeholder-green-400/20 focus:outline-none focus:border-green-500"
              />
              <p className="text-[10px] text-green-500/30 mt-1.5 leading-relaxed">
                Passed directly to cv2.VideoCapture()
              </p>
            </div>
          )}

          {sourceMode === "video_file" && (
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-green-400/50 tracking-widest mb-1">PRESET CLIPS</label>
                <select onChange={(e) => { if (e.target.value) { setCustomPath(""); setForm((f) => ({ ...f, video_source: e.target.value })); } }}
                  className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 focus:outline-none focus:border-green-500">
                  {["data/CAM_1.mp4","data/CAM_2.mp4","data/CAM_3.mp4","data/CAM_4.mp4","data/CAM_5.mp4"].map((v) => (
                    <option key={v} value={v}>{v}</option>
                  ))}
                  <option value="">— CUSTOM PATH —</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-green-400/50 tracking-widest mb-1">CUSTOM PATH</label>
                <input value={customFilePath}
                  onChange={(e) => setCustomPath(e.target.value)}
                  placeholder="data/clips/recording.mp4"
                  className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 placeholder-green-400/20 focus:outline-none focus:border-green-500" />
              </div>
              <div>
                <label className="block text-xs text-green-400/50 tracking-widest mb-1">CLIP START TIME (ISO-8601)</label>
                <input value={form.clip_start_time ?? ""}
                  onChange={(e) => setForm((f) => ({ ...f, clip_start_time: e.target.value }))}
                  placeholder="2026-03-03T14:00:00+05:30"
                  className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 placeholder-green-400/20 focus:outline-none focus:border-green-500" />
              </div>
            </div>
          )}

          <div className="bg-gray-800/50 rounded border border-green-500/10 px-3 py-2 text-[10px] text-green-400/40 font-mono break-all">
            SOURCE: {form.video_source || "—"}
          </div>
        </div>
      </div>

      {error && (
        <div className="mt-4 text-red-400 text-xs bg-red-950/20 border border-red-500/30 p-2 rounded">⚠ {error}</div>
      )}
      <div className="mt-6 flex gap-3 justify-end">
        <button onClick={onCancel}
          className="px-4 py-2 text-xs border border-green-500/30 text-green-400/60 hover:text-green-400 rounded transition-all">
          CANCEL
        </button>
        <button onClick={handleSubmit} disabled={submitting}
          className="px-6 py-2.5 bg-green-500 hover:bg-green-400 disabled:bg-gray-800 disabled:text-green-500/40 text-black font-bold text-xs rounded transition-all border border-green-400">
          {submitting ? "REGISTERING…" : "CONFIRM & REGISTER"}
        </button>
      </div>
    </div>
  );
}

// ── Main Page ─────────────────────────────────────────────────────────────
export default function CamerasPage() {
  const [cameras,     setCameras]     = useState<CameraOut[]>([]);
  const [loading,     setLoading]     = useState(true);
  const [apiError,    setApiError]    = useState<string | null>(null);
  const [showForm,    setShowForm]    = useState(false);
  const [storeFilter, setStoreFilter] = useState("");

  const load = useCallback(() => {
    getCameras()
      .then((c) => { setCameras(c); setApiError(null); })
      .catch((e) => setApiError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
    const t = setInterval(load, CAMERA_POLL_MS);
    return () => clearInterval(t);
  }, [load]);

  const storeIds = [...new Set(cameras.map((c) => c.store_id))];
  const shown    = storeFilter ? cameras.filter((c) => c.store_id === storeFilter) : cameras;

  return (
    <div className="p-6 font-mono">
      {/* Header */}
      <div className="flex items-center justify-between mb-6 border-b border-green-500/20 pb-4">
        <div>
          <h1 className="text-xl font-bold tracking-wider text-green-400">📹 CAMERA MANAGEMENT</h1>
          <p className="text-green-400/40 text-xs mt-1">
            Register · configure · test connection · pause · deactivate — no video on this page
          </p>
        </div>
        <div className="flex gap-3 items-center">
          <Link
            href="/intelligence/monitoring"
            className="px-4 py-2 border border-green-500/40 rounded text-xs text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all"
          >
            🖥️ WATCH STREAMS →
          </Link>
          <button onClick={load}
            className="px-3 py-2 border border-green-500/40 rounded text-xs text-green-400/70 hover:text-green-400 hover:bg-green-500/10 transition-all">
            ↻ REFRESH
          </button>
          <button onClick={() => setShowForm((s) => !s)}
            className="px-4 py-2 bg-green-500 hover:bg-green-400 text-black font-bold text-xs rounded transition-all border border-green-400">
            {showForm ? "✕ CANCEL" : "+ REGISTER CAMERA"}
          </button>
        </div>
      </div>

      {apiError && (
        <div className="mb-4 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">⚠ {apiError}</div>
      )}

      {showForm && (
        <RegisterForm onDone={() => { setShowForm(false); load(); }} onCancel={() => setShowForm(false)} />
      )}

      {/* Store filter */}
      <div className="flex items-center gap-2 mb-5 text-xs flex-wrap">
        <span className="text-green-400/40">FILTER:</span>
        {["", ...storeIds].map((s) => (
          <button key={s || "ALL"} onClick={() => setStoreFilter(s)}
            className={`px-3 py-1 rounded border transition-all ${
              storeFilter === s
                ? "bg-green-500 text-black border-green-400 font-bold"
                : "border-green-500/30 text-green-400/60 hover:text-green-400"
            }`}>
            {s || `ALL (${cameras.length})`}
          </button>
        ))}
      </div>

      {/* Camera grid */}
      {loading && cameras.length === 0 ? (
        <div className="text-center py-20 text-green-400/30 text-sm tracking-widest animate-pulse">
          LOADING CAMERA REGISTRY…
        </div>
      ) : shown.length === 0 ? (
        <div className="text-center py-20 text-green-400/30">
          <div className="text-4xl mb-3">📭</div>
          <div className="text-sm">No cameras registered.</div>
          <button onClick={() => setShowForm(true)}
            className="mt-4 px-4 py-2 bg-green-500/10 border border-green-500/40 text-green-400 text-xs rounded hover:bg-green-500/20 transition-all">
            + REGISTER FIRST CAMERA
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 gap-5">
          {shown.map((cam) => (
            <CameraCard key={cam.camera_id} cam={cam} onRefresh={load} />
          ))}
        </div>
      )}

      {cameras.length > 0 && (
        <div className="mt-6 flex gap-6 text-xs text-green-400/30 border-t border-green-500/10 pt-4">
          <span>TOTAL: {cameras.length}</span>
          <span className="text-green-400/50">LIVE: {cameras.filter((c) => c.is_active && !c.is_paused).length}</span>
          <span className="text-yellow-400/40">PAUSED: {cameras.filter((c) => c.is_paused).length}</span>
          <span className="text-gray-500">INACTIVE: {cameras.filter((c) => !c.is_active).length}</span>
        </div>
      )}
    </div>
  );
}
