/* Folio — loads data/news.json and filters it in the browser. */
(() => {
  const PAGE = 18;
  const $ = (id) => document.getElementById(id);
  const root = document.documentElement;
  const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
  const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };

  const prefs = load("folio.prefs", {});
  const state = {
    cat: prefs.cat || "all",
    region: prefs.region || "",
    gcat: prefs.gcat || "",     // section chosen inside the Guardian tab
    source: prefs.source || "",
    range: prefs.range || "0",
    mute: prefs.mute || "",
    q: "",
    shown: PAGE,
  };
  let saved = load("folio.saved", []);          // full story objects, newest first
  let all = [], labels = {}, regionOrder = [], current = [], rates = null;

  const TITLES = { all: "The world, filtered.", sport: "Sport.", culture: "Culture.", legal: "Legal.", forex: "Forex.", guardian: "The Guardian, in full.", saved: "Saved for later." };
  const ICON = {
    bookmark: '<svg viewBox="0 0 24 24"><path d="M6 3.5h12v17l-6-4.5-6 4.5z"/></svg>',
    out: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/></svg>',
    share: '<svg viewBox="0 0 24 24"><path d="M12 3v12M7 8l5-5 5 5M5 13v6a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6"/></svg>',
    close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  };

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");
  const isSaved = (s) => saved.some((x) => x.link === s.link);

  function ago(iso) {
    if (!iso) return "";
    const m = Math.round((Date.now() - new Date(iso)) / 60000);
    if (m < 1) return "Just now";
    if (m < 60) return `${m}m ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    const d = Math.round(h / 24);
    return d === 1 ? "Yesterday" : `${d}d ago`;
  }
  const meta = (s) =>
    `<div class="meta"><b>${esc(s.publisher || s.source)}</b>${s.region ? " · " + esc(s.region) : ""}${s.published ? " · " + ago(s.published) : ""}${s.also && s.also.length ? ` · <span class="more">+${s.also.length} source${s.also.length > 1 ? "s" : ""}</span>` : ""}</div>`;
  const catLabel = (s) => `<span class="cat" data-cat="${esc(s.category)}">${esc(labels[s.category] || s.category)}</span>`;

  function persist() {
    save("folio.prefs", { cat: state.cat, gcat: state.gcat, region: state.region, source: state.source, range: state.range, mute: state.mute });
  }

  let toastTimer;
  function toast(msg) {
    const t = $("toast"); t.textContent = msg; t.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove("show"), 1800);
  }

  // ---------- filtering ----------
  function filtered() {
    const q = state.q.trim().toLowerCase();
    const muted = state.mute.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
    const cutoff = +state.range ? Date.now() - +state.range * 3600e3 : 0;
    const pool = state.cat === "saved" ? saved : all;
    return pool.filter((s) => {
      if (state.cat === "guardian") { if (!s.body || (state.gcat && s.category !== state.gcat)) return false; }
      else if (state.cat !== "all" && state.cat !== "saved" && s.category !== state.cat) return false;
      if (state.region && state.cat !== "guardian" && s.region !== state.region) return false;
      if (state.source && s.source !== state.source) return false;
      if (cutoff && (!s.published || new Date(s.published) < cutoff)) return false;
      const hay = `${s.title} ${s.summary} ${s.source} ${s.publisher || ""}`.toLowerCase();
      if (q && !hay.includes(q)) return false;
      if (muted.some((w) => hay.includes(w))) return false;
      return true;
    });
  }

  // ---------- rendering ----------
  function moveThumb() {
    const tabs = $("tabs"), btn = tabs.querySelector(`[data-cat="${state.cat}"]`), thumb = tabs.querySelector(".thumb");
    tabs.querySelectorAll("button").forEach((b) => b.setAttribute("aria-selected", b === btn));
    $("savedBtn").classList.toggle("on", state.cat === "saved");
    if (!btn) return;
    thumb.style.width = btn.offsetWidth + "px";
    thumb.style.transform = `translateX(${btn.offsetLeft}px)`;
  }

  function renderChips() {
    if (state.cat === "guardian") {             // sections instead of continents
      const pool = all.filter((s) => s.body);
      const cats = Object.keys(labels).filter((c) => pool.some((s) => s.category === c));
      const chip = (c, label) => `<button class="chip" data-gcat="${esc(c)}" aria-pressed="${state.gcat === c}">${esc(label)}<small>${pool.filter((s) => !c || s.category === c).length}</small></button>`;
      $("regions").innerHTML = chip("", "All") + cats.map((c) => chip(c, labels[c])).join("");
      return;
    }
    const pool = state.cat === "saved" ? saved
      : all.filter((s) => state.cat === "all" || (state.cat === "guardian" ? s.body : s.category === state.cat));
    const count = (r) => pool.filter((s) => !r || s.region === r).length;
    const chip = (r, label) =>
      `<button class="chip" data-region="${esc(r)}" aria-pressed="${state.region === r}">${esc(label)}<small>${count(r)}</small></button>`;
    const shown = regionOrder.filter((r) => count(r) > 0 || state.region === r);
    $("regions").innerHTML = shown.length > 1 ? chip("", "Worldwide") + shown.map((r) => chip(r, r)).join("") : "";
  }

  function cardHTML(s, i) {
    const img = s.image
      ? `<div class="img"><img src="${esc(s.image)}" alt="" loading="lazy" referrerpolicy="no-referrer" onerror="this.closest('.card').classList.add('text-only');this.parentNode.remove()"></div>`
      : "";
    return `<article class="card${s.image ? "" : " text-only"}" data-cat="${esc(s.category)}" data-link="${esc(s.link)}" style="--i:${i % PAGE}" tabindex="0">
      <button class="save${isSaved(s) ? " on" : ""}" data-save aria-label="Save story">${ICON.bookmark}</button>
      ${img}
      <div class="body">${catLabel(s)}${s.body ? '<span class="full">Full article</span>' : ""}<h3>${esc(s.title)}</h3>${s.summary ? `<p>${esc(s.summary)}</p>` : ""}${meta(s)}</div>
    </article>`;
  }

  function render(full = true) {
    current = filtered();
    const browsing = !state.q && state.cat !== "saved";
    // top story: among the newest stories with a photo, prefer the one most outlets are covering
    const pick = current.filter((s) => s.image).slice(0, 12);
    const hero = browsing && pick.length
      ? pick.reduce((a, b) => ((b.also || []).length > (a.also || []).length ? b : a))
      : null;
    const rest = current.filter((s) => s !== hero);

    $("headline").textContent = state.q ? `“${state.q}”`
      : state.cat === "guardian" && state.gcat ? `The Guardian: ${labels[state.gcat] || state.gcat}.`
      : TITLES[state.cat] || TITLES.all;
    $("status").textContent = current.length ? "" :
      state.cat === "saved" ? "Nothing saved yet. Tap the bookmark on any story." :
      all.length ? "No stories match. Try another filter." : "The first edition is on its way. Check back soon.";

    if (full) {
      const h = $("hero");
      h.hidden = !hero;
      if (hero) {
        h.className = "hero has-img";
        h.dataset.link = hero.link; h.dataset.cat = hero.category;
        h.innerHTML = `<img src="${esc(hero.image)}" alt="" referrerpolicy="no-referrer" onerror="const h=this.closest('.hero');h.classList.remove('has-img');h.querySelector('.veil')?.remove();this.remove()">
          <div class="veil"></div>
          <div class="body">${catLabel(hero)}<h2>${esc(hero.title)}</h2>${hero.summary ? `<p>${esc(hero.summary)}</p>` : ""}${meta(hero)}</div>`;
      }
      const fx = state.cat === "all" && browsing ? current.filter((s) => s.category === "forex").slice(0, 10) : [];
      $("fxRail").hidden = fx.length < 3;
      $("fxTrack").innerHTML = fx.map((s) =>
        `<article class="fx" data-link="${esc(s.link)}" tabindex="0">${catLabel(s)}<h3>${esc(s.title)}</h3>${meta(s)}</article>`).join("");
      const showRates = rates && rates.pairs.length && browsing && !state.region && (state.cat === "all" || state.cat === "forex");
      $("markets").hidden = !showRates;
      if (showRates) renderRates();
      $("syncbar").hidden = !(state.cat === "saved" && saved.length);
      $("gridTitle").textContent = state.cat === "saved" ? "Your list" : state.q ? "Results" : state.cat === "guardian" ? "Read in Folio" : "Latest";
      $("gridHead").hidden = !rest.length;
      renderChips();
      moveThumb();
      const active = (state.source ? 1 : 0) + (+state.range ? 1 : 0) + (state.mute.trim() ? 1 : 0);
      $("filterBadge").hidden = !active;
    }
    $("count").textContent = rest.length ? `${rest.length} ${rest.length === 1 ? "story" : "stories"}` : "";
    $("grid").innerHTML = rest.slice(0, state.shown).map(cardHTML).join("");
  }

  // ---------- markets ----------
  function spark(hist, up) {
    const w = 96, h = 32, min = Math.min(...hist), max = Math.max(...hist), span = max - min || 1;
    const pts = hist.map((v, i) => `${(i / (hist.length - 1)) * w},${h - 3 - ((v - min) / span) * (h - 6)}`).join(" ");
    return `<svg class="spark ${up ? "up" : "down"}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts}"/></svg>`;
  }
  function renderRates() {
    const d = new Date(rates.date + "T12:00:00Z");
    $("ratesNote").textContent = `ECB reference rates · ${d.toLocaleDateString(undefined, { day: "numeric", month: "short" })}`;
    $("rates").innerHTML = rates.pairs.map((p) => {
      const up = p.change >= 0;
      return `<div class="rate">
        <div class="rate-top"><span class="pair">${esc(p.pair)}</span><span class="chg ${up ? "up" : "down"}">${up ? "+" : ""}${p.change.toFixed(2)}%</span></div>
        <div class="rate-num">${Number(p.rate).toFixed(p.rate < 20 ? 4 : 2)}</div>
        ${spark(p.history, up)}
      </div>`;
    }).join("");
  }

  // ---------- sync saved stories between devices ----------
  const b64 = { enc: (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
                dec: (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0)) };
  const slim = (s) => ({ title: s.title, link: s.link, source: s.source, publisher: s.publisher || "", category: s.category,
                         region: s.region, published: s.published, image: s.image || null, summary: (s.summary || "").slice(0, 160) });
  async function packSaved() {
    const raw = new TextEncoder().encode(JSON.stringify(saved.map(slim)));
    if (!window.CompressionStream) return "j" + b64.enc(raw);
    const buf = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
    return "z" + b64.enc(new Uint8Array(buf));
  }
  async function unpackSaved(code) {
    let bytes = b64.dec(code.slice(1));
    if (code[0] === "z") bytes = new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"))).arrayBuffer());
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  $("syncBtn").addEventListener("click", async () => {
    const url = `${location.origin}${location.pathname}#sync=${await packSaved()}`;
    if (navigator.share && matchMedia("(hover: none)").matches) {
      navigator.share({ title: "My saved stories on Folio", url }).catch(() => {});
    } else {
      try { await navigator.clipboard.writeText(url); toast("Sync link copied"); }
      catch { prompt("Copy this link:", url); }
    }
  });
  async function importFromHash() {
    const m = location.hash.match(/^#sync=([jz][\w-]+)$/);
    if (!m) return;
    history.replaceState(null, "", location.pathname + location.search);
    try {
      const incoming = await unpackSaved(m[1]);
      const have = new Set(saved.map((s) => s.link));
      const added = incoming.filter((s) => s && s.link && /^https?:/.test(s.link) && !have.has(s.link));
      saved = [...added, ...saved].slice(0, 200);
      save("folio.saved", saved);
      state.cat = "saved"; persist(); render();
      toast(added.length ? `Added ${added.length} saved ${added.length === 1 ? "story" : "stories"}` : "Already up to date");
    } catch { toast("That sync link didn't work"); }
  }

  // ---------- story sheet ----------
  const find = (link) => current.find((s) => s.link === link) || all.find((s) => s.link === link) || saved.find((s) => s.link === link);

  function openStory(link) {
    const s = find(link); if (!s) return;
    const d = $("story");
    d.innerHTML = `
      <button class="icon-btn floating${s.image ? "" : " plain"}" data-close aria-label="Close">${ICON.close}</button>
      ${s.image ? `<img class="cover" src="${esc(s.image)}" alt="" referrerpolicy="no-referrer" onerror="this.remove()">` : ""}
      <div class="content">
        ${catLabel(s)}
        <h2>${esc(s.title)}</h2>
        ${s.body
          ? `<div class="byline-row">${s.byline ? `By ${esc(s.byline)} · ` : ""}From ${esc(s.body_from || s.source)}</div>
             <div class="article">${s.body}</div>
             <p class="credit">Article by ${esc(s.body_from || s.source)}, supplied by the Guardian Open Platform. <a href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">Read it on theguardian.com</a>.</p>`
          : s.summary ? `<div class="excerpt">${s.summary.split("\n").map((t) => `<p>${esc(t)}</p>`).join("")}</div>` : ""}
        ${meta(s)}
        ${s.also && s.also.length ? `<div class="also"><span>Also covered by</span>${s.also.map((a) =>
          `<a href="${esc(safeUrl(a.link))}" target="_blank" rel="noopener">${esc(a.publisher)}</a>`).join("")}</div>` : ""}
        <div class="actions">
          <a class="btn" href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">Read at ${esc(s.publisher || s.source)} ${ICON.out}</a>
          <button class="btn ghost${isSaved(s) ? " on" : ""}" data-save-sheet>${ICON.bookmark}<span>${isSaved(s) ? "Saved" : "Save"}</span></button>
          ${navigator.share ? `<button class="btn ghost" data-share>${ICON.share}Share</button>` : ""}
        </div>
      </div>`;
    d.dataset.link = s.link;
    d.showModal();
  }

  function toggleSave(link) {
    const s = find(link); if (!s) return false;
    if (isSaved(s)) { saved = saved.filter((x) => x.link !== link); toast("Removed from Saved"); }
    else { const { body, ...rest } = s; saved = [rest, ...saved].slice(0, 200); toast("Saved"); }
    save("folio.saved", saved);
    return isSaved(s);
  }

  // ---------- events ----------
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.cat = b.dataset.cat; state.shown = PAGE; persist(); render();
    b.scrollIntoView({ behavior: "smooth", inline: "nearest", block: "nearest" });
  });
  $("savedBtn").addEventListener("click", () => {
    state.cat = state.cat === "saved" ? "all" : "saved"; state.shown = PAGE; persist(); render();
    scrollTo({ top: 0, behavior: "smooth" });
  });
  $("regions").addEventListener("click", (e) => {
    const c = e.target.closest(".chip"); if (!c) return;
    if (c.dataset.gcat !== undefined) state.gcat = c.dataset.gcat;
    else state.region = c.dataset.region;
    state.shown = PAGE; persist(); render();
  });
  document.addEventListener("click", (e) => {
    const jump = e.target.closest("[data-jump]");
    if (jump) { state.cat = jump.dataset.jump; state.shown = PAGE; persist(); render(); $("tabs").scrollIntoView({ behavior: "smooth", block: "center" }); return; }
    const sv = e.target.closest("[data-save]");
    if (sv) { e.stopPropagation(); sv.classList.toggle("on", toggleSave(sv.closest(".card").dataset.link)); if (state.cat === "saved") render(); return; }
    const item = e.target.closest(".card, .hero, .fx");
    if (item && item.dataset.link) openStory(item.dataset.link);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && e.target.matches(".card, .fx")) openStory(e.target.dataset.link);
    if (e.key === "/" && !e.target.matches("input, select, textarea")) { e.preventDefault(); $("q").focus(); }
    if (e.key === "Escape" && document.activeElement === $("q")) { $("q").value = ""; state.q = ""; render(); $("q").blur(); }
  });

  $("story").addEventListener("click", (e) => {
    const d = $("story");
    if (e.target === d || e.target.closest("[data-close]")) return d.close();
    const b = e.target.closest("[data-save-sheet]");
    if (b) {
      const on = toggleSave(d.dataset.link);
      b.classList.toggle("on", on); b.querySelector("span").textContent = on ? "Saved" : "Save";
      render(state.cat === "saved");
    }
    if (e.target.closest("[data-share]")) {
      const s = find(d.dataset.link);
      navigator.share({ title: s.title, url: s.link }).catch(() => {});
    }
  });
  $("story").addEventListener("close", () => { if (state.cat === "saved") render(); });

  const fd = $("filters");
  $("openFilters").addEventListener("click", () => fd.showModal());
  fd.addEventListener("click", (e) => { if (e.target === fd || e.target.closest("[data-close]")) fd.close(); });
  $("source").addEventListener("change", (e) => { state.source = e.target.value; state.shown = PAGE; persist(); render(); });
  $("range").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.range = b.dataset.v; persist(); syncRange(); render();
  });
  $("mute").addEventListener("input", (e) => { state.mute = e.target.value; persist(); render(); });
  $("reset").addEventListener("click", () => {
    Object.assign(state, { region: "", source: "", range: "0", mute: "", q: "", shown: PAGE });
    $("source").value = ""; $("mute").value = ""; $("q").value = "";
    persist(); syncRange(); render(); toast("Filters cleared");
  });
  function syncRange() { $("range").querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.v === state.range)); }

  let qTimer;
  $("q").addEventListener("input", (e) => {
    clearTimeout(qTimer);
    qTimer = setTimeout(() => { state.q = e.target.value; state.shown = PAGE; render(); }, 120);
  });

  // theme
  const sysDark = matchMedia("(prefers-color-scheme: dark)");
  const applyTheme = () => { root.dataset.theme = load("folio.theme", null) || (sysDark.matches ? "dark" : "light"); };
  sysDark.addEventListener("change", applyTheme);
  $("theme").addEventListener("click", () => {
    save("folio.theme", root.dataset.theme === "dark" ? "light" : "dark"); applyTheme(); moveThumb();
  });
  applyTheme();

  // infinite scroll
  new IntersectionObserver((entries) => {
    if (entries[0].isIntersecting && state.shown < current.length) { state.shown += PAGE; render(false); }
  }, { rootMargin: "600px" }).observe($("sentinel"));
  addEventListener("resize", moveThumb);
  // fade the tab bar's edge when more tabs are hidden off-screen
  const tabsEl = $("tabs");
  const edge = () => {
    tabsEl.classList.toggle("more-right", tabsEl.scrollLeft + tabsEl.clientWidth < tabsEl.scrollWidth - 4);
    tabsEl.classList.toggle("more-left", tabsEl.scrollLeft > 4);
  };
  tabsEl.addEventListener("scroll", edge, { passive: true });
  addEventListener("resize", edge);
  setTimeout(edge, 300);

  // ---------- stay up to date ----------
  // Phones (especially home-screen apps) can keep an old copy of the page.
  // Compare with the live version and reload once if this copy is out of date.
  const myVersion = document.querySelector('meta[name="folio-version"]')?.content || "";
  async function checkVersion() {
    if (!myVersion || myVersion.includes("__")) return;          // local preview
    try {
      const live = (await (await fetch("version.json?t=" + Date.now(), { cache: "no-store" })).json()).version;
      if (live && live !== myVersion && sessionStorage.getItem("folio.reloadedFor") !== live) {
        sessionStorage.setItem("folio.reloadedFor", live);       // never loop
        const u = new URL(location.href); u.searchParams.set("v", live);
        location.replace(u.toString());
      }
    } catch {}
  }
  checkVersion();
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") checkVersion(); });

  // ---------- data ----------
  function setup(data) {
    labels = data.categories || {};
    const present = new Set(all.map((s) => s.region).filter(Boolean));
    regionOrder = (data.regions || []).filter((r) => present.has(r));
    for (const r of present) if (!regionOrder.includes(r)) regionOrder.push(r);
    if (state.region && !regionOrder.includes(state.region)) state.region = "";

    const sources = [...new Set(all.map((s) => s.source))].sort();
    if (state.source && !sources.includes(state.source)) state.source = "";
    $("source").innerHTML = `<option value="">All sources</option>` +
      sources.map((s) => `<option${s === state.source ? " selected" : ""}>${esc(s)}</option>`).join("");
    $("mute").value = state.mute;
    syncRange();

    $("today").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    $("updated").textContent = data.generated ? "Updated " + new Date(data.generated).toLocaleString(undefined, { hour: "2-digit", minute: "2-digit", day: "numeric", month: "short" }) : "";
  }

  fetch("data/news.json?t=" + Date.now())
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((data) => { all = data.stories || []; rates = data.rates || null; setup(data); render(); importFromHash(); })
    .catch(() => { setup({}); render(); importFromHash(); });
  addEventListener("hashchange", importFromHash);
  if (document.fonts) document.fonts.ready.then(moveThumb);
})();
