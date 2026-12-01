-- 意境分享功能的資料庫結構（Cloudflare D1）
-- 在 Cloudflare D1 的 Console 貼上這整段，按 Execute 執行一次即可。

-- 使用者（Google 登入）
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,            -- Google 帳號 ID
  email TEXT,                     -- 只用來判斷管理員，不會公開
  nick TEXT NOT NULL,             -- 顯示名稱（可自己改）
  avatar TEXT,
  banned INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- 登入狀態
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

-- 意境分享
CREATE TABLE IF NOT EXISTS vibes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  video TEXT NOT NULL,            -- YouTube 影片 ID
  user_id TEXT NOT NULL,
  text TEXT NOT NULL,
  lang TEXT,
  match INTEGER NOT NULL,         -- AI 判定的符合率 0-100
  status TEXT NOT NULL DEFAULT 'ok',  -- ok / reported（被檢舉隱藏）/ removed（管理員刪除）/ deleted（本人刪除）
  approved INTEGER NOT NULL DEFAULT 0, -- 管理員看過並保留 → 之後不會再被檢舉自動隱藏
  up INTEGER NOT NULL DEFAULT 0,
  down INTEGER NOT NULL DEFAULT 0,
  reports INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_vibes_video ON vibes(video, status);
CREATE INDEX IF NOT EXISTS idx_vibes_user ON vibes(user_id, created_at);

-- 意境標籤（同義的說法會合併成同一個 key，並存四種語言的名稱）
CREATE TABLE IF NOT EXISTS tags (
  key TEXT PRIMARY KEY,
  labels TEXT NOT NULL            -- JSON：{"zh-TW":"...","ja":"...","en":"...","ko":"..."}
);
CREATE TABLE IF NOT EXISTS vibe_tags (
  vibe_id INTEGER NOT NULL,
  tag_key TEXT NOT NULL,
  PRIMARY KEY (vibe_id, tag_key)
);
CREATE INDEX IF NOT EXISTS idx_vibe_tags_tag ON vibe_tags(tag_key);

-- 「這個標籤符不符合這首歌」的 👍👎
CREATE TABLE IF NOT EXISTS tag_votes (
  video TEXT NOT NULL,
  tag_key TEXT NOT NULL,
  user_id TEXT NOT NULL,
  v INTEGER NOT NULL,             -- 1 = 符合，-1 = 不符合
  PRIMARY KEY (video, tag_key, user_id)
);

-- 對某則分享的 👍👎
CREATE TABLE IF NOT EXISTS vibe_votes (
  vibe_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  v INTEGER NOT NULL,
  PRIMARY KEY (vibe_id, user_id)
);

-- 檢舉
CREATE TABLE IF NOT EXISTS reports (
  vibe_id INTEGER NOT NULL,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (vibe_id, user_id)
);
