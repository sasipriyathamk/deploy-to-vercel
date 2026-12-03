import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  devIndicators: false,
  serverExternalPackages: ["@electric-sql/pglite", "pg", "@sparticuz/chromium", "puppeteer-core"],
  outputFileTracingIncludes: {
    "/api/chanakya/deepnets": ["./node_modules/@sparticuz/chromium/bin/**"],
    "/api/cron/chanakya-deepnets": ["./node_modules/@sparticuz/chromium/bin/**"],
    "*": ["./db/migrations/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
