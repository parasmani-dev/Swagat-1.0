import { createHmac } from 'node:crypto';

export function createWhatsAppChatStore(pool, secret) {
  const key = value => createHmac('sha256', secret).update(value).digest('hex');
  let nextCleanup = 0;
  return {
    async claim(id) {
      // Bound retention without retaining message contents or telephone numbers.
      if (Date.now() > nextCleanup) {
        nextCleanup = Date.now() + 3600000;
        await pool.query("DELETE FROM swagat_wa_chat_messages WHERE created_at < now()-interval '30 days'");
        await pool.query("DELETE FROM swagat_wa_chat_context WHERE updated_at < now()-interval '30 minutes'");
        await pool.query('DELETE FROM swagat_wa_chat_limits WHERE expires_at < now()');
      }
      return (await pool.query("INSERT INTO swagat_wa_chat_messages(message_key,status) VALUES($1,'PROCESSING') ON CONFLICT DO NOTHING RETURNING message_key", [key(id)])).rowCount > 0;
    },
    async sent(id) { await pool.query("UPDATE swagat_wa_chat_messages SET status='SENT' WHERE message_key=$1", [key(id)]); },
    async failed(id, definite) {
      if (definite) await pool.query('DELETE FROM swagat_wa_chat_messages WHERE message_key=$1', [key(id)]);
      else await pool.query("UPDATE swagat_wa_chat_messages SET status='UNCERTAIN' WHERE message_key=$1", [key(id)]);
    },
    async previous(from) {
      return (await pool.query("SELECT intent FROM swagat_wa_chat_context WHERE sender_key=$1 AND updated_at>now()-interval '30 minutes'", [key(from)])).rows[0]?.intent ?? 'unknown';
    },
    async remember(from, intent) {
      await pool.query('INSERT INTO swagat_wa_chat_context(sender_key,intent) VALUES($1,$2) ON CONFLICT(sender_key) DO UPDATE SET intent=$2,updated_at=now()', [key(from), intent]);
    },
    async take(bucket, limit, seconds) {
      return (await pool.query(`INSERT INTO swagat_wa_chat_limits AS quota(bucket,count,expires_at)
        SELECT $1,1,now()+($3*interval '1 second') WHERE $2>0
        ON CONFLICT(bucket) DO UPDATE SET count=CASE WHEN quota.expires_at<now() THEN 1 ELSE quota.count+1 END,
        expires_at=CASE WHEN quota.expires_at<now() THEN EXCLUDED.expires_at ELSE quota.expires_at END
        WHERE quota.expires_at<now() OR quota.count<$2 RETURNING count`, [key(bucket), limit, seconds])).rowCount > 0;
    },
  };
}
