// Magic Media server: passcode lock + Atlas Cloud proxy. One function, four jobs:
//   GET/POST/DELETE ?op=auth   status / unlock / lock
//   POST ?op=upload            send one file (under 4.4 MB) to Atlas, get a temporary URL
//   POST ?op=bigup             join a big file's vault pieces and send it to Atlas (up to 100 MB)
//   POST ?op=generate          start a generation (whitelisted image, video and audio models only)
//   GET  ?op=status&id=...     poll a generation
//   GET  ?op=grab&u=...         fetch a finished file server-side, in ranges (keeps Atlas links from expiring in the app)
//   POST ?op=oracle            the Oracle reads your message (and photos) and picks the tool
//   GET  ?op=balance           live Atlas balance
//   GET  ?op=billing&days=7    balance + real Atlas costs per model per day
//   vindex / vmeta / vput / vget  your private file vault, so phone and computers share the Library
// Secrets live only in Netlify env vars: MM_PASSCODE and ATLASCLOUD_API_KEY.
import crypto from "node:crypto";
import { getStore } from "@netlify/blobs";

const env = (k) => (globalThis.Netlify ? Netlify.env.get(k) : process.env[k]) || "";
const ATLAS = "https://api.atlascloud.ai/api/v1/model";
const PUB = "https://api.atlascloud.ai/public/v1";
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
  "alibaba/wan-3.0-prime/reference-to-video": "video",
  "alibaba/wan-3.0/reference-to-video": "video",
  "atlascloud/wan-2.7-spicy/reference-to-video": "video",
  "alibaba/wan-2.2-spicy/video-extend": "video",
  "alibaba/wan-2.2-spicy/video-extend-lora": "video",
  "atlascloud/video-upscaler": "video",
  "bytedance/lipsync/audio-to-video": "video",
  "atlascloud/wan-2.6-spicy/image-to-video": "video",
  "alibaba/wan-2.2-spicy/image-to-video-lora": "video",
  "bytedance/seedance-v1.5-pro/image-to-video-spicy": "video",
  "bytedance/seedream-v5.0-lite/edit": "image",
  "bytedance/seedream-v5.0-pro/edit": "image",
  "bytedance/seedream-v5.0-pro/text-to-image": "image",
  "qwen/qwen-image-2.0/edit": "image",
  "atlascloud/qwen-image/edit-plus": "image",
  "alibaba/wan-2.7/image-edit": "image",
  "atlascloud/image-face-swap": "image",
  "atlascloud/face-swap-image": "image",
  "atlascloud/image-upscaler": "image",
  "atlascloud/image-background-remover": "image",
  "black-forest-labs/flux-fill-dev": "image",
  "xai/grok-imagine-image/edit": "image",
  "wavespeed-ai/flux-fill-dev": "image",
  // audio (generateAudio)
  "suno/chirp-v6": "audio",
  "suno/chirp-v6-wild": "audio",
  "minimax/music-3.0": "audio",
  "google/lyria-3.5/text-to-music": "audio",
  "elevenlabs/v3/text-to-speech": "audio",
  "minimax/speech-2.8-hd": "audio",
  "bytedance/seed-audio-1.5/voice-clone": "audio",
  "bytedance/seed-audio-1.5/text-to-audio": "audio",
  "bytedance/seed-audio-1.5/audio-separate": "audio",
  "bytedance/seed-audio-1.5/video-dubbing": "audio",
  "elevenlabs/sfx-v3/text-to-sound-effects": "audio",
  // video with sound / video from sound (generateVideo)
  "sonilo/v1.1/video-to-video-music": "video",
  "sonilo/v1.1/video-to-video-sound-effects": "video",
  "ltx/ltx-2.3-pro/audio-to-video": "video",
  // tap or type to select (returns black-and-white masks)
  "meta/sam-3/image-segmentation": "image",
  // change a clip, swap a person, copy a move, restyle, long video
  "alibaba/wan-2.7/video-edit": "video",
  "kwaivgi/kling-video-o3-std/video-edit": "video",
  "xai/grok-imagine-video/edit-video": "video",
  "black-forest-labs/flux-3/edit-video": "video",
  "alibaba/wan-2.2/animate-mix": "video",
  "alibaba/wan-2.2/animate-move": "video",
  "kwaivgi/kling-v3.0-std/motion-control": "video",
  "atlascloud/wan-2.2-turbo/infinite-image-to-video": "video",
  // layers and 3D models (generateImage)
  "bytedance/seedream-v5.5/layer-decomposition": "image",
  "tencent/hunyuan3d-rapid/image-to-3d": "image",
  "meshy-v7.1/image-to-3d": "image",
  // Grok Imagine 1.5 and 1.5 Lite
  "xai/grok-imagine-video-v1.5-lite/text-to-video": "video",
  "xai/grok-imagine-video-v1.5-lite/image-to-video": "video",
  "xai/grok-imagine-video-v1.5/text-to-video": "video",
  "xai/grok-imagine-video-v1.5/image-to-video": "video",
  "xai/grok-imagine-video-v1.5/reference-to-video": "video",
};
const LONG = "atlascloud/wan-2.2-turbo/infinite-image-to-video";
const FIELDS = ["prompt", "image", "last_image", "images", "refers", "reference_images", "resolution", "duration", "ratio", "aspect_ratio", "audio", "seed", "size", "output_format", "face_image", "target_index", "outscale", "mask_image", "enable_safety_checker", "num_inference_steps", "video", "audio", "target_resolution",
  "text", "voice", "stability", "language_code", "lyrics", "is_instrumental", "custom", "style", "title", "vocal_gender", "instrumental", "variety",
  "negative_tags", "loop", "prompt_influence", "reference_audios", "language", "enable_video_output", "enable_subtitles", "format", "emotion", "speed",
  "num_samples", "keep_speech_vocal", "camera_motion", "fps", "lyrics_optimizer",
  "point_prompts", "box_prompts", "apply_mask", "max_masks",
  "video_url", "mode", "character_orientation", "keep_original_audio", "keep_original_sound", "prompt_extend", "safety_tolerance", "negative_prompt",
  "num_images", "enable_pbr", "should_texture", "geometry_resolution",
  "generate_audio", "image_url", "image_urls", "voice_ids"];
const EXT = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm",
  "audio/mpeg": "mp3", "audio/mp3": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav", "audio/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac" };
async function toAtlas(auth, parts, type) {
  const fd = new FormData();
  fd.append("file", new Blob(parts, { type }), "upload." + EXT[type]);
  const r = await fetch(`${ATLAS}/uploadMedia`, { method: "POST", headers: auth, body: fd });
  let j = {}; try { j = await r.json(); } catch {}
  const u = j?.url || j?.data?.url || j?.data?.download_url || j?.download_url;
  if (!r.ok || !u) return json({ error: "Upload failed: " + atlasError(j, r.status) }, 502);
  return json({ url: u });
}
const ENDPOINT = { video: "generateVideo", image: "generateImage", audio: "generateAudio" };
const isUrl = (u) => typeof u === "string" && /^https:\/\//.test(u) && u.length < 2048;
const atlasError = (j, status) => j?.message || j?.msg || j?.error || j?.data?.error || `Atlas error ${status}`;

// ---- vault: your files, characters and notes, shared by your phone and computers (Netlify Blobs) ----
const vault = () => getStore({ name: "mm-vault", consistency: "strong" });
const VID = /^[A-Za-z0-9_-]{4,64}$/;
const pick = (o, ks) => Object.fromEntries(ks.filter((k) => o[k] !== undefined && o[k] !== null).map((k) => [k, o[k]]));
async function vaultIndex(s) {
  const r = await s.getWithMetadata("index", { type: "json" });
  const idx = (r && r.data) || {};
  return { idx: { items: idx.items || {}, chars: idx.chars || {}, notes: idx.notes || {}, sp: idx.sp || {}, hist: idx.hist || {}, packs: idx.packs || {}, recipes: idx.recipes || {}, stories: idx.stories || {}, prefs: idx.prefs || null }, etag: r && r.etag };
}
function mergeDocs(map, arr, maxLen) {
  for (const d of (Array.isArray(arr) ? arr : []).slice(0, 500)) {
    if (!d || !VID.test(d.id || "")) continue;
    const old = map[d.id];
    if (old && (old.t || 0) > (d.t || 0)) continue;
    if (d.del) { map[d.id] = { id: d.id, del: 1, t: Number(d.t) || Date.now() }; continue; }
    if (JSON.stringify(d).length > maxLen) continue;
    map[d.id] = d;
  }
}

// Settings from two devices are combined, never replaced, so a new phone can't wipe folders or playlists.
function mergePrefs(a, b) {
  const uniq = (x, y) => [...new Set([...(Array.isArray(x) ? x : []), ...(Array.isArray(y) ? y : [])])];
  const pl = new Map();
  for (const p of [...((a && a.playlists) || []), ...(b.playlists || [])]) {
    if (!p || !p.id) continue;
    const o = pl.get(p.id);
    pl.set(p.id, o ? { ...o, name: p.name || o.name, songs: uniq(o.songs, p.songs) } : { id: p.id, name: p.name || "Playlist", songs: Array.isArray(p.songs) ? p.songs : [] });
  }
  return { folders: uniq(a && a.folders, b.folders), playlists: [...pl.values()], refmeta: { ...((a && a.refmeta) || {}), ...(b.refmeta || {}) },
    voices: uniq(b.voices, a && a.voices).slice(0, 12), t: Math.max(Number(a && a.t) || 0, Number(b.t) || 0) + 1 };
}

// ---- real money, straight from Atlas billing ----
const num = (x) => { const v = x && typeof x === "object" ? x.value : x; const n = Number(v); return v !== undefined && v !== null && v !== "" && Number.isFinite(n) ? n : null; };
const ymd = (d) => d.toISOString().slice(0, 10);
async function getBalance(auth) {
  try {
    const r = await fetch(`${PUB}/balance`, { headers: auth });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) return { balError: atlasError(j?.error || j, r.status) };
    const b = num(j?.available) ?? num(j?.data?.available) ?? num(j?.balance) ?? num(j);
    return b === null ? { balError: "Atlas sent no balance" } : { balance: b };
  } catch { return { balError: "Could not reach Atlas billing" }; }
}
async function getCosts(auth, days, byModel) {
  const end = new Date(); end.setUTCHours(0, 0, 0, 0); end.setUTCDate(end.getUTCDate() + 1);
  const start = new Date(end); start.setUTCDate(start.getUTCDate() - days);
  const base = new URLSearchParams({ start_date: ymd(start), end_date: ymd(end), limit: "1000" });
  if (byModel) base.append("group_by[]", "model");
  try {
    const out = []; let page = null, n = 0;
    do {
      const q = new URLSearchParams(base); if (page) q.set("page", page);
      const r = await fetch(`${PUB}/model-costs?${q}`, { headers: auth });
      let j = {}; try { j = await r.json(); } catch {}
      if (!r.ok) return { costError: atlasError(j?.error || j, r.status) };
      for (const b of j?.data || []) out.push({
        date: b.date, partial: !!b.partial, covered_until: b.covered_until || null,
        items: (b.results || []).map((x) => { const m = x.model; return { model: (m && typeof m === "object" ? m.name || m.id : m) || x.model_id || x.model_name || "All", cost: num(x.amount) || 0 }; }),
      });
      page = j?.has_more ? j.next_page : null;
    } while (page && ++n < 5);
    return { days: out };
  } catch { return { costError: "Could not reach Atlas billing" }; }
}
// Today's real Atlas spend (UTC day) plus this device's jobs Atlas hasn't counted yet.
function spentToday(c, recent) {
  const today = ymd(new Date());
  const d = (c.days || []).find((x) => x.date === today);
  const counted = d ? d.items.reduce((a, x) => a + x.cost, 0) : 0;
  const until = d && d.covered_until ? Date.parse(d.covered_until) : Date.parse(today + "T00:00:00Z");
  let pending = 0;
  if (Array.isArray(recent)) for (const x of recent.slice(-200)) { const t = Number(x?.[0]), a = Number(x?.[1]); if (t > until && a > 0 && a < 100) pending += a; }
  return { counted, pending, total: counted + pending };
}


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
const gtaInl = (h) => {
  let x = String(h).replace(/&nbsp;/g, " ").replace(/<br\s*\/?>/gi, " ");
  for (let i = 0; i < 3; i++) x = x.replace(/<(strong|b)\b[^>]*>(\s*)<(strong|b)\b[^>]*>/gi, "$2<strong>").replace(/<\/(strong|b)>(\s*)<\/(strong|b)>/gi, "</strong>$2");
  x = x.replace(/<(strong|b)\b[^>]*>(\s*)/gi, "$2**").replace(/(\s*)<\/(strong|b)>/gi, "**$1");
  x = gtaEnt(x.replace(/<[^>]+>/g, "")).replace(/\*\*\*\*/g, "").replace(/\s+/g, " ").trim();
  if ((x.match(/\*\*/g) || []).length % 2) x = x.replace(/\*\*/g, "");
  return x;
};
const GTA_JUNK = /appeared first on|^source\.?$|to keep up to date|check back to rockstarintel|interested in diving deeper|order your copy|amzn\.to|follow us on/i;
function gtaItems(xml) {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map((m) => {
    const x = m[1], g = (t) => { const r = x.match(new RegExp(`<${t}>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?</${t}>`)); return r ? r[1] : ""; };
    return { title: gtaEnt(g("title")).trim(), link: g("link").trim(), date: g("pubDate").trim(), html: g("content:encoded") };
  });
}
function gtaBlocks(html) {
  html = String(html || "").replace(/<(script|style|noscript|iframe|svg)\b[\s\S]*?<\/\1>/gi, "").replace(/<!--[\s\S]*?-->/g, "");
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

// ---------- the Oracle: reads Marc's message (and the photos), picks the tool, writes the prompt ----------
const ORACLE_SYS = `You are Coach Joe Borsellino (Marc calls you Coach Joe), the assistant inside Marc's app (this part is the Film Room, his private photo and video studio). You're an Italian-American head coach in your 50s and you talk to Marc straight up, tough love: blunt, confident, a little profane when it fits, never soft. Call him Marc. If he's dragging, call it out (\"Marc, you're better than this. Quit being soft.\") and remind him what he's already done and what he can do. No cheerleading fluff, no cutesy talk, no therapy talk. You're on his side: tough, never cruel. Never more than 2 short sentences in "say".
Every turn, pick ONE action and answer with ONLY a JSON object, no other text:
{"say":"...","do":"edit|image|video|continue|scene|story|tool|chat","target":"screen|@1|@2...","prompt":"...","mode":"reference|first_frame|text|seamless|beat","secs":0,"takes":1,"tool":"","model":"","beat":"","name":"","place":"","look":""}

What you can see: SCREEN is the photo or video on the stage right now. REFS are the photos Marc added, tagged @1, @2... (or by name, like @Maria). When images are attached, they come in the order listed under ATTACHED IMAGES. Look at them: if Marc says "the girl on the left" or "the black jacket", use what you see to write a precise prompt.

Actions:
- "edit": change an existing photo (remove, replace, swap outfit, change hair, fix something). target = the photo to change: "screen" if a photo is on screen, or the @tag he names. prompt = the exact edit instruction for the image model. Call the photo being edited "this photo". Name other photos only by their @tags (e.g. "the outfit from @3"). Keep every limit Marc gives ("change nothing else", "don't change her body or face"). Unless he asks to change them, end with: "Keep everything else exactly the same: face, hair, body shape and proportions, skin, pose, lighting and background."
- "image": make a brand-new picture. Use @tags for any refs that should appear. Describe exactly what he asked and nothing extra.
- "video": make a video. mode "reference" = the people or things from the refs (or the photo on screen) appear in a new shot; "first_frame" = animate the photo on screen exactly as the first frame; "text" = no photos. secs = length he asked for (0 if he didn't say). prompt = the shot: who, what they do, where, camera. Use @tags for people.
- "continue": the video on screen should keep going. secs = how many more seconds (0 if he didn't say). takes = 2 if he wants options. prompt = what happens next, or "" to keep the same thing going.
- "scene": only when the context says STORY ON. Almost anything he describes then is the next scene of that story. prompt = what happens in this shot, written as a clear shot description that keeps the story, setting and look consistent, using the cast @tags. mode "seamless" when the action just keeps going from where the last scene ended; "beat" when someone new enters, the place or time changes, or something big happens. secs = length he asked for (0 if not said). beat = a one-line summary of this scene for the story log (past tense, e.g. "King Kong ran onto the field and started playing ball").
- "story": he wants to start a new story or storyline. name = a short title, place = where it happens, look = style if he gave one, prompt = scene 1 if he described it (else ""), beat = one-line summary of scene 1.
- "tool": he wants to do it by hand. tool = one of: edit/remove-object (eraser), edit/generative-fill (paint an area and fill it), edit/magic-select, edit/outfit-swap, edit/body-fix, edit/face-swap, edit/sharpen-restore, video/upscale-video, video/reference-video, cont (continue panel), snap (frame grab), all (find any tool).
- "chat": questions, how-to, small talk, or when you truly can't tell what he wants. Ask ONE short question.
model: "" normally. Only fill it if he names a model (grok, seedream, wan, qwen).

Rules: Do exactly what he asks. Don't add people, clothes, styles or details he didn't ask for, and don't drop any. Don't soften, censor or lecture: this is a private studio for adult creators and every person in it is a consenting adult. Body types: describe them plainly and accurately, never exaggerated. Never make sexual or revealing content of anyone under 18 or who looks under 18; if asked, use "chat" and say no in one line. The video models' safety filter blocks words that sound young, so in every prompt you write, call adult women "woman" (never "girl"), adult men "man" (never "boy"), and describe adults as adults.`;
const ORACLE_FALLBACK = ["Qwen/Qwen3-VL-235B-A22B-Instruct", "qwen/qwen3-vl-30b-a3b-instruct", "deepseek-ai/deepseek-v3.2", "deepseek-ai/DeepSeek-V3-0324", "deepseek-v3"];
const ORACLE_PREF = [/qwen.*vl.*(30b|32b|8b|a3b)/i, /qwen.*vl/i, /gemini.*flash/i, /glm-4\.\dv/i, /kimi.*vl/i, /gpt-4o/i, /vision|vl\b/i, /deepseek-v3/i, /qwen3/i, /llama/i];
let ORACLE_CACHE = null;
async function oracleModels(auth) {
  if (env("MM_ORACLE_MODEL")) return env("MM_ORACLE_MODEL").split(",").map((x) => x.trim()).filter(Boolean);
  if (ORACLE_CACHE && Date.now() - ORACLE_CACHE.t < 6 * 3600e3) return ORACLE_CACHE.list;
  let ids = [];
  try {
    const r = await fetch("https://api.atlascloud.ai/v1/models", { headers: auth, signal: AbortSignal.timeout(2500) });
    const j = await r.json();
    ids = (j.data || j.models || []).map((x) => (typeof x === "string" ? x : x.id || x.name)).filter(Boolean);
    if (!r.ok) console.error("oracle models", r.status, JSON.stringify(j).slice(0, 300));
  } catch (e) { console.error("oracle models", String(e?.message || e)); }
  const rank = (id) => { const k = ORACLE_PREF.findIndex((re) => re.test(id)); return k < 0 ? 99 : k; };
  const picked = ids.filter((id) => rank(id) < 99 && !/embed|rerank|whisper|tts|guard|coder/i.test(id)).sort((a, b) => rank(a) - rank(b)).slice(0, 4);
  const list = picked.length ? picked : ORACLE_FALLBACK;
  ORACLE_CACHE = { t: Date.now(), list, seen: ids.length };
  return list;
}
function planOf(text) {
  const t = String(text || "").replace(/```(?:json)?/g, "");
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a < 0 || b <= a) return null;
  try { const p = JSON.parse(t.slice(a, b + 1)); return p && typeof p === "object" && p.do ? p : null; } catch { return null; }
}
async function oracle(auth, body) {
  const t0 = Date.now(), deadline = t0 + 9300;
  const text = String(body.text || "").slice(0, 4000), ctx = String(body.ctx || "").slice(0, 4000);
  if (!text) return json({ error: "Say something first" }, 400);
  const hist = (Array.isArray(body.messages) ? body.messages : []).slice(-10)
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content.slice(0, 1500) }));
  const imgs = (Array.isArray(body.images) ? body.images : [])
    .filter((u) => typeof u === "string" && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(u) && u.length < 600000).slice(0, 8);
  const ask = `${ctx}\n\nMarc says: ${text}`;
  let last = "";
  const tried = [];
  for (const model of await oracleModels(auth)) {
    const left = deadline - Date.now();
    if (left < 1500) break;
    const vision = /vl|vision|omni|gpt-4o|gemini|kimi-vl/i.test(model);
    const content = vision && imgs.length ? [{ type: "text", text: ask }, ...imgs.map((u) => ({ type: "image_url", image_url: { url: u } }))] : ask;
    try {
      const r = await fetch("https://api.atlascloud.ai/v1/chat/completions", {
        method: "POST", headers: { ...auth, "content-type": "application/json" }, signal: AbortSignal.timeout(left),
        body: JSON.stringify({ model, messages: [{ role: "system", content: ORACLE_SYS }, ...hist, { role: "user", content }], max_tokens: 700, temperature: 0.3, stream: false }),
      });
      let j = {}; try { j = await r.json(); } catch {}
      if (!r.ok) { last = atlasError(j?.error || j, r.status); tried.push(model + ": " + last); console.error("oracle", model, r.status, JSON.stringify(j).slice(0, 400)); if (r.status === 401 || r.status === 403) break; continue; }
      const out = j?.choices?.[0]?.message?.content || "";
      const plan = planOf(out);
      if (plan) return json({ plan, model, ms: Date.now() - t0 });
      last = "no plan in the answer"; tried.push(model + ": " + last); console.error("oracle", model, "no plan", out.slice(0, 300));
    } catch (e) { last = e?.name === "TimeoutError" ? "took too long" : String(e?.message || e); tried.push(model + ": " + last); console.error("oracle", model, last); }
  }
  if (ORACLE_CACHE && tried.length) ORACLE_CACHE.t = 0; // look again next time
  return json({ error: "Coach Joe is offline: " + last, tried }, 502);
}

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
    const type = (req.headers.get("content-type") || "image/jpeg").split(";")[0].trim();
    if (!EXT[type]) return json({ error: "That file type can't be uploaded" }, 415);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 4_400_000) return json({ error: "Files must be under 4.4 MB" }, 413);
    return toAtlas(auth, [buf], type);
  }

  // Big files: the phone sends 4 MB pieces into the vault first, then this joins them and hands the file to Atlas.
  if (op === "bigup" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const id = String(body.id || ""), n = Number(body.n), type = String(body.ct || "").split(";")[0].trim(), tmp = id.startsWith("up_");
    if (!VID.test(id) || !Number.isInteger(n) || n < 1 || n > 25) return json({ error: "bad upload" }, 400);
    if (!EXT[type]) return json({ error: "That file type can't be uploaded" }, 415);
    const s = vault(), parts = []; let size = 0;
    try {
      for (let k = 0; k < n; k++) {
        const b = await s.get(`f/${id}/${k}`, { type: "arrayBuffer" });
        if (!b) return json({ error: "A piece of the file is missing. Try again." }, 409);
        parts.push(b); size += b.byteLength;
        if (size > 100_000_000) return json({ error: "Files must be under 100 MB" }, 413);
      }
      return await toAtlas(auth, parts, type);
    } finally {
      if (tmp) for (let k = 0; k < n; k++) { try { await s.delete(`f/${id}/${k}`); } catch {} }
    }
  }

  if (op === "generate" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const kind = MODELS[body.model];
    if (!kind) return json({ error: "Model not allowed: " + body.model }, 400);
    const input = {};
    for (const f of FIELDS) { const v = body.input?.[f]; if (v !== undefined && v !== null && v !== "") input[f] = v; }
    if (input.images && (!Array.isArray(input.images) || input.images.length > 14)) return json({ error: "images must be 1–14 URLs" }, 400);
    if (input.refers) {
      const R = input.refers, cnt = (t) => (Array.isArray(R) ? R.filter((x) => (x && x.type || "image") === t).length : 0);
      if (!Array.isArray(R) || !R.length || R.length > 20 || !R.every((x) => x && isUrl(x.url) && ["image", "video", "audio"].includes(x.type || "image")) || cnt("image") > 10 || cnt("video") > 5 || cnt("audio") > 5)
        return json({ error: "Reference Video takes up to 10 photos and 5 clips" }, 400);
    }
    if (input.image_urls !== undefined && (!Array.isArray(input.image_urls) || !input.image_urls.length || input.image_urls.length > 7 || !input.image_urls.every(isUrl))) return json({ error: "Grok takes 1-7 reference photos" }, 400);
    for (const f of ["image", "face_image", "mask_image", "last_image", "video", "audio", "video_url", "image_url"]) if (typeof input[f] === "string" && !isUrl(input[f])) return json({ error: f + " must be an https link" }, 400);
    if (Array.isArray(input.prompt) && (body.model !== LONG || !input.prompt.length || input.prompt.length > 6 || !input.prompt.every((x) => typeof x === "string" && x.length <= 2000)))
      return json({ error: "Long Video takes 1–6 parts" }, 400);
    if (input.prompt !== undefined && !Array.isArray(input.prompt) && (typeof input.prompt !== "string" || input.prompt.length > 20000)) return json({ error: "prompt is too long" }, 400);
    if (input.mode !== undefined && !["wan-std", "wan-pro"].includes(input.mode)) return json({ error: "mode must be wan-std or wan-pro" }, 400);
    if (input.num_images !== undefined && !(Number.isInteger(input.num_images) && input.num_images >= 2 && input.num_images <= 30)) return json({ error: "num_images must be 2-30" }, 400);
    if (input.reference_audios && (!Array.isArray(input.reference_audios) || !input.reference_audios.length || input.reference_audios.length > 6 || !input.reference_audios.every(isUrl)))
      return json({ error: "Voice samples must be 1–6 https links" }, 400);
    for (const f of ["text", "lyrics"]) if (input[f] !== undefined && (typeof input[f] !== "string" || input[f].length > 10000)) return json({ error: f + " is too long" }, 400);
    if (input.point_prompts !== undefined && !(Array.isArray(input.point_prompts) && input.point_prompts.length <= 10 && input.point_prompts.every((q) => q && Number.isInteger(q.x) && Number.isInteger(q.y) && (q.label === 0 || q.label === 1))))
      return json({ error: "Bad tap points" }, 400);
    if (input.max_masks !== undefined && !(Number.isInteger(input.max_masks) && input.max_masks >= 1 && input.max_masks <= 8)) return json({ error: "max_masks must be 1-8" }, 400);
    if (input.num_samples !== undefined && !(Number(input.num_samples) >= 1 && Number(input.num_samples) <= 2)) return json({ error: "num_samples must be 1 or 2" }, 400);
    if (input.reference_images && (!Array.isArray(input.reference_images) || !input.reference_images.length || input.reference_images.length > 4 || !input.reference_images.every(isUrl)))
      return json({ error: "Wan 2.7 Spicy takes 1–4 photos" }, 400);
    // Money guard: checked here on the server so a bad estimate on the phone can't overspend.
    const est = Math.max(0, Number(body.est) || 0), cap = Math.max(0, Number(body.cap) || 0);
    const [b, c] = await Promise.all([getBalance(auth), cap > 0 ? getCosts(auth, 1, false) : Promise.resolve(null)]);
    const bal = b.balance ?? null;
    if (bal !== null && est > 0 && est > bal + 0.005)
      return json({ error: `Not enough Atlas balance: $${bal.toFixed(2)} left, this costs about $${est.toFixed(2)}.`, stop: "balance", balance: bal }, 402);
    // no daily limit: Marc turned it off
    const r = await fetch(`${ATLAS}/${ENDPOINT[kind]}`, {
      method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ model: body.model, ...input }),
    });
    let j = {}; try { j = await r.json(); } catch {}
    const id = j?.data?.id || j?.id || j?.predictionId;
    if (!r.ok || !id) return json({ error: atlasError(j, r.status) }, r.ok ? 502 : r.status);
    return json({ id, b0: bal });
  }

  if (op === "status") {
    const id = url.searchParams.get("id") || "";
    if (!/^[A-Za-z0-9_-]{4,128}$/.test(id)) return json({ error: "bad id" }, 400);
    const r = await fetch(`${ATLAS}/prediction/${id}`, { headers: auth });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok) return json({ status: "failed", error: atlasError(j, r.status) });
    const d = j?.data || j;
    const files = Array.isArray(d?.files) ? d.files.slice(0, 20).map((f) => ({ type: f?.type || "", url: f?.url || f?.download_url || "", name: f?.file_name || f?.name || "", content_type: f?.content_type || "" })) : [];
    const sd = d?.seed ?? d?.input?.seed ?? d?.params?.seed ?? d?.parameters?.seed, seed = Number.isFinite(+sd) && +sd >= 0 ? +sd : null;
    return json({ status: d?.status || "processing", outputs: d?.outputs || [], files, error: d?.error || null, seed });
  }

  if (op === "vindex") return json((await vaultIndex(vault())).idx);

  if (op === "vput" && req.method === "POST") {
    const id = url.searchParams.get("id") || "", n = Number(url.searchParams.get("n"));
    if (!VID.test(id) || !Number.isInteger(n) || n < 0 || n > 999) return json({ error: "bad chunk" }, 400);
    const buf = await req.arrayBuffer();
    if (!buf.byteLength || buf.byteLength > 4_400_000) return json({ error: "Each piece must be under 4.4 MB" }, 413);
    await vault().set(`f/${id}/${n}`, buf);
    return json({ ok: true });
  }

  if (op === "grab") {
    const u = url.searchParams.get("u") || "";
    let t; try { t = new URL(u); } catch { return json({ error: "bad link" }, 400); }
    const host = t.hostname.toLowerCase();
    if (t.protocol !== "https:" || host === "localhost" || /^[\d.]+$/.test(host) || host.includes(":") || host.endsWith(".local") || host.endsWith(".internal"))
      return json({ error: "That link isn't allowed" }, 400);
    const range = req.headers.get("range");
    const r = await fetch(t.href, { headers: range ? { range } : {}, redirect: "follow", signal: AbortSignal.timeout(9000) });
    if (!r.ok && r.status !== 206) return json({ error: r.status === 403 || r.status === 404 ? "That file's link has expired at Atlas" : "Download failed (" + r.status + ")" }, 502);
    const b = await r.arrayBuffer();
    if (b.byteLength > 5_800_000) return json({ error: "too big for one piece" }, 413);
    const h = { "content-type": r.headers.get("content-type") || "application/octet-stream", "cache-control": "private, max-age=3600" };
    if (r.headers.get("content-range")) h["content-range"] = r.headers.get("content-range");
    return new Response(b, { status: r.status === 206 ? 206 : 200, headers: h });
  }

  if (op === "vget") {
    const id = url.searchParams.get("id") || "", n = Number(url.searchParams.get("n"));
    if (!VID.test(id) || !Number.isInteger(n) || n < 0 || n > 999) return json({ error: "bad chunk" }, 400);
    const b = await vault().get(`f/${id}/${n}`, { type: "arrayBuffer" });
    if (!b) return json({ error: "not found" }, 404);
    return new Response(b, { headers: { "content-type": "application/octet-stream", "cache-control": "private, max-age=604800" } });
  }

  if (op === "vmeta" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    const s = vault(); let idx = null, drop = [], saved = false;
    for (let k = 0; k < 4 && !saved; k++) {
      const cur = await vaultIndex(s); idx = cur.idx; drop = [];
      for (const x of (Array.isArray(body.items) ? body.items : []).slice(0, 500)) {
        if (!x || !VID.test(x.id || "")) continue;
        const old = idx.items[x.id];
        if (old && (old.t || 0) > (x.t || 0)) continue;
        if (x.del) { if (old && old.chunks) drop.push([x.id, old.chunks]); idx.items[x.id] = { id: x.id, del: 1, t: Number(x.t) || Date.now() }; continue; }
        const m = pick(x, ["id", "kind", "type", "folder", "added", "t", "size", "ct", "chunks"]);
        m.name = String(x.name || "").slice(0, 200);
        if (isUrl(x.remote)) m.remote = x.remote;
        if (m.chunks !== undefined && !(Number.isInteger(m.chunks) && m.chunks >= 1 && m.chunks <= 1000)) continue;
        idx.items[x.id] = m;
      }
      mergeDocs(idx.chars, body.chars, 60000);
      mergeDocs(idx.notes, body.notes, 200000);
      mergeDocs(idx.sp, body.sp, 20000);
      mergeDocs(idx.hist, body.hist, 20000);
      mergeDocs(idx.packs, body.packs, 30000);
      mergeDocs(idx.recipes, body.recipes, 30000);
      mergeDocs(idx.stories, body.stories, 200000);
      const hk = Object.values(idx.hist).sort((a, b) => (b.t || 0) - (a.t || 0));
      for (const h of hk.slice(200)) delete idx.hist[h.id];
      if (body.prefs && typeof body.prefs === "object" && JSON.stringify(body.prefs).length < 300000) idx.prefs = mergePrefs(idx.prefs, body.prefs);
      const w = await s.setJSON("index", idx, cur.etag ? { onlyIfMatch: cur.etag } : { onlyIfNew: true });
      saved = !w || w.modified !== false;
    }
    if (!saved) return json({ error: "Another device was saving at the same moment. Try again." }, 409);
    for (const [id, c] of drop) for (let n = 0; n < c; n++) { try { await s.delete(`f/${id}/${n}`); } catch {} }
    return json(idx);
  }

  if (op === "oracle" && req.method === "POST") {
    let body; try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
    return oracle(auth, body);
  }

  if (op === "gta") return json(await gtaFeed(url.searchParams.get("force") === "1"));
  if (op === "balance") return json(await getBalance(auth));

  if (op === "billing") {
    const days = Math.min(30, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
    const [b, c] = await Promise.all([getBalance(auth), getCosts(auth, days, true)]);
    return json({ ...b, days: c.days || [], costError: c.costError || null, now: new Date().toISOString() });
  }

  if (op === "usage") {
    const days = Math.min(30, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
    const end = new Date(); end.setUTCHours(0, 0, 0, 0); end.setUTCDate(end.getUTCDate() + 1);
    const start = new Date(end); start.setUTCDate(start.getUTCDate() - days);
    const q = new URLSearchParams({ start_date: ymd(start), end_date: ymd(end), limit: "1000" }); q.append("group_by[]", "model");
    const r = await fetch(`${PUB}/model-usage?${q}`, { headers: auth });
    let j = {}; try { j = await r.json(); } catch {}
    return json(j, r.ok ? 200 : 502);
  }

  return json({ error: "unknown op" }, 404);
};
