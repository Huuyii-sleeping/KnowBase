CREATE TABLE IF NOT EXISTS kh_answer_request_budget (
  user_id UUID PRIMARY KEY REFERENCES kh_user(id) ON DELETE CASCADE,
  window_day DATE NOT NULL,
  requests INTEGER NOT NULL CHECK (requests > 0)
);
