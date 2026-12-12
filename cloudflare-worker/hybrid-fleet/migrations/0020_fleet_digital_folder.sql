CREATE TABLE fleet_document_blobs (
  sha256 TEXT PRIMARY KEY NOT NULL,
  r2_key TEXT NOT NULL UNIQUE,
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 15728640),
  content_type TEXT NOT NULL CHECK (content_type = 'application/pdf'),
  created_at TEXT NOT NULL
);

CREATE TABLE fleet_documents (
  id TEXT PRIMARY KEY NOT NULL,
  machine_id TEXT NOT NULL,
  category TEXT NOT NULL CHECK (category IN ('registration', 'insurance', 'kteo', 'purchase', 'other')),
  title TEXT NOT NULL,
  document_date TEXT NOT NULL DEFAULT '',
  notes TEXT NOT NULL DEFAULT '',
  original_filename TEXT NOT NULL,
  sha256 TEXT NOT NULL REFERENCES fleet_document_blobs(sha256),
  size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 15728640),
  content_type TEXT NOT NULL CHECK (content_type = 'application/pdf'),
  source_module TEXT NOT NULL CHECK (source_module IN ('folder', 'insurance', 'kteo')),
  source_record_id TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL CHECK (revision > 0),
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  archived_at TEXT,
  archived_reason TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX fleet_documents_machine_order
  ON fleet_documents (machine_id, archived, category, document_date DESC, id);

CREATE INDEX fleet_documents_sha256
  ON fleet_documents (sha256, archived);

CREATE INDEX fleet_documents_source
  ON fleet_documents (source_module, source_record_id)
  WHERE source_record_id <> '';

CREATE TABLE fleet_document_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL REFERENCES fleet_documents(id),
  machine_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived', 'restored', 'linked')),
  operation_id TEXT NOT NULL,
  before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
  after_json TEXT NOT NULL CHECK (json_valid(after_json)),
  changed_at TEXT NOT NULL
);

CREATE INDEX fleet_document_history_doc
  ON fleet_document_history (document_id, revision DESC, id DESC);

CREATE TABLE fleet_compliance_requests (
  operation_id TEXT PRIMARY KEY NOT NULL,
  domain TEXT NOT NULL CHECK (domain IN ('document', 'insurance', 'kteo', 'notification')),
  fingerprint TEXT NOT NULL,
  response_json TEXT NOT NULL CHECK (json_valid(response_json)),
  committed_at TEXT NOT NULL
);

CREATE TABLE fleet_compliance_journal (
  cursor INTEGER PRIMARY KEY AUTOINCREMENT,
  operation_id TEXT NOT NULL UNIQUE,
  fingerprint TEXT NOT NULL,
  domain TEXT NOT NULL CHECK (domain IN ('document', 'insurance', 'kteo')),
  entity_type TEXT NOT NULL,
  machine_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  archived INTEGER NOT NULL CHECK (archived IN (0, 1)),
  before_data TEXT CHECK (before_data IS NULL OR json_valid(before_data)),
  data TEXT NOT NULL CHECK (json_valid(data)),
  sha256 TEXT NOT NULL DEFAULT '',
  committed_at TEXT NOT NULL
);

CREATE INDEX fleet_compliance_journal_domain
  ON fleet_compliance_journal (domain, machine_id, cursor);

CREATE TABLE fleet_compliance_sync_ack (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  epoch TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  acked_cursor INTEGER NOT NULL CHECK (acked_cursor >= 0),
  acked_at INTEGER NOT NULL
);
