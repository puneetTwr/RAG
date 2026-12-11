import type { NextConfig } from "next";

const API_URL = process.env.API_URL ?? "http://localhost:4000";

const nextConfig: NextConfig = {
  // The browser only ever talks to this origin; /api is proxied to Express.
  // Same origin means the httpOnly session cookie works with no CORS setup.
  async rewrites() {
    return [{ source: "/api/:path*", destination: `${API_URL}/api/:path*` }];
  },
  // Don't gzip responses: compression buffers the chat SSE stream.
  compress: false,
  poweredByHeader: false,
  // Uploads (up to 25 MB) pass through this server; never truncate them.
  experimental: { proxyClientMaxBodySize: "30mb" },
};

export default nextConfig;
