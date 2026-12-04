import { test, expect } from '@playwright/test';

test('customer can complete the real storefront purchase and MOCK payment flow', async ({ page }) => {
  const password = process.env.SEED_PASSWORD;
  test.skip(!password, 'Set SEED_PASSWORD to the synthetic database seed password');

  await page.goto('/');
  await expect(page.getByRole('heading', { name: /Good products/i })).toBeVisible();
  await page.getByRole('link', { name: 'Shop' }).click();
  await expect(page.getByRole('heading', { name: /Find your next favorite/i })).toBeVisible();
  await page.getByLabel('Search products').fill('Trail Bottle');
  await expect(page.getByLabel('Search products')).toHaveValue('Trail Bottle');
  await expect(page.getByText('Synthetic Trail Bottle')).toBeVisible();
  await page.getByRole('link', { name: /Synthetic Trail Bottle/ }).click();
  await expect(page.getByRole('heading', { name: 'Synthetic Trail Bottle' })).toBeVisible();

  await page.getByRole('link', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill('customer@marketsphere.test');
  await page.getByLabel('Password').fill(password!);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto('/products/20000000-0000-0000-0000-000000000001');
  await page.getByRole('button', { name: 'Add to cart' }).click();
  await expect(page.getByText('Added to cart')).toBeVisible();
  await page.getByRole('link', { name: 'Cart' }).click();
  await expect(page.getByRole('heading', { name: 'Cart' })).toBeVisible();
  await page.getByRole('link', { name: 'Continue to checkout' }).click();
  await expect(page.getByRole('heading', { name: 'Complete your purchase' })).toBeVisible();
  await page.getByRole('button', { name: 'Reserve & create order' }).click();
  await expect(page.getByText(/Order created\. This is a MOCK payment simulation/)).toBeVisible({ timeout: 20_000 });
  await page.getByRole('button', { name: 'Simulate success' }).click();
  await expect(page).toHaveURL(/\/orders\//, { timeout: 20_000 });
  await expect(page.getByText('paid', { exact: true })).toBeVisible();
});

test('role navigation is restricted and customer order ownership is enforced by the API', async ({ page, request }) => {
  const password = process.env.SEED_PASSWORD;
  test.skip(!password, 'Set SEED_PASSWORD to the synthetic database seed password');
  await page.goto('/login');
  await page.getByLabel('Email').fill('customer@marketsphere.test');
  await page.getByLabel('Password').fill(password!);
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('nav')).not.toContainText('Admin console');
  await expect(page.locator('nav')).not.toContainText('Seller studio');

  const login = await request.post(`${process.env.E2E_API_URL ?? 'http://127.0.0.1:3200'}/auth/login`, { data: { email: 'customer@marketsphere.test', password } });
  expect(login.ok()).toBeTruthy();
  const token = (await login.json()).accessToken as string;
  const adminOrders = await request.get(`${process.env.E2E_API_URL ?? 'http://127.0.0.1:3200'}/admin/orders`, { headers: { Authorization: `Bearer ${token}` } });
  expect(adminOrders.status()).toBe(403);
  const foreignOrder = await request.get(`${process.env.E2E_API_URL ?? 'http://127.0.0.1:3200'}/orders/00000000-0000-0000-0000-000000000099`, { headers: { Authorization: `Bearer ${token}` } });
  expect([403, 404]).toContain(foreignOrder.status());
});
