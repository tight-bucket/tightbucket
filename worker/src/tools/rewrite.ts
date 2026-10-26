import type { Env } from "../env";
import { generate } from "../llm";

/** Optional AI suggestions for the browser-side graders. Scoring is done client-side (free, private);
 *  only when the user clicks "Suggest a rewrite" does text come here. Rate-limited per IP by caller. */
const PROMPTS: Record<string, string> = {
  cold_email: "Rewrite this cold email to be under 90 words, specific, one clear low-friction CTA, no spam-trigger words, no fake personalisation. Return only the email.",
  pricing_copy: "Suggest a clearer version of this pricing-page copy: plan names, who each plan is for, one highlighted plan, annual discount line. Return bullet points.",
  demo_form: "Given these demo-form fields, recommend which to remove and which to enrich automatically instead. Return a short list.",
  headline: "Rewrite this website headline 3 ways: specific audience + outcome + proof. Return 3 lines.",
};

export async function aiRewrite(env: Env, kind: string, text: string): Promise<string | null> {
  const p = PROMPTS[kind];
  if (!p) return null;
  return generate(env, { system: `You are a concise conversion copywriter. ${p}`, prompt: text.slice(0, 3000), maxTokens: 350, temperature: 0.5, priority: "interactive" });
}
