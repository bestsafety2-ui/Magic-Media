// Magic Media server: passcode lock + Atlas Cloud proxy. One function, four jobs:
//   GET/POST/DELETE ?op=auth   status / unlock / lock
//   POST ?op=upload            send one image to Atlas, get a temporary URL
//   POST ?op=generate          start a generation (whitelisted models only)
//   GET  ?op=status&id=...     poll a generation
// Secrets live only in Netlify env vars: MM_PASSCODE and ATLASCLOUD_API_KEY.
import crypto from "node:crypto";

const env = (k) => (globalThis.Netlify ? Netlify.env.get(k) : process.env[k]) || "";
const ATLAS = "https://api.atlascloud.ai/api/v1/model";
const DAYS = 30;

const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { "content-type": "application/json", "cache-control": "no-store", ...headers } });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- session ----
const signingKey = () => crypto.createHash("sha256").update("magicmedia-session:" + env("MM_PASSCODE")).digest();
function checkCode(code) {
  const p = env("MM_PASSCODE");
  if (!p || typeof code !== "string") return false;
  const a = crypto.createHash("sha256").update(code).digest();
  const b = crypto.createHash("sha256").update(p).digest();
  return crypto.timingSafeEqual(a, b);
}
function sessionCookie() {
  const body = String(Date.now() + DAYS * 864e5);
  const sig = crypto.createHmac("sha256", signingKey()).update(body).digest("base64url");
  return `mm_s=${body}.${sig}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${DAYS * 86400}`;
}
function valid(req) {
  if (!env("MM_PASSCODE")) return false;
  const m = (req.headers.get("cookie") || "").match(/(?:^|;\s*)mm_s=([^;]+)/);
  if (!m) return false;
  const [body, sig] = decodeURIComponent(m[1]).split(".");
  if (!body || !sig || !(Number(body) > Date.now())) return false;
  const good = crypto.createHmac("sha256", signingKey()).update(body).digest("base64url");
  const a = Buffer.from(sig), b = Buffer.from(good);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ---- models allowed through ----
const MODELS = {
  "alibaba/wan-3.0-prime/text-to-video": "video",
  "alibaba/wan-3.0-prime/image-to-video": "video",
  "alibaba/wan-3.0/text-to-video": "video",
  "alibaba/wan-3.0/image-to-video": "video",
  "atlascloud/wan-2.6-spicy/image-to-video": "video",
  "alibaba/wan-2.2-spicy/image-to-video-lora": "video",
  "bytedance/seedance-v1.5-pro/image-to-video-spicy": "video",
  "bytedance/seedream-v5.0-lite/edit": "image",
  "bytedance/seedream-v5.0-pro/edit": "image",
  "bytedance/seedream-v5.0-pro/text-to-image": "image",
  "qwen/qwen-image-2.0/edit": "image",
  "atlascloud/qwen-image/edit-plus": "image",
  "alibaba/wan-2.7/image-edit": "image",
};
const FIELDS = ["prompt", "image", "last_image", "images", "resolution", "duration", "ratio", "audio", "seed", "size", "output_format"];
const atlasError = (j, status) => j?.message || j?.msg || j?.error || j?.data?.error || `Atlas error ${status}`;

export default async (req) => {
  const url = new URL(req.url);
  const op = url.searchParams.get("op");

  if (op === "auth") {
    if (req.method === "GET") return json({ app: "magic-media", configured: !!env("MM_PASSCODE"), engine: !!env("ATLASCLOUD_API_KEY"), ok: valid(req) });
    if (req.method === "DELETE") return json({ ok: false }, 200, { "set-cookie": "mm_s=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0" });
    if (req.method !== "POST") return json({ error: "method" }, 405);
    if (!env("MM_PASSCODE")) return json({ error: "Add MM_PASSCODE in Netlify, then redeploy." }, 503);
    let code = "";
    try { code = String((await req.json()).code || ""); } catch {}
    if (!checkCode(code)) { await sleep(1800); return json({ error: "Wrong passcode" }, 401); }
    return json({ ok: true }, 200, { "set-cookie": sessionCookie() });
  }

  if (!valid(req)) return json({ error: "locked" }, 401);
  const key = env("ATLASCLOUD_API_KEY");
  if (!key) return json({ error: "Add ATLASCLOUD_API_KEY in Netlify, then redeploy." }, 503);
  const auth = { authorization: `Bearer ${key}` };

  if (op === "upload" && req.method === "POST") {
    const type = req.headers.get("content-type") || "image/jpeg";
    if (!/^image\/(jpeg|png|webp)$/.test(type)) return json({ error: "jpeg, png or webp only" }, 415);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 4_400_000) return json({ error: "Image must be under 4.4 MB" }, 413);
    const fd = new FormData();
    fd.append("file", new Blob([buf], { type }), "ref." + type.split("/")[1].replace("jpeg", "jpg"));
    const r = await fetch(`${ATLAS}/uploadMedia`, { method: "POST", headers: auth, body: fd });
    let j = {}; try { j = await r.json(); } catch {}
    const u = j?.url || j?.data?.url || j?.data?.download_url || j?.download_url;
    if (!r.ok || !u) return json({ error: "Upload failed: " + atlasError(j, r.status) }, 502);
    return json({ url: u });
  }

  if (op === "generate" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const kind = MODELS[body.model];
    if (!kind) return json({ error: "Model not allowed: " + body.model }, 400);
    const input = {};
    for (const f of FIELDS) { const v = body.input?.[f]; if (v !== undefined && v !== null && v !== "") input[f] = v; }
    if (input.images && (!Array.isArray(input.images) || input.images.length > 14)) return json({ error: "images must be 1–14 URLs" }, 400);
    const r = await fetch(`${ATLAS}/${kind === "video" ? "generateVideo" : "generateImage"}`, {
      method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model: body.model, ...input }),
    });
    let j = {}; try { j = await r.json(); } catch {}
    const id = j?.data?.id || j?.id || j?.predictionId;
    if (!r.ok || !id) return json({ error: atlasError(j, r.status) }, r.ok ? 502 : r.status);
    return json({ id });
  }

  if (op === "status") {
    const id = url.searchParams.get("id") || "";
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(id)) return json({ error: "bad id" }, 400);
    const r = await fetch(`${ATLAS}/prediction/${id}`, { headers: auth });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) return json({ status: "failed", error: atlasError(j, r.status) });
    const d = j?.data || j;
    return json({ status: d?.status || "processing", outputs: d?.outputs || [], error: d?.error || null });
  }

  return json({ error: "unknown op" }, 404);
};
