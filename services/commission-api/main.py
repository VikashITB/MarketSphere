from decimal import Decimal, ROUND_HALF_UP

from fastapi import FastAPI
from pydantic import BaseModel, Field

app = FastAPI(title="MarketSphere MOCK Commission Calculator")


class CommissionRequest(BaseModel):
    gross_amount: Decimal = Field(ge=Decimal("0"))
    commission_rate: Decimal = Field(ge=Decimal("0"), le=Decimal("1"))
    currency: str = Field(min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")


class CommissionResponse(BaseModel):
    gross_amount: Decimal
    commission_rate: Decimal
    commission_amount: Decimal
    currency: str


@app.post("/commission/calculate", response_model=CommissionResponse)
def calculate(request: CommissionRequest) -> CommissionResponse:
    gross = request.gross_amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    commission = (gross * request.commission_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return CommissionResponse(
        gross_amount=gross,
        commission_rate=request.commission_rate,
        commission_amount=commission,
        currency=request.currency,
    )
