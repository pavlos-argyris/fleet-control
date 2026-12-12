# Διερεύνηση Δωρεάν Push Notifications Διαχειριστή (#154)

## 1. Απαιτήσεις & Περιορισμοί
- Αποκλειστικά για τον **διαχειριστή** (`owner_scope = 'fleet-owner'`, συνεδρία PIN). **Καμία** ειδοποίηση προς διανομείς/προσωπικό.
- **Μηδενική πρόσθετη χρέωση** (Cloudflare Workers Free Tier + D1 + WebCrypto).
- Πλήρης λειτουργία ακόμη και με **κλειστό Android Server**.
- Ειλικρινής συμπεριφορά όταν η συσκευή δεν επιτρέπει ή δεν έχει ενεργοποιήσει ειδοποιήσεις: καμία ψευδής υπόσχεση εγγυημένης παράδοσης· οι εκκρεμότητες παραμένουν ορατές στο `/api/fleet-web/v1/obligations` και `/api/fleet-web/v1/notifications` με `status = 'delivery_unavailable'`.

## 2. Επιλεγμένη Δωρεάν Αρχιτεκτονική: Standard Web Push (RFC 8291 + RFC 8292 VAPID)
Υλοποιήθηκε καθαρά σε **native WebCrypto** (`cloudflare-worker/hybrid-fleet/notifications/web-push.js`) χωρίς εξωτερικές βιβλιοθήκες ή paid providers:
- **Κόστος**: **0 €** (VAPID JWT ES256 + ECDH P-256 + HKDF-SHA256 + AES-128-GCM τρέχουν απευθείας πάνω στο browser Push Service — Google FCM Web Push / Mozilla Autopush / Apple Web Push).
- **Δεν απαιτεί Firebase Admin SDK, δεν απαιτεί Google Cloud Billing, δεν απαιτεί OneSignal/Pusher/Twilio.**
- **Android Chrome / PWA**: Υποστηρίζει background Web Push όταν ο διαχειριστής συνδεθεί με PIN στο `fleet-control-fleet` και αποδεχθεί την άδεια ειδοποιήσεων (και με κλειστό browser tab / offline Android Server).
- **iOS / Safari**: Υποστηρίζει Web Push (iOS 16.4+) **μόνο** όταν το site προστεθεί στην Αρχική Οθόνη (PWA Home Screen) και δοθεί άδεια.
- **Όρια Cloudflare Free Tier**:
  - Cron Triggers (`scheduled()`): 1 εκτέλεση την ημέρα (ή 2-4 φορές/ημέρα) για ~35 μηχανές εκτελεί 1 batch αναγνώσεων + bounded writes (`<= 24` pending push ανά κύκλο), εντός των δωρεάν ημερήσιων ορίων D1 και 100.000 Workers requests/day.
  - Subrequest budget: το Free plan επιτρέπει έως 50 subrequests ανά invocation· σε fleet ~35 μηχανών με 1–3 συσκευές διαχειριστή και threshold alerts (30/15/7/1 + overdue), τα push requests παραμένουν πολύ κάτω από το όριο (με `LIMIT 24` pending events και `LIMIT 10` subscriptions).

## 3. Συγκριτική Αξιολόγηση Εναλλακτικών
| Λύση | Κόστος | Λειτουργία με Android Server κλειστό | Κρίση |
| --- | --- | --- | --- |
| **Web Push (RFC 8291/8292) από Cloudflare Worker** | Δωρεάν | Ναι | **Επιλεγμένη** — πρότυπο W3C, χωρίς εξωτερικό vendor/SDK, ασφαλές κρυπτογραφημένο payload, αυτόματη αποσύνδεση σε `404/410`. |
| Android Server local notifications / FCM via APK | Δωρεάν (FCM) αλλά απαιτεί νέο APK + Firebase project | Όχι (αν βασίζεται σε Server APK) | Δεν πληροί τη λειτουργία με κλειστό Android Server χωρίς νέο APK & Google Services config. |
| SMS / Email SaaS providers | Χρέωση ή αυστηρά trial όρια | Ναι | Απορρίπτεται (κίνδυνος χρέωσης / εξωτερικού dependency). |

## 4. Εκκρεμότητα & Checklist Φυσικής Συσκευής (για #158 / Μελλοντικό UI)
Η κρυπτογράφηση RFC 8291, η υπογραφή VAPID ES256, η αποθήκευση subscription, η παράδοση σε synthetic push endpoint (`201`, `410` auto-deactivate, `503` failure tracking) και το Worker cron με Android offline επαληθεύτηκαν πλήρως σε Miniflare/Workerd.
Για την τελική ενεργοποίηση στην παραγωγή από τον **#158** απαιτούνται:
1. Δημιουργία ζεύγους κλειδιών VAPID P-256 και καταχώριση του `FLEET_VAPID_PRIVATE_KEY` ως Wrangler Secret (και `FLEET_VAPID_PUBLIC_KEY` / `FLEET_VAPID_SUBJECT` στα vars).
2. Προσθήκη Service Worker push handler & UI κουμπιού «Ενεργοποίηση ειδοποιήσεων» στο μελλοντικό εγκεκριμένο UI.
3. Πραγματική δοκιμή σε εξουσιοδοτημένο κινητό διαχειριστή (με κλειστό Android Server) για επιβεβαίωση permission prompt, λήψης notification και deep link.
