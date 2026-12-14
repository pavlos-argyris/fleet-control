# Χάρτης έργου Fleet Control

Για νέα εργασία διάβασε τις [οδηγίες του repo](AGENTS.md), το σχετικό τμήμα του [handoff](docs/CHATGPT_HANDOFF_GR.md) και τη γραμμή της ενότητας παρακάτω. Οι κανόνες ιδιοκτησίας, οι καταναλωτές των interfaces, η απομονωμένη δοκιμή και η επαναφορά περιγράφονται στον [οδηγό συμβολαίων Fleet](docs/FLEET_MODULE_CONTRACTS_GR.md). Ο [μηχαναγνώσιμος χάρτης](docs/CODE_MAP.json) αντιστοιχίζει διαδρομές σε δοκιμές.

## Σημεία εισόδου

| Επιφάνεια | Πηγή |
| --- | --- |
| Ανεξάρτητο Fleet Cloudflare | [Worker](cloudflare-worker/hybrid-fleet/worker.js), [ιδιωτικός Invoice Reader](cloudflare-worker/hybrid-fleet/reader-runtime.js), [ρυθμίσεις](cloudflare-worker/wrangler.hybrid-transfer.example.jsonc) |
| Συγχρονισμός με Android backup | [Server replay](server-runtime/), [Android FleetCloud και FleetWorkspaceAuthority](unified-android/src/gr/argyrismitsos/fleetdirect/), [οδηγός μετάβασης](docs/HYBRID_FLEET_MIGRATION_GR.md) |
| Direct Web, Android Client και Android Server | [υπόλοιπος χάρτης κώδικα](docs/CODE_MAP_GR.md) και [οδηγός build](docs/BUILD_AND_HANDOFF_GR.md) |
| Έλεγχοι και παράδοση | [γρήγοροι έλεγχοι](.github/workflows/fast-check.yml), [Check saved source](.github/workflows/check.yml), [έλεγχοι απομονωμένου Fleet](docs/FLEET_MODULE_CONTRACTS_GR.md#απομονωμένες-δοκιμές) |

## Ενότητες ανεξάρτητου Fleet

| Πεδίο | Διάβασε πρώτα | Ιδιοκτησία |
| --- | --- | --- |
| Μηχανές | [machines](cloudflare-worker/hybrid-fleet/machines/AGENTS.md) | Σταθερή ταυτότητα, προβολή καρτών, κανονικοποίηση στοιχείων |
| Χιλιόμετρα | [mileage](cloudflare-worker/hybrid-fleet/mileage/AGENTS.md) | Ενδείξεις χιλιομέτρων και μετρικές από το ιστορικό |
| Service | [maintenance](cloudflare-worker/hybrid-fleet/maintenance/AGENTS.md) | Σημειώσεις, ραντεβού, [ροή και προβολή service](docs/FLEET_MODULE_CONTRACTS_GR.md#ροή-service-150), κεντρικά/τοπικά όρια συντήρησης (`maintenance-engine.js`), ενιαία στοιχεία & διπλότυπα (`service-items.js`), ανταλλακτικά & σύγκριση διάρκειας ζωής (`parts-analytics.js`), εργασίες και στόχοι |
| Τιμολόγια | [invoices](cloudflare-worker/hybrid-fleet/invoices/AGENTS.md) | QRs, PDF, ουρά, επανάληψη, επίλυση συγκρούσεων & λογική κατάργηση (`invoice-resolution.js`), κανονικοποίηση προμηθευτή εκδότη/λήπτη (`supplier-normalization.js`), αντιστοίχιση, φορολογική ταυτότητα και συμφιλίωση |
| Έγγραφα | [documents](cloudflare-worker/hybrid-fleet/documents/AGENTS.md) | Συσχετίσεις, ψηφιακός φάκελος (#151), πληρότητα στόλου, αναγνώριση άδειας κυκλοφορίας (#182), επαλήθευση SHA-256 και μεταφορά ιδιωτικών αρχείων |
| Πρόσβαση | [auth](cloudflare-worker/hybrid-fleet/auth/AGENTS.md) | PIN, browser sessions, CSRF και credential συσκευής |
| Συγχρονισμός | [sync](cloudflare-worker/hybrid-fleet/sync/AGENTS.md) | Baseline, source deltas, cloud ledger, ownership και handoff |
| Βάση και κοινά primitives | [database](cloudflare-worker/hybrid-fleet/database/AGENTS.md), [shared](cloudflare-worker/hybrid-fleet/shared/AGENTS.md) | Συναλλαγές Fleet Workspace, migrations (έως `0025`), IDs, HTTP, checksum και feature flags |
| UI | [ui](cloudflare-worker/hybrid-fleet/ui/AGENTS.md) | Προβολές, Slate Blue `#180`/`#183`/`#182` (κάθετη μπάρα τιμολογίων, hub, lifecycle, ενιαίες εργασίες/ανταλλακτικά με τικ, έγγραφα, ασφάλεια, ΚΤΕΟ, υποχρεώσεις/Web Push, οικονομικά & σύγκριση), HTTP adapters και συσκευασία Classic |
| Ασφάλειες | [insurance](cloudflare-worker/hybrid-fleet/insurance/AGENTS.md) | Ασφαλιστήρια (#152), κάλυψη, κενά/επικαλύψεις, εξαγωγή PDF, συμβόλαιο #154/#155 |
| ΚΤΕΟ | [kteo](cloudflare-worker/hybrid-fleet/kteo/AGENTS.md) | Έλεγχοι ΚΤΕΟ (#153), `not_required`/`unknown`, χωρίς εικασία προθεσμιών, συμβόλαιο #154/#155 |
| Ειδοποιήσεις & Υποχρεώσεις | [notifications](cloudflare-worker/hybrid-fleet/notifications/AGENTS.md) | Υποχρεώσεις στόλου (#154), `Europe/Athens`, dedup, ακύρωση ανανέωσης, δωρεάν admin Web Push |
| Οικονομικά, συγκρίσεις | [financials](cloudflare-worker/hybrid-fleet/financials/AGENTS.md) | Οικονομική καρτέλα, οικονομικά στόλου & σύγκριση (#155/#156/#182) |

Ο Cloudflare Worker είναι η κύρια πηγή για το Fleet μηχανών. Ο Android Server κρατά το αντίγραφο και εξυπηρετεί τα υπόλοιπα υποσυστήματα μέσω Direct. Κοινές αλλαγές API/schema, merge και release συντονίζονται στο [#158](https://github.com/pavlos-argyris/fleet-control/issues/158), με τη σειρά του [Roadmap #159](https://github.com/pavlos-argyris/fleet-control/issues/159).

## Παράλληλη εργασία

Δήλωσε στο issue base SHA, δικό σου branch/PR, διαδρομές ιδιοκτησίας και τους καταναλωτές που επηρεάζονται. Εργάσου σε ξεχωριστό checkout ή worktree και κράτησε τις αλλαγές σε ένα συμφωνημένο πεδίο. Για κοινά συμβόλαια, migrations, πακέτο UI ή release εργαλεία, κατέγραψε την εξάρτηση στο #158. Ενημέρωσε τον χάρτη και το handoff στο ίδιο PR, με τα αποτελέσματα των στοχευμένων δοκιμών και τον σύνδεσμο του πλήρους CI του ακριβούς κώδικα.
