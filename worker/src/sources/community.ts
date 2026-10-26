import type { Env, Module } from "../env";
import { first, run } from "../lib/db";
import { generate } from "../llm";
import { fetchFeed } from "./rss";
import { BRAND } from "../brand";
import { contactEmail, signer } from "../lib/identity";

/** Community listening (Reddit RSS etc.). We NEVER auto-post: the human answers genuinely, using a suggested draft. */
export async function pollCommunity(env: Env, llmBudget = 5): Promise<number> {
  let feeds: { source: string; url: string; module: Module }[] = [];
  try { feeds = JSON.parse(env.COMMUNITY_FEEDS || "[]"); } catch { return 0; }
  let n = 0;
  for (const f of feeds.slice(0, 6)) {
    for (const it of (await fetchFeed(f.url, `web:${BRAND.name}:1.0 (by ${contactEmail(env)})`)).slice(0, 10)) {
      if (!it.link || (await first(env, "SELECT 1 FROM community_items WHERE url = ?", it.link))) continue;
      let suggestion: string | null = null;
      if (llmBudget > 0) {
        llmBudget--;
        suggestion = await generate(env, {
          system: `You help ${signer(env)} write genuinely helpful community answers (Reddit/forums). Give 3-5 concrete, practical tips in under 120 words. Do NOT mention any product or link unless the person explicitly asks for a tool. Plain text.`,
          prompt: `Post title: ${it.title}\n\n${it.summary.replace(/<[^>]+>/g, " ").slice(0, 1500)}`,
          maxTokens: 250,
        });
      }
      await run(env, "INSERT OR IGNORE INTO community_items (source, url, title, module, suggested_answer) VALUES (?, ?, ?, ?, ?)", f.source, it.link, it.title.slice(0, 300), f.module, suggestion);
      n++;
    }
  }
  return n;
}
