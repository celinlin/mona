"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { RotateCw, Trash2 } from "lucide-react";

export function DocumentActions({ id, status }: { id: number; status: string }) {
  const router = useRouter();
  useEffect(() => {
    if (status !== "queued" && status !== "processing") return;
    const t = setInterval(() => router.refresh(), 2500);
    return () => clearInterval(t);
  }, [status, router]);
  return (
    <>
      <button title="Relancer l'analyse" onClick={async () => { await fetch(`/api/documents/${id}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ reprocess: true }) }); router.refresh(); }} className="inline-flex items-center h-9 px-2.5 rounded-lg border border-line bg-surface text-ink-2"><RotateCw size={14} /></button>
      <button title="Supprimer" onClick={async () => { if (!confirm("Supprimer ce document, ses pages et son index ?")) return; await fetch(`/api/documents/${id}`, { method: "DELETE" }); router.push("/research"); }} className="inline-flex items-center h-9 px-2.5 rounded-lg border border-line bg-surface text-down"><Trash2 size={14} /></button>
    </>
  );
}
