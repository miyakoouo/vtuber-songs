// Cloudflare Worker：網站後端
// /api/search  → AI 找歌（打一句話，回傳推薦合輯）
// 其他網址     → 交給 site/ 資料夾的靜態網頁
// 需要在 Cloudflare 設定 Secret：GEMINI_API_KEY

const API = "https://generativelanguage.googleapis.com/v1beta";
const MOODS = ["happy", "sad", "hype", "motivate", "chill", "cute", "cool", "love", "emotional", "dark"];
const LANG_NAME = { "zh-TW": "Traditional Chinese (Taiwan)", ja: "Japanese", en: "English", ko: "Korean" };
const PICK = 25;
const CANDIDATES = 70;
const MORE_MAX = 800;
const NOSTORE = { "cache-control": "no-store" };
// 太籠統、不能當成「指定歌手/歌名」的關鍵字
const GENERIC = /^(cover|covers|covered|歌ってみた|うたってみた|翻唱|커버|song|songs|music|mv|vtuber|original|オリジナル|原創|原创|anime|アニメ|game|j-?pop|k-?pop|rock|ballad|live|3d|歌|曲|歌曲)$/i;

let catalog = null, catalogAt = 0, channels = {}, modelName = null;
const hits = new Map(); // 簡易流量限制（每個 IP 每分鐘最多 6 次）

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (url.pathname === "/api/search") {
      try { return await search(req, env, ctx); }
      catch (e) { return json({ error: "server", message: String(e.message || e) }, 500); }
    }
    return env.ASSETS.fetch(req);
  },
};

const json = (data, status = 200, extra = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", ...extra } });

async function search(req, env, ctx) {
  if (!env.GEMINI_API_KEY) return json({ error: "nokey" }, 503);
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim().slice(0, 200);
  const lang = LANG_NAME[url.searchParams.get("lang")] ? url.searchParams.get("lang") : "en";
  const org = url.searchParams.get("org") || "all";
  if (q.length < 2) return json({ error: "short" }, 400);

  // 相同問題直接用快取（一天），省 AI 額度
  const cache = caches.default;
  const cacheKey = new Request(`${url.origin}/api/search?q=${encodeURIComponent(q.toLowerCase())}&lang=${lang}&org=${org}&v=5`);
  const cached = await cache.match(cacheKey);
  if (cached) return json(await cached.json(), 200, NOSTORE);

  // 流量限制
  const ip = req.headers.get("cf-connecting-ip") || "x";
  const now = Date.now();
  const rec = (hits.get(ip) || []).filter((t) => now - t < 60000);
  if (rec.length >= 6) return json({ error: "rate" }, 429);
  rec.push(now); hits.set(ip, rec);

  await loadCatalog(req, env);
  const model = await pickModel(env);

  // 第 1 步：AI 理解使用者想要什麼
  const intent = await gemini(env, model, intentPrompt(q), {
    type: "OBJECT",
    properties: {
      moods: { type: "ARRAY", items: { type: "STRING", enum: MOODS } },
      avoid: { type: "ARRAY", items: { type: "STRING", enum: MOODS } },
      energyMin: { type: "INTEGER" },
      energyMax: { type: "INTEGER" },
      type: { type: "STRING", enum: ["any", "cover", "original"] },
      keywords: { type: "ARRAY", items: { type: "STRING" } },
    },
    required: ["moods", "avoid", "energyMin", "energyMax", "type", "keywords"],
  });

  // 第 2 步：在自己的資料裡打分數，挑出候選
  const { top, matches, strict } = rank(catalog, intent, org);
  const cands = top.slice(0, CANDIDATES);
  if (!cands.length) return json({ error: "none" }, 404);

  // 第 3 步：AI 從候選中挑出最適合的歌，並寫推薦理由
  let result;
  try {
    result = await gemini(env, model, pickPrompt(q, lang, cands, strict), {
      type: "OBJECT",
      properties: {
        title: { type: "STRING" },
        description: { type: "STRING" },
        picks: {
          type: "ARRAY",
          items: { type: "OBJECT", properties: { n: { type: "INTEGER" }, reason: { type: "STRING" } }, required: ["n", "reason"] },
        },
      },
      required: ["title", "description", "picks"],
    });
  } catch {
    result = { title: q, description: "", picks: cands.slice(0, PICK).map((_, n) => ({ n, reason: "" })) };
  }

  const seen = new Set();
  const songs = [];
  for (const p of result.picks || []) {
    const s = cands[p.n];
    if (!s || seen.has(s.id)) continue;
    seen.add(s.id);
    songs.push({ id: s.id, reason: String(p.reason || "").slice(0, 120) });
    if (songs.length >= PICK) break;
  }
  // 其他所有符合條件的歌（依符合程度排序，不再呼叫 AI）
  const more = matches.filter((s) => !seen.has(s.id)).slice(0, MORE_MAX).map((s) => s.id);
  const body = { q, more, title: String(result.title || q).slice(0, 60), description: String(result.description || "").slice(0, 300), intent, songs };
  // 伺服器端快取一天（省 AI 額度）；瀏覽器不快取，確保網站更新後看得到新結果
  ctx.waitUntil(cache.put(cacheKey, json(body, 200, { "cache-control": "public, max-age=86400" })));
  return json(body, 200, NOSTORE);
}

async function loadCatalog(req, env) {
  if (catalog && Date.now() - catalogAt < 3600e3) return;
  const base = new URL(req.url).origin;
  const [s, c] = await Promise.all([
    env.ASSETS.fetch(new Request(`${base}/data/songs.json`)).then((r) => r.json()),
    env.ASSETS.fetch(new Request(`${base}/data/channels.json`)).then((r) => r.json()),
  ]);
  catalog = s.filter((x) => !x.demo);
  channels = c;
  catalogAt = Date.now();
}

async function pickModel(env) {
  if (env.GEMINI_MODEL) return env.GEMINI_MODEL;
  if (modelName) return modelName;
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": env.GEMINI_API_KEY } });
  const { models = [] } = await res.json();
  const score = (n) =>
    (/flash-lite/.test(n) ? 100 : /flash/.test(n) ? 50 : 0) +
    (/preview|exp|image|tts|audio|live/.test(n) ? -60 : 0) +
    (Number((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1]) || 0);
  modelName = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""))
    .filter((n) => n.startsWith("gemini-"))
    .sort((a, b) => score(b) - score(a))[0];
  return modelName;
}

async function gemini(env, model, text, schema) {
  for (let i = 0; i < 2; i++) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text }] }],
        generationConfig: { responseMimeType: "application/json", responseSchema: schema },
      }),
    });
    if (res.status === 429 || res.status >= 500) { await new Promise((r) => setTimeout(r, 1500)); continue; }
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error?.message || `Gemini ${res.status}`);
    return JSON.parse(data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "{}");
  }
  throw new Error("Gemini busy");
}

function intentPrompt(q) {
  return `A user is looking for VTuber songs (covers and originals) with this request:
"${q}"
Translate the request into search criteria:
- moods: 1-3 moods that fit (from: ${MOODS.join(", ")})
- avoid: moods that clearly do NOT fit (can be empty)
- energyMin / energyMax: 1 (very calm) to 5 (very intense)
- type: "cover", "original", or "any"
- keywords: specific song names, artists, anime/game titles, genres or singer names mentioned (can be empty). Include likely Japanese spellings.`;
}

function rank(list, it, org) {
  const want = new Set(it.moods || []), avoid = new Set(it.avoid || []);
  const lo = Math.max(1, Math.min(5, it.energyMin || 1)), hi = Math.max(lo, Math.min(5, it.energyMax || 5));
  const hayOf = (s) => [s.t, s.a, s.ae, s.os, channels[s.ch]?.name, channels[s.ch]?.en].filter(Boolean).join(" ").toLowerCase();
  const kws = (it.keywords || []).map((k) => k.toLowerCase().trim())
    .filter((k) => k.length >= 2 && !GENERIC.test(k))
    .filter((k) => list.filter((s) => hayOf(s).includes(k)).length <= list.length * 0.05); // 命中超過 5% 的歌就太籠統
  const scored = [];
  for (const s of list) {
    if (org !== "all" && s.org !== org) continue;
    if (it.type === "cover" && s.type !== "cover") continue;
    if (it.type === "original" && s.type !== "original") continue;
    let sc = 0, moodHit = 0, bad = false;
    const m = s.mood || [];
    m.forEach((x, i) => { if (want.has(x)) { sc += i === 0 ? 3 : 2; moodHit++; } if (avoid.has(x)) { sc -= 4; bad = true; } });
    const energyOk = !s.e || (s.e >= lo && s.e <= hi);
    if (s.e) sc += energyOk ? 2 : -Math.min(Math.abs(s.e - lo), Math.abs(s.e - hi));
    const hay = hayOf(s);
    let kwHit = false;
    for (const k of kws) if (hay.includes(k)) { sc += 6; kwHit = true; }
    const pop = Math.log10((s.v || 0) + 10) * 0.35;
    const moodOk = moodHit > 0 && !bad && energyOk; // 至少一個想要的氛圍、沒有要避開的、能量在範圍內
    scored.push({ r: sc + pop + Math.random() * 0.8, sc: sc + pop, s, kwHit, moodOk });
  }
  scored.sort((a, b) => b.r - a.r);
  // 有指定歌手/歌名，而且命中 5 首以上 → 候選和「更多」都只用命中的歌，避免混進不相關的
  const kwList = scored.filter((x) => x.kwHit);
  const strict = kwList.length >= 5;
  const pool = strict ? kwList : scored.filter((x) => x.moodOk || x.kwHit);
  const matches = [...pool].sort((a, b) => b.sc - a.sc).map((x) => x.s);
  // 同一位歌手最多 3 首，讓合輯比較多元
  const per = {}, out = [];
  for (const { s } of strict ? kwList : scored) {
    per[s.ch] = (per[s.ch] || 0) + 1;
    if (strict || per[s.ch] <= 3) out.push(s);
  }
  return { top: out, matches, strict };
}

function pickPrompt(q, lang, cands, strict) {
  const lines = cands.map((s, n) => `${n}. ${s.t}${s.a ? ` (original: ${s.os || "?"} by ${s.a})` : ""} [${(s.mood || []).join("/")}, energy ${s.e || "?"}]`).join("\n");
  return `You are curating a playlist of VTuber songs for this request:
"${q}"

Candidates (number. title [moods, energy]):
${lines}

Choose up to ${PICK} best-fitting songs, ordered for a pleasant listening flow.
IMPORTANT: If the request names a specific artist, song, anime or game, ONLY pick songs that really match it
(check the original artist of each cover carefully). Returning fewer songs is better than including wrong ones.${strict ? "\nAll candidates below already matched the named keywords." : ""}
Write everything in ${LANG_NAME[lang]}:
- title: a short catchy playlist name (max 20 characters)
- description: 1-2 sentences describing the playlist vibe
- picks: candidate numbers with a short reason each (max 25 characters), e.g. what makes the song fit`;
}
