"use client";

import { useEffect, useState } from "react";
import {
  getCameras,
  getCameraStreamUrl,
  getSnapshotUrl,
  testCameraConnection,
  pauseCamera,
  resumeCamera,
  CameraOut,
} from "@/lib/api";

// ── CameraStream Component ───────────────────────────────────────────────
// Releases connection pool by clearing src on unmount.
// Prevents continuous MJPEG streams from blocking Next.js client-side routing.
interface CameraStreamProps {
  src: string;
  alt: string;
  className?: string;
  onError?: (e: React.SyntheticEvent<HTMLImageElement, Event>) => void;
}

function CameraStream({ src, alt, className, onError }: CameraStreamProps) {
  const [streamSrc, setStreamSrc] = useState(src);

  useEffect(() => {
    setStreamSrc(src);
    return () => {
      setStreamSrc("");
    };
  }, [src]);

  if (!streamSrc) return null;

  return (
    <img
      src={streamSrc}
      alt={alt}
      className={className}
      onError={onError}
    />
  );
}

export default function MonitoringPage() {
  const [cameras, setCameras] = useState<CameraOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  
  // Focus view state
  const [focusedCamera, setFocusedCamera] = useState<CameraOut | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; error?: string; width?: number; height?: number } | null>(null);
  
  // Action state (pause/resume)
  const [actionLoading, setActionLoading] = useState(false);

  // Auto-refresh key for snapshots in grid view (refreshes every 2 seconds)
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    const interval = setInterval(() => {
      setRefreshKey((k) => k + 1);
    }, 2000);
    return () => clearInterval(interval);
  }, []);

  const fetchCameras = () => {
    setLoading(true);
    getCameras()
      .then((cams) => {
        setCameras(cams);
        setLoading(false);
        // Refresh focused camera info if one is active
        if (focusedCamera) {
          const updated = cams.find((c) => c.camera_id === focusedCamera.camera_id);
          if (updated) setFocusedCamera(updated);
        }
      })
      .catch((err) => {
        setError(err.message || "Failed to load cameras.");
        setLoading(false);
      });
  };

  useEffect(() => {
    fetchCameras();
    const interval = setInterval(fetchCameras, 8000);
    return () => clearInterval(interval);
  }, []);

  const handleTestConnection = async (id: string) => {
    setTestingConnection(true);
    setTestResult(null);
    try {
      const res = await testCameraConnection(id);
      setTestResult(res);
      fetchCameras();
    } catch (err: any) {
      setTestResult({ success: false, error: err.message || "Connection test failed." });
    } finally {
      setTestingConnection(false);
    }
  };

  const handlePauseResume = async (cam: CameraOut) => {
    setActionLoading(true);
    try {
      if (cam.is_paused) {
        await resumeCamera(cam.camera_id);
      } else {
        await pauseCamera(cam.camera_id, "Paused from Monitoring Dashboard");
      }
      fetchCameras();
    } catch (err: any) {
      alert(`Action failed: ${err.message}`);
    } finally {
      setActionLoading(false);
    }
  };

  // Keyboard shortcut for closing focus view
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFocusedCamera(null);
        setTestResult(null);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  const getSourceIcon = (sourceType: string) => {
    switch (sourceType) {
      case "webcam":
        return "📷";
      case "rtsp":
        return "🌐";
      case "http":
        return "⚡";
      default:
        return "📁";
    }
  };

  if (loading && cameras.length === 0) {
    return (
      <div className="p-8 font-mono text-green-400 min-h-screen bg-black flex items-center justify-center">
        <div className="text-center">
          <div className="text-2xl font-bold animate-pulse mb-2">LOADING DATA STREAMRegistry...</div>
          <div className="text-xs opacity-50">INITIALIZING ENGINES & MODEL WEIGHTS</div>
        </div>
      </div>
    );
  }

  if (error && cameras.length === 0) {
    return (
      <div className="p-8 font-mono text-red-500 min-h-screen bg-black flex items-center justify-center">
        <div className="border border-red-500 p-6 rounded bg-red-950/20 max-w-md w-full">
          <div className="font-bold text-xl mb-2">⚡ SYSTEM CRITICAL ERROR</div>
          <p className="text-sm text-red-400 mb-4">{error}</p>
          <button
            onClick={fetchCameras}
            className="w-full bg-red-600 hover:bg-red-500 text-white font-bold py-2 rounded text-xs transition"
          >
            RETRY SYSTEM INGESTION
          </button>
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
            <span className="inline-block w-3 h-3 bg-green-500 animate-ping rounded-full" />
            UNIFIED CCTV MONITORING
          </h1>
          <p className="text-xs text-green-500/50 mt-1">
            REAL-TIME INTEL DUAL-YOLO STREAMS & IP/RTSP CAMERA CONTROL REGISTRY
          </p>
        </div>
        <div className="mt-4 md:mt-0 flex gap-4 text-xs">
          <div className="border border-green-500/30 px-3 py-1.5 rounded bg-green-950/10">
            ACTIVE CAMERAS: <span className="font-bold text-white">{cameras.filter(c => c.is_active).length}</span>
          </div>
          <div className="border border-green-500/30 px-3 py-1.5 rounded bg-green-950/10">
            TOTAL CHANNELS: <span className="font-bold text-white">{cameras.length}</span>
          </div>
        </div>
      </header>

      {/* Grid View */}
      {!focusedCamera ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6">
          {cameras.map((cam) => {
            const isOffline = cam.connection_status === "disconnected";
            const liveUrl = getCameraStreamUrl(cam.camera_id);
            const snapshotUrl = getSnapshotUrl(cam.camera_id);

            return (
              <div
                key={cam.camera_id}
                onClick={() => {
                  setFocusedCamera(cam);
                  setTestResult(null);
                }}
                className={`relative group cursor-pointer overflow-hidden border bg-gray-900/40 rounded transition-all duration-300 hover:scale-[1.02] ${
                  cam.is_active
                    ? "border-green-500/30 hover:border-green-400"
                    : "border-gray-800 opacity-60 hover:opacity-100"
                }`}
              >
                {/* Status Badges Overlay */}
                <div className="absolute top-3 left-3 z-10 flex gap-2">
                  <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-black ${
                    cam.is_paused
                      ? "bg-yellow-500"
                      : isOffline
                      ? "bg-red-500"
                      : cam.is_active
                      ? "bg-green-500 animate-pulse"
                      : "bg-gray-600"
                  }`}>
                    {cam.is_paused ? "⏸ PAUSED" : isOffline ? "✕ OFFLINE" : cam.is_active ? "● LIVE" : "INACTIVE"}
                  </span>
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-black/60 text-green-300 flex items-center gap-1 border border-green-500/20">
                    {getSourceIcon(cam.source_type)} {cam.source_type.toUpperCase()}
                  </span>
                </div>

                <div className="absolute top-3 right-3 z-10">
                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-black/60 text-white border border-white/10 uppercase">
                    {cam.camera_type}
                  </span>
                </div>

                {/* Stream / Image wrapper */}
                <div className="relative aspect-video bg-black flex items-center justify-center overflow-hidden">
                  {cam.is_active && !cam.is_paused && !isOffline ? (
                    <>
                      <img
                        src={`${snapshotUrl}?t=${refreshKey}`}
                        alt={cam.label || cam.camera_id}
                        className="w-full h-full object-cover object-center"
                        onError={(e) => {
                          (e.target as HTMLImageElement).style.display = "none";
                          const parent = (e.target as HTMLImageElement).parentElement;
                          if (parent) {
                            const errDiv = parent.querySelector(".snapshot-error");
                            if (errDiv) (errDiv as HTMLElement).style.display = "flex";
                          }
                        }}
                        onLoad={(e) => {
                          (e.target as HTMLImageElement).style.display = "block";
                          const parent = (e.target as HTMLImageElement).parentElement;
                          if (parent) {
                            const errDiv = parent.querySelector(".snapshot-error");
                            if (errDiv) (errDiv as HTMLElement).style.display = "none";
                          }
                        }}
                      />
                      <div className="snapshot-error absolute inset-0 hidden flex-col items-center justify-center text-center p-4">
                        <div className="text-2xl mb-1">⏱️</div>
                        <div className="text-xs font-semibold uppercase tracking-wider text-yellow-500/80">
                          PIPELINE ENGINE OFFLINE
                        </div>
                        <div className="text-[9px] opacity-45 mt-1">NO SNAPSHOTS IN REDIS</div>
                        <div className="text-[9px] opacity-30 mt-0.5 font-mono">docker compose --profile pipeline up</div>
                      </div>
                    </>
                  ) : (
                    <div className="text-center p-4">
                      <div className="text-2xl mb-1">{cam.is_paused ? "⏸" : "✕"}</div>
                      <div className="text-xs font-semibold uppercase tracking-wider text-green-500/60">
                        {cam.is_paused ? "FEED PAUSED" : isOffline ? "CAMERA DISCONNECTED" : "FEED DEACTIVATED"}
                      </div>
                      <div className="text-[10px] opacity-40 mt-1">{cam.video_source}</div>
                    </div>
                  )}

                  {/* Dark mask overlay on hover */}
                  <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-all duration-200">
                    <span className="bg-green-500 text-black px-3 py-1 text-xs font-bold rounded uppercase tracking-widest border border-green-400">
                      FOCUS FEED
                    </span>
                  </div>
                </div>

                {/* Footer details */}
                <div className="p-3 border-t border-green-500/10 flex items-center justify-between">
                  <div className="truncate pr-4">
                    <div className="text-sm font-bold text-white group-hover:text-green-300 transition-colors truncate">
                      {cam.label || cam.camera_id}
                    </div>
                    <div className="text-[10px] text-green-500/40 truncate">{cam.camera_id}</div>
                  </div>
                  <div className="text-[10px] text-green-500/60 text-right shrink-0">
                    <div>{cam.timezone}</div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        /* Focus View */
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Back button */}
          <div className="lg:col-span-3 flex justify-between items-center mb-2">
            <button
              onClick={() => {
                setFocusedCamera(null);
                setTestResult(null);
              }}
              className="flex items-center gap-2 text-xs border border-green-500/30 hover:border-green-400 px-3 py-1.5 rounded transition bg-green-950/10 hover:bg-green-950/30"
            >
              ← RETURN TO CAMERA GRID
            </button>
            <div className="text-xs text-green-500/50">
              FOCUS MODE: <span className="text-white font-bold">{focusedCamera.label || focusedCamera.camera_id}</span>
            </div>
          </div>

          {/* Large Video Box */}
          <div className="lg:col-span-2 border border-green-500/40 rounded overflow-hidden bg-black flex flex-col">
            <div className="relative flex-1 aspect-video bg-black flex items-center justify-center overflow-hidden border-b border-green-500/20">
              {focusedCamera.is_active && !focusedCamera.is_paused && focusedCamera.connection_status !== "disconnected" ? (
                <CameraStream
                  src={getCameraStreamUrl(focusedCamera.camera_id)}
                  alt={focusedCamera.label || focusedCamera.camera_id}
                  className="w-full h-full object-contain"
                  onError={(e) => {
                    (e.target as HTMLImageElement).src = `${getSnapshotUrl(focusedCamera.camera_id)}?t=${Date.now()}`;
                  }}
                />
              ) : (
                <div className="text-center p-6">
                  <div className="text-4xl mb-2">{focusedCamera.is_paused ? "⏸" : "✕"}</div>
                  <div className="text-sm font-semibold uppercase tracking-widest text-green-400">
                    {focusedCamera.is_paused ? "FEED PAUSED" : focusedCamera.connection_status === "disconnected" ? "CAMERA DISCONNECTED" : "FEED DEACTIVATED"}
                  </div>
                  <div className="text-xs opacity-50 mt-1">{focusedCamera.video_source}</div>
                </div>
              )}

              {/* Status overlay */}
              <div className="absolute top-4 left-4 flex gap-2">
                <span className={`px-2 py-0.5 rounded text-[10px] font-bold text-black ${
                  focusedCamera.is_paused
                    ? "bg-yellow-500"
                    : focusedCamera.connection_status === "disconnected"
                    ? "bg-red-500"
                    : focusedCamera.is_active
                    ? "bg-green-500 animate-pulse"
                    : "bg-gray-600"
                }`}>
                  {focusedCamera.is_paused ? "⏸ PAUSED" : focusedCamera.connection_status === "disconnected" ? "✕ OFFLINE" : focusedCamera.is_active ? "● LIVE" : "INACTIVE"}
                </span>
                <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-black/75 text-green-300 border border-green-500/20 uppercase">
                  {getSourceIcon(focusedCamera.source_type)} {focusedCamera.source_type}
                </span>
              </div>
            </div>

            {/* Quick stats panel */}
            <div className="p-3 bg-gray-950 flex flex-wrap gap-4 text-xs border-t border-green-500/10 justify-around text-center">
              <div>
                <div className="text-green-500/40">RESOLUTION</div>
                <div className="font-bold text-white mt-0.5">
                  {testResult?.success && testResult.width ? `${testResult.width}x${testResult.height}` : "AUTO-DETECT"}
                </div>
              </div>
              <div>
                <div className="text-green-500/40">ENCODING</div>
                <div className="font-bold text-white mt-0.5">MJPEG STREAMS</div>
              </div>
              <div>
                <div className="text-green-500/40">ANALYTICS ENGINE</div>
                <div className="font-bold text-white mt-0.5">DOLO (YOLO11s + WEAPON-PT)</div>
              </div>
              <div>
                <div className="text-green-500/40">LATENCY</div>
                <div className="font-bold text-white mt-0.5">~100ms</div>
              </div>
            </div>
          </div>

          {/* Controls / Info Side Panel */}
          <div className="border border-green-500/40 rounded p-4 bg-gray-950 flex flex-col justify-between">
            <div>
              <h2 className="text-md font-bold tracking-wider uppercase border-b border-green-500/20 pb-2 mb-4 text-white">
                🔎 STREAM DIAGNOSTICS
              </h2>

              <table className="w-full text-xs text-left mb-6 border-collapse">
                <tbody>
                  <tr className="border-b border-green-500/10">
                    <th className="py-2 text-green-500/50 font-normal">CAMERA ID</th>
                    <td className="py-2 text-white text-right truncate font-semibold">{focusedCamera.camera_id}</td>
                  </tr>
                  <tr className="border-b border-green-500/10">
                    <th className="py-2 text-green-500/50 font-normal">STORE ID</th>
                    <td className="py-2 text-white text-right font-semibold">{focusedCamera.store_id}</td>
                  </tr>
                  <tr className="border-b border-green-500/10">
                    <th className="py-2 text-green-500/50 font-normal">TYPE</th>
                    <td className="py-2 text-white text-right uppercase font-semibold">{focusedCamera.camera_type}</td>
                  </tr>
                  <tr className="border-b border-green-500/10">
                    <th className="py-2 text-green-500/50 font-normal">TIMEZONE</th>
                    <td className="py-2 text-white text-right font-semibold">{focusedCamera.timezone}</td>
                  </tr>
                  <tr className="border-b border-green-500/10">
                    <th className="py-2 text-green-500/50 font-normal">VIDEO SOURCE</th>
                    <td className="py-2 text-white text-right truncate font-mono text-[10px] max-w-[150px]">{focusedCamera.video_source}</td>
                  </tr>
                  {focusedCamera.last_connected_at && (
                    <tr className="border-b border-green-500/10">
                      <th className="py-2 text-green-500/50 font-normal">LAST CONNECTED</th>
                      <td className="py-2 text-white text-right">{new Date(focusedCamera.last_connected_at).toLocaleTimeString()}</td>
                    </tr>
                  )}
                </tbody>
              </table>

              {/* Status Section */}
              <div className="mb-6">
                <div className="text-xs text-green-500/40 mb-2">CONNECTION STATUS</div>
                <div className={`p-3 border rounded text-xs flex items-center justify-between ${
                  focusedCamera.connection_status === "connected"
                    ? "border-green-500/40 bg-green-950/10 text-green-400"
                    : focusedCamera.connection_status === "disconnected"
                    ? "border-red-500/40 bg-red-950/10 text-red-400"
                    : "border-gray-800 bg-gray-900/20 text-gray-400"
                }`}>
                  <span>● {focusedCamera.connection_status?.toUpperCase() || "UNKNOWN"}</span>
                  <button
                    onClick={() => handleTestConnection(focusedCamera.camera_id)}
                    disabled={testingConnection}
                    className="text-[10px] px-2 py-1 rounded bg-green-500 text-black hover:bg-green-400 transition font-bold disabled:opacity-40"
                  >
                    {testingConnection ? "TESTING..." : "TEST NOW"}
                  </button>
                </div>

                {testResult && (
                  <div className={`mt-2 p-2 rounded text-[10px] border font-mono ${
                    testResult.success
                      ? "border-green-500/30 bg-green-950/20 text-green-300"
                      : "border-red-500/30 bg-red-950/20 text-red-300"
                  }`}>
                    {testResult.success ? (
                      <div>
                        ✅ CONNECTION SECURED<br />
                        FRAME: {testResult.width}x{testResult.height} PX
                      </div>
                    ) : (
                      <div>
                        ✕ CONNECTIVITY FAILURE<br />
                        {testResult.error || "Could not read frame from source."}
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Core Action Buttons */}
            <div className="space-y-3 mt-auto">
              <button
                onClick={() => handlePauseResume(focusedCamera)}
                disabled={actionLoading || !focusedCamera.is_active}
                className={`w-full py-2.5 rounded font-bold text-xs transition uppercase border ${
                  focusedCamera.is_paused
                    ? "bg-yellow-500 hover:bg-yellow-400 text-black border-yellow-400"
                    : "bg-black hover:bg-yellow-500/10 text-yellow-500 border-yellow-500/40"
                } disabled:opacity-30`}
              >
                {actionLoading ? "PAUSING..." : focusedCamera.is_paused ? "▶ RESUME STREAM FEED" : "⏸ PAUSE STREAM FEED"}
              </button>
              
              <div className="text-[10px] text-green-500/30 text-center">
                PAUSING REDIRECTS THE ENGINE TO SUSPEND ACTIVE DUAL MODEL DETECTION PIPELINES FOR THIS SPECIFIC HOST DEVICE.
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
