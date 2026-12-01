// Cloudflare Worker：網站後端
//   /api/search            → AI 找歌（search.js）
//   /api/auth/*、/api/me   → Google 登入（auth.js）
//   /api/vibes*、/api/tags*、/api/admin/* → 意境分享（vibes.js）
//   其他網址               → site/ 資料夾的靜態網頁
// Cloudflare 上要設定的 Secret：GEMINI_API_KEY、GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET、ADMIN_EMAILS
// 資料庫：D1（binding 名稱 DB，結構在 worker/schema.sql）
import { search, json } from "./search.js";
import { handleAuth } from "./auth.js";
import { handleVibes } from "./vibes.js";

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    const p = url.pathname;
    try {
      if (p === "/api/search") return await search(req, env, ctx);
      if (p.startsWith("/api/auth/") || p === "/api/me") {
        if (!env.DB) return json({ user: null, login: false, error: "nodb" }, p === "/api/me" ? 200 : 503);
        const r = await handleAuth(req, env, url);
        if (r) return r;
      }
      if (p.startsWith("/api/vibes") || p.startsWith("/api/tags/") || p.startsWith("/api/admin/")) return await handleVibes(req, env, url, ctx);
      if (p.startsWith("/api/")) return json({ error: "notfound" }, 404);
    } catch (e) {
      return json({ error: "server", message: String(e.message || e) }, 500);
    }
    return env.ASSETS.fetch(req);
  },
};
