/** Cloudflare D1 over the REST API, for the Actions harvest (no Worker, no Worker CPU, no Worker requests). */
export interface Stmt { sql: string; params?: unknown[] }

export class D1Rest {
  rowsWritten = 0;
  rowsRead = 0;
  calls = 0;
  constructor(private account: string, private db: string, private token: string) {}

  async batch(stmts: Stmt[]): Promise<{ results: any[] }[]> {
    if (!stmts.length) return [];
    const url = `https://api.cloudflare.com/client/v4/accounts/${this.account}/d1/database/${this.db}/query`;
    for (let attempt = 0; ; attempt++) {
      this.calls++;
      const res = await fetch(url, {
        method: "POST",
        headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json" },
        body: JSON.stringify(stmts.length === 1 ? { sql: stmts[0].sql, params: stmts[0].params ?? [] } : { batch: stmts.map((s) => ({ sql: s.sql, params: s.params ?? [] })) }),
        signal: AbortSignal.timeout(30_000),
      }).catch((e) => ({ ok: false, status: 0, text: async () => String(e) }) as any);
      if (res.ok) {
        const j = await res.json();
        const out = j.result as { results: any[]; meta?: { rows_written?: number; rows_read?: number } }[];
        for (const r of out) { this.rowsWritten += r.meta?.rows_written ?? 0; this.rowsRead += r.meta?.rows_read ?? 0; }
        return out;
      }
      const body = (await res.text()).slice(0, 300);
      if (attempt >= 4 || (res.status >= 400 && res.status < 500 && res.status !== 429)) throw new Error(`D1 ${res.status}: ${body}`);
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
  }

  async all<T = any>(sql: string, ...params: unknown[]): Promise<T[]> {
    return ((await this.batch([{ sql, params }]))[0]?.results ?? []) as T[];
  }
}
