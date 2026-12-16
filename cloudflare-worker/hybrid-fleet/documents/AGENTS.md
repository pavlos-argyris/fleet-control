# Ιδιωτικά έγγραφα

- `classic-upload.js` χειρίζεται upload/QR. Το `service-document-storage.js` κατέχει την εγγραφή συνημμένου και εκθέτει `keepTargetedInvoicePdf` προς την ουρά τιμολογίων. Το `invoice-files.js` χειρίζεται τα αρχεία sync. `folder-api.js`, `folder-storage.js`, `vehicle-profile.js` καλύπτουν τον φάκελο και την άδεια (#151/#182).
- Έλεγξε machine/service ownership, τύπο, μέγεθος και SHA-256. Το ιδιωτικό R2 χρησιμοποιεί `sha256/<hex>`. Η αποφυγή διπλών bytes διατηρεί κάθε συσχέτιση φακέλου, ασφάλειας, ΚΤΕΟ ή service. Οι καταναλωτές Android περνούν από `server-runtime/fleet-cloud-compliance.js` και το κοινό upload contract.
- `node scripts/test-fleet-digital-folder.mjs` για τον φάκελο. Για φωτογραφίες/QR και replay: `node scripts/code-map.mjs --module fleet-documents`.
