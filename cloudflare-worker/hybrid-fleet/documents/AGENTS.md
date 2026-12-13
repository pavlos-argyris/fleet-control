# Ιδιωτικά έγγραφα

Επαλήθευσε το ακριβές σέρβις πριν από upload ή λήψη (ροή service) και τη σταθερή ταυτότητα μηχανής για τον ψηφιακό φάκελο (#151/#182: `folder-api.js`, `folder-storage.js`, `folder-validation.js`, `folder-completeness.js`, `pdf-text-extract.js`, `registration-extract.js`, `vehicle-profile.js`). Κράτησε όρια μήκους, τύπου, SHA-256 και όλες τις συνδέσεις με το R2 (`sha256/<hex>`). Η αποφυγή διπλών bytes διατηρεί όλες τις συσχετίσεις εγγράφων, ασφαλειών, αδειών και ΚΤΕΟ. Το κοινό upload contract με τον Android βρίσκεται στο ../../src/fleet-workspace-document.js και το backup replay συμμόρφωσης στο ../../../server-runtime/fleet-cloud-compliance.js.

Από τη ρίζα του repo τρέξε `node scripts/test-hybrid-fleet-classic.mjs && node scripts/test-fleet-digital-folder.mjs`. Συμβουλεύσου τον [χάρτη έργου](../../../PROJECT_MAP.md) και τα [κοινά συμβόλαια](../../../docs/FLEET_MODULE_CONTRACTS_GR.md).
