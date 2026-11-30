// 用 Gemini AI 幫還沒貼標籤的歌曲貼上「氛圍標籤」
// 需要環境變數：GEMINI_API_KEY
// 選用：GEMINI_MODEL（指定模型，不填會自動挑 Flash-Lite）、TAG_MAX_REQUESTS（每次最多呼叫幾次，預設 30）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = (...p) => path.join(ROOT, ...p);
const KEY = process.env.GEMINI_API_KEY;
const MAX_REQ = Number(process.env.TAG_MAX_REQUESTS || 30);
const BATCH = 40;
const VERSION = 2; // 標籤格式版本：2 = 加上原曲名稱與原唱者（舊版本的歌會重新貼一次）
const API = "https://generativelanguage.googleapis.com/v1beta";

// 固定的標籤清單（網站會把這些英文代號翻成四種語言）
export const MOODS = {
  happy: "開心、明亮、歡樂",
  sad: "悲傷、失落、心痛",
  hype: "亢奮、嗨、派對感、高速",
  motivate: "動力、熱血、勵志、戰鬥",
  chill: "放鬆、溫柔、安靜、睡前",
  cute: "可愛、甜美、偶像感",
  cool: "帥氣、酷、成熟",
  love: "戀愛、心動、浪漫",
  emotional: "感人、催淚、壯闊",
  dark: "黑暗、激烈、瘋狂、病嬌",
};

if (!KEY) {
  console.log("ℹ️ 沒有 GEMINI_API_KEY，跳過 AI 標籤。");
  process.exit(0);
}

const songsPath = P("site/data/songs.json");
const songs = JSON.parse(fs.readFileSync(songsPath, "utf8"));
const channels = JSON.parse(fs.readFileSync(P("site/data/channels.json"), "utf8"));
const overrides = JSON.parse(fs.readFileSync(P("config/overrides.json"), "utf8"));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pickModel() {
  if (process.env.GEMINI_MODEL) return process.env.GEMINI_MODEL;
  const res = await fetch(`${API}/models?pageSize=200`, { headers: { "x-goog-api-key": KEY } });
  if (!res.ok) throw new Error(`無法取得模型清單（${res.status}）：請檢查 GEMINI_API_KEY 是否正確`);
  const { models = [] } = await res.json();
  const names = models
    .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
    .map((m) => m.name.replace(/^models\//, ""));
  const score = (n) =>
    (/flash-lite/.test(n) ? 100 : /flash/.test(n) ? 50 : 0) +
    (/preview|exp|image|tts|audio|live/.test(n) ? -60 : 0) +
    (Number((n.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1]) || 0);
  const best = names.filter((n) => n.startsWith("gemini-")).sort((a, b) => score(b) - score(a))[0];
  if (!best) throw new Error("找不到可用的 Gemini 模型");
  return best;
}

function prompt(batch) {
  const vocab = Object.entries(MOODS).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  const lines = batch.map((s, i) =>
    JSON.stringify({ i, title: s.t, type: s.type === "cover" ? "cover" : "original song", singer: channels[s.ch]?.en || channels[s.ch]?.name || "" }));
  return `You are a music curator for VTuber songs (Japanese/Korean/English).
For each video below, decide the overall mood of the SONG itself.
- For covers, use your knowledge of the original song (identify it from the title).
- For original songs or songs you don't know, infer from the title wording.
Pick 1 to 3 mood keys from this fixed list (most fitting first):
${vocab}
Also rate energy from 1 (very calm) to 5 (very intense).

For COVERS also identify the original song:
- song: the original song title in its original script (e.g. "Lemon", "アイドル", "밤양갱")
- artist: the original artist's official name in its original script (e.g. "米津玄師", "YOASOBI", "Ado", "初音ミク" for vocaloid songs use the producer name like "DECO*27")
- artistEn: the same artist's common English/romanized name (e.g. "Kenshi Yonezu", "YOASOBI", "DECO*27")
Use your knowledge; the video title may only contain the song name. If you are not sure, use empty strings.
For ORIGINAL songs leave song, artist and artistEn empty.

Videos:
${lines.join("\n")}`;
}

const schema = {
  type: "ARRAY",
  items: {
    type: "OBJECT",
    properties: {
      i: { type: "INTEGER" },
      mood: { type: "ARRAY", items: { type: "STRING", enum: Object.keys(MOODS) } },
      energy: { type: "INTEGER" },
      song: { type: "STRING" },
      artist: { type: "STRING" },
      artistEn: { type: "STRING" },
    },
    required: ["i", "mood", "energy", "song", "artist", "artistEn"],
  },
};

async function callGemini(model, batch) {
  const body = {
    contents: [{ role: "user", parts: [{ text: prompt(batch) }] }],
    generationConfig: { responseMimeType: "application/json", responseSchema: schema },
  };
  for (let attempt = 0; attempt < 3; attempt++) {
    const res = await fetch(`${API}/models/${model}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": KEY },
      body: JSON.stringify(body),
    });
    if (res.status === 429 || res.status >= 500) {
      const wait = 30000 * (attempt + 1);
      console.warn(`⏳ Gemini 回應 ${res.status}，等 ${wait / 1000} 秒再試`);
      await sleep(wait);
      continue;
    }
    const data = await res.json();
    if (!res.ok) throw new Error(`Gemini 錯誤 ${res.status}: ${data?.error?.message || ""}`);
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") || "[]";
    return JSON.parse(text);
  }
  throw new Error("RATE_LIMIT");
}

const todo = songs.filter((s) => (s.mt || 0) < VERSION && !s.demo);
console.log(`🏷️ 還沒貼標籤的歌：${todo.length} 首`);
let done = 0, reqs = 0;
try {
  if (todo.length) {
    const model = await pickModel();
    console.log(`🤖 使用模型：${model}`);
    for (let i = 0; i < todo.length && reqs < MAX_REQ; i += BATCH) {
      const batch = todo.slice(i, i + BATCH);
      const out = await callGemini(model, batch);
      reqs++;
      for (const r of out) {
        const s = batch[r.i];
        if (!s) continue;
        s.mood = [...new Set((r.mood || []).filter((m) => m in MOODS))].slice(0, 3);
        s.e = Math.min(5, Math.max(1, Number(r.energy) || 3));
        const clean = (x) => String(x || "").trim().slice(0, 80);
        if (s.type === "cover" && clean(r.artist)) {
          s.os = clean(r.song);       // 原曲名稱
          s.a = clean(r.artist);      // 原唱者（原文）
          s.ae = clean(r.artistEn);   // 原唱者（英文）
        } else { delete s.os; delete s.a; delete s.ae; }
        s.mt = VERSION;
        done++;
      }
      await sleep(5000); // 放慢速度，避免超過免費額度的每分鐘上限
    }
  }
} catch (e) {
  if (e.message === "RATE_LIMIT") console.warn("⚠️ 達到 Gemini 免費額度上限，剩下的下次排程再做。");
  else { console.error("❌", e.message); process.exitCode = 1; }
}

// 手動修正：config/overrides.json 的 setMood
for (const [id, moods] of Object.entries(overrides.setMood || {})) {
  const s = songs.find((x) => x.id === id);
  if (s) { s.mood = moods.filter((m) => m in MOODS); s.mt = VERSION; }
}
// 手動修正原唱者：config/overrides.json 的 setArtist，例如 { "影片ID": ["米津玄師", "Kenshi Yonezu", "Lemon"] }
for (const [id, [a, ae, os] = []] of Object.entries(overrides.setArtist || {})) {
  const s = songs.find((x) => x.id === id);
  if (s) Object.assign(s, { a: a || "", ae: ae || "", os: os || s.os || "" });
}

fs.writeFileSync(songsPath, JSON.stringify(songs) + "\n");
const left = songs.filter((s) => (s.mt || 0) < VERSION && !s.demo).length;
console.log(`✅ 這次貼了 ${done} 首（呼叫 ${reqs} 次），還有 ${left} 首等下次`);
