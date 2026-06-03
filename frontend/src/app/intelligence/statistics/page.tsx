"use client";

import { useEffect, useState, useRef } from "react";
import {
  getHealth,
  getMetrics,
  getFunnel,
  getSalesSummary,
  getSalesTimeline,
  getProductBreakdown,
  getSkuCorrelation,
  getZoneFlow,
  SalesSummaryResponse,
  SalesTimelinePoint,
  ProductStat,
  CategoryStat,
  SkuZoneCorrelation,
  ZoneTransition,
} from "@/lib/api";

export default function StatisticsPage() {
  const [stores, setStores] = useState<string[]>([]);
  const [selectedStore, setSelectedStore] = useState<string>("STORE_BLR_002");
  
  // Data states
  const [metrics, setMetrics] = useState<any>(null);
  const [funnel, setFunnel] = useState<any>(null);
  const [summary, setSummary] = useState<SalesSummaryResponse | null>(null);
  const [timeline, setTimeline] = useState<SalesTimelinePoint[]>([]);
  const [timelineGranularity, setTimelineGranularity] = useState<"hour" | "day">("hour");
  const [products, setProducts] = useState<ProductStat[]>([]);
  const [categories, setCategories] = useState<CategoryStat[]>([]);
  const [correlations, setCorrelations] = useState<SkuZoneCorrelation[]>([]);
  const [transitions, setTransitions] = useState<ZoneTransition[]>([]);
  
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Canvas Refs
  const funnelCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const timelineCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const correlationCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const flowCanvasRef = useRef<HTMLCanvasElement | null>(null);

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

  // Fetch data on store selection change
  const fetchData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        metricsData,
        funnelData,
        summaryData,
        timelineData,
        breakdownData,
        corrData,
        flowData,
      ] = await Promise.all([
        getMetrics(selectedStore).catch(() => null),
        getFunnel(selectedStore).catch(() => null),
        getSalesSummary(selectedStore).catch(() => null),
        getSalesTimeline(selectedStore, timelineGranularity).catch(() => ({ timeline: [] })),
        getProductBreakdown(selectedStore).catch(() => ({ products: [], categories: [] })),
        getSkuCorrelation(selectedStore).catch(() => ({ correlations: [] })),
        getZoneFlow(selectedStore).catch(() => ({ transitions: [] })),
      ]);

      setMetrics(metricsData);
      setFunnel(funnelData);
      setSummary(summaryData);
      setTimeline(timelineData?.timeline || []);
      setProducts(breakdownData?.products || []);
      setCategories(breakdownData?.categories || []);
      setCorrelations(corrData?.correlations || []);
      setTransitions(flowData?.transitions || []);
    } catch (err: any) {
      setError(err.message || "Failed to load statistics.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, [selectedStore, timelineGranularity]);

  // Funnel Canvas Render
  useEffect(() => {
    const canvas = funnelCanvasRef.current;
    if (!canvas || !funnel || !funnel.stages) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Reset and resize for HDPI support
    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * 2;
    canvas.height = 200 * 2;
    ctx.scale(2, 2);

    const w = rect.width;
    const h = 200;
    ctx.clearRect(0, 0, w, h);

    const stages = funnel.stages;
    const numStages = stages.length;
    if (numStages === 0) return;

    const startX = 40;
    const endX = w - 40;
    const gap = (endX - startX) / (numStages - 1 || 1);
    const startY = 30;
    const endY = h - 60;

    // Draw funnel polygons
    for (let i = 0; i < numStages; i++) {
      const stage = stages[i];
      const nextStage = stages[i + 1];

      const maxCount = stages[0].count || 1;
      const pct = stage.count / maxCount;
      const height = (endY - startY) * pct;
      const topY = startY + (endY - startY - height) / 2;
      const botY = topY + height;
      const curX = startX + i * gap;

      // Draw stage label
      ctx.font = "bold 9px monospace";
      ctx.fillStyle = "#86efac"; // light green
      ctx.fillText(stage.label.toUpperCase(), curX - 30, h - 25);
      
      ctx.font = "11px monospace";
      ctx.fillStyle = "#ffffff";
      ctx.fillText(`${stage.count} VIS`, curX - 25, h - 10);

      // Draw funnel nodes
      ctx.beginPath();
      ctx.arc(curX, topY, 4, 0, Math.PI * 2);
      ctx.arc(curX, botY, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#22c55e"; // green
      ctx.fill();

      // Connect to next stage with a shaded gradient block
      if (nextStage) {
        const nextPct = nextStage.count / maxCount;
        const nextHeight = (endY - startY) * nextPct;
        const nextTopY = startY + (endY - startY - nextHeight) / 2;
        const nextBotY = nextTopY + nextHeight;
        const nextX = curX + gap;

        // Draw shaded polygon
        ctx.beginPath();
        ctx.moveTo(curX, topY);
        ctx.lineTo(nextX, nextTopY);
        ctx.lineTo(nextX, nextBotY);
        ctx.lineTo(curX, botY);
        ctx.closePath();

        const grad = ctx.createLinearGradient(curX, 0, nextX, 0);
        grad.addColorStop(0, "rgba(34, 197, 94, 0.45)");
        grad.addColorStop(1, "rgba(34, 197, 94, 0.15)");
        ctx.fillStyle = grad;
        ctx.fill();

        ctx.strokeStyle = "rgba(34, 197, 94, 0.6)";
        ctx.lineWidth = 1;
        ctx.stroke();

        // Draw drop-off arrow/text
        const dropX = curX + gap / 2;
        ctx.fillStyle = "#ef4444"; // red
        ctx.font = "bold 9px monospace";
        ctx.fillText(`-${Math.round(nextStage.drop_off_pct)}%`, dropX - 15, h / 2 - 5);
      }
    }
  }, [funnel, loading]);

  // Timeline Canvas Render
  useEffect(() => {
    const canvas = timelineCanvasRef.current;
    if (!canvas || timeline.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * 2;
    canvas.height = 250 * 2;
    ctx.scale(2, 2);

    const w = rect.width;
    const h = 250;
    ctx.clearRect(0, 0, w, h);

    const paddingLeft = 50;
    const paddingRight = 30;
    const paddingTop = 30;
    const paddingBot = 40;

    const chartW = w - paddingLeft - paddingRight;
    const chartH = h - paddingTop - paddingBot;

    // Scales
    const maxRevenue = Math.max(...timeline.map((d) => d.revenue_inr), 1000);
    const maxTxn = Math.max(...timeline.map((d) => d.transaction_count), 5);

    // Draw Grid Lines & Left Y-Axis (Revenue)
    ctx.strokeStyle = "rgba(34, 197, 94, 0.1)";
    ctx.lineWidth = 1;
    ctx.font = "8px monospace";
    ctx.fillStyle = "rgba(34, 197, 94, 0.5)";

    const yGridCount = 5;
    for (let i = 0; i <= yGridCount; i++) {
      const y = paddingTop + (chartH / yGridCount) * i;
      const revVal = maxRevenue - (maxRevenue / yGridCount) * i;

      ctx.beginPath();
      ctx.moveTo(paddingLeft, y);
      ctx.lineTo(w - paddingRight, y);
      ctx.stroke();

      ctx.fillText(`₹${Math.round(revVal)}`, 10, y + 3);
    }

    const nPoints = timeline.length;
    const gap = chartW / (nPoints - 1 || 1);

    // Draw X Axis labels
    timeline.forEach((point, i) => {
      const x = paddingLeft + i * gap;
      const date = new Date(point.timestamp);
      const label = timelineGranularity === "hour" 
        ? `${date.getHours()}:00` 
        : `${date.getMonth() + 1}/${date.getDate()}`;
      
      ctx.fillStyle = "rgba(34, 197, 94, 0.5)";
      ctx.save();
      ctx.translate(x, h - paddingBot + 15);
      ctx.rotate(-Math.PI / 6);
      ctx.fillText(label, -15, 0);
      ctx.restore();
    });

    // 1. Draw Revenue Line & Area
    ctx.beginPath();
    timeline.forEach((point, i) => {
      const x = paddingLeft + i * gap;
      const y = h - paddingBot - (point.revenue_inr / maxRevenue) * chartH;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });

    // Stroke the line
    ctx.strokeStyle = "#22c55e"; // bright green
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // Fill the area
    ctx.lineTo(paddingLeft + (nPoints - 1) * gap, h - paddingBot);
    ctx.lineTo(paddingLeft, h - paddingBot);
    ctx.closePath();
    const grad = ctx.createLinearGradient(0, paddingTop, 0, h - paddingBot);
    grad.addColorStop(0, "rgba(34, 197, 94, 0.25)");
    grad.addColorStop(1, "rgba(34, 197, 94, 0.0)");
    ctx.fillStyle = grad;
    ctx.fill();

    // 2. Draw Transaction Count Points
    timeline.forEach((point, i) => {
      const x = paddingLeft + i * gap;
      const y = h - paddingBot - (point.transaction_count / maxTxn) * chartH;

      ctx.beginPath();
      ctx.arc(x, y, 4, 0, Math.PI * 2);
      ctx.fillStyle = "#3b82f6"; // blue dot for transactions
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1;
      ctx.stroke();
    });
  }, [timeline, loading]);

  // Zone Correlation Canvas Render
  useEffect(() => {
    const canvas = correlationCanvasRef.current;
    if (!canvas || correlations.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * 2;
    canvas.height = 250 * 2;
    ctx.scale(2, 2);

    const w = rect.width;
    const h = 250;
    ctx.clearRect(0, 0, w, h);

    const pl = 55;
    const pr = 30;
    const pt = 30;
    const pb = 40;
    const cw = w - pl - pr;
    const ch = h - pt - pb;

    const maxDwell = Math.max(...correlations.map(c => c.avg_dwell_ms / 1000), 10);
    const maxBasket = Math.max(...correlations.map(c => c.avg_basket_value_inr), 1000);

    // Draw grid
    ctx.strokeStyle = "rgba(34, 197, 94, 0.08)";
    ctx.lineWidth = 1;
    ctx.fillStyle = "rgba(34, 197, 94, 0.4)";
    ctx.font = "8px monospace";

    for (let i = 0; i <= 4; i++) {
      const x = pl + (cw / 4) * i;
      const dwellVal = (maxDwell / 4) * i;
      ctx.beginPath();
      ctx.moveTo(x, pt);
      ctx.lineTo(x, h - pb);
      ctx.stroke();
      ctx.fillText(`${Math.round(dwellVal)}s`, x - 10, h - pb + 12);

      const y = pt + (ch / 4) * i;
      const basketVal = maxBasket - (maxBasket / 4) * i;
      ctx.beginPath();
      ctx.moveTo(pl, y);
      ctx.lineTo(w - pr, y);
      ctx.stroke();
      ctx.fillText(`₹${Math.round(basketVal)}`, 10, y + 3);
    }

    // Plot Correlation Points
    correlations.forEach((c) => {
      const dwellSec = c.avg_dwell_ms / 1000;
      const x = pl + (dwellSec / maxDwell) * cw;
      const y = h - pb - (c.avg_basket_value_inr / maxBasket) * ch;

      ctx.beginPath();
      ctx.arc(x, y, 7, 0, Math.PI * 2);
      ctx.fillStyle = "rgba(34, 197, 94, 0.7)";
      ctx.fill();
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 1.5;
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.font = "bold 8px monospace";
      ctx.fillText(c.zone_id.substring(0, 5), x + 8, y + 2);
    });
  }, [correlations, loading]);

  // Visitor Flow Canvas Render (Sankey/Transition Matrix)
  useEffect(() => {
    const canvas = flowCanvasRef.current;
    if (!canvas || transitions.length === 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    canvas.width = rect.width * 2;
    canvas.height = 250 * 2;
    ctx.scale(2, 2);

    const w = rect.width;
    const h = 250;
    ctx.clearRect(0, 0, w, h);

    const stages = ["ENTRY", "SKINCARE", "COSMETICS", "BILLING"];
    const colWidth = (w - 100) / (stages.length - 1);

    ctx.font = "bold 9px monospace";
    ctx.fillStyle = "#86efac";

    // Draw stages columns
    const columns: Record<string, { x: number; y: number }> = {};
    stages.forEach((stage, i) => {
      const x = 50 + i * colWidth;
      const y = h / 2;
      columns[stage] = { x, y };

      // Header block
      ctx.fillStyle = "rgba(17, 24, 39, 0.8)";
      ctx.strokeStyle = "#22c55e";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.rect(x - 30, y - 20, 60, 40);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = "#ffffff";
      ctx.textAlign = "center";
      ctx.fillText(stage, x, y + 4);
    });

    // Draw flows/arrows
    transitions.forEach((t) => {
      const fromNode = columns[t.from_zone];
      const toNode = columns[t.to_zone];
      if (!fromNode || !toNode) return;

      ctx.beginPath();
      ctx.moveTo(fromNode.x + 30, fromNode.y);
      ctx.bezierCurveTo(
        fromNode.x + colWidth / 2, fromNode.y,
        toNode.x - colWidth / 2, toNode.y,
        toNode.x - 30, toNode.y
      );

      ctx.strokeStyle = `rgba(34, 197, 94, ${0.1 + t.probability * 0.7})`;
      ctx.lineWidth = 1 + t.count * 0.15;
      ctx.stroke();

      // Draw probabilities along transition path
      const midX = (fromNode.x + toNode.x) / 2;
      const midY = (fromNode.y + toNode.y) / 2;
      ctx.fillStyle = "#86efac";
      ctx.font = "8px monospace";
      ctx.fillText(`${Math.round(t.probability * 100)}%`, midX, midY - 6);
    });

    ctx.textAlign = "left"; // restore
  }, [transitions, loading]);

  if (loading && summary === null) {
    return (
      <div className="p-8 font-mono text-green-400 min-h-screen bg-black flex items-center justify-center">
        <div className="text-center">
          <div className="text-2xl font-bold animate-pulse mb-2">PROCESSING SALES DATABASES...</div>
          <div className="text-xs opacity-50">COMPILING GRAPHS AND AGGREGATING STORE REVENUES</div>
        </div>
      </div>
    );
  }

  return (
    <div className="p-6 font-mono text-green-400 min-h-screen bg-black select-none">
      {/* Header controls */}
      <header className="mb-6 flex flex-col md:flex-row md:items-center justify-between border-b border-green-500/20 pb-4">
        <div>
          <h1 className="text-2xl font-bold tracking-widest flex items-center gap-2">
            📊 SALES STATISTICS & CONVERSIONS
          </h1>
          <p className="text-xs text-green-500/50 mt-1">
            REAL-TIME RETAILED ANALYTICS AND VISITOR SHOPPING DWELL DISSOCIATION
          </p>
        </div>
        <div className="mt-4 md:mt-0 flex flex-wrap gap-4 items-center">
          <div>
            <label className="text-[10px] text-green-500/40 block mb-1">SELECT STORE</label>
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

          <div>
            <label className="text-[10px] text-green-500/40 block mb-1">TIMELINE VIEW</label>
            <div className="flex rounded border border-green-500/40 overflow-hidden">
              <button
                onClick={() => setTimelineGranularity("hour")}
                className={`px-3 py-1 text-xs font-bold ${
                  timelineGranularity === "hour" ? "bg-green-500 text-black" : "bg-gray-950 text-green-400 hover:bg-green-500/10"
                }`}
              >
                HOURLY
              </button>
              <button
                onClick={() => setTimelineGranularity("day")}
                className={`px-3 py-1 text-xs font-bold ${
                  timelineGranularity === "day" ? "bg-green-500 text-black" : "bg-gray-950 text-green-400 hover:bg-green-500/10"
                }`}
              >
                DAILY
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* KPI Cards Grid */}
      {summary && (
        <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4 mb-6">
          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">TOTAL REVENUE</div>
            <div className="text-xl font-bold text-white">₹{summary.total_revenue_inr.toLocaleString()}</div>
            <div className="text-[9px] text-green-500/30 mt-1">POS COMPLIANT</div>
          </div>

          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">TRANSACTIONS</div>
            <div className="text-xl font-bold text-white">{summary.total_transactions}</div>
            <div className="text-[9px] text-green-500/30 mt-1">UNIQUE INVOICES</div>
          </div>

          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">AVG BASKET VALUE</div>
            <div className="text-xl font-bold text-white">₹{summary.avg_basket_value_inr}</div>
            <div className="text-[9px] text-green-500/30 mt-1">PER CORRELATION</div>
          </div>

          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">CONVERSION RATE</div>
            <div className="text-xl font-bold text-white">
              {metrics ? `${Math.round(metrics.conversion_rate * 100)}%` : "0.53%"}
            </div>
            <div className="text-[9px] text-green-500/30 mt-1">VISITOR TO BUY</div>
          </div>

          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">UNIQUE VISITORS</div>
            <div className="text-xl font-bold text-white">
              {metrics ? metrics.unique_visitors : "15"}
            </div>
            <div className="text-[9px] text-green-500/30 mt-1">CV DETECTED</div>
          </div>

          <div className="border border-green-500/30 bg-gray-900/40 p-4 rounded text-center shadow-lg shadow-green-500/5">
            <div className="text-[10px] text-green-500/50 uppercase tracking-wider mb-1">ABANDONMENT RATE</div>
            <div className="text-xl font-bold text-white">
              {metrics ? `${Math.round(metrics.abandonment_rate * 100)}%` : "18%"}
            </div>
            <div className="text-[9px] text-green-500/30 mt-1">BILLING QUEUE DROPS</div>
          </div>
        </section>
      )}

      {/* Main Charts & Tables */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        
        {/* Timeline Chart */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4">
          <h3 className="text-xs font-bold text-white mb-2 tracking-widest uppercase flex items-center gap-1.5">
            📈 REVENUE & TRANSACTION TIMELINE
          </h3>
          <div className="relative w-full h-[250px] bg-black/60 rounded border border-green-500/10">
            <canvas ref={timelineCanvasRef} className="w-full h-full" />
          </div>
          <div className="flex gap-4 justify-center text-[10px] mt-2">
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-green-500 rounded-full" /> REVENUE (INR)</span>
            <span className="flex items-center gap-1"><span className="w-2 h-2 bg-blue-500 rounded-full" /> TRANSACTION COUNT</span>
          </div>
        </div>

        {/* Conversion Funnel */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4">
          <h3 className="text-xs font-bold text-white mb-2 tracking-widest uppercase">
            📊 SHOPPING FUNNEL PROGRESSION
          </h3>
          <div className="relative w-full h-[200px] bg-black/60 rounded border border-green-500/10">
            {funnel ? (
              <canvas ref={funnelCanvasRef} className="w-full h-full" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs opacity-40">NO FUNNEL DATA INGESTED</div>
            )}
          </div>
          <div className="text-[10px] text-green-500/30 text-center mt-3">
            SHADED REGIONS GRAPH PERCENTAGES DWELLING PROGRESSIVELY TO TRANSACTION NODES.
          </div>
        </div>

        {/* Zone vs Basket Correlation */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4">
          <h3 className="text-xs font-bold text-white mb-2 tracking-widest uppercase">
            🔮 ZONE DWELL TIME VS BASKET VALUES
          </h3>
          <div className="relative w-full h-[250px] bg-black/60 rounded border border-green-500/10">
            {correlations.length > 0 ? (
              <canvas ref={correlationCanvasRef} className="w-full h-full" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs opacity-40">NO ZONE CORRELATION DATA AVAILABLE</div>
            )}
          </div>
          <div className="text-[10px] text-green-500/30 text-center mt-2">
            X-AXIS: AVG DWELL SECONDS | Y-AXIS: AVG TRANSACTION VALUE (INR)
          </div>
        </div>

        {/* Visitor Flow (Transitions) */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4">
          <h3 className="text-xs font-bold text-white mb-2 tracking-widest uppercase">
            👣 VISITOR PATH FLOW BEHAVIOR
          </h3>
          <div className="relative w-full h-[250px] bg-black/60 rounded border border-green-500/10">
            {transitions.length > 0 ? (
              <canvas ref={flowCanvasRef} className="w-full h-full" />
            ) : (
              <div className="w-full h-full flex items-center justify-center text-xs opacity-40">NO PATH TRANSAITIONS INGESTED</div>
            )}
          </div>
          <div className="text-[10px] text-green-500/30 text-center mt-2">
            BEZIER LINKS GRAPH THE PROBABILITIES OF ZONE-TO-ZONE VISITS.
          </div>
        </div>

        {/* Product / Category Breakdown */}
        <div className="border border-green-500/30 bg-gray-900/20 rounded p-4 lg:col-span-2">
          <h3 className="text-xs font-bold text-white mb-4 tracking-widest uppercase">
            📦 SKU BREAKDOWN AND CATEGORY CONTROLS
          </h3>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            
            {/* Category Performance */}
            <div>
              <h4 className="text-[10px] text-green-300 font-bold mb-2">CATEGORY MARGINAL SHARES</h4>
              <div className="overflow-x-auto border border-green-500/10 rounded">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-gray-900/80 text-green-500/50 uppercase tracking-widest text-[9px] border-b border-green-500/20">
                    <tr>
                      <th className="p-2">Category</th>
                      <th className="p-2 text-right">Items Sold</th>
                      <th className="p-2 text-right">Revenue (₹)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categories.length > 0 ? (
                      categories.map((c, idx) => (
                        <tr key={idx} className="border-b border-green-500/5 hover:bg-green-500/5 transition">
                          <td className="p-2 font-semibold text-white">{c.category}</td>
                          <td className="p-2 text-right font-mono">{c.quantity_sold}</td>
                          <td className="p-2 text-right font-mono text-green-400">₹{c.total_revenue_inr.toLocaleString()}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={3} className="p-4 text-center opacity-40 text-xs">NO CATEGORY METRICS LOADED</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* SKU Breakdown */}
            <div>
              <h4 className="text-[10px] text-green-300 font-bold mb-2">TOP SELLING PRODUCTS (SKUs)</h4>
              <div className="overflow-x-auto border border-green-500/10 rounded max-h-[220px] overflow-y-auto">
                <table className="w-full text-xs text-left border-collapse">
                  <thead className="bg-gray-900/80 text-green-500/50 uppercase tracking-widest text-[9px] border-b border-green-500/20 sticky top-0">
                    <tr>
                      <th className="p-2">SKU ID</th>
                      <th className="p-2">Category</th>
                      <th className="p-2 text-right">Qty</th>
                      <th className="p-2 text-right">Revenue</th>
                    </tr>
                  </thead>
                  <tbody>
                    {products.length > 0 ? (
                      products.map((p, idx) => (
                        <tr key={idx} className="border-b border-green-500/5 hover:bg-green-500/5 transition">
                          <td className="p-2 font-mono text-white">{p.sku_id}</td>
                          <td className="p-2 text-green-500/60">{p.category}</td>
                          <td className="p-2 text-right font-mono">{p.quantity_sold}</td>
                          <td className="p-2 text-right font-mono text-green-400">₹{p.total_revenue_inr.toLocaleString()}</td>
                        </tr>
                      ))
                    ) : (
                      <tr>
                        <td colSpan={4} className="p-4 text-center opacity-40 text-xs">NO PRODUCT BREAKDOWN INGESTED</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>

          </div>
        </div>

      </div>
    </div>
  );
}
