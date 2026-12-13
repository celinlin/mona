import type { MetadataRoute } from "next";
import { SITE_URL } from "@/lib/site";

const PAGES: [string, MetadataRoute.Sitemap[number]["changeFrequency"], number][] = [
  ["/", "hourly", 1],
  ["/markets", "hourly", 0.9],
  ["/companies", "daily", 0.8],
  ["/screener", "weekly", 0.7],
  ["/analytics", "monthly", 0.6],
  ["/lexique", "monthly", 0.6],
  ["/login", "yearly", 0.4],
  ["/confidentialite", "yearly", 0.2],
  ["/cgu", "yearly", 0.2],
];
const COMPANIES = ["AAPL", "MSFT", "NVDA", "AMZN", "GOOGL", "META", "TSLA", "JPM", "V", "LLY"];

export default function sitemap(): MetadataRoute.Sitemap {
  const now = new Date();
  return [
    ...PAGES.map(([p, changeFrequency, priority]) => ({ url: `${SITE_URL}${p}`, lastModified: now, changeFrequency, priority })),
    ...COMPANIES.map((t) => ({ url: `${SITE_URL}/companies/${t}`, lastModified: now, changeFrequency: "weekly" as const, priority: 0.5 })),
  ];
}
