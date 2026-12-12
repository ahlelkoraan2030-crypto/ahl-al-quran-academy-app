CREATE TABLE IF NOT EXISTS teachers (id TEXT PRIMARY KEY, name TEXT NOT NULL, pin_salt TEXT NOT NULL, pin_hash TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS students (id TEXT PRIMARY KEY, name TEXT NOT NULL, teacher_id TEXT NOT NULL REFERENCES teachers(id), pin_salt TEXT NOT NULL, pin_hash TEXT NOT NULL, monthly_quota INTEGER NOT NULL DEFAULT 0, monthly_used INTEGER NOT NULL DEFAULT 0, month_key TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS calls (id TEXT PRIMARY KEY, teacher_id TEXT NOT NULL, student_id TEXT NOT NULL, mode TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, ended_at INTEGER);
CREATE TABLE IF NOT EXISTS signals (id INTEGER PRIMARY KEY AUTOINCREMENT, call_id TEXT NOT NULL, from_role TEXT NOT NULL, from_id TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS recordings (id TEXT PRIMARY KEY, call_id TEXT NOT NULL, teacher_id TEXT NOT NULL, student_id TEXT NOT NULL, b2_key TEXT NOT NULL, content_type TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS idx_students_teacher ON students(teacher_id);
CREATE INDEX IF NOT EXISTS idx_signals_call ON signals(call_id,id);
CREATE INDEX IF NOT EXISTS idx_recordings_created ON recordings(created_at);
