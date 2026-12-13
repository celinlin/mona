import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "exceljs", "unpdf", "mammoth", "jszip"],
  experimental: { serverActions: { bodySizeLimit: "60mb" } },
  poweredByHeader: false,
  // SQL migrations are read at runtime by the embedded database (PGlite) and by npm run db:migrate
  outputFileTracingIncludes: { "/**": ["./supabase/migrations/**/*.sql", "./seed/pg.tar.gz"] },
};

export default nextConfig;
