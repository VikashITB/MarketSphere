import pytest
from httpx import ASGITransport, AsyncClient

from main import app


@pytest.mark.anyio
async def test_health():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.get("/health")
    assert response.status_code == 200
    assert response.json() == {"status": "ok", "service": "analytics"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


@pytest.mark.anyio
async def test_valid_calculation_and_rounding():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/commission/calculate", json={"gross_amount": "19.99", "commission_rate": "0.125", "currency": "INR"})
    assert response.status_code == 200
    assert response.json()["commission_amount"] == "2.50"


@pytest.mark.anyio
async def test_zero_commission():
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/commission/calculate", json={"gross_amount": "100", "commission_rate": "0", "currency": "INR"})
    assert response.status_code == 200
    assert response.json()["commission_amount"] == "0.00"


@pytest.mark.anyio
@pytest.mark.parametrize("payload", [
    {"gross_amount": "-1", "commission_rate": "0.1", "currency": "INR"},
    {"gross_amount": "10", "commission_rate": "1.1", "currency": "INR"},
])
async def test_invalid_inputs_rejected(payload):
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/commission/calculate", json=payload)
    assert response.status_code == 422


@pytest.mark.anyio
async def test_deterministic_result():
    payload = {"gross_amount": "123.45", "commission_rate": "0.1", "currency": "INR"}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        first = await client.post("/commission/calculate", json=payload)
        second = await client.post("/commission/calculate", json=payload)
    assert first.json() == second.json()


@pytest.mark.anyio
async def test_recommendations_use_category_affinity_and_exclude_purchases():
    payload = {
        "purchase_history": [{"product_id": "bought", "category": "outdoors", "quantity": 2}],
        "candidates": [
            {"product_id": "home-1", "category": "home", "price": 10, "popularity_count": 99, "active": True, "available": True},
            {"product_id": "outdoor-1", "category": "outdoors", "price": 10, "popularity_count": 1, "active": True, "available": True},
            {"product_id": "bought", "category": "outdoors", "price": 10, "popularity_count": 100, "active": True, "available": True},
        ],
        "limit": 2,
    }
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        response = await client.post("/recommendations", json=payload)
    assert response.status_code == 200
    assert response.json()["recommendations"][0]["product_id"] == "outdoor-1"
    assert response.json()["recommendations"][0]["reason"]


@pytest.mark.anyio
async def test_recommendations_popularity_fallback_and_cold_start():
    base = {"purchase_history": [], "candidates": [{"product_id": "a", "category": "x", "price": 1, "popularity_count": 2}, {"product_id": "b", "category": "x", "price": 1, "popularity_count": 9}]}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        popular = await client.post("/recommendations", json={**base, "limit": 2})
        cold = await client.post("/recommendations", json={**base, "limit": 1, "candidates": [{**base["candidates"][0], "popularity_count": 0}, {**base["candidates"][1], "popularity_count": 0}]})
    assert popular.json()["strategy"] == "popular_item_fallback"
    assert [item["product_id"] for item in popular.json()["recommendations"]] == ["b", "a"]
    assert cold.json()["strategy"] == "cold_start_catalog_fallback"
    assert "unproven" in cold.json()["recommendations"][0]["reason"]


@pytest.mark.anyio
async def test_recommendations_filter_unavailable_and_validate_limit_and_candidate():
    payload = {"purchase_history": [], "candidates": [{"product_id": "a", "category": "x", "price": 1, "popularity_count": 1, "active": False, "available": True}], "limit": 1}
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        unavailable = await client.post("/recommendations", json=payload)
        bad_limit = await client.post("/recommendations", json={**payload, "limit": 0})
        bad_candidate = await client.post("/recommendations", json={**payload, "candidates": [{"product_id": "a", "category": "x", "price": -1, "popularity_count": 1}]})
    assert unavailable.status_code == 200 and unavailable.json()["recommendations"] == []
    assert bad_limit.status_code == 422
    assert bad_candidate.status_code == 422
