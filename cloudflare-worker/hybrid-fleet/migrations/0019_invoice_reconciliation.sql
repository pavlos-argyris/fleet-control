CREATE TABLE fleet_invoice_duplicate_audit (
  machine_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  duplicate_id TEXT NOT NULL,
  duplicate_revision INTEGER NOT NULL,
  canonical_id TEXT NOT NULL,
  canonical_revision INTEGER NOT NULL,
  plan_id TEXT NOT NULL,
  source_cursor INTEGER NOT NULL,
  backup_sha256 TEXT NOT NULL,
  evidence TEXT NOT NULL CHECK(json_valid(evidence)),
  applied_at TEXT NOT NULL,
  reversed_at TEXT,
  PRIMARY KEY(machine_id,duplicate_id,plan_id),
  CHECK(duplicate_id<>canonical_id)
);
CREATE INDEX fleet_invoice_duplicate_active ON fleet_invoice_duplicate_audit(machine_id,duplicate_id,duplicate_revision)
  WHERE reversed_at IS NULL;
