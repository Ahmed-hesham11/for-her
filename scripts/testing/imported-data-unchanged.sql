-- READ-ONLY. Compares the pristine local import (forher_dev) with the runtime-test copy after all API/UI/perf testing.
-- Both are LOCAL Docker MariaDB databases. Every count below should be 0 except where noted.
SELECT 'imported orders missing from runtime copy' AS check_name, COUNT(*) AS n FROM forher_dev.orders d LEFT JOIN forher_runtime_test.orders r ON r.id = d.id WHERE r.id IS NULL
UNION ALL SELECT 'imported orders changed (status/amounts/address/phone)', COUNT(*) FROM forher_dev.orders d JOIN forher_runtime_test.orders r ON r.id = d.id
  WHERE NOT (d.status <=> r.status AND d.total_amount <=> r.total_amount AND d.subtotal <=> r.subtotal AND d.discount <=> r.discount AND d.shipping_fee <=> r.shipping_fee AND d.address <=> r.address AND d.phone_1 <=> r.phone_1 AND d.customer_name <=> r.customer_name)
UNION ALL SELECT 'imported order_items missing or changed', COUNT(*) FROM forher_dev.order_items d LEFT JOIN forher_runtime_test.order_items r ON r.id = d.id
  WHERE r.id IS NULL OR NOT (d.quantity <=> r.quantity AND d.unit_price <=> r.unit_price AND d.image_url <=> r.image_url AND d.product_name <=> r.product_name)
UNION ALL SELECT 'imported profiles missing or changed (hash/phone/role/name)', COUNT(*) FROM forher_dev.profiles d LEFT JOIN forher_runtime_test.profiles r ON r.id = d.id
  WHERE r.id IS NULL OR NOT (d.password_hash <=> r.password_hash AND d.phone_1 <=> r.phone_1 AND d.role <=> r.role AND d.full_name <=> r.full_name AND d.address <=> r.address)
UNION ALL SELECT 'imported products missing or changed (name/price/image/active/category)', COUNT(*) FROM forher_dev.products d LEFT JOIN forher_runtime_test.products r ON r.id = d.id
  WHERE r.id IS NULL OR NOT (d.name <=> r.name AND d.selling_price <=> r.selling_price AND d.purchase_price <=> r.purchase_price AND d.image_url <=> r.image_url AND d.category_id <=> r.category_id AND d.is_active <=> r.is_active)
UNION ALL SELECT 'products whose STOCK differs (expected: only products used by tests)', COUNT(*) FROM forher_dev.products d JOIN forher_runtime_test.products r ON r.id = d.id WHERE NOT (d.stock_quantity <=> r.stock_quantity)
UNION ALL SELECT 'imported coupons missing or used_count changed', COUNT(*) FROM forher_dev.coupons d LEFT JOIN forher_runtime_test.coupons r ON r.id = d.id WHERE r.id IS NULL OR NOT (d.used_count <=> r.used_count AND d.code <=> r.code AND d.discount_value <=> r.discount_value)
UNION ALL SELECT 'categories missing or changed (names incl. trailing spaces)', COUNT(*) FROM forher_dev.categories d LEFT JOIN forher_runtime_test.categories r ON r.id = d.id WHERE r.id IS NULL OR BINARY d.name <> BINARY r.name
UNION ALL SELECT 'suppliers missing or changed', COUNT(*) FROM forher_dev.suppliers d LEFT JOIN forher_runtime_test.suppliers r ON r.id = d.id WHERE r.id IS NULL OR NOT (d.name <=> r.name AND d.phone <=> r.phone)
UNION ALL SELECT 'rows ADDED by tests: orders (expected > 0)', (SELECT COUNT(*) FROM forher_runtime_test.orders) - (SELECT COUNT(*) FROM forher_dev.orders)
UNION ALL SELECT 'rows ADDED by tests: profiles (expected > 0: test accounts + registrations)', (SELECT COUNT(*) FROM forher_runtime_test.profiles) - (SELECT COUNT(*) FROM forher_dev.profiles)
UNION ALL SELECT 'negative stock rows', COUNT(*) FROM forher_runtime_test.products WHERE stock_quantity < 0
UNION ALL SELECT 'orphaned order_items', COUNT(*) FROM forher_runtime_test.order_items oi LEFT JOIN forher_runtime_test.orders o ON o.id = oi.order_id WHERE o.id IS NULL;
