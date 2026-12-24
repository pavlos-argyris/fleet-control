package gr.argyrismitsos.fleetserver;

import java.io.IOException;
import org.json.JSONObject;

/** The origin can reply before headers without disclosing any request values. */
final class IndependentApiUnavailable extends IOException {
    enum Reason { BUSY, TIMEOUT, FAILED }
    final Reason reason;
    final boolean mayHaveStarted;

    IndependentApiUnavailable(Reason reason, boolean mayHaveStarted) {
        super(mayHaveStarted ? "Δεν επιβεβαιώθηκε η εργασία. Έλεγξε πριν επαναλάβεις."
                : "Ο Server δεν μπορεί να εξυπηρετήσει το αίτημα αυτή τη στιγμή.");
        this.reason = reason;
        this.mayHaveStarted = mayHaveStarted;
    }

    JSONObject response(boolean mutation) throws Exception {
        boolean uncertain = mutation && mayHaveStarted;
        String code = uncertain ? "direct_receipt_uncertain" : reason == Reason.TIMEOUT
                ? "direct_timeout" : reason == Reason.BUSY ? "direct_busy" : "direct_unavailable";
        String message = uncertain ? "Η αποθήκευση δεν επιβεβαιώθηκε. Έλεγξε πριν επαναλάβεις."
                : reason == Reason.TIMEOUT ? "Ο Android Server δεν απάντησε εγκαίρως."
                : reason == Reason.BUSY ? "Ο Android Server εξυπηρετεί άλλες εργασίες."
                : "Το API του Android Server δεν είναι διαθέσιμο αυτή τη στιγμή.";
        JSONObject response = IndependentHttps.error(503, message);
        return response.put("body", new JSONObject().put("error", message).put("code", code).toString());
    }
}
