"""SQLite connection management, schema initialisation and seed data."""
import os
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

from backend.models import SCHEMA_SQL, BookingStatus, SeatStatus

PROJECT_ROOT = Path(__file__).resolve().parent.parent
DB_PATH = Path(os.getenv("BOOKING_DB_PATH", PROJECT_ROOT / "data" / "booking.db"))


def get_connection(db_path: Path | str | None = None) -> sqlite3.Connection:
    """Open a connection in autocommit mode; transactions are started explicitly."""
    conn = sqlite3.connect(
        str(db_path or DB_PATH),
        timeout=15,
        isolation_level=None,
        check_same_thread=False,
    )
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    conn.execute("PRAGMA busy_timeout = 15000")
    return conn


@contextmanager
def immediate_transaction(conn: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """BEGIN IMMEDIATE takes the write lock up-front, serialising concurrent writers."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
    except BaseException:
        conn.execute("ROLLBACK")
        raise
    else:
        conn.execute("COMMIT")


def get_db() -> Iterator[sqlite3.Connection]:
    """FastAPI dependency: one connection per request."""
    conn = get_connection()
    try:
        yield conn
    finally:
        conn.close()


# Row layout per section: (category, row labels, seats per row)
SEAT_LAYOUT = [
    ("VIP", ["A", "B"], 10),
    ("PREMIUM", ["C", "D", "E"], 12),
    ("STANDARD", ["F", "G", "H", "I"], 14),
]

SEED_CONCERTS = [
    {
        "name": "Neon Nights Live",
        "artist": "Aurora Pulse",
        "venue": "Skyline Arena",
        "city": "Mumbai",
        "starts_at": "2027-01-15T19:30:00+05:30",
        "description": "A synthwave spectacle of lasers, live synths and a sky full of neon.",
        "theme": "neon",
        "prices": {"VIP": 2500, "PREMIUM": 1500, "STANDARD": 800},
        "presold": [],
    },
    {
        "name": "Midnight Echoes Tour",
        "artist": "The Velvet Static",
        "venue": "Palace Grounds",
        "city": "Bengaluru",
        "starts_at": "2027-02-06T20:00:00+05:30",
        "description": "Indie-rock anthems under the stars with a full orchestral encore.",
        "theme": "midnight",
        "prices": {"VIP": 3000, "PREMIUM": 1800, "STANDARD": 950},
        "presold": [("A", 4), ("A", 5), ("C", 7), ("C", 8), ("F", 1)],
    },
    {
        "name": "Electric Monsoon Fest",
        "artist": "DJ Raga Wave",
        "venue": "JLN Stadium",
        "city": "New Delhi",
        "starts_at": "2027-03-20T18:00:00+05:30",
        "description": "Bass-heavy electronic beats fused with classical Indian ragas.",
        "theme": "monsoon",
        "prices": {"VIP": 2200, "PREMIUM": 1200, "STANDARD": 600},
        "presold": [("B", 1), ("B", 2), ("B", 3), ("E", 6), ("H", 10), ("H", 11)],
    },
]


def _seed(conn: sqlite3.Connection) -> None:
    now = time.time()
    for concert in SEED_CONCERTS:
        cur = conn.execute(
            """INSERT INTO concerts (name, artist, venue, city, starts_at, description, theme)
               VALUES (?, ?, ?, ?, ?, ?, ?)""",
            (concert["name"], concert["artist"], concert["venue"], concert["city"],
             concert["starts_at"], concert["description"], concert["theme"]),
        )
        concert_id = cur.lastrowid
        seat_ids: dict[tuple[str, int], tuple[int, int]] = {}
        for order, (category, rows, per_row) in enumerate(SEAT_LAYOUT):
            price = concert["prices"][category]
            cat_id = conn.execute(
                "INSERT INTO seat_categories (concert_id, name, price, sort_order) VALUES (?, ?, ?, ?)",
                (concert_id, category, price, order),
            ).lastrowid
            for row in rows:
                for number in range(1, per_row + 1):
                    seat_id = conn.execute(
                        """INSERT INTO seats (concert_id, category_id, row_label, seat_number)
                           VALUES (?, ?, ?, ?)""",
                        (concert_id, cat_id, row, number),
                    ).lastrowid
                    seat_ids[(row, number)] = (seat_id, price)

        if concert["presold"]:
            booking_id = str(uuid.uuid4())
            sold = [seat_ids[key] for key in concert["presold"]]
            total = sum(price for _, price in sold)
            conn.execute(
                """INSERT INTO bookings (id, concert_id, status, total_amount, created_at, expires_at, confirmed_at)
                   VALUES (?, ?, ?, ?, ?, ?, ?)""",
                (booking_id, concert_id, BookingStatus.CONFIRMED.value, total, now, now, now),
            )
            for seat_id, price in sold:
                conn.execute(
                    "INSERT INTO booking_seats (booking_id, seat_id, price) VALUES (?, ?, ?)",
                    (booking_id, seat_id, price),
                )
                conn.execute(
                    "UPDATE seats SET status = ?, booking_id = ? WHERE id = ?",
                    (SeatStatus.SOLD.value, booking_id, seat_id),
                )
            conn.execute(
                """INSERT INTO payments (booking_id, reference, amount, method, created_at)
                   VALUES (?, ?, ?, 'SEED', ?)""",
                (booking_id, f"PAY-SEED-{concert_id:04d}", total, now),
            )


def init_db(db_path: Path | str | None = None) -> None:
    """Create tables (idempotent) and seed sample data on first run."""
    path = Path(db_path or DB_PATH)
    path.parent.mkdir(parents=True, exist_ok=True)
    conn = get_connection(path)
    try:
        conn.execute("PRAGMA journal_mode = WAL")
        conn.executescript(SCHEMA_SQL)
        with immediate_transaction(conn):
            if conn.execute("SELECT COUNT(*) FROM concerts").fetchone()[0] == 0:
                _seed(conn)
    finally:
        conn.close()
