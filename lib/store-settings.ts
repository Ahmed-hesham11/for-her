import { db } from "@/lib/db";
import { SHIPPING_MESSAGE_MAX_LENGTH } from "@/lib/shipping-message";

// Table: db/mariadb/003_store_settings.sql
const SHIPPING_MESSAGE = "shipping_message";

// "" means no message. Throws if the table can't be read — each caller decides
// what that means (checkout hides the message, the admin page says why).
export async function getShippingMessage(): Promise<string> {
  const row = await db.queryOne<{ value: string }>("SELECT value FROM store_settings WHERE name = ?", [SHIPPING_MESSAGE]);
  return row?.value ?? "";
}

// Saving an empty message hides it from customers.
export async function saveShippingMessage(message: string): Promise<{ error: string | null }> {
  const value = message.trim();
  if (value.length > SHIPPING_MESSAGE_MAX_LENGTH) return { error: `الرسالة أطول من ${SHIPPING_MESSAGE_MAX_LENGTH} حرف.` };
  try {
    await db.execute("INSERT INTO store_settings (name, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)", [SHIPPING_MESSAGE, value]);
    return { error: null };
  } catch (error) {
    return { error: error instanceof Error ? error.message : "DB_ERROR" };
  }
}
