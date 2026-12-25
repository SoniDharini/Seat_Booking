"""End-to-end tests for holds, payment, concurrency and expiry."""
import sys
import threading
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend import database  # noqa: E402
from backend.main import app  # noqa: E402
from backend.services import booking_service  # noqa: E402


@pytest.fixture()
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    with TestClient(app) as c:
        yield c


def premium_seats(client, concert_id=1, count=2):
    seats = client.get(f"/api/concerts/{concert_id}/seats").json()["seats"]
    return [s for s in seats if s["category"] == "PREMIUM" and s["status"] == "AVAILABLE"][:count]


def seat_status(client, seat_id, concert_id=1):
    seats = client.get(f"/api/concerts/{concert_id}/seats").json()["seats"]
    return next(s["status"] for s in seats if s["id"] == seat_id)


def force_expire(booking_id):
    conn = database.get_connection()
    with database.immediate_transaction(conn):
        past = time.time() - 1
        conn.execute("UPDATE bookings SET expires_at = ? WHERE id = ?", (past, booking_id))
        conn.execute("UPDATE seats SET hold_expires_at = ? WHERE booking_id = ?", (past, booking_id))
    conn.close()


def test_list_concerts_seeded(client):
    concerts = client.get("/api/concerts").json()
    assert len(concerts) == 3
    neon = next(c for c in concerts if c["name"] == "Neon Nights Live")
    prices = {c["name"]: c["price"] for c in neon["categories"]}
    assert prices == {"VIP": 2500, "PREMIUM": 1500, "STANDARD": 800}


def test_hold_two_premium_seats_and_pay(client):
    seats = premium_seats(client)
    res = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [s["id"] for s in seats]})
    assert res.status_code == 201
    body = res.json()
    assert body["status"] == "HELD"
    assert body["total_amount"] == 3000
    assert 115 <= body["expires_in"] <= 120
    assert all(seat_status(client, s["id"]) == "HELD" for s in seats)

    paid = client.post("/api/bookings/confirm", json={"booking_id": body["booking_id"]})
    assert paid.status_code == 200
    assert paid.json()["status"] == "CONFIRMED"
    assert paid.json()["payment_reference"].startswith("PAY-")
    assert all(seat_status(client, s["id"]) == "SOLD" for s in seats)

    fetched = client.get(f"/api/bookings/{body['booking_id']}").json()
    assert fetched["status"] == "CONFIRMED"


def test_same_seat_conflict_returns_409(client):
    seat = premium_seats(client, count=1)[0]
    first = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]})
    second = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]})
    assert first.status_code == 201
    assert second.status_code == 409
    assert second.json()["seat_ids"] == [seat["id"]]


def test_hold_is_all_or_nothing(client):
    a, b = premium_seats(client)
    assert client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [b["id"]]}).status_code == 201
    res = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [a["id"], b["id"]]})
    assert res.status_code == 409
    assert seat_status(client, a["id"]) == "AVAILABLE"


def test_concurrent_holds_only_one_wins(client):
    seat_id = premium_seats(client, count=1)[0]["id"]
    workers = 12
    barrier = threading.Barrier(workers)
    results = []

    def attempt():
        conn = database.get_connection()
        barrier.wait()
        try:
            booking_service.hold_seats(conn, 1, [seat_id])
            results.append(201)
        except booking_service.BookingError as exc:
            results.append(exc.status_code)
        finally:
            conn.close()

    threads = [threading.Thread(target=attempt) for _ in range(workers)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert results.count(201) == 1
    assert results.count(409) == workers - 1


def test_expired_hold_releases_seats_and_cannot_be_paid(client):
    seats = premium_seats(client)
    booking = client.post(
        "/api/bookings/hold", json={"concert_id": 1, "seat_ids": [s["id"] for s in seats]}
    ).json()
    force_expire(booking["booking_id"])

    assert all(seat_status(client, s["id"]) == "AVAILABLE" for s in seats)
    assert client.get(f"/api/bookings/{booking['booking_id']}").json()["status"] == "EXPIRED"

    res = client.post("/api/bookings/confirm", json={"booking_id": booking["booking_id"]})
    assert res.status_code == 410
    assert res.json()["error"] == "BOOKING_EXPIRED"


def test_expired_hold_rejected_even_before_sweep(client):
    seat = premium_seats(client, count=1)[0]
    booking = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]}).json()
    force_expire(booking["booking_id"])
    res = client.post("/api/bookings/confirm", json={"booking_id": booking["booking_id"]})
    assert res.status_code == 410
    assert seat_status(client, seat["id"]) == "AVAILABLE"


def test_repeated_confirmation_is_idempotent(client):
    seat = premium_seats(client, count=1)[0]
    booking = client.post("/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]}).json()
    first = client.post("/api/bookings/confirm", json={"booking_id": booking["booking_id"]}).json()
    second = client.post("/api/bookings/confirm", json={"booking_id": booking["booking_id"]}).json()
    assert first["already_confirmed"] is False
    assert second["already_confirmed"] is True
    assert first["payment_reference"] == second["payment_reference"]

    conn = database.get_connection()
    count = conn.execute(
        "SELECT COUNT(*) FROM payments WHERE booking_id = ?", (booking["booking_id"],)
    ).fetchone()[0]
    conn.close()
    assert count == 1


def test_concurrent_confirmations_create_single_payment(client):
    seat = premium_seats(client, count=1)[0]
    booking_id = client.post(
        "/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]}
    ).json()["booking_id"]
    barrier = threading.Barrier(8)
    refs = []

    def pay():
        conn = database.get_connection()
        barrier.wait()
        refs.append(booking_service.confirm_booking(conn, booking_id, "CARD")["payment_reference"])
        conn.close()

    threads = [threading.Thread(target=pay) for _ in range(8)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert len(set(refs)) == 1


def test_cancel_releases_seats(client):
    seat = premium_seats(client, count=1)[0]
    booking_id = client.post(
        "/api/bookings/hold", json={"concert_id": 1, "seat_ids": [seat["id"]]}
    ).json()["booking_id"]
    assert client.delete(f"/api/bookings/{booking_id}").json()["status"] == "CANCELLED"
    assert seat_status(client, seat["id"]) == "AVAILABLE"


@pytest.mark.parametrize(
    "payload, status",
    [
        ({"concert_id": 1, "seat_ids": []}, 422),
        ({"concert_id": 1, "seat_ids": [21, 21]}, 400),
        ({"concert_id": 1, "seat_ids": [999999]}, 404),
        ({"concert_id": 2, "seat_ids": [1]}, 404),
        ({"concert_id": 999, "seat_ids": [1]}, 404),
    ],
)
def test_invalid_hold_requests(client, payload, status):
    assert client.post("/api/bookings/hold", json=payload).status_code == status


def test_unknown_booking_returns_404(client):
    assert client.get("/api/bookings/does-not-exist").status_code == 404
    assert client.post("/api/bookings/confirm", json={"booking_id": "nope"}).status_code == 404
