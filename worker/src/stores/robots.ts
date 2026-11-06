/**
 * robots.txt for the store harvest (RFC 9309, the parts that matter here). The harvest only reads public storefront
 * pages, and only where the site's robots.txt allows our agent (or *, when no group names us).
 */
export interface RobotsRules { allow: string[]; disallow: string[] }

export function parseRobots(txt: string, agent: string): RobotsRules {
  const me = agent.toLowerCase();
  const groups: { agents: string[]; allow: string[]; disallow: string[] }[] = [];
  let cur: (typeof groups)[number] | null = null;
  let lastWasAgent = false;
  for (const raw of txt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].trim();
    if (key === "user-agent") {
      if (!cur || !lastWasAgent) { cur = { agents: [], allow: [], disallow: [] }; groups.push(cur); }
      cur.agents.push(val.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (key === "allow" && val) cur.allow.push(val);
    if (key === "disallow" && val) cur.disallow.push(val);
  }
  const mine = groups.filter((g) => g.agents.some((a) => a !== "*" && me.includes(a)));
  const use = mine.length ? mine : groups.filter((g) => g.agents.includes("*"));
  return { allow: use.flatMap((g) => g.allow), disallow: use.flatMap((g) => g.disallow) };
}

function toRe(p: string): RegExp {
  const end = p.endsWith("$");
  const body = (end ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp("^" + body + (end ? "$" : ""));
}

/** Longest matching rule wins; Allow wins a tie (RFC 9309 2.2.2). */
export function robotsAllows(rules: RobotsRules, path: string): boolean {
  let best = -1, allowed = true;
  for (const [list, verdict] of [[rules.disallow, false], [rules.allow, true]] as const) {
    for (const p of list) {
      if (toRe(p).test(path) && (p.length > best || (p.length === best && verdict))) { best = p.length; allowed = verdict; }
    }
  }
  return allowed;
}
