const ensured = new WeakMap();

const STATEMENTS = [
  // 0020: Digital folder & compliance sync
  `CREATE TABLE IF NOT EXISTS fleet_document_blobs (
    sha256 TEXT PRIMARY KEY NOT NULL,
    r2_key TEXT NOT NULL UNIQUE,
    size_bytes INTEGER NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 15728640),
    content_type TEXT NOT NULL CHECK (content_type = 'application/pdf'),
    created_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_documents (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_documents_machine_order
    ON fleet_documents (machine_id, archived, category, document_date DESC, id)`,
  `CREATE INDEX IF NOT EXISTS fleet_documents_sha256
    ON fleet_documents (sha256, archived)`,
  `CREATE INDEX IF NOT EXISTS fleet_documents_source
    ON fleet_documents (source_module, source_record_id)
    WHERE source_record_id <> ''`,
  `CREATE TABLE IF NOT EXISTS fleet_document_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    document_id TEXT NOT NULL REFERENCES fleet_documents(id),
    machine_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived', 'restored', 'linked')),
    operation_id TEXT NOT NULL,
    before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    changed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_document_history_doc
    ON fleet_document_history (document_id, revision DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS fleet_compliance_requests (
    operation_id TEXT PRIMARY KEY NOT NULL,
    domain TEXT NOT NULL CHECK (domain IN ('document', 'insurance', 'kteo', 'notification')),
    fingerprint TEXT NOT NULL,
    response_json TEXT NOT NULL CHECK (json_valid(response_json)),
    committed_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_compliance_journal (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_compliance_journal_domain
    ON fleet_compliance_journal (domain, machine_id, cursor)`,
  `CREATE TABLE IF NOT EXISTS fleet_compliance_sync_ack (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    epoch TEXT NOT NULL,
    credential_id TEXT NOT NULL,
    acked_cursor INTEGER NOT NULL CHECK (acked_cursor >= 0),
    acked_at INTEGER NOT NULL
  )`,

  // 0021: Insurance
  `CREATE TABLE IF NOT EXISTS fleet_insurance_policies (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_insurance_machine_order
    ON fleet_insurance_policies (machine_id, archived, start_date DESC, end_date DESC, id)`,
  `CREATE INDEX IF NOT EXISTS fleet_insurance_expiry
    ON fleet_insurance_policies (archived, end_date, machine_id)`,
  `CREATE TABLE IF NOT EXISTS fleet_insurance_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    policy_id TEXT NOT NULL REFERENCES fleet_insurance_policies(id),
    machine_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived')),
    operation_id TEXT NOT NULL,
    before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    changed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_insurance_history_policy
    ON fleet_insurance_history (policy_id, revision DESC, id DESC)`,

  // 0022: KTEO
  `CREATE TABLE IF NOT EXISTS fleet_kteo_machine_settings (
    machine_id TEXT PRIMARY KEY NOT NULL,
    requirement_status TEXT NOT NULL DEFAULT 'unknown'
      CHECK (requirement_status IN ('required', 'not_required', 'unknown')),
    reason TEXT NOT NULL DEFAULT '',
    revision INTEGER NOT NULL CHECK (revision > 0),
    updated_at TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_kteo_records (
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
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_kteo_records_machine_order
    ON fleet_kteo_records (machine_id, archived, inspection_date DESC, id DESC)`,
  `CREATE INDEX IF NOT EXISTS fleet_kteo_records_due
    ON fleet_kteo_records (archived, next_due_date, machine_id)`,
  `CREATE TABLE IF NOT EXISTS fleet_kteo_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    record_id TEXT NOT NULL REFERENCES fleet_kteo_records(id),
    machine_id TEXT NOT NULL,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('created', 'updated', 'archived')),
    operation_id TEXT NOT NULL,
    before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    changed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_kteo_history_record
    ON fleet_kteo_history (record_id, revision DESC, id DESC)`,

  // 0023: Obligations & notifications
  `CREATE TABLE IF NOT EXISTS fleet_notification_events (
    id TEXT PRIMARY KEY NOT NULL,
    dedup_key TEXT NOT NULL UNIQUE,
    domain TEXT NOT NULL CHECK (domain IN ('insurance', 'kteo')),
    machine_id TEXT NOT NULL,
    machine_name TEXT NOT NULL DEFAULT '',
    source_record_id TEXT NOT NULL DEFAULT '',
    threshold_kind TEXT NOT NULL CHECK (
      threshold_kind IN ('before_30d', 'before_15d', 'before_7d', 'before_1d', 'overdue_daily', 'coverage_gap')
    ),
    due_date TEXT NOT NULL,
    trigger_date TEXT NOT NULL,
    status TEXT NOT NULL CHECK (
      status IN ('pending', 'sent', 'delivery_unavailable', 'delivery_failed', 'acknowledged', 'cancelled')
    ),
    delivery_channel TEXT NOT NULL DEFAULT 'in_app' CHECK (delivery_channel IN ('in_app', 'web_push')),
    deep_link TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    sent_at TEXT,
    acknowledged_at TEXT,
    cancelled_at TEXT,
    cancel_reason TEXT NOT NULL DEFAULT '',
    error_code TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_notification_events_status
    ON fleet_notification_events (status, trigger_date DESC, domain, machine_id)`,
  `CREATE INDEX IF NOT EXISTS fleet_notification_events_machine
    ON fleet_notification_events (machine_id, domain, status)`,
  `CREATE TABLE IF NOT EXISTS fleet_admin_push_subscriptions (
    id TEXT PRIMARY KEY NOT NULL,
    owner_scope TEXT NOT NULL DEFAULT 'fleet-owner' CHECK (owner_scope = 'fleet-owner'),
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth_secret TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
    last_success_at TEXT,
    last_error TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_admin_push_active
    ON fleet_admin_push_subscriptions (active, owner_scope)`,
  `CREATE TABLE IF NOT EXISTS fleet_notification_runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_date_athens TEXT NOT NULL,
    trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual', 'write_hook')),
    evaluated_count INTEGER NOT NULL DEFAULT 0,
    created_count INTEGER NOT NULL DEFAULT 0,
    cancelled_count INTEGER NOT NULL DEFAULT 0,
    pushed_count INTEGER NOT NULL DEFAULT 0,
    failed_count INTEGER NOT NULL DEFAULT 0,
    ran_at TEXT NOT NULL
  )`,

  // 0025: Vehicle registration profile, purchase cost & private VAPID keypair
  `CREATE TABLE IF NOT EXISTS fleet_vehicle_profiles (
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
  )`,
  `CREATE TABLE IF NOT EXISTS fleet_vehicle_profile_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    machine_id TEXT NOT NULL,
    document_id TEXT,
    revision INTEGER NOT NULL,
    action TEXT NOT NULL CHECK (action IN ('registration_confirmed', 'profile_updated', 'purchase_updated')),
    operation_id TEXT NOT NULL,
    before_json TEXT CHECK (before_json IS NULL OR json_valid(before_json)),
    after_json TEXT NOT NULL CHECK (json_valid(after_json)),
    changed_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS fleet_vehicle_profile_history_machine
    ON fleet_vehicle_profile_history (machine_id, revision DESC, id DESC)`,
  `CREATE TABLE IF NOT EXISTS fleet_web_push_vapid (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    public_key TEXT NOT NULL,
    private_jwk TEXT NOT NULL,
    subject TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`
];

/**
 * Ensures all additive Fleet Next tables (0020-0023 & 0025) exist in D1 via
 * the Worker's bound FLEET_DB handle, memoized per db instance after first success.
 */
export async function ensureFleetNextSchema(db) {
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
