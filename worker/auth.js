// Google 登入（OAuth 2.0）與登入狀態
// 需要在 Cloudflare 設定 Secret：GOOGLE_CLIENT_ID、GOOGLE_CLIENT_SECRET
import { json } from "./search.js";

const SESSION_DAYS = 30;
const now = () => Date.now();
const rand = (n = 32) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function getCookie(req, name) {
  const m = (req.headers.get("cookie") || "").match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : "";
}
const cookie = (name, value, maxAge) =>
  `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// 目前登入的使用者（沒登入回傳 null）
export async function currentUser(req, env) {
  const token = getCookie(req, "sid");
  if (!token || !env.DB) return null;
  const u = await env.DB.prepare(
    `SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token = ? AND s.expires_at > ?`
  ).bind(token, now()).first();
  if (!u) return null;
  u.isAdmin = isAdmin(u, env);
  return u;
}
export const isAdmin = (u, env) =>
  !!u?.email && (env.ADMIN_EMAILS || "").toLowerCase().split(/[,\s]+/).filter(Boolean).includes(u.email.toLowerCase());

const safeRedirect = (r) => (typeof r === "string" && /^\/(?!\/)/.test(r) ? r : "/");

export async function handleAuth(req, env, url) {
  const path = url.pathname;

  // 1. 開始登入 → 轉到 Google
  if (path === "/api/auth/login") {
    // 本機測試用的假登入（只在 DEV_LOGIN=1 時有效，正式網站不會設定）
    if (env.DEV_LOGIN === "1") {
      const who = url.searchParams.get("dev") || "tester";
      return finishLogin(env, { sub: "dev-" + who, email: `${who}@example.com`, name: who, picture: "" }, url.searchParams.get("redirect"));
    }
    if (!env.GOOGLE_CLIENT_ID) return json({ error: "nologin" }, 503);
    const state = rand(16);
    const back = safeRedirect(url.searchParams.get("redirect"));
    const g = new URL("https://accounts.google.com/o/oauth2/v2/auth");
    g.search = new URLSearchParams({
      client_id: env.GOOGLE_CLIENT_ID,
      redirect_uri: `${url.origin}/api/auth/callback`,
      response_type: "code",
      scope: "openid email profile",
      state,
      prompt: "select_account",
    });
    return new Response(null, {
      status: 302,
      headers: [["location", g.toString()], ["set-cookie", cookie("oauth_state", `${state}|${back}`, 600)]],
    });
  }

  // 2. Google 登入完成後跳回來
  if (path === "/api/auth/callback") {
    const [state, back] = getCookie(req, "oauth_state").split("|");
    if (!state || state !== url.searchParams.get("state")) return new Response("登入失敗：驗證碼不符，請重新登入。", { status: 400 });
    const code = url.searchParams.get("code");
    if (!code) return Response.redirect(`${url.origin}/`, 302);
    const tok = await fetch("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: `${url.origin}/api/auth/callback`, grant_type: "authorization_code",
      }),
    }).then((r) => r.json());
    if (!tok.access_token) return new Response("登入失敗：無法取得 Google 授權。", { status: 400 });
    const info = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
      headers: { authorization: `Bearer ${tok.access_token}` },
    }).then((r) => r.json());
    if (!info.sub) return new Response("登入失敗：無法取得帳號資料。", { status: 400 });
    return finishLogin(env, info, back);
  }

  // 3. 登出
  if (path === "/api/auth/logout" && req.method === "POST") {
    const token = getCookie(req, "sid");
    if (token) await env.DB.prepare(`DELETE FROM sessions WHERE token = ?`).bind(token).run();
    return json({ ok: true }, 200, { "set-cookie": cookie("sid", "", 0) });
  }

  // 4. 我是誰 / 改暱稱
  if (path === "/api/me") {
    const u = await currentUser(req, env);
    if (req.method === "PUT") {
      if (!u) return json({ error: "login" }, 401);
      const { nick } = await req.json().catch(() => ({}));
      const n = String(nick || "").trim().slice(0, 20);
      if (n.length < 1) return json({ error: "nick" }, 400);
      await env.DB.prepare(`UPDATE users SET nick = ? WHERE id = ?`).bind(n, u.id).run();
      u.nick = n;
    }
    return json({ user: u ? { id: u.id, nick: u.nick, avatar: u.avatar, admin: u.isAdmin, banned: !!u.banned } : null, login: !!(env.GOOGLE_CLIENT_ID || env.DEV_LOGIN === "1") });
  }
  return null;
}

async function finishLogin(env, info, back) {
  const t = now();
  await env.DB.prepare(
    `INSERT INTO users (id, email, nick, avatar, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET email = excluded.email, avatar = excluded.avatar`
  ).bind(info.sub, info.email || "", (info.given_name || info.name || "User").slice(0, 20), info.picture || "", t).run();
  const token = rand(32);
  await env.DB.batch([
    env.DB.prepare(`INSERT INTO sessions (token, user_id, expires_at) VALUES (?, ?, ?)`).bind(token, info.sub, t + SESSION_DAYS * 864e5),
    env.DB.prepare(`DELETE FROM sessions WHERE expires_at < ?`).bind(t),
  ]);
  return new Response(null, {
    status: 302,
    headers: [
      ["location", safeRedirect(back)],
      ["set-cookie", cookie("sid", token, SESSION_DAYS * 86400)],
      ["set-cookie", cookie("oauth_state", "", 0)],
    ],
  });
}
