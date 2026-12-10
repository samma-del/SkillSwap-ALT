CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(70) NOT NULL,
  email varchar(254) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  bio varchar(300) NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS skills (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(60) NOT NULL,
  normalized_name varchar(60) NOT NULL UNIQUE
);

CREATE TABLE IF NOT EXISTS user_skills (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  skill_id integer NOT NULL REFERENCES skills(id),
  direction text NOT NULL CHECK (direction IN ('teach', 'learn')),
  PRIMARY KEY (user_id, skill_id, direction)
);

CREATE TABLE IF NOT EXISTS exchange_requests (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sender_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  recipient_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message varchar(500) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'declined', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS exchange_active_pair
ON exchange_requests (LEAST(sender_id, recipient_id), GREATEST(sender_id, recipient_id))
WHERE status IN ('pending', 'accepted');

CREATE INDEX IF NOT EXISTS exchange_sender ON exchange_requests (sender_id);
CREATE INDEX IF NOT EXISTS exchange_recipient ON exchange_requests (recipient_id);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash char(64) PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
