import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";

process.env.MONA_DB = "memory";
delete process.env.DATABASE_URL;

describe("schedule", () => {
  it("every job cron is declared in the GitHub Actions workflow, and nothing else", async () => {
    const { JOBS } = await import("@/lib/server/jobs/runner");
    const yml = fs.readFileSync(path.join(process.cwd(), ".github/workflows/ingest.yml"), "utf8");
    const declared = [...yml.matchAll(/- cron: "([^"]+)"/g)].map((m) => m[1]).sort();
    const expected = [...new Set(Object.values(JOBS).map((j) => j.cron))].sort();
    expect(declared).toEqual(expected);
  });

  it("nextRun computes the next UTC occurrence", async () => {
    const { nextRun } = await import("@/lib/server/jobs/runner");
    const from = new Date("2026-12-13T10:20:00Z");
    expect(nextRun("17 */3 * * *", from).toISOString()).toBe("2026-12-13T12:17:00.000Z");
    expect(nextRun("41 5,17 * * *", from).toISOString()).toBe("2026-12-13T17:41:00.000Z");
    expect(nextRun("23 4 * * 1", from).toISOString()).toBe("2026-12-14T04:23:00.000Z"); // Monday
  });
});
