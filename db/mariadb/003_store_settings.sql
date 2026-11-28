-- Small key/value settings the admin edits from the dashboard.
-- First use: the message shown to customers next to the shipping details at checkout (admin > Shipping).
-- Run once in the site's database (phpMyAdmin > SQL). Safe to re-run: it never touches existing data.

SET NAMES utf8mb4;

CREATE TABLE IF NOT EXISTS store_settings (
  name       VARCHAR(64) NOT NULL,
  value      TEXT NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
  PRIMARY KEY (name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_nopad_ci;
