/* Thin wrapper over the booking REST API. */
class ApiError extends Error {
  constructor(status, body) {
    super(ApiError.messageFrom(status, body));
    this.status = status;
    this.body = body || {};
  }

  static messageFrom(status, body) {
    if (body && typeof body.detail === "string") return body.detail;
    if (body && Array.isArray(body.detail)) return body.detail.map((d) => d.msg).join("; ");
    if (status === 0) return "Cannot reach the server. Check your connection.";
    return `Request failed (HTTP ${status}).`;
  }
}

const api = {
  async request(path, options = {}) {
    let res;
    try {
      res = await fetch(path, {
        headers: { "Content-Type": "application/json" },
        ...options,
        body: options.body ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      throw new ApiError(0);
    }
    const body = await res.json().catch(() => null);
    if (!res.ok) throw new ApiError(res.status, body);
    return body;
  },

  listConcerts: () => api.request("/api/concerts"),
  getSeats: (concertId) => api.request(`/api/concerts/${concertId}/seats`),
  holdSeats: (concertId, seatIds) =>
    api.request("/api/bookings/hold", { method: "POST", body: { concert_id: concertId, seat_ids: seatIds } }),
  confirmBooking: (bookingId, paymentMethod) =>
    api.request("/api/bookings/confirm", { method: "POST", body: { booking_id: bookingId, payment_method: paymentMethod } }),
  getBooking: (bookingId) => api.request(`/api/bookings/${bookingId}`),
  cancelBooking: (bookingId) => api.request(`/api/bookings/${bookingId}`, { method: "DELETE" }),
};
