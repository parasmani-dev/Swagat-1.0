import { transaction } from '../hospital/synthetic-adapter.mjs';

export async function saveMetaDelivery(db, { messageId, eventId = null, status }) {
  const { rows } = await db.query(`INSERT INTO swagat_meta_whatsapp_deliveries AS delivery (message_id, event_id, status)
    VALUES ($1, $2, $3)
    ON CONFLICT (message_id) DO UPDATE SET
      event_id = COALESCE(delivery.event_id, EXCLUDED.event_id),
      status = CASE WHEN array_position(ARRAY['SENT','FAILED','DELIVERED','READ'], EXCLUDED.status)
        > array_position(ARRAY['SENT','FAILED','DELIVERED','READ'], delivery.status)
        THEN EXCLUDED.status ELSE delivery.status END
    WHERE delivery.event_id IS NULL OR EXCLUDED.event_id IS NULL OR delivery.event_id = EXCLUDED.event_id
    RETURNING event_id AS "eventId", status`, [messageId, eventId, status]);
  if (!rows.length) throw new Error('Meta message is already linked to another event');
  const delivery = rows[0];
  if (delivery.eventId) {
    await db.query(`INSERT INTO swagat_receipts (event_id, status) VALUES ($1, $2)
      ON CONFLICT (event_id) DO UPDATE SET status = EXCLUDED.status`, [delivery.eventId, delivery.status]);
  }
  return delivery;
}

export function createMetaDeliveryHandler(pool) {
  return ({ body }) => transaction(pool, async db => {
    await saveMetaDelivery(db, body);
    return { success: true };
  });
}
