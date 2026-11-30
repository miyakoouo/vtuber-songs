(() => {
  const $ = (s) => document.querySelector(s);
  const PAGE = 60;
  const LANGS = ["zh-TW", "ja", "en", "ko"];
  const store = {
    get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
    set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  };

  let songs = [], channels = {}, meta = { orgs: [] };
  let list = [], shown = PAGE, queue = [], qi = -1, ytPlayer = null, ytReady = null;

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
    q: params.get("q") || "",
  };
  const syncURL = () => {
    const p = new URLSearchParams();
    const defs = { org: "all", type: "all", member: "", sort: "newest", period: "any", mood: "", q: "" };
    for (const [k, d] of Object.entries(defs)) if (S[k] !== d) p.set(k, S[k]);
    p.set("lang", S.lang);
    history.replaceState(null, "", "?" + p.toString());
  };

  // ---------- 文字 ----------
  const T = (k, vars = {}) =>
    (I18N[S.lang][k] ?? I18N.en[k] ?? k).replace(/\{(\w+)\}/g, (_, v) => vars[v] ?? "");
  const locale = () => ({ "zh-TW": "zh-TW", ja: "ja-JP", en: "en-US", ko: "ko-KR" })[S.lang];
  const fmtNum = (n) => new Intl.NumberFormat(locale(), { notation: "compact" }).format(n);
  const fmtDate = (d) => new Date(d).toLocaleDateString(locale(), { year: "numeric", month: "short", day: "numeric" });
  const fmtDur = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  const chName = (id) => {
    const c = channels[id];
    if (!c) return "";
    return S.lang === "ja" ? c.name : c.en || c.name;
  };
  const orgOf = (key) => meta.orgs.find((o) => o.key === key);
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  function applyText() {
    document.documentElement.lang = S.lang;
    document.querySelectorAll("[data-i18n]").forEach((el) => (el.textContent = T(el.dataset.i18n)));
    document.title = T("title");
    $("#q").placeholder = T("search");
    $("#lang").value = S.lang;
    fillSelect($("#sort"), [["newest", T("newest")], ["oldest", T("oldest")], ["views", T("views")]], S.sort);
    fillSelect($("#period"), [["any", T("any")], ["d7", T("d7")], ["d30", T("d30")], ["y1", T("y1")]], S.period);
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
    el.onclick = (e) => {
      const b = e.target.closest(".chip");
      if (b) onPick(b.dataset.v);
    };
  }

  function renderControls() {
    chips($("#orgChips"),
      [["all", T("all")], ...meta.orgs.map((o) => [o.key, o.name[S.lang] || o.name.en, o.color])],
      S.org, (v) => { S.org = v; S.member = ""; update(); });
    chips($("#typeChips"),
      [["all", T("all")], ["cover", T("cover")], ["original", T("original")]],
      S.type, (v) => { S.type = v; update(); });

    // 成員選單：只列出目前事務所、而且有歌的成員
    const counts = {};
    for (const s of songs) if (S.org === "all" || s.org === S.org) counts[s.ch] = (counts[s.ch] || 0) + 1;
    const members = Object.keys(counts)
      .map((id) => [id, `${chName(id) || id} (${counts[id]})`])
      .sort((a, b) => a[1].localeCompare(b[1], locale()));
    fillSelect($("#member"), [["", T("allMembers")], ...members], S.member);

    const moods = [...new Set(songs.flatMap((s) => s.mood || []))];
    $("#moodRow").hidden = !moods.length;
    if (moods.length)
      chips($("#moodChips"), [["", T("all")], ...moods.map((m) => [m, m])], S.mood, (v) => { S.mood = v; update(); });
  }

  // ---------- 篩選 ----------
  function filter() {
    const q = S.q.trim().toLowerCase();
    const days = { d7: 7, d30: 30, y1: 365 }[S.period];
    const since = days ? Date.now() - days * 864e5 : 0;
    list = songs.filter((s) =>
      (S.org === "all" || s.org === S.org) &&
      (S.type === "all" || s.type === S.type) &&
      (!S.member || s.ch === S.member) &&
      (!S.mood || (s.mood || []).includes(S.mood)) &&
      (!since || new Date(s.pub).getTime() >= since) &&
      (!q || s.t.toLowerCase().includes(q) || chName(s.ch).toLowerCase().includes(q) ||
        (channels[s.ch]?.name || "").toLowerCase().includes(q)));
    const by = {
      newest: (a, b) => (a.pub < b.pub ? 1 : -1),
      oldest: (a, b) => (a.pub > b.pub ? 1 : -1),
      views: (a, b) => b.v - a.v,
    }[S.sort];
    list.sort(by);
  }

  // ---------- 卡片 ----------
  function card(s) {
    const org = orgOf(s.org);
    const ch = channels[s.ch] || {};
    const thumb = s.demo
      ? `<div class="ph">♪</div>`
      : `<img loading="lazy" src="https://i.ytimg.com/vi/${s.id}/mqdefault.jpg" alt="">`;
    return `<article class="card${queue[qi]?.id === s.id ? " playing" : ""}" data-id="${esc(s.id)}" style="--org:${org?.color || "#777"}">
      <div class="thumb">${thumb}
        <span class="badge ${s.type}">${esc(T(s.type))}</span>
        <span class="dur">${fmtDur(s.dur)}</span>
      </div>
      <div class="body">
        <div class="title" title="${esc(s.t)}">${esc(s.t)}</div>
        <div class="meta">
          <span class="who">${ch.photo ? `<img src="${esc(ch.photo)}" alt="" loading="lazy">` : `<i class="dot" style="background:${org?.color}"></i>`}<span>${esc(chName(s.ch))}</span></span>
          <span>${fmtDate(s.pub)}</span>
        </div>
        <div class="meta"><span>${esc(T("viewsN", { n: fmtNum(s.v) }))}</span></div>
        ${(s.mood || []).length ? `<div class="tags">${s.mood.map((m) => `<span class="tag">${esc(m)}</span>`).join("")}</div>` : ""}
      </div>
    </article>`;
  }

  function renderGrid() {
    $("#grid").innerHTML = list.slice(0, shown).map(card).join("");
    $("#count").textContent = T("results", { n: list.length.toLocaleString(locale()) });
    $("#empty").hidden = list.length > 0;
    $("#loadMore").hidden = shown >= list.length;
    const real = list.filter((s) => !s.demo).slice(0, 50);
    const yt = $("#openYT");
    if (real.length) {
      yt.href = "https://www.youtube.com/watch_videos?video_ids=" + real.map((s) => s.id).join(",");
      yt.removeAttribute("aria-disabled");
    } else {
      yt.removeAttribute("href");
      yt.setAttribute("aria-disabled", "true");
    }
    $("#playAll").disabled = !real.length;
  }

  function update(resetPage = true) {
    if (resetPage) shown = PAGE;
    syncURL();
    renderControls();
    filter();
    renderGrid();
  }

  // ---------- 播放器（YouTube IFrame API，播完自動下一首） ----------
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

  async function playAt(i) {
    if (i < 0 || i >= queue.length) return;
    qi = i;
    const s = queue[qi];
    $("#player").hidden = false;
    $("#pTitle").textContent = s.t;
    $("#pMember").textContent = chName(s.ch);
    document.querySelectorAll(".card.playing").forEach((c) => c.classList.remove("playing"));
    document.querySelector(`.card[data-id="${CSS.escape(s.id)}"]`)?.classList.add("playing");
    await loadYT();
    if (!ytPlayer) {
      ytPlayer = new YT.Player("yt", {
        host: "https://www.youtube-nocookie.com",
        videoId: s.id,
        playerVars: { autoplay: 1, playsinline: 1, rel: 0 },
        events: {
          onStateChange: (e) => { if (e.data === YT.PlayerState.ENDED) playAt(qi + 1); },
          onError: () => setTimeout(() => playAt(qi + 1), 800), // 不能嵌入的影片就跳過
        },
      });
    } else ytPlayer.loadVideoById(s.id);
  }

  // ---------- 事件 ----------
  $("#lang").onchange = (e) => { S.lang = e.target.value; store.set("lang", S.lang); applyText(); update(false); };
  let qTimer;
  $("#q").oninput = (e) => { clearTimeout(qTimer); qTimer = setTimeout(() => { S.q = e.target.value; update(); }, 200); };
  $("#member").onchange = (e) => { S.member = e.target.value; update(); };
  $("#sort").onchange = (e) => { S.sort = e.target.value; update(); };
  $("#period").onchange = (e) => { S.period = e.target.value; update(); };
  $("#loadMore").onclick = () => { shown += PAGE; renderGrid(); };
  $("#grid").onclick = (e) => {
    const c = e.target.closest(".card");
    if (!c) return;
    const idx = list.findIndex((s) => s.id === c.dataset.id);
    if (list[idx]?.demo) return $("#demoBanner").animate([{ transform: "translateX(-6px)" }, { transform: "translateX(6px)" }, { transform: "none" }], 250);
    queue = list.filter((s) => !s.demo);
    playAt(queue.findIndex((s) => s.id === c.dataset.id));
  };
  $("#playAll").onclick = () => { queue = list.filter((s) => !s.demo); playAt(0); };
  $("#pNext").onclick = () => playAt(qi + 1);
  $("#pPrev").onclick = () => playAt(qi - 1);
  $("#pClose").onclick = () => { ytPlayer?.stopVideo(); $("#player").hidden = true; qi = -1; renderGrid(); };

  // ---------- 載入資料 ----------
  Promise.all([
    fetch("data/songs.json").then((r) => r.json()),
    fetch("data/channels.json").then((r) => r.json()),
    fetch("data/meta.json").then((r) => r.json()),
  ]).then(([s, c, m]) => {
    songs = s; channels = c; meta = m;
    $("#demoBanner").hidden = !songs.some((x) => x.demo);
    $("#q").value = S.q;
    applyText();
    update(false);
  }).catch((e) => {
    console.error(e);
    $("#empty").hidden = false;
  });
})();
