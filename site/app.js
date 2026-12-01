(() => {
  const $ = (s) => document.querySelector(s);
  const PAGE = 60;
  const LANGS = ["zh-TW", "ja", "en", "ko"];
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };

  let songs = [], channels = {}, meta = { orgs: [] }, extra = {};
  let byCh = {};              // 頻道 ID → 這位成員的歌
  let list = [], shown = PAGE;
  let queue = [], qi = -1, ytPlayer = null, ytReady = null;
  let view = "songs", memberId = "";

  // ---------- 狀態（同步到網址，方便分享） ----------
  const params = new URLSearchParams(location.search);
  const guessLang = () => {
    const n = (navigator.language || "en").toLowerCase();
    if (n.startsWith("zh")) return "zh-TW";
    if (n.startsWith("ja")) return "ja";
    if (n.startsWith("ko")) return "ko";
    return "en";
  };
  const S = {
    lang: LANGS.includes(params.get("lang")) ? params.get("lang") : store.get("lang") || guessLang(),
    org: params.get("org") || "all",
    type: params.get("type") || "all",
    member: params.get("member") || "",
    sort: params.get("sort") || "newest",
    period: params.get("period") || "any",
    mood: params.get("mood") || "",
    artist: params.get("artist") || "",
    q: params.get("q") || "",
  };
  const M = { q: "", org: "all", sort: "songs", grad: false, type: "all" };
  const syncURL = () => {
    const p = new URLSearchParams();
    const defs = { org: "all", type: "all", member: "", artist: "", sort: "newest", period: "any", mood: "", q: "" };
    for (const [k, d] of Object.entries(defs)) if (S[k] !== d) p.set(k, S[k]);
    p.set("lang", S.lang);
    history.replaceState(null, "", "?" + p.toString() + location.hash);
  };

  // ---------- 文字與格式 ----------
  const T = (k, vars = {}) =>
    (I18N[S.lang][k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
  const locale = () => ({ "zh-TW": "zh-TW", ja: "ja-JP", en: "en-US", ko: "ko-KR" })[S.lang];
  const fmtNum = (n) => new Intl.NumberFormat(locale(), { notation: "compact" }).format(n);
  const fmtDate = (d) => new Date(d).toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" });
  const fmtDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const fmtAgo = (d) => {
    const days = Math.round((new Date(d) - Date.now()) / 864e5);
    const rtf = new Intl.RelativeTimeFormat(locale(), { numeric: "auto" });
    if (Math.abs(days) < 31) return rtf.format(days, "day");
    if (Math.abs(days) < 365) return rtf.format(Math.round(days / 30), "month");
    return rtf.format(Math.round(days / 365), "year");
  };
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const MOOD_ORDER = ["happy", "hype", "motivate", "cute", "cool", "love", "chill", "emotional", "sad", "dark"];
  const moodLabel = (m) => I18N[S.lang].moods?.[m] || I18N.en.moods?.[m] || m;
  const orgOf = (key) => meta.orgs.find((o) => o.key === key);
  const orgName = (key) => { const o = orgOf(key); return o ? o.name[S.lang] || o.name.en : key; };

  // ---------- 成員資料整理 ----------
  const stripTags = (s) => String(s || "")
    .replace(/[【〖\[][^】〗\]]*[】〗\]]/g, "")
    .replace(/にじさんじ所属|所属|(ホロスターズ|ホロライブ)公式/g, "")
    .replace(/\s+official$/i, "")
    .replace(/\b(hololive|holostars)[-\s]?(EN|ID|JP|DEV_IS|DEV|ReGLOSS)?\b/gi, "")
    .replace(/\s*(Ch[.。]|Channel|チャンネル|ちゃんねる)\s*/gi, " ")
    .replace(/(VTuber\s*)?[/／]\s*(ホロライブ|ホロスターズ)(?:所属)?|(ホロライブ|ホロスターズ)所属/gi, " ")
    .replace(/\s{2,}/g, " ").replace(/^[\s/|｜・-]+|[\s/|｜・-]+$/g, "").trim();
  const ORG_WORDS = /ぶいすぽ|vspo|nijisanji|にじさんじ|니지산지|vta|virtuareal|stellive|스텔라이브|hololive|ホロライブ|holostars|ホロスターズ/i;
  const isOfficial = (c) => /【公式】$|VTuber Group/i.test(c.name) ||
    (/公式|official/i.test(c.name) && ORG_WORDS.test(c.name) && !/\bch\./i.test(c.name));
  // 分部：優先用 Holodex 的團體（group）欄位，沒有才從頻道名稱判斷
  const branchOf = (c) => {
    const g = c.group || "";
    if (isOfficial(c) || g === "Official") return "official";
    const SUB = /\bsub\b|\bsub\s*ch|\(sub\)|サブ/i; // 副頻道（注意不要誤判「Subaru」）
    if (g === "Misc" || SUB.test(c.en || "") || SUB.test(c.name)) return "misc";
    if (/DEV_IS/i.test(g)) return "DEV_IS";
    if (/English|^EN\b|\bEN\b/i.test(g)) return "EN";
    if (/Indonesia|\bID\b/.test(g)) return "ID";
    if (/Korea|\bKR\b/i.test(g)) return "KR";
    if (/India|\bIN\b/i.test(g)) return "IN";
    if (/\bCN\b|VirtuaReal|China/i.test(g)) return "CN";
    if (g) return c.org === "stellive" ? "KR" : "JP";
    if (c.lang === "en" || /\bEN\b/.test(c.name)) return "EN";
    if (/\bKR\b/.test(c.name) || c.lang === "ko" || /[\uAC00-\uD7A3]/.test(c.name)) return "KR";
    if (/\bID\b/.test(c.name) || c.lang === "id") return "ID";
    if (/\bIN\b/.test(c.name)) return "IN";
    if (c.lang === "zh") return "CN";
    return c.org === "stellive" ? "KR" : "JP";
  };
  // 小組名稱（期數／團體），去掉跟分部重複的字
  const groupOf = (c) => {
    const b = branchOf(c);
    if (b === "official" || b === "misc") return "";
    return (c.group || "")
      .replace(/^HOLOSTARS\s*/i, "").replace(/^(Ex[-\s])?(English|Indonesia|DEV_IS|EN|KR|ID|IN|CN)\b\s*/i, (m, ex) => (ex ? "Ex " : ""))
      .replace(/^-\s*|\s*-$/g, "").replace(/\s*-\s*/g, " ").trim();
  };
  const chName = (id) => {
    const c = channels[id];
    if (!c) return "";
    const parts = stripTags(c.name).split(/\s*[/／|｜]\s*/).filter(Boolean);
    const jp = /[\u3040-\u30ff\u4e00-\u9fff]/;
    if (isOfficial(c)) return S.lang === "ja" ? c.name.replace(/【公式】/, "") : c.en || c.name;
    if (S.lang === "ja") {
      // 名稱裡有日文的部分優先（例如「Pekora Ch. 兎田ぺこら」→「兎田ぺこら」）
      const words = parts.flatMap((p) => (jp.test(p) && /[A-Za-z]/.test(p) ? p.split(/\s+(?=[\u3040-\u30ff\u4e00-\u9fff])/) : [p]));
      let ja = words.filter((p) => jp.test(p)).pop() || stripTags(c.en) || parts[0] || c.name;
      // 「フブキ 白上フブキ」這種重複的寫法 → 取完整的那個
      const tk = ja.split(/\s+/);
      if (tk.length > 1 && tk.some((a) => tk.some((b) => a !== b && b.includes(a)))) ja = tk.sort((a, b) => b.length - a.length)[0];
      return ja;
    }
    return stripTags(c.en) || parts[1] || parts[0] || c.name;
  };
  const subName = (id) => {
    const c = channels[id];
    if (!c) return "";
    const lang = S.lang;
    S.lang = "ja"; const ja = chName(id); S.lang = lang;
    const main = chName(id);
    return ja && ja !== main ? ja : "";
  };
  const avatar = (id, size = 176) => {
    const u = channels[id]?.photo || "";
    return u ? u.replace(/=s\d+/, `=s${size}`) : "";
  };
  const avHTML = (id, size = 176) => {
    const u = avatar(id, size);
    const ini = esc([...(chName(id) || "?")][0]);
    return `<span class="ini">${ini}</span>` + (u ? `<img src="${esc(u)}" alt="" loading="lazy" onerror="this.remove()">` : "");
  };
  const colorOf = (id) => extra[id]?.color || orgOf(channels[id]?.org)?.color || "#8f7bff";
  const memberLink = (id) => `#/member/${encodeURIComponent(id)}`;
  const artistName = (s) => (S.lang === "ja" || S.lang === "zh-TW" ? s.a : s.ae || s.a) || "";
  const artistLink = (a) => `#/artist/${encodeURIComponent(a)}`;

  function buildIndex() {
    byCh = {};
    for (const s of songs) (byCh[s.ch] ||= []).push(s);
    for (const arr of Object.values(byCh)) arr.sort((a, b) => (a.pub < b.pub ? 1 : -1));
  }

  // ---------- 共用 UI ----------
  function applyText() {
    document.documentElement.lang = S.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = T(el.dataset.i18n)));
    document.title = T("title");
    $("#q").placeholder = T("search");
    $("#q2").placeholder = T("search");
    $("#mq").placeholder = T("searchMembers");
    $("#lang").value = S.lang;
    fillSelect($("#sort"), [["newest", T("newest")], ["oldest", T("oldest")], ["views", T("views")]], S.sort);
    fillSelect($("#period"), [["any", T("any")], ["d7", T("d7")], ["d30", T("d30")], ["y1", T("y1")]], S.period);
    fillSelect($("#mSort"), [["songs", T("sortBySongs")], ["latest", T("sortByLatest")], ["name", T("sortByName")]], M.sort);
    if (meta.updatedAt) $("#updated").textContent = T("updated", { t: new Date(meta.updatedAt).toLocaleString(locale()) });
  }
  function fillSelect(sel, opts, val) {
    sel.innerHTML = opts.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join("");
    sel.value = val;
  }
  function chips(el, opts, val, onPick) {
    el.innerHTML = opts
      .map(([v, l, color]) =>
        `<button class="chip" data-v="${esc(v)}" aria-pressed="${v === val}">${color ? `<i class="dot" style="background:${color}"></i>` : ""}${esc(l)}</button>`)
      .join("");
    el.onclick = (e) => { const b = e.target.closest(".chip"); if (b) onPick(b.dataset.v); };
  }
  const orgChipOpts = () => [["all", T("all")], ...meta.orgs.map((o) => [o.key, o.name[S.lang] || o.name.en, o.color])];

  function card(s, reason = "") {
    const org = orgOf(s.org);
    const thumb = s.demo
      ? `<div class="ph">♪</div>`
      : `<img loading="lazy" src="https://i.ytimg.com/vi/${s.id}/mqdefault.jpg" alt="">`;
    const av = avatar(s.ch, 48);
    return `<article class="card${queue[qi]?.id === s.id ? " playing" : ""}" data-id="${esc(s.id)}" style="--org:${org?.color || "#777"}">
      <div class="thumb">${thumb}
        <span class="badge ${s.type}">${esc(T(s.type))}</span>
        <span class="dur">${fmtDur(s.dur)}</span>
      </div>
      <div class="body">
        <div class="title" title="${esc(s.t)}">${esc(s.t)}</div>
        <div class="meta">
          <a class="who" href="${memberLink(s.ch)}">${av ? `<img src="${esc(av)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('i'),{className:'dot',style:'background:${org?.color}'}))">` : `<i class="dot" style="background:${org?.color}"></i>`}<span>${esc(chName(s.ch))}</span></a>
          <span>${fmtDate(s.pub)}</span>
        </div>
        <div class="meta"><span>${esc(T("viewsN", { n: fmtNum(s.v) }))}</span>${s.a ? `<a class="orig" href="${artistLink(s.a)}">🎤 ${esc(T("origBy", { a: artistName(s) }))}</a>` : ""}</div>
        ${s.demo ? "" : `<a class="vibelink" href="#/song/${esc(s.id)}">💬 ${vibeCounts[s.id] ? esc(T("vibesN", { n: vibeCounts[s.id] })) : esc(T("shareTitle"))}</a>`}
        ${reason ? `<div class="reason">💬 ${esc(reason)}</div>` : ""}
        ${(s.mood || []).length ? `<div class="tags">${s.mood.map((m) => `<span class="tag">${esc(moodLabel(m))}</span>`).join("")}</div>` : ""}
      </div>
    </article>`;
  }
  const ytListURL = (arr) => {
    const real = arr.filter((s) => !s.demo).slice(0, 50);
    return real.length ? "https://www.youtube.com/watch_videos?video_ids=" + real.map((s) => s.id).join(",") : "";
  };
  function bindCards(container, getList) {
    container.addEventListener("click", (e) => {
      if (e.target.closest("a")) return;                     // 點成員名字 → 跳成員頁
      const c = e.target.closest(".card");
      if (!c) return;
      const arr = getList();
      const item = arr.find((s) => s.id === c.dataset.id);
      if (item?.demo) return $("#demoBanner").animate([{ transform: "translateX(-6px)" }, { transform: "translateX(6px)" }, { transform: "none" }], 250);
      queue = arr.filter((s) => !s.demo);
      playAt(queue.findIndex((s) => s.id === c.dataset.id));
    });
  }

  // ---------- 成員複選 ----------
  const selMembers = () => (S.member ? S.member.split(",").filter(Boolean) : []);
  const setMembers = (arr) => { S.member = [...new Set(arr)].join(","); };
  let mpCounts = {};
  function renderMemberPicker() {
    const sel = selMembers();
    $("#mpBtn").textContent = sel.length === 0 ? T("allMembers") : sel.length === 1 ? chName(sel[0]) : T("membersSel", { n: sel.length });
    $("#mpBtn").classList.toggle("on", sel.length > 0);
    $("#mpSearch").placeholder = T("searchMembers");
    $("#mpChips").innerHTML = sel.map((id) =>
      `<button class="chip mchip" data-id="${esc(id)}" style="--c:${colorOf(id)}"><span class="av xs">${avHTML(id, 48)}</span>${esc(chName(id))} <b>×</b></button>`).join("");
    renderMemberList();
  }
  function renderMemberList() {
    const sel = new Set(selMembers());
    const q = $("#mpSearch").value.trim().toLowerCase();
    const ids = Object.keys(mpCounts)
      .filter((id) => !q || chName(id).toLowerCase().includes(q) || (channels[id]?.name || "").toLowerCase().includes(q))
      .sort((a, b) => (sel.has(b) - sel.has(a)) || mpCounts[b] - mpCounts[a]);
    $("#mpList").innerHTML = ids.map((id) => `
      <label class="mpitem" style="--c:${colorOf(id)}">
        <input type="checkbox" data-id="${esc(id)}" ${sel.has(id) ? "checked" : ""} />
        <span class="av xs">${avHTML(id, 48)}</span>
        <span class="nm">${esc(chName(id))}</span>
        <small>${mpCounts[id]}</small>
      </label>`).join("") || `<p class="empty">${esc(T("noResults"))}</p>`;
  }
  $("#mpBtn").onclick = (e) => {
    e.stopPropagation();
    const p = $("#mpPanel"); p.hidden = !p.hidden;
    if (!p.hidden) { $("#mpSearch").value = ""; renderMemberList(); $("#mpSearch").focus(); }
  };
  $("#mpSearch").oninput = renderMemberList;
  $("#mpList").addEventListener("change", (e) => {
    const id = e.target.dataset.id; if (!id) return;
    const sel = selMembers();
    setMembers(e.target.checked ? [...sel, id] : sel.filter((x) => x !== id));
    updateSongs(); renderMemberList();
  });
  $("#mpClear").onclick = () => { setMembers([]); updateSongs(); };
  $("#mpChips").addEventListener("click", (e) => {
    const b = e.target.closest(".mchip"); if (!b) return;
    setMembers(selMembers().filter((x) => x !== b.dataset.id)); updateSongs();
  });
  document.addEventListener("click", (e) => { if (!e.composedPath().some((el) => el.id === "mpick")) $("#mpPanel").hidden = true; });

  // ---------- 歌曲頁 ----------
  function renderSongControls() {
    chips($("#orgChips"), orgChipOpts(), S.org, (v) => {
      S.org = v;
      setMembers(selMembers().filter((id) => v === "all" || channels[id]?.org === v));
      updateSongs();
    });
    chips($("#typeChips"), [["all", T("all")], ["cover", T("cover")], ["original", T("original")]],
      S.type, (v) => { S.type = v; updateSongs(); });
    const counts = {};
    for (const s of songs) if (S.org === "all" || s.org === S.org) counts[s.ch] = (counts[s.ch] || 0) + 1;
    mpCounts = counts;
    for (const id of selMembers()) if (!(id in mpCounts)) mpCounts[id] = 0;
    renderMemberPicker();
    const present = new Set(songs.flatMap((s) => s.mood || []));
    const ac = {}, aname = {};
    for (const s of songs) if (s.a && (S.org === "all" || s.org === S.org)) { ac[s.a] = (ac[s.a] || 0) + 1; aname[s.a] = artistName(s); }
    const artists = Object.keys(ac).filter((a) => ac[a] >= 2 || a === S.artist).sort((a, b) => ac[b] - ac[a]);
    fillSelect($("#artist"), [["", T("allArtists")], ...artists.map((a) => [a, `${aname[a]} (${ac[a]})`])], S.artist);
    const moods = [...MOOD_ORDER.filter((m) => present.has(m)), ...[...present].filter((m) => !MOOD_ORDER.includes(m))];
    $("#moodRow").hidden = !moods.length;
    if (moods.length) chips($("#moodChips"), [["", T("all")], ...moods.map((m) => [m, moodLabel(m)])], S.mood, (v) => { S.mood = v; updateSongs(); });
  }
  function filterSongs() {
    const q = S.q.trim().toLowerCase();
    const days = { d7: 7, d30: 30, y1: 365 }[S.period];
    const since = days ? Date.now() - days * 864e5 : 0;
    list = songs.filter((s) =>
      (S.org === "all" || s.org === S.org) &&
      (S.type === "all" || s.type === S.type) &&
      (!S.member || selMembers().includes(s.ch)) &&
      (!S.artist || s.a === S.artist) &&
      (!S.mood || (s.mood || []).includes(S.mood)) &&
      (!since || new Date(s.pub).getTime() >= since) &&
      (!q || s.t.toLowerCase().includes(q) || chName(s.ch).toLowerCase().includes(q) ||
        [s.a, s.ae, s.os].some((x) => x && x.toLowerCase().includes(q)) ||
        (channels[s.ch]?.name || "").toLowerCase().includes(q)));
    list.sort(sorter(S.sort));
  }
  const sorter = (k) => ({
    newest: (a, b) => (a.pub < b.pub ? 1 : -1),
    oldest: (a, b) => (a.pub > b.pub ? 1 : -1),
    views: (a, b) => b.v - a.v,
  })[k];
  function renderSongGrid() {
    $("#grid").innerHTML = list.slice(0, shown).map((s) => card(s)).join("");
    $("#count").textContent = T("results", { n: list.length.toLocaleString(locale()) });
    $("#empty").hidden = list.length > 0;
    $("#loadMore").hidden = shown >= list.length;
    setYT($("#openYT"), list);
    $("#playAll").disabled = !list.some((s) => !s.demo);
  }
  function setYT(a, arr) {
    const url = ytListURL(arr);
    if (url) { a.href = url; a.removeAttribute("aria-disabled"); }
    else { a.removeAttribute("href"); a.setAttribute("aria-disabled", "true"); }
  }
  function renderFilterCount() {
    const n = [S.org !== "all", S.type !== "all", selMembers().length > 0, !!S.artist, S.sort !== "newest", S.period !== "any", !!S.mood].filter(Boolean).length;
    $("#fCount").hidden = !n; $("#fCount").textContent = n;
  }
  function updateSongs(resetPage = true) {
    if (resetPage) shown = PAGE;
    syncURL();
    renderFilterCount();
    renderSongControls();
    renderStrip();
    filterSongs();
    renderSongGrid();
  }

  // 首頁上方的成員橫向輪播（依最近發歌排序）
  function renderStrip() {
    const ids = Object.keys(byCh)
      .filter((id) => channels[id] && !channels[id].inactive && !["official", "misc"].includes(branchOf(channels[id])) && (S.org === "all" || channels[id].org === S.org))
      .sort((a, b) => (byCh[a][0].pub < byCh[b][0].pub ? 1 : -1))
      .slice(0, 40);
    $("#memberStrip").hidden = !ids.length;
    $("#stripAll").href = "#/members" + (S.org !== "all" ? `?org=${S.org}` : "");
    $("#stripRow").innerHTML = ids.map((id) => `
      <a class="sm" href="${memberLink(id)}" style="--c:${colorOf(id)}">
        <span class="av">${avHTML(id)}</span>
        <span class="nm">${esc(chName(id))}</span>
        <small>${esc(T("songsN", { n: byCh[id].length }))}</small>
      </a>`).join("");
  }

  // ---------- 成員列表頁 ----------
  function memberIds() {
    const q = M.q.trim().toLowerCase();
    return Object.keys(channels).filter((id) => {
      const c = channels[id];
      if (M.org !== "all" && c.org !== M.org) return false;
      if (q && !(c.name.toLowerCase().includes(q) || (c.en || "").toLowerCase().includes(q))) return false;
      return true;
    });
  }
  function renderMembers() {
    chips($("#mOrgChips"), orgChipOpts(), M.org, (v) => { M.org = v; renderMembers(); });
    $("#mGrad").checked = M.grad;
    const cnt = (id) => byCh[id]?.length || 0;
    const latest = (id) => byCh[id]?.[0]?.pub || "";
    const sortFn = {
      songs: (a, b) => cnt(b) - cnt(a) || chName(a).localeCompare(chName(b), locale()),
      latest: (a, b) => (latest(a) < latest(b) ? 1 : -1),
      name: (a, b) => chName(a).localeCompare(chName(b), locale()),
    }[M.sort];
    const ids = memberIds();
    const orgs = meta.orgs.filter((o) => M.org === "all" || o.key === M.org);
    const branchOrder = ["JP", "DEV_IS", "EN", "ID", "KR", "IN", "CN", "official"];
    let html = "";
    for (const o of orgs) {
      const mine = ids.filter((id) => channels[id].org === o.key);
      const active = mine.filter((id) => !channels[id].inactive);
      const groups = {};
      for (const id of active) (groups[branchOf(channels[id])] ||= []).push(id);
      if (M.grad) {
        const grads = mine.filter((id) => channels[id].inactive);
        if (grads.length) groups.graduated = grads;
      }
      const keys = [...branchOrder, "misc", "graduated"].filter((k) => groups[k]?.length);
      if (!keys.length) continue;
      html += `<section class="mgroup" style="--c:${o.color}">
        <h2><i class="dot" style="background:${o.color}"></i>${esc(o.name[S.lang] || o.name.en)}
          <small>${esc(T("membersN", { n: active.length }))}</small></h2>`;
      for (const k of keys) {
        const label = { official: T("official"), graduated: T("graduated"), misc: T("misc") }[k] || k;
        if (keys.length > 1 || k !== "JP") html += `<h3>${esc(label)}</h3>`;
        // 分部底下再依期數／團體分小組（名稱自然排序：0th、1st、2nd…）
        const sub = {};
        for (const id of groups[k]) (sub[k === "graduated" || M.q ? "" : groupOf(channels[id])] ||= []).push(id);
        const subKeys = Object.keys(sub).sort((a, b) => (a === "") - (b === "") || a.localeCompare(b, "en", { numeric: true }));
        for (const sk of subKeys) {
          if (sk && subKeys.length > 1) html += `<h4>${esc(sk)}</h4>`;
          html += `<div class="mgrid">${sub[sk].sort(sortFn).map(memberCard).join("")}</div>`;
        }
      }
      html += `</section>`;
    }
    $("#memberGroups").innerHTML = html || `<p class="empty">${esc(T("noResults"))}</p>`;
  }
  function memberCard(id) {
    const n = byCh[id]?.length || 0;
    const last = byCh[id]?.[0];
    return `<a class="mcard${n ? "" : " dim"}${channels[id].inactive ? " grad" : ""}" href="${memberLink(id)}" style="--c:${colorOf(id)}">
      <span class="av">${avHTML(id)}</span>
      <span class="nm">${esc(chName(id))}</span>
      ${subName(id) ? `<small class="alt">${esc(subName(id))}</small>` : ""}
      <span class="cnt">${n ? esc(T("songsN", { n })) : esc(T("noSongsYet"))}</span>
      ${last ? `<span class="last"><img loading="lazy" src="https://i.ytimg.com/vi/${last.id}/mqdefault.jpg" alt="" onerror="this.style.visibility='hidden'"><span>${esc(last.t)}</span></span>` : ""}
    </a>`;
  }

  // ---------- 單一成員頁 ----------
  let memberSongs = [];
  function renderMember() {
    const id = memberId;
    const c = channels[id];
    const el = $("#viewMember");
    if (!c) { el.innerHTML = `<p class="empty">${esc(T("notFound"))}</p><p class="empty"><a href="#/members">${esc(T("back"))}</a></p>`; return; }
    const x = extra[id] || {};
    const all = byCh[id] || [];
    const color = colorOf(id);
    const covers = all.filter((s) => s.type === "cover").length;
    const views = all.reduce((a, s) => a + s.v, 0);
    const top = [...all].sort((a, b) => b.v - a.v).slice(0, 3);
    memberSongs = all.filter((s) => M.type === "all" || s.type === M.type);

    const moodCount = {};
    for (const s of all) for (const m of s.mood || []) moodCount[m] = (moodCount[m] || 0) + 1;
    const moods = Object.entries(moodCount).sort((a, b) => b[1] - a[1]).slice(0, 6);
    const moodMax = moods[0]?.[1] || 1;

    const facts = [["birthday", x.birthday], ["height", x.height], ["debut", x.debut]].filter(([, v]) => v);
    const bio = x.bio?.[S.lang] || x.bio?.en || "";
    const links = [
      `<a class="btn" target="_blank" rel="noopener" href="https://www.youtube.com/channel/${esc(id)}">▶ ${esc(T("youtube"))}</a>`,
      x.x || c.twitter ? `<a class="btn" target="_blank" rel="noopener" href="https://x.com/${esc(x.x || c.twitter)}">𝕏</a>` : "",
      x.official ? `<a class="btn" target="_blank" rel="noopener" href="${esc(x.official)}">${esc(T("officialPage"))} ↗</a>` : "",
    ].join("");

    el.innerHTML = `
      <div class="mback"><a href="#/members">${esc(T("back"))}</a></div>
      <section class="hero" style="--c:${color}">
        <div class="banner2"></div>
        <div class="herobody">
          <span class="av big">${avHTML(id, 400)}</span>
          <div class="who2">
            <h2>${esc(chName(id))}</h2>
            <p>${[subName(id), orgName(c.org), !["official", "misc"].includes(branchOf(c)) ? branchOf(c) : "", groupOf(c), c.inactive ? T("graduated") : ""].filter(Boolean).map(esc).join(" · ")}</p>
            ${facts.length ? `<div class="facts">${facts.map(([k, v]) => `<span>${esc(T(k))} ${esc(v)}</span>`).join("")}</div>` : ""}
            ${bio ? `<p class="bio">${esc(bio)}</p>` : ""}
          </div>
          <div class="links">${links}</div>
        </div>
      </section>

      <section class="stats">
        <div><small>${esc(T("statSongs"))}</small><b>${all.length}</b></div>
        <div><small>${esc(T("statRatio"))}</small><b>${covers} / ${all.length - covers}</b></div>
        <div><small>${esc(T("statViews"))}</small><b>${fmtNum(views)}</b></div>
        <div><small>${esc(T("statLatest"))}</small><b>${all[0] ? esc(fmtAgo(all[0].pub)) : "—"}</b></div>
      </section>

      ${top.length ? `<section class="panel2"><h3>${esc(T("topSongs"))}</h3><div class="grid top3" id="topGrid">${top.map((s) => card(s)).join("")}</div></section>` : ""}

      ${moods.length ? `<section class="panel2"><h3>${esc(T("moodDist"))}</h3><div class="bars">${moods.map(([m, n]) =>
        `<div class="barrow"><span>${esc(moodLabel(m))}</span><div class="bar"><i style="width:${Math.round((n / moodMax) * 100)}%;background:${color}"></i></div><small>${n}</small></div>`).join("")}</div></section>` : ""}

      <section class="panel2">
        <div class="striphead">
          <h3>${esc(T("allSongs"))}</h3>
          <div class="btns">
            <div class="chips" id="mTypeChips"></div>
            <button class="btn primary" id="mPlayAll">${esc(T("playAll"))}</button>
            <a class="btn" id="mOpenYT" target="_blank" rel="noopener">${esc(T("openYT"))}</a>
          </div>
        </div>
        <div class="grid" id="mGrid">${memberSongs.map((s) => card(s)).join("")}</div>
        ${all.length ? "" : `<p class="empty">${esc(T("noSongsYet"))}</p>`}
      </section>`;

    chips($("#mTypeChips"), [["all", T("all")], ["cover", T("cover")], ["original", T("original")]], M.type, (v) => { M.type = v; renderMember(); });
    setYT($("#mOpenYT"), memberSongs);
    $("#mPlayAll").onclick = () => { queue = memberSongs.filter((s) => !s.demo); playAt(0); };
    document.title = `${chName(id)} | ${T("title")}`;
  }

  // ---------- AI 找歌 ----------
  const A = { q: "", org: "all", data: null, busy: false, err: "" };
  let aiSongs = [], aiMore = [], aiShown = PAGE, aiTimer;
  function renderAIForm() {
    $("#aiq").placeholder = T("aiPlaceholder");
    if (document.activeElement !== $("#aiq")) $("#aiq").value = A.q;
    chips($("#aiOrgChips"), orgChipOpts(), A.org, (v) => { A.org = v; renderAIForm(); });
    const ex = I18N[S.lang].aiExamples || I18N.en.aiExamples;
    $("#aiExamples").innerHTML = ex.map((e) => `<button class="chip ex" data-v="${esc(e)}">${esc(e)}</button>`).join("");
    $("#aiExamples").onclick = (e) => { const b = e.target.closest(".chip"); if (b) runAI(b.dataset.v); };
  }
  function renderAIResult() {
    const el = $("#aiResult");
    clearInterval(aiTimer);
    if (A.busy) {
      const msgs = I18N[S.lang].aiLoading || I18N.en.aiLoading;
      let i = 0;
      el.innerHTML = `<div class="ailoading"><span class="eq"><i></i><i></i><i></i><i></i></span><span id="aiMsg">${esc(msgs[0])}</span></div>`;
      aiTimer = setInterval(() => { i = (i + 1) % msgs.length; const m = $("#aiMsg"); if (m) m.textContent = msgs[i]; }, 1800);
      return;
    }
    if (A.err) { el.innerHTML = `<p class="empty">${esc((I18N[S.lang].aiErr || I18N.en.aiErr)[A.err] || A.err)}</p>`; return; }
    const d = A.data;
    if (!d) { el.innerHTML = ""; return; }
    const byId = Object.fromEntries(songs.map((s) => [s.id, s]));
    aiSongs = d.songs.map((x) => byId[x.id] && { ...byId[x.id], reason: x.reason }).filter(Boolean);
    aiMore = (d.more || []).map((id) => byId[id]).filter(Boolean);
    aiShown = PAGE;
    el.innerHTML = `
      <section class="panel2 aires">
        <div class="striphead">
          <div><h3>🎧 ${esc(d.title)}</h3><p class="aidesc">${esc(d.description)}</p>
            <div class="tags">${(d.intent?.moods || []).map((m) => `<span class="tag">${esc(moodLabel(m))}</span>`).join("")}</div></div>
          <div class="btns">
            <button class="btn primary" id="aiPlayAll">${esc(T("playAll"))}</button>
            <a class="btn" id="aiOpenYT" target="_blank" rel="noopener">${esc(T("openYT"))}</a>
          </div>
        </div>
        <div class="grid" id="aiGrid">${aiSongs.map((s) => card(s, s.reason)).join("")}</div>
      </section>
      ${aiMore.length ? `<section class="panel2"><h3>${esc(T("aiMore", { n: aiMore.length }))}</h3>
        <div class="grid" id="aiMoreGrid"></div>
        <div class="more"><button class="btn" id="aiMoreBtn">${esc(T("loadMore"))}</button></div></section>` : ""}
      <p class="note">${esc(T("aiNote"))}</p>`;
    setYT($("#aiOpenYT"), aiSongs);
    $("#aiPlayAll").onclick = () => { queue = [...aiSongs, ...aiMore]; playAt(0); };
    renderAIMore();
    $("#aiMoreBtn")?.addEventListener("click", () => { aiShown += PAGE; renderAIMore(); });
  }
  function renderAIMore() {
    const g = $("#aiMoreGrid");
    if (!g) return;
    g.innerHTML = aiMore.slice(0, aiShown).map((s) => card(s)).join("");
    $("#aiMoreBtn").hidden = aiShown >= aiMore.length;
  }
  async function runAI(q) {
    q = (q || "").trim();
    if (!q) return;
    A.q = q; A.busy = true; A.err = ""; A.data = null;
    $("#aiq").value = q;
    history.replaceState(null, "", location.search + "#/ai?q=" + encodeURIComponent(q) + (A.org !== "all" ? "&org=" + A.org : ""));
    renderAIResult();
    try {
      const r = await fetch(`/api/search?q=${encodeURIComponent(q)}&lang=${S.lang}&org=${A.org}&v=4`, { cache: "no-store" });
      const d = await r.json().catch(() => ({ error: "server" }));
      if (!r.ok || d.error) A.err = d.error || "server"; else A.data = d;
    } catch { A.err = "server"; }
    A.busy = false;
    renderAIResult();
  }
  $("#aiForm").onsubmit = (e) => { e.preventDefault(); runAI($("#aiq").value); };
  $("#aiResult").addEventListener("click", (e) => {
    const c = e.target.closest(".card");
    if (!c || e.target.closest("a")) return;
    queue = [...aiSongs, ...aiMore];
    playAt(queue.findIndex((s) => s.id === c.dataset.id));
  });

  // ---------- 播放器（播完自動下一首） ----------
  function loadYT() {
    if (ytReady) return ytReady;
    ytReady = new Promise((resolve) => {
      window.onYouTubeIframeAPIReady = resolve;
      const s = document.createElement("script");
      s.src = "https://www.youtube.com/iframe_api";
      document.head.appendChild(s);
    });
    return ytReady;
  }
  // ======================================================================
  // 登入與意境分享
  // ======================================================================
  let me = null, loginEnabled = false, vibeCounts = {};
  async function api(path, opt = {}) {
    try {
      const r = await fetch(path, {
        method: opt.method || "GET",
        headers: opt.body ? { "content-type": "application/json" } : {},
        body: opt.body ? JSON.stringify(opt.body) : undefined,
        cache: "no-store",
      });
      const data = await r.json().catch(() => ({}));
      return { ok: r.ok, status: r.status, data };
    } catch { return { ok: false, status: 0, data: { error: "server" } }; }
  }
  const errText = (code) => (I18N[S.lang].vibeErr || I18N.en.vibeErr)[code] || (I18N[S.lang].vibeErr || I18N.en.vibeErr).server;
  let toastT;
  function toast(msg) {
    const t = $("#toast"); t.textContent = msg; t.hidden = false; t.classList.add("show");
    clearTimeout(toastT); toastT = setTimeout(() => { t.classList.remove("show"); setTimeout(() => (t.hidden = true), 250); }, 2600);
  }
  const loginURL = () => "/api/auth/login?redirect=" + encodeURIComponent(location.pathname + location.search + location.hash);
  const tagLabel = (labels, key) => (labels && (labels[S.lang] || labels.en)) || key;

  async function loadMe() {
    const r = await api("/api/me");
    me = r.data.user || null; loginEnabled = !!r.data.login;
    renderAuth();
  }
  async function loadCounts() {
    const r = await api("/api/vibes/counts");
    if (r.ok && r.data && !r.data.error) { vibeCounts = r.data; if (view === "songs") renderSongGrid(); }
  }
  function renderAuth() {
    const el = $("#authBox");
    if (!loginEnabled) { el.innerHTML = ""; return; }
    if (!me) { el.innerHTML = `<a class="btn" href="${esc(loginURL())}">${esc(T("login"))}</a>`; return; }
    el.innerHTML = `
      <button class="avbtn" id="meBtn" aria-label="${esc(me.nick)}">${me.avatar ? `<img src="${esc(me.avatar)}" alt="" referrerpolicy="no-referrer">` : esc([...me.nick][0] || "?")}</button>
      <div class="menu" id="meMenu" hidden>
        <label class="label">${esc(T("nickname"))}</label>
        <div class="row nickrow"><input id="nickIn" maxlength="20" value="${esc(me.nick)}"><button class="btn" id="nickSave">${esc(T("save"))}</button></div>
        ${me.admin ? `<a class="btn" href="#/admin">${esc(T("adminPage"))}</a>` : ""}
        <button class="btn" id="logoutBtn">${esc(T("logout"))}</button>
      </div>`;
    $("#meBtn").onclick = (e) => { e.stopPropagation(); $("#meMenu").hidden = !$("#meMenu").hidden; };
    $("#nickSave").onclick = async () => {
      const r = await api("/api/me", { method: "PUT", body: { nick: $("#nickIn").value } });
      if (r.ok) { me = r.data.user; toast("✓"); renderAuth(); if (view === "song") renderSong(); } else toast(errText(r.data.error));
    };
    $("#logoutBtn").onclick = async () => { await api("/api/auth/logout", { method: "POST" }); me = null; renderAuth(); render(); };
  }
  document.addEventListener("click", (e) => { const m = $("#meMenu"); if (m && !e.composedPath().some((x) => x.id === "authBox")) m.hidden = true; });

  // ---------- 單一歌曲頁 ----------
  let songId = "", songData = null, showLow = false, posting = false;
  function songById(id) { return songs.find((s) => s.id === id); }
  async function loadSongVibes() {
    const id = songId;
    const r = await api(`/api/vibes?video=${encodeURIComponent(id)}`);
    if (id !== songId) return;
    songData = r.ok ? r.data : { tags: [], vibes: [], used: 0, limit: 3, error: r.data.error };
    renderSong();
  }
  function renderSong() {
    const el = $("#viewSong");
    const s = songById(songId);
    if (!s) { el.innerHTML = `<p class="empty">${esc(T("songNotFound"))}</p>`; return; }
    const org = orgOf(s.org);
    const d = songData;
    const tags = (d?.tags || []);
    const shownTags = tags.filter((t) => !t.hidden || showLow);
    const lowN = tags.filter((t) => t.hidden).length;
    const vote = (t) => me ? "" : "disabled";
    const tagHTML = shownTags.map((t) => `
      <div class="vtag${t.hidden ? " low" : ""}" style="--p:${t.score}%">
        <div class="vtop"><b>${esc(tagLabel(t.labels, t.key))}</b><span class="pct">${t.score}%</span></div>
        <div class="vbar"><i></i></div>
        <div class="vbot"><small>${esc(T("vibesN", { n: t.n }))}</small>
          <span class="vbtns">
            <button class="tv${t.my === 1 ? " on" : ""}" data-tag="${esc(t.key)}" data-v="1" title="${esc(T("fits"))}">👍 ${t.up || ""}</button>
            <button class="tv${t.my === -1 ? " on" : ""}" data-tag="${esc(t.key)}" data-v="-1" title="${esc(T("notFits"))}">👎 ${t.down || ""}</button>
          </span></div>
      </div>`).join("");
    const used = d?.used || 0, limit = d?.limit || 3;
    let form;
    if (d?.error === "nodb") form = `<p class="note">${esc(errText("nodb"))}</p>`;
    else if (!me) form = loginEnabled ? `<div class="loginbox"><p>${esc(T("loginToShare"))}</p><a class="btn primary" href="${esc(loginURL())}">${esc(T("loginGoogle"))}</a></div>` : "";
    else if (me.banned) form = `<p class="note">${esc(errText("banned"))}</p>`;
    else form = `
      <form id="vibeForm" class="vibeform">
        <textarea id="vibeText" maxlength="100" rows="2" placeholder="${esc(T("sharePh"))}"></textarea>
        <div class="row vfrow"><small id="vibeCount">0/100</small><small>${esc(T("usedN", { n: used, max: limit }))}</small>
          <button class="btn primary" id="vibeBtn" ${used >= limit ? "disabled" : ""}>${esc(T("shareBtn"))}</button></div>
        <p class="verr" id="vibeErr" hidden></p>
      </form>`;
    const list = (d?.vibes || []).map((v) => `
      <article class="vibe${v.hidden ? " hid" : ""}" data-id="${v.id}">
        <div class="vhead"><span class="vav">${v.avatar ? `<img src="${esc(v.avatar)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}<b>${esc([...v.nick][0] || "?")}</b></span>
          <b class="vnick">${esc(v.nick)}</b><small>${esc(fmtAgo(new Date(v.created).toISOString()))}</small>
          <span class="vmatch" title="${esc(T("aiMatch", { n: v.match }))}">AI ${v.match}%</span></div>
        <p class="vtext">${esc(v.text)}</p>
        ${v.hidden ? `<p class="note">${esc(T("hiddenNotice"))}</p>` : ""}
        <div class="vfoot">
          <span class="tags">${v.tags.map((k) => `<span class="tag">${esc(tagLabel(d.labels?.[k], k))}</span>`).join("")}</span>
          <span class="vbtns">
            ${v.mine ? `<span class="vsum">👍 ${v.up}</span><button class="lnk" data-act="del">${esc(T("del"))}</button>`
              : `<button class="vv${v.my === 1 ? " on" : ""}" data-v="1">👍 ${v.up || ""}</button><button class="vv${v.my === -1 ? " on" : ""}" data-v="-1">👎</button>
                 <button class="lnk" data-act="report">⚑ ${esc(T("report"))}</button>`}
          </span></div>
      </article>`).join("");
    el.innerHTML = `
      <div class="mback"><a href="javascript:history.length>1?history.back():location.hash='#/'">${esc(T("goBack"))}</a></div>
      <section class="songhero" style="--c:${org?.color || "#8f7bff"}">
        <button class="shthumb" id="songPlay" aria-label="play"><img src="https://i.ytimg.com/vi/${esc(s.id)}/mqdefault.jpg" alt="" onerror="this.style.visibility='hidden'"><span>▶</span></button>
        <div class="shinfo">
          <span class="badge ${s.type}">${esc(T(s.type))}</span>
          <h2>${esc(s.t)}</h2>
          <a class="who" href="${memberLink(s.ch)}">${avatar(s.ch, 48) ? `<img src="${esc(avatar(s.ch, 48))}" alt="" onerror="this.remove()">` : ""}<span>${esc(chName(s.ch))}</span></a>
          <p class="meta2">${esc(fmtDate(s.pub))} · ${esc(T("viewsN", { n: fmtNum(s.v) }))}${s.a ? ` · <a class="orig" href="${artistLink(s.a)}">🎤 ${esc(T("origBy", { a: artistName(s) }))}</a>` : ""}</p>
          ${(s.mood || []).length ? `<div class="tags">${s.mood.map((m) => `<span class="tag">${esc(moodLabel(m))}</span>`).join("")}</div>` : ""}
          <div class="btns"><button class="btn primary" id="songPlay2">${esc(T("playSong"))}</button>
            <a class="btn" target="_blank" rel="noopener" href="https://www.youtube.com/watch?v=${esc(s.id)}">${esc(T("watchYT"))}</a></div>
        </div>
      </section>
      <section class="panel2">
        <div class="striphead"><h3>${esc(T("vibeTags"))}</h3><small class="muted">${esc(T("fitHelp"))}</small></div>
        ${!d ? `<div class="ailoading"><span class="eq"><i></i><i></i><i></i><i></i></span></div>` :
          tags.length ? `<div class="vtags">${tagHTML}</div>${lowN && !showLow ? `<button class="lnk" id="showLow">${esc(T("showLowTags", { n: lowN }))}</button>` : ""}` : `<p class="muted">${esc(T("noTags"))}</p>`}
      </section>
      <section class="panel2">
        <h3>${esc(T("shareTitle"))}</h3>
        ${d ? form : ""}
      </section>
      <section class="panel2">
        <h3>${esc(T("allVibes"))}</h3>
        ${d ? (list ? `<div class="vibes">${list}</div>` : `<p class="muted">${esc(T("noVibes"))}</p>`) : ""}
      </section>`;
    document.title = `${s.t} | ${T("title")}`;
    const play = () => { queue = [s]; playAt(0); };
    $("#songPlay").onclick = play; $("#songPlay2").onclick = play;
    $("#showLow")?.addEventListener("click", () => { showLow = true; renderSong(); });
    const ta = $("#vibeText");
    if (ta) {
      ta.oninput = () => { $("#vibeCount").textContent = `${[...ta.value].length}/100`; $("#vibeErr").hidden = true; };
      $("#vibeForm").onsubmit = async (e) => {
        e.preventDefault();
        if (posting) return;
        const text = ta.value.trim();
        if ([...text].length < 2) { $("#vibeErr").textContent = errText("length"); $("#vibeErr").hidden = false; return; }
        posting = true; $("#vibeBtn").disabled = true; $("#vibeBtn").textContent = T("analyzing");
        const r = await api("/api/vibes", { method: "POST", body: { video: songId, text, lang: S.lang } });
        posting = false;
        if (r.ok) { toast(T("posted")); vibeCounts[songId] = (vibeCounts[songId] || 0) + 1; loadSongVibes(); }
        else {
          $("#vibeBtn").disabled = false; $("#vibeBtn").textContent = T("shareBtn");
          $("#vibeErr").textContent = r.data.error === "rejected" && r.data.reason ? `${errText("rejected")}：${r.data.reason}` : errText(r.data.error);
          $("#vibeErr").hidden = false;
        }
      };
    }
  }
  // 歌曲頁的按鈕（標籤 👍👎、分享 👍👎、檢舉、刪除）
  $("#viewSong").addEventListener("click", async (e) => {
    const tv = e.target.closest(".tv"), vv = e.target.closest(".vv"), act = e.target.closest("[data-act]");
    if (!tv && !vv && !act) return;
    if (!me) { location.href = loginURL(); return; }
    if (tv) {
      const t = songData.tags.find((x) => x.key === tv.dataset.tag);
      const v = t.my === +tv.dataset.v ? 0 : +tv.dataset.v;
      const r = await api("/api/tags/vote", { method: "POST", body: { video: songId, tag: t.key, v } });
      if (!r.ok) return toast(errText(r.data.error));
      return loadSongVibes();
    }
    const id = +e.target.closest(".vibe").dataset.id;
    if (vv) {
      const v0 = songData.vibes.find((x) => x.id === id);
      const v = v0.my === +vv.dataset.v ? 0 : +vv.dataset.v;
      const r = await api(`/api/vibes/${id}/vote`, { method: "POST", body: { v } });
      if (!r.ok) return toast(errText(r.data.error));
      Object.assign(v0, { up: r.data.up, down: r.data.down, my: r.data.my });
      return renderSong();
    }
    if (act.dataset.act === "report" && confirm(T("reportConfirm"))) {
      await api(`/api/vibes/${id}/report`, { method: "POST" }); toast(T("reported"));
    }
    if (act.dataset.act === "del" && confirm(T("delConfirm"))) {
      const r = await api(`/api/vibes/${id}`, { method: "DELETE" });
      if (r.ok) { vibeCounts[songId] = Math.max(0, (vibeCounts[songId] || 1) - 1); loadSongVibes(); }
    }
  });

  // ---------- 管理頁 ----------
  let adminFilter = "reported";
  async function renderAdmin() {
    const el = $("#viewAdmin");
    if (!me?.admin) { el.innerHTML = `<p class="empty">403</p>`; return; }
    const r = await api(`/api/admin/vibes?filter=${adminFilter}`);
    const rows = (r.data.vibes || []).map((v) => {
      const s = songById(v.video);
      return `<article class="vibe" data-id="${v.id}">
        <div class="vhead"><b class="vnick">${esc(v.nick)}</b><small>${esc(v.email || "")}${v.banned ? " · BANNED" : ""}</small>
          <span class="vmatch">${esc(v.status)} · ⚑ ${v.reports}</span></div>
        <p class="vtext">${esc(v.text)}</p>
        <div class="vfoot"><a class="orig" href="#/song/${esc(v.video)}">${esc(s ? s.t : v.video)}</a>
          <span class="vbtns"><button class="btn" data-a="approve">${esc(T("approve"))}</button><button class="btn" data-a="remove">${esc(T("remove"))}</button><button class="btn" data-a="ban">${esc(T("ban"))}</button></span></div>
      </article>`;
    }).join("");
    el.innerHTML = `<section class="panel2"><div class="striphead"><h3>${esc(T("adminTitle"))}</h3><div class="chips" id="adminChips"></div></div>
      ${rows ? `<div class="vibes">${rows}</div>` : `<p class="muted">${esc(T("noItems"))}</p>`}</section>`;
    chips($("#adminChips"), [["reported", T("adminReported")], ["all", T("adminAll")]], adminFilter, (v) => { adminFilter = v; renderAdmin(); });
  }
  $("#viewAdmin").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-a]"); if (!b) return;
    if (b.dataset.a === "ban" && !confirm(T("banConfirm"))) return;
    const id = b.closest(".vibe").dataset.id;
    await api(`/api/admin/vibes/${id}`, { method: "POST", body: { action: b.dataset.a } });
    renderAdmin();
  });

  // ---------- 隱私權政策 ----------
  function renderPrivacy() {
    const zh = S.lang === "zh-TW";
    $("#viewPrivacy").innerHTML = `<section class="panel2 privacy">${zh ? `
      <h3>隱私權政策</h3>
      <p>本網站是粉絲自製的非官方網站。我們只蒐集提供功能所需的最少資料：</p>
      <ul><li><b>Google 登入</b>：你的 Google 帳號 ID、電子郵件、名稱和大頭貼。電子郵件只用來辨識管理員，不會公開或分享給他人；網站上只會顯示你的暱稱（可自行修改）和大頭貼。</li>
      <li><b>你分享的意境</b>：內容、評分與檢舉紀錄會儲存在資料庫中。分享內容會交給 Google Gemini AI 審核並產生標籤。</li>
      <li><b>瀏覽器儲存</b>：語言、音量、播放模式等設定只存在你自己的瀏覽器裡。</li></ul>
      <p>你可以隨時刪除自己的分享。若要刪除帳號資料，請聯絡網站管理員。影片透過 YouTube 嵌入播放，適用 YouTube 的隱私權政策。</p>` : `
      <h3>Privacy policy</h3>
      <p>This is an unofficial fan-made site. We only collect what's needed to run its features:</p>
      <ul><li><b>Google sign-in</b>: your Google account ID, email, name and profile picture. Your email is only used to identify admins and is never shown or shared; the site displays only your nickname (editable) and picture.</li>
      <li><b>Vibes you share</b>: the text, votes and reports are stored in our database. Shared text is sent to Google Gemini AI for moderation and tagging.</li>
      <li><b>Browser storage</b>: settings such as language, volume and playback mode stay in your own browser.</li></ul>
      <p>You can delete your vibes at any time. To delete your account data, contact the site admin. Videos are embedded from YouTube and subject to YouTube's privacy policy.</p>`}</section>`;
  }

  // 播放設定（會記住）
  const P = {
    loop: ["off", "all", "one"].includes(store.get("loop")) ? store.get("loop") : "off",
    shuffle: store.get("shuffle") === "1",
    vol: Number.isFinite(+store.get("vol")) && store.get("vol") !== null ? +store.get("vol") : 70,
    muted: store.get("muted") === "1",
  };
  const svg = (d, extra = "") => `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}${extra}</svg>`;
  const ICON = {
    repeat: (one) => svg(`<path d="M4 12v-3a3 3 0 0 1 3-3h13m-3-3 3 3-3 3"/><path d="M20 12v3a3 3 0 0 1-3 3H4m3 3-3-3 3-3"/>`,
      one ? `<path d="M11 11l1-1v4" stroke-width="2.2"/>` : ""),
    play: `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/></svg>`,
    pause: `<svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="6" y="4.5" width="4" height="15" rx="1.2"/><rect x="14" y="4.5" width="4" height="15" rx="1.2"/></svg>`,
    prev: `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="4" y="5" width="2.6" height="14" rx="1"/><path d="M20 5.9v12.2a1 1 0 0 1-1.55.83L9.6 12.83a1 1 0 0 1 0-1.66l8.85-6.1A1 1 0 0 1 20 5.9z"/></svg>`,
    next: `<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="17.4" y="5" width="2.6" height="14" rx="1"/><path d="M4 5.9v12.2a1 1 0 0 0 1.55.83l8.85-6.1a1 1 0 0 0 0-1.66L5.55 5.07A1 1 0 0 0 4 5.9z"/></svg>`,
    close: svg(`<path d="M6 6l12 12M18 6 6 18"/>`),
    down: svg(`<path d="M6 9l6 6 6-6"/>`),
    up: svg(`<path d="M6 15l6-6 6 6"/>`),
    shuffle: svg(`<path d="M18 4l3 3-3 3"/><path d="M18 20l3-3-3-3"/><path d="M3 7h3a5 5 0 0 1 5 5 5 5 0 0 0 5 5h5"/><path d="M21 7h-5a4.98 4.98 0 0 0-3 1m-4 8a4.98 4.98 0 0 1-3 1H3"/>`),
  };
  // 播放器大小：full（完整）、mini（直向手機：200×200 小影片）、bar（橫向/矮螢幕：收成一條並暫停）
  const mqShort = window.matchMedia("(min-width: 601px) and (max-width: 1100px), (min-width: 601px) and (max-height: 500px), (min-width: 601px) and (hover: none) and (pointer: coarse) and (max-width: 1400px)"); // 平板（含觸控大螢幕）
  const playerMode = () => {
    const m = store.get("mini");
    if (mqShort.matches) return m === "bar" ? "bar" : "full";
    return m === "1" ? "mini" : "full";
  };
  mqShort.addEventListener("change", () => renderPlayerCtrl());
  let playing = false;
  function renderPlayBtn() {
    const b = $("#pPlay");
    b.innerHTML = playing ? ICON.pause : ICON.play;
    b.title = T(playing ? "pause" : "play"); b.setAttribute("aria-label", b.title);
  }
  function togglePlay() {
    if (!ytPlayer?.getPlayerState) return;
    if (playing) ytPlayer.pauseVideo(); else ytPlayer.playVideo();
  }
  // 進度條
  let seeking = false;
  const fmtT = (t) => { t = Math.max(0, Math.floor(t || 0)); return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, "0")}`; };
  setInterval(() => {
    if (!ytPlayer?.getDuration || $("#player").hidden || seeking) return;
    const d = ytPlayer.getDuration() || 0, c = ytPlayer.getCurrentTime() || 0;
    $("#pCur").textContent = fmtT(c); $("#pDur").textContent = fmtT(d);
    const v = d ? Math.round((c / d) * 1000) : 0;
    $("#pSeek").value = v; $("#pSeek").style.setProperty("--p", v / 10 + "%");
  }, 500);
  let toastTimer;
  function playerToast(text) {
    const el = $("#pMode");
    el.textContent = text; el.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 1600);
  }
  let history_ = [];   // 隨機播放時記錄播過的順序，讓「上一首」能回去
  function renderPlayerCtrl() {
    const label = { off: "loopOff", all: "loopAll", one: "loopOne" }[P.loop];
    const lb = $("#pLoop");
    lb.innerHTML = ICON.repeat(P.loop === "one") + (P.loop === "one" ? `<span class="pbadge">1</span>` : "");
    lb.title = T(label); lb.setAttribute("aria-label", T(label));
    lb.classList.toggle("on", P.loop !== "off");
    lb.classList.toggle("dim", P.loop === "off");
    $("#pShuf").innerHTML = ICON.shuffle;
    $("#pPrev").innerHTML = ICON.prev; $("#pNext").innerHTML = ICON.next; $("#pClose").innerHTML = ICON.close;
    $("#pPrev").title = T("prev"); $("#pNext").title = T("next"); $("#pClose").title = T("close");
    renderPlayBtn();
    const mode = playerMode();
    $("#player").classList.toggle("mini", mode === "mini");
    $("#player").classList.toggle("collapsed", mode === "bar");
    $("#pMin").innerHTML = mode === "full" ? ICON.down : ICON.up;
    $("#pMin").title = T(mode === "full" ? "minimize" : "expand"); $("#pMin").setAttribute("aria-label", $("#pMin").title);
    $("#pShuf").classList.toggle("dim", !P.shuffle);
    const sb = $("#pShuf");
    sb.title = T(P.shuffle ? "shuffleOn" : "shuffleOff"); sb.classList.toggle("on", P.shuffle);
    const mb = $("#pMute");
    mb.textContent = P.muted || P.vol === 0 ? "🔇" : P.vol < 40 ? "🔉" : "🔊";
    mb.title = T(P.muted ? "unmute" : "mute");
    $("#pVol").value = P.muted ? 0 : P.vol;
    $("#pVol").title = T("volume");
    $("#pVol").style.setProperty("--p", (P.muted ? 0 : P.vol) + "%");
  }
  function applyVolume() {
    if (!ytPlayer?.setVolume) return;
    ytPlayer.setVolume(P.vol);
    if (P.muted || P.vol === 0) ytPlayer.mute(); else ytPlayer.unMute();
  }
  function nextIndex(step) {
    if (!queue.length) return -1;
    if (P.shuffle && step > 0) {
      if (queue.length === 1) return P.loop === "off" ? -1 : 0;
      let n; do { n = Math.floor(Math.random() * queue.length); } while (n === qi);
      return n;
    }
    if (P.shuffle && step < 0 && history_.length > 1) { history_.pop(); return history_.pop(); }
    let n = qi + step;
    if (n >= queue.length) n = P.loop === "all" ? 0 : -1;
    if (n < 0 && step < 0) n = P.loop === "all" ? queue.length - 1 : 0;
    return n;
  }
  function onEnded() {
    if (P.loop === "one") { ytPlayer.seekTo(0); ytPlayer.playVideo(); return; }
    const n = nextIndex(1);
    if (n >= 0) playAt(n);
  }

  async function playAt(i) {
    if (i < 0 || i >= queue.length) return;
    qi = i;
    history_.push(i); if (history_.length > 200) history_.shift();
    const s = queue[qi];
    $("#player").hidden = false;
    $("#pTitle").textContent = s.t;
    $("#pMember").textContent = chName(s.ch);
    $("#pMember").href = memberLink(s.ch);
    renderPlayerCtrl();
    document.querySelectorAll(".card.playing").forEach((c) => c.classList.remove("playing"));
    document.querySelectorAll(`.card[data-id="${CSS.escape(s.id)}"]`).forEach((c) => c.classList.add("playing"));
    await loadYT();
    if (!ytPlayer) {
      ytPlayer = new YT.Player("yt", {
        host: "https://www.youtube-nocookie.com",
        videoId: s.id,
        // controls: 0 → 隱藏 YouTube 自己的控制列（改用我們的按鈕和進度條）
        playerVars: { autoplay: 1, playsinline: 1, rel: 0, controls: 0, disablekb: 1, iv_load_policy: 3, cc_load_policy: 0 },
        events: {
          onReady: applyVolume,
          onStateChange: (e) => {
            playing = e.data === YT.PlayerState.PLAYING || e.data === YT.PlayerState.BUFFERING;
            if (playing && playerMode() === "bar") { store.set("mini", "0"); renderPlayerCtrl(); } // 收起狀態下開始播放 → 自動展開
            renderPlayBtn();
            if (e.data === YT.PlayerState.ENDED) onEnded();
          },
          onError: () => setTimeout(() => { const n = nextIndex(1); if (n >= 0 && n !== qi) playAt(n); }, 800),
        },
      });
    } else { ytPlayer.loadVideoById(s.id); applyVolume(); }
  }

  // ---------- 路由（#/、#/members、#/member/頻道ID） ----------
  function route() {
    const h = location.hash.replace(/^#/, "") || "/";
    const [path, qs] = h.split("?");
    if (path.startsWith("/song/")) { view = "song"; const id = decodeURIComponent(path.slice(6)); if (id !== songId) { songId = id; songData = null; showLow = false; loadSongVibes(); } }
    else if (path.startsWith("/admin")) view = "admin";
    else if (path.startsWith("/privacy")) view = "privacy";
    else if (path.startsWith("/artist/")) {
      S.artist = decodeURIComponent(path.slice(8)); S.org = "all"; S.member = ""; S.q = ""; $("#q").value = "";
      history.replaceState(null, "", location.search + "#/");
      view = "songs";
    }
    else if (path.startsWith("/member/")) { view = "member"; memberId = decodeURIComponent(path.slice(8)); M.type = "all"; }
    else if (path.startsWith("/ai")) {
      view = "ai";
      const p = new URLSearchParams(qs || "");
      if (p.get("org")) A.org = p.get("org");
      if (p.get("q") && p.get("q") !== A.q && !A.busy) { A.q = p.get("q"); setTimeout(() => runAI(A.q), 0); }
    }
    else if (path.startsWith("/members")) {
      view = "members";
      const o = new URLSearchParams(qs || "").get("org");
      if (o) M.org = o;
    } else view = "songs";
    $("#viewSongs").hidden = view !== "songs";
    $("#viewMembers").hidden = view !== "members";
    $("#viewMember").hidden = view !== "member";
    $("#viewAI").hidden = view !== "ai";
    $("#viewSong").hidden = view !== "song";
    $("#viewAdmin").hidden = view !== "admin";
    $("#viewPrivacy").hidden = view !== "privacy";
    if (view !== "songs") setBar(false);
    document.querySelectorAll("[data-nav]").forEach((a) =>
      a.classList.toggle("on", a.dataset.nav === (view === "member" ? "members" : view === "song" ? "songs" : view)));
    render();
    window.scrollTo(0, 0);
  }
  function render() {
    document.title = T("title");
    if (view === "songs") updateSongs(false);
    else if (view === "members") renderMembers();
    else if (view === "ai") { renderAIForm(); renderAIResult(); }
    else if (view === "song") renderSong();
    else if (view === "admin") renderAdmin();
    else if (view === "privacy") renderPrivacy();
    else renderMember();
  }

  // ---------- 事件 ----------
  $("#lang").onchange = (e) => { S.lang = e.target.value; store.set("lang", S.lang); applyText(); renderPlayerCtrl(); renderAuth(); syncURL(); render(); };
  let qTimer, mqTimer;
  $("#q").oninput = (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = e.target.value; updateSongs(); }, 200); };
  $("#mq").oninput = (e) => { clearTimeout(mqTimer); mqTimer = setTimeout(() => { M.q = e.target.value; renderMembers(); }, 200); };
  $("#mSort").onchange = (e) => { M.sort = e.target.value; renderMembers(); };
  $("#mGrad").onchange = (e) => { M.grad = e.target.checked; renderMembers(); };
  $("#artist").onchange = (e) => { S.artist = e.target.value; updateSongs(); };
  $("#sort").onchange = (e) => { S.sort = e.target.value; updateSongs(); };
  $("#period").onchange = (e) => { S.period = e.target.value; updateSongs(); };
  $("#loadMore").onclick = () => { shown += PAGE; renderSongGrid(); };
  $("#stripPrev").onclick = () => $("#stripRow").scrollBy({ left: -$("#stripRow").clientWidth * 0.8, behavior: "smooth" });
  $("#stripNext").onclick = () => $("#stripRow").scrollBy({ left: $("#stripRow").clientWidth * 0.8, behavior: "smooth" });
  bindCards($("#grid"), () => list);
  $("#viewMember").addEventListener("click", (e) => {
    const inTop = e.target.closest("#topGrid");
    if (!e.target.closest(".card") || e.target.closest("a")) return;
    const c = e.target.closest(".card");
    queue = (inTop ? [...(byCh[memberId] || [])].sort((a, b) => b.v - a.v) : memberSongs).filter((s) => !s.demo);
    playAt(queue.findIndex((s) => s.id === c.dataset.id));
  });
  $("#playAll").onclick = () => { queue = list.filter((s) => !s.demo); playAt(0); };
  $("#pNext").onclick = () => { const n = nextIndex(1); if (n >= 0) playAt(n); };
  $("#pPrev").onclick = () => {
    // 播超過 3 秒按「上一首」→ 從頭播；否則回到上一首
    if (ytPlayer?.getCurrentTime && ytPlayer.getCurrentTime() > 3) return ytPlayer.seekTo(0);
    const n = nextIndex(-1); if (n >= 0) playAt(n);
  };
  $("#pPlay").onclick = togglePlay;
  $("#pTitle").onclick = () => { if (queue[qi]) location.hash = "#/song/" + queue[qi].id; };
  // ---------- 手機版：往下滑後出現的精簡搜尋列 ----------
  const mqMobile = window.matchMedia("(max-width: 1100px), (max-height: 500px), (hover: none) and (pointer: coarse) and (max-width: 1400px)");
  function setPanel(open) {
    const panel = $("#fPanel"), body = $("#fBody");
    if (open) { panel.appendChild(body); panel.hidden = false; }
    else { $("#fHome").appendChild(body); panel.hidden = true; $("#mpPanel").hidden = true; }
    $("#fToggle").classList.toggle("on", open);
  }
  function setBar(show) {
    const bar = $("#stickyBar");
    if (bar.classList.contains("show") === show) return;
    bar.classList.toggle("show", show);
    bar.setAttribute("aria-hidden", show ? "false" : "true");
    if (!show) setPanel(false);
  }
  new IntersectionObserver(([e]) => {
    setBar(mqMobile.matches && view === "songs" && !e.isIntersecting && e.boundingClientRect.top < 0);
  }).observe($("#songControls"));
  mqMobile.addEventListener("change", () => { if (!mqMobile.matches) setBar(false); });
  $("#fToggle").onclick = (e) => { e.stopPropagation(); setPanel($("#fPanel").hidden); };
  document.addEventListener("click", (e) => {
    const inside = (id) => e.composedPath().some((el) => el.id === id); // 點擊當下的路徑（元素之後被重繪也不影響）
    if (!$("#fPanel").hidden && !inside("stickyBar")) setPanel(false);
  });
  $("#q2").oninput = (e) => { $("#q").value = e.target.value; $("#q").dispatchEvent(new Event("input")); };
  $("#q").addEventListener("input", (e) => { if ($("#q2") !== document.activeElement) $("#q2").value = e.target.value; });
  $("#pMin").onclick = () => {
    if (mqShort.matches) {
      const toBar = playerMode() !== "bar";
      store.set("mini", toBar ? "bar" : "0");
      if (toBar && playing) ytPlayer?.pauseVideo(); // 收起時暫停（YouTube 規定播放中的影片至少要 200×200）
    } else store.set("mini", store.get("mini") === "1" ? "0" : "1");
    renderPlayerCtrl();
  };
  $("#pSeek").addEventListener("input", (e) => {
    seeking = true;
    const d = ytPlayer?.getDuration?.() || 0;
    $("#pCur").textContent = fmtT((e.target.value / 1000) * d);
    e.target.style.setProperty("--p", e.target.value / 10 + "%");
  });
  $("#pSeek").addEventListener("change", (e) => {
    const d = ytPlayer?.getDuration?.() || 0;
    if (d) ytPlayer.seekTo((e.target.value / 1000) * d, true);
    seeking = false;
  });
  // 空白鍵：播放／暫停（在輸入框裡打字時不觸發）
  document.addEventListener("keydown", (e) => {
    if (e.code !== "Space" || $("#player").hidden) return;
    if (e.target.closest("input, textarea, select, button, [contenteditable]")) return;
    e.preventDefault(); togglePlay();
  });
  $("#pLoop").onclick = () => {
    P.loop = { off: "all", all: "one", one: "off" }[P.loop]; store.set("loop", P.loop); renderPlayerCtrl();
    playerToast(T({ off: "loopOff", all: "loopAll", one: "loopOne" }[P.loop]));
  };
  $("#pShuf").onclick = () => { P.shuffle = !P.shuffle; store.set("shuffle", P.shuffle ? "1" : "0"); renderPlayerCtrl(); playerToast(T(P.shuffle ? "shuffleOn" : "shuffleOff")); };
  $("#pMute").onclick = () => {
    if (P.vol === 0) P.vol = 50;
    P.muted = !P.muted; store.set("muted", P.muted ? "1" : "0"); applyVolume(); renderPlayerCtrl();
  };
  $("#pVol").oninput = (e) => {
    P.vol = +e.target.value; P.muted = P.vol === 0;
    store.set("vol", P.vol); store.set("muted", P.muted ? "1" : "0"); applyVolume(); renderPlayerCtrl();
  };
  $("#pClose").onclick = () => {
    ytPlayer?.stopVideo(); $("#player").hidden = true; qi = -1; playing = false;
    document.querySelectorAll(".card.playing").forEach((c) => c.classList.remove("playing"));
  };
  window.addEventListener("hashchange", route);

  // ---------- 從其他事務所分出來的分類（例如 HOLOSTARS）----------
  // 抓歌程式也會做同樣的事；這裡讓網站在資料還沒更新前就能立刻正確顯示
  const SPLITS = [{
    key: "holostars", from: "hololive", match: /HOLOSTARS|ホロスターズ/i, color: "#f0a83c",
    name: { "zh-TW": "HOLOSTARS", ja: "ホロスターズ", en: "HOLOSTARS", ko: "홀로스타즈" },
  }];
  function applySplits() {
    for (const sp of SPLITS) {
      if (!meta.orgs.some((o) => o.key === sp.key)) {
        const i = meta.orgs.findIndex((o) => o.key === sp.from);
        if (i < 0) continue;
        meta.orgs.splice(i + 1, 0, { key: sp.key, color: sp.color, name: sp.name });
      }
      for (const c of Object.values(channels))
        if (c.org === sp.from && (sp.match.test(c.group || "") || sp.match.test(c.name))) c.org = sp.key;
    }
    for (const s of songs) if (channels[s.ch]?.org) s.org = channels[s.ch].org;
  }

  // ---------- 載入資料 ----------
  const getJSON = (u, fb) => fetch(u).then((r) => (r.ok ? r.json() : fb)).catch(() => fb);
  Promise.all([
    getJSON("data/songs.json", []),
    getJSON("data/channels.json", {}),
    getJSON("data/meta.json", { orgs: [] }),
    getJSON("data/members.json", {}),
  ]).then(([s, c, m, x]) => {
    songs = s; channels = c; meta = m; extra = x || {};
    applySplits();
    buildIndex();
    $("#demoBanner").hidden = !songs.some((v) => v.demo);
    $("#q").value = S.q; $("#q2").value = S.q;
    applyText();
    renderPlayerCtrl();
    route();
    loadMe().then(() => { if (view === "song" || view === "admin") render(); });
    loadCounts();
  });
})();
