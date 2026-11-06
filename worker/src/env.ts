export type Module = "ecom" | "saas" | "sales" | "agency";
export const MODULES: Module[] = ["ecom", "saas", "sales", "agency"];

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  AI?: Ai;

  // vars
  SITE_URL: string;
  OWNER_NAME: string;
  OWNER_EMAIL: string;
  CONTACT_EMAIL?: string;
  GMAIL_MODE: "send" | "modify";
  EMAIL_DAILY_CAP: string;
  EMAIL_CAP_COLD: string;
  EMAIL_CAP_NURTURE: string;
  LLM_MODEL: string;
  GEMINI_MODEL: string;
  WHOP_API_BASE: string;
  WHOP_JWKS_URL: string;
  WHOP_APP_ID: string;
  /** Optional: OAuth client secret of the Whop app (Sign in with Whop on /app works with PKCE alone). */
  WHOP_CLIENT_SECRET?: string;
  WHOP_PLAN_MAP: string;
  WHOP_FREE_URL: string;
  /** Checkout for the plans on sale: TightBucket Leads ($49) and Leads Pro ($99). Pro, Agency and the Sprint were retired
   *  on 2026-11-06; their old /go links now land on the pages that replaced them. */
  WHOP_CHECKOUT_LEADS: string;
  WHOP_CHECKOUT_LEADS_PRO: string;
  WHOP_APP_URL?: string;
  /** Your Whop store page (whop.com/<company>). Every "Visit the store" link goes through /go/whop to this. */
  WHOP_STORE_URL?: string;
  CHROME_STORE_URL?: string;
  SHOPIFY_LISTING_URL?: string;
  WORDPRESS_PLUGIN_URL?: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  DEV_MODE?: string;
  LINKEDIN_API_VERSION?: string;
  COMMUNITY_FEEDS?: string;
  FUNDING_FEEDS?: string;
  /** Quota governor (lib/quota.ts): Cloudflare analytics cross-check. All optional: without them the governor
   *  relies on its own meter alone. */
  CF_ACCOUNT_ID?: string;
  /** SMTP/IMAP sending lanes (JSON list, see mail/mailboxes.ts). Per-mailbox secrets: MAILBOX_<ID>_USER / _PASS. */
  MAILBOXES?: string;
  /** Owner phone push via ntfy.sh: NTFY_TOPIC is a secret (anyone who knows it can read the notifications). */
  NTFY_SERVER?: string;
  WORKER_NAME?: string;
  D1_DATABASE_ID?: string;

  // secrets
  APP_SECRET: string;
  /** Built-in cockpit login (scripts/owner-login.mjs). Optional if Cloudflare Access is used instead. */
  OWNER_PASSWORD_HASH?: string;
  OWNER_TOTP_SECRET?: string;
  WHOP_WEBHOOK_SECRET: string;
  WHOP_API_KEY?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  PSI_API_KEY?: string;
  GEMINI_API_KEY?: string;
  HUNTER_API_KEY?: string;
  LINKEDIN_CLIENT_ID?: string;
  LINKEDIN_CLIENT_SECRET?: string;
  NTFY_TOPIC?: string;
  /** Bearer secret shared with the GitHub press workflow (press/auto.py); unset = /api/press/* is off. */
  TB_PRESS_TOKEN?: string;
  CF_ANALYTICS_TOKEN?: string; // read-only "Account Analytics: Read" API token
  INTERNAL_API_KEY?: string;   // shared with the Shopify app Worker (ENGINE_INTERNAL_KEY)
  /** Workers Rate Limiting binding ([[ratelimits]] EDGE_RL). In-memory at the edge, costs no D1 writes.
   *  Optional: if it's missing (older wrangler, tests) the D1 per-IP limits still apply. */
  EDGE_RL?: { limit(o: { key: string }): Promise<{ success: boolean }> };
  /** Owner-login burst guard ([[ratelimits]] LOGIN_RL): 5 attempts/min per IP, in-memory. */
  LOGIN_RL?: { limit(o: { key: string }): Promise<{ success: boolean }> };
}

export const isDev = (env: Env) => env.DEV_MODE === "true";
