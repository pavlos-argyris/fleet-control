# Ασφάλειες μηχανών (#152)

Το module `insurance/` διαχειρίζεται τα ασφαλιστήρια συμβόλαια ανά σταθερό ID μηχανής, αξιοποιώντας την κοινή υποδομή εγγράφων `#151` (`documents/folder-storage.js`, `documents/pdf-text-extract.js`) χωρίς διπλή αποθήκευση PDF και χωρίς εξαρτήσεις από `ui/`.

- `insurance-status.js`: υπολογισμός ενεργής, μελλοντικής, ληγμένης ή άγνωστης κάλυψης στη ζώνη `Europe/Athens`, αυτόματη μετάβαση, εντοπισμός κενών και επικαλύψεων, και συμβόλαια εξαγωγής προς `#154` και `#155`.
- `insurance-extract.js`: δωρεάν εξαγωγή κειμένου από PDF με προειδοποίηση ασυμφωνίας πινακίδας/ημερομηνιών και fallback για σαρωμένα PDF.
- `insurance-store.js` & `insurance-api.js`: D1 καταχώριση με ιστορικό, CAS, idempotency και sync journal.

Από τη ρίζα του repo τρέξε `node scripts/test-fleet-insurance.mjs && node scripts/test-fleet-digital-folder.mjs`.
