import type { Env } from "./env";
import { meter } from "./lib/db";
import { canUseAi } from "./lib/quota";

/** LLM with a free-tier fallback chain: Workers AI → Gemini → null (caller uses a template).
 *  Workers AI is metered in neurons and governed (lib/quota.ts): interactive features (a visitor's audit summary, a reply
 *  draft for a real email) may use the whole 20% AI budget (2,000 neurons/day); background features (monitor summaries,
 *  community suggestions, content drafts) half of it, paced over the day. Over budget → Gemini (if keyed) → template.
 *  No KV cache: KV allows only 1,000 writes/day on the free plan, which isn't worth spending on cache entries. */
export interface LlmOptions {
  system: string;
  prompt: string;
  maxTokens?: number;
  temperature?: number;
  priority?: "interactive" | "background"; // default "background": the cautious choice
}

/** Neurons per million tokens (Workers AI pricing). Unknown models are assumed to cost like the priciest common one. */
const RATES: Record<string, [number, number]> = {
  "@cf/meta/llama-3.1-8b-instruct-fp8-fast": [4119, 34868],
  "@cf/meta/llama-3.2-3b-instruct": [4625, 30475],
  "@cf/meta/llama-3.2-1b-instruct": [2457, 18252],
  "@cf/ibm-granite/granite-4.0-h-micro": [1542, 10158],
  "@cf/meta/llama-3.1-8b-instruct": [25608, 75147],
};
export const neuronsFor = (model: string, inTok: number, outTok: number) => {
  const [i, o] = RATES[model] ?? [25608, 75147];
  return (inTok * i + outTok * o) / 1e6;
};
const approxTokens = (s: string) => Math.ceil(s.length / 4);

export async function generate(env: Env, o: LlmOptions): Promise<string | null> {
  let out: string | null = null;
  const maxTokens = o.maxTokens ?? 400;
  const inTok = approxTokens(o.system) + approxTokens(o.prompt) + 20;
  if (env.AI && (await canUseAi(env, neuronsFor(env.LLM_MODEL, inTok, maxTokens), o.priority ?? "background"))) {
    try {
      const r: any = await (env.AI as any).run(env.LLM_MODEL, {
        messages: [{ role: "system", content: o.system }, { role: "user", content: o.prompt }],
        max_tokens: maxTokens,
        temperature: o.temperature ?? 0.3,
      });
      out = (r?.response ?? "").trim() || null;
      const u = r?.usage;
      meter.neurons += neuronsFor(env.LLM_MODEL, Number(u?.prompt_tokens) || inTok, Number(u?.completion_tokens) || approxTokens(out ?? ""));
    } catch (e) {
      meter.neurons += neuronsFor(env.LLM_MODEL, inTok, 0); // a failed call may still have been billed for input
      console.warn("workers-ai failed", String(e));
    }
  }
  if (!out && env.GEMINI_API_KEY) {
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${env.GEMINI_MODEL}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: o.system }] },
          contents: [{ role: "user", parts: [{ text: o.prompt }] }],
          generationConfig: { maxOutputTokens: maxTokens, temperature: o.temperature ?? 0.3 },
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (res.ok) {
        const d: any = await res.json();
        out = (d?.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join("").trim() || null;
      }
    } catch (e) { console.warn("gemini failed", String(e)); }
  }
  return out;
}

/** Constrained classification: returns one of `labels` or the fallback. */
export async function classify<L extends string>(env: Env, text: string, labels: readonly L[], instructions: string, fallback: L, priority: "interactive" | "background" = "interactive"): Promise<L> {
  const out = await generate(env, {
    system: `You are a strict classifier. ${instructions}\nAnswer with exactly one label from: ${labels.join(", ")}. No other words.`,
    prompt: text.slice(0, 2000), // the opening of a message decides its class; longer input only costs neurons
    maxTokens: 10,
    temperature: 0,
    priority,
  });
  // Compare letters only: models answer "not now", "Not_now." or "not-now" for the label not_now.
  const squash = (v: string) => v.toLowerCase().replace(/[^a-z]/g, "");
  const norm = squash(out ?? "");
  return (labels.find((l) => norm === squash(l)) ?? labels.find((l) => norm.startsWith(squash(l))) ?? fallback) as L;
}

/** Extract JSON from an LLM reply (handles ```json fences). */
export function parseJsonLoose<T>(s: string | null): T | null {
  if (!s) return null;
  const m = s.match(/```(?:json)?\s*([\s\S]*?)```/) ?? s.match(/(\{[\s\S]*\}|\[[\s\S]*\])/);
  try { return JSON.parse((m ? m[1] : s).trim()) as T; } catch { return null; }
}
