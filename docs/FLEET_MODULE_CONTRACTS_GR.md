# Συμβόλαια ανεξάρτητου Fleet

Αφετηρία είναι ο [χάρτης έργου](../PROJECT_MAP.md). Η βάση προέρχεται από το `aa6aa5d8` μετά την επιβεβαίωση του #128. Η απογραφή της βάσης είχε 36 JavaScript αρχεία, δύο Classic patches και 19 migrations στον ίδιο Worker. Το `worker.js` συνθέτει τα HTTP routes και τα στάδια του cron. Το `reader-runtime.js` παραμένει το σημείο εισόδου της υπάρχουσας ιδιωτικής υπηρεσίας Invoice Reader. [Επαληθευμένη βάση](https://github.com/pavlos-argyris/fleet-control/actions/runs/48597165305) · [Πύλη #128](https://github.com/pavlos-argyris/fleet-control/issues/158#issuecomment-7600064429)

## Εξαρτήσεις και ιδιοκτησία

- Το `ui` συνθέτει τους HTTP adapters για `/fleet-ui/api/*` και `/api/fleet-web/v1/*`. Η σειρά δρομολόγησης, τα status codes, τα cookies/headers και το σχήμα των αποκρίσεων αποτελούν συμβόλαιο προς την Classic και τη βασική οθόνη Fleet. Οι ενότητες δεδομένων εκθέτουν ρητές συναρτήσεις και μπορούν να χρησιμοποιηθούν χωρίς browser ή HTTP adapter.
- Τα `machines` και `mileage` διατηρούν τις κάρτες, τα IDs, την κανονικοποίηση και τον υπολογισμό ενδείξεων από mileage και service. Τα `maintenance` και `database` χρησιμοποιούν τις ίδιες μετρικές. Τα κοινά μοντέλα `service-model.js` / `fleet-operations-model.js` εξακολουθούν να εφαρμόζουν τους ίδιους κανόνες σε Fleet και Direct.
- Το `maintenance` εκθέτει `verifiedServiceTarget(db,bikeId,entryId)` προς την Classic διεπαφή και `recordServiceAppointment(db,auth,command,key)` για την εγγραφή. Το αναγνωριστικό του σέρβις είναι σταθερό μέσα στη μηχανή. Η ολοκλήρωση ραντεβού και η δημιουργία του σέρβις γράφονται στο ίδιο plan. Η αλλαγή ιστορικού ελέγχει revision και ενημερώνει τις μετρικές στην ίδια συναλλαγή. Καταναλωτές είναι το UI, η ροή τιμολογίων και το Android replay.
- Η `applyFleetWorkspacePlan(db,auth,op,plan)` του `database` γράφει απόδειξη, mutations και προηγούμενες τιμές στην ίδια συναλλαγή D1, μετά τον έλεγχο εξουσιοδότησης, ownership, revision και προηγούμενου payload. Το `operationId` με το ίδιο fingerprint επιστρέφει την αποθηκευμένη απόδειξη. Η σειρά του plan έχει σημασία, ιδιαίτερα όταν δημιουργούνται μηχανή και πρώτο σέρβις μαζί. Οι έλεγχοι εφαρμόζονται στις εγγραφές της λειτουργίας που τις κατέχει.
- Τα `invoices` διαχειρίζονται επαληθευμένα QR/PDF, leases και κατάσταση ουράς, φορολογική ταυτότητα και λογική συμφιλίωση. Τα `stageInvoiceJobs`, `submitFleetInvoiceRetry` και `fleetInvoiceRetryStatus` κρατούν το συμβόλαιο αποδοχής, ID και προόδου του #128. Η μαζική απόδειξη ακολουθεί τη μόνιμη καταχώριση στη D1. Η ρητή σύνδεση, η επαληθευμένη παλιά σύνδεση και η ασφαλής αυτόματη αντιστοίχιση έχουν την ίδια προτεραιότητα με το #128. Οι `server-runtime/fleet-cloud-invoice.js`, τα scripts και ο Reader καταναλώνουν τις ίδιες συναρτήσεις ταυτότητας και τεκμηρίων Impact.
- Τα `documents` διαχειρίζονται εξουσιοδοτημένο upload, συσχέτιση στόχου και verified read στο ιδιωτικό R2 `FLEET_DOCUMENTS`. Το `readVerifiedFleetFile(bucket,sha256,expectedSize)` χρησιμοποιείται αφού ελεγχθεί η σχέση μηχανής, service και αρχείου. Οι υπάρχοντες περιορισμοί τύπου, μήκους και checksum ισχύουν για τις ίδιες διαδρομές. Η αποφυγή διπλών bytes διατηρεί κάθε σχέση του αρχείου με το σέρβις. Για το νέο ψηφιακό φάκελο χρησιμοποιείται το ίδιο όριο αποθήκευσης.
- Το `auth` εκθέτει χωριστή συνεδρία PIN για Web και εξουσιοδότηση scoped credential προς το sync. Η πρόσβαση σε εγγραφή απαιτεί το υφιστάμενο session/CSRF και την απόδειξη ownership. Rate limits και ο μηχανισμός ανάκλησης εφαρμόζονται στην ίδια φάση του αιτήματος. Τα `shared` παρέχουν IDs, bounded JSON, error codes και hash χωρίς δικές τους εγγραφές ή δικτυακές κλήσεις.
- Το `sync` διατηρεί `/api/fleet-sync/v1/state`, `delta`, `invoice-document` και `ownership`, epoch/cursor, baseline/source catch-up και το handoff τιμολογίων. Κάνει προβολή με τα interfaces μηχανών και τιμολογίων και εξακολουθεί να κρατά τη σειρά απόδειξης και replay. Ο Android ελέγχει την προηγούμενη έκδοση και το αρχείο, εφαρμόζει συναλλακτικά και επιβεβαιώνει την τοπική παραλαβή. Τα `FleetCloud*.java`, `FleetWorkspaceAuthority.java` και `server-runtime/fleet-cloud-*.js` είναι καταναλωτές. Διατήρησε τα IDs, τα tombstones, τις εκκρεμείς πράξεις και τη συμβατότητα με παλιές εγγραφές.

Το `worker.js` συνθέτει τα modules χωρίς νέα ενδιάμεση υπηρεσία. Το `migrations/` κρατά τη σειρά του υφιστάμενου D1. Ο #158 συντονίζει κοινά API, αλλαγές σχήματος και τις δοκιμές συμβατότητας. [Κοινά συμβόλαια ενσωμάτωσης](https://github.com/pavlos-argyris/fleet-control/issues/147#issuecomment-7601197007)

### Όρια εγγράφων και συμμόρφωσης

- Η ουρά τιμολογίων καλεί `keepTargetedInvoicePdf` στο `documents/service-document-storage.js`. Το ίδιο αρχείο κρατά την εγγραφή συνημμένου για Classic, με ανεξάρτητες πύλες browser session και ενεργού job lease. Το `classic-upload.js` χειρίζεται multipart, δρομολόγηση QR και την παρουσίαση αποτελέσματος.
- Ασφάλειες, ΚΤΕΟ, ειδοποιήσεις και οικονομικά χρησιμοποιούν το `shared/athens-calendar.js`. Ο Worker περνά την ίδια συνάρτηση `write_hook` στους adapters ασφάλειας και ΚΤΕΟ. Οι adapters ελέγχουν τη δυνατότητα ειδοποιήσεων και οι καταχωρίσεις τους καλούν το hook μετά την επιβεβαίωση εγγραφής. Οι ειδοποιήσεις διαβάζουν τα exports υποχρεώσεων των δύο modules.
- Τα `documents/folder-completeness.js` και `financials/financial-store.js` συνθέτουν δεδομένα γειτονικών modules. Οι αλλαγές προβολής ή αποδεδειγμένης ταυτότητας που επηρεάζουν πολλούς καταναλωτές χρειάζονται συντονισμό #158.

## Ροή service #150

Η Classic διαδρομή `POST /fleet-ui/api/admin/service-lifecycle` δέχεται `operationId`, `bikeId`, `entryId`, `revision`, `action` και `data`. Χρησιμοποιεί την υπάρχουσα συνεδρία PIN, CSRF, ownership και workspace journal. Τα `plan` / `send` δέχονται νέο UUID με revision 0. Η αποστολή απαιτεί πραγματική ημερομηνία και χιλιόμετρα και δέχεται προαιρετικό ελεύθερο `requestedWork`. Για προϋπάρχον ραντεβού το `send` χρησιμοποιεί το API ραντεβού και συνδέει την καταχώριση με αυτό. Η `receive` αποθηκεύει την πραγματική ημερομηνία παραλαβής. Το `complete` επιτρέπει ρητή χειροκίνητη ολοκλήρωση μετά την παραλαβή. Το `edit` ελέγχει revision και υποστηρίζει χειροκίνητες διορθώσεις πεδίων και γραμμών τιμολογίου μέσω `workCorrections`.

Το `sync/bike?view=history` επιστρέφει ανά service `cloudRevision`, `lifecycle`, `workshopPhase`, `sentOn`, `receivedOn`, `invoiceRecordedAt`, `requestedWork`, `confirmedWork`, `manualFields`, `invoices`, `invoiceJobs`, `invoiceTotalCents` και `invoiceTotalsComplete`. Ο σταθερός συνδυασμός invoice ID και αριθμού γραμμής ταυτοποιεί μια τεκμηριωμένη εργασία. Τα παλιά service κρατούν τα καταχωρισμένα στοιχεία και εμφανίζουν τις εργασίες από τεκμηριωμένες συνδέσεις. Όταν λείπει τεκμήριο ολοκλήρωσης, το ιστορικό εκθέτει `lifecycle: null` για αυτές τις εγγραφές. Η προβολή δεν εισάγει ημερομηνίες παραλαβής ή αναδρομικές αλλαγές στους κύκλους. Σε ασυμφωνία για το ίδιο αρχείο τα αρχικά στοιχεία είναι διαθέσιμα στα συνημμένα και απαιτείται έλεγχος του ποσού.

Η μόνιμη ουρά ολοκληρώνει το job, το τιμολόγιο, τις ταυτότητες και τυχόν μεταβολές του service και της μηχανής σε μία συναλλαγή D1, αφού επαληθευτεί το PDF στο R2. Η επαλήθευση παραστατικού διατηρεί τα δικά του χιλιόμετρα, ημερομηνία και πινακίδα. Τα χιλιόμετρα του service και η τεκμηριωμένη εργασία καθορίζουν τους κύκλους. Το poll `service-documents/jobs/:jobId` εκθέτει τα `phase`, `queueStatus` και `message`, και σε επαληθευμένη επιτυχία τα χωριστά `invoiceId` και `documentId`.

Το προαιρετικό πεδίο `serviceLifecycle` χρησιμοποιεί το υπάρχον service JSON και journal. Η πρότυπη ρύθμιση `FLEET_SERVICE_LIFECYCLE=0` κρατά κλειστές τις νέες εγγραφές. Ο #158 κρατά την πύλη κλειστή μέχρι επαλήθευση του κοινού Server με #148. Ο συμβατός Android πρέπει να εφαρμόζει το πεδίο στο native snapshot και να το διατηρεί στο `FleetCloudArchive` και στο catch-up. [Συντονισμός #148 και #158](https://github.com/pavlos-argyris/fleet-control/issues/158)

## Κοινή εμφάνιση

Ο παραγωγός `scripts/prepare-fleet-cloud-ui.mjs` παίρνει την αρχική Classic σελίδα και τα κοινά assets από το `cloudflare-worker/public/`. Τα `ui/classic-app.patch`, `ui/classic-followup.patch` και `ui/classic-access.js` ορίζουν την προσαρμογή Cloud κατά τη συσκευασία. Τα `public/ui-system.css` και `public/native-ui-kit.js` τεκμηριώνουν τα υπάρχοντα CSS tokens/πρότυπα και τους κοινούς χειρισμούς. Η επαναχρησιμοποίηση ξεκινά από εκεί, με έλεγχο των καταναλωτών Direct και Classic. Η εισαγωγή νέων components και οι ορατές αλλαγές ανήκουν στο #149. Τα ήδη δημοσιευμένα versioned assets έχουν αμετάβλητα bytes για την ίδια έκδοση.

## Απομονωμένες δοκιμές

Χρησιμοποίησε Node 24 και τις εξαρτήσεις του `cloudflare-worker/package-lock.json`. Για την πλήρη Classic δοκιμή χρειάζεται Chromium. Ο Worker και ο ιδιωτικός Reader δοκιμάζονται με Miniflare/Workerd. Τα fixtures δημιουργούν προσωρινές D1/R2 και χωριστή SQLite προβολή Android, χρησιμοποιούν συνθετικά IDs, εικόνες/PDF και Reader και μπλοκάρουν πρόσβαση στον Android κατά τη δοκιμή Cloud. Η δοκιμή baseline χρησιμοποιεί και Java compiler για τον υπάρχοντα Android uploader. Οι δοκιμές χρησιμοποιούν μόνο τα τοπικά bindings των fixtures.

```sh
npm ci --prefix cloudflare-worker
npm exec --prefix cloudflare-worker -- playwright install chromium
node scripts/test-hybrid-fleet-classic.mjs
node scripts/test-hybrid-fleet-ledger.mjs
node scripts/test-fleet-cloud-replay.mjs
```

Για γρήγορη εκτέλεση δοκιμών του αποθηκευμένου HEAD χρησιμοποίησε `node scripts/code-map.mjs --fleet-check "$(git rev-parse origin/main)"` σε προετοιμασμένο περιβάλλον ή το πεδίο `fleet_base` στη χειροκίνητη εκτέλεση του [Fast source checks](../.github/workflows/fast-check.yml). Ο επιλογέας χρησιμοποιεί τον [κεντρικό κατάλογο διαδρομών και tests](CODE_MAP.json). Άγνωστα ή κοινά paths, αλλαγές migration, διαγραφές ή ελλιπής βάση επιλέγουν όλο το `check-all.sh`. Τα PR εξακολουθούν να απαιτούν επιτυχές [Check saved source](../.github/workflows/check.yml) στο ακριβές Git tree πριν από merge και στο ακριβές main πριν από δημοσίευση. Η πλήρης δοκιμή Classic με Chromium περιλαμβάνει τις διαδρομές Workerd, επομένως η ξεχωριστή worker-only εκτέλεση διατίθεται για γρήγορο τοπικό κύκλο.

## Flags και επαναφορά

Το `shared/features.js` συγκεντρώνει τους κοινούς ελέγχους των υπαρχόντων Worker flags. Μόνο η συμβολοσειρά `'1'` ενεργοποιεί έναν έλεγχο. Κράτησε τις ίδιες προϋποθέσεις για bindings και schema και έλεγξε τα flags ενεργά και ανενεργά σε fixtures. Οι καταχωρίσεις workspace απαιτούν `FLEET_WORKSPACE_SCHEMA`, `FLEET_WORKSPACE_AUTHORITY` και επαληθευμένη απόδειξη ownership. Η αυτόματη ανάκτηση τιμολογίων ελέγχεται χωριστά από `FLEET_INVOICE_AUTO_RECOVERY`.

Για επαναφορά έκδοσης ο #158 εξακριβώνει συμβατότητα της προηγούμενης έκδοσης με το ενεργό D1 schema και τα ενεργά bindings. Επαληθεύει στην απομόνωση ότι η προηγούμενη έκδοση διαβάζει τρέχουσες εγγραφές και ότι οι νεότερες πράξεις περνούν στο Android. Ενεργοποιεί συμβατή προηγούμενη έκδοση του ίδιου Worker με την ίδια D1/R2, με επαλήθευση αποτελεσμάτων, εκκρεμών jobs, cursor και συνδέσεων αρχείων. Σε ανάγκη παύσης χειροκίνητων εγγραφών χρησιμοποιεί την υπάρχουσα πύλη `FLEET_WORKSPACE_AUTHORITY=0`, κρατώντας το schema για replay. Επιστροφή του ρόλου writer στο Android απαιτεί ξεχωριστή συμφιλίωση όλων των νεότερων mutations και αρχείων, με τους ελέγχους backup/restore και dry-run του [οδηγού μετάβασης](HYBRID_FLEET_MIGRATION_GR.md).

## Επόμενα modules

| Πεδίο | Συμβόλαιο και εξάρτηση |
| --- | --- |
| Ασφάλειες #152 | ID μηχανής και επαληθευμένα έγγραφα του #151. Ιστορικό και ημερομηνίες κάλυψης προς ειδοποιήσεις και οικονομικά. |
| ΚΤΕΟ #153 | ID μηχανής και έγγραφα #151. Επαληθευμένες ημερομηνίες ελέγχου, επόμενου ελέγχου και κόστος. |
| Ειδοποιήσεις #154 | Προθεσμίες #152/#153, κατάσταση και σταθερή ταυτότητα υπενθύμισης. Οι υπάρχουσες σημειώσεις και υπενθυμίσεις service ανήκουν στο maintenance. |
| Οικονομικά #155 και συγκρίσεις #156 | Επιβεβαιωμένα έξοδα #150/#152/#153 και συμφιλιωμένα τιμολόγια #128 με σταθερά IDs. Κατανάλωση πραγματικών χιλιομέτρων της ίδιας περιόδου. |
| Backup #148 και διαγνωστικά #157 | Υφιστάμενα interfaces delta/replay και εξουσιοδοτημένες ενδείξεις κατάστασης ουράς. |

Οι ομάδες δηλώνουν δικούς τους φακέλους όταν ξεκινούν τα αντίστοιχα issues. Κοινές αλλαγές που επηρεάζουν πολλαπλές ομάδες καταγράφονται στο #158 μαζί με τους καταναλωτές, το SHA και τις δοκιμές ισοδυναμίας.
