CREATE TABLE fleet_invoice_handoff (
  id INTEGER PRIMARY KEY CHECK(id=1),
  epoch TEXT NOT NULL,
  manifest_hash TEXT NOT NULL,
  source_cursor INTEGER NOT NULL CHECK(source_cursor>=0),
  credential_id TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  completed_at INTEGER,
  replica_cursor INTEGER,
  applied_count INTEGER
);
