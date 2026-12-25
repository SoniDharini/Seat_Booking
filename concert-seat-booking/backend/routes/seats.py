import sqlite3

from fastapi import APIRouter, Depends

from backend.database import get_db
from backend.routes.concerts import category_stats
from backend.schemas import ErrorResponse, SeatMap
from backend.services.booking_service import HOLD_SECONDS, NotFoundError
from backend.services.expiry_service import sweep_expired

router = APIRouter(prefix="/api/concerts", tags=["Seats"])


@router.get(
    "/{concert_id}/seats",
    response_model=SeatMap,
    responses={404: {"model": ErrorResponse}},
    summary="Get current seat availability",
)
def get_seats(concert_id: int, conn: sqlite3.Connection = Depends(get_db)):
    sweep_expired(conn)
    concert = conn.execute("SELECT id, name FROM concerts WHERE id = ?", (concert_id,)).fetchone()
    if not concert:
        raise NotFoundError(f"Concert {concert_id} not found.")
    rows = conn.execute(
        """SELECT s.id, s.row_label, s.seat_number, s.status, c.name AS category, c.price
           FROM seats s JOIN seat_categories c ON c.id = s.category_id
           WHERE s.concert_id = ?
           ORDER BY c.sort_order, s.row_label, s.seat_number""",
        (concert_id,),
    ).fetchall()
    return {
        "concert_id": concert["id"],
        "concert_name": concert["name"],
        "hold_seconds": HOLD_SECONDS,
        "categories": category_stats(conn, concert_id),
        "seats": [
            {
                "id": r["id"],
                "row": r["row_label"],
                "number": r["seat_number"],
                "label": f"{r['row_label']}{r['seat_number']}",
                "category": r["category"],
                "price": r["price"],
                "status": r["status"],
            }
            for r in rows
        ],
    }
