// OK Retro Buys admin — client. No framework, no build. Every value from the API is rendered as
// text (never innerHTML), so lead names and message text cannot inject markup.
(() => {
  "use strict";
  const ADMIN_HOST = "admin.okretrobuys.com";
  // The public site repo also carries this folder; if it is ever served from the public site, send
  // the visitor to the real admin host (whose /api exists and is protected).
  if (location.hostname.endsWith("okretrobuys.com") && location.hostname !== ADMIN_HOST) {
    location.replace(`https://${ADMIN_HOST}/`);
    return;
  }

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
      else if (k === "text") el.textContent = v;
      else el.setAttribute(k, v === true ? "" : v);
    }
    for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
    return el;
  }
  const money = (n) => (n == null ? "—" : `$${Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
  const int = (n) => (n == null ? "—" : Number(n).toLocaleString());
  const pct = (n) => (n == null ? "—" : `${(n * 100).toFixed(1)}%`);
  const dt = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit" }) : "—");
  const day = (iso) => (iso ? new Date(`${String(iso).slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "—");
  const ago = (iso) => {
    if (!iso) return "";
    const s = (Date.now() - Date.parse(iso)) / 1000;
    if (s < 3600) return `${Math.max(1, Math.round(s / 60))}m`;
    if (s < 86400) return `${Math.round(s / 3600)}h`;
    if (s < 86400 * 60) return `${Math.round(s / 86400)}d`;
    return day(iso);
  };

  async function api(path, opts = {}) {
    const prefix = path.startsWith("inbox-contact-status?") ? "/.netlify/functions/" : "/api/";
    const r = await fetch(`${prefix}${path}`, {
      credentials: "same-origin",
      ...opts,
      headers: { "x-okrb-admin": "1", ...(opts.body ? { "content-type": "application/json" } : {}), ...(opts.headers || {}) },
    });
    const body = await r.json().catch(() => ({}));
    if (r.status === 401 || r.status === 403) {
      if (!path.startsWith("login")) showLogin(r.status === 403 ? "That account can't open this admin." : "");
      throw Object.assign(new Error(body.error || "unauthorized"), { status: r.status, body });
    }
    if (!r.ok) throw Object.assign(new Error(body.detail || body.error || `HTTP ${r.status}`), { status: r.status, body });
    return body;
  }

  // ── auth ──────────────────────────────────────────────────────────────────
  function showLogin(msg) {
    closePhotoGallery();
    $("#app").hidden = true;
    $("#login").hidden = false;
    const e = $("#login-error");
    e.hidden = !msg;
    e.textContent = msg || "";
  }
  $("#login-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = ev.target.querySelector("button");
    btn.disabled = true;
    try {
      await api("login", { method: "POST", body: JSON.stringify({ username: $("#u").value, password: $("#p").value }) });
      $("#p").value = "";
      start();
    } catch (e) {
      const m = e.status === 403 ? "That account can't open this admin." : e.status === 401 ? "Those sign-in details don't match." : `Sign-in failed (${e.message}).`;
      showLogin(m);
    } finally { btn.disabled = false; }
  });
  $("#logout").addEventListener("click", async () => {
    try { await api("logout", { method: "POST" }); } catch { /* ignore */ }
    showLogin("Signed out.");
  });

  // ── range ─────────────────────────────────────────────────────────────────
  const state = { range: "30", from: "", to: "", tab: "insights" };
  function rangeDates() {
    const today = new Date();
    const iso = (d) => d.toISOString().slice(0, 10);
    if (state.range === "custom") return { from: state.from, to: state.to || iso(today) };
    if (state.range === "all") return { from: "", to: iso(today) };
    if (state.range === "ytd") return { from: `${today.getFullYear()}-01-01`, to: iso(today) };
    const d = new Date(today.getTime() - (Number(state.range) - 1) * 86400000);
    return { from: iso(d), to: iso(today) };
  }
  const rangeQs = () => { const r = rangeDates(); return `from=${r.from}&to=${r.to}`; };
  const inboxDateToggle = $("#inbox-date-toggle");
  function setInboxDatesOpen(open) {
    if (!inboxDateToggle) return;
    inboxDateToggle.setAttribute("aria-expanded", String(open));
    inboxDateToggle.closest(".topbar").classList.toggle("inbox-dates-open", open);
  }
  inboxDateToggle?.addEventListener("click", () => {
    setInboxDatesOpen(inboxDateToggle.getAttribute("aria-expanded") !== "true");
  });
  function paintFilters() {
    const rangeButton = $$("#filters button").find((b) => b.dataset.range === state.range);
    if (inboxDateToggle) {
      const label = rangeButton?.textContent.trim() || "Custom dates";
      inboxDateToggle.textContent = label;
      inboxDateToggle.setAttribute("aria-label", `Inbox date range: ${label}`);
    }
    $$("#filters button").forEach((b) => b.classList.toggle("active", b.dataset.range === state.range));
    const r = rangeDates();
    $("#from").value = r.from; $("#to").value = r.to;
  }
  $$("#filters button").forEach((b) => b.addEventListener("click", () => { state.range = b.dataset.range; paintFilters(); refresh(); }));
  for (const id of ["from", "to"]) $(`#${id}`).addEventListener("change", () => {
    state.range = "custom"; state.from = $("#from").value; state.to = $("#to").value; paintFilters(); refresh();
  });

  // ── tabs ──────────────────────────────────────────────────────────────────
  const loadFunnel = window.okrbFunnel({ api, h, money, int, dt, stat });
  const TITLES = { insights: "Insights", inbox: "Inbox", sweeper: "Sweeper", funnel: "Leads & Funnel" };
  function setTab(t) {
    state.tab = TITLES[t] ? t : "insights";
    $("#app").dataset.adminTab = state.tab;
    if (state.tab !== "inbox") { closePhotoGallery(); setInboxDatesOpen(false); }
    if (state.tab !== "inbox") returnToMobileInbox({ restoreFocus: false });
    $$(".side-nav a").forEach((a) => a.classList.toggle("active", a.dataset.tab === (state.tab === "funnel" ? "insights" : state.tab)));
    for (const k of Object.keys(TITLES)) $(`#tab-${k}`).hidden = k !== state.tab;
    $("#title").textContent = TITLES[state.tab];
    $("#filters").hidden = state.tab === "sweeper" || state.tab === "funnel";
    refresh();
  }
  window.addEventListener("hashchange", () => setTab(location.hash.slice(1)));
  function refresh() {
    if (state.tab === "insights") loadInsights();
    else if (state.tab === "inbox") loadLeads(true);
    else if (state.tab === "funnel") loadFunnel();
    else loadSweeper();
  }

  // ── tooltip ───────────────────────────────────────────────────────────────
  const tip = $("#tip");
  document.addEventListener("mousemove", (e) => {
    const t = e.target.closest?.("[data-tip]");
    if (!t) { tip.hidden = true; return; }
    tip.textContent = t.dataset.tip;
    tip.hidden = false;
    tip.style.left = `${Math.min(e.clientX + 12, innerWidth - tip.offsetWidth - 8)}px`;
    tip.style.top = `${e.clientY - 34}px`;
  });

  // ── insights ──────────────────────────────────────────────────────────────
  function stat(label, value, src, gapNote) {
    return h("div", { class: `card stat${value === "—" ? " gap" : ""}` },
      h("div", { class: "label", text: label }),
      h("div", { class: "value", text: value }),
      h("div", { class: "src", text: `Source: ${src}` }),
      gapNote ? h("div", { class: "gapnote", text: gapNote }) : null);
  }
  function barChart(title, rows, key, fmt, src) {
    const max = Math.max(0, ...rows.map((r) => r[key] || 0));
    const nonzero = rows.filter((r) => r[key]);
    const card = h("div", { class: "card" }, h("h3", { text: title }));
    if (!nonzero.length) {
      card.append(h("p", { class: "muted", text: "No data in this range." }), h("div", { class: "src muted", text: `Source: ${src}` }));
      return card;
    }
    const chart = h("div", { class: "chart", role: "img", "aria-label": `${title} by day` });
    for (const r of rows) {
      const v = r[key] || 0;
      chart.append(h("div", { class: `bar${v ? "" : " zero"}`, style: `height:${max ? Math.max(v ? 3 : 0, (v / max) * 100) : 0}%`, "data-tip": `${day(r.day)} · ${fmt(v)}` }));
    }
    const table = h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Day" }), h("th", { class: "num", text: title }))),
      h("tbody", {}, nonzero.map((r) => h("tr", {}, h("td", { text: day(r.day) }), h("td", { class: "num", text: fmt(r[key]) })))));
    card.append(chart,
      h("div", { class: "chart-axis" }, h("span", { text: day(rows[0].day) }), h("span", { text: `peak ${fmt(max)}` }), h("span", { text: day(rows[rows.length - 1].day) })),
      h("details", { class: "table-view" }, h("summary", { text: "Table view" }), h("div", { class: "scroll" }, table)),
      h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: `Source: ${src}` }));
    return card;
  }
  function fillDays(daily, from, to) {
    const by = Object.fromEntries(daily.map((d) => [d.day, d]));
    const start = from || daily[0]?.day;
    if (!start) return [];
    const out = [];
    let d = new Date(`${start}T00:00:00Z`);
    const end = new Date(`${to}T00:00:00Z`);
    let guard = 0;
    while (d <= end && guard++ < 4000) {
      const k = d.toISOString().slice(0, 10);
      out.push(by[k] || { day: k, leads: 0, spend: 0, pickups: 0 });
      d = new Date(d.getTime() + 86400000);
    }
    // Long ranges: roll up into weeks so bars stay readable.
    if (out.length > 120) {
      const weeks = [];
      for (let i = 0; i < out.length; i += 7) {
        const chunk = out.slice(i, i + 7);
        weeks.push({ day: chunk[0].day, leads: chunk.reduce((s, x) => s + x.leads, 0), spend: chunk.reduce((s, x) => s + x.spend, 0), pickups: chunk.reduce((s, x) => s + x.pickups, 0) });
      }
      return weeks;
    }
    return out;
  }

  let insightsSeq = 0;
  async function loadInsights() {
    const el = $("#tab-insights");
    const seq = ++insightsSeq;
    const funnelEntry = h("a", { class: "btn btn-ghost", href: "#funnel", text: "Leads & Funnel →" });
    el.replaceChildren(funnelEntry, h("p", { class: "muted", text: "Loading…" }));
    let d;
    try { d = await api(`insights?${rangeQs()}`); } catch (e) { if (seq === insightsSeq && e.status !== 401 && e.status !== 403) el.replaceChildren(funnelEntry, h("p", { class: "error", text: `Couldn't load insights: ${e.message}` })); return; }
    if (seq !== insightsSeq) return; // a newer range was picked while this one loaded
    const m = d.metrics;
    const adsGap = d.coverage.ads_latest_day && d.range.to > d.coverage.ads_latest_day
      ? `Meta ad data stops at ${day(d.coverage.ads_latest_day)}` : null;
    const dealsGap = d.coverage.deals_latest_day && d.range.to > d.coverage.deals_latest_day
      ? `Deal log's latest pickup: ${day(d.coverage.deals_latest_day)}` : null;
    // A range that starts after the deal log's last pickup has no recorded pickups: show a gap, not zero.
    const dealsUnrecorded = !!d.coverage.deals_latest_day && d.range.from > d.coverage.deals_latest_day;
    const dv = (v) => (dealsUnrecorded ? "—" : v);
    const kids = [funnelEntry];
    if (Object.keys(d.errors || {}).length) {
      kids.push(h("div", { class: "banner", text: `Some sources didn't answer: ${Object.entries(d.errors).map(([k, v]) => `${k} (${v})`).join("; ")}` }));
    }
    if (adsGap || dealsGap) {
      kids.push(h("div", { class: "banner" }, h("strong", { text: "Data gaps in this range. " }),
        [adsGap, dealsGap].filter(Boolean).join(" · "), ". Figures after those dates are not recorded, so they show as missing rather than zero."));
    }
    kids.push(h("div", { class: "grid" },
      stat("New leads", int(m.new_leads), "fb_leads · first message", `${int(m.repeat_leads)} repeat sellers`),
      stat("Active threads", int(m.active_threads), "fb_leads · last message in range"),
      stat("Conversations started", m.conversations_started == null ? "—" : int(m.conversations_started), "Meta ads · fb_ad_insights_daily", m.conversations_started == null ? "No Meta ad rows in this range" : adsGap),
      stat("Ad spend", money(m.ad_spend), "Meta ads · fb_ad_insights_daily", m.ad_spend == null ? "No Meta ad rows in this range" : adsGap),
      stat("Cost / conversation", money(m.cost_per_conversation), "spend ÷ conversations started"),
      stat("Pickups", dv(int(m.pickups)), "okrb_deals · deal sweep", dealsGap),
      stat("Buy cost", dv(money(m.buy_cost)), "okrb_deals · price paid", m.avg_buy_cost != null ? `avg ${money(m.avg_buy_cost)} / pickup` : null),
      stat("Pickup rate", dv(pct(m.pickup_rate)), "pickups ÷ new leads"),
      stat("Cost / pickup", dv(money(m.cost_per_pickup)), "ad spend ÷ pickups"),
      stat("Starred deals", int(m.starred_conversions), "fb_leads · ⭐ in Leads & Funnel"),
      stat("Round-trip miles", dv(int(Math.round(m.round_trip_miles))), "okrb_deals · OSRM route"),
      stat("Mileage deduction", dv(money(m.mileage_deduction)), "okrb_deals · IRS rate"),
    ));
    const days = fillDays(d.daily, d.range.from, d.range.to);
    kids.push(h("div", { class: "section cols" },
      barChart("New leads", days, "leads", int, "fb_leads"),
      barChart("Ad spend", days, "spend", money, "fb_ad_insights_daily"),
      barChart("Pickups", days, "pickups", int, "okrb_deals"),
    ));

    // funnel states
    const order = ["started", "awaiting_photos", "awaiting_price", "negotiating", "secured", "scheduled", "completed", "throwaway", "ghosted"];
    const total = Object.values(d.funnel_states).reduce((s, x) => s + x, 0);
    kids.push(h("div", { class: "section cols" },
      h("div", { class: "card" }, h("h3", { text: "Where this range's new leads are now" }),
        total ? h("table", {}, h("tbody", {}, order.filter((s) => d.funnel_states[s]).map((s) =>
          h("tr", {}, h("td", { text: s.replace(/_/g, " ") }), h("td", { class: "num", text: int(d.funnel_states[s]) }), h("td", { class: "num muted", text: pct(d.funnel_states[s] / total) })))))
          : h("p", { class: "muted", text: "No new leads in this range." }),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_leads.funnel_state (Messenger ingest classifier)" })),
      h("div", { class: "card" }, h("h3", { text: "Auto-responder outcomes" }),
        Object.keys(d.autoresponder_outcomes).length
          ? h("table", {}, h("tbody", {}, Object.entries(d.autoresponder_outcomes).sort((a, b) => b[1] - a[1]).map(([k, v]) =>
            h("tr", {}, h("td", { text: k.replace(":", " · ") }), h("td", { class: "num", text: int(v) })))))
          : h("p", { class: "muted", text: "No composer activity in this range." }),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_lead_messages (mode · status)" })),
    ));

    // per ad
    kids.push(h("div", { class: "section card" }, h("h3", { text: "Ads in this range" }),
      d.per_ad.length ? h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", { text: "Ad" }), h("th", { text: "Campaign" }), h("th", { class: "num", text: "Spend" }), h("th", { class: "num", text: "Conversations" }), h("th", { class: "num", text: "$ / conversation" }))),
        h("tbody", {}, d.per_ad.map((a) => h("tr", {}, h("td", { text: a.ad_name || a.ad_id }), h("td", { text: a.campaign_name || "" }), h("td", { class: "num", text: money(a.spend) }), h("td", { class: "num", text: int(a.conversations) }), h("td", { class: "num", text: a.conversations ? money(a.spend / a.conversations) : "—" }))))))
        : h("p", { class: "muted", text: adsGap || "No Meta ad rows in this range." }),
      h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_ad_insights_daily (meta-ads-ingest)" })));

    if (d.ad_funnel_all_time?.length) {
      kids.push(h("div", { class: "section card" }, h("h3", { text: "Ad return, all time" }),
        h("div", { class: "scroll" }, h("table", {},
          h("thead", {}, h("tr", {}, ["Ad", "Spend", "Conversations", "Leads", "Deals", "Deal buy $", "Realized value", "Potential value", "Realized / $1"].map((t, i) => h("th", { class: i ? "num" : "", text: t })))),
          h("tbody", {}, d.ad_funnel_all_time.map((a) => h("tr", {},
            h("td", { text: a.ad_name || a.ad_id }), h("td", { class: "num", text: money(a.spend) }), h("td", { class: "num", text: int(a.conversations) }),
            h("td", { class: "num", text: int(a.leads) }), h("td", { class: "num", text: int(a.deals) }), h("td", { class: "num", text: money(a.deal_buy_usd) }),
            h("td", { class: "num", text: money(a.realized_value) }), h("td", { class: "num", text: money(a.potential_value) }),
            h("td", { class: "num", text: a.realized_per_dollar == null ? "—" : `$${Number(a.realized_per_dollar).toFixed(2)}` })))))),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: okrb_ad_funnel view (ads × leads × deals × bundle buckets). Not filtered by the time range." })));
    }

    if (!d.ad_funnel_all_time?.length && d.ad_funnel_gap) {
      kids.push(h("div", { class: "section card" }, h("h3", { text: "Ad return, all time" }),
        h("p", { class: "gapnote", text: d.ad_funnel_gap })));
    }

    kids.push(h("div", { class: "section card" }, h("h3", { text: "Pickups in this range" }),
      d.deals.length ? h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, h("th", { text: "Date" }), h("th", { text: "Seller" }), h("th", { text: "Items" }), h("th", { text: "Where" }), h("th", { class: "num", text: "Paid" }), h("th", { class: "num", text: "Miles" }))),
        h("tbody", {}, d.deals.map((x) => h("tr", {}, h("td", { text: day(x.deal_date) }), h("td", { text: x.lead_name || "" }), h("td", { text: x.items_desc || "" }), h("td", { text: x.location_text || "" }), h("td", { class: "num", text: money(x.price_usd) }), h("td", { class: "num", text: x.round_trip_miles == null ? "—" : Number(x.round_trip_miles).toFixed(1) }))))))
        : h("p", { class: "muted", text: dealsGap || "No pickups logged in this range." }),
      h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: okrb_deals (deal sweep)" })));
    el.replaceChildren(...kids);
  }

  // ── inbox ─────────────────────────────────────────────────────────────────
  const STATES = ["started", "awaiting_photos", "awaiting_price", "negotiating", "secured", "scheduled", "completed", "throwaway", "ghosted"];
  for (const s of STATES) $("#lead-state").append(h("option", { value: s, text: s.replace(/_/g, " ") }));
  const inbox = { current: null, next: null };
  let qTimer;
  const phoneInbox = window.matchMedia("(max-width: 860px)");
  let mobileLeadButton = null;
  let mobileLeadId = null;
  let mobileListTop = 0;
  let threadRequest = 0;

  function fitMobileThread() {
    const panel = $("#tab-inbox");
    if (!phoneInbox.matches || !panel.classList.contains("mobile-thread-open")) return;
    const viewport = window.visualViewport;
    if (!viewport) return;
    panel.style.setProperty("--thread-height", `${viewport.height}px`);
    panel.style.setProperty("--thread-top", `${viewport.offsetTop}px`);
  }
  window.visualViewport?.addEventListener("resize", fitMobileThread);
  window.visualViewport?.addEventListener("scroll", fitMobileThread);
  phoneInbox.addEventListener("change", fitMobileThread);

  function showMobileThread(threadId, btn) {
    if (!phoneInbox.matches || state.tab !== "inbox") return;
    const panel = $("#tab-inbox");
    if (!panel.classList.contains("mobile-thread-open")) {
      mobileLeadButton = btn;
      mobileLeadId = threadId;
      mobileListTop = $("#lead-list").scrollTop;
    }
    panel.classList.add("mobile-thread-open");
    $("#app").classList.add("mobile-inbox-conversation");
    fitMobileThread();
  }

  function returnToMobileInbox({ restoreFocus = true } = {}) {
    closePhotoGallery();
    const panel = $("#tab-inbox");
    if (!panel.classList.contains("mobile-thread-open")) return;
    panel.classList.remove("mobile-thread-open");
    panel.style.removeProperty("--thread-height");
    panel.style.removeProperty("--thread-top");
    $("#app").classList.remove("mobile-inbox-conversation");
    if (!phoneInbox.matches && !restoreFocus) return;
    ++threadRequest;
    clearTimeout(reviewPoll);
    inbox.current = null;
    inbox.next = null;
    const active = $("#lead-list button.active");
    active?.classList.remove("active");
    unobserveAvatars($("#thread"));
    $("#thread").replaceChildren(h("p", { class: "muted pad", text: "Pick a conversation." }));
    if (restoreFocus) {
      const list = $("#lead-list");
      const target = mobileLeadButton?.isConnected ? mobileLeadButton :
        $$("button[data-thread]", list).find((b) => b.dataset.thread === mobileLeadId);
      (target || $("#lead-q")).focus({ preventScroll: true });
      list.scrollTop = mobileListTop;
    }
    mobileLeadButton = null;
    mobileLeadId = null;
  }

  function mobileBack() {
    return h("button", {
      class: "btn mobile-thread-back", type: "button", "aria-label": "Back to inbox",
      onclick: () => returnToMobileInbox(),
    }, h("span", { "aria-hidden": "true", text: "‹" }));
  }

  function mobileThreadStatus(label, message, isError = false) {
    return h("div", { class: "thread-status" },
      h("div", { class: "thread-head mobile-status-head" },
        mobileBack(), h("h3", { text: label })),
      h("p", { class: isError ? "error pad" : "muted pad", text: message }));
  }
  $("#lead-q").addEventListener("input", () => { clearTimeout(qTimer); qTimer = setTimeout(() => loadLeads(true), 300); });
  $("#lead-state").addEventListener("change", () => loadLeads(true));
  $("#lead-more").addEventListener("click", () => loadLeads(false));
  const statePill = (s) => h("span", { class: `pill ${s === "completed" || s === "secured" || s === "scheduled" ? "green" : s === "ghosted" ? "red" : ""}`, text: (s || "").replace(/_/g, " ") });

  let leadsSeq = 0, leadsPending = false, leadSignature = "", loadedLeadPages = 1;
  const LEADS_PAGE = 60;
  const leadQuery = () => `${rangeQs()}&state=${encodeURIComponent($("#lead-state").value)}&q=${encodeURIComponent($("#lead-q").value)}`;
  const inboxOnScreen = () => !document.hidden && !$("#app").hidden && state.tab === "inbox";
  const refreshInboxLeads = () => {
    if (inboxOnScreen() && !leadsPending) void loadLeads(true, { quiet: true });
  };
  window.addEventListener("focus", refreshInboxLeads);
  document.addEventListener("visibilitychange", refreshInboxLeads);
  // Stay quiet while hidden, and never fetch or mark a Messenger thread as seen.
  setInterval(refreshInboxLeads, 15000);

  async function loadLeads(reset, { quiet = false } = {}) {
    if (quiet && leadsPending || !reset && leadsPending) return;
    const seq = ++leadsSeq;
    const query = leadQuery();
    const list = $("#lead-list");
    const more = $("#lead-more");
    leadsPending = true;
    if (reset && !quiet) {
      loadedLeadPages = 1;
      leadSignature = "";
      unobserveAvatars(list);
      list.replaceChildren();
      list.scrollTop = 0;
      more.hidden = true;
    }
    const nextPages = reset ? loadedLeadPages : loadedLeadPages + 1;
    let leads = [], lastPage = [], fetchedPages = 0;
    try {
      for (let page = 0; page < nextPages; page++) {
        const results = await api(`leads?${query}&limit=${LEADS_PAGE}&offset=${page * LEADS_PAGE}`);
        if (seq !== leadsSeq || query !== leadQuery() || state.tab !== "inbox") return;
        lastPage = results.leads;
        fetchedPages++;
        leads.push(...lastPage);
        if (lastPage.length < LEADS_PAGE) break;
      }
      // Preserve the per-customer override on both explicit and quiet refreshes.
      for (let offset = 0; offset < leads.length; offset += 200) {
        await loadContactOverrides(leads.slice(offset, offset + 200));
        if (seq !== leadsSeq || query !== leadQuery() || state.tab !== "inbox") return;
      }
    } catch (e) {
      if (seq === leadsSeq && query === leadQuery() && state.tab === "inbox" &&
          !quiet && e.status !== 401 && e.status !== 403) list.append(h("li", { class: "pad error", text: e.message }));
      return;
    } finally {
      if (seq === leadsSeq) leadsPending = false;
    }
    loadedLeadPages = fetchedPages;
    more.hidden = lastPage.length < LEADS_PAGE;
    // Changes across a page boundary must not show the same contact twice.
    leads = [...new Map(leads.map((l) => [l.psid || l.thread_id, l])).values()];
    const signature = JSON.stringify(leads);
    if (signature === leadSignature) {
      for (const time of $$("time[datetime]", list)) {
        const label = ago(time.dateTime);
        if (time.textContent !== label) time.textContent = label;
      }
      return;
    }
    leadSignature = signature;
    const scrollTop = list.scrollTop;
    const listTop = list.getBoundingClientRect().top;
    const focusId = list.contains(document.activeElement) ? document.activeElement.dataset.thread : null;
    const anchor = scrollTop > 4 ? $$("button[data-thread]", list)
      .find((b) => b.getBoundingClientRect().bottom > listTop && b.dataset.thread) : null;
    const anchorId = anchor?.dataset.thread;
    const anchorTop = anchor?.getBoundingClientRect().top;
    const fragment = document.createDocumentFragment();
    if (!leads.length) fragment.append(h("li", { class: "pad muted", text: "No conversations in this range." }));
    for (const l of leads) {
      const b = h("button", { type: "button", "data-thread": l.thread_id || "", class: l.thread_id && l.thread_id === inbox.current ? "active" : "", onclick: () => openThread(l.thread_id, b) },
        contactAvatar(l.name, l.thread_id),
        h("span", { class: "row1" }, h("span", { text: l.name || "Unknown" }), h("time", { datetime: l.last_message_at || "", text: ago(l.last_message_at) })),
        h("span", { class: "row2" }, statePill(effectiveContactStatus(l)),
          l.window_open ? h("span", { class: "pill blue", text: "reply window open" }) : null,
          l.gate_state && l.gate_state !== "none" ? h("span", { class: "pill yellow", text: l.gate_state.replace(/_/g, " ") }) : null,
          l.is_converted ? h("span", { class: "pill green", text: "⭐ deal" }) : null,
          l.last_media_at ? h("span", { class: "pill", text: "📷 photos" }) : null));
      if (!l.thread_id) b.disabled = true;
      fragment.append(h("li", {}, b));
    }
    unobserveAvatars(list);
    list.replaceChildren(fragment);
    const retained = $$("button[data-thread]", list);
    if (anchorId) {
      const replacement = retained.find((b) => b.dataset.thread === anchorId);
      list.scrollTop = replacement ? list.scrollTop + replacement.getBoundingClientRect().top - anchorTop : scrollTop;
    } else list.scrollTop = scrollTop;
    if (focusId) retained.find((b) => b.dataset.thread === focusId)?.focus({ preventScroll: true });
  }

  const avatarCache = new Map(), avatarPending = new Map();
  let avatarWorkers = 0;
  const avatarTasks = [];
  function runAvatarTasks() {
    while (avatarWorkers < 3 && avatarTasks.length) {
      const task = avatarTasks.shift();
      avatarWorkers++;
      api(`avatar?id=${encodeURIComponent(task.id)}`)
        .then((data) => data.url || null, () => null)
        .then((url) => {
          avatarCache.delete(task.id);
          avatarCache.set(task.id, { url, until: Date.now() + (url ? 15 * 60_000 : 3 * 60_000) });
          if (avatarCache.size > 180) avatarCache.delete(avatarCache.keys().next().value);
          task.resolve(url);
        }).finally(() => {
          avatarWorkers--;
          avatarPending.delete(task.id);
          runAvatarTasks();
        });
    }
  }
  function unobserveAvatars(root) {
    if (avatarObserver) $$(".contact-avatar", root).forEach((el) => avatarObserver.unobserve(el));
  }
  function paintAvatar(el) {
    const id = el.dataset.avatarThread;
    if (!id || !el.isConnected || el.querySelector("img")) return;
    const cached = avatarCache.get(id);
    let result;
    if (cached && cached.until > Date.now()) result = Promise.resolve(cached.url);
    else if (avatarPending.has(id)) result = avatarPending.get(id);
    else {
      // Scrolling through the list should not accumulate an unbounded queue.
      if (avatarTasks.length >= 24) return;
      result = new Promise((resolve) => avatarTasks.push({ id, resolve }));
      avatarPending.set(id, result);
      runAvatarTasks();
    }
    void result.then((url) => {
      if (el.isConnected) applyAvatarImage(el, url);
    });
  }
  function applyAvatarImage(el, url) {
    if (!url || el.querySelector("img")) return;
    const img = h("img", { src: url, alt: "", referrerpolicy: "no-referrer", decoding: "async" });
    img.addEventListener("error", () => img.remove(), { once: true });
    el.append(img);
  }
  const avatarObserver = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((items) => {
      for (const e of items) if (e.isIntersecting) {
        avatarObserver.unobserve(e.target);
        paintAvatar(e.target);
      }
    }) : null;
  function contactAvatar(name, threadId) {
    const initials = String(name || "").trim().split(/\s+/u).slice(0, 2)
      .map((word) => Array.from(word)[0] || "").join("").toLocaleUpperCase() || "?";
    const el = h("span", { class: "contact-avatar", "aria-hidden": "true", "data-avatar-thread": threadId || null, text: initials });
    if (threadId) {
      const cached = avatarCache.get(threadId);
      if (cached && cached.until > Date.now()) applyAvatarImage(el, cached.url);
      else if (avatarObserver) avatarObserver.observe(el);
      else setTimeout(() => paintAvatar(el), 0);
    }
    return el;
  }

  let activePhotoGallery = null;
  function closePhotoGallery() { activePhotoGallery?.dismiss(); }

  function openPhotoGallery(origin, list, hasOlder, loadOlder) {
    closePhotoGallery();
    let current = origin, loading = false, gesture = null;
    const close = h("button", { type: "button", class: "btn gallery-close", text: "Close", "aria-label": "Close photo gallery", onclick: closePhotoGallery });
    const title = h("h2", { text: "Conversation photos", id: "thread-gallery-title" });
    const date = h("time", { class: "gallery-date" });
    const counter = h("span", { class: "gallery-counter" });
    const status = h("p", { class: "gallery-status", role: "status" });
    const stage = h("div", { class: "gallery-stage" });
    const prev = h("button", { type: "button", class: "btn", text: "‹ Older", "aria-label": "Previous photo", onclick: () => void step(-1) });
    const next = h("button", { type: "button", class: "btn", text: "Newer ›", "aria-label": "Next photo", onclick: () => void step(1) });
    const dialog = h("dialog", { class: "thread-gallery", "aria-labelledby": "thread-gallery-title" },
      h("div", { class: "gallery-top" }, title, close), stage,
      h("div", { class: "gallery-controls" }, prev, h("div", { class: "gallery-meta", "aria-live": "polite" }, date, counter), next),
      status);
    const photos = () => $$("button[data-thread-photo]", list);
    function paint() {
      const all = photos();
      const index = all.indexOf(current);
      if (index < 0) { dismiss(); return; }
      const at = current.dataset.photoAt;
      if (at && Number.isFinite(Date.parse(at))) {
        date.dateTime = at;
        date.textContent = new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
      } else { date.removeAttribute("datetime"); date.textContent = "Date unavailable"; }
      counter.textContent = `${index + 1} / ${all.length}${hasOlder() ? " loaded" : ""}`;
      prev.disabled = loading || (index === 0 && !hasOlder());
      next.disabled = loading || index === all.length - 1;
      const photo = h("img", { src: current.dataset.threadPhoto, alt: current.dataset.photoLabel || "Conversation photo", referrerpolicy: "no-referrer", draggable: "false" });
      photo.addEventListener("error", () => {
        if (!photo.isConnected) return;
        const fallback = current.dataset.photoPreview;
        if (fallback && fallback !== photo.getAttribute("src")) { photo.src = fallback; return; }
        photo.remove();
        status.textContent = "This photo couldn’t be loaded.";
      });
      stage.replaceChildren(photo);
    }
    async function step(delta) {
      if (loading || !dialog.open) return;
      status.textContent = "";
      let all = photos(), target = all[all.indexOf(current) + delta];
      if (!target && delta < 0 && hasOlder()) {
        loading = true; prev.disabled = true; next.disabled = true;
        status.textContent = "Looking for older photos…";
        try {
          for (let i = 0; i < 3 && !target && dialog.open && hasOlder(); i++) {
            if (!(await loadOlder())) break;
            all = photos();
            target = all[all.indexOf(current) - 1];
          }
          status.textContent = target ? "" : hasOlder() ? "No photos in those messages. Tap Older to keep looking." : "No older photos.";
        } catch { status.textContent = "Couldn’t load older messages. Try again."; }
        finally { loading = false; }
      }
      if (!dialog.open) return;
      if (target) current = target;
      paint();
    }
    // The installed iPhone web app can cancel pointer events during a touch
    // gesture. Track the touch itself and only take over horizontal movement.
    const gestureSurface = dialog;
    gestureSurface.addEventListener("touchstart", (event) => {
      if (!stage.contains(event.target) || event.touches.length !== 1) { gesture = null; return; }
      const finger = event.touches[0];
      gesture = { id: finger.identifier, x: finger.clientX, y: finger.clientY, axis: null };
    }, { passive: true });
    gestureSurface.addEventListener("touchmove", (event) => {
      if (!gesture) return;
      if (event.touches.length !== 1) { gesture = null; return; }
      const finger = event.touches[0];
      if (finger.identifier !== gesture.id) { gesture = null; return; }
      const dx = Math.abs(finger.clientX - gesture.x), dy = Math.abs(finger.clientY - gesture.y);
      if (!gesture.axis && Math.max(dx, dy) >= 9) gesture.axis = dx > dy * 1.2 ? "x" : "y";
      if (gesture.axis === "x" && event.cancelable) event.preventDefault();
    }, { passive: false });
    gestureSurface.addEventListener("touchend", (event) => {
      const start = gesture;
      gesture = null;
      if (!start || start.axis === "y" || event.touches.length) return;
      const end = Array.from(event.changedTouches).find((finger) => finger.identifier === start.id);
      if (!end) return;
      const dx = end.clientX - start.x, dy = end.clientY - start.y;
      if (Math.abs(dx) >= 30 && Math.abs(dx) > Math.abs(dy) * 1.2) void step(dx < 0 ? 1 : -1);
    }, { passive: true });
    gestureSurface.addEventListener("touchcancel", () => { gesture = null; }, { passive: true });
    function galleryKeys(event) {
      if (!dialog.open || activePhotoGallery?.dialog !== dialog || event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      if (!event.repeat) void step(event.key === "ArrowLeft" ? -1 : 1);
    }
    window.addEventListener("keydown", galleryKeys, true);
    function finish() {
      window.removeEventListener("keydown", galleryKeys, true);
      dialog.remove();
      if (activePhotoGallery?.dialog === dialog) {
        activePhotoGallery = null;
        if (origin.isConnected) origin.focus({ preventScroll: true });
      }
    }
    function dismiss() {
      if (dialog.open) dialog.close();
      finish();
    }
    dialog.addEventListener("cancel", (event) => { event.preventDefault(); dismiss(); });
    dialog.addEventListener("close", finish, { once: true });
    document.body.append(dialog);
    activePhotoGallery = { dialog, dismiss };
    dialog.showModal();
    paint();
    close.focus({ preventScroll: true });
  }

  function renderAttachment(a, at, openPhoto) {
    if (a.type === "image" && (a.url || a.preview) && openPhoto) {
      const label = a.name || "Conversation photo";
      const btn = h("button", { type: "button", class: "thread-photo", "aria-label": `Open ${label}`,
        "data-thread-photo": a.url || a.preview, "data-photo-at": at || "",
        "data-photo-label": label, "data-photo-preview": a.preview || null, onclick: () => openPhoto(btn) },
        h("img", { src: a.preview || a.url, alt: label, loading: "lazy", referrerpolicy: "no-referrer" }));
      return btn;
    }
    if (a.type === "image" || a.type === "sticker") {
      return h("a", { href: a.url || a.preview, target: "_blank", rel: "noopener noreferrer" },
        h("img", { src: a.preview || a.url, alt: a.name || "photo", loading: "lazy", referrerpolicy: "no-referrer" }));
    }
    if (a.type === "video" && a.url) return h("video", { src: a.url, controls: true, preload: "metadata", poster: a.preview || null });
    if (a.url) return h("a", { href: a.url, target: "_blank", rel: "noopener noreferrer", class: "pill", text: a.name || a.type });
    return h("span", { class: "pill", text: a.name || a.type });
  }
  function renderMsg(m, threadId, contactName, openPhoto, linkMessage, pageCursor = "") {
    return h("div", { class: `msg${m.from_page ? " page" : " contact-msg"}`, "data-message-id": m.id || null,
      "data-message-at": m.at || null, tabindex: "-1" },
      m.from_page ? null : contactAvatar(contactName || m.from_name, threadId),
      m.text ? h("div", { class: "bubble", text: m.text }) : null,
      m.attachments.length ? h("div", { class: "atts" }, m.attachments.map((a) => renderAttachment(a, m.at, openPhoto))) : null,
      h("div", { class: "meta", text: `${m.from_page ? "Oklahoma Retro Buys" : m.from_name || ""} · ${dt(m.at)}` }),
      m.id && linkMessage ? h("button", { type: "button", class: "btn btn-ghost deal-link-here",
        text: "Link this message", onclick: () => void linkMessage(m.id, pageCursor) }) : null);
  }

  let reviewPoll;
  function renderReview(draft, threadId, windowOpen, coaching, refresh) {
    const automatic = draft.status === "sent" && draft.detail === "Automatic reply";
    const card = h("article", { class: automatic ? "msg page auto-reply-coaching" : `shadow-reply status-${draft.status}`, "data-review": draft.id });
    const note = h("p", { class: "note", role: "status" });
    const editor = h("div", { class: "review-editor" });
    const body = h("div", { class: "shadow-text", text: draft.text });
    const status = h("span", { class: "pill", text: draft.status === "pending" ? "Awaiting approval" : draft.status });
    const actions = h("div", { class: "review-actions" });
    const canChange = ["pending", "queued", "failed"].includes(draft.status);
    let busy = false;
    async function act(action, extra = {}) {
      if (busy) return null;
      busy = true;
      $$("button", actions).forEach((b) => { b.disabled = true; });
      note.textContent = "Saving…";
      try {
        const r = await api("review", { method: "POST", body: JSON.stringify({ thread_id: threadId, id: draft.id, version: draft.version, action, ...extra }) });
        note.textContent = "Saved.";
        return r.result;
      } catch (e) {
        note.textContent = e.message;
        return null;
      } finally {
        busy = false;
        $$("button", actions).forEach((b) => { b.disabled = false; });
      }
    }
    if (canChange) {
      if (draft.status !== "queued") actions.append(h("button", { class: "btn btn-red", type: "button", disabled: !windowOpen, text: "Approve", onclick: async () => {
        if (await act("approve")) refresh();
      } }));
      actions.append(h("button", { class: "btn btn-ghost", type: "button", text: "Decline", onclick: async () => {
        if (await act("decline")) refresh();
      } }));
      actions.append(h("button", { class: "btn btn-ghost", type: "button", text: "✎", title: "Edit this reply only", "aria-label": "Edit this reply only", onclick: async () => {
        if (draft.status === "queued") {
          const paused = await act("pause");
          if (!paused) return;
          Object.assign(draft, paused);
          status.textContent = "Awaiting approval";
        }
        card.dataset.editing = "true";
        const ta = h("textarea", { maxlength: "2000", "aria-label": "Reply wording" });
        ta.value = draft.text;
        editor.replaceChildren(h("p", { class: "note", text: "One-off edit. Sending is paused; save, then approve when ready." }), ta,
          h("div", { class: "review-actions" },
            h("button", { class: "btn btn-red", type: "button", text: "Save edit", onclick: async () => {
              if (await act("edit", { text: ta.value })) { delete card.dataset.editing; refresh(); }
            } }), h("button", { class: "btn btn-ghost", type: "button", text: "Cancel", onclick: () => { delete card.dataset.editing; refresh(); } })));
        ta.focus();
      } }));
    }
    actions.append(h("button", { class: "btn btn-ghost", type: "button", text: "Coach", onclick: async () => {
      if (draft.status === "queued") {
        const paused = await act("pause");
        if (!paused) return;
        Object.assign(draft, paused);
        status.textContent = "Awaiting approval";
      }
      card.dataset.editing = "true";
      const ta = h("textarea", { maxlength: "8000", placeholder: "What angle, wording, style, or business rule should guide this answer?", "aria-label": "Coaching direction" });
      const scope = h("select", { "aria-label": "Coaching applies to" },
        h("option", { value: "general", text: "Similar situations in future threads" }),
        h("option", { value: "answer", text: "This answer in this thread" }));
      editor.replaceChildren(h("p", { class: "note", text: "Uses this reply and the earlier messages and pictures. Newer coaching supersedes conflicting older guidance. Saving coaching does not send a reply." }), scope, ta,
        h("div", { class: "review-actions" },
          h("button", { class: "btn btn-red", type: "button", text: "Save coaching", onclick: async () => {
            if (await act("coach", { text: ta.value, scope: scope.value })) { delete card.dataset.editing; refresh(); }
          } }), h("button", { class: "btn btn-ghost", type: "button", text: "Cancel", onclick: () => { delete card.dataset.editing; refresh(); } })));
      ta.focus();
    } }));
    if (draft.status === "queued") {
      note.textContent = `Queued to send ${dt(draft.send_after)}. Pencil pauses sending; Decline cancels it.`;
      if (Date.now() > Date.parse(draft.send_after) + 60000) actions.append(h("button", { class: "btn btn-ghost", type: "button", text: "Resume sending", onclick: async () => { if (await act("resume")) refresh(); } }));
    } else if (["sending", "uncertain"].includes(draft.status)) {
      note.textContent = draft.status === "sending" ? "Sending…" : "Delivery could not be confirmed. Check Messenger before sending anything else.";
    } else if (draft.detail) note.textContent = draft.detail;
    card.append(h("div", { class: "review-heading" }, h("strong", { text: automatic ? "Automatic reply coaching" : "Shadow reply" }), status, h("time", { text: dt(draft.created_at) })), automatic ? null : body);
    if (draft.text !== draft.original_text) card.append(h("details", {}, h("summary", { text: "Original proposal" }), h("p", { class: "shadow-text", text: draft.original_text })));
    const lessons = coaching.filter((c) => String(c.review_id) === String(draft.id));
    if (lessons.length) card.append(h("details", {}, h("summary", { text: `Coaching (${lessons.length})` }), lessons.map((c) => h("p", { class: "shadow-text", text: `${dt(c.created_at)} · ${c.scope === "general" ? "Similar situations" : "This answer"}\n${c.instruction}` }))));
    card.append(actions, editor, note);
    return card;
  }

  const contactStatusLabels = {
    started: "Started", awaiting_photos: "Awaiting photos", awaiting_price: "Awaiting price",
    negotiating: "Negotiating", secured: "Secured", scheduled: "Scheduled",
    completed: "Completed", throwaway: "Throwaway", ghosted: "Ghosted",
  };
  async function loadContactOverrides(leads) {
    const ids = [...new Set(leads.map(lead => lead.psid).filter(id => /^\d{1,30}$/.test(id || "")))];
    if (!ids.length) return;
    try {
      const { statuses } = await api("inbox-contact-status?action=read", { method: "POST", body: JSON.stringify({ ids }) });
      if (!statuses || typeof statuses !== "object") return;
      for (const lead of leads) {
        if (Object.hasOwn(statuses, String(lead.psid))) lead.contact_status_override = statuses[String(lead.psid)];
      }
    } catch { /* Display detected status if the independent overlay is unavailable. */ }
  }
  const effectiveContactStatus = lead => lead.contact_status_override?.status || lead.funnel_state;

  function contactStatusEditor(threadId, lead, onSaved) {
    const title = h("h2", { id: "inbox-contact-status-title", text: "Edit Status" });
    const note = h("p", { class: "deal-result", role: "status" });
    const select = h("select", { "aria-label": "Customer status" },
      h("option", { value: "", text: "Use detected status" }),
      Object.entries(contactStatusLabels).map(([value, text]) => h("option", { value, text })));
    const save = h("button", { class: "btn btn-red", type: "submit", text: "Save", disabled: true });
    const close = h("button", { class: "btn btn-ghost", type: "button", text: "Close", onclick: () => dialog.close() });
    const form = h("form", { class: "deal-dialog-content" },
      h("p", { class: "deal-help muted", text: "This updates the customer’s inbox label only. It won’t change deals, send messages, or affect automation." }),
      select, h("div", { class: "deal-dialog-actions" }, save), note);
    const dialog = h("dialog", { class: "deal-dialog", "aria-labelledby": title.id },
      h("header", { class: "deal-dialog-header" }, title, close), form);
    const current = () => lead.contact_status_override?.status || "";
    let busy = false, needsReload = false;
    function sync() {
      select.disabled = busy || needsReload || lead.contact_status_override === undefined;
      save.disabled = select.disabled || select.value === current();
    }
    select.addEventListener("change", sync);
    const trigger = h("button", { class: "btn btn-ghost deal-edit-trigger", type: "button", text: "Edit Status", "aria-haspopup": "dialog",
      onclick: () => {
        select.value = current();
        note.classList.remove("error");
        note.textContent = needsReload ? "This status changed elsewhere. Reopen the conversation before editing."
          : lead.contact_status_override === undefined ? "Customer status is unavailable. Reopen the conversation to try again."
          : lead.contact_status_override ? "" : `Detected status: ${contactStatusLabels[lead.funnel_state] || "Unknown"}`;
        sync();
        dialog.showModal();
      } });
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      const previous = lead.contact_status_override;
      const desired = select.value || null;
      busy = true;
      note.classList.remove("error");
      note.textContent = "Saving…";
      sync();
      try {
        const result = await api(`inbox-contact-status?id=${encodeURIComponent(threadId)}`, { method: "POST",
          body: JSON.stringify({ status: desired, changed_at: previous?.changed_at || null }) });
        lead.contact_status_override = result.status ? { status: result.status, changed_at: result.changed_at } : null;
        if (dialog.isConnected) { onSaved(); dialog.close(); }
      } catch (error) {
        needsReload = error.status === 409;
        note.textContent = needsReload ? "This status changed elsewhere. Reopen the conversation before editing." : "Couldn’t confirm the save. Try again.";
        note.classList.add("error");
      } finally { busy = false; sync(); }
    });
    return { dialog, trigger };
  }

  function dealPanel(threadId, goTo, setPicking, selectionNote, contactEditor) {
    const labels = { negotiating: "Negotiating", scheduled: "Scheduled", completed: "Completed", declined: "Declined", cancelled: "Cancelled" };
    const endpoint = `inbox-deals?id=${encodeURIComponent(threadId)}`;
    function statusSelect(name, value) {
      const select = h("select", { "aria-label": name }, Object.entries(labels)
        .map(([key, text]) => h("option", { value: key, text })));
      select.value = value;
      return select;
    }
    const localToday = new Date();
    const today = new Date(localToday.valueOf() - localToday.getTimezoneOffset() * 60000).toISOString().slice(0,10);
    const date = h("input", { required: true, type: "date", value: today, "aria-label": "Deal date" });
    const label = h("input", { required: true, maxlength: "100", type: "text", placeholder: "What’s the deal for?", "aria-label": "Deal description" });
    const amount = h("input", { type: "number", inputmode: "decimal", step: "0.01", min: "0", max: "9999999999.99", placeholder: "Agreed price", "aria-label": "Agreed price in dollars" });
    const location = h("input", { type: "text", maxlength: "200", placeholder: "Pickup location", "aria-label": "Pickup location" });
    const status = statusSelect("New deal status", "negotiating");
    const add = h("button", { class: "btn btn-red", type: "submit", text: "Add deal" });
    const note = h("p", { class: "deal-result muted", role: "status" });
    const list = h("ul", { class: "deal-list" });
    const retry = h("button", { class: "btn btn-ghost", type: "button", text: "Try again", hidden: true, onclick: () => void load() });
    const form = h("form", { id: "inbox-deal-add-form", class: "deal-form", hidden: true }, label, date, amount, location, status, add);
    const addDeal = h("button", { class: "btn btn-ghost deal-add-trigger", type: "button", text: "Add Deal", "aria-haspopup": "dialog", onclick: openAdd });
    const summary = h("summary", { text: "Deals" });
    const detailTitle = h("h2", { id: "inbox-deal-title" });
    const detailContent = h("div", { class: "deal-dialog-content" });
    const detailNote = h("p", { class: "deal-result", role: "status" });
    const close = h("button", { class: "btn btn-ghost", type: "button", text: "Close", onclick: () => dialog.close() });
    const dialog = h("dialog", { class: "deal-dialog", "aria-labelledby": detailTitle.id },
      h("header", { class: "deal-dialog-header" }, detailTitle, close), detailContent, detailNote);
    const panel = h("details", { class: "inbox-deals" }, summary,
      h("div", { class: "deal-body" }, note, retry, list,
        h("div", { class: "deal-dialog-actions" }, addDeal, contactEditor?.trigger)), dialog, contactEditor?.dialog);
    let loaded = false, loading = false, saving = false, selectedDeal = null, detailKey = null, adding = false, deals = [];
    const keyFor = (deal) => String(deal.source_deal_id || deal.id);
    const dealName = (index) => `Deal ${Math.floor(index / 26) + 1}${String.fromCharCode(65 + index % 26)}`;
    function openAdd() {
      if (dialog.open) return;
      adding = true;
      detailTitle.textContent = "Add Deal";
      detailNote.textContent = "";
      detailNote.classList.remove("error");
      form.hidden = false;
      detailContent.replaceChildren(h("div", { class: "deal-add-block" }, form));
      dialog.showModal();
      label.focus();
      if (!loaded) void load();
    }
    dialog.addEventListener("close", () => {
      if (dialog.open) return;
      const key = detailKey;
      detailKey = null;
      detailNote.textContent = "";
      if (panel.open) {
        if (adding) addDeal.focus();
        else $$(".deal-list-trigger", list).find((button) => button.dataset.dealKey === key)?.focus();
      }
      adding = false;
    });
    function chooseAnchor(deal) {
      selectedDeal = deal;
      setPicking(Boolean(deal));
      selectionNote.hidden = !deal;
      $(".deal-selection-text", selectionNote).textContent = deal ? `Choose the pickup message for ${deal.label}.` : "";
      if (deal) panel.open = false;
    }
    $(".deal-cancel-link", selectionNote).addEventListener("click", () => chooseAnchor(null));
    async function link(messageId, after) {
      if (!selectedDeal || saving) return;
      const deal = selectedDeal;
      const ok = await write({ action: deal.kind === "logged" ? "link_logged" : "link_message", id: deal.id,
        changed_at: deal.changed_at, message_id: messageId, after });
      chooseAnchor(null);
      if (panel.isConnected) {
        panel.open = true;
        if (ok) note.textContent = "Pickup message linked.";
      }
    }
    function clearMessage() { note.textContent = ""; note.classList.remove("error"); }
    async function load() {
      if (loading) return;
      loading = true;
      retry.hidden = true;
      if (!loaded) note.textContent = "Loading deals…";
      try {
        const data = await api(endpoint);
        if (!panel.isConnected) return;
        loaded = true;
        deals = [...data.deals].sort((a, b) =>
          String(a.deal_date).localeCompare(String(b.deal_date)) || keyFor(a).localeCompare(keyFor(b)));
        summary.textContent = `Deals (${deals.length})`;
        list.replaceChildren(...deals.map(renderDeal));
        if (dialog.open && !adding) {
          const current = deals.find((deal) => keyFor(deal) === detailKey);
          if (current) renderDealDetails(current);
          else dialog.close();
        }
        clearMessage();
        if (!data.deals.length) note.textContent = "No deals for this conversation yet.";
      } catch {
        if (!panel.isConnected) return;
        note.textContent = "Couldn’t load deals.";
        note.classList.add("error");
        if (adding && dialog.open) {
          detailNote.textContent = note.textContent;
          detailNote.classList.add("error");
        }
        retry.hidden = false;
      } finally { loading = false; }
    }
    function renderDeal(deal, index) {
      const digest = [day(deal.deal_date), deal.agreed_amount != null ? money(deal.agreed_amount) : null,
        labels[deal.status] || "Unknown"].filter(Boolean).join(" · ");
      return h("li", { class: "deal-item" },
        h("button", { class: "deal-list-trigger", type: "button", "aria-haspopup": "dialog", "data-deal-key": keyFor(deal),
          onclick: () => {
            adding = false;
            detailKey = keyFor(deal);
            detailNote.textContent = "";
            detailNote.classList.remove("error");
            renderDealDetails(deal);
            dialog.showModal();
          } },
          h("span", { class: "deal-list-copy" }, h("strong", { text: dealName(index) }), h("small", { text: digest })),
          h("span", { class: "deal-list-arrow", "aria-hidden": "true", text: "›" })));
    }
    function renderDealDetails(deal) {
      detailTitle.textContent = `${dealName(deals.indexOf(deal))}: ${deal.label}`;
      const facts = [["Date", day(deal.deal_date)], ["Status", labels[deal.status] || "Unknown"], ["Agreed price", deal.agreed_amount == null ? null : money(deal.agreed_amount)],
        ["Pickup location", deal.pickup_location], ["Source", deal.source_deal_id ? "Logged pickup" : null]];
      const jump = h("button", { class: "btn btn-red", type: "button", text: "Go to deal messages",
        onclick: async () => {
          if (jump.disabled) return;
          jump.disabled = true;
          detailNote.classList.remove("error");
          detailNote.textContent = "Finding the message…";
          try {
            await goTo(deal, () => {
              if (!dialog.open || detailKey !== keyFor(deal)) return false;
              panel.open = false;
              dialog.close();
              return true;
            });
            clearMessage();
          } catch (error) {
            const target = dialog.open && detailKey === keyFor(deal) ? detailNote : note;
            target.textContent = error.message || "Couldn’t find that point in the conversation.";
            target.classList.add("error");
          } finally { jump.disabled = false; }
        } });
      const linkButton = h("button", { class: "btn btn-ghost", type: "button",
        text: deal.anchor_message_id ? "Change link" : "Link message", onclick: () => { dialog.close(); chooseAnchor(deal); } });
      detailContent.replaceChildren(
        h("dl", { class: "deal-dialog-facts" }, ...facts.filter(([, value]) => Boolean(value))
          .map(([label, value]) => h("div", {}, h("dt", { text: label }), h("dd", { text: value })))),
        h("div", { class: "deal-dialog-actions" }, jump, linkButton));
    }
    async function write(body) {
      if (saving || loading) return false;
      saving = true; add.disabled = true;
      clearMessage();
      try {
        await api(endpoint, { method: "POST", body: JSON.stringify(body) });
        if (panel.isConnected) { await load(); if (!note.classList.contains("error")) note.textContent = "Saved."; }
        return true;
      } catch (e) {
        if (!panel.isConnected) return false;
        if (e.status === 409) await load();
        note.textContent = e.status === 409 ? "This deal changed. Review its current status before saving again."
          : e.body?.error === "message_not_found" ? "Couldn’t verify that message. Refresh the conversation and try linking it again."
          : "Couldn’t confirm the save. Check the list before trying again.";
        note.classList.add("error");
        if (e.status !== 409) retry.hidden = false;
        return false;
      } finally {
        saving = false; add.disabled = false;
      }
    }
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!label.value.trim() || !date.value) return;
      if (saving || loading) return;
      const ok = await write({ action: "create", label: label.value, date: date.value, status: status.value, amount: amount.value, location: location.value });
      if (ok) {
        label.value = ""; amount.value = ""; location.value = "";
        if (adding && dialog.open) dialog.close();
      }
      if (adding && dialog.open) {
        detailNote.textContent = note.textContent;
        detailNote.classList.toggle("error", !ok || note.classList.contains("error"));
      }
    });
    panel.addEventListener("toggle", () => { if (panel.open && !loaded) void load(); });
    return { panel, link };
  }

  async function openThread(threadId, btn) {
    if (!threadId) return;
    closePhotoGallery();
    clearTimeout(reviewPoll);
    $$("#lead-list button.active").forEach((x) => x.classList.remove("active"));
    btn?.classList.add("active");
    inbox.current = threadId;
    const box = $("#thread");
    const request = ++threadRequest;
    const mobile = phoneInbox.matches && state.tab === "inbox";
    const wasOpen = $("#tab-inbox").classList.contains("mobile-thread-open");
    showMobileThread(threadId, btn);
    const label = $(".row1 span", btn || document.createElement("span"))?.textContent || "Conversation";
    unobserveAvatars(box);
    box.replaceChildren(mobile
      ? mobileThreadStatus(label, "Loading conversation…")
      : h("p", { class: "muted pad", text: "Loading conversation…" }));
    if (mobile && !wasOpen) $(".mobile-thread-back", box)?.focus({ preventScroll: true });
    let d;
    try { d = await api(`thread?id=${encodeURIComponent(threadId)}`); } catch (e) {
      if (request === threadRequest && e.status !== 401 && e.status !== 403) {
        const restore = box.contains(document.activeElement);
        const message = `Couldn't load: ${e.message}`;
        box.replaceChildren(mobile ? mobileThreadStatus(label, message, true) : h("p", { class: "error pad", text: message }));
        if (restore) $(".mobile-thread-back", box)?.focus({ preventScroll: true });
      }
      return;
    }
    if (request !== threadRequest || inbox.current !== threadId) return;
    await loadContactOverrides([d.lead]);
    if (request !== threadRequest || inbox.current !== threadId) return;
    inbox.next = d.next;
    const msgs = h("div", { class: "msgs" });
    const openPhoto = (button) => openPhotoGallery(button, msgs, () => Boolean(inbox.next) && request === threadRequest, loadOlder);
    const selection = h("div", { class: "deal-selection", hidden: true },
      h("span", { class: "deal-selection-text", role: "status" }),
      h("button", { class: "btn btn-ghost deal-cancel-link", type: "button", text: "Cancel" }));
    box.classList.remove("choosing-deal-message");
    const lead = d.lead;
    const badge = h("span", {}, statePill(effectiveContactStatus(lead)));
    const contactEditor = contactStatusEditor(threadId, lead, () => {
      badge.replaceChildren(statePill(effectiveContactStatus(lead)));
      const row = $$("#lead-list button[data-thread]").find(button => button.dataset.thread === threadId);
      const pill = row && $(".row2 > :first-child", row);
      if (pill) pill.replaceWith(statePill(effectiveContactStatus(lead)));
    });
    const deals = dealPanel(threadId, jumpToDeal, (on) => box.classList.toggle("choosing-deal-message", on), selection, contactEditor);
    function linkMessage(id, cursor) { return deals.link(id, cursor); }

    async function jumpToDeal(deal, onFound) {
      const exact = deal.anchor_message_id;
      const at = Date.parse(deal.approximate_at || `${deal.deal_date}T12:00:00`);
      const messages = () => $$("[data-message-id]", msgs);
      const exactTarget = () => messages().find((node) => node.dataset.messageId === exact);
      const oldestAt = () => Date.parse(messages()[0]?.dataset.messageAt);
      let hit = exact ? exactTarget() : null;
      for (let i = 0; i < 8 && inbox.next && !hit && (exact || oldestAt() > at || !messages().length); i++) {
        if (!(await loadOlder())) break;
        if (exact) hit = exactTarget();
      }
      if (!exact && Number.isFinite(at) && !(inbox.next && oldestAt() > at)) {
        let closest = Infinity;
        for (const node of messages()) {
          const timestamp = Date.parse(node.dataset.messageAt);
          const gap = Math.abs(timestamp - at);
          if (gap < closest && gap <= 36 * 3600000) { hit = node; closest = gap; }
        }
      }
      if (!hit || !hit.isConnected || request !== threadRequest) {
        throw new Error(inbox.next ? "Not found in the loaded messages yet. Try again to check older history."
          : exact ? "The linked message isn’t available in this conversation." : "No message was found near that deal date.");
      }
      if (onFound() === false) return;
      pinned = false;
      $$(".deal-jump-target", msgs).forEach((node) => node.classList.remove("deal-jump-target"));
      hit.classList.add("deal-jump-target");
      hit.focus({ preventScroll: true });
      hit.scrollIntoView({ block: "center" });
      setTimeout(() => hit.classList.remove("deal-jump-target"), 3500);
    }
    const older = h("button", { class: "btn btn-ghost", type: "button", style: "align-self:center", text: "Load older messages", onclick: () => { void loadOlder().catch(() => { if (older.isConnected) older.textContent = "Try loading older messages again"; }); } });
    if (d.next) msgs.append(older);
    const timeline = [
      ...d.messages.map((m) => ({ at: m.at, render: () => renderMsg(m, threadId, d.lead.name, openPhoto, linkMessage) })),
      ...d.review.drafts.map((r) => ({ at: r.created_at, render: () => renderReview(r, threadId, d.window.open, d.review.coaching, refreshReviews) })),
    ].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const item of timeline) msgs.append(item.render());
    const l = d.lead;
    const head = h("div", { class: "thread-head" }, mobileBack(),
      h("div", { class: "thread-identity" }, h("h3", { text: l.name || "Unknown" }),
        h("div", { class: "row2", style: "display:flex;gap:6px;flex-wrap:wrap;margin-top:4px" }, badge,
          l.gate_state && l.gate_state !== "none" ? h("span", { class: "pill yellow", text: l.gate_state.replace(/_/g, " ") }) : null,
          l.agreed_price_usd != null ? h("span", { class: "pill", text: `agreed ${money(l.agreed_price_usd)}` }) : null,
          l.meet_at ? h("span", { class: "pill", text: `meet ${dt(l.meet_at)}` }) : null,
          l.meet_spot ? h("span", { class: "pill", text: l.meet_spot }) : null)),
      h("span", { class: `pill thread-window ${d.window.open ? "blue" : ""}`, text: d.window.open ? `Reply window open until ${dt(d.window.closes_at)}` : "Reply window closed (24h after their last message)" }));
    const ta = h("textarea", { "aria-label": "Reply", placeholder: d.window.open ? "Write a reply as Oklahoma Retro Buys…" : "The 24-hour reply window is closed for this thread.", disabled: !d.window.open, maxlength: "2000" });
    const note = h("span", { class: "note", text: d.window.open ? "Sends from the Page over Messenger (standard 24-hour response)." : "Meta only allows a Page reply within 24 hours of the person's last message." });
    if (d.review.sending) note.textContent = "A reply is sending or awaiting delivery reconciliation. Check Messenger before sending another.";
    const send = h("button", { class: "btn btn-red", type: "button", disabled: !d.window.open || d.review.sending, text: "Send reply" });
    send.addEventListener("click", async () => {
      const text = ta.value.trim();
      if (!text) return;
      send.disabled = true;
      try {
        const r = await api("reply", { method: "POST", body: JSON.stringify({ thread_id: threadId, text }) });
        if (r.sent) { ta.value = ""; note.textContent = r.warning || "Sent."; if (!r.warning && (!mobile || request === threadRequest)) openThread(threadId, btn); }
        else note.textContent = `Not sent: ${r.error || "unknown"}`;
      } catch (e) {
        note.textContent = e.body?.uncertain ? "Delivery unconfirmed. Check Messenger before resending." : e.body?.error === "window_closed" ? "Not sent: the 24-hour window has closed." : `Not sent: ${e.message}`;
      } finally { send.disabled = false; }
    });
    const restoreBackFocus = mobile && box.contains(document.activeElement);
    let pinned = true;
    const desktopTools = h("div", { class: "desktop-thread-tools" },
      h("button", { class: "btn btn-ghost", type: "button", onclick: () => {
        pinned = true;
        msgs.scrollTop = msgs.scrollHeight;
      } }, h("span", { "aria-hidden": "true", text: "↓" }), " Back to bottom"));
    box.replaceChildren(head, deals.panel, selection, msgs, desktopTools, h("div", { class: "composer" }, ta, h("div", { class: "row" }, note, send)));
    if (restoreBackFocus) $(".mobile-thread-back", box).focus({ preventScroll: true });
    msgs.scrollTop = msgs.scrollHeight;
    scheduleReviews(d.review);
    function scheduleReviews(review) {
      clearTimeout(reviewPoll);
      // Refresh review metadata, never the composer: newly generated proposals appear in an open thread.
      reviewPoll = setTimeout(refreshReviews, review.drafts.some((r) => ["queued", "sending"].includes(r.status)) ? 3000 : 10000);
    }
    async function refreshReviews() {
      if (request !== threadRequest || inbox.current !== threadId || !box.isConnected) return;
      if (state.tab !== "inbox") { reviewPoll = setTimeout(refreshReviews, 10000); return; }
      try {
        const review = await api(`reviews?id=${encodeURIComponent(threadId)}`);
        if (request !== threadRequest || inbox.current !== threadId) return;
        for (const draft of review.drafts) {
          const old = $$("[data-review]", msgs).find((x) => x.dataset.review === String(draft.id));
          if (old?.dataset.editing) continue;
          const card = renderReview(draft, threadId, Date.now() < Date.parse(d.window.closes_at), review.coaching, refreshReviews);
          if (old) {
            const expanded = $$("details", old).map((x) => x.open);
            $$("details", card).forEach((x, i) => { x.open = expanded[i] || false; });
            old.replaceWith(card);
          } else msgs.append(card);
        }
        scheduleReviews(review);
      } catch (e) {
        note.textContent = `Couldn't refresh reply status: ${e.message}`;
      }
    }
    // Photos load after the first scroll; keep the newest message in view until the reader scrolls.
    msgs.addEventListener("wheel", () => { pinned = false; }, { once: true, passive: true });
    msgs.addEventListener("touchmove", () => { pinned = false; }, { once: true, passive: true });
    $$("img", msgs).forEach((img) => img.addEventListener("load", () => { if (pinned) msgs.scrollTop = msgs.scrollHeight; }));

    async function loadOlder() {
      if (!inbox.next || older.disabled || request !== threadRequest) return false;
      older.disabled = true;
      try {
        const currentCursor = inbox.next;
        const o = await api(`thread?id=${encodeURIComponent(threadId)}&after=${encodeURIComponent(currentCursor)}`);
        if (request !== threadRequest) return;
        inbox.next = o.next;
        pinned = false;
        const prevH = msgs.scrollHeight, prevTop = msgs.scrollTop;
        const frag = document.createDocumentFragment();
        for (const m of [...o.messages].reverse()) frag.append(renderMsg(m, threadId, d.lead.name, openPhoto, linkMessage, currentCursor));
        older.after(frag);
        if (!o.next) older.remove();
        msgs.scrollTop = prevTop + msgs.scrollHeight - prevH;
        return true;
      } finally { older.disabled = false; }
    }
  }

  // ── sweeper ───────────────────────────────────────────────────────────────
  async function loadSweeper() {
    const el = $("#tab-sweeper");
    el.replaceChildren(h("p", { class: "muted", text: "Loading…" }));
    let d;
    try { d = await api("sweeper"); } catch (e) { if (e.status !== 401 && e.status !== 403) el.replaceChildren(h("p", { class: "error", text: `Couldn't load: ${e.message}` })); return; }
    const s = d.settings || {};
    const snap = d.snapshot && !d.snapshot.error ? d.snapshot : null;
    const kids = [];
    if (Object.keys(d.errors || {}).length) kids.push(h("div", { class: "banner", text: `Some sources didn't answer: ${Object.keys(d.errors).join(", ")}` }));
    const live = snap?.live_mode?.okrb;
    kids.push(h("div", { class: "grid" },
      stat("Kill switch", s.kill_switch == null ? "—" : s.kill_switch ? "ON (no sends)" : "off", "okrb_funnel_settings"),
      stat("Global rung", s.global_rung == null ? "—" : String(s.global_rung), "okrb_funnel_settings", "0 shadow · 1 suggest · 2 auto-safe · 3 full"),
      stat("Daily send cap", s.daily_send_cap == null ? "—" : int(s.daily_send_cap), "okrb_funnel_settings"),
      stat("Composer LIVE_MODE", live == null ? "—" : live ? "live" : "dark", "Mac snapshot · LIVE_MODE", snap ? `snapshot ${dt(snap.received_at)}` : "No snapshot pushed from the Mac yet"),
      stat("Ball in our court", int(d.court.length), "fb_leads.gate_state ≠ none"),
    ));

    if (snap?.loops) {
      kids.push(h("div", { class: "section card" }, h("h3", { text: "Sweeper loops on the Mac" }),
        h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Loop" }), h("th", { text: "Running" }), h("th", { text: "Last log line" }), h("th", { text: "Log updated" }))),
          h("tbody", {}, snap.loops.map((x) => h("tr", {}, h("td", { text: x.name }), h("td", {}, h("span", { class: `pill ${x.running ? "green" : "red"}`, text: x.running ? "yes" : "no" })), h("td", { text: x.last_line || "" }), h("td", { text: dt(x.log_mtime) }))))),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: `Source: tmux sessions + tools/okrb-composer/*.log, pushed ${dt(snap.received_at)}` })));
    } else {
      kids.push(h("div", { class: "section banner", text: "Sweeper loop status and logs come from the Mac that runs them. No snapshot has been pushed yet — run admin/tools/push-sweeper-status.mjs on the Mac." }));
    }

    kids.push(h("div", { class: "section cols" },
      h("div", { class: "card" }, h("h3", { text: "Ball in our court" }),
        d.court.length ? h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Seller" }), h("th", { text: "Owed" }), h("th", { text: "Last message" }))),
          h("tbody", {}, d.court.map((c) => h("tr", {}, h("td", {}, c.thread_id ? h("a", { href: "#inbox", onclick: () => setTimeout(() => openThread(c.thread_id), 50), text: c.name || "Unknown" }) : c.name || "Unknown"),
            h("td", {}, h("span", { class: "pill yellow", text: c.gate_state.replace(/_/g, " ") })), h("td", { text: dt(c.last_inbound_at) })))))
          : h("p", { class: "muted", text: "Nothing owed." }),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_leads.gate_state (court sweep)" })),
      h("div", { class: "card" }, h("h3", { text: "Re-engagement nudges" }),
        d.nudges.length ? h("table", {}, h("thead", {}, h("tr", {}, h("th", { text: "Seller" }), h("th", { text: "Reason" }), h("th", { text: "Last nudge" }))),
          h("tbody", {}, d.nudges.map((n) => h("tr", {}, h("td", { text: n.name || "" }), h("td", { text: n.nudge_reason || "" }), h("td", { text: dt(n.last_nudge_at) })))))
          : h("p", { class: "muted", text: "No nudges recorded." }),
        h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_leads.last_nudge_at (nudge sweep)" }))));

    kids.push(h("div", { class: "section card" }, h("h3", { text: "Composer outcomes (latest 60)" }),
      d.outcomes.length ? h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["When", "Seller", "Mode", "Status", "Code", "State", "Text"].map((t) => h("th", { text: t })))),
        h("tbody", {}, d.outcomes.map((o) => h("tr", {}, h("td", { text: dt(o.created_at) }), h("td", { text: o.lead?.name || o.psid }),
          h("td", {}, h("span", { class: `pill ${o.mode === "live" ? "blue" : ""}`, text: o.mode })),
          h("td", {}, h("span", { class: `pill ${o.status === "sent" ? "green" : o.status === "blocked" ? "red" : o.status === "gated" ? "yellow" : ""}`, text: o.status })),
          h("td", { text: [o.shortcut_code, o.gate ? `gate ${o.gate}` : null].filter(Boolean).join(" · ") }), h("td", { text: o.funnel_state_at || "" }),
          h("td", { text: (o.text || "").slice(0, 160) }))))))
        : h("p", { class: "muted", text: "No composer outcomes recorded." }),
      h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: fb_lead_messages (meta-messenger-send log)" })));

    kids.push(h("div", { class: "section card" }, h("h3", { text: "Deal sweep — latest logged pickups" }),
      d.deals.length ? h("div", { class: "scroll" }, h("table", {},
        h("thead", {}, h("tr", {}, ["Logged", "Deal date", "Seller", "Paid", "Miles", "Confidence", "Notes"].map((t) => h("th", { text: t })))),
        h("tbody", {}, d.deals.map((x) => h("tr", {}, h("td", { text: dt(x.created_at) }), h("td", { text: day(x.deal_date) }), h("td", { text: x.lead_name || "" }),
          h("td", { class: "num", text: money(x.price_usd) }), h("td", { class: "num", text: x.round_trip_miles == null ? "—" : Number(x.round_trip_miles).toFixed(1) }),
          h("td", { text: x.extract_confidence || "" }), h("td", { text: (x.notes || "").slice(0, 140) }))))))
        : h("p", { class: "muted", text: "No deals logged." }),
      h("div", { class: "src muted", style: "font-size:11px;margin-top:6px", text: "Source: okrb_deals (deal sweep)" })));

    if (snap?.logs) {
      kids.push(h("div", { class: "section" }, h("h3", { style: "font-size:17px;margin-bottom:10px", text: "Logs (tail)" }),
        h("div", { class: "cols" }, Object.entries(snap.logs).map(([name, text]) => h("div", { class: "card" }, h("h3", { text: name }), h("pre", { class: "log", text: text || "(empty)" }))))));
    }
    el.replaceChildren(...kids);
  }

  // Desktop only: resize the inbox by drag or keyboard. Store width, never conversation data.
  function setupDesktopInboxSplit() {
    const panel = $("#tab-inbox");
    const handle = $("#inbox-resizer");
    if (!handle) return;
    const key = "okrb-inbox-list-width";
    let width = 33;
    let drag = null;
    function setWidth(value, persist = false) {
      width = Math.round(Math.max(25, Math.min(52, value)));
      panel.style.setProperty("--inbox-list-width", `${width}%`);
      handle.setAttribute("aria-valuenow", String(width));
      if (persist) try { localStorage.setItem(key, String(width)); } catch { /* Storage may be unavailable. */ }
    }
    try {
      const saved = localStorage.getItem(key);
      if (saved !== null && Number.isFinite(Number(saved))) setWidth(Number(saved));
    } catch { /* Keep the default width. */ }
    handle.addEventListener("keydown", (event) => {
      if (phoneInbox.matches) return;
      const next = { ArrowLeft: width - 2, ArrowRight: width + 2, Home: 25, End: 52 }[event.key];
      if (typeof next !== "number") return;
      event.preventDefault();
      setWidth(next, true);
    });
    handle.addEventListener("pointerdown", (event) => {
      if (phoneInbox.matches || event.button !== 0 || drag) return;
      drag = { id: event.pointerId, x: event.clientX, width };
      handle.setPointerCapture(event.pointerId);
      handle.focus({ preventScroll: true });
    });
    handle.addEventListener("pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId || phoneInbox.matches) return;
      const available = panel.clientWidth;
      if (available > 0) setWidth(drag.width + 100 * (event.clientX - drag.x) / available);
    });
    const finish = (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      drag = null;
      setWidth(width, true);
    };
    handle.addEventListener("pointerup", finish);
    handle.addEventListener("pointercancel", finish);
    handle.addEventListener("lostpointercapture", finish);
  }
  setupDesktopInboxSplit();

  // ── boot ──────────────────────────────────────────────────────────────────
  async function start() {
    try { await api("me"); } catch { return; }
    $("#login").hidden = true;
    $("#app").hidden = false;
    paintFilters();
    setTab(location.hash.slice(1) || "insights");
  }
  start().catch(() => showLogin(""));
})();
