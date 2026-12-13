import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  serverExternalPackages: ["@electric-sql/pglite", "postgres", "exceljs", "unpdf", "mammoth", "jszip"],
  experimental: { serverActions: { bodySizeLimit: "60mb" } },
  poweredByHeader: false,
};

export default nextConfig;
