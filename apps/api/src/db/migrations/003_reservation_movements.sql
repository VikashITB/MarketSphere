ALTER TABLE stock_ledger DROP CONSTRAINT IF EXISTS stock_ledger_movement_type_check;
ALTER TABLE stock_ledger ADD CONSTRAINT stock_ledger_movement_type_check
  CHECK (movement_type IN ('opening','purchase','sale','return','adjustment','reservation','reservation_release'));
