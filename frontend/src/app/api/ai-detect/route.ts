import { NextRequest, NextResponse } from 'next/server';

// In Docker the FastAPI service is reachable at http://api:8000
// Locally it's http://localhost:8000
// The Next.js rewrite at /api/v1/* already covers most paths;
// this route specifically forwards live-frame weapon detection calls.
const FASTAPI_BASE =
  process.env.API_BASE_URL_INTERNAL ?? 'http://localhost:8000';

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 30000);

    // Forward to FastAPI — no longer points at the old Flask :5000 server
    const response = await fetch(`${FASTAPI_BASE}/api/v1/events/ingest`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(Array.isArray(body) ? body : [body]),
      signal: controller.signal,
    });

    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`API responded with status: ${response.status}`);
    }

    const result = await response.json();

    if (result.accepted > 0) {
      console.log(`🎯 Ingested ${result.accepted} event(s) | duplicates_skipped=${result.duplicates_skipped}`);
    }

    return NextResponse.json(result);

  } catch (error) {
    console.error('AI Detect route error:', error);

    if (error instanceof Error) {
      if (error.name === 'AbortError') {
        return NextResponse.json(
          { success: false, error: 'Detection timeout — API took too long to respond' },
          { status: 408 }
        );
      }
      if (error.message.includes('ECONNREFUSED') || error.message.includes('fetch')) {
        return NextResponse.json(
          { success: false, error: 'Store Intelligence API is not reachable.' },
          { status: 503 }
        );
      }
    }

    return NextResponse.json(
      {
        success: false,
        error: 'Detection service temporarily unavailable',
        details: error instanceof Error ? error.message : 'Unknown error',
      },
      { status: 500 }
    );
  }
}

export async function GET() {
  try {
    const response = await fetch(`${FASTAPI_BASE}/api/v1/health`, {
      method: 'GET',
      headers: { 'Content-Type': 'application/json' },
    });

    if (!response.ok) throw new Error('API health check failed');

    const result = await response.json();
    return NextResponse.json({
      status: 'healthy',
      api: result,
      timestamp: new Date().toISOString(),
    });

  } catch (error) {
    return NextResponse.json(
      {
        status: 'unhealthy',
        error: 'Store Intelligence API is not reachable',
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }
}
