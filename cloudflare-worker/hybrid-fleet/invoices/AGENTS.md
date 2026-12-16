# Τιμολόγια

- `invoice-jobs.js`, `invoice-retry.js`, `invoice-resolution.js` κατέχουν ουρά, durable αποδείξεις και χειροκίνητη επίλυση. `invoice-identity.js` κατέχει τη φορολογική ταυτότητα και την αποδιπλοποίηση.
- Τα έγγραφα/R2 ανήκουν στο `../documents/`, ο στόχος service στο `../maintenance/`. Η ρητή επιλογή service και τα πρωτότυπα συνημμένα διατηρούνται. Το αποδεικτικό Reader καταναλώνεται και από Android.
- `node scripts/test-hybrid-fleet-invoice-recovery.mjs` για την ουρά. Για #190 και Reader: `node scripts/code-map.mjs --module fleet-invoices`.
