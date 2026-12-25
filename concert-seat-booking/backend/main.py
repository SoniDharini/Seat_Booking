"""FastAPI entry point: REST API, background hold expiry and the static frontend."""
import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.database import PROJECT_ROOT, init_db
from backend.routes import bookings, concerts, seats
from backend.services.booking_service import BookingError
from backend.services.expiry_service import expiry_loop

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")


@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    sweeper = asyncio.create_task(expiry_loop())
    yield
    sweeper.cancel()
    with contextlib.suppress(asyncio.CancelledError):
        await sweeper


app = FastAPI(
    title="Concert Seat Booking API",
    version="1.0.0",
    description=(
        "Reserve concert seats with time-limited holds, concurrency-safe allocation "
        "(SQLite `BEGIN IMMEDIATE`) and idempotent simulated payment."
    ),
    lifespan=lifespan,
)


@app.exception_handler(BookingError)
async def booking_error_handler(_: Request, exc: BookingError):
    return JSONResponse(
        status_code=exc.status_code,
        content={"detail": exc.message, "error": exc.code, **exc.details},
    )


@app.get("/api/health", tags=["Health"])
def health():
    return {"status": "ok"}


app.include_router(concerts.router)
app.include_router(seats.router)
app.include_router(bookings.router)

app.mount("/", StaticFiles(directory=PROJECT_ROOT / "frontend", html=True), name="frontend")
