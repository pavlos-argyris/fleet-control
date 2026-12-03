CREATE TABLE fleet_workspace_authority (
  id INTEGER PRIMARY KEY CHECK(id=1),
  epoch TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  source_cursor INTEGER NOT NULL,
  journal_cursor INTEGER NOT NULL,
  applied_cursor INTEGER NOT NULL,
  accepted_at INTEGER NOT NULL
);

CREATE TABLE fleet_workspace_requests (
  operation_id TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL,
  proof TEXT NOT NULL CHECK(json_valid(proof)),
  committed_at TEXT NOT NULL
);

CREATE TABLE fleet_workspace_journal (
  operation_id TEXT PRIMARY KEY NOT NULL REFERENCES fleet_mutations(operation_id),
  before_data TEXT CHECK(before_data IS NULL OR json_valid(before_data))
);

CREATE INDEX fleet_workspace_history_order ON fleet_records
  (kind,machine_id,COALESCE(json_extract(data,'$.date'),''),record_id) WHERE deleted=0;
CREATE INDEX fleet_workspace_service_queue ON fleet_invoice_jobs (machine_id,service_id,status);
