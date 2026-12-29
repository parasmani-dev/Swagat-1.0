CREATE TABLE IF NOT EXISTS swagat_wa_chat_messages (
  message_key text PRIMARY KEY,
  status text NOT NULL CHECK (status IN ('PROCESSING','SENT','UNCERTAIN')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS swagat_wa_chat_messages_created ON swagat_wa_chat_messages(created_at);
CREATE TABLE IF NOT EXISTS swagat_wa_chat_context (
  sender_key text PRIMARY KEY,
  intent text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS swagat_wa_chat_limits (
  bucket text PRIMARY KEY,
  count integer NOT NULL,
  expires_at timestamptz NOT NULL
);
