# ΚΤΕΟ μηχανών (#153)

Το module `kteo/` διαχειρίζεται τους τεχνικούς ελέγχους ΚΤΕΟ ανά σταθερό ID μηχανής, αξιοποιώντας την κοινή υποδομή εγγράφων `#151` (`documents/folder-storage.js`, `documents/pdf-text-extract.js`) και τις ημερολογιακές συναρτήσεις `Europe/Athens` από `insurance/insurance-status.js`.

- Διαχωρίζει ρητά `required`, `not_required` και `unknown` (ποτέ δεν θεωρεί το `unknown` ως συμμορφωμένο).
- Ποτέ δεν υπολογίζει ή εικάζει νομικές προθεσμίες επόμενου ΚΤΕΟ (`nextDueDate = null` → `next_due_unknown`).
- Εκθέτει `exportKteoObligations` (#154) και `exportKteoCosts` (#155).

Από τη ρίζα του repo τρέξε `node scripts/test-fleet-kteo.mjs && node scripts/test-fleet-digital-folder.mjs`.
