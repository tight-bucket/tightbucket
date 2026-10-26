import type { Finding } from "./types";

/** Findings live on the audit row, not in a separate table:
 *    findings_z  gzip+base64 JSON of the full findings (report rendering). Legacy rows migrated by SQL use "j:" + JSON.
 *    checks      compact {"check_id": 1|0} map: small, queryable with json_each() for aggregate stats.
 *  Why: a findings table cost ~38 rows × 3 billed writes (row + 2 indexes) per audit; this costs 0 extra rows,
 *  and gzip shrinks storage ~5×, so years of reports fit comfortably inside 20% of D1's 5 GB. */

function toB64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
function fromB64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipe(bytes: Uint8Array, t: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const stream = new Blob([bytes]).stream().pipeThrough(t as any) as ReadableStream<Uint8Array>;
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

type Packed = [string, string, 0 | 1, string, string, string, string?]; // checkId,title,pass,severity,metric,evidence,fix

export async function packFindings(findings: Finding[]): Promise<string> {
  const rows: Packed[] = findings.map((f) => {
    const row: Packed = [f.checkId, f.title, f.pass ? 1 : 0, f.severity, String(f.metric ?? "").slice(0, 300), String(f.evidence ?? "").slice(0, f.pass ? 200 : 600)];
    if (!f.pass && f.fix) row.push(String(f.fix).slice(0, 600)); // a passing check needs no fix text
    return row;
  });
  return toB64(await pipe(new TextEncoder().encode(JSON.stringify(rows)), new CompressionStream("gzip")));
}

export async function unpackFindings(z: string | null | undefined): Promise<Finding[]> {
  if (!z) return [];
  try {
    if (z.startsWith("j:")) {
      // Legacy (migrated) rows: plain JSON objects.
      return (JSON.parse(z.slice(2)) as any[]).map((f) => ({ checkId: f.checkId, title: f.title ?? "", pass: !!f.pass, severity: f.severity ?? "low", metric: f.metric ?? "", evidence: f.evidence ?? "", fix: f.fix ?? "", weight: 0 }));
    }
    const json = new TextDecoder().decode(await pipe(fromB64(z), new DecompressionStream("gzip")));
    return (JSON.parse(json) as Packed[]).map(([checkId, title, pass, severity, metric, evidence, fix]) =>
      ({ checkId, title, pass: !!pass, severity: severity as Finding["severity"], metric, evidence, fix: fix ?? "", weight: 0 }));
  } catch {
    return [];
  }
}

export const checksMap = (findings: Pick<Finding, "checkId" | "pass">[]) =>
  JSON.stringify(Object.fromEntries(findings.map((f) => [f.checkId, f.pass ? 1 : 0])));

const SEV: Record<string, number> = { high: 0, med: 1, low: 2 };
/** Failing first, then by severity: same order the old SQL produced. */
export const reportOrder = (f: Finding[]) =>
  f.map((x, i) => [x, i] as const).sort(([a, ia], [b, ib]) => Number(a.pass) - Number(b.pass) || (SEV[a.severity] ?? 2) - (SEV[b.severity] ?? 2) || ia - ib).map(([x]) => x);
