CREATE TABLE IF NOT EXISTS reminder_outbox(owner_id TEXT NOT NULL REFERENCES owners(id),revision INTEGER NOT NULL,created_at INTEGER NOT NULL,applied_at INTEGER,PRIMARY KEY(owner_id,revision));
