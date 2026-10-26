import type { Env, Module } from "../env";
import { fill } from "../lib/util";
import { enqueue } from "./outbox";
import { ONBOARDING, TRANSACTIONAL } from "./templates";
import { BRAND } from "../brand";

/** OWNER_NAME still at its template value → nobody to sign as. Cold email is held until it's set (see outreach). */
export const ownerNameMissing = (env: Env) => !env.OWNER_NAME || /REPLACE|YOUR_/i.test(env.OWNER_NAME);
const signer = (env: Env) => (ownerNameMissing(env) ? `The ${BRAND.name} team` : env.OWNER_NAME);
/** The domain people can actually visit: SITE_URL's host (tightbucket.com once it's live). */
export const siteHost = (env: Env) => { try { return new URL(env.SITE_URL).hostname; } catch { return BRAND.domain; } };

/** "Sam\nTightBucket · tightbucket.com" (plain text; Gmail renders it as a normal signature).
 *  `plain`: no domain at all, for link-free mailbox lanes (clients auto-link bare domains). */
export const signature = (env: Env, plain = false) => (plain ? `${signer(env)}\n${BRAND.name}` : `${signer(env)}\n${BRAND.name} · ${siteHost(env)}`);

export function baseVars(env: Env): Record<string, string> {
  return {
    owner: signer(env), sig: signature(env), brand: BRAND.name, site: env.SITE_URL,
    proUrl: `${env.SITE_URL}/go/pro?src=email`, agencyUrl: `${env.SITE_URL}/go/agency?src=email`, freeUrl: `${env.SITE_URL}/go/free?src=email`,
    appUrl: `${env.SITE_URL}/go/app`,
  };
}

export async function sendTransactional(env: Env, key: keyof typeof TRANSACTIONAL, to: string, vars: Record<string, unknown>, ids: { memberId?: number | null; contactId?: number | null } = {}) {
  const t = TRANSACTIONAL[key];
  const v = { ...baseVars(env), name: "there", ...vars };
  return enqueue(env, { to, subject: fill(t.subject, v), text: fill(t.text, v), cls: "transactional", ...ids });
}

export async function startOnboarding(env: Env, module: Module, to: string, vars: Record<string, unknown>, memberId: number) {
  const v = { ...baseVars(env), name: "there", ...vars };
  for (const step of ONBOARDING[module]) {
    await enqueue(env, {
      to, subject: fill(step.tpl.subject, v), text: fill(step.tpl.text, v), cls: step.day === 0 ? "transactional" : "nurture",
      sendAfter: new Date(Date.now() + step.day * 86400_000 + 5 * 60_000), memberId,
    });
  }
}
