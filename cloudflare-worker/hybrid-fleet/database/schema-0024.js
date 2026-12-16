const ensured = new WeakMap();

const STATEMENTS = [
  `CREATE TABLE IF NOT EXISTS fleet_central_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    revision INTEGER NOT NULL DEFAULT 1,
    config TEXT NOT NULL CHECK (json_valid(config)),
    updated_at TEXT NOT NULL,
    updated_by TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_central_settings_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    revision INTEGER NOT NULL,
    before_config TEXT CHECK (before_config IS NULL OR json_valid(before_config)),
    after_config TEXT NOT NULL CHECK (json_valid(after_config)),
    reason TEXT NOT NULL DEFAULT '',
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_bike_maintenance_overrides (
    machine_id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    config TEXT NOT NULL CHECK (json_valid(config)),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_invoice_resolution_audit (
    id TEXT PRIMARY KEY NOT NULL,
    job_id TEXT NOT NULL REFERENCES fleet_invoice_jobs(operation_id),
    action TEXT NOT NULL CHECK (action IN ('reconcile_confirmed', 'manual_link', 'dismiss', 'reopen', 'retry')),
    before_status TEXT NOT NULL,
    before_reason TEXT NOT NULL,
    before_machine_id TEXT NOT NULL,
    before_service_id TEXT NOT NULL,
    after_status TEXT NOT NULL,
    after_reason TEXT NOT NULL,
    after_machine_id TEXT NOT NULL,
    after_service_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    evidence TEXT NOT NULL CHECK (json_valid(evidence)),
    actor TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_invoice_resolution_audit_job
    ON fleet_invoice_resolution_audit(job_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS fleet_invoice_dismissed (
    job_id TEXT PRIMARY KEY NOT NULL REFERENCES fleet_invoice_jobs(operation_id),
    qr_hash TEXT NOT NULL,
    machine_id TEXT NOT NULL,
    service_id TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    reason TEXT NOT NULL,
    dismissed_at TEXT NOT NULL,
    dismissed_by TEXT NOT NULL,
    reopened_at TEXT,
    reopened_by TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_invoice_dismissed_active
    ON fleet_invoice_dismissed(qr_hash, machine_id, service_id)
    WHERE reopened_at IS NULL`,
  `CREATE TABLE IF NOT EXISTS fleet_service_trash (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_service_trash_machine
    ON fleet_service_trash(machine_id, deleted_at DESC, id)`,
  `CREATE TABLE IF NOT EXISTS fleet_service_merges (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_service_merges_machine
    ON fleet_service_merges(machine_id, merged_at DESC)`,
  `CREATE TABLE IF NOT EXISTS fleet_photo_qr_scans (
    machine_id TEXT NOT NULL,
    service_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    sha256 TEXT NOT NULL DEFAULT '',
    qr_scan_status TEXT NOT NULL DEFAULT '',
    qr_value TEXT NOT NULL DEFAULT '',
    linked_job_id TEXT NOT NULL DEFAULT '',
    scanned_at TEXT NOT NULL,
    PRIMARY KEY (machine_id, service_id, record_id)
  )`
];

/**
 * Ensures the strictly additive 0024 tables and indexes exist in D1 via the
 * Worker's bound FLEET_DB handle, memoized per db instance after first success.
 */
export async function ensureSchema0024(db) {
  if (!db) return;
  let pending = ensured.get(db);
  if (!pending) {
    pending = db.batch(STATEMENTS.map(sql => db.prepare(sql))).catch(err => {
      ensured.delete(db);
      throw err;
    });
    ensured.set(db, pending);
  }
  await pending;
}
