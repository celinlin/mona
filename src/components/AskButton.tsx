"use client";
import { useShell, type AssistantScope } from "./Shell";

export function AskButton({ q, label = "Analyser", scope, variant = "outline" }: { q?: string; label?: string; scope?: AssistantScope; variant?: "outline" | "link" }) {
  const { askAssistant } = useShell();
  if (variant === "link")
    return (
      <button onClick={() => askAssistant(q, scope)} className="text-[12px] text-ink-2 underline decoration-line underline-offset-2 hover:text-ink">
        {label}
      </button>
    );
  return (
    <button onClick={() => askAssistant(q, scope)} className="inline-flex items-center h-8 px-3 rounded-md border border-line bg-surface text-[13px] text-ink-2 hover:text-ink hover:border-line-strong transition-colors">
      {label}
    </button>
  );
}
