import { authMode, currentUser } from "@/lib/server/auth";
import { asUser } from "@/lib/server/db";
import { after } from "next/server";
import { Shell } from "@/components/Shell";
import { ephemeralInstance, hasAnyData, refreshEphemeral } from "@/lib/server/jobs/ephemeral";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  if (ephemeralInstance()) {
    // first visit on a fresh instance: wait for the initial load (a few seconds) rather than show empty pages
    if (!(await hasAnyData())) await refreshEphemeral();
    else after(() => refreshEphemeral());
  }
  const user = await currentUser();
  const unread = user
    ? ((await asUser(user.id, (t) => t.query<{ n: number }>("select count(*)::int n from alert_events where user_id = $1 and read_at is null", [user.id])))[0]?.n ?? 0)
    : 0;
  return (
    <Shell user={user ? { name: user.name || user.email || "Compte" } : null} unread={unread} authAvailable={authMode() !== "none"}>
      {children}
    </Shell>
  );
}
