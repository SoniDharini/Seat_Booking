import sqlite3

from fastapi import APIRouter, Depends

from backend.database import get_db
from backend.schemas import Booking, ConfirmRequest, ConfirmResponse, ErrorResponse, HoldRequest
from backend.services import booking_service

router = APIRouter(prefix="/api/bookings", tags=["Bookings"])


@router.post(
    "/hold",
    response_model=Booking,
    status_code=201,
    responses={
        400: {"model": ErrorResponse},
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse, "description": "A requested seat is already held or sold."},
    },
    summary="Temporarily reserve seats (all-or-nothing)",
)
def hold_seats(payload: HoldRequest, conn: sqlite3.Connection = Depends(get_db)):
    return booking_service.hold_seats(conn, payload.concert_id, payload.seat_ids)


@router.post(
    "/confirm",
    response_model=ConfirmResponse,
    responses={
        404: {"model": ErrorResponse},
        409: {"model": ErrorResponse},
        410: {"model": ErrorResponse, "description": "The hold expired before payment."},
    },
    summary="Confirm a held booking with simulated payment (idempotent)",
)
def confirm_booking(payload: ConfirmRequest, conn: sqlite3.Connection = Depends(get_db)):
    return booking_service.confirm_booking(conn, payload.booking_id, payload.payment_method)


@router.get(
    "/{booking_id}",
    response_model=Booking,
    responses={404: {"model": ErrorResponse}},
    summary="Retrieve booking status",
)
def get_booking(booking_id: str, conn: sqlite3.Connection = Depends(get_db)):
    return booking_service.get_booking(conn, booking_id)


@router.delete(
    "/{booking_id}",
    response_model=Booking,
    responses={404: {"model": ErrorResponse}, 409: {"model": ErrorResponse}},
    summary="Release a held booking early",
)
def cancel_booking(booking_id: str, conn: sqlite3.Connection = Depends(get_db)):
    return booking_service.cancel_booking(conn, booking_id)
