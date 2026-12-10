import type { NextConfig } from "next";

// The dev server's address as the browser sees it, when something else fronts it.
// See DEV_PUBLIC_ORIGIN in the README.
const devPublicOrigin = process.env.DEV_PUBLIC_ORIGIN?.trim();

const nextConfig: NextConfig = {
  output: "standalone",
  outputFileTracingExcludes: {
    '*': ['wasm/**', 'public/wasm/**'],
  },
  allowedDevOrigins: devPublicOrigin ? [new URL(devPublicOrigin).hostname] : [],

  experimental: {
    serverActions: {
      bodySizeLimit: '2mb',
    },
  },
  async headers() {
    return [
      // OAuth consent: a signed-in user is one click from granting access, so no
      // other site may frame these pages (clickjacking). X-Frame-Options covers
      // browsers that predate CSP frame-ancestors.
      {
        source: '/oauth/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
          { key: 'X-Frame-Options', value: 'DENY' },
        ],
      },
      {
        source: '/wasm/:path*',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=31536000, immutable' },
        ],
      },
    ];
  },
  async redirects() {
    return [
      // The TRMNL page moved from /help/trmnl; the plugin listing on trmnl.com still links there.
      { source: '/help/trmnl', destination: '/trmnl', permanent: true },
    ];
  },
  images: {
    remotePatterns: [
      {
        protocol: 'https',
        hostname: 'vehicle-files.prd.usw2.vn.cloud.tesla.com',
        port: '',
        pathname: '/profile_images/**',
      },
    ],
  },
};

export default nextConfig;

// Forced reload timestamp: 1
