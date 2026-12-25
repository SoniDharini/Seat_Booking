"""Hold expiry: releases seats whose reservation window has elapsed."""
import asyncio
import logging
import sqlite3
import time

from backend.database import get_connection, immediate_transaction
from backend.models import BookingStatus, SeatStatus

logger = logging.getLogger("expiry")

SWEEP_INTERVAL_SECONDS = 2


def release_expired_holds(conn: sqlite3.Connection, now: float | None = None) -> int:
    """Expire stale HELD bookings and free their seats. Caller must hold a write transaction."""
    now = time.time() if now is None else now
    conn.execute(
        "UPDATE bookings SET status = ? WHERE status = ? AND expires_at <= ?",
        (BookingStatus.EXPIRED.value, BookingStatus.HELD.value, now),
    )
    cur = conn.execute(
        """UPDATE seats SET status = ?, booking_id = NULL, hold_expires_at = NULL
           WHERE status = ? AND hold_expires_at <= ?""",
        (SeatStatus.AVAILABLE.value, SeatStatus.HELD.value, now),
    )
    return cur.rowcount


def sweep_expired(conn: sqlite3.Connection | None = None) -> int:
    """Run one expiry pass in its own IMMEDIATE transaction."""
    own = conn is None
    conn = conn or get_connection()
    try:
        with immediate_transaction(conn):
            return release_expired_holds(conn)
    finally:
        if own:
            conn.close()


async def expiry_loop(interval: float = SWEEP_INTERVAL_SECONDS) -> None:
    """Background task that proactively frees expired holds."""
    while True:
        try:
            released = await asyncio.to_thread(sweep_expired)
            if released:
                logger.info("Released %d expired seat hold(s)", released)
        except Exception:  # keep the sweeper alive on transient lock errors
            logger.exception("Expiry sweep failed")
        await asyncio.sleep(interval)
