CREATE TABLE fleet_vehicle_profiles (
  machine_id TEXT PRIMARY KEY NOT NULL,
  plate_on_license TEXT NOT NULL DEFAULT '',
  make TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  displacement_cc INTEGER CHECK (displacement_cc IS NULL OR (displacement_cc >= 0 AND displacement_cc <= 10000)),
  vin TEXT NOT NULL DEFAULT '',
  first_registration_date TEXT NOT NULL DEFAULT '',
  fuel TEXT NOT NULL DEFAULT '',
  power_kw TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '',
  seats INTEGER CHECK (seats IS NULL OR (seats >= 0 AND seats <= 20)),
  holder_name TEXT NOT NULL DEFAULT '',
  category_code TEXT NOT NULL DEFAULT '',
  extra_fields_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(extra_fields_json)),
  registration_document_id TEXT REFERENCES fleet_documents(id),
  registration_pdf_sha256 TEXT REFERENCES fleet_document_blobs(sha256),
  extraction_status TEXT NOT NULL DEFAULT 'manual'
    CHECK (extraction_status IN ('manual', 'extracted_confirmed', 'extracted_edited', 'needs_review', 'needs_ocr')),
  manual_fields_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(manual_fields_json)),
  mismatch_warnings_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(mismatch_warnings_json)),
  purchase_cost_cents INTEGER CHECK (purchase_cost_cents IS NULL OR purchase_cost_cents >= 0),
  purchase_currency TEXT NOT NULL DEFAULT 'EUR' CHECK (purchase_currency = 'EUR'),
  purchase_date TEXT NOT NULL DEFAULT '',
  purchase_document_id TEXT REFERENCES fleet_documents(id),
  purchase_notes TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE fleet_vehicle_profile_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  machine_id TEXT NOT NULL,
  document_id TEXT,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('registration_confirmed', 'profile_updated', 'purchase_updated')),
  operation_id TEXT NOT NULL,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT NOT NULL CHECK (json_valid(after_json)),
  changed_at TEXT NOT NULL
);

CREATE INDEX fleet_vehicle_profile_history_machine
  ON fleet_vehicle_profile_history (machine_id, revision DESC, id DESC);

CREATE TABLE fleet_web_push_vapid (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  public_key TEXT NOT NULL,
  private_jwk TEXT NOT NULL,
  subject TEXT NOT NULL,
  created_at TEXT NOT NULL
);
