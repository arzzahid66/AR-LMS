import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The generated API client is a workspace package shipped as TypeScript source.
  transpilePackages: ["@fss/api-client"],
  // The parent alerts service worker (public/sw.js): always the newest one, and nothing it may load
  // from elsewhere (Next.js PWA guide).
  async headers() {
    return [
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
