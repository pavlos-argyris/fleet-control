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

---

## Φάση 2 — #152 Ασφάλειες (`FLEET_INSURANCE_ENABLED=1`, προϋποθέτει `FLEET_DIGITAL_FOLDER=1`)

**Migration**: `cloudflare-worker/hybrid-fleet/migrations/0021_fleet_insurance.sql`
**Πίνακες**: `fleet_insurance_policies`, `fleet_insurance_history`
**Επαναχρησιμοποίηση PDF**: Κάθε PDF αποθηκεύεται μία φορά στο `fleet_document_blobs` / R2 (`sha256/<hex>`) και καταχωρίζεται στον Ψηφιακό φάκελο (`category='insurance'`, `source_module='insurance'`), χωρίς διπλά bytes.

### Endpoints Web (`/api/fleet-web/v1/insurance`)

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/insurance/summary?status=<filter>` | Μετρητές στόλου (`active`, `expiringSoon`, `expired`, `upcomingOnly`, `unknown`, `withGaps`, `withOverlaps`) και φιλτραρισμένες μηχανές (`expiring_30d`, `active`, `expired`, `upcoming_only`, `unknown`). Περιλαμβάνει `basedOnRecordedDataOnly: true`. |
| `GET` | `/api/fleet-web/v1/insurance?machineId=<id>&includeArchived=0\|1` | Πλήρες ιστορικό συμβολαίων, τρέχουσα κάλυψη (`activePolicy`, `upcomingPolicies`, `latestExpiredPolicy`), αυτόματη μετάβαση βάσει ημερομηνίας/ώρας `Europe/Athens`, κενά (`gaps`, `currentUncoveredGap`) και επικαλύψεις (`overlaps`). |
| `GET` | `/api/fleet-web/v1/insurance/:policyId` | Λεπτομέρειες συμβολαίου + πλήρες `history` αλλαγών. |
| `POST` | `/api/fleet-web/v1/insurance/extract` | Προαιρετική δωρεάν εξαγωγή προεπισκόπησης από PDF (`multipart/form-data` ή JSON `{ machineId, documentId }`) — **μηδέν εγγραφές στη βάση**, επιστρέφει `plate_mismatch` warning χωρίς αυτόματη μεταφορά σε άλλη μηχανή. |
| `POST` | `/api/fleet-web/v1/insurance` | Καταχώριση/ανανέωση συμβολαίου (`multipart/form-data` ή JSON με `existingDocumentId`/`existingSha256` ή χωρίς PDF). Ποτέ δεν διαγράφει ή αντικαθιστά παλαιότερο συμβόλαιο. Άγνωστο κόστος = `costCents: null`. |
| `PATCH` | `/api/fleet-web/v1/insurance/:policyId` | Χειροκίνητη διόρθωση (`operationId`, `expectedRevision`) με καταγραφή `manualFields` και audit ιστορικό. |
| `POST` | `/api/fleet-web/v1/insurance/:policyId/archive` | Αρχειοθέτηση (`operationId`, `expectedRevision`, `reason`) χωρίς απώλεια PDF/ιστορικού. |

### Εσωτερικά Συμβόλαια Εξαγωγής
- `exportInsuranceObligations(db, now)` (`insurance/insurance-status.js`) → προς `#154` (ειδοποιήσεις & υποχρεώσεις).
- `exportInsuranceCosts(db, { machineId, fromDate, toDate })` (`insurance/insurance-status.js`) → προς `#155` (οικονομικά· άγνωστο κόστος = `null`, ποτέ `0`).

---

## Φάση 3 — #153 ΚΤΕΟ (`FLEET_KTEO_ENABLED=1`, προϋποθέτει `FLEET_DIGITAL_FOLDER=1`)

**Migration**: `cloudflare-worker/hybrid-fleet/migrations/0022_fleet_kteo.sql`
**Πίνακες**: `fleet_kteo_machine_settings`, `fleet_kteo_records`, `fleet_kteo_history`
**Επαναχρησιμοποίηση PDF**: Χρήση `#151` (`category='kteo'`, `source_module='kteo'`) χωρίς διπλά bytes.

### Endpoints Web (`/api/fleet-web/v1/kteo`)

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/kteo/summary?status=<filter>` | Μετρητές στόλου (`valid`, `dueSoon`, `overdue`, `notRequired`, `unknown`, `missingRecord`, `nextDueUnknown`) με `legalDeadlineEstimated: false`. |
| `GET` | `/api/fleet-web/v1/kteo?machineId=<id>&includeArchived=0\|1` | Καθεστώς απαίτησης (`required`, `not_required`, `unknown`) + πλήρες ιστορικό ελέγχων. Το `unknown` δεν θεωρείται ποτέ συμμορφωμένο (`compliant: false`). |
| `GET` | `/api/fleet-web/v1/kteo/:recordId` | Λεπτομέρειες ελέγχου + πλήρες `history`. |
| `PUT` | `/api/fleet-web/v1/kteo/requirement` | Ορισμός απαίτησης μηχανής (`operationId`, `machineId`, `requirementStatus`, `reason`, `expectedRevision`). |
| `POST` | `/api/fleet-web/v1/kteo/extract` | Προαιρετική δωρεάν εξαγωγή από PDF — **μηδέν εγγραφές**, εξάγει `nextDueDate` μόνο αν αναγράφεται ρητά, χωρίς υπολογισμό νομικής προθεσμίας. |
| `POST` | `/api/fleet-web/v1/kteo` | Καταχώριση ελέγχου (`inspectionDate`, προαιρετικά `nextDueDate`, `resultStatus`, `costCents`, `file`/`existingDocumentId`). |
| `PATCH` | `/api/fleet-web/v1/kteo/:recordId` | Χειροκίνητη διόρθωση με CAS (`expectedRevision`) και `manualFields`. |
| `POST` | `/api/fleet-web/v1/kteo/:recordId/archive` | Αρχειοθέτηση χωρίς απώλεια PDF/ιστορικού. |

### Εσωτερικά Συμβόλαια Εξαγωγής
- `exportKteoObligations(db, now)` (`kteo/kteo-status.js`) → προς `#154`.
- `exportKteoCosts(db, { machineId, fromDate, toDate })` (`kteo/kteo-status.js`) → προς `#155` (άγνωστο κόστος = `null`).

---

## Φάση 4 — #154 Ειδοποιήσεις & Υποχρεώσεις Στόλου (`FLEET_NOTIFICATIONS_ENABLED=1`, προαιρετικά `FLEET_WEB_PUSH_ENABLED=1`)

**Migration**: `cloudflare-worker/hybrid-fleet/migrations/0023_fleet_obligations_notifications.sql`
**Πίνακες**: `fleet_notification_events`, `fleet_admin_push_subscriptions`, `fleet_notification_runs`
**Ζώνη ώρας**: `Europe/Athens` (καθαρή ημερολογιακή διαφορά χωρίς DST drift).
**Κανόνας λειτουργίας**: Τρέχει στο `scheduled()` cron του Cloudflare Worker ανεξάρτητα από το αν ο Android Server είναι online ή offline.

### Endpoints Web (`/api/fleet-web/v1/obligations`, `/api/fleet-web/v1/notifications`)

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/obligations?domain=insurance\|kteo&bucket=overdue\|due_7d\|due_30d\|gaps\|unknown&machineId=<id>` | Συγκεντρωτική λίστα υποχρεώσεων στόλου (μόνο `insurance` & `kteo`), μετρητές (`overdue`, `due7d`, `due30d`, `gaps`, `unknown`), ταξινόμηση προτεραιότητας και `deepLink` (`/fleet-ui/#/machines/:id/:domain`). |
| `GET` | `/api/fleet-web/v1/notifications?status=&domain=&machineId=&limit=50` | Λίστα δημιουργημένων ειδοποιήσεων (30, 15, 7, 1 ημέρα πριν, καθημερινή `overdue_daily`, `coverage_gap`) με αληθή κατάσταση παράδοσης (`sent`, `delivery_unavailable`, `delivery_failed`, `acknowledged`, `cancelled`). |
| `POST` | `/api/fleet-web/v1/notifications/:id/acknowledge` | Επιβεβαίωση/ανάγνωση ειδοποίησης από διαχειριστή. |
| `POST` | `/api/fleet-web/v1/notifications/evaluate` | Χειροκίνητη εκτέλεση ελέγχου & συγχρονισμού ειδοποιήσεων. |
| `GET` | `/api/fleet-web/v1/notifications/push-config` | Ρυθμίσεις admin-only Web Push (`webPushEnabled`, `vapidPublicKey`, ενεργές συσκευές διαχειριστή). |
| `POST` | `/api/fleet-web/v1/notifications/push-subscriptions` | Εγγραφή PushSubscription διαχειριστή (`endpoint`, `keys.p256dh`, `keys.auth`). |
| `DELETE` | `/api/fleet-web/v1/notifications/push-subscriptions/:id` | Απενεργοποίηση συνδρομής push διαχειριστή. |

### Απαιτούμενα Secrets/Vars για Web Push (μόνο όταν ενεργοποιηθεί `FLEET_WEB_PUSH_ENABLED=1`)
- `FLEET_VAPID_PUBLIC_KEY` (var, 65-byte uncompressed P-256 base64url — προαιρετικό: αν λείπει, το Worker παράγει/αποθηκεύει δωρεάν P-256 κλειδί στον πίνακα `fleet_web_push_vapid`)
- `FLEET_VAPID_PRIVATE_KEY` (Cloudflare Secret, 32-byte raw base64url ή JWK — **ποτέ** στο Git· προαιρετικό με auto-VAPID στον D1)
- `FLEET_VAPID_SUBJECT` (var, π.χ. `mailto:admin@example.invalid`)

---

## Φάση 5 — #182 Εξαγωγή PDF, Προφίλ Οχήματος (Άδεια), Πληρότητα Φακέλου & Οικονομικά (`0025`, `fleetNextAuto`)

**Migration**: `cloudflare-worker/hybrid-fleet/migrations/0025_fleet_compliance_profile_and_financials.sql` (`ensureFleetNextSchema` αυτόματη εκτέλεση)
**Πίνακες**: `fleet_vehicle_profiles`, `fleet_vehicle_profile_history`, `fleet_web_push_vapid`
**Αυτόματη ενεργοποίηση Cloud UI (`features.js`)**: Όταν `FLEET_CLASSIC_UI=1` και `FLEET_SERVICE_LIFECYCLE=1`, τα `digitalFolder`, `insurance`, `kteo`, `notifications`, `webPush`, `financials` και `complianceSync` ενεργοποιούνται αυτόματα εκτός αν οριστεί ρητά `'0'`.

### Endpoints Ψηφιακού Φακέλου & Προφίλ Οχήματος (`/api/fleet-web/v1/folder/completeness`, `/api/fleet-web/v1/vehicles/:id/*`)

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/folder/completeness?filter=all\|incomplete\|complete\|missing_registration\|missing_insurance\|missing_kteo\|missing_purchase\|kteo_exempt` | Συγκεντρωτική πληρότητα φακέλου στόλου (διαχωρίζει PDF ψηφιοποίησης από ισχύ κάλυψης· εξαιρεί από τον παρονομαστή ΚΤΕΟ μόνο το ρητό `not_required`). |
| `GET` | `/api/fleet-web/v1/vehicles/:id/profile` | Τεχνικό προφίλ οχήματος (πινακίδα, VIN, κατασκευαστής/μοντέλο, κυβισμός, έτος 1ης ταξινόμησης, χρώμα, ημ/νία & τιμή αγοράς + ιστορικό). |
| `POST` | `/api/fleet-web/v1/vehicles/:id/registration/extract` | Δωρεάν πολυ-σταδιακή εξαγωγή άδειας κυκλοφορίας (PDF text stream -> `FLEET_INVOICE_READER` fallback -> honest `image_only_pdf_needs_ocr`) + έλεγχος σύγκρουσης πινακίδας/VIN (`plate_mismatch`, `vin_mismatch`) χωρίς αυτόματη αποθήκευση. |
| `PUT` | `/api/fleet-web/v1/vehicles/:id/profile` | Αποθήκευση/ενημέρωση προφίλ με CAS (`expectedRevision`), `operationId`, έλεγχο διπλοεγγραφής ενεργής πινακίδας/VIN και ασφαλή συγχρονισμό με `fleet_records` (χωρίς υπερεγγραφή με κενά). |
| `PUT` | `/api/fleet-web/v1/vehicles/:id/purchase` | Χωριστή καταχώριση κόστους & ημερομηνίας αγοράς (`purchaseCostCents`, `purchaseDate`, προαιρετικό παραστατικό αγοράς) εκτός λειτουργικών εξόδων συντήρησης. |

### Endpoints Οικονομικών & Σύγκρισης Στόλου (`/api/fleet-web/v1/financials/*`)

| Method | Path | Περιγραφή |
| --- | --- | --- |
| `GET` | `/api/fleet-web/v1/financials/machine/:id?fromDate=&toDate=&category=&includePurchase=0\|1` | Έγκυρη οικονομική αναφορά μηχανής: λειτουργικά κόστη (`maintenance` από ιστορικό service + αποδεκτά τιμολόγια χωρίς διπλή χρέωση ανταλλακτικών & service, `insurance`, `kteo`), χωριστό κόστος αγοράς, μηνιαία εξέλιξη, δείκτες `€/km` (με ασφαλές `null` όταν λείπουν χλμ. περιόδου) και `audit.coverage`. |
| `GET` | `/api/fleet-web/v1/financials/fleet?fromDate=&toDate=&category=` | Συγκεντρωτικά οικονομικά στόλου, κατανομή ανά κατηγορία & μηνιαία εξέλιξη, συν `machineSummaries`. |
| `GET` | `/api/fleet-web/v1/financials/comparison?fromDate=&toDate=&scope=all\|maintenance\|insurance\|kteo&sort=cost_per_1000km\|total_cost\|cost_per_km&order=desc\|asc` | Διαφανής κατάταξη μηχανών (με `costPerKm`, `costPer1000Km`, καταγεγραμμένα `km`, και ρητή ένδειξη μη διαθέσιμου δείκτη όπου η απόσταση δεν αρκεί). |
