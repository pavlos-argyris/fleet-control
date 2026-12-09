ALTER TABLE fleet_invoice_jobs ADD COLUMN generation INTEGER NOT NULL DEFAULT 0;
ALTER TABLE fleet_invoice_jobs ADD COLUMN recovery_checked INTEGER NOT NULL DEFAULT 0;
CREATE INDEX fleet_invoice_jobs_recovery ON fleet_invoice_jobs(status,recovery_checked,reason,operation_id);
CREATE INDEX fleet_invoice_jobs_running ON fleet_invoice_jobs(status,lease_until);

CREATE TABLE fleet_invoice_retry_batches (
  id TEXT PRIMARY KEY NOT NULL,
  receipt_token TEXT NOT NULL,
  fingerprint TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX fleet_invoice_retry_batches_latest ON fleet_invoice_retry_batches(created_at DESC);
CREATE TABLE fleet_invoice_retry_items (
  batch_id TEXT NOT NULL REFERENCES fleet_invoice_retry_batches(id),
  operation_id TEXT NOT NULL,
  generation INTEGER NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(batch_id,operation_id)
);
CREATE INDEX fleet_invoice_retry_items_live ON fleet_invoice_retry_items(operation_id,generation)
  WHERE status IN ('queued','running');

CREATE TABLE fleet_invoice_job_operations (
  operation_id TEXT PRIMARY KEY NOT NULL,
  fingerprint TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES fleet_invoice_jobs(operation_id)
);

CREATE TABLE fleet_invoice_attempts (
  operation_id TEXT NOT NULL REFERENCES fleet_invoice_jobs(operation_id),
  generation INTEGER NOT NULL,
  lease_token TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  finished_at INTEGER,
  status TEXT NOT NULL,
  reason TEXT NOT NULL,
  PRIMARY KEY(operation_id,generation,lease_token)
);

CREATE TRIGGER fleet_invoice_job_progress AFTER UPDATE OF status,lease_token ON fleet_invoice_jobs
BEGIN
  UPDATE fleet_invoice_attempts SET finished_at=CAST(unixepoch('subsec')*1000 AS INTEGER), status=NEW.status,
    reason=CASE WHEN NEW.status='running' THEN 'invoice_lease_expired' ELSE NEW.reason END
    WHERE operation_id=OLD.operation_id AND generation=OLD.generation AND lease_token=OLD.lease_token
      AND finished_at IS NULL AND (NEW.lease_token IS NULL OR NEW.lease_token<>OLD.lease_token);
  INSERT INTO fleet_invoice_attempts(operation_id,generation,lease_token,started_at,status,reason)
    SELECT NEW.operation_id,NEW.generation,NEW.lease_token,CAST(unixepoch('subsec')*1000 AS INTEGER),'running',''
    WHERE NEW.status='running' AND (OLD.lease_token IS NULL OR OLD.lease_token<>NEW.lease_token);
  UPDATE fleet_invoice_retry_items SET status=NEW.status,reason=NEW.reason
    WHERE operation_id=NEW.operation_id AND generation=NEW.generation AND status IN ('queued','running');
END;
