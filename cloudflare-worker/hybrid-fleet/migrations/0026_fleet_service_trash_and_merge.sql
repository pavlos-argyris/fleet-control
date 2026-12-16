-- Strictly additive tables for Cloud service trash, restore, and reversible service merges (#190)
CREATE TABLE IF NOT EXISTS fleet_service_trash (
  id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT UNIQUE NOT NULL,
  machine_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('service', 'mileage')),
  label TEXT NOT NULL DEFAULT '',
  entry_json TEXT NOT NULL CHECK (json_valid(entry_json)),
  invoices_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(invoices_json)),
  jobs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(jobs_json)),
  reason TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL,
  deleted_by TEXT NOT NULL DEFAULT 'Fleet',
  restored_at TEXT,
  restored_by TEXT,
  restore_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS fleet_service_trash_machine
  ON fleet_service_trash(machine_id, deleted_at DESC, id);

CREATE TABLE IF NOT EXISTS fleet_service_merges (
  merge_id TEXT PRIMARY KEY NOT NULL,
  operation_id TEXT UNIQUE NOT NULL,
  machine_id TEXT NOT NULL,
  primary_entry_id TEXT NOT NULL,
  secondary_entry_id TEXT NOT NULL,
  before_primary_json TEXT NOT NULL CHECK (json_valid(before_primary_json)),
  before_secondary_json TEXT NOT NULL CHECK (json_valid(before_secondary_json)),
  before_machine_json TEXT NOT NULL CHECK (json_valid(before_machine_json)),
  moved_invoices_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(moved_invoices_json)),
  moved_jobs_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(moved_jobs_json)),
  moved_baseline_links_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(moved_baseline_links_json)),
  reason TEXT NOT NULL DEFAULT '',
  merged_at TEXT NOT NULL,
  merged_by TEXT NOT NULL DEFAULT 'Fleet',
  unmerged_at TEXT,
  unmerged_by TEXT,
  unmerge_reason TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS fleet_service_merges_machine
  ON fleet_service_merges(machine_id, merged_at DESC);

CREATE TABLE IF NOT EXISTS fleet_photo_qr_scans (
  machine_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  record_id TEXT NOT NULL,
  sha256 TEXT NOT NULL DEFAULT '',
  qr_scan_status TEXT NOT NULL DEFAULT '',
  qr_value TEXT NOT NULL DEFAULT '',
  linked_job_id TEXT NOT NULL DEFAULT '',
  scanned_at TEXT NOT NULL,
  PRIMARY KEY (machine_id, service_id, record_id)
);
