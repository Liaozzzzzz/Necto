-- DeliveredAck settles recipient rows by msg_id alone (the protocol body
-- carries no sender). The only index on msg_id is the (sender, msg_id)
-- unique constraint, whose leading column is the sender, so every ack batch
-- scanned the whole envelopes table. This table only ever grows, which made
-- each reconnect catch-up progressively slower.
CREATE INDEX idx_envelopes_msg ON envelopes(msg_id);
