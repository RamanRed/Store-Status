"use client";

import { useEffect, useRef, useState } from "react";
import { API_BASE } from "@/lib/api";

interface DetectionBox {
  bbox: number[];
  confidence: number;
}

interface PredictResponse {
  persons: DetectionBox[];
  weapons: DetectionBox[];
  frame_width: number;
  frame_height: number;
  error?: string;
}

export default function WebcamPage() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLCanvasElement>(null);
  
  const [active, setActive] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("");
  const [stats, setStats] = useState({ persons: 0, weapons: 0, latency: 0 });

  // Get available cameras
  useEffect(() => {
    navigator.mediaDevices.enumerateDevices()
      .then(devs => {
        const videoDevs = devs.filter(d => d.kind === 'videoinput');
        setDevices(videoDevs);
        if (videoDevs.length > 0) {
          setSelectedDevice(videoDevs[0].deviceId);
        }
      })
      .catch(e => setError("Failed to list cameras: " + String(e)));
  }, []);

  const startCamera = async () => {
    try {
      setError(null);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedDevice ? { deviceId: { exact: selectedDevice } } : true
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play();
        setActive(true);
      }
    } catch (e) {
      setError("Camera access denied or failed: " + String(e));
    }
  };

  const stopCamera = () => {
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      stream.getTracks().forEach(t => t.stop());
      videoRef.current.srcObject = null;
    }
    setActive(false);
    
    // Clear overlay
    if (overlayRef.current) {
      const ctx = overlayRef.current.getContext('2d');
      if (ctx) ctx.clearRect(0, 0, overlayRef.current.width, overlayRef.current.height);
    }
    setStats({ persons: 0, weapons: 0, latency: 0 });
  };

  // Processing loop
  useEffect(() => {
    if (!active) return;
    
    let isRunning = true;
    
    const processFrame = async () => {
      if (!isRunning || !videoRef.current || !canvasRef.current || !overlayRef.current) return;
      
      const video = videoRef.current;
      const canvas = canvasRef.current;
      const overlay = overlayRef.current;
      
      if (video.readyState !== video.HAVE_ENOUGH_DATA) {
        setTimeout(processFrame, 100);
        return;
      }
      
      // Match canvas size to video
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      overlay.width = video.videoWidth;
      overlay.height = video.videoHeight;
      
      // Draw video to hidden canvas to get image data
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      
      try {
        const start = performance.now();
        // Convert to blob
        const blob = await new Promise<Blob | null>(res => canvas.toBlob(res, 'image/jpeg', 0.8));
        if (!blob) return;
        
        const formData = new FormData();
        formData.append("frame", blob, "frame.jpg");
        
        const res = await fetch(`${API_BASE}/predict/frame`, {
          method: "POST",
          body: formData
        });
        
        if (!res.ok) throw new Error("API error");
        
        const data: PredictResponse = await res.json();
        
        const latency = performance.now() - start;
        setStats({ 
          persons: data.persons?.length || 0, 
          weapons: data.weapons?.length || 0,
          latency: Math.round(latency)
        });
        
        // Draw boxes on overlay
        const octx = overlay.getContext('2d');
        if (octx && data) {
          octx.clearRect(0, 0, overlay.width, overlay.height);
          octx.lineWidth = 3;
          octx.font = "16px monospace";
          
          (data.persons || []).forEach(p => {
            const [x1, y1, x2, y2] = p.bbox;
            octx.strokeStyle = "#3b82f6"; // blue for person
            octx.fillStyle = "#3b82f6";
            octx.strokeRect(x1, y1, x2-x1, y2-y1);
            octx.fillText(`PERSON ${(p.confidence*100).toFixed(0)}%`, x1, y1 > 20 ? y1 - 5 : y1 + 20);
          });
          
          (data.weapons || []).forEach(w => {
            const [x1, y1, x2, y2] = w.bbox;
            octx.strokeStyle = "#ef4444"; // red for weapon
            octx.fillStyle = "#ef4444";
            octx.strokeRect(x1, y1, x2-x1, y2-y1);
            octx.fillText(`WEAPON ${(w.confidence*100).toFixed(0)}%`, x1, y1 > 20 ? y1 - 5 : y1 + 20);
          });
        }
        
      } catch (e) {
        console.error("Frame processing error:", e);
      }
      
      if (isRunning) {
        setTimeout(processFrame, 500); // Poll every 500ms
      }
    };
    
    processFrame();
    
    return () => { isRunning = false; };
  }, [active]);

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-6">
        <div>
          <h1 className="text-xl font-bold tracking-wider text-green-400">📷 WEBCAM INFERENCE</h1>
          <p className="text-green-400/40 text-xs mt-1">Test the detection models in real-time</p>
        </div>
      </div>

      {error && <div className="mb-4 bg-red-500/10 border border-red-500/50 rounded-lg p-4 text-red-400 text-sm">⚠ {error}</div>}

      <div className="flex flex-col lg:flex-row gap-6">
        <div className="flex-1">
          <div className="relative bg-black rounded-xl border-2 border-green-500/40 overflow-hidden aspect-video">
            <video 
              ref={videoRef} 
              className="absolute inset-0 w-full h-full object-cover" 
              playsInline 
              muted 
            />
            <canvas 
              ref={overlayRef} 
              className="absolute inset-0 w-full h-full object-cover pointer-events-none" 
            />
            <canvas ref={canvasRef} className="hidden" />
            
            {!active && (
              <div className="absolute inset-0 flex items-center justify-center text-green-400/30 text-sm">
                CAMERA INACTIVE
              </div>
            )}
          </div>
        </div>

        <div className="w-full lg:w-64 shrink-0 flex flex-col gap-4">
          <div className="bg-gray-900 rounded-xl border border-green-500/30 p-4">
            <div className="text-xs text-green-400/50 mb-2">CONTROLS</div>
            
            <select 
              value={selectedDevice} 
              onChange={e => setSelectedDevice(e.target.value)}
              disabled={active}
              className="w-full bg-gray-800 border border-green-500/30 rounded p-2 text-xs text-green-400 mb-3 truncate"
            >
              {devices.map(d => (
                <option key={d.deviceId} value={d.deviceId}>{d.label || `Camera ${d.deviceId.slice(0,5)}`}</option>
              ))}
            </select>

            {active ? (
              <button onClick={stopCamera} className="w-full px-4 py-2 bg-red-600 hover:bg-red-700 text-black font-bold text-xs rounded transition-all">
                STOP CAMERA
              </button>
            ) : (
              <button onClick={startCamera} className="w-full px-4 py-2 bg-green-600 hover:bg-green-700 text-black font-bold text-xs rounded transition-all">
                START CAMERA
              </button>
            )}
          </div>

          <div className="bg-gray-900 rounded-xl border border-green-500/30 p-4">
            <div className="text-xs text-green-400/50 mb-3">DETECTIONS</div>
            <div className="flex items-center justify-between mb-2">
              <span className="text-sm text-blue-400 font-bold">PERSONS</span>
              <span className="text-xl text-blue-400 font-bold">{stats.persons}</span>
            </div>
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm text-red-400 font-bold">WEAPONS</span>
              <span className="text-xl text-red-400 font-bold">{stats.weapons}</span>
            </div>
            <div className="pt-3 border-t border-green-500/20 text-xs text-green-400/40">
              Latency: {stats.latency > 0 ? `${stats.latency}ms` : "—"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
