# Κοινά συμβόλαια

- `protocol.js` και `features.js` κατέχουν IDs, HTTP/JSON, SHA-256 και flags. Το `athens-calendar.js` κατέχει μετατροπές `Europe/Athens` για ασφάλειες, ΚΤΕΟ, ειδοποιήσεις και οικονομικά. Διατήρησε defaults, τύπους, όρια και σφάλματα συμβατά.
- Συμβόλαια, rollback και προσωρινά D1/R2 fixtures στον [οδηγό Fleet](../../../docs/FLEET_MODULE_CONTRACTS_GR.md). Η αλλαγή shared, composition ή migration συντονίζεται στο #158 και επιλέγει πλήρη σουίτα.
- `bash scripts/check-fast.sh` και `node scripts/test-hybrid-fleet-ledger.mjs`.
