CREATE TABLE fleet_source_ledger (
  cursor INTEGER PRIMARY KEY REFERENCES fleet_source_deltas(cursor),
  state TEXT NOT NULL CHECK(state IN ('planning','applied','blocked')),
  next_row INTEGER NOT NULL DEFAULT 0 CHECK(next_row>=0),
  reason TEXT NOT NULL DEFAULT ''
);

CREATE TABLE fleet_source_ledger_plan (
  cursor INTEGER NOT NULL REFERENCES fleet_source_ledger(cursor),
  ordinal INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('machine','mileage')),
  machine_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  previous_revision INTEGER,
  previous_data TEXT CHECK(previous_data IS NULL OR json_valid(previous_data)),
  data TEXT NOT NULL CHECK(json_valid(data)),
  operation_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  committed_at TEXT NOT NULL,
  PRIMARY KEY(cursor,ordinal)
);
