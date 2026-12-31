import type { Env } from "../env";
import { BRAND } from "../brand";
import { smtpMailboxes } from "../mail/mailboxes";

/** Who we are in outgoing mail and on public pages, with safe fallbacks while wrangler.toml still has placeholders. */

const placeholder = (v: string | undefined) => !v || /REPLACE|YOUR_/i.test(v);
const validEmail = (v: string | undefined): v is string => !!v && !placeholder(v) && /^[^@\s<>"]+@[^@\s<>"]+\.[a-z]{2,}$/i.test(v);

/** OWNER_NAME still at its template value → nobody to sign as. Cold email is held until it's set (see outreach). */
export const ownerNameMissing = (env: Env) => placeholder(env.OWNER_NAME);
export const signer = (env: Env) => (ownerNameMissing(env) ? `The ${BRAND.name} team` : env.OWNER_NAME);

/** The domain people can actually visit: SITE_URL's host (tightbucket.pages.dev once it's live). */
export const siteHost = (env: Env) => { try { return new URL(env.SITE_URL).hostname; } catch { return BRAND.domain; } };

/** True once SITE_URL is on the brand domain (tightbucket.pages.dev). Separate concern: @tightbucket.com
 *  mail is a retired domain that was never registered, so those addresses can never receive mail at all. */
export const brandDomainLive = (env: Env) => { const h = siteHost(env); return h === BRAND.domain || h.endsWith(`.${BRAND.domain}`); };

/** A public contact address that actually receives mail: CONTACT_EMAIL (or brand.json) once its domain is live,
 *  otherwise the first sending mailbox (replies there are triaged), otherwise the owner's real Gmail. */
export function contactEmail(env: Env): string {
  const configured = env.CONTACT_EMAIL || BRAND.legal.contactEmail;
  // @tightbucket.com can never receive mail (domain never registered; retired 2026-12-31 in favour of the
  // tightbucket.pages.dev site). Never show it as the public contact — fall through to the sending mailbox.
  const deliverable = (e: string) => validEmail(e) && !e.toLowerCase().endsWith("@tightbucket.com");
  if (deliverable(configured)) return configured;
  const box = smtpMailboxes(env)[0]?.user;
  if (validEmail(box)) return box;
  if (validEmail(env.OWNER_EMAIL)) return env.OWNER_EMAIL;
  return configured || `hello@${BRAND.domain}`;
}
