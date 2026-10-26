// @ts-nocheck: Node-side test helper (the tsconfig carries Workers types only, by design).
// Minimal Cloudflare D1 stand-in over sql.js (real SQLite) with the real migrations applied, so tests exercise the
// actual SQL. Like D1, binding `undefined` throws (a classic production-only crash).
import initSqlJs from "sql.js";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const MIGRATIONS = join(__dirname, "..", "..", "migrations");

export async function makeD1() {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  for (const f of readdirSync(MIGRATIONS).filter((n) => n.endsWith(".sql")).sort()) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));

  const exec = (sql: string, binds: unknown[]) => {
    binds.forEach((b, i) => { if (b === undefined) throw new Error(`D1_TYPE_ERROR: Type 'undefined' not supported for value at index ${i}`); });
    const st = db.prepare(sql);
    try {
      st.bind(binds.map((b) => (typeof b === "boolean" ? (b ? 1 : 0) : b)) as any);
      const rows: any[] = [];
      while (st.step()) rows.push(st.getAsObject());
      return { rows, changes: db.getRowsModified() };
    } finally { st.free(); }
  };
  const stmt = (sql: string, binds: unknown[] = []) => ({
    bind: (...b: unknown[]) => stmt(sql, b),
    all: async () => ({ results: exec(sql, binds).rows, success: true }),
    first: async (col?: string) => { const r = exec(sql, binds).rows[0] ?? null; return r && col ? r[col] : r; },
    run: async () => { const r = exec(sql, binds); return { success: true, results: r.rows, meta: { changes: r.changes } }; },
    raw: async () => exec(sql, binds).rows.map((r) => Object.values(r)),
  });
  const DB = {
    prepare: (sql: string) => stmt(sql),
    batch: async (list: any[]) => Promise.all(list.map((s) => s.run())),
    exec: async (sql: string) => { db.exec(sql); return { count: 1 }; },
  };
  const q = (sql: string, ...b: unknown[]) => exec(sql, b).rows;
  return { DB, q };
}
