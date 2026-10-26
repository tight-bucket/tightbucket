import type { Env } from "../env";

export async function whopApi<T = any>(env: Env, path: string, init: RequestInit = {}): Promise<T> {
  if (!env.WHOP_API_KEY) throw new Error("WHOP_API_KEY not set");
  const res = await fetch(`${env.WHOP_API_BASE}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.WHOP_API_KEY}`, "content-type": "application/json", ...(init.headers || {}) },
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`Whop ${path} ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json() as Promise<T>;
}

export type AccessLevel = "admin" | "customer" | "no_access";
/** GET /users/{id}/access/{resource_id} → { has_access, access_level } (resource = experience/product/company id). */
export async function checkAccess(env: Env, userId: string, resourceId: string): Promise<AccessLevel> {
  const r = await whopApi<{ has_access?: boolean; access_level?: AccessLevel }>(env, `/users/${encodeURIComponent(userId)}/access/${encodeURIComponent(resourceId)}`);
  return r.access_level ?? (r.has_access ? "customer" : "no_access");
}

export async function getUser(env: Env, userId: string): Promise<{ id: string; username?: string; name?: string; email?: string } | null> {
  try { return await whopApi(env, `/users/${encodeURIComponent(userId)}`); } catch { return null; }
}
