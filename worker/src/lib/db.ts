import type { Env } from "../env";

export async function first<T = any>(env: Env, sql: string, ...binds: unknown[]): Promise<T | null> {
  return (await env.DB.prepare(sql).bind(...binds).first<T>()) ?? null;
}
export async function all<T = any>(env: Env, sql: string, ...binds: unknown[]): Promise<T[]> {
  const r = await env.DB.prepare(sql).bind(...binds).all<T>();
  return r.results ?? [];
}
export async function run(env: Env, sql: string, ...binds: unknown[]) {
  return env.DB.prepare(sql).bind(...binds).run();
}
export async function getSetting(env: Env, key: string): Promise<string | null> {
  const r = await first<{ value: string }>(env, "SELECT value FROM settings WHERE key = ?", key);
  return r?.value ?? null;
}
export async function setSetting(env: Env, key: string, value: string) {
  await run(env, "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = datetime('now')", key, value);
}
export async function logError(env: Env, scope: string, err: unknown) {
  const message = err instanceof Error ? `${err.message}` : String(err);
  console.error(`[${scope}]`, message);
  try { await run(env, "INSERT INTO errors (scope, message) VALUES (?, ?)", scope, message.slice(0, 1000)); } catch { /* ignore */ }
}
