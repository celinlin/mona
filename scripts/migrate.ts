/** Applies supabase/migrations/*.sql to DATABASE_URL (or the local PGlite database). */
import { migrate, pub } from "../src/lib/server/db";
async function main() {
  const db = await pub();
  await migrate(db);
  console.log(`Migrations appliquées (${db.kind}).`);
  await db.close();
}
void main();
