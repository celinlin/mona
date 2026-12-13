import { STATUS_LABEL, type VerificationStatus } from "@/lib/verification";

const TONE: Record<string, string> = {
  primary: "text-ink-2",
  cross_checked: "text-up",
  secondary: "text-ink-3",
  calculated: "text-info",
  estimate: "text-warn",
  conflicting: "text-down",
  stale: "text-warn",
  unavailable: "text-down",
};

/** Verification status shown next to a value (with the reason in a tooltip). */
export function StatusTag({ status, note, compact = false }: { status: string; note?: string | null; compact?: boolean }) {
  const label = STATUS_LABEL[status as VerificationStatus] ?? status;
  if (compact && (status === "primary" || status === "secondary") && !note) return null;
  return (
    <span title={note ?? label} className={`inline-flex items-center gap-1 ${compact ? "text-[10.5px]" : "text-[11.5px]"} ${TONE[status] ?? "text-ink-3"}`}>
      <span aria-hidden className="inline-block w-1 h-1 rounded-full bg-current" />
      {label}
    </span>
  );
}
