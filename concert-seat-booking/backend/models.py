"""Domain enums and the SQLite schema definition."""
from enum import Enum


class SeatStatus(str, Enum):
    AVAILABLE = "AVAILABLE"
    HELD = "HELD"
    SOLD = "SOLD"


class BookingStatus(str, Enum):
    HELD = "HELD"
    CONFIRMED = "CONFIRMED"
    EXPIRED = "EXPIRED"
    CANCELLED = "CANCELLED"


class SeatCategory(str, Enum):
    VIP = "VIP"
    PREMIUM = "PREMIUM"
    STANDARD = "STANDARD"


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS concerts (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    name         TEXT    NOT NULL,
    artist       TEXT    NOT NULL,
    venue        TEXT    NOT NULL,
    city         TEXT    NOT NULL,
    starts_at    TEXT    NOT NULL,
    description  TEXT    NOT NULL DEFAULT '',
    theme        TEXT    NOT NULL DEFAULT 'neon',
    UNIQUE (name, starts_at)
);

CREATE TABLE IF NOT EXISTS seat_categories (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    concert_id  INTEGER NOT NULL REFERENCES concerts(id) ON DELETE CASCADE,
    name        TEXT    NOT NULL CHECK (name IN ('VIP', 'PREMIUM', 'STANDARD')),
    price       INTEGER NOT NULL CHECK (price > 0),
    sort_order  INTEGER NOT NULL,
    UNIQUE (concert_id, name)
);

CREATE TABLE IF NOT EXISTS bookings (
    id            TEXT    PRIMARY KEY,
    concert_id    INTEGER NOT NULL REFERENCES concerts(id),
    status        TEXT    NOT NULL CHECK (status IN ('HELD', 'CONFIRMED', 'EXPIRED', 'CANCELLED')),
    total_amount  INTEGER NOT NULL CHECK (total_amount >= 0),
    created_at    REAL    NOT NULL,
    expires_at    REAL    NOT NULL,
    confirmed_at  REAL
);

CREATE TABLE IF NOT EXISTS seats (
    id               INTEGER PRIMARY KEY AUTOINCREMENT,
    concert_id       INTEGER NOT NULL REFERENCES concerts(id) ON DELETE CASCADE,
    category_id      INTEGER NOT NULL REFERENCES seat_categories(id),
    row_label        TEXT    NOT NULL,
    seat_number      INTEGER NOT NULL,
    status           TEXT    NOT NULL DEFAULT 'AVAILABLE'
                             CHECK (status IN ('AVAILABLE', 'HELD', 'SOLD')),
    booking_id       TEXT    REFERENCES bookings(id),
    hold_expires_at  REAL,
    UNIQUE (concert_id, row_label, seat_number),
    CHECK ((status = 'AVAILABLE' AND booking_id IS NULL)
        OR (status <> 'AVAILABLE' AND booking_id IS NOT NULL))
);

CREATE TABLE IF NOT EXISTS booking_seats (
    booking_id  TEXT    NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
    seat_id     INTEGER NOT NULL REFERENCES seats(id),
    price       INTEGER NOT NULL CHECK (price > 0),
    PRIMARY KEY (booking_id, seat_id)
);

CREATE TABLE IF NOT EXISTS payments (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    booking_id  TEXT    NOT NULL UNIQUE REFERENCES bookings(id),
    reference   TEXT    NOT NULL UNIQUE,
    amount      INTEGER NOT NULL CHECK (amount >= 0),
    method      TEXT    NOT NULL,
    created_at  REAL    NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_seats_concert_status ON seats (concert_id, status);
CREATE INDEX IF NOT EXISTS idx_seats_hold_expiry    ON seats (status, hold_expires_at);
CREATE INDEX IF NOT EXISTS idx_seats_booking        ON seats (booking_id);
CREATE INDEX IF NOT EXISTS idx_bookings_expiry      ON bookings (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_booking_seats_seat   ON booking_seats (seat_id);
"""
