"""Core booking rules: atomic holds, idempotent payment confirmation and cancellation."""
import os
import sqlite3
import time
import uuid
from datetime import datetime, timezone

from backend.database import immediate_transaction
from backend.models import BookingStatus, SeatStatus
from backend.services.expiry_service import release_expired_holds, sweep_expired

HOLD_SECONDS = int(os.getenv("HOLD_SECONDS", "120"))
MAX_SEATS_PER_BOOKING = 10


class BookingError(Exception):
    status_code = 400
    code = "BOOKING_ERROR"

    def __init__(self, message: str, **details):
        super().__init__(message)
        self.message = message
        self.details = details


class NotFoundError(BookingError):
    status_code = 404
    code = "NOT_FOUND"


class SeatConflictError(BookingError):
    status_code = 409
    code = "SEAT_UNAVAILABLE"


class InvalidStateError(BookingError):
    status_code = 409
    code = "INVALID_BOOKING_STATE"


class BookingExpiredError(BookingError):
    status_code = 410
    code = "BOOKING_EXPIRED"


def _iso(ts: float | None) -> str | None:
    return datetime.fromtimestamp(ts, tz=timezone.utc).isoformat() if ts else None


def _seat_label(row: sqlite3.Row) -> str:
    return f"{row['row_label']}{row['seat_number']}"


def hold_seats(conn: sqlite3.Connection, concert_id: int, seat_ids: list[int]) -> dict:
    """Reserve all requested seats or none of them."""
    if len(set(seat_ids)) != len(seat_ids):
        raise BookingError("Duplicate seat ids in request.")
    if not 1 <= len(seat_ids) <= MAX_SEATS_PER_BOOKING:
        raise BookingError(f"Select between 1 and {MAX_SEATS_PER_BOOKING} seats.")

    placeholders = ",".join("?" * len(seat_ids))
    with immediate_transaction(conn):
        now = time.time()
        release_expired_holds(conn, now)

        if not conn.execute("SELECT 1 FROM concerts WHERE id = ?", (concert_id,)).fetchone():
            raise NotFoundError(f"Concert {concert_id} not found.")

        rows = conn.execute(
            f"""SELECT s.id, s.row_label, s.seat_number, s.status, c.price
                FROM seats s JOIN seat_categories c ON c.id = s.category_id
                WHERE s.concert_id = ? AND s.id IN ({placeholders})""",
            (concert_id, *seat_ids),
        ).fetchall()

        found = {r["id"] for r in rows}
        missing = [sid for sid in seat_ids if sid not in found]
        if missing:
            raise NotFoundError("Some seats do not exist for this concert.", seat_ids=missing)

        taken = [r for r in rows if r["status"] != SeatStatus.AVAILABLE.value]
        if taken:
            labels = ", ".join(_seat_label(r) for r in taken)
            raise SeatConflictError(
                f"Seat(s) {labels} are no longer available.",
                seat_ids=[r["id"] for r in taken],
            )

        booking_id = str(uuid.uuid4())
        expires_at = now + HOLD_SECONDS
        total = sum(r["price"] for r in rows)
        conn.execute(
            """INSERT INTO bookings (id, concert_id, status, total_amount, created_at, expires_at)
               VALUES (?, ?, ?, ?, ?, ?)""",
            (booking_id, concert_id, BookingStatus.HELD.value, total, now, expires_at),
        )
        conn.executemany(
            "INSERT INTO booking_seats (booking_id, seat_id, price) VALUES (?, ?, ?)",
            [(booking_id, r["id"], r["price"]) for r in rows],
        )
        # The status guard makes the update itself a compare-and-set.
        cur = conn.execute(
            f"""UPDATE seats SET status = ?, booking_id = ?, hold_expires_at = ?
                WHERE id IN ({placeholders}) AND status = ?""",
            (SeatStatus.HELD.value, booking_id, expires_at, *seat_ids, SeatStatus.AVAILABLE.value),
        )
        if cur.rowcount != len(seat_ids):
            raise SeatConflictError("One or more seats were taken by another customer.")

    return get_booking(conn, booking_id, sweep=False)


def confirm_booking(conn: sqlite3.Connection, booking_id: str, payment_method: str) -> dict:
    """Simulate payment. Repeated calls return the original confirmation without a new payment."""
    already_confirmed = False
    expired = False
    with immediate_transaction(conn):
        now = time.time()
        booking = conn.execute("SELECT * FROM bookings WHERE id = ?", (booking_id,)).fetchone()
        if not booking:
            raise NotFoundError(f"Booking {booking_id} not found.")

        status = booking["status"]
        if status == BookingStatus.CONFIRMED.value:
            already_confirmed = True
        elif status == BookingStatus.HELD.value and booking["expires_at"] <= now:
            release_expired_holds(conn, now)
            expired = True
        elif status == BookingStatus.HELD.value:
            seat_count = conn.execute(
                "SELECT COUNT(*) FROM booking_seats WHERE booking_id = ?", (booking_id,)
            ).fetchone()[0]
            cur = conn.execute(
                """UPDATE seats SET status = ?, hold_expires_at = NULL
                   WHERE booking_id = ? AND status = ?""",
                (SeatStatus.SOLD.value, booking_id, SeatStatus.HELD.value),
            )
            if cur.rowcount != seat_count:
                raise InvalidStateError("Held seats are no longer attached to this booking.")
            conn.execute(
                """INSERT INTO payments (booking_id, reference, amount, method, created_at)
                   VALUES (?, ?, ?, ?, ?)""",
                (booking_id, f"PAY-{uuid.uuid4().hex[:12].upper()}",
                 booking["total_amount"], payment_method, now),
            )
            conn.execute(
                "UPDATE bookings SET status = ?, confirmed_at = ? WHERE id = ?",
                (BookingStatus.CONFIRMED.value, now, booking_id),
            )
        elif status == BookingStatus.EXPIRED.value:
            expired = True
        else:
            raise InvalidStateError(f"Booking is {status.lower()} and cannot be paid for.")

    if expired:
        raise BookingExpiredError(
            "This reservation has expired and its seats were released. Please select seats again."
        )
    result = get_booking(conn, booking_id, sweep=False)
    result["already_confirmed"] = already_confirmed
    return result


def cancel_booking(conn: sqlite3.Connection, booking_id: str) -> dict:
    """Release a held booking early. Cancelling an inactive booking is a no-op."""
    with immediate_transaction(conn):
        now = time.time()
        release_expired_holds(conn, now)
        booking = conn.execute("SELECT status FROM bookings WHERE id = ?", (booking_id,)).fetchone()
        if not booking:
            raise NotFoundError(f"Booking {booking_id} not found.")
        if booking["status"] == BookingStatus.CONFIRMED.value:
            raise InvalidStateError("Confirmed bookings cannot be cancelled.")
        if booking["status"] == BookingStatus.HELD.value:
            conn.execute(
                "UPDATE bookings SET status = ? WHERE id = ?",
                (BookingStatus.CANCELLED.value, booking_id),
            )
            conn.execute(
                """UPDATE seats SET status = ?, booking_id = NULL, hold_expires_at = NULL
                   WHERE booking_id = ? AND status = ?""",
                (SeatStatus.AVAILABLE.value, booking_id, SeatStatus.HELD.value),
            )
    return get_booking(conn, booking_id, sweep=False)


def get_booking(conn: sqlite3.Connection, booking_id: str, sweep: bool = True) -> dict:
    if sweep:
        sweep_expired(conn)
    booking = conn.execute(
        """SELECT b.*, c.name AS concert_name, p.reference AS payment_reference,
                  p.method AS payment_method
           FROM bookings b
           JOIN concerts c ON c.id = b.concert_id
           LEFT JOIN payments p ON p.booking_id = b.id
           WHERE b.id = ?""",
        (booking_id,),
    ).fetchone()
    if not booking:
        raise NotFoundError(f"Booking {booking_id} not found.")

    seats = conn.execute(
        """SELECT s.id, s.row_label, s.seat_number, c.name AS category, bs.price
           FROM booking_seats bs
           JOIN seats s ON s.id = bs.seat_id
           JOIN seat_categories c ON c.id = s.category_id
           WHERE bs.booking_id = ?
           ORDER BY s.row_label, s.seat_number""",
        (booking_id,),
    ).fetchall()

    is_held = booking["status"] == BookingStatus.HELD.value
    expires_in = max(0, int(round(booking["expires_at"] - time.time()))) if is_held else 0
    return {
        "booking_id": booking["id"],
        "concert_id": booking["concert_id"],
        "concert_name": booking["concert_name"],
        "status": booking["status"],
        "total_amount": booking["total_amount"],
        "expires_in": expires_in,
        "expires_at": _iso(booking["expires_at"]) if is_held else None,
        "created_at": _iso(booking["created_at"]),
        "confirmed_at": _iso(booking["confirmed_at"]),
        "payment_reference": booking["payment_reference"],
        "payment_method": booking["payment_method"],
        "seats": [
            {
                "id": s["id"],
                "label": _seat_label(s),
                "category": s["category"],
                "price": s["price"],
            }
            for s in seats
        ],
    }
