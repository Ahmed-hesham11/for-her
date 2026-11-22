-- OPTIONAL defence-in-depth triggers (see the note at the end of 001_schema.sql). Load AFTER 001_schema.sql.
-- If CREATE TRIGGER fails with error 1419 (binary logging, no SUPER) skip this file: the application is correct without it.
-- ---------------------------------------------------------------------------
-- Triggers (4 in Postgres -> 3 here; see docs/migration/12-mariadb-schema.md)
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS products_clamp_stock_ins;
DROP TRIGGER IF EXISTS products_clamp_stock_upd;
DROP TRIGGER IF EXISTS supplier_products_touch_updated_at;
DROP TRIGGER IF EXISTS orders_enqueue_meta_purchase;

DELIMITER $$
CREATE TRIGGER products_clamp_stock_ins BEFORE INSERT ON products FOR EACH ROW
BEGIN
  IF NEW.stock_quantity < 0 THEN SET NEW.stock_quantity = 0; END IF;
END$$
CREATE TRIGGER products_clamp_stock_upd BEFORE UPDATE ON products FOR EACH ROW
BEGIN
  IF NEW.stock_quantity < 0 THEN SET NEW.stock_quantity = 0; END IF;
END$$
CREATE TRIGGER supplier_products_touch_updated_at BEFORE UPDATE ON supplier_products FOR EACH ROW
BEGIN
  SET NEW.updated_at = CURRENT_TIMESTAMP(3);
END$$
-- Postgres wrapped the insert in EXCEPTION WHEN OTHERS (never fail the order); ON CONFLICT DO NOTHING == INSERT IGNORE.
CREATE TRIGGER orders_enqueue_meta_purchase AFTER INSERT ON orders FOR EACH ROW
BEGIN
  DECLARE CONTINUE HANDLER FOR SQLEXCEPTION BEGIN END;
  IF NEW.user_id IS NOT NULL THEN
    INSERT IGNORE INTO meta_event_outbox (id, order_id, event_name, event_id, event_time)
    VALUES (UUID(), NEW.id, 'Purchase', NEW.id, NEW.created_at);
  END IF;
END$$
DELIMITER ;
