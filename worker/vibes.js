// 意境分享：發文（AI 審核＋標籤＋符合率）、標籤評分、分享評分、檢舉、管理
import { json, NOSTORE, loadCatalog, getCatalog, pickModel, gemini } from "./search.js";
import { currentUser } from "./auth.js";

const PER_SONG = 3;        // 同一首歌每人最多幾則
const PER_DAY = 30;        // 每人每天最多幾則
const REPORT_HIDE = 3;     // 幾人檢舉就自動隱藏
const PRIOR = 3;           // 符合率計算時，AI 分數相當於幾票
const LANG_NAME = { "zh-TW": "Traditional Chinese (Taiwan)", ja: "Japanese", en: "English", ko: "Korean" };
const now = () => Date.now();

// 標籤的符合率：AI 分數當作 PRIOR 票的先驗，再加上使用者的 👍👎
export const tagScore = (ai, up, down) => Math.round((100 * ((ai / 100) * PRIOR + up)) / (PRIOR + up + down));

export async function handleVibes(req, env, url, ctx) {
  const p = url.pathname;
  if (!env.DB) return json({ error: "nodb" }, 503, NOSTORE);
  // 會改資料的請求必須來自自己的網站（防止別的網站偷用登入狀態）
  if (req.method !== "GET" && req.headers.get("origin") !== url.origin) return json({ error: "origin" }, 403);

  if (p === "/api/vibes/counts" && req.method === "GET") return counts(env, url, ctx);
  if (p === "/api/vibes" && req.method === "GET") return listVibes(req, env, url);
  if (p === "/api/vibes" && req.method === "POST") return postVibe(req, env);
  if (p === "/api/tags/vote" && req.method === "POST") return voteTag(req, env);
  let m;
  if ((m = p.match(/^\/api\/vibes\/(\d+)$/)) && req.method === "DELETE") return deleteVibe(req, env, +m[1]);
  if ((m = p.match(/^\/api\/vibes\/(\d+)\/vote$/)) && req.method === "POST") return voteVibe(req, env, +m[1]);
  if ((m = p.match(/^\/api\/vibes\/(\d+)\/report$/)) && req.method === "POST") return reportVibe(req, env, +m[1]);
  if (p === "/api/admin/vibes" && req.method === "GET") return adminList(req, env, url);
  if ((m = p.match(/^\/api\/admin\/vibes\/(\d+)$/)) && req.method === "POST") return adminAction(req, env, +m[1]);
  return json({ error: "notfound" }, 404);
}

// ---------- 讀取 ----------
async function counts(env, url, ctx) {
  const cache = caches.default;
  const key = new Request(`${url.origin}/api/vibes/counts?c=1`);
  const hit = await cache.match(key);
  if (hit) return hit;
  const { results } = await env.DB.prepare(`SELECT video, COUNT(*) n FROM vibes WHERE status = 'ok' GROUP BY video`).all();
  const res = json(Object.fromEntries(results.map((r) => [r.video, r.n])), 200, { "cache-control": "public, max-age=60" });
  ctx.waitUntil(cache.put(key, res.clone()));
  return res;
}

async function listVibes(req, env, url) {
  const video = url.searchParams.get("video") || "";
  const u = await currentUser(req, env);
  const uid = u?.id || "";
  const db = env.DB;
  const [agg, votes, mine, vibes] = await db.batch([
    db.prepare(`SELECT vt.tag_key k, COUNT(*) n, AVG(v.match) ai FROM vibe_tags vt JOIN vibes v ON v.id = vt.vibe_id
                WHERE v.video = ? AND v.status = 'ok' GROUP BY vt.tag_key`).bind(video),
    db.prepare(`SELECT tag_key k, SUM(v = 1) up, SUM(v = -1) down FROM tag_votes WHERE video = ? GROUP BY tag_key`).bind(video),
    db.prepare(`SELECT tag_key k, v FROM tag_votes WHERE video = ? AND user_id = ?`).bind(video, uid),
    db.prepare(`SELECT v.id, v.text, v.match, v.up, v.down, v.status, v.user_id, v.created_at, u.nick, u.avatar,
                  (SELECT vv.v FROM vibe_votes vv WHERE vv.vibe_id = v.id AND vv.user_id = ?) my
                FROM vibes v JOIN users u ON u.id = v.user_id
                WHERE v.video = ? AND (v.status = 'ok' OR (v.user_id = ? AND v.status = 'reported'))
                ORDER BY (v.up - v.down) DESC, v.created_at DESC LIMIT 200`).bind(uid, video, uid),
  ]);
  const vmap = Object.fromEntries(votes.results.map((r) => [r.k, r]));
  const my = Object.fromEntries(mine.results.map((r) => [r.k, r.v]));
  const ids = vibes.results.map((r) => r.id);
  const vtags = ids.length
    ? (await db.prepare(`SELECT vibe_id, tag_key FROM vibe_tags WHERE vibe_id IN (${ids.map(() => "?").join(",")})`).bind(...ids).all()).results
    : [];
  const keys = [...new Set([...agg.results.map((r) => r.k), ...vtags.map((r) => r.tag_key)])];
  const labels = keys.length
    ? Object.fromEntries((await db.prepare(`SELECT key, labels FROM tags WHERE key IN (${keys.map(() => "?").join(",")})`).bind(...keys).all())
        .results.map((r) => [r.key, JSON.parse(r.labels)]))
    : {};
  const tags = agg.results.map((r) => {
    const up = vmap[r.k]?.up || 0, down = vmap[r.k]?.down || 0;
    const score = tagScore(r.ai, up, down);
    return { key: r.k, labels: labels[r.k] || {}, n: r.n, ai: Math.round(r.ai), up, down, score, my: my[r.k] || 0, hidden: up + down >= 5 && score < 35 };
  }).sort((a, b) => b.score * Math.log2(b.n + 1) - a.score * Math.log2(a.n + 1));
  const byVibe = {};
  for (const t of vtags) (byVibe[t.vibe_id] ||= []).push(t.tag_key);
  const list = vibes.results.map((v) => ({
    id: v.id, text: v.text, match: v.match, up: v.up, down: v.down, my: v.my || 0, created: v.created_at,
    nick: v.nick, avatar: v.avatar, mine: v.user_id === uid, hidden: v.status !== "ok", tags: byVibe[v.id] || [],
  }));
  const used = uid ? list.filter((v) => v.mine).length : 0;
  return json({ tags, labels, vibes: list, used, limit: PER_SONG }, 200, NOSTORE);
}

// ---------- 發文 ----------
async function postVibe(req, env) {
  const u = await currentUser(req, env);
  if (!u) return json({ error: "login" }, 401);
  if (u.banned) return json({ error: "banned" }, 403);
  const body = await req.json().catch(() => ({}));
  const video = String(body.video || "");
  const text = String(body.text || "").replace(/\s+/g, " ").trim();
  const lang = LANG_NAME[body.lang] ? body.lang : "en";
  if ([...text].length < 2 || [...text].length > 100) return json({ error: "length" }, 400);
  if (/https?:\/\/|www\.|\.com\b|@\w{3,}/i.test(text)) return json({ error: "link" }, 400);

  const db = env.DB;
  const [perSong, perDay] = await db.batch([
    db.prepare(`SELECT COUNT(*) n FROM vibes WHERE user_id = ? AND video = ? AND status IN ('ok','reported')`).bind(u.id, video),
    db.prepare(`SELECT COUNT(*) n FROM vibes WHERE user_id = ? AND created_at > ?`).bind(u.id, now() - 864e5),
  ]);
  if (perSong.results[0].n >= PER_SONG) return json({ error: "limit" }, 429);
  if (perDay.results[0].n >= PER_DAY) return json({ error: "daily" }, 429);

  await loadCatalog(req, env);
  const { songs, channels } = getCatalog();
  const song = songs.find((s) => s.id === video);
  if (!song) return json({ error: "song" }, 404);

  // 這首歌已有的標籤＋全站常用標籤，讓 AI 優先沿用，避免同義標籤越來越多
  const [songTags, topTags] = await db.batch([
    db.prepare(`SELECT DISTINCT vt.tag_key k, t.labels FROM vibe_tags vt JOIN vibes v ON v.id = vt.vibe_id JOIN tags t ON t.key = vt.tag_key WHERE v.video = ?`).bind(video),
    db.prepare(`SELECT t.key k, t.labels FROM tags t JOIN vibe_tags vt ON vt.tag_key = t.key GROUP BY t.key ORDER BY COUNT(*) DESC LIMIT 150`),
  ]);
  const known = new Map([...songTags.results, ...topTags.results].map((r) => [r.k, r.labels]));

  let ai;
  try { ai = await analyze(env, song, channels[song.ch], text, lang, known); }
  catch { return json({ error: "ai" }, 503); }
  if (!ai.allowed) return json({ error: "rejected", reason: String(ai.reason || "").slice(0, 120) }, 422);

  const tags = (ai.tags || []).filter((t) => t.key).slice(0, 3).map((t) => ({
    key: String(t.key).toLowerCase().trim().replace(/\s+/g, " ").slice(0, 40),
    labels: { "zh-TW": t.zh || t.en, ja: t.ja || t.en, en: t.en || t.key, ko: t.ko || t.en },
  }));
  const match = Math.max(0, Math.min(100, Math.round(ai.match || 0)));
  const ins = await db.prepare(`INSERT INTO vibes (video, user_id, text, lang, match, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
    .bind(video, u.id, text, lang, match, now()).run();
  const id = ins.meta.last_row_id;
  if (tags.length) await db.batch(tags.flatMap((t) => [
    db.prepare(`INSERT OR IGNORE INTO tags (key, labels) VALUES (?, ?)`).bind(t.key, JSON.stringify(t.labels)),
    db.prepare(`INSERT OR IGNORE INTO vibe_tags (vibe_id, tag_key) VALUES (?, ?)`).bind(id, t.key),
  ]));
  return json({ ok: true, id, match, tags: tags.map((t) => t.key) });
}

async function analyze(env, song, ch, text, lang, known) {
  const vocab = [...known.entries()].slice(0, 150).map(([k, l]) => { try { return `${k} (${JSON.parse(l).en || ""})`; } catch { return k; } });
  if (env.MOCK_AI === "1") return mockAnalyze(text, vocab);
  const songDesc = [
    `Title: ${song.t}`, `Type: ${song.type}`, `Singer: ${ch?.en || ch?.name || ""}`,
    song.a ? `Original song: ${song.os || "?"} by ${song.a}` : "",
    song.mood?.length ? `Song moods (from earlier analysis): ${song.mood.join(", ")}` : "",
  ].filter(Boolean).join("\n");
  const prompt = `You moderate and analyze "vibe" comments on a fan site of VTuber song covers/originals.
A user wrote how this song feels to them (the scene, mood or imagery it evokes).

Song:
${songDesc}

User comment (${LANG_NAME[lang]}): """${text}"""

1. allowed: false if the comment is spam, advertising, links, hate, harassment, insults toward VTubers or fans,
   sexual content, personal information, or completely unrelated to how the song feels. Short but genuine feelings are allowed.
   reason: if not allowed, a short polite explanation in ${LANG_NAME[lang]}.
2. match: 0-100, how well the described vibe fits this song (consider the original song's character and mood).
3. tags: 1-3 short vibe tags (2-6 words each) capturing the imagery or mood in the comment.
   - key: lowercase English canonical phrase. REUSE an existing key below if it means the same thing.
   - zh / ja / en / ko: natural short labels in Traditional Chinese, Japanese, English and Korean.
Existing keys: ${vocab.join("; ") || "(none yet)"}`;
  const model = await pickModel(env);
  return gemini(env, model, prompt, {
    type: "OBJECT",
    properties: {
      allowed: { type: "BOOLEAN" }, reason: { type: "STRING" }, match: { type: "INTEGER" },
      tags: { type: "ARRAY", items: { type: "OBJECT", properties: {
        key: { type: "STRING" }, zh: { type: "STRING" }, ja: { type: "STRING" }, en: { type: "STRING" }, ko: { type: "STRING" } },
        required: ["key", "zh", "ja", "en", "ko"] } },
    },
    required: ["allowed", "reason", "match", "tags"],
  });
}

// 本機測試用（MOCK_AI=1）：不呼叫 Gemini，用簡單規則模擬
function mockAnalyze(text) {
  if (/廣告|spam|笨蛋/i.test(text)) return { allowed: false, reason: "（測試）內容不適合分享", match: 0, tags: [] };
  const tags = [];
  if (/雨/.test(text)) tags.push({ key: "rainy night", zh: "雨夜", ja: "雨の夜", en: "Rainy night", ko: "비 오는 밤" });
  if (/夏|傍晚/.test(text)) tags.push({ key: "summer evening", zh: "夏日傍晚", ja: "夏の夕暮れ", en: "Summer evening", ko: "여름 저녁" });
  if (!tags.length) tags.push({ key: "nostalgic", zh: "懷念", ja: "懐かしい", en: "Nostalgic", ko: "그리움" });
  return { allowed: true, reason: "", match: /雨/.test(text) ? 82 : 64, tags };
}

// ---------- 刪除自己的分享 ----------
async function deleteVibe(req, env, id) {
  const u = await currentUser(req, env);
  if (!u) return json({ error: "login" }, 401);
  const r = await env.DB.prepare(`UPDATE vibes SET status = 'deleted' WHERE id = ? AND user_id = ? AND status IN ('ok','reported')`).bind(id, u.id).run();
  return r.meta.changes ? json({ ok: true }) : json({ error: "notfound" }, 404);
}

// ---------- 評分 ----------
const voteVal = (v) => (v === 1 || v === -1 ? v : 0);

async function voteVibe(req, env, id) {
  const u = await currentUser(req, env);
  if (!u) return json({ error: "login" }, 401);
  if (u.banned) return json({ error: "banned" }, 403);
  const v = voteVal((await req.json().catch(() => ({}))).v);
  const db = env.DB;
  const vibe = await db.prepare(`SELECT user_id FROM vibes WHERE id = ? AND status = 'ok'`).bind(id).first();
  if (!vibe) return json({ error: "notfound" }, 404);
  if (vibe.user_id === u.id) return json({ error: "self" }, 400);
  await db.batch([
    v ? db.prepare(`INSERT INTO vibe_votes (vibe_id, user_id, v) VALUES (?, ?, ?) ON CONFLICT(vibe_id, user_id) DO UPDATE SET v = excluded.v`).bind(id, u.id, v)
      : db.prepare(`DELETE FROM vibe_votes WHERE vibe_id = ? AND user_id = ?`).bind(id, u.id),
    db.prepare(`UPDATE vibes SET up = (SELECT COUNT(*) FROM vibe_votes WHERE vibe_id = ?1 AND v = 1),
                down = (SELECT COUNT(*) FROM vibe_votes WHERE vibe_id = ?1 AND v = -1) WHERE id = ?1`).bind(id),
  ]);
  const r = await db.prepare(`SELECT up, down FROM vibes WHERE id = ?`).bind(id).first();
  return json({ ok: true, ...r, my: v });
}

async function voteTag(req, env) {
  const u = await currentUser(req, env);
  if (!u) return json({ error: "login" }, 401);
  if (u.banned) return json({ error: "banned" }, 403);
  const body = await req.json().catch(() => ({}));
  const video = String(body.video || ""), tag = String(body.tag || ""), v = voteVal(body.v);
  const db = env.DB;
  const exists = await db.prepare(`SELECT 1 FROM vibe_tags vt JOIN vibes vb ON vb.id = vt.vibe_id WHERE vb.video = ? AND vt.tag_key = ? AND vb.status = 'ok' LIMIT 1`).bind(video, tag).first();
  if (!exists) return json({ error: "notfound" }, 404);
  await (v
    ? db.prepare(`INSERT INTO tag_votes (video, tag_key, user_id, v) VALUES (?, ?, ?, ?) ON CONFLICT(video, tag_key, user_id) DO UPDATE SET v = excluded.v`).bind(video, tag, u.id, v)
    : db.prepare(`DELETE FROM tag_votes WHERE video = ? AND tag_key = ? AND user_id = ?`).bind(video, tag, u.id)).run();
  return json({ ok: true });
}

// ---------- 檢舉 ----------
async function reportVibe(req, env, id) {
  const u = await currentUser(req, env);
  if (!u) return json({ error: "login" }, 401);
  const db = env.DB;
  await db.batch([
    db.prepare(`INSERT OR IGNORE INTO reports (vibe_id, user_id, created_at) VALUES (?, ?, ?)`).bind(id, u.id, now()),
    db.prepare(`UPDATE vibes SET reports = (SELECT COUNT(*) FROM reports WHERE vibe_id = ?1) WHERE id = ?1`).bind(id),
    db.prepare(`UPDATE vibes SET status = 'reported' WHERE id = ? AND status = 'ok' AND approved = 0 AND reports >= ?`).bind(id, REPORT_HIDE),
  ]);
  return json({ ok: true });
}

// ---------- 管理 ----------
async function adminList(req, env, url) {
  const u = await currentUser(req, env);
  if (!u?.isAdmin) return json({ error: "admin" }, 403);
  const filter = url.searchParams.get("filter") || "reported";
  const where = filter === "all" ? `v.status IN ('ok','reported')` : `(v.status = 'reported' OR (v.reports > 0 AND v.approved = 0 AND v.status = 'ok'))`;
  const { results } = await env.DB.prepare(
    `SELECT v.id, v.video, v.text, v.match, v.status, v.reports, v.up, v.down, v.created_at, u.nick, u.email, u.id uid, u.banned
     FROM vibes v JOIN users u ON u.id = v.user_id WHERE ${where} ORDER BY v.created_at DESC LIMIT 300`).all();
  return json({ vibes: results }, 200, NOSTORE);
}

async function adminAction(req, env, id) {
  const u = await currentUser(req, env);
  if (!u?.isAdmin) return json({ error: "admin" }, 403);
  const { action } = await req.json().catch(() => ({}));
  const db = env.DB;
  if (action === "approve") await db.prepare(`UPDATE vibes SET status = 'ok', approved = 1 WHERE id = ?`).bind(id).run();
  else if (action === "remove") await db.prepare(`UPDATE vibes SET status = 'removed' WHERE id = ?`).bind(id).run();
  else if (action === "ban") {
    const v = await db.prepare(`SELECT user_id FROM vibes WHERE id = ?`).bind(id).first();
    if (v) await db.batch([
      db.prepare(`UPDATE users SET banned = 1 WHERE id = ?`).bind(v.user_id),
      db.prepare(`UPDATE vibes SET status = 'removed' WHERE user_id = ? AND status IN ('ok','reported')`).bind(v.user_id),
    ]);
  } else return json({ error: "action" }, 400);
  return json({ ok: true });
}
