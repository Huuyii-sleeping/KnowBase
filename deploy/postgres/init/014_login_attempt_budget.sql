CREATE TABLE IF NOT EXISTS kh_login_attempt_budget (
  user_id UUID PRIMARY KEY REFERENCES kh_user(id) ON DELETE CASCADE,
  window_start TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL CHECK (attempts >= 0)
);
