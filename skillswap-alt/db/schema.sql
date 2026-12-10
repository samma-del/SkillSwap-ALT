CREATE TABLE IF NOT EXISTS users (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name varchar(70) NOT NULL,
  email varchar(254) NOT NULL UNIQUE,
  password_hash text NOT NULL,
  bio varchar(300) NOT NULL DEFAULT ''
);

ALTER TABLE users ADD COLUMN IF NOT EXISTS meeting_format text
  CHECK (meeting_format IN ('online', 'campus', 'either'));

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

CREATE TABLE IF NOT EXISTS favorite_students (
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  saved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, student_id),
  CHECK (user_id <> student_id)
);

CREATE INDEX IF NOT EXISTS favorite_students_student ON favorite_students (student_id);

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

CREATE TABLE IF NOT EXISTS exchange_sessions (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id integer NOT NULL REFERENCES exchange_requests(id) ON DELETE CASCADE,
  proposer_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic varchar(140) NOT NULL CHECK (length(trim(topic)) >= 2),
  starts_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'confirmed', 'declined', 'withdrawn', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS exchange_sessions_active_request
ON exchange_sessions (request_id) WHERE status IN ('pending', 'confirmed');

CREATE INDEX IF NOT EXISTS exchange_sessions_request_history
ON exchange_sessions (request_id, id DESC);

CREATE TABLE IF NOT EXISTS exchange_session_reschedules (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id integer NOT NULL REFERENCES exchange_sessions(id) ON DELETE CASCADE,
  proposer_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  starts_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'accepted', 'declined', 'withdrawn', 'expired')),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (starts_at > created_at)
);

CREATE UNIQUE INDEX IF NOT EXISTS exchange_session_active_reschedule
ON exchange_session_reschedules (session_id) WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS exchange_session_completions (
  session_id integer NOT NULL REFERENCES exchange_sessions(id) ON DELETE CASCADE,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  marked_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, user_id)
);

CREATE TABLE IF NOT EXISTS exchange_reviews (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  session_id integer NOT NULL REFERENCES exchange_sessions(id) ON DELETE CASCADE,
  reviewer_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reviewee_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment varchar(400) NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, reviewer_id),
  CHECK (reviewer_id <> reviewee_id)
);

CREATE INDEX IF NOT EXISTS exchange_reviews_reviewee ON exchange_reviews (reviewee_id, id DESC);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash char(64) PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS exchange_notifications (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id integer NOT NULL REFERENCES exchange_requests(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN (
    'request_created', 'request_accepted', 'request_declined',
    'meeting_proposed', 'meeting_confirmed', 'meeting_declined',
    'reschedule_proposed', 'reschedule_accepted', 'reschedule_declined', 'meeting_marked'
  )),
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz
);

CREATE INDEX IF NOT EXISTS exchange_notifications_recent ON exchange_notifications (user_id, id DESC);
CREATE INDEX IF NOT EXISTS exchange_notifications_unread ON exchange_notifications (user_id) WHERE read_at IS NULL;
CREATE INDEX IF NOT EXISTS exchange_notifications_request ON exchange_notifications (request_id);

CREATE OR REPLACE FUNCTION notify_exchange_partner(exchange_id integer, actor_id integer, event_kind text)
RETURNS void LANGUAGE sql AS $$
  INSERT INTO exchange_notifications (user_id, request_id, kind)
  SELECT CASE WHEN actor_id = sender_id THEN recipient_id ELSE sender_id END, id, event_kind
  FROM exchange_requests WHERE id = exchange_id AND actor_id IN (sender_id, recipient_id);
$$;

CREATE OR REPLACE FUNCTION record_exchange_notification() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  exchange_id integer;
  original_proposer integer;
  responder_id integer;
BEGIN
  IF TG_TABLE_NAME = 'exchange_requests' THEN
    IF TG_OP = 'INSERT' THEN
      PERFORM notify_exchange_partner(NEW.id, NEW.sender_id, 'request_created');
    ELSIF NEW.status <> OLD.status AND NEW.status IN ('accepted', 'declined') THEN
      PERFORM notify_exchange_partner(NEW.id, NEW.recipient_id, 'request_' || NEW.status);
    END IF;
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'exchange_sessions' THEN
    exchange_id := NEW.request_id;
  ELSE
    SELECT request_id INTO exchange_id FROM exchange_sessions WHERE id = NEW.session_id;
  END IF;

  IF TG_TABLE_NAME = 'exchange_session_completions' THEN
    PERFORM notify_exchange_partner(exchange_id, NEW.user_id, 'meeting_marked');
  ELSIF TG_OP = 'INSERT' THEN
    PERFORM notify_exchange_partner(exchange_id, NEW.proposer_id,
      CASE WHEN TG_TABLE_NAME = 'exchange_sessions' THEN 'meeting_proposed' ELSE 'reschedule_proposed' END);
  ELSIF NEW.status <> OLD.status AND NEW.status IN ('accepted', 'confirmed', 'declined') THEN
    original_proposer := NEW.proposer_id;
    SELECT CASE WHEN sender_id = original_proposer THEN recipient_id ELSE sender_id END INTO responder_id
    FROM exchange_requests WHERE id = exchange_id;
    PERFORM notify_exchange_partner(exchange_id, responder_id,
      CASE WHEN TG_TABLE_NAME = 'exchange_sessions' THEN 'meeting_' ELSE 'reschedule_' END || NEW.status);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS notify_exchange_request ON exchange_requests;
CREATE TRIGGER notify_exchange_request AFTER INSERT OR UPDATE OF status ON exchange_requests
FOR EACH ROW EXECUTE FUNCTION record_exchange_notification();

DROP TRIGGER IF EXISTS notify_exchange_meeting ON exchange_sessions;
CREATE TRIGGER notify_exchange_meeting AFTER INSERT OR UPDATE OF status ON exchange_sessions
FOR EACH ROW EXECUTE FUNCTION record_exchange_notification();

DROP TRIGGER IF EXISTS notify_exchange_reschedule ON exchange_session_reschedules;
CREATE TRIGGER notify_exchange_reschedule AFTER INSERT OR UPDATE OF status ON exchange_session_reschedules
FOR EACH ROW EXECUTE FUNCTION record_exchange_notification();

DROP TRIGGER IF EXISTS notify_exchange_completion ON exchange_session_completions;
CREATE TRIGGER notify_exchange_completion AFTER INSERT ON exchange_session_completions
FOR EACH ROW EXECUTE FUNCTION record_exchange_notification();
