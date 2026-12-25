/* PulsePass booking UI: discovery, theatre seat map, timed holds and simulated checkout. */
const REFRESH_MS = 4000;
const HOLD_KEY = "pulsepass.activeHold";
const CATEGORY_LABEL = { VIP: "VIP", PREMIUM: "Premium", STANDARD: "Standard" };
const CATEGORY_COLOR = { VIP: "var(--vip)", PREMIUM: "var(--premium)", STANDARD: "var(--standard)" };
const BANNERS = { neon: "/img/neon.jpg", midnight: "/img/midnight.jpg", monsoon: "/img/monsoon.jpg" };
const ROW_CURVE_PX = 12;
const SEAT_TILT_DEG = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * 26;
const TZ = "Asia/Kolkata";

const ICONS = {
  calendar: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>',
  pin: '<svg viewBox="0 0 24 24"><path d="M12 22s7-6.3 7-12a7 7 0 1 0-14 0c0 5.7 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>',
  clock: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>',
  arrowLeft: '<svg viewBox="0 0 24 24"><path d="M19 12H5M11 18l-6-6 6-6"/></svg>',
  arrowRight: '<svg viewBox="0 0 24 24"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  check: '<svg viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></svg>',
  alert: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>',
  info: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>',
  x: '<svg viewBox="0 0 24 24"><path d="M18 6 6 18M6 6l12 12"/></svg>',
  copy: '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/></svg>',
  seat: '<svg viewBox="0 0 24 24"><path d="M6 11V6a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v5"/><path d="M4 11h16v5H4zM6 16v4M18 16v4"/></svg>',
  wifiOff: '<svg viewBox="0 0 24 24"><path d="M2 2l20 20M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5.2-2.8M19 13a10 10 0 0 0-2.4-1.6M12 20h.01"/></svg>',
};

const state = {
  concerts: [],
  concert: null,
  seats: new Map(),
  categories: [],
  holdSeconds: 120,
  selected: new Set(),
  hold: null, // { booking, expiresAt, duration }
  mapSignature: "",
  tipSeatId: null,
  refreshTimer: null,
  countdownTimer: null,
};

/* ---------- Formatting helpers ---------- */
const $ = (sel) => document.querySelector(sel);
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const fmtMoney = (n) => inr.format(n);
const fmtClock = (secs) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dateParts = (iso) => {
  const d = new Date(iso);
  const f = (opts) => d.toLocaleString("en-IN", { timeZone: TZ, ...opts });
  return {
    day: f({ day: "2-digit" }),
    month: f({ month: "short" }).toUpperCase(),
    long: f({ weekday: "short", day: "numeric", month: "short", year: "numeric" }),
    time: f({ hour: "numeric", minute: "2-digit" }),
  };
};
const bannerFor = (concert) => BANNERS[concert?.theme] || BANNERS.neon;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

/* ---------- Feedback: toasts & button loading ---------- */
function toast({ title, message = "", type = "info", ms = 4500 }) {
  const icon = { success: ICONS.check, error: ICONS.alert, warning: ICONS.alert, info: ICONS.info }[type];
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.setAttribute("role", type === "error" ? "alert" : "status");
  el.innerHTML = `
    <span class="toast-icon">${icon}</span>
    <div class="toast-text"><strong>${esc(title)}</strong>${message ? `<p>${esc(message)}</p>` : ""}</div>
    <button class="toast-close" aria-label="Dismiss">${ICONS.x}</button>`;
  const dismiss = () => { el.classList.add("out"); setTimeout(() => el.remove(), 300); };
  el.querySelector(".toast-close").addEventListener("click", dismiss);
  $("#toasts").appendChild(el);
  setTimeout(dismiss, ms);
}

function errorToast(err, fallbackTitle = "Something went wrong") {
  const titles = { 0: "You're offline", 404: "Not found", 409: "Seat no longer available", 410: "Reservation expired" };
  const title = err.body?.error === "INVALID_BOOKING_STATE" ? "Booking can't be completed" : titles[err.status];
  toast({ title: title || fallbackTitle, message: err.message, type: err.status === 410 ? "warning" : "error", ms: 6000 });
}

function setButtonLoading(btn, on) {
  btn.classList.toggle("is-loading", on);
  btn.disabled = on;
}

function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

/* ---------- Routing ---------- */
function routeConcertId() {
  const m = location.hash.match(/^#\/concert\/(\d+)$/);
  return m ? Number(m[1]) : null;
}

async function route() {
  const id = routeConcertId();
  if (id && state.hold && state.hold.booking.concert_id !== id) {
    toast({ title: "Finish your current booking first", message: "Complete checkout or release your held seats before switching concerts.", type: "warning" });
    location.hash = `#/concert/${state.hold.booking.concert_id}`;
    return;
  }
  if (id) await showEvent(id);
  else showDiscover();
}

function showDiscover() {
  stopAutoRefresh();
  hideTip();
  $("#view-event").classList.add("hidden");
  $("#view-discover").classList.remove("hidden");
  document.body.classList.remove("has-mobile-bar");
  document.title = "PulsePass · Concert Tickets";
  window.scrollTo({ top: 0 });
  loadConcerts();
}

async function showEvent(id) {
  if (!state.concerts.length) await loadConcerts();
  const concert = state.concerts.find((c) => c.id === id);
  if (!concert) {
    if (state.concerts.length) toast({ title: "Concert not found", message: "It may have been removed. Showing all concerts.", type: "warning" });
    location.hash = "#/";
    return;
  }
  if (state.concert?.id !== id) {
    state.selected.clear();
    state.seats = new Map();
    state.categories = concert.categories;
    state.mapSignature = "";
  }
  state.concert = concert;
  document.title = `${concert.name} · PulsePass`;
  $("#view-discover").classList.add("hidden");
  $("#view-event").classList.remove("hidden");
  document.body.classList.add("has-mobile-bar");
  window.scrollTo({ top: 0 });

  renderEventHero();
  if (!state.seats.size) renderMapSkeleton();
  renderSummary();
  await refreshSeats({ silent: false });
  startAutoRefresh();
}

/* ---------- Discover ---------- */
async function loadConcerts() {
  try {
    state.concerts = await api.listConcerts();
    if (state.concert) state.concert = state.concerts.find((c) => c.id === state.concert.id) || state.concert;
    renderFeatured();
    renderConcerts();
  } catch (err) {
    $("#featured").innerHTML = "";
    $("#concert-grid").innerHTML = stateBox(ICONS.wifiOff, "We couldn't load concerts", err.message, "retry-concerts");
  }
}

function stateBox(icon, title, message, action) {
  return `<div class="state-box">
    <span class="state-icon">${icon}</span>
    <h4>${esc(title)}</h4>
    <p>${esc(message)}</p>
    ${action ? `<button class="btn btn-ghost" data-action="${action}">Try again</button>` : ""}
  </div>`;
}

function renderFeatured() {
  const c = state.concerts.find((x) => x.available_seats > 0) || state.concerts[0];
  if (!c) { $("#featured").innerHTML = ""; return; }
  const d = dateParts(c.starts_at);
  $("#featured").innerHTML = `
    <div class="featured-bg" style="background-image:url('${bannerFor(c)}')"></div>
    <div class="featured-content">
      <p class="eyebrow">Featured event</p>
      <h1>${esc(c.name)}</h1>
      <p class="featured-artist">${esc(c.artist)}</p>
      <div class="featured-meta">
        <span>${ICONS.calendar}${esc(d.long)} · ${esc(d.time)}</span>
        <span>${ICONS.pin}${esc(c.venue)}, ${esc(c.city)}</span>
      </div>
      <div class="featured-actions">
        <a class="btn btn-primary btn-lg" href="#/concert/${c.id}">Get tickets ${ICONS.arrowRight}</a>
        <span class="featured-price">From <strong>${fmtMoney(c.min_price)}</strong></span>
      </div>
    </div>`;
}

function renderConcerts() {
  if (!state.concerts.length) {
    $("#concert-grid").innerHTML = stateBox(ICONS.calendar, "No concerts scheduled", "New shows will appear here as soon as they're announced.");
    return;
  }
  $("#concert-grid").innerHTML = state.concerts.map((c) => {
    const d = dateParts(c.starts_at);
    const ratio = c.total_seats ? c.available_seats / c.total_seats : 0;
    const badge = c.available_seats === 0
      ? '<span class="status-badge soldout">Sold out</span>'
      : ratio < 0.3 ? '<span class="status-badge">Selling fast</span>' : "";
    return `
      <article class="concert-card">
        <a class="card-media" href="#/concert/${c.id}" tabindex="-1" aria-hidden="true">
          <img src="${bannerFor(c)}" alt="" loading="lazy" />
          <span class="date-badge"><strong>${d.day}</strong><span>${d.month}</span></span>
          ${badge}
        </a>
        <div class="card-body">
          <span class="card-artist">${esc(c.artist)}</span>
          <h3>${esc(c.name)}</h3>
          <div class="card-meta">
            <span>${ICONS.pin}${esc(c.venue)}, ${esc(c.city)}</span>
            <span>${ICONS.clock}${esc(d.long)} · ${esc(d.time)}</span>
          </div>
          <div class="availability">
            <div class="availability-row"><span>${c.available_seats} of ${c.total_seats} seats left</span><span>${Math.round(ratio * 100)}%</span></div>
            <div class="bar"><div class="bar-fill" style="width:${(ratio * 100).toFixed(1)}%"></div></div>
          </div>
          <div class="card-foot">
            <span class="price-from">From<strong>${fmtMoney(c.min_price)}</strong></span>
            <a class="btn ${c.available_seats ? "btn-primary" : "btn-ghost"}" href="#/concert/${c.id}">
              ${c.available_seats ? "Get tickets" : "View seats"} ${ICONS.arrowRight}
            </a>
          </div>
        </div>
      </article>`;
  }).join("");
}

/* ---------- Event hero ---------- */
function renderEventHero() {
  const c = state.concert;
  const d = dateParts(c.starts_at);
  $("#event-hero").innerHTML = `
    <div class="event-hero-bg" style="background-image:url('${bannerFor(c)}')"></div>
    <div class="container event-hero-inner">
      <div>
        <a class="back-link" href="#/">${ICONS.arrowLeft} All concerts</a>
        <p class="eyebrow">${esc(c.artist)}</p>
        <h1>${esc(c.name)}</h1>
        <div class="event-meta">
          <span>${ICONS.calendar}${esc(d.long)}</span>
          <span>${ICONS.clock}${esc(d.time)}</span>
          <span>${ICONS.pin}${esc(c.venue)}, ${esc(c.city)}</span>
        </div>
        <p class="event-desc">${esc(c.description)}</p>
      </div>
      <div id="price-cards" class="price-cards"></div>
    </div>`;
  renderPriceCards();
}

function renderPriceCards() {
  const el = $("#price-cards");
  if (!el) return;
  el.innerHTML = state.categories.map((k) => `
    <div class="price-card">
      <span class="pc-name"><i class="pc-dot" style="background:${CATEGORY_COLOR[k.name]}"></i>${CATEGORY_LABEL[k.name]}</span>
      <strong>${fmtMoney(k.price)}</strong>
      <small>${k.available ? `${k.available} of ${k.total} left` : "Sold out"}</small>
    </div>`).join("");
}

/* ---------- Seat map ---------- */
function renderMapSkeleton() {
  const widths = [300, 300, 360, 360, 360, 420, 420, 420, 420];
  $("#seat-map").innerHTML = `<div class="map-skeleton">${widths.map((w) => `<div class="skeleton" style="width:min(${w}px,90%)"></div>`).join("")}</div>`;
}

async function refreshSeats({ silent = true } = {}) {
  if (!state.concert) return;
  const concertId = state.concert.id;
  try {
    const data = await api.getSeats(concertId);
    if (state.concert?.id !== concertId) return;
    state.holdSeconds = data.hold_seconds;
    state.categories = data.categories;
    state.seats = new Map(data.seats.map((s) => [s.id, s]));

    const lost = [...state.selected].filter((id) => state.seats.get(id)?.status !== "AVAILABLE");
    if (lost.length) {
      lost.forEach((id) => state.selected.delete(id));
      const labels = lost.map((id) => state.seats.get(id)?.label).join(", ");
      toast({ title: "Seat taken", message: `${labels} was just reserved by someone else and removed from your selection.`, type: "warning" });
    }
    renderPriceCards();
    renderSeatMap();
    renderSummary();
  } catch (err) {
    if (!state.seats.size) {
      $("#seat-map").innerHTML = stateBox(ICONS.wifiOff, "Seat map unavailable", err.message, "retry-seats");
    } else if (!silent) {
      errorToast(err, "Couldn't refresh seats");
    }
  }
}

function isMine(seatId) {
  return !!state.hold?.booking.seats.some((s) => s.id === seatId);
}

function seatState(seat) {
  if (seat.status === "HELD" && isMine(seat.id)) return "mine";
  if (seat.status === "AVAILABLE") return state.selected.has(seat.id) ? "selected" : "available";
  return seat.status.toLowerCase();
}

const STATE_TEXT = { available: "Available", selected: "Selected by you", mine: "Held for you", held: "Reserved by another fan", sold: "Sold" };
const STATE_CODE = { available: "a", selected: "x", mine: "m", held: "h", sold: "s" };

function mapSignature() {
  return [...state.seats.values()].map((s) => STATE_CODE[seatState(s)]).join("");
}

function renderSeatMap() {
  const signature = mapSignature();
  if (signature === state.mapSignature && $("#seat-map .seat")) return;
  state.mapSignature = signature;

  const sections = new Map();
  for (const seat of state.seats.values()) {
    if (!sections.has(seat.category)) sections.set(seat.category, new Map());
    const rows = sections.get(seat.category);
    if (!rows.has(seat.row)) rows.set(seat.row, []);
    rows.get(seat.row).push(seat);
  }

  let html = "";
  for (const [category, rows] of sections) {
    const info = state.categories.find((k) => k.name === category);
    html += `<div class="seat-section section-${category}">
      <div class="section-label">
        <i class="sl-dot"></i>${CATEGORY_LABEL[category]}
        <span class="sl-price">${info ? fmtMoney(info.price) : ""}</span>
        <span class="sl-left">${info ? `· ${info.available} left` : ""}</span>
      </div>`;
    for (const [row, seats] of rows) html += rowHtml(row, seats, category);
    html += "</div>";
  }
  $("#seat-map").innerHTML = html;
  refreshTip();
}

function rowHtml(row, seats, category) {
  const n = seats.length;
  const side = Math.round(n / 4);
  const half = (n - 1) / 2 || 1;
  const edgeY = `--y:${-ROW_CURVE_PX}px`;
  let html = `<div class="seat-row"><span class="row-label" style="${edgeY}">${row}</span>`;
  seats.forEach((s, i) => {
    if (i === side || i === n - side) html += '<span class="aisle" aria-hidden="true"></span>';
    const x = (i - (n - 1) / 2) / half;
    const st = seatState(s);
    const style = `--y:${(-x * x * ROW_CURVE_PX).toFixed(1)}px;--r:${(-x * SEAT_TILT_DEG).toFixed(1)}deg`;
    const blocked = st === "held" || st === "sold";
    html += `<button class="seat cat-${category} ${st}" data-id="${s.id}" style="${style}"
      ${blocked ? 'aria-disabled="true"' : ""} aria-pressed="${st === "selected"}"
      aria-label="Row ${s.row} seat ${s.number}, ${CATEGORY_LABEL[category]}, ${fmtMoney(s.price)}, ${STATE_TEXT[st]}">${s.number}</button>`;
  });
  return html + `<span class="row-label" style="${edgeY}">${row}</span></div>`;
}

function seatClassName(seat) {
  return `seat cat-${seat.category} ${seatState(seat)}`;
}

function toggleSeat(id, el) {
  const seat = state.seats.get(id);
  if (!seat) return;
  if (state.hold) {
    toast({ title: "Your seats are on hold", message: "Complete checkout or release them to change your selection.", type: "info" });
    return;
  }
  if (seat.status !== "AVAILABLE") return;
  if (state.selected.has(id)) {
    state.selected.delete(id);
  } else {
    if (state.selected.size >= 10) {
      toast({ title: "Seat limit reached", message: "You can book up to 10 seats in one order.", type: "warning" });
      return;
    }
    state.selected.add(id);
  }
  const target = el || document.querySelector(`.seat[data-id="${id}"]`);
  if (target) {
    target.className = seatClassName(seat);
    target.setAttribute("aria-pressed", String(state.selected.has(id)));
    if (state.selected.has(id)) target.classList.add("just-selected");
  }
  state.mapSignature = mapSignature();
  $("#seat-count").classList.remove("bump");
  void $("#seat-count").offsetWidth;
  $("#seat-count").classList.add("bump");
  refreshTip();
  renderSummary();
}

/* ---------- Tooltip ---------- */
function showTip(el) {
  const seat = state.seats.get(Number(el.dataset.id));
  if (!seat) return;
  const st = seatState(seat);
  const statusColor = { available: "#16a34a", selected: "#9333ea", mine: "#059669", held: "#b45309", sold: "#6b7280" }[st];
  const tip = $("#seat-tip");
  tip.innerHTML = `
    <div class="tip-head"><span>Row ${seat.row} · Seat ${seat.number}</span><span>${fmtMoney(seat.price)}</span></div>
    <div class="tip-cat"><i style="background:${CATEGORY_COLOR[seat.category]}"></i>${CATEGORY_LABEL[seat.category]}</div>
    <div class="tip-status" style="color:${statusColor}">${STATE_TEXT[st]}${st === "available" ? " · click to select" : ""}</div>`;
  const r = el.getBoundingClientRect();
  tip.style.left = `${r.left + r.width / 2}px`;
  tip.style.top = `${r.top}px`;
  tip.classList.remove("hidden");
  state.tipSeatId = seat.id;
}

function hideTip() {
  $("#seat-tip").classList.add("hidden");
  state.tipSeatId = null;
}

function refreshTip() {
  if (state.tipSeatId == null) return;
  const el = document.querySelector(`.seat[data-id="${state.tipSeatId}"]`);
  el && el.matches(":hover, :focus-visible") ? showTip(el) : hideTip();
}

/* ---------- Summary ---------- */
function summaryItems() {
  if (state.hold) return state.hold.booking.seats;
  return [...state.selected].map((id) => state.seats.get(id)).filter(Boolean);
}

function renderSummary() {
  const held = state.hold?.booking;
  const items = summaryItems();
  const total = held ? held.total_amount : items.reduce((sum, s) => sum + s.price, 0);

  $("#seat-count").textContent = items.length;
  $("#selected-list").innerHTML = items.length
    ? items.map((s) => `
        <li class="seat-item">
          <span class="seat-chip cat-${s.category}">${esc(s.label)}</span>
          <span class="seat-item-info">${CATEGORY_LABEL[s.category]}<small>Row ${esc(s.label.replace(/\d+$/, ""))} · Seat ${esc(s.label.replace(/^\D+/, ""))}</small></span>
          <span class="seat-item-price">${fmtMoney(s.price)}</span>
          ${held ? "" : `<button class="remove-seat" data-remove="${s.id}" aria-label="Remove seat ${esc(s.label)}">${ICONS.x}</button>`}
        </li>`).join("")
    : `<li class="empty-state">
        <span class="empty-icon">${ICONS.seat}</span>
        <strong>No seats selected yet</strong>
        <span>Pick seats on the map. Hover any seat to see its price.</span>
      </li>`;

  const groups = {};
  for (const s of items) {
    groups[s.category] ??= { count: 0, subtotal: 0 };
    groups[s.category].count += 1;
    groups[s.category].subtotal += s.price;
  }
  $("#breakdown").innerHTML = Object.entries(groups)
    .map(([cat, g]) => `<div><span>${CATEGORY_LABEL[cat]} × ${g.count}</span><span>${fmtMoney(g.subtotal)}</span></div>`)
    .join("");
  $("#total-price").textContent = fmtMoney(total);

  const primaryLabel = held
    ? `Proceed to checkout`
    : items.length ? `Reserve ${plural(items.length, "seat")}` : "Select seats to continue";
  for (const btn of [$("#primary-btn"), $("#mobile-primary-btn")]) {
    if (btn.classList.contains("is-loading")) continue;
    btn.disabled = !items.length;
    btn.innerHTML = btn.id === "mobile-primary-btn"
      ? (held ? "Checkout" : items.length ? "Reserve" : "Continue")
      : `${primaryLabel}${items.length ? ` ${ICONS.arrowRight}` : ""}`;
  }
  $("#release-btn").classList.toggle("hidden", !held);
  $("#timer").classList.toggle("hidden", !held);
  $("#hold-pill").classList.toggle("hidden", !held);
  if (held) $("#hold-pill").href = `#/concert/${held.concert_id}`;

  $("#mobile-total").textContent = fmtMoney(total);
  if (!held) {
    $("#mobile-meta").classList.remove("urgent");
    $("#mobile-meta").textContent = items.length ? `${plural(items.length, "seat")} · ${items.map((s) => s.label).join(", ")}` : "No seats selected";
  }
  $("#pay-btn").textContent = `Pay ${fmtMoney(total)}`;
}

/* ---------- Hold lifecycle ---------- */
async function primaryAction() {
  if (state.hold) openCheckout();
  else await holdSelected();
}

async function holdSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const buttons = [$("#primary-btn"), $("#mobile-primary-btn")];
  let conflicted = [];
  buttons.forEach((b) => setButtonLoading(b, true));
  try {
    const booking = await api.holdSeats(state.concert.id, ids);
    state.selected.clear();
    startHold(booking);
    toast({ title: `${plural(booking.seats.length, "seat")} reserved`, message: `Held for ${fmtClock(booking.expires_in)}. Total ${fmtMoney(booking.total_amount)}.`, type: "success" });
  } catch (err) {
    if (err.status === 409) {
      conflicted = err.body.seat_ids || [];
      conflicted.forEach((id) => state.selected.delete(id));
      toast({ title: "Seat no longer available", message: `${err.message} Please choose different seats.`, type: "error", ms: 6000 });
    } else {
      errorToast(err, "Couldn't reserve seats");
    }
  } finally {
    buttons.forEach((b) => setButtonLoading(b, false));
    state.mapSignature = "";
    await refreshSeats();
    conflicted.forEach((id) => document.querySelector(`.seat[data-id="${id}"]`)?.classList.add("flash"));
  }
}

function startHold(booking) {
  state.hold = {
    booking,
    expiresAt: Date.now() + booking.expires_in * 1000,
    duration: Math.max(state.holdSeconds, booking.expires_in, 1),
  };
  sessionStorage.setItem(HOLD_KEY, booking.booking_id);
  clearInterval(state.countdownTimer);
  tickCountdown();
  state.countdownTimer = setInterval(tickCountdown, 250);
  state.mapSignature = "";
  renderSeatMap();
  renderSummary();
}

function clearHold() {
  state.hold = null;
  sessionStorage.removeItem(HOLD_KEY);
  clearInterval(state.countdownTimer);
  state.mapSignature = "";
  renderSummary();
}

function tickCountdown() {
  if (!state.hold) return;
  const left = Math.max(0, Math.ceil((state.hold.expiresAt - Date.now()) / 1000));
  const ratio = Math.min(1, left / state.hold.duration);
  const level = left <= 20 ? "urgent" : left <= 60 ? "warn" : "";
  const text = fmtClock(left);

  $("#timer-text").textContent = text;
  $("#ring-progress").style.strokeDasharray = RING_CIRCUMFERENCE;
  $("#ring-progress").style.strokeDashoffset = RING_CIRCUMFERENCE * (1 - ratio);
  $("#timer-sub").textContent = level === "urgent" ? "Hurry! Your seats are about to be released." : "Complete checkout before the timer ends.";
  $("#hold-pill-time").textContent = text;
  $("#checkout-time").textContent = text;
  $("#checkout-bar").style.width = `${ratio * 100}%`;
  $("#mobile-meta").textContent = `${plural(state.hold.booking.seats.length, "seat")} held · ${text} left`;
  $("#mobile-meta").classList.toggle("urgent", level === "urgent");
  for (const el of [$("#timer"), $("#hold-pill"), $(".checkout-timer")]) {
    el.classList.toggle("warn", level === "warn");
    el.classList.toggle("urgent", level === "urgent");
  }
  if (left === 0) onHoldExpired();
}

async function onHoldExpired() {
  const id = state.hold.booking.booking_id;
  clearInterval(state.countdownTimer);
  let booking = null;
  try { booking = await api.getBooking(id); } catch { /* treat as expired */ }
  clearHold();
  closeModal("#checkout-modal");
  if (booking?.status === "CONFIRMED") {
    showTicket(booking);
  } else {
    toast({ title: "Reservation expired", message: "Your seats were released. You can select them again if they're still available.", type: "warning", ms: 7000 });
  }
  await refreshSeats();
}

async function releaseHold() {
  if (!state.hold) return;
  const btn = $("#release-btn");
  setButtonLoading(btn, true);
  try {
    await api.cancelBooking(state.hold.booking.booking_id);
    toast({ title: "Seats released", message: "They're available to other fans again.", type: "info" });
  } catch (err) {
    errorToast(err, "Couldn't release seats");
  } finally {
    setButtonLoading(btn, false);
    clearHold();
    await refreshSeats();
  }
}

/* ---------- Checkout ---------- */
function openCheckout() {
  if (!state.hold) return;
  const b = state.hold.booking;
  const c = state.concerts.find((x) => x.id === b.concert_id) || state.concert;
  const d = dateParts(c.starts_at);
  $("#order-summary").innerHTML = `
    <img src="${bannerFor(c)}" alt="" />
    <div class="order-info">
      <h4>${esc(c.name)}</h4>
      <p>${esc(d.long)} · ${esc(d.time)}</p>
      <p>${esc(c.venue)}, ${esc(c.city)}</p>
      <div class="chips">${b.seats.map((s) => `<span class="seat-chip cat-${s.category}">${esc(s.label)}</span>`).join("")}</div>
      <div class="order-total"><span>${plural(b.seats.length, "ticket")}</span><strong>${fmtMoney(b.total_amount)}</strong></div>
    </div>`;
  $("#form-error").classList.add("hidden");
  syncPaymentPanels();
  tickCountdown();
  openModal("#checkout-modal");
}

function selectedMethod() {
  return document.querySelector('input[name="method"]:checked').value;
}

function syncPaymentPanels() {
  const method = selectedMethod();
  document.querySelectorAll(".pay-panel").forEach((panel) => {
    const active = panel.dataset.method === method;
    panel.classList.toggle("hidden", !active);
    panel.disabled = !active;
  });
  $("#form-error").classList.add("hidden");
}

function validatePayment() {
  const form = $("#payment-form");
  const method = selectedMethod();
  const checks = {
    CARD: [
      ["card_name", (v) => v.trim().length >= 2, "Enter the name on your card."],
      ["card_number", (v) => /^\d{13,19}$/.test(v.replace(/\s/g, "")), "Enter a valid card number."],
      ["card_exp", (v) => /^(0[1-9]|1[0-2])\/\d{2}$/.test(v), "Expiry must be in MM/YY format."],
      ["card_cvv", (v) => /^\d{3,4}$/.test(v), "CVV must be 3 or 4 digits."],
    ],
    UPI: [["upi_id", (v) => /^[\w.-]{2,}@[a-zA-Z]{2,}$/.test(v.trim()), "Enter a valid UPI ID, e.g. name@bank."]],
    WALLET: [],
  }[method];
  form.querySelectorAll("input.invalid").forEach((i) => i.classList.remove("invalid"));
  for (const [name, ok, msg] of checks) {
    const input = form.elements[name];
    if (!ok(input.value)) {
      input.classList.add("invalid");
      input.focus();
      return msg;
    }
  }
  return null;
}

async function submitPayment(e) {
  e.preventDefault();
  if (!state.hold) return;
  const problem = validatePayment();
  if (problem) {
    $("#form-error").textContent = problem;
    $("#form-error").classList.remove("hidden");
    return;
  }
  const btn = $("#pay-btn");
  setButtonLoading(btn, true);
  try {
    const booking = await api.confirmBooking(state.hold.booking.booking_id, selectedMethod());
    clearHold();
    closeModal("#checkout-modal");
    showTicket(booking);
    toast(booking.already_confirmed
      ? { title: "Already confirmed", message: "This booking was paid earlier — you were not charged again.", type: "info" }
      : { title: "Payment successful", message: "Your tickets are confirmed.", type: "success" });
  } catch (err) {
    if (err.status === 410) {
      clearHold();
      closeModal("#checkout-modal");
    }
    errorToast(err, "Payment failed");
  } finally {
    setButtonLoading(btn, false);
    renderSummary();
    await refreshSeats();
  }
}

function showTicket(b) {
  const c = state.concerts.find((x) => x.id === b.concert_id) || state.concert;
  const d = dateParts(c.starts_at);
  const methodLabel = { CARD: "Card", UPI: "UPI", WALLET: "Wallet" }[b.payment_method] || b.payment_method || "—";
  $("#ticket").innerHTML = `
    <div class="ticket-hero" style="background-image:url('${bannerFor(c)}')">
      <span class="ticket-status">${ICONS.check} Booking confirmed</span>
    </div>
    <div class="ticket-body">
      <h3 id="success-title">${esc(b.concert_name)}</h3>
      <p class="card-artist">${esc(c.artist)}</p>
      <div class="ticket-grid">
        <div><label>Date</label><p>${esc(d.long)}</p></div>
        <div><label>Time</label><p>${esc(d.time)}</p></div>
        <div class="tg-full"><label>Venue</label><p>${esc(c.venue)}, ${esc(c.city)}</p></div>
        <div class="tg-full"><label>Seats</label>
          <div class="chips">${b.seats.map((s) => `<span class="seat-chip cat-${s.category}">${esc(s.label)}</span>`).join("")}</div>
        </div>
        <div><label>Amount paid</label><p>${fmtMoney(b.total_amount)}</p></div>
        <div><label>Paid via</label><p>${esc(methodLabel)}</p></div>
        <div class="tg-full"><label>Payment reference</label><code>${esc(b.payment_reference)}</code></div>
      </div>
    </div>
    <div class="perforation" aria-hidden="true"></div>
    <div class="ticket-id">
      <div><label>Booking ID</label><code>${esc(b.booking_id)}</code></div>
      <button class="icon-btn" data-copy="${esc(b.booking_id)}" aria-label="Copy booking ID" title="Copy booking ID">${ICONS.copy}</button>
    </div>`;
  openModal("#success-modal");
}

/* ---------- Lifecycle ---------- */
function startAutoRefresh() {
  clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    if (!document.hidden) refreshSeats();
  }, REFRESH_MS);
}

function stopAutoRefresh() {
  clearInterval(state.refreshTimer);
}

async function restoreHold() {
  const id = sessionStorage.getItem(HOLD_KEY);
  if (!id) return false;
  try {
    const booking = await api.getBooking(id);
    if (booking.status !== "HELD") {
      sessionStorage.removeItem(HOLD_KEY);
      return false;
    }
    state.hold = { booking, expiresAt: Date.now() + booking.expires_in * 1000, duration: booking.expires_in };
    if (routeConcertId() !== booking.concert_id) location.hash = `#/concert/${booking.concert_id}`;
    else await showEvent(booking.concert_id);
    startHold(booking);
    toast({ title: "Welcome back", message: "We restored your active seat reservation.", type: "info" });
    return true;
  } catch {
    sessionStorage.removeItem(HOLD_KEY);
    return false;
  }
}

function bindEvents() {
  window.addEventListener("hashchange", route);

  document.addEventListener("click", async (e) => {
    const action = e.target.closest("[data-action]")?.dataset.action;
    if (action === "retry-concerts") { $("#concert-grid").innerHTML = '<div class="card-skeleton skeleton"></div>'.repeat(3); await loadConcerts(); }
    if (action === "retry-seats") { renderMapSkeleton(); await refreshSeats({ silent: false }); }

    const copy = e.target.closest("[data-copy]");
    if (copy) {
      try {
        await navigator.clipboard.writeText(copy.dataset.copy);
        toast({ title: "Booking ID copied", type: "success", ms: 2500 });
      } catch {
        toast({ title: "Copy failed", message: "Select the booking ID and copy it manually.", type: "warning" });
      }
    }
  });

  const map = $("#seat-map");
  map.addEventListener("click", (e) => {
    const seat = e.target.closest(".seat");
    if (seat) toggleSeat(Number(seat.dataset.id), seat);
  });
  map.addEventListener("mouseover", (e) => {
    const seat = e.target.closest(".seat");
    if (seat) showTip(seat);
  });
  map.addEventListener("mouseleave", hideTip);
  map.addEventListener("focusin", (e) => e.target.matches(".seat") && showTip(e.target));
  map.addEventListener("focusout", hideTip);
  map.addEventListener("scroll", hideTip, { passive: true });
  window.addEventListener("scroll", hideTip, { passive: true });

  $("#selected-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove]");
    if (btn) toggleSeat(Number(btn.dataset.remove));
  });
  $("#primary-btn").addEventListener("click", primaryAction);
  $("#mobile-primary-btn").addEventListener("click", primaryAction);
  $("#release-btn").addEventListener("click", releaseHold);
  $("#refresh-btn").addEventListener("click", async (e) => {
    const btn = e.currentTarget;
    btn.classList.remove("spinning");
    void btn.offsetWidth;
    btn.classList.add("spinning");
    state.mapSignature = "";
    await refreshSeats({ silent: false });
  });

  document.querySelectorAll('input[name="method"]').forEach((r) => r.addEventListener("change", syncPaymentPanels));
  $("#payment-form").addEventListener("submit", submitPayment);
  $("#payment-form").addEventListener("input", (e) => {
    e.target.classList.remove("invalid");
    $("#form-error").classList.add("hidden");
  });
  $("#payment-form").elements.card_number.addEventListener("input", (e) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 16);
    e.target.value = digits.replace(/(\d{4})(?=\d)/g, "$1 ");
  });
  $("#payment-form").elements.card_exp.addEventListener("input", (e) => {
    const digits = e.target.value.replace(/\D/g, "").slice(0, 4);
    e.target.value = digits.length > 2 ? `${digits.slice(0, 2)}/${digits.slice(2)}` : digits;
  });

  $("#browse-more-btn").addEventListener("click", () => {
    closeModal("#success-modal");
    location.hash = "#/";
  });
  document.querySelectorAll(".modal").forEach((modal) => {
    modal.addEventListener("click", (e) => {
      if (e.target === modal || e.target.closest("[data-close]")) modal.classList.add("hidden");
    });
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") document.querySelectorAll(".modal").forEach((m) => m.classList.add("hidden"));
  });
}

(async function init() {
  bindEvents();
  if (!(await restoreHold())) await route();
})();
