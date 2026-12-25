/* PulsePass booking UI: concert list, live seat map, holds, countdown and simulated checkout. */
const REFRESH_MS = 4000;
const HOLD_KEY = "pulsepass.activeHold";
const CATEGORY_LABEL = { VIP: "VIP", PREMIUM: "Premium", STANDARD: "Standard" };

const state = {
  concerts: [],
  concert: null,
  seats: new Map(),
  selected: new Set(),
  hold: null, // { booking, expiresAt }
  refreshTimer: null,
  countdownTimer: null,
};

const $ = (sel) => document.querySelector(sel);
const inr = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 });
const fmtMoney = (n) => inr.format(n);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtClock = (secs) => `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}`;
const fmtDate = (iso) =>
  new Date(iso).toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/* ---------- UI helpers ---------- */
function toast(message, type = "info", ms = 4200) {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = message;
  $("#toasts").appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, ms);
}

function setLoading(on) { $("#loader").classList.toggle("hidden", !on); }

function setButtonLoading(btn, on) {
  btn.classList.toggle("is-loading", on);
  btn.disabled = on;
}

function openModal(id) { $(id).classList.remove("hidden"); }
function closeModal(id) { $(id).classList.add("hidden"); }

/* ---------- Concerts ---------- */
async function loadConcerts() {
  try {
    state.concerts = await api.listConcerts();
    renderConcerts();
  } catch (err) {
    $("#concert-grid").innerHTML = `<div class="error-state">Could not load concerts. ${esc(err.message)}
      <br/><button class="btn btn-ghost" onclick="loadConcerts()">Retry</button></div>`;
  }
}

function renderConcerts() {
  $("#concert-grid").innerHTML = state.concerts.map((c) => {
    const low = c.available_seats < c.total_seats * 0.2;
    return `
      <article class="concert-card ${state.concert?.id === c.id ? "active" : ""}" tabindex="0" data-id="${c.id}">
        <div class="card-banner theme-${esc(c.theme)}"><span class="card-date">${esc(fmtDate(c.starts_at))}</span></div>
        <div class="card-body">
          <h3>${esc(c.name)}</h3>
          <p class="card-artist">${esc(c.artist)}</p>
          <p class="card-venue">${esc(c.venue)}, ${esc(c.city)}</p>
          <div class="card-foot">
            <span class="price-from"><span class="muted">From </span><strong>${fmtMoney(c.min_price)}</strong></span>
            <span class="avail-pill ${low ? "low" : ""}">${c.available_seats} / ${c.total_seats} left</span>
          </div>
        </div>
      </article>`;
  }).join("");
}

async function selectConcert(id) {
  if (state.hold && state.hold.booking.concert_id !== id) {
    toast("Finish or release your current hold before switching concerts.", "warning");
    return;
  }
  const concert = state.concerts.find((c) => c.id === id);
  if (!concert) return;
  if (state.concert?.id !== id) state.selected.clear();
  state.concert = concert;
  renderConcerts();
  renderBanner();
  $("#booking").classList.remove("hidden");
  setLoading(true);
  await refreshSeats();
  setLoading(false);
  $("#booking").scrollIntoView({ behavior: "smooth" });
  startAutoRefresh();
}

function renderBanner() {
  const c = state.concert;
  const prices = c.categories.map((k) => `${CATEGORY_LABEL[k.name]} ${fmtMoney(k.price)}`).join(" · ");
  const banner = $("#concert-banner");
  banner.className = `concert-banner theme-${c.theme}`;
  banner.innerHTML = `
    <p class="eyebrow">${esc(c.artist)}</p>
    <h2>${esc(c.name)}</h2>
    <div class="meta"><span>📅 ${esc(fmtDate(c.starts_at))}</span><span>📍 ${esc(c.venue)}, ${esc(c.city)}</span><span>🎟 ${esc(prices)}</span></div>
    <p class="desc">${esc(c.description)}</p>`;
}

/* ---------- Seat map ---------- */
async function refreshSeats({ silent = true } = {}) {
  if (!state.concert) return;
  try {
    const data = await api.getSeats(state.concert.id);
    state.seats = new Map(data.seats.map((s) => [s.id, s]));
    const lost = [...state.selected].filter((id) => state.seats.get(id)?.status !== "AVAILABLE");
    if (lost.length) {
      lost.forEach((id) => state.selected.delete(id));
      const labels = lost.map((id) => state.seats.get(id)?.label).join(", ");
      toast(`Seat ${labels} was just taken by someone else.`, "warning");
    }
    renderSeatMap();
    renderSummary();
  } catch (err) {
    if (!silent) toast(err.message, "error");
  }
}

function seatClass(seat) {
  const mine = state.hold?.booking.seats.some((s) => s.id === seat.id);
  if (mine && seat.status === "HELD") return "mine";
  if (seat.status === "AVAILABLE") return state.selected.has(seat.id) ? "selected" : "available";
  return seat.status.toLowerCase();
}

function renderSeatMap() {
  const sections = new Map();
  for (const seat of state.seats.values()) {
    if (!sections.has(seat.category)) sections.set(seat.category, new Map());
    const rows = sections.get(seat.category);
    if (!rows.has(seat.row)) rows.set(seat.row, []);
    rows.get(seat.row).push(seat);
  }

  let html = "";
  for (const [category, rows] of sections) {
    const price = rows.values().next().value[0].price;
    html += `<div class="seat-section section-${category}">
      <div class="section-label">${CATEGORY_LABEL[category]} <small>${fmtMoney(price)}</small></div>`;
    for (const [row, seats] of rows) {
      const mid = Math.ceil(seats.length / 2);
      html += `<div class="seat-row"><span class="row-label">${row}</span>`;
      seats.forEach((s, i) => {
        if (i === mid) html += `<span class="aisle"></span>`;
        const cls = seatClass(s);
        const disabled = cls === "held" || cls === "sold" ? "disabled" : "";
        html += `<button class="seat cat-${category} ${cls}" data-id="${s.id}" ${disabled}
          title="${s.label} · ${CATEGORY_LABEL[category]} · ${fmtMoney(s.price)} · ${cls === "mine" ? "your hold" : s.status.toLowerCase()}"
          aria-label="Seat ${s.label}, ${cls}">${s.number}</button>`;
      });
      html += `<span class="row-label">${row}</span></div>`;
    }
    html += `</div>`;
  }
  $("#seat-map").innerHTML = html;
}

function toggleSeat(id) {
  if (state.hold) {
    toast("Your seats are on hold. Pay or release the hold to change them.", "warning");
    return;
  }
  const seat = state.seats.get(id);
  if (!seat || seat.status !== "AVAILABLE") return;
  if (state.selected.has(id)) {
    state.selected.delete(id);
  } else {
    if (state.selected.size >= 10) return toast("You can select up to 10 seats per booking.", "warning");
    state.selected.add(id);
  }
  renderSeatMap();
  renderSummary();
}

/* ---------- Summary & hold ---------- */
function renderSummary() {
  const held = state.hold?.booking;
  const items = held
    ? held.seats
    : [...state.selected].map((id) => state.seats.get(id)).filter(Boolean);
  const total = held ? held.total_amount : items.reduce((sum, s) => sum + s.price, 0);

  $("#selected-list").innerHTML = items.length
    ? items.map((s) => `
        <li>
          <span><span class="seat-tag">${s.label}</span><span class="cat-badge ${s.category}">${CATEGORY_LABEL[s.category]}</span></span>
          <span>${fmtMoney(s.price)}${held ? "" : `<button class="remove-seat" data-remove="${s.id}" aria-label="Remove ${s.label}">×</button>`}</span>
        </li>`).join("")
    : `<li class="empty">Tap available seats on the map to add them here.</li>`;

  $("#total-price").textContent = fmtMoney(total);
  $("#hold-banner").classList.toggle("hidden", !held);
  $("#hold-btn").classList.toggle("hidden", !!held);
  $("#hold-btn").disabled = !items.length;
  $("#hold-btn").textContent = items.length ? `Reserve ${items.length} seat${items.length > 1 ? "s" : ""}` : "Reserve seats";
  $("#pay-btn").classList.toggle("hidden", !held);
  $("#release-btn").classList.toggle("hidden", !held);
  if (held) {
    $("#pay-btn").textContent = `Pay ${fmtMoney(total)}`;
    $("#confirm-pay-btn").textContent = `Pay ${fmtMoney(total)}`;
  }
}

async function holdSelected() {
  const ids = [...state.selected];
  if (!ids.length) return;
  const btn = $("#hold-btn");
  let conflicted = [];
  setButtonLoading(btn, true);
  try {
    const booking = await api.holdSeats(state.concert.id, ids);
    state.selected.clear();
    startHold(booking);
    toast(`Reserved ${booking.seats.length} seat(s) for ${fmtClock(booking.expires_in)}. Total ${fmtMoney(booking.total_amount)}.`, "success");
  } catch (err) {
    if (err.status === 409) {
      conflicted = err.body.seat_ids || [];
      conflicted.forEach((id) => state.selected.delete(id));
      toast(`${err.message} Please pick different seats.`, "error");
    } else {
      toast(err.message, "error");
    }
  } finally {
    setButtonLoading(btn, false);
    await refreshSeats();
    conflicted.forEach((id) => document.querySelector(`.seat[data-id="${id}"]`)?.classList.add("flash"));
  }
}

function startHold(booking) {
  state.hold = { booking, expiresAt: Date.now() + booking.expires_in * 1000 };
  sessionStorage.setItem(HOLD_KEY, booking.booking_id);
  clearInterval(state.countdownTimer);
  tickCountdown();
  state.countdownTimer = setInterval(tickCountdown, 250);
  renderSeatMap();
  renderSummary();
}

function clearHold() {
  state.hold = null;
  sessionStorage.removeItem(HOLD_KEY);
  clearInterval(state.countdownTimer);
  renderSummary();
}

function tickCountdown() {
  if (!state.hold) return;
  const left = Math.max(0, Math.ceil((state.hold.expiresAt - Date.now()) / 1000));
  const text = fmtClock(left);
  for (const el of [$("#countdown"), $("#modal-countdown")]) {
    el.textContent = text;
    el.classList.toggle("urgent", left <= 20);
  }
  if (left === 0) onHoldExpired();
}

async function onHoldExpired() {
  const id = state.hold.booking.booking_id;
  clearInterval(state.countdownTimer);
  let booking = null;
  try { booking = await api.getBooking(id); } catch { /* treat as expired */ }
  clearHold();
  closeModal("#payment-modal");
  if (booking?.status === "CONFIRMED") {
    showTicket(booking);
  } else {
    toast("Your reservation expired and the seats were released.", "warning", 6000);
  }
  await refreshSeats();
  loadConcerts();
}

async function releaseHold() {
  if (!state.hold) return;
  const btn = $("#release-btn");
  setButtonLoading(btn, true);
  try {
    await api.cancelBooking(state.hold.booking.booking_id);
    toast("Hold released. The seats are available again.", "info");
  } catch (err) {
    toast(err.message, "error");
  } finally {
    setButtonLoading(btn, false);
    clearHold();
    await refreshSeats();
    loadConcerts();
  }
}

/* ---------- Payment ---------- */
async function submitPayment(e) {
  e.preventDefault();
  if (!state.hold) return;
  const btn = $("#confirm-pay-btn");
  const method = document.querySelector('input[name="method"]:checked').value;
  setButtonLoading(btn, true);
  try {
    const booking = await api.confirmBooking(state.hold.booking.booking_id, method);
    clearHold();
    closeModal("#payment-modal");
    showTicket(booking);
    toast(booking.already_confirmed ? "Booking was already confirmed. No duplicate charge." : "Payment successful!", "success");
  } catch (err) {
    if (err.status === 410) {
      clearHold();
      closeModal("#payment-modal");
      toast(err.message, "error", 6000);
    } else {
      toast(err.message, "error");
    }
  } finally {
    setButtonLoading(btn, false);
    if (state.hold) btn.textContent = `Pay ${fmtMoney(state.hold.booking.total_amount)}`;
    await refreshSeats();
    loadConcerts();
  }
}

function showTicket(b) {
  $("#ticket").innerHTML = `
    <div><span>Concert</span><strong>${esc(b.concert_name)}</strong></div>
    <div><span>Seats</span><strong>${b.seats.map((s) => s.label).join(", ")}</strong></div>
    <div><span>Amount paid</span><strong>${fmtMoney(b.total_amount)}</strong></div>
    <div><span>Status</span><strong>${b.status}</strong></div>
    <div><span>Payment ref</span><code>${esc(b.payment_reference)}</code></div>
    <div><span>Booking ID</span><code>${esc(b.booking_id)}</code></div>`;
  openModal("#success-modal");
}

/* ---------- Lifecycle ---------- */
function startAutoRefresh() {
  clearInterval(state.refreshTimer);
  state.refreshTimer = setInterval(() => {
    if (!document.hidden) refreshSeats();
  }, REFRESH_MS);
}

async function restoreHold() {
  const id = sessionStorage.getItem(HOLD_KEY);
  if (!id) return;
  try {
    const booking = await api.getBooking(id);
    if (booking.status !== "HELD") return sessionStorage.removeItem(HOLD_KEY);
    state.hold = { booking, expiresAt: Date.now() + booking.expires_in * 1000 };
    await selectConcert(booking.concert_id);
    startHold(booking);
    toast("Restored your active reservation.", "info");
  } catch {
    sessionStorage.removeItem(HOLD_KEY);
  }
}

function bindEvents() {
  $("#concert-grid").addEventListener("click", (e) => {
    const card = e.target.closest(".concert-card");
    if (card) selectConcert(Number(card.dataset.id));
  });
  $("#concert-grid").addEventListener("keydown", (e) => {
    const card = e.target.closest(".concert-card");
    if (card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); selectConcert(Number(card.dataset.id)); }
  });
  $("#seat-map").addEventListener("click", (e) => {
    const seat = e.target.closest(".seat");
    if (seat) toggleSeat(Number(seat.dataset.id));
  });
  $("#selected-list").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove]");
    if (btn) toggleSeat(Number(btn.dataset.remove));
  });
  $("#hold-btn").addEventListener("click", holdSelected);
  $("#release-btn").addEventListener("click", releaseHold);
  $("#pay-btn").addEventListener("click", () => openModal("#payment-modal"));
  $("#payment-form").addEventListener("submit", submitPayment);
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
  await loadConcerts();
  await restoreHold();
})();
