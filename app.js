/* The Morning Folio — loads data/news.json and filters it in the browser. */
(() => {
  const PAGE = 24;
  const $ = (id) => document.getElementById(id);
  const store = {
    get: () => { try { return JSON.parse(localStorage.getItem("folio") || "{}"); } catch { return {}; } },
    set: (v) => { try { localStorage.setItem("folio", JSON.stringify(v)); } catch {} },
  };

  const saved = store.get();
  const state = {
    cat: saved.cat || "all",
    q: "",
    source: saved.source || "",
    region: saved.region || "",
    range: saved.range || "0",
    mute: saved.mute || "",
    shown: PAGE,
  };
  let all = [], labels = {};

  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const safeUrl = (u) => (/^https?:\/\//i.test(u || "") ? u : "#");

  function ago(iso) {
    if (!iso) return "";
    const mins = Math.round((Date.now() - new Date(iso)) / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins} min ago`;
    const h = Math.round(mins / 60);
    if (h < 24) return `${h} hr ago`;
    const d = Math.round(h / 24);
    return d === 1 ? "yesterday" : `${d} days ago`;
  }

  function persist() {
    store.set({ cat: state.cat, region: state.region, source: state.source, range: state.range, mute: state.mute });
  }

  function filtered() {
    const q = state.q.trim().toLowerCase();
    const muted = state.mute.split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
    const cutoff = +state.range ? Date.now() - +state.range * 3600e3 : 0;
    return all.filter((s) => {
      if (state.cat !== "all" && s.category !== state.cat) return false;
      if (state.region && s.region !== state.region) return false;
      if (state.source && s.source !== state.source) return false;
      if (cutoff && (!s.published || new Date(s.published) < cutoff)) return false;
      const hay = `${s.title} ${s.summary} ${s.source} ${s.publisher || ""}`.toLowerCase();
      if (q && !hay.includes(q)) return false;
      if (muted.some((w) => hay.includes(w))) return false;
      return true;
    });
  }

  function img(s, cls) {
    if (!s.image) return "";
    return `<a class="${cls}" href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">
      <img src="${esc(s.image)}" alt="" loading="lazy" referrerpolicy="no-referrer"
           onerror="this.parentNode.remove()"></a>`;
  }

  function byline(s) {
    const who = s.publisher || s.source;
    const where = s.region ? ` · <span class="place">${esc(s.region)}</span>` : "";
    return `<div class="byline"><b>${esc(who)}</b>${where}${s.published ? " · " + ago(s.published) : ""}</div>`;
  }

  function render() {
    const list = filtered();
    const cover = list.find((s) => s.image) || list[0];
    const rest = list.filter((s) => s !== cover);

    $("status").textContent = list.length ? "" :
      all.length ? "No stories match your filters. Try loosening them, or press Reset." :
      "The first edition hasn't been printed yet. Check back after the next hourly run.";

    const c = $("cover");
    c.hidden = !cover;
    if (cover) {
      c.dataset.cat = cover.category;
      c.innerHTML = `
        ${cover.image ? `<div class="photo">${img(cover, "")}</div>` : ""}
        <div>
          <div class="label-line"><span class="tag" data-cat="${esc(cover.category)}">${esc(labels[cover.category] || cover.category)}</span><span class="byline">Cover story</span></div>
          <h2><a href="${esc(safeUrl(cover.link))}" target="_blank" rel="noopener">${esc(cover.title)}</a></h2>
          <p class="summary">${esc(cover.summary)}</p>
          ${byline(cover)}
        </div>`;
      c.style.gridTemplateColumns = cover.image ? "" : "1fr";
    }

    $("grid").innerHTML = rest.slice(0, state.shown).map((s) => `
      <article class="card" data-cat="${esc(s.category)}">
        <span class="tag" data-cat="${esc(s.category)}">${esc(labels[s.category] || s.category)}</span>
        ${img(s, "thumb")}
        <h3><a href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">${esc(s.title)}</a></h3>
        ${s.summary ? `<p>${esc(s.summary)}</p>` : ""}
        ${byline(s)}
      </article>`).join("");
    $("more").hidden = rest.length <= state.shown;

    document.querySelectorAll("#tabs button").forEach((b) =>
      b.classList.toggle("active", b.dataset.cat === state.cat));
  }

  function renderStatic(data) {
    labels = data.categories || {};
    const now = new Date();
    $("today").textContent = now.toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
    $("issue").textContent = `Vol. ${now.getFullYear() - 2011} · No. ${Math.ceil((now - new Date(now.getFullYear(), 0, 1)) / 864e5)}`;
    $("updated").textContent = data.generated
      ? "Printed " + new Date(data.generated).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
      : "Awaiting first print";

    const present = new Set(all.map((s) => s.region));
    const regions = (data.regions || []).filter((r) => present.has(r));
    for (const r of present) if (r && !regions.includes(r)) regions.push(r);
    if (state.region && !regions.includes(state.region)) state.region = "";
    $("region").innerHTML = `<option value="">Whole world</option>` +
      regions.map((r) => `<option${r === state.region ? " selected" : ""}>${esc(r)}</option>`).join("");
    $("regions").innerHTML = regions.map((r) =>
      `<li data-region="${esc(r)}"><span>${esc(r)}</span><b>${all.filter((s) => s.region === r).length}</b></li>`).join("");

    const sources = [...new Set(all.map((s) => s.source))].sort();
    $("source").innerHTML = `<option value="">All sources</option>` +
      sources.map((s) => `<option${s === state.source ? " selected" : ""}>${esc(s)}</option>`).join("");
    if (state.source && !sources.includes(state.source)) state.source = "";

    $("counts").innerHTML = Object.entries(labels).map(([id, label]) =>
      `<li data-cat="${esc(id)}" data-go="${esc(id)}"><span>${esc(label)}</span><b>${all.filter((s) => s.category === id).length}</b></li>`).join("");

    const fx = all.filter((s) => s.category === "forex");
    $("fxlist").innerHTML = fx.slice(0, 8).map((s) =>
      `<li><a href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">${esc(s.title)}</a></li>`).join("") ||
      "<li>No currency news yet.</li>";
    const tick = fx.slice(0, 15).map((s) =>
      `<a href="${esc(safeUrl(s.link))}" target="_blank" rel="noopener">${esc(s.title)}</a>`).join("");
    $("ticker").innerHTML = tick ? tick + tick : "<a href='#'>Currency headlines will appear here</a>";
  }

  // ---- wire up controls ----
  $("tabs").addEventListener("click", (e) => {
    const b = e.target.closest("button"); if (!b) return;
    state.cat = b.dataset.cat; state.shown = PAGE; persist(); render();
  });
  $("counts").addEventListener("click", (e) => {
    const li = e.target.closest("li"); if (!li) return;
    state.cat = li.dataset.go; state.shown = PAGE; persist(); render();
    window.scrollTo({ top: $("tabs").offsetTop - 10, behavior: "smooth" });
  });
  $("regions").addEventListener("click", (e) => {
    const li = e.target.closest("li"); if (!li) return;
    state.region = li.dataset.region; $("region").value = state.region; state.shown = PAGE; persist(); render();
    window.scrollTo({ top: $("tabs").offsetTop - 10, behavior: "smooth" });
  });
  $("region").addEventListener("change", (e) => { state.region = e.target.value; state.shown = PAGE; persist(); render(); });
  $("q").addEventListener("input", (e) => { state.q = e.target.value; state.shown = PAGE; render(); });
  $("source").addEventListener("change", (e) => { state.source = e.target.value; state.shown = PAGE; persist(); render(); });
  $("range").addEventListener("change", (e) => { state.range = e.target.value; state.shown = PAGE; persist(); render(); });
  $("mute").addEventListener("input", (e) => { state.mute = e.target.value; persist(); render(); });
  $("more").addEventListener("click", () => { state.shown += PAGE; render(); });
  $("reset").addEventListener("click", () => {
    Object.assign(state, { cat: "all", q: "", region: "", source: "", range: "0", mute: "", shown: PAGE });
    $("q").value = $("mute").value = ""; $("source").value = ""; $("region").value = ""; $("range").value = "0";
    persist(); render();
  });
  $("range").value = state.range;
  $("mute").value = state.mute;

  fetch("data/news.json?t=" + Date.now())
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((data) => { all = data.stories || []; renderStatic(data); render(); })
    .catch(() => { renderStatic({}); render(); });
})();
