import type { Env } from "../env";
import { getGoogleAccessToken } from "./oauth";
import { toGmailRaw } from "./mime";

const API = "https://gmail.googleapis.com/gmail/v1/users/me";

export class GmailError extends Error { constructor(public status: number, msg: string) { super(msg); } }

async function call<T = any>(env: Env, path: string, init: RequestInit = {}): Promise<T> {
  const token = await getGoogleAccessToken(env);
  // Bounded: a hung Gmail call would otherwise hold the whole cron tick (and its other outbox/inbox work).
  const res = await fetch(`${API}${path}`, { signal: AbortSignal.timeout(15_000), ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json", ...(init.headers || {}) } });
  if (!res.ok) throw new GmailError(res.status, `Gmail ${path.split("?")[0]} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return res.json() as Promise<T>;
}

export const sendMime = (env: Env, mime: string, threadId?: string | null) =>
  call<{ id: string; threadId: string }>(env, "/messages/send", { method: "POST", body: JSON.stringify({ raw: toGmailRaw(mime), ...(threadId ? { threadId } : {}) }) });

export const createDraft = (env: Env, mime: string, threadId?: string | null) =>
  call<{ id: string }>(env, "/drafts", { method: "POST", body: JSON.stringify({ message: { raw: toGmailRaw(mime), ...(threadId ? { threadId } : {}) } }) });

export const listMessages = (env: Env, q: string, max = 25) =>
  call<{ messages?: { id: string; threadId: string }[] }>(env, `/messages?${new URLSearchParams({ q, maxResults: String(max) })}`);

export async function getMessageMeta(env: Env, id: string) {
  const qs = new URLSearchParams({ format: "metadata" });
  for (const h of ["From", "Subject", "Message-ID", "References", "In-Reply-To", "Auto-Submitted", "Precedence"]) qs.append("metadataHeaders", h);
  const m = await call<any>(env, `/messages/${id}?${qs}`);
  const headers: Record<string, string> = {};
  for (const h of m.payload?.headers ?? []) headers[h.name.toLowerCase()] = h.value;
  return { id: m.id as string, threadId: m.threadId as string, snippet: (m.snippet as string) || "", labelIds: (m.labelIds as string[]) || [], headers };
}

export const modifyLabels = (env: Env, id: string, add: string[], remove: string[]) =>
  call(env, `/messages/${id}/modify`, { method: "POST", body: JSON.stringify({ addLabelIds: add, removeLabelIds: remove }) });

export const parseFromEmail = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
