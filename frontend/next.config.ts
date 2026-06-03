import type { NextConfig } from "next";
import path from "path";

const nextConfig: NextConfig = {
  // Required for Dockerfile.frontend multi-stage build
  output: "standalone",

  outputFileTracingRoot: path.join(__dirname),

  // Don't fail the build on ESLint warnings — only hard type errors block
  eslint: {
    ignoreDuringBuilds: true,
  },

  typescript: {
    ignoreBuildErrors: false,
  },

  async rewrites() {
    return [
      {
        // In Docker: requests to /api/v1/* get proxied to the api container
        // NEXT_PUBLIC_API_URL is set at runtime for client-side fetches
        source: "/api/v1/:path*",
        destination: `${process.env.API_BASE_URL_INTERNAL ?? "http://127.0.0.1:8000"}/api/v1/:path*`,
      },
      {
        // Legacy: proxy the old Flask weapon-detect route
        source: "/api/detect",
        destination: `${process.env.API_BASE_URL_INTERNAL ?? "http://127.0.0.1:8000"}/api/v1/events/ingest`,
      },
    ];
  },
};

export default nextConfig;
