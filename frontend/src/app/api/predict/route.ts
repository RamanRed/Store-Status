import { NextRequest, NextResponse } from "next/server";

// PREDICT_URL can be overridden in docker-compose environment for external inference
// Falls back to internal FastAPI service
const FASTAPI_BASE =
  process.env.API_BASE_URL_INTERNAL ?? "http://localhost:8000";

const PREDICT_URL =
  process.env.PREDICT_URL ?? `${FASTAPI_BASE}/api/v1/predict/frame`;

export async function POST(req: NextRequest) {
  try {
    const body = await req.text();

    const response = await fetch(PREDICT_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // Keep ngrok bypass header for when PREDICT_URL is an external ngrok endpoint
        "ngrok-skip-browser-warning": "true",
      },
      body,
      cache: "no-store",
    });

    if (!response.ok) {
      console.error("Upstream predict error:", response.status, await response.text());
      return NextResponse.json({ error: "Upstream service error" }, { status: 502 });
    }

    const data = await response.json();
    return NextResponse.json(data);

  } catch (err) {
    console.error("/api/predict proxy error:", err);
    return NextResponse.json({ error: "Upstream request failed" }, { status: 502 });
  }
}

export const dynamic = "force-dynamic";
