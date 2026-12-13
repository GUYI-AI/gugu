-- Message search reads the cloud only; the local full-text index of stored messages has no reader left.
DROP TABLE IF EXISTS im_messages_text;
