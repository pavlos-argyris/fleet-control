CREATE TABLE fleet_kteo_machine_settings (
  machine_id TEXT PRIMARY KEY NOT NULL,
  requirement_status TEXT NOT NULL DEFAULT 'unknown'
    CHECK (requirement_status IN ('required', 'not_required', 'unknown')),
  reason TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL CHECK (revision > 0),
  updated_at TEXT NOT NULL
);

CREATE TABLE fleet_kteo_records (
  id TEXT PRIMARY KEY NOT NULL,
  machine_id TEXT NOT NULL,
  document_id TEXT REFERENCES fleet_documents(id),
  pdf_sha256 TEXT REFERENCES fleet_document_blobs(sha256),
  inspection_date TEXT NOT NULL,
  next_due_date TEXT,
  result_status TEXT NOT NULL DEFAULT 'passed'
    CHECK (result_status IN ('passed', 'conditional', 'failed', 'unknown')),
  station_name TEXT NOT NULL DEFAULT '',
  certificate_number TEXT NOT NULL DEFAULT '',
  plate_on_document TEXT NOT NULL DEFAULT '',
  cost_cents INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0),
  currency TEXT NOT NULL DEFAULT 'EUR' CHECK (currency = 'EUR'),
  notes TEXT NOT NULL DEFAULT '',
  extraction_status TEXT NOT NULL DEFAULT 'manual'
    CHECK (extraction_status IN ('manual', 'extracted_confirmed', 'extracted_edited', 'needs_review')),
  manual_fields_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(manual_fields_json)),
  mismatch_warnings_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mismatch_warnings_json)),
  revision INTEGER NOT NULL CHECK (revision > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  archived_at TEXT,
  archived_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX fleet_kteo_records_machine_order
  ON fleet_kteo_records (machine_id, archived, inspection_date DESC, id DESC);

CREATE INDEX fleet_kteo_records_due
  ON fleet_kteo_records (archived, next_due_date, machine_id);

CREATE TABLE fleet_kteo_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id TEXT NOT NULL REFERENCES fleet_kteo_records(id),
  machine_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived')),
  operation_id TEXT NOT NULL,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT NOT NULL CHECK (json_valid(after_json)),
  changed_at TEXT NOT NULL
);

CREATE INDEX fleet_kteo_history_record
  ON fleet_kteo_history (record_id, revision DESC, id DESC);
