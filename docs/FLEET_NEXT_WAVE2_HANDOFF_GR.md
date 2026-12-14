# Handoff Fleet Next Wave 2 — Backend (#151, #152, #153, #154)

**Βάση `main`**: `9a0f21c71d76bfc21bc607c5dc1b8f7ea6806b8f` (με μηδενική επικάλυψη με το ανοιχτό PR #171 `codex/fleet-invoice-selection` και χωρίς αλλαγές σε `docs/CHATGPT_HANDOFF_GR.md`, UI/CSS, Ordexa, προσωπικό, καταστήματα ή μισθοδοσία).

## 1. Σειρά Κλάδων & Migrations
1. **#151 Ψηφιακός φάκελος** (`feat/151-digital-folder` → `main`)
   - Migration: `0020_fleet_digital_folder.sql`
   - Flags: `FLEET_DIGITAL_FOLDER=1`, `FLEET_COMPLIANCE_SYNC=1` (default `'0'`)
2. **#152 Ασφάλειες** (`feat/152-insurance-backend` → `feat/151-digital-folder`)
   - Migration: `0021_fleet_insurance.sql`
   - Flag: `FLEET_INSURANCE_ENABLED=1` (default `'0'`)
3. **#153 ΚΤΕΟ** (`feat/153-kteo-backend` → `feat/152-insurance-backend`)
   - Migration: `0022_fleet_kteo.sql`
   - Flag: `FLEET_KTEO_ENABLED=1` (default `'0'`)
4. **#154 Ειδοποιήσεις & Υποχρεώσεις** (`feat/154-notifications-obligations` → `feat/153-kteo-backend`)
   - Migration: `0023_fleet_obligations_notifications.sql`
   - Flags: `FLEET_NOTIFICATIONS_ENABLED=1`, προαιρετικά `FLEET_WEB_PUSH_ENABLED=1` (default `'0'`)

## 2. Ενσωμάτωση Android Backup & Συγχρονισμός
- Τα υπάρχοντα `fleet_records` / `fleet_mutations` παραμένουν ανέπαφα ώστε να μη σπάσει η συμβατότητα με τον ενεργό Server 2.16.10.
- Ο συγχρονισμός συμμόρφωσης εκτίθεται μέσω `/api/fleet-sync/v1/compliance-state`, `compliance-delta`, `compliance-document` και `compliance-ack` πάνω από το ίδιο `fleet_sync_credentials` + `X-Fleet-Epoch`.
- Το `server-runtime/fleet-cloud-compliance.js` υλοποιεί την τοπική SQLite replica, την επαληθευμένη offline ανάγνωση PDF (`SHA-256` + μέγεθος), το μονοτονικό ACK και το `exportComplianceBackup` / `restoreComplianceBackup`.

## 3. Οδηγίες για #158 (Integration & Release)
- Εφάρμοσε τα migrations αυστηρά με τη σειρά `0020` → `0021` → `0022` → `0023` πρώτα σε απομονωμένο staging D1.
- Κράτα όλα τα νέα flags στο `'0'` κατά το initial rollout, επαλήθευσε exact-main CI και προχώρησε σε ενεργοποίηση μόνο μετά την ενσωμάτωση του εγκεκριμένου UI και της φυσικής δοκιμής Web Push.
- Δες αναλυτικά APIs στο [FLEET_NEXT_BACKEND_API_CONTRACTS_GR.md](FLEET_NEXT_BACKEND_API_CONTRACTS_GR.md) και την έρευνα push στο [FLEET_FREE_PUSH_INVESTIGATION_GR.md](FLEET_FREE_PUSH_INVESTIGATION_GR.md).
