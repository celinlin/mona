import "server-only";
import { q } from "../db";

/** Persists one verification result (visible in the Data Health center). Never throws. */
export async function recordCheck(domain: string, subject: string, checkType: string, status: "pass" | "warn" | "fail", message: string, details?: unknown) {
  try {
    await q("insert into data_checks (domain, subject, check_type, status, message, details) values ($1,$2,$3,$4,$5,$6::jsonb)", [
      domain,
      subject,
      checkType,
      status,
      message,
      details === undefined ? null : JSON.stringify(details),
    ]);
  } catch {
    /* verification logging must not break ingestion */
  }
}
