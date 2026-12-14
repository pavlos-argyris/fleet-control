import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SHA256_RE = /^[a-f0-9]{64}$/;
const EPOCH_RE = /^[a-f0-9]{32}$/;

function sha256Hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

export function initializeComplianceReplica(db, epoch) {
  if (!EPOCH_RE.test(epoch || '')) throw new Error('invalid_compliance_epoch');
  db.exec(`
    CREATE TABLE IF NOT EXISTS compliance_checkpoint (
      id INTEGER PRIMARY KEY CHECK(id = 1),
      epoch TEXT NOT NULL,
      cursor INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS compliance_document_blobs (
      sha256 TEXT PRIMARY KEY NOT NULL,
      size_bytes INTEGER NOT NULL,
      content_type TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_documents (
      id TEXT PRIMARY KEY NOT NULL,
      machine_id TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      document_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      original_filename TEXT NOT NULL,
      sha256 TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      source_module TEXT NOT NULL,
      source_record_id TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      archived_at TEXT,
      archived_reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_insurance_policies (
      id TEXT PRIMARY KEY NOT NULL,
      machine_id TEXT NOT NULL,
      document_id TEXT,
      sha256 TEXT,
      revision INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_kteo_settings (
      machine_id TEXT PRIMARY KEY NOT NULL,
      requirement_status TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      revision INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_kteo_records (
      id TEXT PRIMARY KEY NOT NULL,
      machine_id TEXT NOT NULL,
      document_id TEXT,
      sha256 TEXT,
      revision INTEGER NOT NULL,
      archived INTEGER NOT NULL DEFAULT 0,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_vehicle_profiles (
      machine_id TEXT PRIMARY KEY NOT NULL,
      registration_document_id TEXT,
      registration_pdf_sha256 TEXT,
      purchase_document_id TEXT,
      revision INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS compliance_journal_log (
      cursor INTEGER PRIMARY KEY,
      operation_id TEXT NOT NULL UNIQUE,
      domain TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      machine_id TEXT NOT NULL,
      record_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      data_json TEXT NOT NULL,
      committed_at TEXT NOT NULL
    );
  `);
  const existing = db.prepare('SELECT epoch FROM compliance_checkpoint WHERE id=1').get();
  if (!existing) {
    db.prepare('INSERT INTO compliance_checkpoint(id, epoch, cursor) VALUES(1, ?, 0)').run(epoch);
  } else if (existing.epoch !== epoch) {
    throw new Error('compliance_epoch_mismatch');
  }
}

export function openComplianceReplica(sqlitePath, epoch) {
  fs.mkdirSync(path.dirname(sqlitePath), { recursive: true });
  const db = new DatabaseSync(sqlitePath);
  initializeComplianceReplica(db, epoch);
  return db;
}

function blobPath(blobDir, sha256) {
  if (!SHA256_RE.test(sha256 || '')) throw new Error('invalid_blob_sha256');
  return path.join(blobDir, sha256 + '.pdf');
}

async function ensureLocalBlob(blobDir, sha256, expectedSize, pullDocument) {
  if (!sha256) return;
  fs.mkdirSync(blobDir, { recursive: true });
  const target = blobPath(blobDir, sha256);
  if (fs.existsSync(target)) {
    const existing = fs.readFileSync(target);
    if (sha256Hex(existing) === sha256 && (!expectedSize || existing.byteLength === expectedSize)) {
      return;
    }
    throw new Error('local_blob_corrupted');
  }
  const bytes = new Uint8Array(await pullDocument(sha256));
  const actualSha = sha256Hex(bytes);
  if (actualSha !== sha256) throw new Error('remote_blob_digest_mismatch');
  if (expectedSize && bytes.byteLength !== expectedSize) throw new Error('remote_blob_size_mismatch');
  const tmp = path.join(blobDir, `.tmp-${sha256}-${process.pid}-${Date.now()}`);
  fs.writeFileSync(tmp, bytes);
  fs.renameSync(tmp, target);
}

function applyComplianceChange(db, change) {
  db.prepare(
    `INSERT OR IGNORE INTO compliance_journal_log(
       cursor, operation_id, domain, entity_type, machine_id, record_id, revision, data_json, committed_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    change.cursor,
    change.operationId,
    change.domain,
    change.entityType,
    change.machineId,
    change.recordId,
    change.revision,
    JSON.stringify(change.data),
    change.committedAt
  );

  if (change.domain === 'document' && change.entityType === 'document') {
    const d = change.data;
    db.prepare(
      `INSERT OR IGNORE INTO compliance_document_blobs(sha256, size_bytes, content_type, created_at)
       VALUES (?, ?, 'application/pdf', ?)`
    ).run(d.sha256, d.sizeBytes, d.createdAt || change.committedAt);
    db.prepare(
      `INSERT INTO compliance_documents(
         id, machine_id, category, title, document_date, notes, original_filename,
         sha256, size_bytes, source_module, source_record_id, revision, archived,
         archived_at, archived_reason, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         category = excluded.category,
         title = excluded.title,
         document_date = excluded.document_date,
         notes = excluded.notes,
         revision = excluded.revision,
         archived = excluded.archived,
         archived_at = excluded.archived_at,
         archived_reason = excluded.archived_reason,
         updated_at = excluded.updated_at
       WHERE excluded.revision >= compliance_documents.revision`
    ).run(
      d.id, d.machineId, d.category, d.title, d.documentDate || '', d.notes || '', d.originalFilename,
      d.sha256, d.sizeBytes, d.sourceModule || 'folder', d.sourceRecordId || '',
      d.revision, d.archived ? 1 : 0, d.archivedAt || null, d.archivedReason || '',
      d.createdAt, d.updatedAt
    );
    return;
  }

  if (change.domain === 'document' && change.entityType === 'vehicle_profile') {
    const d = change.data;
    db.prepare(
      `INSERT INTO compliance_vehicle_profiles(
         machine_id, registration_document_id, registration_pdf_sha256, purchase_document_id, revision, data_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(machine_id) DO UPDATE SET
         registration_document_id = excluded.registration_document_id,
         registration_pdf_sha256 = excluded.registration_pdf_sha256,
         purchase_document_id = excluded.purchase_document_id,
         revision = excluded.revision,
         data_json = excluded.data_json,
         updated_at = excluded.updated_at
       WHERE excluded.revision >= compliance_vehicle_profiles.revision`
    ).run(
      d.machineId, d.registrationDocumentId || null, d.registrationPdfSha256 || null,
      d.purchaseDocumentId || null, d.revision, JSON.stringify(d), d.updatedAt
    );
    return;
  }

  if (change.domain === 'insurance' && change.entityType === 'insurance_policy') {
    const d = change.data;
    db.prepare(
      `INSERT INTO compliance_insurance_policies(
         id, machine_id, document_id, sha256, revision, archived, data_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         document_id = excluded.document_id,
         sha256 = excluded.sha256,
         revision = excluded.revision,
         archived = excluded.archived,
         data_json = excluded.data_json,
         updated_at = excluded.updated_at
       WHERE excluded.revision >= compliance_insurance_policies.revision`
    ).run(
      d.id, d.machineId, d.documentId || null, d.pdfSha256 || null,
      d.revision, d.archived ? 1 : 0, JSON.stringify(d), d.updatedAt
    );
    return;
  }

  if (change.domain === 'kteo' && change.entityType === 'kteo_setting') {
    const d = change.data;
    db.prepare(
      `INSERT INTO compliance_kteo_settings(machine_id, requirement_status, reason, revision, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(machine_id) DO UPDATE SET
         requirement_status = excluded.requirement_status,
         reason = excluded.reason,
         revision = excluded.revision,
         updated_at = excluded.updated_at
       WHERE excluded.revision >= compliance_kteo_settings.revision`
    ).run(d.machineId, d.requirementStatus, d.reason || '', d.revision, d.updatedAt);
    return;
  }

  if (change.domain === 'kteo' && change.entityType === 'kteo_record') {
    const d = change.data;
    db.prepare(
      `INSERT INTO compliance_kteo_records(
         id, machine_id, document_id, sha256, revision, archived, data_json, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         document_id = excluded.document_id,
         sha256 = excluded.sha256,
         revision = excluded.revision,
         archived = excluded.archived,
         data_json = excluded.data_json,
         updated_at = excluded.updated_at
       WHERE excluded.revision >= compliance_kteo_records.revision`
    ).run(
      d.id, d.machineId, d.documentId || null, d.pdfSha256 || null,
      d.revision, d.archived ? 1 : 0, JSON.stringify(d), d.updatedAt
    );
  }
}

export async function syncComplianceReplica({ db, blobDir, epoch, pullDelta, pullDocument, ackCursor }) {
  initializeComplianceReplica(db, epoch);
  let { cursor } = db.prepare('SELECT cursor FROM compliance_checkpoint WHERE id=1').get();
  let applied = 0;
  let hasMore = true;
  while (hasMore) {
    const page = await pullDelta(cursor);
    if (page.epoch !== epoch) throw new Error('compliance_epoch_mismatch');
    for (const change of page.changes) {
      if (change.sha256) {
        const expectedSize = change.data?.sizeBytes ?? change.data?.pdfSizeBytes ?? null;
        await ensureLocalBlob(blobDir, change.sha256, expectedSize, pullDocument);
      }
    }
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const change of page.changes) {
        if (change.cursor <= cursor) continue;
        applyComplianceChange(db, change);
        cursor = change.cursor;
        applied++;
      }
      db.prepare('UPDATE compliance_checkpoint SET cursor=? WHERE id=1').run(cursor);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
    if (ackCursor && page.changes.length > 0) {
      await ackCursor(cursor);
    }
    hasMore = Boolean(page.hasMore);
    if (!page.changes.length) break;
  }
  return { epoch, cursor, applied };
}

export function readOfflineCompliancePdf(db, blobDir, documentId) {
  const doc = db.prepare('SELECT * FROM compliance_documents WHERE id=?').get(documentId);
  if (!doc) throw new Error('offline_document_missing');
  const file = blobPath(blobDir, doc.sha256);
  if (!fs.existsSync(file)) throw new Error('offline_blob_missing');
  const bytes = fs.readFileSync(file);
  if (bytes.byteLength !== doc.size_bytes || sha256Hex(bytes) !== doc.sha256) {
    throw new Error('offline_blob_digest_mismatch');
  }
  return { document: doc, bytes: new Uint8Array(bytes) };
}

export function exportComplianceBackup(db, blobDir) {
  const checkpoint = db.prepare('SELECT epoch, cursor FROM compliance_checkpoint WHERE id=1').get();
  const blobs = db.prepare('SELECT * FROM compliance_document_blobs ORDER BY sha256').all();
  const documents = db.prepare('SELECT * FROM compliance_documents ORDER BY id').all();
  const insurancePolicies = db.prepare('SELECT * FROM compliance_insurance_policies ORDER BY id').all();
  const kteoSettings = db.prepare('SELECT * FROM compliance_kteo_settings ORDER BY machine_id').all();
  const kteoRecords = db.prepare('SELECT * FROM compliance_kteo_records ORDER BY id').all();
  const vehicleProfiles = db.prepare('SELECT * FROM compliance_vehicle_profiles ORDER BY machine_id').all();
  const journal = db.prepare('SELECT * FROM compliance_journal_log ORDER BY cursor').all();

  const blobData = {};
  for (const b of blobs) {
    const p = blobPath(blobDir, b.sha256);
    if (!fs.existsSync(p)) throw new Error('backup_blob_missing:' + b.sha256);
    const bytes = fs.readFileSync(p);
    if (sha256Hex(bytes) !== b.sha256 || bytes.byteLength !== b.size_bytes) {
      throw new Error('backup_blob_corrupted:' + b.sha256);
    }
    blobData[b.sha256] = bytes.toString('base64');
  }

  const payload = {
    format: 'fleet-compliance-backup-v1',
    checkpoint,
    blobs,
    documents,
    insurancePolicies,
    kteoSettings,
    kteoRecords,
    vehicleProfiles,
    journal,
    blobData
  };
  const manifestSha256 = sha256Hex(Buffer.from(JSON.stringify(payload)));
  return { ...payload, manifestSha256 };
}

export function restoreComplianceBackup(backup, targetSqlitePath, targetBlobDir) {
  const { manifestSha256, ...body } = backup;
  const computed = sha256Hex(Buffer.from(JSON.stringify(body)));
  if (computed !== manifestSha256) throw new Error('backup_manifest_mismatch');

  fs.mkdirSync(targetBlobDir, { recursive: true });
  for (const b of body.blobs) {
    const bytes = Buffer.from(body.blobData[b.sha256] || '', 'base64');
    if (sha256Hex(bytes) !== b.sha256 || bytes.byteLength !== b.size_bytes) {
      throw new Error('restore_blob_corrupted:' + b.sha256);
    }
    fs.writeFileSync(blobPath(targetBlobDir, b.sha256), bytes);
  }

  const db = openComplianceReplica(targetSqlitePath, body.checkpoint.epoch);
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const b of body.blobs) {
      db.prepare('INSERT OR REPLACE INTO compliance_document_blobs(sha256, size_bytes, content_type, created_at) VALUES(?,?,?,?)')
        .run(b.sha256, b.size_bytes, b.content_type, b.created_at);
    }
    for (const d of body.documents) {
      db.prepare(
        `INSERT OR REPLACE INTO compliance_documents(
           id, machine_id, category, title, document_date, notes, original_filename,
           sha256, size_bytes, source_module, source_record_id, revision, archived,
           archived_at, archived_reason, created_at, updated_at
         ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
      ).run(
        d.id, d.machine_id, d.category, d.title, d.document_date, d.notes, d.original_filename,
        d.sha256, d.size_bytes, d.source_module, d.source_record_id, d.revision, d.archived,
        d.archived_at, d.archived_reason, d.created_at, d.updated_at
      );
    }
    for (const p of body.insurancePolicies || []) {
      db.prepare('INSERT OR REPLACE INTO compliance_insurance_policies(id, machine_id, document_id, sha256, revision, archived, data_json, updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(p.id, p.machine_id, p.document_id, p.sha256, p.revision, p.archived, p.data_json, p.updated_at);
    }
    for (const s of body.kteoSettings || []) {
      db.prepare('INSERT OR REPLACE INTO compliance_kteo_settings(machine_id, requirement_status, reason, revision, updated_at) VALUES(?,?,?,?,?)')
        .run(s.machine_id, s.requirement_status, s.reason, s.revision, s.updated_at);
    }
    for (const k of body.kteoRecords || []) {
      db.prepare('INSERT OR REPLACE INTO compliance_kteo_records(id, machine_id, document_id, sha256, revision, archived, data_json, updated_at) VALUES(?,?,?,?,?,?,?,?)')
        .run(k.id, k.machine_id, k.document_id, k.sha256, k.revision, k.archived, k.data_json, k.updated_at);
    }
    for (const vp of body.vehicleProfiles || []) {
      db.prepare('INSERT OR REPLACE INTO compliance_vehicle_profiles(machine_id, registration_document_id, registration_pdf_sha256, purchase_document_id, revision, data_json, updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(vp.machine_id, vp.registration_document_id, vp.registration_pdf_sha256, vp.purchase_document_id, vp.revision, vp.data_json, vp.updated_at);
    }
    for (const j of body.journal || []) {
      db.prepare('INSERT OR REPLACE INTO compliance_journal_log(cursor, operation_id, domain, entity_type, machine_id, record_id, revision, data_json, committed_at) VALUES(?,?,?,?,?,?,?,?,?)')
        .run(j.cursor, j.operation_id, j.domain, j.entity_type, j.machine_id, j.record_id, j.revision, j.data_json, j.committed_at);
    }
    db.prepare('UPDATE compliance_checkpoint SET cursor=? WHERE id=1').run(body.checkpoint.cursor);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  return db;
}
