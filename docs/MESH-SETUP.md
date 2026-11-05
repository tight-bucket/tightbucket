# Distribution mesh: account and secret checklist

The press (`press/auto.py`, run by `.github/workflows/press.yml`) is STPi's distribution mesh ported as is: four
slots a day, value posts plus at most one promo per rail per day, a weekly long-form essay, replies, a card image on
every post, and every link tracked through `/go/<key>?src=<rail>-<topic>` (clicks show up in the cockpit next to
Whop sales).

**Everything is armed and nothing posts yet.** Each rail switches itself on the first slot after its keys exist, and
stays silent until then: no planning, no burned topics, no alerts.

## 0. Turn the press on (once)

1. **Link the press to the Worker.** This is already done: `TB_PRESS_TOKEN` is set both as a GitHub secret and as a
   Worker secret.
2. **Add keys for at least one rail** (sections below).
   - Option A: GitHub, under repo → Settings → Secrets and variables → Actions → *New repository secret*. Use the
     name exactly as written below.
   - Option B: the cockpit's **Mesh** tab, under *Rail keys*. Keys are stored encrypted and are write-only. A GitHub
     secret with the same name wins.
3. **Set the switch.** Add the repo **variable** `PRESS_ENABLED` = `1` (Settings → Secrets and variables →
   Actions → *Variables*). Until then scheduled runs are skipped at 0 Actions minutes.
4. **Optional: check it first.** Actions → *press* → *Run workflow* with mode `dry` plans and validates without
   posting. The log line `press secrets present:` lists what the run can see, by name only.

The cockpit **Mesh** tab can park or resume any rail, change any rail's posts per day, and pause the whole press
(*Autopilot* = 0) without touching GitHub.

## 1. Buffer: three accounts per identity (A, B, C)

Buffer's free plan allows 3 channels per account. That is why each identity uses three accounts:

| Account | Channels to connect in Buffer | Company secret | Seller A | Seller B |
|---|---|---|---|---|
| **A** | X, LinkedIn (page or profile), Pinterest | `TB_BUFFER_TOKEN_A_CO` | `TB_BUFFER_TOKEN_A` | `TB_BUFFER_TOKEN_B` |
| **B** | Facebook Page, Instagram (business), Threads | `TB_BUFFER_TOKEN_B_CO` | `TB_BUFFER_TOKEN_A_B` | `TB_BUFFER_TOKEN_B_B` |
| **C** | YouTube, TikTok, Google Business Profile | `TB_BUFFER_TOKEN_C_CO` | `TB_BUFFER_TOKEN_A_C` | `TB_BUFFER_TOKEN_B_C` |

Steps for each account:
1. Sign up at buffer.com with a separate email. Gmail `+` aliases work, e.g. `you+tb-a@gmail.com`.
2. Connect its three channels.
3. Create an API key under Settings → API (developers.buffer.com).
4. Store the key under the secret name in the table above.

**Channel IDs are discovered automatically** from each key, through Buffer's GraphQL `channels` query, cached for
24 hours. Disconnected channels are skipped. To pin one by hand, set `TB_CHANNEL_<RAIL>`, e.g. `TB_CHANNEL_X` or
`TB_CHANNEL_LINKEDIN_A`.

Extra keys for some channels:

| Channel | Extra secret | Notes |
|---|---|---|
| **Pinterest** | `PRESS_PINBOARD` (company), `PRESS_PINBOARD_A` / `PRESS_PINBOARD_B` (sellers) | Each needs a board ID. Without one the Pinterest rail stays off. |
| **YouTube and TikTok** | repo variable `TB_VIDEOS_REPO` (e.g. `tight-bucket/tightbucket-videos`) | Points at a public repo of MP4s with a `manifest.json`. Until it is set, those two rails stay off; Instagram still posts cards. |

## 2. Direct rails (company)

| Rail | Create | Secrets |
|---|---|---|
| Bluesky | Account, then Settings → App passwords | `TB_BSKY_ID` (handle), `TB_BSKY_PASS` (app password). Sellers use `TB_BSKY_ID_A` / `_B` and `TB_BSKY_PASS_A` / `_B`. |
| dev.to (weekly long-form) | Account, then Settings → Extensions → API key | `TB_DEVTO_KEY` |
| Nostr (notes and long-form) | Nothing to sign up for. Generate a key with `python3 -c "import secrets;print(secrets.token_hex(32))"` | `TB_NOSTR_NSEC` (hex or `nsec1…`) |
| Whop public forum (promos) | A Forum app on the TightBucket Whop company, set to public | `WHOP_API_KEY` (company API key), `WHOP_COMPANY_ID` (`biz_…`), `WHOP_PUBLIC_EXP_ID` (`exp_…` of that forum) |
| Whop member forum (recaps) | A members-only Forum app, or a chat channel | `WHOP_PRIVATE_EXP_ID` or `WHOP_PRIVATE_CHANNEL_ID`, plus the two Whop keys above |
| Telegram | A channel, plus a bot from @BotFather added as admin | `TB_TG_BOT_TOKEN`, `TB_TG_CHANNEL` (`@name` or numeric ID) |
| Facebook Page (direct, instead of Buffer B) | A Page access token | `TB_FB_PAGE_TOKEN`, `TB_FB_PAGE_ID` |
| Mastodon | Account on an instance; Preferences → Development → new app with `write:statuses` | `TB_MASTODON_TOKEN`, `TB_MASTODON_INSTANCE` (e.g. `https://mastodon.social`) |
| Discord | A server channel, then Integrations → Webhooks | `TB_DISCORD_PRESS_WEBHOOK` |
| Tumblr (blog `tightbucket`) | An app at tumblr.com/oauth/apps, then one approval: `python3 press/oauth1.py tumblr-start <state-file>`, open the link while logged in as the blog owner, press Allow, and pass the address Tumblr sends you to `tumblr-finish` | `TB_TUMBLR_CONSUMER_KEY`, `TB_TUMBLR_CONSUMER_SECRET`, `TB_TUMBLR_TOKEN`, `TB_TUMBLR_TOKEN_SECRET` (optional `TB_TUMBLR_BLOG`) |

## 3. Replies (optional)

The reply engine answers relevant posts on Bluesky, Nostr and dev.to with the keys above. For X mentions, add
`TB_X_REPLY_TOKEN` (an OAuth2 user token with `tweet.read` and `tweet.write`) and `TB_X_REPLY_UID`. Without them,
X replies go out through Buffer account A.

## 4. Writing (optional)

The author works with no extra keys: GitHub Models runs on the workflow's own token, with a free public fallback
behind it. Free keys from Groq, Gemini, Mistral, Cohere or Cerebras add faster lanes:

| Provider | Secret |
|---|---|
| Groq | `GROQ_API_KEY` |
| Gemini | `GEMINI_API_KEY` |
| Mistral | `MISTRAL_API_KEY` |
| Cohere | `COHERE_API_KEY` |
| Cerebras | `CEREBRAS_API_KEY` |

The press never uses Cloudflare Workers AI, so the Worker's free AI quota stays untouched.

## 5. Budget

- **Run cost:** each slot is one job of about 1 to 3 minutes. With every rail live, the press costs roughly 120 to
  360 Actions minutes a month.
- **Cap:** the shared cap is `ACTIONS_MINUTES_CAP`, default 400, which is 20% of the 2,000 free minutes. Scheduled
  press runs stop at 85% of the cap so deploys always have room.
- **Fewer slots:** if minutes run tight, remove one `cron` line in `press.yml`. The planner spreads each day's quota
  over the slots that remain.
- **Worker cost:** each post adds one card upload (one D1 row write) and one image fetch. Cards are purged after 21
  days.

## 6. What the owner still does by hand

- Create the accounts above. Phone or CAPTCHA checks are the reason this step is manual.
- Read and answer replies and DMs. The press writes first touches and public replies; real conversations are yours.
