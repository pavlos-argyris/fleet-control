# Classic και βασική οθόνη Fleet

Οι adapters προσαρμόζουν τις διαδρομές της UI στα interfaces των modules. Το prepare-fleet-cloud-ui.mjs εφαρμόζει τα Classic patches μόνο στο παραγόμενο bundle. Χρησιμοποίησε τα υπάρχοντα assets και Design System από το public/.

Από τη ρίζα του repo τρέξε `node scripts/test-hybrid-fleet-classic.mjs && node scripts/test-service-followup.mjs`. Συμβουλεύσου τον [χάρτη έργου](../../../PROJECT_MAP.md) και τα [κοινά συμβόλαια](../../../docs/FLEET_MODULE_CONTRACTS_GR.md).

Το `premium-build.mjs` προσαρμόζει το παραγόμενο Cloud bundle. Τα `premium-teal.css` και `premium-teal.js` κατέχουν την εμφάνιση, πλοήγηση και προτιμήσεις. Τα δημοσιευμένα Direct αρχεία διατηρούνται byte-for-byte. Το lifecycle διαβάζει το πρόσθετο συμβόλαιο #150 όταν διατίθεται, με την κλασική προβολή για παλιές εγγραφές.

Για τοπική προεπισκόπηση τρέξε `node scripts/preview-fleet-cloud-ui.mjs` από τη ρίζα του repo μετά το npm ci. Ο runner δημιουργεί προσωρινές D1/R2 και συνθετικό Reader. Το PIN fixture είναι 6289. Τα πρόσθετα δοκιμαστικά assets σερβίρονται από τον runner. Στοχευμένος έλεγχος με `node scripts/test-fleet-premium-ui.mjs`, με προαιρετικά `FLEET_CHROMIUM`, `FLEET_AXE_SCRIPT` και `FLEET_SCREENSHOT_DIR`.

Με `FLEET_PREVIEW_LIFECYCLE=1` η προεπισκόπηση δοκιμάζει τις πραγματικές διαδρομές lifecycle στον απομονωμένο Worker. Η πύλη της προεπισκόπησης δεν χρησιμοποιεί παραγωγικά bindings.
