-- Community notes: existing entries are retained.
ALTER TABLE donation_wall_messages ADD COLUMN IF NOT EXISTS note_style text;
ALTER TABLE donation_wall_messages ADD COLUMN IF NOT EXISTS font_style text;
ALTER TABLE donation_wall_messages ADD COLUMN IF NOT EXISTS edit_token_hash text;
ALTER TABLE donation_wall_messages ADD COLUMN IF NOT EXISTS heart_count integer NOT NULL DEFAULT 0;
ALTER TABLE donation_wall_messages ADD COLUMN IF NOT EXISTS edited_at timestamptz;
CREATE TABLE IF NOT EXISTS donation_wall_likes (
  message_id uuid NOT NULL REFERENCES donation_wall_messages(id) ON DELETE CASCADE,
  voter_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, voter_hash)
);
