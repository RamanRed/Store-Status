// src/lib/api.ts — Typed API client for the Store Intelligence backend

export const API_BASE =
  typeof window !== "undefined"
    ? "/api/v1"
    : (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1");

// ─────────────────────────────────────────────────────────────────────────────
// Core types
// ─────────────────────────────────────────────────────────────────────────────

export interface ZoneDwell { zone_id: string; avg_dwell_ms: number; }

export interface MetricsResponse {
  store_id: string;
  unique_visitors: number;
  avg_dwell_per_zone: ZoneDwell[];
  queue_depth_current: number;
  abandonment_rate: number;
  conversion_rate: number;
  correlated_purchases: number;
  data_confidence: "HIGH" | "LOW";
}

export interface FunnelStage {
  stage: string;
  label: string;
  count: number;
  drop_off_pct: number;
}

export interface FunnelResponse {
  store_id: string;
  stages: FunnelStage[];
  total_entries: number;
  total_purchases: number;
}

export interface Anomaly {
  anomaly_type: string;
  severity: "INFO" | "WARN" | "CRITICAL";
  detail: string;
  suggested_action: string;
  detected_at: string;
  metadata: Record<string, unknown>;
}

export interface AnomalyResponse {
  store_id: string;
  anomalies: Anomaly[];
  checked_at: string;
}

export interface StoreHealth {
  store_id: string;
  last_event_timestamp: string | null;
  lag_minutes: number;
  feed_status: "OK" | "STALE_FEED";
}

export interface HealthResponse {
  status: string;
  stores: StoreHealth[];
  total_events: number;
  checked_at: string;
}

export interface CameraOut {
  camera_id: string;
  store_id: string;
  camera_type: "entry" | "floor" | "billing";
  source_type: "webcam" | "rtsp" | "http" | "video_file";
  label: string | null;
  video_source: string;
  timezone: string;
  clip_start_time: string | null;
  is_active: boolean;
  is_paused: boolean;
  pause_frame: number | null;
  pause_reason: string | null;
  connection_status: "unknown" | "connected" | "disconnected";
  last_connected_at: string | null;
  added_at: string;
  updated_at: string;
}

export interface CameraIn {
  camera_id: string;
  store_id: string;
  camera_type: "entry" | "floor" | "billing";
  source_type?: "webcam" | "rtsp" | "http" | "video_file";
  label?: string;
  video_source: string;
  timezone?: string;
  clip_start_time?: string;
  is_active?: boolean;
}

export interface ConnectionTestResult {
  success: boolean;
  width?: number;
  height?: number;
  source_type?: string;
  error?: string;
}

export interface SystemLogOut {
  log_id: number;
  logged_at: string;
  level: string;
  service: string;
  component: string | null;
  store_id: string | null;
  camera_id: string | null;
  trace_id: string | null;
  message: string;
  metadata: Record<string, unknown> | null;
}

export interface HeatmapZone {
  zone_id: string;
  visit_frequency: number;
  avg_dwell: number;
}

export interface HeatmapResponse {
  store_id: string;
  heatmap: HeatmapZone[];
  data_confidence: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// Analytics types
// ─────────────────────────────────────────────────────────────────────────────

export interface TrafficDistributionPoint { timestamp: string; unique_visitors: number; }
export interface TrafficResponse { store_id: string; granularity: string; traffic_distribution: TrafficDistributionPoint[]; peak_hour: string | null; }
export interface ZoneTransition { from_zone: string; to_zone: string; count: number; probability: number; }
export interface ZoneFlowResponse { store_id: string; transitions: ZoneTransition[]; }
export interface SkuZoneCorrelation { zone_id: string; avg_dwell_ms: number; avg_basket_value_inr: number; }
export interface SkuCorrelationResponse { store_id: string; correlations: SkuZoneCorrelation[]; }
export interface VisitPatternsResponse { store_id: string; unique_visitors: number; repeat_visitors_count: number; repeat_visitor_ratio: number; avg_session_duration_minutes: number; }

// ─────────────────────────────────────────────────────────────────────────────
// Fetch helper
// ─────────────────────────────────────────────────────────────────────────────

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    headers: { "Content-Type": "application/json" },
    ...init,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`API ${res.status}: ${body}`);
  }
  return res.json() as Promise<T>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Core API functions
// ─────────────────────────────────────────────────────────────────────────────

export const getHealth    = () => apiFetch<HealthResponse>("/health");
export const getMetrics   = (id: string) => apiFetch<MetricsResponse>(`/stores/${id}/metrics`);
export const getFunnel    = (id: string) => apiFetch<FunnelResponse>(`/stores/${id}/funnel`);
export const getAnomalies = (id: string) => apiFetch<AnomalyResponse>(`/stores/${id}/anomalies`);
export const getHeatmap   = (id: string) => apiFetch<HeatmapResponse>(`/stores/${id}/heatmap`);

// ─────────────────────────────────────────────────────────────────────────────
// Camera API functions
// ─────────────────────────────────────────────────────────────────────────────

export const getCameras = (storeId?: string) =>
  apiFetch<CameraOut[]>(`/cameras${storeId ? `?store_id=${storeId}` : ""}`);

export interface WeaponAlert {
  id: string;
  alert_type: string;
  store_id: string;
  camera_id: string;
  timestamp: string;
  confidence: number;
  frame_number: number;
  bbox: number[];
  received_at: string;
}

export const getAlerts = () => apiFetch<WeaponAlert[]>("/alerts");

export const registerCamera = (data: CameraIn) =>
  apiFetch<CameraOut>("/cameras", { method: "POST", body: JSON.stringify(data) });

export const updateCamera = (id: string, data: Partial<CameraIn>) =>
  apiFetch<CameraOut>(`/cameras/${id}`, { method: "PATCH", body: JSON.stringify(data) });

export const deactivateCamera = (id: string) =>
  fetch(`${API_BASE}/cameras/${id}`, { method: "DELETE" });

export const pauseCamera = (id: string, reason: string) =>
  apiFetch<CameraOut>(`/cameras/${id}/pause`, {
    method: "POST",
    body: JSON.stringify({ reason }),
  });

export const resumeCamera = (id: string) =>
  apiFetch<CameraOut>(`/cameras/${id}/resume`, { method: "POST" });

/**
 * Returns the URL to the latest JPEG snapshot for a camera.
 * The t= cache-buster must be appended dynamically at call site so it refreshes.
 * Bypasses Next.js proxy to prevent buffering/blackout issues.
 */
export const getSnapshotUrl = (id: string) => {
  const base = typeof window !== "undefined"
    ? `http://${window.location.hostname}:8000/api/v1`
    : (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1");
  return `${base}/cameras/${id}/snapshot`;
};

/**
 * Returns the MJPEG live stream URL for a camera.
 * Use directly as <img src={getCameraStreamUrl(id)} /> — browser handles MJPEG natively.
 * Bypasses Next.js proxy to prevent buffering/blackout issues.
 */
export const getCameraStreamUrl = (id: string) => {
  const base = typeof window !== "undefined"
    ? `http://${window.location.hostname}:8000/api/v1`
    : (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000/api/v1");
  return `${base}/cameras/${id}/stream`;
};

/**
 * Opens the video source via OpenCV on the backend, captures one frame,
 * and returns the resolution and connection result.
 */
export const testCameraConnection = (id: string) =>
  apiFetch<ConnectionTestResult>(`/cameras/${id}/test-connection`, {
    method: "POST",
  });

// ─────────────────────────────────────────────────────────────────────────────
// Logs API
// ─────────────────────────────────────────────────────────────────────────────

export const getLogs = (p?: { store_id?: string; level?: string; limit?: number }) => {
  const qs = new URLSearchParams();
  if (p?.store_id) qs.set("store_id", p.store_id);
  if (p?.level)    qs.set("level", p.level);
  if (p?.limit)    qs.set("limit", String(p.limit));
  const q = qs.toString();
  return apiFetch<SystemLogOut[]>(`/logs${q ? `?${q}` : ""}`);
};

// ─────────────────────────────────────────────────────────────────────────────
// Deep analytics API functions
// ─────────────────────────────────────────────────────────────────────────────

export const getTraffic = (id: string, granularity: "hour" | "day" = "hour") =>
  apiFetch<TrafficResponse>(`/stores/${id}/traffic?granularity=${granularity}`);

export const getZoneFlow = (id: string) =>
  apiFetch<ZoneFlowResponse>(`/stores/${id}/zone-flow`);

export const getSkuCorrelation = (id: string) =>
  apiFetch<SkuCorrelationResponse>(`/stores/${id}/sku-correlation`);

export const getVisitPatterns = (id: string) =>
  apiFetch<VisitPatternsResponse>(`/stores/${id}/visit-patterns`);

// ─────────────────────────────────────────────────────────────────────────────
// Weapon Detection types & API
// ─────────────────────────────────────────────────────────────────────────────

export interface PredictFrameResult {
  persons: { bbox: number[]; confidence: number; is_staff: boolean }[];
  weapons: { bbox: number[]; confidence: number }[];
  frame_width: number;
  frame_height: number;
}

export const predictFrame = async (blob: Blob): Promise<PredictFrameResult> => {
  const form = new FormData();
  form.append('frame', blob, 'frame.jpg');
  const res = await fetch(`${API_BASE}/predict/frame`, { method: 'POST', body: form });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`API ${res.status}: ${body}`);
  }
  return res.json() as Promise<PredictFrameResult>;
};

// ─────────────────────────────────────────────────────────────────────────────
// Enhanced features statistics, validation & exports
// ─────────────────────────────────────────────────────────────────────────────

export interface SalesSummaryResponse {
  store_id: string;
  total_revenue_inr: number;
  total_transactions: number;
  avg_basket_value_inr: number;
  max_basket_value_inr: number;
  min_basket_value_inr: number;
  total_items_sold: number;
}

export interface SalesTimelinePoint {
  timestamp: string;
  transaction_count: number;
  revenue_inr: number;
}

export interface SalesTimelineResponse {
  store_id: string;
  granularity: "hour" | "day";
  timeline: SalesTimelinePoint[];
}

export interface ProductStat {
  sku_id: string;
  category: string;
  quantity_sold: number;
  total_revenue_inr: number;
  avg_unit_price_inr: number;
}

export interface CategoryStat {
  category: string;
  quantity_sold: number;
  total_revenue_inr: number;
  product_count: number;
}

export interface ProductBreakdownResponse {
  store_id: string;
  products: ProductStat[];
  categories: CategoryStat[];
}

export interface EventLogMetadata {
  queue_depth: number | null;
  sku_zone: string | null;
  session_seq: number;
}

export interface EventLog {
  event_id: string;
  store_id: string;
  camera_id: string;
  visitor_id: string;
  event_type: string;
  timestamp: string;
  zone_id: string | null;
  dwell_ms: number;
  is_staff: boolean;
  confidence: number;
  metadata: EventLogMetadata;
}

export interface EventListResponse {
  store_id: string;
  count: number;
  limit: number;
  offset: number;
  events: EventLog[];
}

export interface ValidationErrorItem {
  event_id: string | null;
  visitor_id: string | null;
  event_type: string | null;
  errors: string[];
}

export interface ValidationReportResponse {
  store_id: string;
  total_events: number;
  fully_valid_count: number;
  invalid_count: number;
  completeness_percentage: Record<string, number>;
  validation_errors: ValidationErrorItem[];
}

export const getSalesSummary = (storeId: string) =>
  apiFetch<SalesSummaryResponse>(`/stores/${storeId}/statistics/sales-summary`);

export const getSalesTimeline = (storeId: string, granularity: "hour" | "day" = "hour") =>
  apiFetch<SalesTimelineResponse>(`/stores/${storeId}/statistics/sales-timeline?granularity=${granularity}`);

export const getProductBreakdown = (storeId: string) =>
  apiFetch<ProductBreakdownResponse>(`/stores/${storeId}/statistics/product-breakdown`);

export const getEvents = (
  storeId: string,
  filters?: { event_type?: string; camera_id?: string; visitor_id?: string; limit?: number; offset?: number }
) => {
  const qs = new URLSearchParams();
  if (filters?.event_type) qs.set("event_type", filters.event_type);
  if (filters?.camera_id)  qs.set("camera_id", filters.camera_id);
  if (filters?.visitor_id) qs.set("visitor_id", filters.visitor_id);
  if (filters?.limit)      qs.set("limit", String(filters.limit));
  if (filters?.offset)     qs.set("offset", String(filters.offset));
  const q = qs.toString();
  return apiFetch<EventListResponse>(`/stores/${storeId}/events${q ? `?${q}` : ""}`);
};

export const validateEvents = (storeId: string) =>
  apiFetch<ValidationReportResponse>(`/stores/${storeId}/events/validate`);

export const getEventsExportUrl = (storeId: string) => `${API_BASE}/stores/${storeId}/events/export`;
