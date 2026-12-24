import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["@electric-sql/pglite", "@neondatabase/serverless", "@sparticuz/chromium", "playwright-core"],
  outputFileTracingIncludes: {
    "*": ["./db/migrations/**"],
    "/api/deepnets-capture": ["./node_modules/@sparticuz/chromium/bin/**", "./node_modules/playwright-core/**"],
  },
  turbopack: {
    rules: {
      // CSS modules must keep Next's own module handling; only plain CSS goes through the Tailwind loader.
      "*.css": {
        condition: { not: { path: /\.module\.css$/ } },
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  // Keep crawlers from indexing Keel pages.
  async headers() {
    return [
      { source: "/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
    ];
  },
  // Old screens were removed; send old links to the closest new screen.
  async redirects() {
    return [
      { source: "/survival", destination: "/fresh", permanent: false },
      { source: "/locks", destination: "/review", permanent: false },
      { source: "/intel", destination: "/?tab=intel", permanent: false },
      { source: "/intel/:path*", destination: "/?tab=intel", permanent: false },
      { source: "/callouts", destination: "/", permanent: false },
      { source: "/conf80", destination: "/?tab=locked", permanent: false },
      { source: "/keelo", destination: "/", permanent: false },
      { source: "/coverage", destination: "/", permanent: false },
      { source: "/wallet", destination: "/wallets", permanent: false },
      { source: "/wallets/review", destination: "/wallets", permanent: false },
      { source: "/wallets/review/token/:mint", destination: "/tokens/:mint", permanent: false },
    ];
  },
};

export default nextConfig;
