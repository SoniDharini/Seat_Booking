import sqlite3

from fastapi import APIRouter, Depends

from backend.database import get_db
from backend.schemas import Concert, ErrorResponse
from backend.services.booking_service import NotFoundError
from backend.services.expiry_service import sweep_expired

router = APIRouter(prefix="/api/concerts", tags=["Concerts"])


def category_stats(conn: sqlite3.Connection, concert_id: int) -> list[dict]:
    rows = conn.execute(
        """SELECT c.name, c.price, COUNT(s.id) AS total,
                  SUM(CASE WHEN s.status = 'AVAILABLE' THEN 1 ELSE 0 END) AS available
           FROM seat_categories c LEFT JOIN seats s ON s.category_id = c.id
           WHERE c.concert_id = ?
           GROUP BY c.id ORDER BY c.sort_order""",
        (concert_id,),
    ).fetchall()
    return [dict(r) | {"available": r["available"] or 0} for r in rows]


def _concert_dict(conn: sqlite3.Connection, row: sqlite3.Row) -> dict:
    categories = category_stats(conn, row["id"])
    return dict(row) | {
        "categories": categories,
        "total_seats": sum(c["total"] for c in categories),
        "available_seats": sum(c["available"] for c in categories),
        "min_price": min((c["price"] for c in categories), default=0),
    }


@router.get("", response_model=list[Concert], summary="List concerts")
def list_concerts(conn: sqlite3.Connection = Depends(get_db)):
    sweep_expired(conn)
    rows = conn.execute("SELECT * FROM concerts ORDER BY starts_at").fetchall()
    return [_concert_dict(conn, r) for r in rows]


@router.get(
    "/{concert_id}",
    response_model=Concert,
    responses={404: {"model": ErrorResponse}},
    summary="Get one concert",
)
def get_concert(concert_id: int, conn: sqlite3.Connection = Depends(get_db)):
    sweep_expired(conn)
    row = conn.execute("SELECT * FROM concerts WHERE id = ?", (concert_id,)).fetchone()
    if not row:
        raise NotFoundError(f"Concert {concert_id} not found.")
    return _concert_dict(conn, row)
