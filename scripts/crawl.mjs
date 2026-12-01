// 自動抓取 VTuber 翻唱/原創曲
// 需要環境變數：YOUTUBE_API_KEY、HOLODEX_API_KEY
// 選用：QUOTA_BUDGET（這次最多用幾點 YouTube 配額，預設 2400）

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { classify, parseDuration, isSongLength } from "./classify.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = (...p) => path.join(ROOT, ...p);
const readJSON = (f, fb) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, "utf8")) : fb);
const writeJSON = (f, d, pretty = false) =>
  fs.writeFileSync(f, JSON.stringify(d, null, pretty ? 2 : 0) + "\n");

const YT_KEY = process.env.YOUTUBE_API_KEY;
const HD_KEY = process.env.HOLODEX_API_KEY;
const BUDGET = Number(process.env.QUOTA_BUDGET || 2400);
if (!YT_KEY) {
  console.error("❌ 找不到 YOUTUBE_API_KEY，請到 GitHub Secrets 設定。");
  process.exit(1);
}

const orgsCfg = readJSON(P("config/orgs.json")).orgs;
const overrides = readJSON(P("config/overrides.json"), { include: [], exclude: [], setType: {} });
const state = readJSON(P("data/state.json"), { channels: {}, channelsFetchedAt: 0 });
let channels = readJSON(P("site/data/channels.json"), {});
const songsArr = readJSON(P("site/data/songs.json"), []);
const songs = new Map(songsArr.filter((s) => !s.demo).map((s) => [s.id, s]));

let used = 0;
const left = () => BUDGET - used;

async function yt(endpoint, params) {
  // YouTube 偶爾會回傳暫時性的伺服器錯誤（backendError 等）→ 等一下再試，最多 3 次
  for (let attempt = 1; ; attempt++) {
    used += 1;
    const url = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
    for (const [k, v] of Object.entries({ ...params, key: YT_KEY })) url.searchParams.set(k, v);
    let res, body;
    try {
      res = await fetch(url);
      body = await res.json();
    } catch (e) {
      if (attempt < 3) { await sleep(2000 * attempt); continue; }
      throw new Error(`網路錯誤 ${endpoint}: ${e.message}`);
    }
    if (res.ok) return body;
    const reason = body?.error?.errors?.[0]?.reason || res.status;
    if (reason === "quotaExceeded") throw new Error("QUOTA");
    if (reason === "playlistNotFound") return { items: [] };
    const temporary = res.status >= 500 || ["backendError", "internalError", "rateLimitExceeded"].includes(reason);
    if (temporary && attempt < 3) { await sleep(2000 * attempt); continue; }
    throw new Error(`YouTube API 錯誤 ${endpoint}: ${reason} ${body?.error?.message || ""}`);
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 單一頻道出錯時先跳過，下次再處理（配額用完則照常往上丟）
async function safe(label, fn) {
  try { return await fn(); }
  catch (e) {
    if (e.message === "QUOTA") throw e;
    console.warn(`⚠️ ${label} 暫時失敗，下次再試：${e.message}`);
    return null;
  }
}

async function holodex(pathname, params) {
  const url = new URL(`https://holodex.net/api/v2/${pathname}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, { headers: { "X-APIKEY": HD_KEY } });
  if (!res.ok) throw new Error(`Holodex 錯誤 ${res.status}`);
  return res.json();
}

// ---------- 1. 更新頻道清單（一天一次） ----------
async function refreshChannels() {
  const stale = Date.now() - state.channelsFetchedAt > 24 * 3600 * 1000;
  // 設定檔裡新加了事務所、但頻道清單裡還沒有 → 立刻更新，不用等一天
  const missing = orgsCfg.filter((o) => !Object.values(channels).some((c) => c.org === o.key)).map((o) => o.key);
  if (missing.length) console.log(`🆕 新的事務所：${missing.join(", ")}，立刻更新頻道清單`);
  if (!stale && !missing.length && Object.keys(channels).length) return;
  if (!HD_KEY) {
    console.warn("⚠️ 沒有 HOLODEX_API_KEY，沿用既有頻道清單。");
    return;
  }
  const next = {};
  for (const org of orgsCfg) {
    let found = 0;
    for (const hdName of org.holodexNames) {
      for (let offset = 0; ; offset += 50) {
        const list = await holodex("channels", { type: "vtuber", org: hdName, limit: 50, offset });
        for (const c of list) {
          next[c.id] = {
            name: c.name,
            en: c.english_name || c.name,
            org: org.key,
            sub: c.suborg ? c.suborg.replace(/^[a-z]\s/, "") : "",
            photo: c.photo || "",
            inactive: !!c.inactive,
            twitter: c.twitter || "",
            lang: c.lang || "",
            group: c.group || "",
          };
        }
        found += list.length;
        if (list.length < 50) break;
      }
      if (found) {
        console.log(`📋 ${org.key}: Holodex「${hdName}」找到 ${found} 個頻道`);
        break;
      }
    }
    if (!found && !org.splitFrom) console.warn(`⚠️ ${org.key}: Holodex 上找不到成員，請檢查 config/orgs.json 的 holodexNames`);

    for (const handle of org.extraHandles || []) {
      const r = await yt("channels", { part: "snippet", forHandle: handle });
      const c = r.items?.[0];
      if (c)
        next[c.id] = {
          name: c.snippet.title, en: c.snippet.title, org: org.key, sub: "official",
          photo: c.snippet.thumbnails?.default?.url || "", inactive: false,
        };
      else console.warn(`⚠️ 找不到頻道 ${handle}`);
    }
  }
  // 依團體名稱把頻道分到另一個事務所（例如 HOLOSTARS 從 hololive 分出來）
  for (const org of orgsCfg.filter((o) => o.splitFrom && o.match)) {
    const re = new RegExp(org.match, "i");
    let n = 0;
    for (const c of Object.values(next))
      if (c.org === org.splitFrom && (re.test(c.group) || re.test(c.name))) { c.org = org.key; n++; }
    console.log(`📋 ${org.key}: 從 ${org.splitFrom} 分出 ${n} 個頻道`);
  }
  if (Object.keys(next).length) {
    channels = next;
    state.channelsFetchedAt = Date.now();
  }
}

// 直接向 YouTube 取得最新頭像（Holodex 的圖片網址可能已經失效，例如畢業成員換了頭像）
async function refreshAvatars() {
  const ids = Object.keys(channels);
  let updated = 0;
  for (let i = 0; i < ids.length; i += 50) {
    const r = await yt("channels", { part: "snippet", id: ids.slice(i, i + 50).join(","), maxResults: 50 });
    for (const c of r.items || []) {
      const t = c.snippet?.thumbnails || {};
      const url = (t.high || t.medium || t.default)?.url;
      if (url && channels[c.id]) { channels[c.id].photo = url; updated++; }
    }
  }
  state.avatarsAt = Date.now();
  console.log(`🖼️ 更新了 ${updated}/${ids.length} 個頻道的頭像`);
}

// ---------- 2. 讀頻道上傳清單，挑出候選歌曲 ----------
const uploadsId = (chId) => "UU" + chId.slice(2);

function collect(items, chId, candidates) {
  for (const it of items) {
    const id = it.contentDetails?.videoId;
    if (!id || songs.has(id) || overrides.exclude.includes(id)) continue;
    const type = overrides.setType[id] || classify(it.snippet?.title, it.snippet?.description);
    if (type || overrides.include.includes(id)) candidates.set(id, { chId, type: type || "cover" });
  }
}

async function scanNew(candidates) {
  // 從沒掃描過的頻道排最前面（例如新加入的事務所），其他照原本順序
  const ids = Object.keys(channels).sort((a, b) => !!state.channels[a] - !!state.channels[b]);
  let n = 0;
  for (const chId of ids) {
    if (left() < 60) break;
    const st = (state.channels[chId] ||= {});
    const r = await safe(`頻道 ${chId}`, () => yt("playlistItems", {
      part: "snippet,contentDetails", playlistId: uploadsId(chId), maxResults: 50,
    }));
    if (!r) continue;
    const items = r.items || [];
    const newer = st.latest ? items.filter((i) => (i.contentDetails?.videoPublishedAt || "") > st.latest) : items;
    collect(newer, chId, candidates);
    const newest = items[0]?.contentDetails?.videoPublishedAt;
    if (newest && (!st.latest || newest > st.latest)) st.latest = newest;
    if (!st.backfillToken && !st.backfillDone) st.backfillToken = r.nextPageToken || null, st.backfillDone = !r.nextPageToken;
    n++;
  }
  console.log(`🔎 檢查了 ${n}/${ids.length} 個頻道的最新影片`);
}

// 往回補舊影片（每次用剩下的配額慢慢補，幾天後就會收齊）
async function backfill(candidates, reserve) {
  // 補抓舊影片：已補頁數少的頻道優先，讓每個頻道（包含新事務所）都能輪到
  const todo = Object.keys(channels).filter((id) => state.channels[id]?.backfillToken)
    .sort((a, b) => (state.channels[a].pages || 0) - (state.channels[b].pages || 0));
  let pages = 0;
  while (todo.length && left() > reserve) {
    const chId = todo.shift();
    const st = state.channels[chId];
    const r = await safe(`補抓 ${chId}`, () => yt("playlistItems", {
      part: "snippet,contentDetails", playlistId: uploadsId(chId), maxResults: 50, pageToken: st.backfillToken,
    }));
    if (!r) continue;
    collect(r.items || [], chId, candidates);
    st.backfillToken = r.nextPageToken || null;
    st.pages = (st.pages || 0) + 1;
    if (!r.nextPageToken) st.backfillDone = true;
    else todo.push(chId);
    pages++;
  }
  const remaining = Object.values(state.channels).filter((s) => s.backfillToken).length;
  console.log(`⏪ 補抓舊影片 ${pages} 頁；還有 ${remaining} 個頻道沒補完`);
}

// ---------- 3. 查影片細節，確認真的是歌 ----------
async function verify(candidates) {
  const ids = [...candidates.keys()];
  let added = 0;
  const rejected = { short: 0, long: 0, missing: 0 };
  for (let i = 0; i < ids.length && left() > 0; i += 50) {
    const batch = ids.slice(i, i + 50);
    const r = await safe("查詢影片細節", () => yt("videos", {
      part: "snippet,contentDetails,statistics,liveStreamingDetails", id: batch.join(","), maxResults: 50,
    }));
    if (!r) continue;
    rejected.missing += batch.length - (r.items || []).length;
    for (const v of r.items || []) {
      const c = candidates.get(v.id);
      const forced = overrides.include.includes(v.id);
      const dur = parseDuration(v.contentDetails?.duration);
      // 注意：「首播（Premiere）」也有 liveStreamingDetails，所以不能用它判斷直播；
      // 歌回直播通常很長，用長度上限（15 分鐘）排除即可。
      if (!forced && !isSongLength(dur)) {
        rejected[dur < 60 ? "short" : "long"]++;
        continue;
      }
      songs.set(v.id, {
        id: v.id,
        t: v.snippet.title,
        ch: v.snippet.channelId,
        org: channels[v.snippet.channelId]?.org || channels[c.chId]?.org || "",
        type: c.type,
        pub: v.snippet.publishedAt,
        dur,
        v: Number(v.statistics?.viewCount || 0),
        mood: [],
      });
      added++;
    }
  }
  console.log(`🎵 新增 ${added} 首歌（候選 ${ids.length} 部）`);
  console.log(`   排除：太短/Shorts ${rejected.short}、太長/直播 ${rejected.long}、已刪除/私人 ${rejected.missing}`);
}

// ---------- 4. 更新觀看數、移除已刪除影片 ----------
async function refreshStats() {
  const ids = [...songs.keys()];
  if (Math.ceil(ids.length / 50) > left()) return console.log("⏭️ 配額不足，這次跳過觀看數更新");
  const alive = new Set();
  for (let i = 0; i < ids.length; i += 50) {
    const batch = ids.slice(i, i + 50);
    const r = await safe("更新觀看數", () => yt("videos", { part: "statistics", id: batch.join(",") }));
    if (!r) { batch.forEach((id) => alive.add(id)); continue; } // 查詢失敗的這批先保留，不要誤刪
    for (const v of r.items || []) {
      alive.add(v.id);
      songs.get(v.id).v = Number(v.statistics?.viewCount || 0);
    }
  }
  let removed = 0;
  for (const id of ids) if (!alive.has(id)) songs.delete(id), removed++;
  console.log(`📈 更新 ${alive.size} 首觀看數；移除 ${removed} 部已刪除/私人影片`);
}

// ---------- 主程式 ----------
const candidates = new Map();
try {
  await refreshChannels();
  if (Date.now() - (state.avatarsAt || 0) > 24 * 3600 * 1000) await refreshAvatars(); // 每天更新一次頭像
  await scanNew(candidates);
  const statsCost = Math.ceil(songs.size / 50) + 10;
  const verifyReserve = () => Math.ceil(candidates.size / 50) + statsCost + 20;
  await backfill(candidates, verifyReserve() + 200);
  await verify(candidates);
  await refreshStats();
} catch (e) {
  if (e.message === "QUOTA") console.warn("⚠️ 今天的 YouTube 配額用完了，下次排程會接著做。");
  else console.warn(`⚠️ 這次執行中途出錯，已抓到的資料照常存檔，下次會接著做：${e.message}`);
}

// 歌曲的事務所跟著頻道走（頻道被重新分類時，舊歌也會一起更新）
for (const s of songs.values()) if (channels[s.ch]?.org) s.org = channels[s.ch].org;
for (const id of overrides.exclude) songs.delete(id);
for (const [id, type] of Object.entries(overrides.setType)) if (songs.has(id)) songs.get(id).type = type;

const out = [...songs.values()].sort((a, b) => (a.pub < b.pub ? 1 : -1));
writeJSON(P("site/data/songs.json"), out);
writeJSON(P("site/data/channels.json"), channels);
writeJSON(P("site/data/meta.json"), {
  updatedAt: new Date().toISOString(),
  total: out.length,
  orgs: orgsCfg.map(({ key, color, name }) => ({ key, color, name })),
}, true);
writeJSON(P("data/state.json"), state);
console.log(`✅ 完成：共 ${out.length} 首歌，這次用了 ${used} 點配額`);
