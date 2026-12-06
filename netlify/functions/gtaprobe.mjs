// TEMPORARY diagnostic. Fetches fixed public gaming sites server-side and reports headers + snippets. Delete after use.
const HOSTS = ["www.rockstargames.com", "rockstargames.com", "graph.rockstargames.com", "www.ign.com", "ign.com", "www.gtabase.com", "rockstarintel.com"];
export default async (req) => {
  const url = new URL(req.url);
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
