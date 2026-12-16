# Ανεξάρτητο Cloud Fleet

`cloudflare-worker/hybrid-fleet/worker.js` συνθέτει HTTP και cron στον ίδιο Worker με D1 `FLEET_DB`, ιδιωτικό R2 `FLEET_DOCUMENTS` και υπάρχοντα Invoice Reader (`reader-runtime.js`). Το Android κρατά συμβατό backup μέσω `/api/fleet-sync/v1/*`. Οι περιπτώσεις Direct ανήκουν στον [χάρτη κώδικα](docs/CODE_MAP_GR.md).

Διάλεξε ενότητα και διάβασε το τοπικό handoff. Το `node scripts/code-map.mjs --module <ID>` επιστρέφει αρχεία εισόδου, οδηγούς και tests από το [CODE_MAP.json](docs/CODE_MAP.json). Χρησιμοποίησε `--paths PATH ...` όταν γνωρίζεις ήδη τα αρχεία.

| Εργασία | ID και handoff |
| --- | --- |
| PIN, browser session, sync credentials | [fleet-auth](cloudflare-worker/hybrid-fleet/auth/AGENTS.md) |
| Μηχανές, προβολή καρτών | [fleet-machines](cloudflare-worker/hybrid-fleet/machines/AGENTS.md) |
| Χιλιόμετρα, μετρικές ιστορικού | [fleet-mileage](cloudflare-worker/hybrid-fleet/mileage/AGENTS.md) |
| Συντήρηση, κύκλοι, service, ανταλλακτικά | [fleet-maintenance](cloudflare-worker/hybrid-fleet/maintenance/AGENTS.md) |
| Τιμολόγια, QR/Reader, ουρά και retry | [fleet-invoices](cloudflare-worker/hybrid-fleet/invoices/AGENTS.md) |
| Ιδιωτικά αρχεία, φωτογραφίες, φάκελος και άδεια | [fleet-documents](cloudflare-worker/hybrid-fleet/documents/AGENTS.md) |
| Συναλλαγές, σχήμα D1 | [fleet-database](cloudflare-worker/hybrid-fleet/database/AGENTS.md) |
| Delta, replay, Android backup | [fleet-sync](cloudflare-worker/hybrid-fleet/sync/AGENTS.md) |
| Classic, Slate Blue, adapters και packaging | [fleet-ui](cloudflare-worker/hybrid-fleet/ui/AGENTS.md) |
| Ασφάλειες και κάλυψη | [fleet-insurance](cloudflare-worker/hybrid-fleet/insurance/AGENTS.md) |
| ΚΤΕΟ και προθεσμίες | [fleet-kteo](cloudflare-worker/hybrid-fleet/kteo/AGENTS.md) |
| Υποχρεώσεις και Web Push | [fleet-notifications](cloudflare-worker/hybrid-fleet/notifications/AGENTS.md) |
| Οικονομικά και συγκρίσεις | [fleet-financials](cloudflare-worker/hybrid-fleet/financials/AGENTS.md) |
| Worker composition, migrations, primitives | [hybrid-fleet](cloudflare-worker/hybrid-fleet/shared/AGENTS.md) |

- [Κοινά συμβόλαια, δοκιμές και rollback](docs/FLEET_MODULE_CONTRACTS_GR.md)
- [Backend API #151–154/#182](docs/FLEET_NEXT_BACKEND_API_CONTRACTS_GR.md)
- [Συντονισμός #158](https://github.com/pavlos-argyris/fleet-control/issues/158) και [Roadmap #159](https://github.com/pavlos-argyris/fleet-control/issues/159)
- [Ανάθεση σε agents, worktrees και πύλες CI](docs/FLEET_AGENT_WORKFLOW_GR.md)
