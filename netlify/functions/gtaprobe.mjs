// ---------- GTA page: weekly GTA Online event + monthly GTA+ (RockstarINTEL feeds, which cite Rockstar's Newswire) ----------
const GTA_FEEDS = {
  week: "https://rockstarintel.com/category/grand-theft-auto/event-week/feed/",
  plus: "https://rockstarintel.com/?s=%22GTA%2B%20Month%22&orderby=date&feed=rss2",
};
let gtaCache = null;
const gtaEnt = (s) => String(s || "")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
  .replace(/&nbsp;/g, " ").replace(/&quot;/g, '"').replace(/&#039;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
  .replace(/&hellip;/g, "…").replace(/&ndash;/g, "–").replace(/&mdash;/g, "—").replace(/&rsquo;/g, "’").replace(/&lsquo;/g, "‘")
  .replace(/&ldquo;/g, "“").replace(/&rdquo;/g, "”").replace(/&amp;/g, "&");
const gtaInl = (h) => gtaEnt(String(h).replace(/<\/?(strong|b)\b[^>]*>/gi, "**").replace(/<br\s*\/?>/gi, " ").replace(/<[^>]+>/g, ""))
  .replace(/\*{4,}/g, "**").replace(/\*\*\s*\*\*/g, "").replace(/\s+/g, " ").trim();
const GTA_JUNK = /appeared first on|^source\.?$|to keep up to date|check back to rockstarintel|interested in diving deeper|order your copy|amzn\.to|follow us on/i;
function gtaItems(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const x = m[1], g = (t) => { const r = x.match(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${t}>`)); return r ? r[1] : ""; };
    return { title: gtaEnt(g("title")).trim(), link: g("link").trim(), date: g("pubDate").trim(), html: g("content:encoded") };
  });
}
function gtaBlocks(html) {
  const out = [], imgOk = (u) => /^https:\/\/(rockstarintel\.com\/wp-content\/|media-rockstargames-com\.akamaized\.net\/)[^"'\s<>]+$/.test(u);
  const re = /<(h[2-4])\b[^>]*>([\s\S]*?)<\/\1>|<p\b[^>]*>([\s\S]*?)<\/p>|<(ul|ol)\b[^>]*>([\s\S]*?)<\/\4>|<img\b[^>]*?\ssrc="([^"]+)"[^>]*>/gi;
  let m;
  while ((m = re.exec(html)) && out.length < 180) {
    if (m[1]) { const t = gtaInl(m[2]).replace(/\*\*/g, "").replace(/:\s*$/, ""); if (t) out.push({ t: "h", x: t.slice(0, 160) }); }
    else if (m[3] !== undefined) { const t = gtaInl(m[3]); if (t && !GTA_JUNK.test(t)) out.push({ t: "p", x: t.slice(0, 1500) }); }
    else if (m[4]) { const li = [...m[5].matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)].map((z) => gtaInl(z[1])).filter((t) => t && !GTA_JUNK.test(t)).slice(0, 60).map((t) => t.slice(0, 400)); if (li.length) out.push({ t: "ul", x: li }); }
    else if (m[6] && imgOk(m[6]) && !out.some((b) => b.t === "img" && b.x === m[6])) out.push({ t: "img", x: m[6] });
  }
  while (out.length && out[out.length - 1].t === "h") out.pop();
  return out;
}
async function gtaPick(url, test) {
  const r = await fetch(url, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", accept: "application/rss+xml,text/xml,*/*" }, signal: AbortSignal.timeout(12000) });
  if (!r.ok) throw new Error("feed " + r.status);
  const it = gtaItems(await r.text()).find((x) => test(x.title));
  if (!it) return null;
  const nw = (it.html.match(/href="(https:\/\/www\.rockstargames\.com\/newswire\/article\/[^"]+)"/) || [])[1] || null;
  return { title: it.title, link: it.link, date: it.date, newswire: nw, blocks: gtaBlocks(it.html) };
}
async function gtaFeed(force) {
  if (!force && gtaCache && Date.now() - gtaCache.at < 30 * 60e3) return gtaCache;
  const [week, plus] = await Promise.allSettled([
    gtaPick(GTA_FEEDS.week, (t) => /GTA Online/i.test(t) && !/red dead/i.test(t)),
    gtaPick(GTA_FEEDS.plus, (t) => /^GTA\+ Month/i.test(t)),
  ]);
  const d = { at: Date.now(), week: week.status === "fulfilled" ? week.value : null, plus: plus.status === "fulfilled" ? plus.value : null };
  if (d.week || d.plus) gtaCache = d;
  return d;
}


// TEMPORARY diagnostic. Fetches fixed public gaming sites server-side and reports headers + snippets. Delete after use.
const HOSTS = ["www.rockstargames.com", "rockstargames.com", "graph.rockstargames.com", "www.ign.com", "ign.com", "www.gtabase.com", "rockstarintel.com"];
export default async (req) => {
  const url = new URL(req.url);
  if (url.searchParams.get("feed")) { const d = await gtaFeed(true); const full = url.searchParams.get("feed") === "full"; return Response.json(full ? d : { at: d.at, week: d.week && { ...d.week, blocks: d.week.blocks.length, first: d.week.blocks.slice(0, 14) }, plus: d.plus && { ...d.plus, blocks: d.plus.blocks.length, first: d.plus.blocks.slice(0, 14) } }, { headers: { "cache-control": "no-store" } }); }
  let u;
  try { u = new URL(url.searchParams.get("u") || ""); } catch { return Response.json({ error: "bad url" }, { status: 400 }); }
  if (u.protocol !== "https:" || !HOSTS.includes(u.hostname)) return Response.json({ error: "host not allowed" }, { status: 400 });
  const find = (url.searchParams.get("find") || "").split("|").filter(Boolean).slice(0, 6);
  const off = Number(url.searchParams.get("off")) || 0, len = Math.min(6000, Number(url.searchParams.get("len")) || 1500);
  try {
    const r = await fetch(u, { headers: { "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36", "accept": "text/html,application/json,*/*", "accept-language": "en-US,en;q=0.9" }, redirect: "follow" });
    const t = await r.text();
    const hits = {};
    for (const f of find) { const i = t.indexOf(f); hits[f] = i < 0 ? null : { at: i, ctx: t.slice(Math.max(0, i - 150), i + 600) }; }
    return Response.json({
      status: r.status, final: r.url, len: t.length,
      xfo: r.headers.get("x-frame-options"), csp: (r.headers.get("content-security-policy") || "").slice(0, 600), type: r.headers.get("content-type"),
      next: t.includes("__NEXT_DATA__"), rsc: t.includes("self.__next_f"), apollo: t.includes("__APOLLO_STATE__"),
      og: [...t.matchAll(/<meta[^>]+property="og:(title|description|image)"[^>]*content="([^"]*)"/g)].map((m) => m[1] + ": " + m[2].slice(0, 200)),
      hits, slice: t.slice(off, off + len),
    }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 502 });
  }
};
export const config = { path: "/gtaprobe" };
