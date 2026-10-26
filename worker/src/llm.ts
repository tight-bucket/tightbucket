import type { Env } from "./env";
import { sha256Hex } from "./lib/crypto";

/** LLM with a free-tier fallback chain: Workers AI → Gemini → null (caller uses a template).
 *  Results cached in KV (cheap reads; writes are capped ~1k/day on free plan, so cache selectively). */
export interface LlmOptions {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  cache?: boolean;          // default false: KV writes are scarce
  cacheTtl?: number;        // seconds
}

export async function generate(env: Env, o: LlmOptions): Promise<string | null> {
  const key = o.cache ? `llm:${await sha256Hex(o.system + "\n" + o.prompt)}` : null;
  if (key) {
    const hit = await env.KV.get(key);
    if (hit) return hit;
  }
  let out: string | null = null;
  if (env.AI) {
    try {
      const r: any = await (env.AI as any).run(env.LLM_MODEL, {
        messages: [{ role: "system", content: o.system }, { role: "user", content: o.prompt }],
        max_tokens: o.maxTokens ?? 400,
        temperature: o.temperature ?? 0.3,
      });
      out = (r?.response ?? "").trim() || null;
    } catch (e) { console.warn("workers-ai failed", String(e)); }
  }
  if (!out && env.GEMINI_API_KEY) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: o.system }] },
          contents: [{ role: "user", parts: [{ text: o.prompt }] }],
          generationConfig: { maxOutputTokens: o.maxTokens ?? 400, temperature: o.temperature ?? 0.3 },
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) {
        const d: any = await res.json();
        out = (d?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim() || null;
      }
    } catch (e) { console.warn("gemini failed", String(e)); }
  }
  if (out && key) await env.KV.put(key, out, { expirationTtl: o.cacheTtl ?? 60 * 60 * 24 * 7 });
  return out;
}

/** Constrained classification: returns one of `labels` or the fallback. */
export async function classify<L extends string>(env: Env, text: string, labels: readonly L[], instructions: string, fallback: L): Promise<L> {
  const out = await generate(env, {
    system: `You are a strict classifier. ${instructions}\nAnswer with exactly one label from: ${labels.join(", ")}. No other words.`,
    prompt: text.slice(0, 4000),
    maxTokens: 10,
    temperature: 0,
  });
  const norm = (out ?? "").toLowerCase().replace(/[^a-z_]/g, "");
  return (labels.find((l) => norm === l || norm.startsWith(l)) ?? fallback) as L;
}

/** Extract JSON from an LLM reply (handles ```json fences). */
export function parseJsonLoose<T>(s: string | null): T | null {
  if (!s) return null;
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/) ?? s.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  try { return JSON.parse((m ? m[1] : s).trim()) as T; } catch { return null; }
}
