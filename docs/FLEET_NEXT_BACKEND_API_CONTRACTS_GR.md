# Fleet Next Wave 2 — Backend API Contracts (#151–#154)

Αυτό το έγγραφο περιγράφει τα σταθερά HTTP API contracts, τα D1 schemas, τα feature flags και τα συμβόλαια Android backup/sync για τα backend modules των Issues **#151, #152, #153 και #154**. Προορίζεται για τον μελλοντικό UI agent και για τον συντονιστή ενσωμάτωσης **#158**.

- **Βάση αυθεντικοποίησης Web**: Όλα τα `/api/fleet-web/v1/*` endpoints απαιτούν ενεργή συνεδρία PIN (`__Host-fleetSession` cookie). Οι εγγραφές (`POST`/`PATCH`/`PUT`/`DELETE`) απαιτούν επιπλέον `Origin` same-origin, `X-Fleet-CSRF`, `workspaceAuthority` (`fleet_workspace_authority`) και `operationId` (`^[a-zA-Z0-9][a-zA-Z0-9_.:-]{15,159}$`) για idempotency.
- **Βάση συγχρονισμού Android**: Όλα τα `/api/fleet-sync/v1/compliance-*` endpoints απαιτούν `Authorization: Bearer <id>.<secret>` (`fleet_sync_credentials`) και `X-Fleet-Epoch`.
- **Όλα τα flags default `'0'`**: Ενεργοποιούνται ρητά μόνο με `'1'` από τον #158.

---

## Φάση 1 — #151 Ψηφιακός φάκελος (`FLEET_DIGITAL_FOLDER=1`, `FLEET_COMPLIANCE_SYNC=1`)

**Migration**: `cloudflare-worker/hybrid-fleet/migrations/0020_fleet_digital_folder.sql`
**Πίνακες**: `fleet_document_blobs`, `fleet_documents`, `fleet_document_history`, `fleet_compliance_requests`, `fleet_compliance_journal`, `fleet_compliance_sync_ack`
**R2 κλειδί**: `sha256/<sha256_hex>` στο ιδιωτικό bucket `FLEET_DOCUMENTS` (όριο `15 MiB`, μόνο `application/pdf` με έλεγχο `%PDF-`, `%%EOF` και SHA-256).

### Endpoints Web (`/api/fleet-web/v1/folder/documents`)

> Σημείωση συμβατότητας: το υφιστάμενο `/api/fleet-web/v1/documents?machineId=&serviceId=` ανήκει στα συνημμένα service του `fleet-web-read.js` και διατηρείται ανέπαφο. Ο ψηφιακός φάκελος εκτίθεται κάτω από `/api/fleet-web/v1/folder/documents`.

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/folder/documents?machineId=<id>&category=<cat>&includeArchived=0\|1&limit=32&offset=0` | Λίστα εγγράφων μηχανής + `summary` (`activeCount`, `archivedCount`, `byCategory`) |
| `GET` | `/api/fleet-web/v1/folder/documents/:id` | Λεπτομέρειες εγγράφου + πλήρες `history` |
| `GET` | `/api/fleet-web/v1/folder/documents/:id/view` | Ενσωματωμένη προβολή PDF (`Content-Disposition: inline`, `X-Fleet-Sha256`) |
| `GET` | `/api/fleet-web/v1/folder/documents/:id/download` | Λήψη πρωτότυπου PDF (`Content-Disposition: attachment`, `X-Fleet-Sha256`) |
| `POST` | `/api/fleet-web/v1/folder/documents` | Δημιουργία εγγράφου via `multipart/form-data` (`file`, `operationId`, `machineId`, `category`, `title`, προαιρετικά `documentDate`, `notes`, `sha256`) ή JSON με `existingDocumentId` / `existingSha256` |
| `PATCH` | `/api/fleet-web/v1/folder/documents/:id` | Ενημέρωση metadata (`operationId`, `expectedRevision`, `category`, `title`, `documentDate`, `notes`) |
| `POST` | `/api/fleet-web/v1/folder/documents/:id/archive` | Αρχειοθέτηση (`operationId`, `expectedRevision`, `reason`) — διατηρείται το PDF και το ιστορικό |
| `POST` | `/api/fleet-web/v1/folder/documents/:id/restore` | Επαναφορά από αρχειοθέτηση (`operationId`, `expectedRevision`, `reason`) |

### Κατηγορίες εγγράφου (`category`)
- `registration` (Άδεια κυκλοφορίας)
- `insurance` (Ασφαλιστήριο)
- `kteo` (ΚΤΕΟ)
- `purchase` (Παραστατικό αγοράς)
- `other` (Λοιπά)

### Sync Endpoints (`/api/fleet-sync/v1/compliance-*`)
- `GET /api/fleet-sync/v1/compliance-state` → `{ epoch, schemaVersion: 1, headCursor, ackedCursor, ackedAt, credentialId, totalJournalEntries }`
- `GET /api/fleet-sync/v1/compliance-delta?cursor=<n>` → `{ epoch, changes, nextCursor, hasMore }` (bounded σε `192 KiB` / 24 εγγραφές)
- `GET /api/fleet-sync/v1/compliance-document?sha256=<hex64>` → επαληθευμένο streaming PDF μόνο αν υπάρχει ενεργή/ιστορική αναφορά
- `POST /api/fleet-sync/v1/compliance-ack` (`sync-read-write`) → `{ cursor }` μονοτονικό ACK
