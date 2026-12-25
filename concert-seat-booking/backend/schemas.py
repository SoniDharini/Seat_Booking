"""Pydantic request/response models (also drive the Swagger documentation)."""
from typing import Literal

from pydantic import BaseModel, Field

from backend.models import BookingStatus, SeatCategory, SeatStatus


class CategoryInfo(BaseModel):
    name: SeatCategory
    price: int
    total: int
    available: int


class Concert(BaseModel):
    id: int
    name: str
    artist: str
    venue: str
    city: str
    starts_at: str
    description: str
    theme: str
    total_seats: int
    available_seats: int
    min_price: int
    categories: list[CategoryInfo]


class Seat(BaseModel):
    id: int
    row: str
    number: int
    label: str
    category: SeatCategory
    price: int
    status: SeatStatus


class SeatMap(BaseModel):
    concert_id: int
    concert_name: str
    hold_seconds: int
    categories: list[CategoryInfo]
    seats: list[Seat]


class HoldRequest(BaseModel):
    concert_id: int = Field(..., gt=0, examples=[1])
    seat_ids: list[int] = Field(..., min_length=1, max_length=10, examples=[[12, 13]])


class ConfirmRequest(BaseModel):
    booking_id: str = Field(..., min_length=1, examples=["3f2c9a8e-1b7d-4c6e-9f0a-2d5b8c7e6a41"])
    payment_method: Literal["CARD", "UPI", "WALLET"] = "CARD"


class BookingSeat(BaseModel):
    id: int
    label: str
    category: SeatCategory
    price: int


class Booking(BaseModel):
    booking_id: str
    concert_id: int
    concert_name: str
    status: BookingStatus
    total_amount: int
    expires_in: int = Field(..., description="Seconds left on the hold (0 unless HELD).")
    expires_at: str | None
    created_at: str | None
    confirmed_at: str | None
    payment_reference: str | None
    payment_method: str | None
    seats: list[BookingSeat]


class ConfirmResponse(Booking):
    already_confirmed: bool = Field(
        False, description="True when this was a repeated confirmation (no new payment created)."
    )


class ErrorResponse(BaseModel):
    detail: str
    error: str
    seat_ids: list[int] | None = None
