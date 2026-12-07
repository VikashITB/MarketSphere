from decimal import Decimal, ROUND_HALF_UP

import hmac
import os

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field, ConfigDict

app = FastAPI(title="MarketSphere MOCK Commission Calculator")


def require_service_key(x_analytics_key: str | None) -> None:
    expected = os.environ.get("ANALYTICS_API_KEY")
    if expected and (not x_analytics_key or not hmac.compare_digest(x_analytics_key, expected)):
        raise HTTPException(status_code=401, detail="Analytics service authentication required")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "analytics"}


class CommissionRequest(BaseModel):
    gross_amount: Decimal = Field(ge=Decimal("0"))
    commission_rate: Decimal = Field(ge=Decimal("0"), le=Decimal("1"))
    currency: str = Field(min_length=3, max_length=3, pattern=r"^[A-Z]{3}$")


class CommissionResponse(BaseModel):
    gross_amount: Decimal
    commission_rate: Decimal
    commission_amount: Decimal
    currency: str


class PurchaseHistory(BaseModel):
    product_id: str = Field(min_length=1)
    category: str = Field(min_length=1, max_length=100)
    quantity: int = Field(gt=0)


class CandidateProduct(BaseModel):
    product_id: str = Field(min_length=1)
    category: str = Field(min_length=1, max_length=100)
    price: Decimal = Field(ge=Decimal("0"))
    popularity_count: int = Field(ge=0)
    active: bool = True
    available: bool = True


class RecommendationRequest(BaseModel):
    purchase_history: list[PurchaseHistory] = Field(default_factory=list)
    candidates: list[CandidateProduct] = Field(min_length=1)
    limit: int = Field(gt=0, le=50)


class Recommendation(BaseModel):
    product_id: str
    score: Decimal
    reason: str


class RecommendationResponse(BaseModel):
    recommendations: list[Recommendation]
    strategy: str
    fallback_explanation: str | None = None


@app.post("/commission/calculate", response_model=CommissionResponse)
def calculate(request: CommissionRequest, x_analytics_key: str | None = Header(default=None)) -> CommissionResponse:
    require_service_key(x_analytics_key)
    gross = request.gross_amount.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    commission = (gross * request.commission_rate).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return CommissionResponse(
        gross_amount=gross,
        commission_rate=request.commission_rate,
        commission_amount=commission,
        currency=request.currency,
    )


@app.post("/recommendations", response_model=RecommendationResponse)
def recommendations(request: RecommendationRequest, x_analytics_key: str | None = Header(default=None)) -> RecommendationResponse:
    require_service_key(x_analytics_key)
    eligible = [candidate for candidate in request.candidates if candidate.active and candidate.available]
    purchased = {item.product_id for item in request.purchase_history}
    eligible = [candidate for candidate in eligible if candidate.product_id not in purchased]
    history_by_category: dict[str, int] = {}
    for item in request.purchase_history:
        history_by_category[item.category] = history_by_category.get(item.category, 0) + item.quantity

    if history_by_category:
        ranked = sorted(
            eligible,
            key=lambda candidate: (
                -(history_by_category.get(candidate.category, 0) * 100 + candidate.popularity_count),
                -candidate.popularity_count,
                candidate.product_id,
            ),
        )
        strategy = "category_affinity_with_popularity"
        fallback_explanation = None
        results = [
            Recommendation(
                product_id=candidate.product_id,
                score=Decimal(history_by_category.get(candidate.category, 0) * 100 + candidate.popularity_count),
                reason=f"Matches purchased category '{candidate.category}' with popularity signal {candidate.popularity_count}.",
            )
            for candidate in ranked[: request.limit]
        ]
    else:
        all_zero = all(candidate.popularity_count == 0 for candidate in eligible)
        ranked = sorted(eligible, key=lambda candidate: (-candidate.popularity_count, candidate.product_id))
        strategy = "cold_start_catalog_fallback" if all_zero else "popular_item_fallback"
        fallback_explanation = (
            "No purchase history or proven sales popularity was available; active available catalog items are shown deterministically."
            if all_zero else "No purchase history was available; active available products are ranked by observed purchase counts."
        )
        results = [
            Recommendation(
                product_id=candidate.product_id,
                score=Decimal(candidate.popularity_count),
                reason=("Cold-start catalog fallback; popularity is unproven." if all_zero else f"Popular-item fallback based on {candidate.popularity_count} purchase units."),
            )
            for candidate in ranked[: request.limit]
        ]
    return RecommendationResponse(recommendations=results, strategy=strategy, fallback_explanation=fallback_explanation)
