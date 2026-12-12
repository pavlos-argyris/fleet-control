CREATE TABLE fleet_insurance_policies (
  id TEXT PRIMARY KEY NOT NULL,
  machine_id TEXT NOT NULL,
  document_id TEXT REFERENCES fleet_documents(id),
  pdf_sha256 TEXT REFERENCES fleet_document_blobs(sha256),
  insurer TEXT NOT NULL DEFAULT '',
  policy_number TEXT NOT NULL DEFAULT '',
  plate_on_policy TEXT NOT NULL DEFAULT '',
  start_date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_date TEXT NOT NULL,
  end_time TEXT NOT NULL DEFAULT '',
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

CREATE INDEX fleet_insurance_machine_order
  ON fleet_insurance_policies (machine_id, archived, start_date DESC, end_date DESC, id);

CREATE INDEX fleet_insurance_expiry
  ON fleet_insurance_policies (archived, end_date, machine_id);

CREATE TABLE fleet_insurance_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  policy_id TEXT NOT NULL REFERENCES fleet_insurance_policies(id),
  machine_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived')),
  operation_id TEXT NOT NULL,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT NOT NULL CHECK (json_valid(after_json)),
  changed_at TEXT NOT NULL
);

CREATE INDEX fleet_insurance_history_policy
  ON fleet_insurance_history (policy_id, revision DESC, id DESC);
