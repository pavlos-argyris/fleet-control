# Συντήρηση

- `maintenance-engine.js` κατέχει κύκλους, anchor και due-state (#189). Καταναλωτές οι κάρτες μηχανών και η σύνοψη UI. Άνοιξε `../machines/classic-cards.js` όταν αλλάζει η προβολή.
- `service-lifecycle.js`, `service-items.js`, `service-merge.js` κατέχουν μεταβάσεις, επιβεβαιωμένες εργασίες και αναστρέψιμη συγχώνευση. Η ενημέρωση service, μετρικών και journal παραμένει ατομική. Διατήρησε χειροκίνητες διορθώσεις και αντιστοιχίσεις τιμολογίων.
- Κύκλοι: `node scripts/test-fleet-maintenance-engine.mjs`. Ροές #180/#183/#190: `node scripts/code-map.mjs --module fleet-maintenance`.
