import bcrypt from 'bcrypt';
import { pool, withTransaction } from './client';
import { migrate } from './migrate';
import { requireSeedPassword } from '../config/env';

export async function seed(): Promise<void> {
  const passwordHash = await bcrypt.hash(requireSeedPassword(), 12);
  await withTransaction(async (db) => {
    const user = async (id: string, name: string, email: string, role: string) => db.query(
      `INSERT INTO users(id,full_name,email,password_hash,role) VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (email) DO UPDATE SET full_name=EXCLUDED.full_name,password_hash=EXCLUDED.password_hash,role=EXCLUDED.role RETURNING id`, [id,name,email,passwordHash,role]);
    await user('00000000-0000-0000-0000-000000000001', 'Synthetic Admin', 'admin@marketsphere.test', 'admin');
    await user('00000000-0000-0000-0000-000000000002', 'Synthetic Seller One', 'seller1@marketsphere.test', 'seller');
    await user('00000000-0000-0000-0000-000000000003', 'Synthetic Seller Two', 'seller2@marketsphere.test', 'seller');
    await user('00000000-0000-0000-0000-000000000004', 'Synthetic Customer', 'customer@marketsphere.test', 'customer');
    await db.query(`INSERT INTO sellers(id,user_id,display_name,slug,commission_rate) VALUES
      ('10000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002','Synthetic Seller One','synthetic-seller-one',.10),
      ('10000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003','Synthetic Seller Two','synthetic-seller-two',.12)
      ON CONFLICT (id) DO UPDATE SET display_name=EXCLUDED.display_name,commission_rate=EXCLUDED.commission_rate`);
    await db.query(`INSERT INTO products(id,seller_id,name,slug,description,category) VALUES
      ('20000000-0000-0000-0000-000000000001','10000000-0000-0000-0000-000000000001','Synthetic Trail Bottle','trail-bottle','Synthetic seed product','outdoors'),
      ('20000000-0000-0000-0000-000000000002','10000000-0000-0000-0000-000000000001','Synthetic Day Pack','day-pack','Synthetic seed product','outdoors'),
      ('20000000-0000-0000-0000-000000000003','10000000-0000-0000-0000-000000000002','Synthetic Desk Lamp','desk-lamp','Synthetic seed product','home')
      ON CONFLICT (id) DO NOTHING`);
    const skus = [['30000000-0000-0000-0000-000000000001','20000000-0000-0000-0000-000000000001','MS-BOTTLE-001','799.00',25],['30000000-0000-0000-0000-000000000002','20000000-0000-0000-0000-000000000002','MS-PACK-001','1499.00',18],['30000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000003','MS-LAMP-001','999.00',30],['30000000-0000-0000-0000-000000000004','20000000-0000-0000-0000-000000000003','MS-LAMP-002','1099.00',22]] as const;
    for (const [id, productId, code, price, stock] of skus) {
      await db.query(`INSERT INTO skus(id,product_id,sku_code,price,stock_on_hand) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`, [id,productId,code,price,stock]);
      await db.query(`INSERT INTO stock_ledger(sku_id,quantity_delta,movement_type,idempotency_key) VALUES ($1,$2,'opening',$3) ON CONFLICT (idempotency_key) DO NOTHING`, [id,stock,`seed-opening-${code}`]);
    }
    await db.query(`INSERT INTO carts(id,customer_id,status) VALUES ('40000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000004','active') ON CONFLICT (id) DO NOTHING`);
    await db.query(`INSERT INTO cart_items(cart_id,sku_id,quantity) VALUES ('40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000001',2),('40000000-0000-0000-0000-000000000001','30000000-0000-0000-0000-000000000003',1) ON CONFLICT (cart_id,sku_id) DO UPDATE SET quantity=EXCLUDED.quantity`);
  });
  console.log('Seed completed with synthetic records. Passwords are not logged.');
}

if (require.main === module) migrate().then(seed).catch((error) => { console.error('Seed failed:', error); process.exitCode = 1; }).finally(() => pool.end());
