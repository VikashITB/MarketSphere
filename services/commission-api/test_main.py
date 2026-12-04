import pytest
from httpx import ASGITransport, AsyncClient

from main import app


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
