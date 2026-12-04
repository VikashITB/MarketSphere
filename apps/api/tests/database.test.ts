import { pool } from '../src/db/client';
import { migrate } from '../src/db/migrate';
import { seed } from '../src/db/seed';

const tables = ['users','sellers','products','skus','stock_ledger','reservations','carts','cart_items','orders','order_items','payments','returns','commissions'];
const expectRejected = async (sql: string, params: unknown[]) => expect(pool.query(sql, params)).rejects.toBeTruthy();

beforeAll(async () => { await migrate(); });
afterAll(async () => { await pool.end(); });

test('all 13 required tables exist', async () => {
  const result = await pool.query(`SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1)`, [tables]);
  expect(result.rows.map((row) => row.table_name).sort()).toEqual([...tables].sort());
});

test('migration is repeatable', async () => { await expect(migrate()).resolves.toBeUndefined(); const result = await pool.query('SELECT count(*)::int AS count FROM schema_migrations'); expect(result.rows[0].count).toBe(4); });
test('seed is repeatable and has valid foreign keys', async () => {
  process.env.SEED_PASSWORD = process.env.SEED_PASSWORD || 'test-password-123';
  await seed(); await seed();
  const counts = await pool.query(`SELECT
    (SELECT count(*) FROM users WHERE email IN ('admin@marketsphere.test','seller1@marketsphere.test','seller2@marketsphere.test','customer@marketsphere.test')) AS users,
    (SELECT count(*) FROM skus WHERE id IN ('30000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000002','30000000-0000-0000-0000-000000000003','30000000-0000-0000-0000-000000000004')) AS skus,
    (SELECT count(*) FROM stock_ledger WHERE idempotency_key IN ('seed-opening-MS-BOTTLE-001','seed-opening-MS-PACK-001','seed-opening-MS-LAMP-001','seed-opening-MS-LAMP-002')) AS ledger`);
  expect(Number(counts.rows[0].users)).toBe(4); expect(Number(counts.rows[0].skus)).toBe(4); expect(Number(counts.rows[0].ledger)).toBe(4);
  const invalid = await pool.query(`SELECT count(*)::int AS count FROM cart_items ci LEFT JOIN carts c ON c.id=ci.cart_id LEFT JOIN skus s ON s.id=ci.sku_id WHERE c.id IS NULL OR s.id IS NULL`); expect(invalid.rows[0].count).toBe(0);
  await pool.query(`INSERT INTO orders(id,customer_id,order_number,checkout_idempotency_key,status,currency,subtotal,total) VALUES ('00000000-0000-0000-0000-000000000010','00000000-0000-0000-0000-000000000004','TEST-1','test-checkout-1','pending','INR',1,1) ON CONFLICT DO NOTHING`);
});

test('inventory, uniqueness, foreign-key, quantity and money constraints reject invalid data', async () => {
  const sku = '30000000-0000-0000-0000-000000000001';
  await expectRejected(`INSERT INTO skus(product_id,sku_code,price,stock_on_hand) VALUES ('20000000-0000-0000-0000-000000000001','bad-negative-stock',1,-1)`, []);
  await expectRejected(`INSERT INTO skus(product_id,sku_code,price,stock_on_hand,reserved_qty) VALUES ('20000000-0000-0000-0000-000000000001','bad-negative-reserved',1,1,-1)`, []);
  await expectRejected(`UPDATE skus SET reserved_qty=stock_on_hand+1 WHERE id=$1`, [sku]);
  await expectRejected(`INSERT INTO skus(product_id,sku_code,price) VALUES ('20000000-0000-0000-0000-000000000001','MS-BOTTLE-001',1)`, []);
  await expectRejected(`INSERT INTO stock_ledger(sku_id,quantity_delta,movement_type,idempotency_key) VALUES ($1,1,'adjustment','seed-opening-MS-BOTTLE-001')`, [sku]);
  const eventId = `duplicate-event-${Date.now()}`;
  await pool.query(`INSERT INTO payments(order_id,provider,provider_event_id,amount,currency,status) VALUES ('00000000-0000-0000-0000-000000000010','test',$1,1,'INR','pending')`, [eventId]);
  await expectRejected(`INSERT INTO payments(order_id,provider,provider_event_id,amount,currency,status) VALUES ('00000000-0000-0000-0000-000000000010','test',$1,1,'INR','pending')`, [eventId]);
  await expectRejected(`INSERT INTO payments(order_id,provider,provider_event_id,amount,currency,status) VALUES ('00000000-0000-0000-0000-000000000010','test',$1,-1,'INR','pending')`, [`new-event-${Date.now()}`]);
  await expectRejected(`INSERT INTO cart_items(cart_id,sku_id,quantity) VALUES ('00000000-0000-0000-0000-000000000099',$1,0)`, [sku]);
  await expectRejected(`INSERT INTO stock_ledger(sku_id,quantity_delta,movement_type,idempotency_key) VALUES ('00000000-0000-0000-0000-000000000099',1,'adjustment','invalid-fk')`, []);
});
