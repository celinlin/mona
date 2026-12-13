import type { NextConfig } from "next";

const prod = process.env.NODE_ENV === "production";
// Inline scripts: Next.js bootstrap + theme script. wasm-unsafe-eval: DuckDB-WASM in Analytics.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval'${prod ? "" : " 'unsafe-eval'"} https://va.vercel-scripts.com`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://va.vercel-scripts.com https://vitals.vercel-insights.com",
  "worker-src 'self' blob:",
  "frame-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self' https://*.supabase.co https://accounts.google.com",
  "frame-ancestors 'none'",
  ...(prod ? ["upgrade-insecure-requests"] : []),
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: csp },
  // HTTPS only, for two years, subdomains included (Vercel also redirects http:// to https://)
  ...(prod ? [{ key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains; preload" }] : []),
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
];

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "exceljs", "unpdf", "mammoth", "jszip"],
  experimental: { serverActions: { bodySizeLimit: "60mb" } },
  poweredByHeader: false,
  // metadata always in <head> (not streamed), for every crawler and preview tool
  htmlLimitedBots: /.*/,
  compress: true,
  images: { formats: ["image/avif", "image/webp"] },
  // SQL migrations are read at runtime by the embedded database (PGlite) and by npm run db:migrate
  outputFileTracingIncludes: { "/**": ["./supabase/migrations/**/*.sql", "./seed/pg.tar.gz"] },
  async headers() {
    return [
      { source: "/:path*", headers: securityHeaders },
      { source: "/:file(icon-192.png|icon-512.png|icon.svg|manifest.webmanifest)", headers: [{ key: "Cache-Control", value: "public, max-age=604800, stale-while-revalidate=86400" }] },
    ];
  },
};

export default nextConfig;
