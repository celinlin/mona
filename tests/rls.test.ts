import { beforeAll, describe, expect, it } from "vitest";

/**
 * Row Level Security: user A can neither read, modify, delete nor download user B's data.
 * Runs the real migration on an in-memory PostgreSQL (PGlite) with the same policies as Supabase.
 */
process.env.MONA_DB = "memory";
delete process.env.DATABASE_URL;

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type DbMod = typeof import("@/lib/server/db");
let db: DbMod;

beforeAll(async () => {
  db = await import("@/lib/server/db");
  await db.q("insert into profiles (id, email) values ($1,'a@example.test'),($2,'b@example.test')", [A, B]);
  await db.q("insert into companies (cik, ticker, name) values ('0000000001','TEST','Test Corp')");
});

describe("private tables are isolated per user by the database (RLS)", () => {
  it("each user only sees their own rows", async () => {
    await db.asUser(A, (t) => t.query("insert into journal_entries (user_id, kind, title) values ($1,'note','A secret')", [A]));
    await db.asUser(B, (t) => t.query("insert into journal_entries (user_id, kind, title) values ($1,'note','B secret')", [B]));
    const seenByA = await db.asUser(A, (t) => t.query<{ title: string }>("select title from journal_entries"));
    expect(seenByA.map((r) => r.title)).toEqual(["A secret"]);
    // even an explicit filter on B's id returns nothing for A
    const forged = await db.asUser(A, (t) => t.query("select * from journal_entries where user_id = $1", [B]));
    expect(forged).toEqual([]);
  });

  it("A cannot insert rows owned by B", async () => {
    await expect(db.asUser(A, (t) => t.query("insert into watchlist_items (user_id, company_id) values ($1, 1)", [B]))).rejects.toThrow(/row-level security/);
  });

  it("A cannot update or delete B's rows (0 rows affected)", async () => {
    const upd = await db.asUser(A, (t) => t.query("update journal_entries set title = 'pwned' where user_id = $1 returning id", [B]));
    expect(upd).toEqual([]);
    const del = await db.asUser(A, (t) => t.query("delete from journal_entries where user_id = $1 returning id", [B]));
    expect(del).toEqual([]);
    const still = await db.q<{ title: string }>("select title from journal_entries where user_id = $1", [B]);
    expect(still[0].title).toBe("B secret");
  });

  it("A cannot read B's documents, pages or indexed passages", async () => {
    const [doc] = await db.asUser(B, (t) =>
      t.query<{ id: number }>(
        "insert into documents (user_id, filename, mime, ext, size, sha256, storage_path, status) values ($1,'b.pdf','application/pdf','pdf',1,'x','b/x.pdf','ready') returning id",
        [B],
      ),
    );
    await db.asUser(B, (t) => t.query("insert into document_chunks (document_id, user_id, page, ord, char_start, char_end, text, search_text) values ($1,$2,1,0,0,5,'dette nette','dette nette')", [doc.id, B]));
    expect(await db.asUser(A, (t) => t.query("select id from documents where id = $1", [doc.id]))).toEqual([]);
    expect(await db.asUser(A, (t) => t.query("select id from document_chunks where tsv @@ to_tsquery('simple','dette')"))).toEqual([]);
    expect((await db.asUser(B, (t) => t.query("select id from document_chunks where tsv @@ to_tsquery('simple','dette')"))).length).toBe(1);
  });

  it("A cannot read B's profile, and nobody can read local credentials", async () => {
    expect(await db.asUser(A, (t) => t.query("select id from profiles where id = $1", [B]))).toEqual([]);
    await db.q("insert into local_credentials (user_id, email, password_hash) values ($1,'a@example.test','x')", [A]);
    await expect(db.asUser(A, (t) => t.query("select * from local_credentials"))).rejects.toThrow(/permission denied/);
  });

  it("public data stays readable but not writable by users", async () => {
    expect((await db.asUser(A, (t) => t.query("select ticker from companies"))).length).toBe(1);
    await expect(db.asUser(A, (t) => t.query("insert into companies (cik, ticker, name) values ('2','X','X')"))).rejects.toThrow();
  });

  it("rejects a non-uuid identity", async () => {
    await expect(db.asUser("1 or 1=1", async () => 1)).rejects.toThrow(/invalide/);
  });
});
