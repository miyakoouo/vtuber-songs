# 🎵 VTuber 歌曲收集站（第一階段）

自動收集 **VSPO!・彩虹社・Stellive** 的翻唱與原創曲，支援中日英韓四種語言。
每 6 小時自動更新一次，不需要租伺服器，全部免費。

---

## 📁 檔案說明（不用全部看懂）

| 檔案 / 資料夾 | 用途 | 你需要改嗎？ |
|---|---|---|
| `site/` | 網站本體（網頁、樣式、四國語言文字） | 想改文字或外觀時 |
| `site/data/` | 歌曲資料（機器人自動產生） | ❌ 不用動 |
| `scripts/crawl.mjs` | 抓歌的程式 | ❌ 不用動 |
| `scripts/classify.mjs` | 判斷「是不是歌」的關鍵字規則 | 偶爾 |
| `config/orgs.json` | 要收哪些事務所 | 偶爾 |
| `config/overrides.json` | **手動修正誤判的歌** | ✅ 常用 |
| `.github/workflows/update.yml` | 自動排程設定 | ❌ 不用動 |

---

## 🚀 上線步驟（大約 30～60 分鐘）

### 步驟 1：準備兩把 API key

1. **YouTube API key**：你已經申請好了 👍
2. **Holodex API key**（用來自動取得各事務所的成員名單）：
   - 打開 https://holodex.net ，右上角登入（可以用 Google 帳號）
   - 點右上角頭像 → **Settings（設定）**
   - 找到 **API Key** 區塊 → 按 **Generate / 產生**，複製那串 key

> ⚠️ 兩把 key 都**不要**貼到任何公開的地方，也不要寫進程式碼。

### 步驟 2：把專案放上 GitHub

1. 登入 https://github.com → 右上角 **＋** → **New repository**
2. Repository name 填 `vtuber-songs`，選 **Public**（Public 的 Actions 才完全免費），按 **Create repository**
3. 在新的頁面點 **uploading an existing file** 連結
4. 把解壓縮後 `vtuber-songs` 資料夾**裡面的所有東西**（不是資料夾本身）拖進去
   - ⚠️ 確認有拖到 `.github` 這個資料夾！它開頭有一個點，在 Mac 上預設會被隱藏：在 Finder 按 `Command + Shift + .` 就會顯示。Windows 一般看得到。
   - 如果網頁上傳漏掉 `.github`：在 GitHub 上按 **Add file → Create new file**，檔名輸入 `.github/workflows/update.yml`，把那個檔案的內容貼進去存檔即可。
5. 最下面按 **Commit changes**

### 步驟 3：把 key 存進 GitHub Secrets（加密保管）

1. 在你的 repository 頁面 → 上方 **Settings**
2. 左邊 **Secrets and variables** → **Actions**
3. 按 **New repository secret**，新增兩個：
   - Name：`YOUTUBE_API_KEY`　Secret：貼上 YouTube 的 key
   - Name：`HOLODEX_API_KEY`　Secret：貼上 Holodex 的 key

### 步驟 4：讓機器人跑第一次

1. 上方 **Actions** 分頁（如果出現提示，按綠色按鈕啟用 workflows）
2. 左邊點 **自動更新歌曲** → 右邊 **Run workflow** → 再按一次綠色 **Run workflow**
3. 等 1～3 分鐘，點進去看紀錄。看到類似這樣就成功了：
   ```
   📋 vspo: Holodex「VSpo」找到 xx 個頻道
   📋 nijisanji: Holodex「Nijisanji」找到 xxx 個頻道
   📋 stellive: ...
   🎵 新增 xxx 首歌
   ✅ 完成：共 xxx 首歌
   ```
4. **把整段紀錄複製給 AI 看**，特別是有 ⚠️ 或 ❌ 的話。

> 💡 **第一次不會一次收齊**：YouTube 每天的免費配額有限，舊歌會分好幾天慢慢補完（彩虹社成員很多，可能要 1～2 週）。新歌則是每 6 小時就會抓到。

### 步驟 5：用 Cloudflare Pages 發布網站

1. 到 https://dash.cloudflare.com 註冊/登入
2. 左邊 **Workers & Pages** → **Create** → 選 **Pages** 分頁 → **Connect to Git**
3. 授權 GitHub，選 `vtuber-songs`
4. 設定：
   - **Framework preset**：None
   - **Build command**：留空
   - **Build output directory**：`site`
5. 按 **Save and Deploy**，完成後會拿到一個 `xxxx.pages.dev` 網址 🎉

之後機器人每次更新資料，Cloudflare 都會自動重新發布，你什麼都不用做。

---

## 🔧 日常維護

### 有歌被漏掉、或不是歌卻被收進來？

編輯 `config/overrides.json`（在 GitHub 網頁上點檔案 → 右上角鉛筆圖示 ✏️ → 改完按 Commit）：

```json
{
  "include": ["影片ID1"],
  "exclude": ["影片ID2"],
  "setType": { "影片ID3": "original" }
}
```

- **影片 ID** = YouTube 網址 `watch?v=` 後面那 11 個字元
- `include`：強制收錄　`exclude`：強制排除　`setType`：改類型（`cover` 翻唱 / `original` 原創）

### 某間事務所顯示「找不到成員」？

打開 `config/orgs.json`，`holodexNames` 是 Holodex 上的事務所名稱。到 holodex.net 左上角切換事務所，看它寫的英文名稱，加進清單即可。

### 想加官方頻道（例如事務所的官方音樂頻道）？

在 `config/orgs.json` 對應事務所的 `extraHandles` 加上 YouTube 帳號，例如 `"@某官方頻道"`。

---

## 🗺️ 接下來的階段

- [x] **第一階段**：自動收集 + 四國語言網站 + 篩選 + 連續播放 + 一鍵開成 YouTube 清單
- [ ] **第 1.5 階段**：AI 自動貼情緒標籤（開心 / 悲傷 / 亢奮 / 動力…），網站上的「氛圍」篩選已預留好
- [ ] **第二階段**：登入 + 意境分享 + AI 符合率 + 👍👎 評分
- [ ] **第三階段**：意境搜尋、AI 推薦合輯、存到使用者自己的 YouTube 清單
