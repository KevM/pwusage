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
    const dayCache = [
      { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
    ];
    const svgSandbox = [
      { key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; sandbox" },
    ];
    const denyFraming = [
      { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
      { key: 'X-Frame-Options', value: 'DENY' },
    ];
    return [
      // Baseline for every response. First, so a later path-specific rule can override it.
      // The referrer policy keeps query strings (?callback=, ?to=, OAuth params) off other sites.
      {
        source: '/:path*',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ],
      },
      // An SVG opened directly runs in the app origin: no scripts, no fetches, sandboxed.
      // Inline styles stay allowed (solar-home.svg uses a <style> block).
      { source: '/brand/:file(.*\\.svg)', headers: svgSandbox },
      { source: '/_next/static/media/:file(.*\\.svg)', headers: svgSandbox },
      // OAuth consent: a signed-in user is one click from granting access, so no
      // other site may frame these pages (clickjacking). X-Frame-Options covers
      // browsers that predate CSP frame-ancestors.
      { source: '/oauth/:path*', headers: denyFraming },
      // Sign-in links carry a one-time token in the URL. After the baseline rule, so
      // no-referrer overrides its referrer policy here.
      ...['/sign-in/:path*', '/account/:path*'].map(source => ({
        source,
        headers: [...denyFraming, { key: 'Referrer-Policy', value: 'no-referrer' }],
      })),
      // Brand art and favicons are not content-hashed, so not immutable: a day fresh, then
      // revalidated in the background, keeps repeat page loads off the network.
      { source: '/brand/:path*', headers: dayCache },
      // The same for the root icons that other services link to by fixed URL.
      {
        source: '/:icon(icon\\.png|mcp-icon\\.png|trmnl-icon(?:-\\d+)?\\.png|apple-touch-icon(?:-precomposed)?\\.png|favicon\\.ico)',
        headers: dayCache,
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
      // The profile page became /account at the accounts launch.
      { source: '/profile', destination: '/account', permanent: true },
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
