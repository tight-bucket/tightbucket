import { decodeEntities, stripTags } from "../audit/extract";

export interface FeedItem { title: string; link: string; published: string; summary: string }

/** Minimal RSS 2.0 / Atom parser (regex; feeds are small and well-formed enough). */
export function parseFeed(xml: string): FeedItem[] {
  const items: FeedItem[] = [];
  const blocks = xml.match(/<item\b[\s\S]*?<\/item>/gi) ?? xml.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? [];
  const tag = (b: string, t: string) => {
    const m = b.match(new RegExp(`<${t}\\b[^>]*>([\\s\\S]*?)<\\/${t}>`, "i"));
    return m ? decodeEntities(m[1].replace(/^<!\[CDATA\[|\]\]>$/g, "").trim()) : "";
  };
  for (const b of blocks.slice(0, 50)) {
    let link = tag(b, "link");
    if (!link) link = b.match(/<link\b[^>]*href="([^"]+)"/i)?.[1] ?? "";
    items.push({
      title: stripTags(tag(b, "title")),
      link: decodeEntities(link),
      published: tag(b, "pubDate") || tag(b, "published") || tag(b, "updated"),
      summary: tag(b, "description") || tag(b, "content") || tag(b, "summary"),
    });
  }
  return items;
}

export async function fetchFeed(url: string, ua: string): Promise<FeedItem[]> {
  try {
    const res = await fetch(url, { headers: { "user-agent": ua, accept: "application/rss+xml, application/atom+xml, text/xml" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) return [];
    return parseFeed(await res.text());
  } catch { return []; }
}
