-- FOR HER — MariaDB 11.8 schema (translated from live Supabase public schema, 21 tables).
-- LOCAL/TEST ONLY until the owner explicitly approves deployment. Idempotent: CREATE TABLE IF NOT EXISTS.
-- Collation is utf8mb4_unicode_nopad_ci (case/accent-insensitive like Hostinger default, but NO PAD): production has two
-- categories "Accessories" and "Accessories " (trailing space) that PAD SPACE collations would treat as duplicates.
-- Conventions: UUID PKs (native UUID type), money DECIMAL, timestamps DATETIME(3) stored in UTC
-- (the pool sets session time_zone='+00:00'), text[]/jsonb -> JSON (JSON_VALID check), utf8mb4/unicode_ci.
-- Differences from Postgres are listed in docs/migration/12-mariadb-schema.md.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS profiles (
  id            UUID NOT NULL DEFAULT UUID(),
  full_name     VARCHAR(255) NOT NULL,
  phone_1       VARCHAR(32) NULL,
  phone_2       VARCHAR(32) NULL,
  governorate   VARCHAR(100) NOT NULL,
  address       TEXT NOT NULL,
  role          VARCHAR(20) NOT NULL DEFAULT 'customer',
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  email         VARCHAR(255) NULL,
  password_hash VARCHAR(255) NOT NULL,
  city          VARCHAR(100) NULL,
  avatar_url    TEXT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY profiles_email_key (email),
  UNIQUE KEY profiles_phone_1_key (phone_1),
  CONSTRAINT profiles_role_check CHECK (role IN ('customer','admin','super_admin'))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS sessions (
  id           UUID NOT NULL DEFAULT UUID(),
  user_id      UUID NOT NULL,
  token_hash   VARCHAR(128) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  last_used_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at   DATETIME(3) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY sessions_token_hash_key (token_hash),
  KEY sessions_expires_at_idx (expires_at),
  KEY sessions_user_id_idx (user_id),
  CONSTRAINT sessions_user_fk FOREIGN KEY (user_id) REFERENCES profiles (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS categories (
  id           UUID NOT NULL DEFAULT UUID(),
  name         VARCHAR(255) NOT NULL,
  image_url    TEXT NULL,
  is_active    TINYINT(1) NOT NULL DEFAULT 1,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  parent_id    UUID NULL,
  sort_order   INT NOT NULL DEFAULT 0,
  show_on_home TINYINT(1) NOT NULL DEFAULT 1,
  PRIMARY KEY (id),
  UNIQUE KEY categories_name_key (name),
  KEY categories_parent_id_idx (parent_id),
  CONSTRAINT categories_parent_fk FOREIGN KEY (parent_id) REFERENCES categories (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS suppliers (
  id         UUID NOT NULL DEFAULT UUID(),
  name       VARCHAR(255) NOT NULL,
  phone      VARCHAR(255) NULL,
  email      VARCHAR(255) NULL,
  address    TEXT NULL,
  notes      TEXT NULL,
  is_active  TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS coupons (
  id               UUID NOT NULL DEFAULT UUID(),
  code             VARCHAR(64) NOT NULL,
  discount_type    VARCHAR(20) NOT NULL,
  discount_value   DECIMAL(10,2) NOT NULL,
  min_order_amount DECIMAL(10,2) NULL DEFAULT 0,
  max_uses         INT NULL,
  used_count       INT NOT NULL DEFAULT 0,
  expires_at       DATETIME(3) NULL,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY coupons_code_key (code),
  CONSTRAINT coupons_discount_type_check CHECK (discount_type IN ('percentage','fixed')),
  CONSTRAINT coupons_discount_value_check CHECK (discount_value > 0),
  CONSTRAINT coupons_max_uses_check CHECK (max_uses IS NULL OR max_uses > 0),
  CONSTRAINT coupons_min_order_amount_check CHECK (min_order_amount >= 0),
  CONSTRAINT coupons_used_count_check CHECK (used_count >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS shipping_rates (
  id           UUID NOT NULL DEFAULT UUID(),
  governorate  VARCHAR(100) NOT NULL,
  shipping_fee DECIMAL(10,2) NOT NULL DEFAULT 0,
  is_active    TINYINT(1) NOT NULL DEFAULT 1,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY shipping_rates_governorate_key (governorate)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS products (
  id               UUID NOT NULL DEFAULT UUID(),
  category_id      UUID NOT NULL,
  supplier_id      UUID NULL,
  name             VARCHAR(500) NOT NULL,
  description      TEXT NULL,
  purchase_price   DECIMAL(10,2) NOT NULL DEFAULT 0,
  selling_price    DECIMAL(10,2) NOT NULL,
  stock_quantity   INT NOT NULL DEFAULT 0,
  minimum_stock    INT NOT NULL DEFAULT 5,
  image_url        TEXT NULL,
  is_active        TINYINT(1) NOT NULL DEFAULT 1,
  created_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at       DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  is_best_seller   TINYINT(1) NOT NULL DEFAULT 0,
  best_seller_order INT NULL,
  original_price   DECIMAL(12,2) NULL,
  images           LONGTEXT NOT NULL DEFAULT '[]',
  videos           LONGTEXT NOT NULL DEFAULT '[]',
  has_sizes        TINYINT(1) NOT NULL DEFAULT 0,
  sku              VARCHAR(100) NULL,
  PRIMARY KEY (id),
  KEY idx_products_category (category_id),
  KEY idx_products_supplier (supplier_id),
  KEY idx_products_active_created (is_active, created_at),
  CONSTRAINT products_category_fk FOREIGN KEY (category_id) REFERENCES categories (id) ON DELETE RESTRICT,
  CONSTRAINT products_supplier_fk FOREIGN KEY (supplier_id) REFERENCES suppliers (id) ON DELETE SET NULL,
  CONSTRAINT products_minimum_stock_check CHECK (minimum_stock >= 0),
  CONSTRAINT products_purchase_price_check CHECK (purchase_price >= 0),
  CONSTRAINT products_selling_price_check CHECK (selling_price >= 0),
  CONSTRAINT products_original_price_greater_than_selling_price CHECK (original_price IS NULL OR original_price > selling_price),
  CONSTRAINT products_images_json CHECK (JSON_VALID(images)),
  CONSTRAINT products_videos_json CHECK (JSON_VALID(videos))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS product_colors (
  id         UUID NOT NULL DEFAULT UUID(),
  product_id UUID NOT NULL,
  name       VARCHAR(60) NOT NULL,
  image_url  TEXT NULL,
  images     LONGTEXT NOT NULL DEFAULT '[]',
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  videos     LONGTEXT NOT NULL DEFAULT '[]',
  PRIMARY KEY (id),
  KEY product_colors_product_id_idx (product_id, sort_order),
  CONSTRAINT product_colors_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT product_colors_name_check CHECK (CHAR_LENGTH(TRIM(name)) BETWEEN 1 AND 60),
  CONSTRAINT product_colors_images_json CHECK (JSON_VALID(images)),
  CONSTRAINT product_colors_videos_json CHECK (JSON_VALID(videos))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS product_sizes (
  id         UUID NOT NULL DEFAULT UUID(),
  product_id UUID NOT NULL,
  label      VARCHAR(30) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY product_sizes_product_id_idx (product_id, sort_order),
  CONSTRAINT product_sizes_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT product_sizes_label_check CHECK (CHAR_LENGTH(TRIM(label)) BETWEEN 1 AND 30)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS supplier_products (
  id             UUID NOT NULL DEFAULT UUID(),
  supplier_id    UUID NOT NULL,
  product_id     UUID NOT NULL,
  purchase_price DECIMAL(12,2) NOT NULL DEFAULT 0,
  supplier_sku   VARCHAR(100) NULL,
  created_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at     DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY supplier_products_supplier_product_key (supplier_id, product_id),
  KEY supplier_products_product_id_idx (product_id),
  CONSTRAINT supplier_products_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE,
  CONSTRAINT supplier_products_supplier_fk FOREIGN KEY (supplier_id) REFERENCES suppliers (id) ON DELETE CASCADE,
  CONSTRAINT supplier_products_purchase_price_check CHECK (purchase_price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS carts (
  id         UUID NOT NULL DEFAULT UUID(),
  user_id    UUID NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY carts_user_id_key (user_id),
  CONSTRAINT carts_user_fk FOREIGN KEY (user_id) REFERENCES profiles (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS cart_items (
  id         UUID NOT NULL DEFAULT UUID(),
  cart_id    UUID NOT NULL,
  product_id UUID NOT NULL,
  quantity   INT NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  color_id   UUID NULL,
  size_id    UUID NULL,
  -- Emulates Postgres expression index COALESCE(color_id, zero-uuid) / COALESCE(size_id, zero-uuid)
  color_key  UUID AS (COALESCE(color_id, '00000000-0000-0000-0000-000000000000')) STORED,
  size_key   UUID AS (COALESCE(size_id,  '00000000-0000-0000-0000-000000000000')) STORED,
  PRIMARY KEY (id),
  UNIQUE KEY cart_items_cart_product_options_key (cart_id, product_id, color_key, size_key),
  KEY idx_cart_items_cart (cart_id),
  CONSTRAINT cart_items_cart_fk FOREIGN KEY (cart_id) REFERENCES carts (id) ON DELETE CASCADE,
  CONSTRAINT cart_items_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT cart_items_color_fk FOREIGN KEY (color_id) REFERENCES product_colors (id) ON DELETE CASCADE,
  CONSTRAINT cart_items_size_fk FOREIGN KEY (size_id) REFERENCES product_sizes (id) ON DELETE CASCADE,
  CONSTRAINT cart_items_quantity_check CHECK (quantity > 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS wishlists (
  id         UUID NOT NULL DEFAULT UUID(),
  user_id    UUID NOT NULL,
  product_id UUID NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY wishlists_user_id_product_id_key (user_id, product_id),
  KEY wishlists_user_id_idx (user_id),
  CONSTRAINT wishlists_user_fk FOREIGN KEY (user_id) REFERENCES profiles (id) ON DELETE CASCADE,
  CONSTRAINT wishlists_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS orders (
  id                    UUID NOT NULL DEFAULT UUID(),
  user_id               UUID NULL,
  order_number          BIGINT NOT NULL AUTO_INCREMENT,
  status                VARCHAR(20) NOT NULL DEFAULT 'pending',
  subtotal              DECIMAL(10,2) NOT NULL DEFAULT 0,
  discount              DECIMAL(10,2) NOT NULL DEFAULT 0,
  shipping_fee          DECIMAL(10,2) NOT NULL DEFAULT 0,
  total_amount          DECIMAL(10,2) NOT NULL DEFAULT 0,
  customer_name         VARCHAR(255) NOT NULL,
  phone_1               VARCHAR(32) NOT NULL,
  phone_2               VARCHAR(32) NULL,
  governorate           VARCHAR(100) NOT NULL,
  address               TEXT NOT NULL,
  payment_method        VARCHAR(10) NOT NULL DEFAULT 'cod',
  payment_status        VARCHAR(10) NOT NULL DEFAULT 'pending',
  transaction_id        VARCHAR(255) NULL,
  coupon_id             UUID NULL,
  notes                 TEXT NULL,
  created_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at            DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  confirmed             TINYINT(1) NOT NULL DEFAULT 0,
  request_id            VARCHAR(100) NULL,
  printed               TINYINT(1) NOT NULL DEFAULT 0,
  source                VARCHAR(20) NOT NULL DEFAULT 'website',
  meta_purchase_sent_at DATETIME(3) NULL,
  PRIMARY KEY (id),
  UNIQUE KEY orders_order_number_key (order_number),
  -- NEW vs Postgres (which only had a plain index + advisory lock): hard idempotency guarantee.
  UNIQUE KEY orders_user_request_id_key (user_id, request_id),
  KEY idx_orders_status (status),
  KEY idx_orders_user (user_id),
  KEY idx_orders_created (created_at),
  CONSTRAINT orders_user_fk FOREIGN KEY (user_id) REFERENCES profiles (id) ON DELETE RESTRICT,
  CONSTRAINT orders_coupon_fk FOREIGN KEY (coupon_id) REFERENCES coupons (id) ON DELETE SET NULL,
  CONSTRAINT orders_discount_check CHECK (discount >= 0),
  CONSTRAINT orders_payment_method_check CHECK (payment_method IN ('cod','card')),
  CONSTRAINT orders_payment_status_check CHECK (payment_status IN ('pending','paid','failed','refunded')),
  CONSTRAINT orders_shipping_fee_check CHECK (shipping_fee >= 0),
  CONSTRAINT orders_status_check CHECK (status IN ('pending','confirmed','processing','shipped','delivered','cancelled')),
  CONSTRAINT orders_subtotal_check CHECK (subtotal >= 0),
  CONSTRAINT orders_total_amount_check CHECK (total_amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS order_items (
  id           UUID NOT NULL DEFAULT UUID(),
  order_id     UUID NOT NULL,
  product_id   UUID NULL,
  product_name VARCHAR(500) NOT NULL,
  quantity     INT NOT NULL,
  unit_price   DECIMAL(10,2) NOT NULL,
  total_price  DECIMAL(10,2) NOT NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  unit_cost    DECIMAL(12,2) NULL,
  image_url    TEXT NULL,
  color_id     UUID NULL,
  color_name   VARCHAR(100) NULL,
  size_id      UUID NULL,
  size_name    VARCHAR(100) NULL,
  sku          VARCHAR(100) NULL,
  PRIMARY KEY (id),
  KEY idx_order_items_order (order_id),
  KEY idx_order_items_product (product_id),
  CONSTRAINT order_items_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT order_items_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT order_items_color_fk FOREIGN KEY (color_id) REFERENCES product_colors (id) ON DELETE SET NULL,
  CONSTRAINT order_items_size_fk FOREIGN KEY (size_id) REFERENCES product_sizes (id) ON DELETE SET NULL,
  CONSTRAINT order_items_quantity_check CHECK (quantity > 0),
  CONSTRAINT order_items_total_price_check CHECK (total_price >= 0),
  CONSTRAINT order_items_unit_price_check CHECK (unit_price >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS purchases (
  id              UUID NOT NULL DEFAULT UUID(),
  supplier_id     UUID NOT NULL,
  purchase_number BIGINT NOT NULL AUTO_INCREMENT,
  purchase_date   DATE NOT NULL DEFAULT (CURRENT_DATE),
  total_amount    DECIMAL(10,2) NOT NULL DEFAULT 0,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  notes           TEXT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY purchases_purchase_number_key (purchase_number),
  KEY idx_purchases_supplier (supplier_id),
  CONSTRAINT purchases_supplier_fk FOREIGN KEY (supplier_id) REFERENCES suppliers (id) ON DELETE RESTRICT,
  CONSTRAINT purchases_status_check CHECK (status IN ('pending','received','cancelled')),
  CONSTRAINT purchases_total_amount_check CHECK (total_amount >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS purchase_items (
  id          UUID NOT NULL DEFAULT UUID(),
  purchase_id UUID NOT NULL,
  product_id  UUID NOT NULL,
  quantity    INT NOT NULL,
  unit_cost   DECIMAL(10,2) NOT NULL,
  total_cost  DECIMAL(10,2) NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY idx_purchase_items_purchase (purchase_id),
  CONSTRAINT purchase_items_purchase_fk FOREIGN KEY (purchase_id) REFERENCES purchases (id) ON DELETE CASCADE,
  CONSTRAINT purchase_items_product_fk FOREIGN KEY (product_id) REFERENCES products (id) ON DELETE RESTRICT,
  CONSTRAINT purchase_items_quantity_check CHECK (quantity > 0),
  CONSTRAINT purchase_items_total_cost_check CHECK (total_cost >= 0),
  CONSTRAINT purchase_items_unit_cost_check CHECK (unit_cost >= 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id          UUID NOT NULL DEFAULT UUID(),
  actor_id    UUID NULL,
  actor_name  VARCHAR(255) NOT NULL,
  actor_role  VARCHAR(20) NOT NULL,
  action      VARCHAR(100) NOT NULL,
  entity_type VARCHAR(100) NOT NULL,
  entity_id   VARCHAR(100) NULL,
  summary     TEXT NOT NULL,
  created_at  DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  KEY admin_audit_log_actor_id_idx (actor_id, created_at),
  KEY admin_audit_log_created_idx (created_at),
  CONSTRAINT admin_audit_log_actor_fk FOREIGN KEY (actor_id) REFERENCES profiles (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS meta_event_outbox (
  id              UUID NOT NULL DEFAULT UUID(),
  order_id        UUID NOT NULL,
  event_name      VARCHAR(100) NOT NULL DEFAULT 'Purchase',
  event_id        VARCHAR(100) NOT NULL,
  event_time      DATETIME(3) NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  attempts        INT NOT NULL DEFAULT 0,
  next_attempt_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  lease_token     UUID NULL,
  locked_until    DATETIME(3) NULL,
  last_attempt_at DATETIME(3) NULL,
  sent_at         DATETIME(3) NULL,
  last_error      TEXT NULL,
  context         LONGTEXT NULL,
  created_at      DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (id),
  UNIQUE KEY meta_event_outbox_order_event_key (order_id, event_name),
  -- Postgres used partial indexes (WHERE status=...); MariaDB has none, so index (status, time).
  KEY meta_event_outbox_due_idx (status, next_attempt_at),
  KEY meta_event_outbox_leased_idx (status, locked_until),
  CONSTRAINT meta_event_outbox_order_fk FOREIGN KEY (order_id) REFERENCES orders (id) ON DELETE CASCADE,
  CONSTRAINT meta_event_outbox_status_check CHECK (status IN ('pending','processing','sent','failed')),
  CONSTRAINT meta_event_outbox_context_json CHECK (context IS NULL OR JSON_VALID(context))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

-- Legacy SKU backups: no PK in Postgres either; copied verbatim.
CREATE TABLE IF NOT EXISTS sku_backup_products (
  product_id UUID NULL,
  sku        VARCHAR(100) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

CREATE TABLE IF NOT EXISTS sku_backup_order_items (
  order_item_id UUID NULL,
  sku           VARCHAR(100) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;

-- NOTE: triggers are in 002_triggers.sql and are OPTIONAL. Hosts that run with binary logging and give the app user no SUPER
-- privilege reject CREATE TRIGGER (error 1419). The application does the same work itself (stock floor via GREATEST(), Meta outbox
-- enqueue via INSERT IGNORE, supplier_products.updated_at via ON UPDATE), so it behaves identically with or without them.
