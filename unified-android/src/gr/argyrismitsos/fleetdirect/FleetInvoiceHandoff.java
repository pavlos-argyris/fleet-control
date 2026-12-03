package gr.argyrismitsos.fleetdirect;

import android.database.Cursor;
import org.sqlite.database.sqlite.SQLiteDatabase;
import org.json.JSONObject;

import java.io.IOException;

/** Durable permission to suspend the Direct invoice writer while Cloud owns the sealed queue. */
final class FleetInvoiceHandoff {
    static final Object INVOICE_LANE=new Object();
    private static final String TABLE="fleet_cloud_invoice_handoff";
    private static final String FENCED="EXISTS(SELECT 1 FROM "+TABLE+" WHERE id=1 AND held=1 AND replay=0)";
    private static final String SERVICE="SELECT CAST(json_extract(b.value,'$.id') AS TEXT),h.value FROM "+
            "json_each(@.data,'$.bikes') b,json_each(b.value,'$.history') h WHERE json_extract(h.value,'$.type')<>'check'";

    private FleetInvoiceHandoff() { }

    static void initialize(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS "+TABLE+"(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL,"+
                "manifest TEXT NOT NULL,source_cursor INTEGER NOT NULL,held INTEGER NOT NULL CHECK(held IN (0,1)),"+
                "replay INTEGER NOT NULL CHECK(replay IN (0,1)))");
    }

    static boolean held(SQLiteDatabase db) {
        Cursor row=db.rawQuery("SELECT held FROM "+TABLE+" WHERE id=1",null);
        try {
            return row.moveToFirst()&&row.getInt(0)==1;
        } finally { row.close(); }
    }

    static boolean matches(SQLiteDatabase db,String epoch,JSONObject handoff) throws Exception {
        String hash=hash(epoch,handoff);
        Cursor row=db.rawQuery("SELECT 1 FROM "+TABLE+" WHERE id=1 AND held=1 AND epoch=? AND manifest=? AND source_cursor=?",
                new String[]{epoch,hash,Long.toString(handoff.getLong("sourceCursor"))});
        try {
            return row.moveToFirst();
        } finally { row.close(); }
    }

    static boolean hold(SQLiteDatabase db,String epoch,String journalId,String generation,JSONObject offer) throws Exception {
        String hash=hash(epoch,offer);
        long offered=offer.getLong("sourceCursor");
        db.beginTransaction();
        try {
            if (held(db)) {
                if (!matches(db,epoch,offer)) throw invalid();
                db.setTransactionSuccessful();
                return true;
            }
            if (FleetCloudSourceJournal.checkpoint(db,journalId,generation)!=offered) return false;
            installGuards(db,"fleet_invoice_hold",FENCED);
            db.execSQL("INSERT INTO "+TABLE+"(id,epoch,manifest,source_cursor,held,replay) VALUES(1,?,?,?,1,0) "+
                    "ON CONFLICT(id) DO UPDATE SET epoch=excluded.epoch,manifest=excluded.manifest,"+
                    "source_cursor=excluded.source_cursor,held=1,replay=0 WHERE held=0",new Object[]{epoch,hash,offered});
            db.setTransactionSuccessful();
            return true;
        } finally { db.endTransaction(); }
    }

    static void release(SQLiteDatabase db,String epoch,JSONObject receipt) throws Exception {
        if (!"finished".equals(receipt.optString("phase"))) throw invalid();
        if (!held(db)) return;
        if (!matches(db,epoch,receipt)) throw invalid();
        db.execSQL("UPDATE "+TABLE+" SET held=0 WHERE id=1 AND replay=0");
    }

    static BusinessRuntime.TransactionHooks replay(SQLiteDatabase db,String epoch,JSONObject offer) {
        return new BusinessRuntime.TransactionHooks() {
            @Override public void begin() throws Exception {
                if (!db.inTransaction()||!matches(db,epoch,offer)) throw invalid();
                db.execSQL("UPDATE "+TABLE+" SET replay=1 WHERE id=1 AND held=1");
            }
            @Override public void beforeCommit() {
                db.execSQL("UPDATE "+TABLE+" SET replay=0 WHERE id=1");
            }
        };
    }

    static void installGuards(SQLiteDatabase db,String prefix,String fenced) {
        String old=SERVICE.replace("@","OLD"),next=SERVICE.replace("@","NEW");
        triggers(db,prefix,fenced,"fleet_snapshot","EXISTS("+old+")","EXISTS("+next+")",
                "OLD.data IS NOT NEW.data AND (EXISTS("+old+" EXCEPT "+next+") OR EXISTS("+next+" EXCEPT "+old+"))");
        protect(db,prefix,fenced,"fleet_operations","@.type GLOB 'service_document_*'");
        protect(db,prefix,fenced,"native_objects","substr(@.key,1,18)='service-documents/'");
        protect(db,prefix,fenced,"invoice_import_drafts","1");
        protect(db,prefix,fenced,"vehicle_archives","1");
        protect(db,prefix,fenced,"deleted_records","@.record_type='fleet_history'");
    }

    private static void protect(SQLiteDatabase db,String prefix,String fenced,String table,String relevant) {
        String old=relevant.replace("@","OLD"),next=relevant.replace("@","NEW");
        triggers(db,prefix,fenced,table,old,next,old+" OR "+next);
    }

    private static void triggers(SQLiteDatabase db,String prefix,String fenced,String table,String old,String next,String updated) {
        trigger(db,prefix,fenced,table,"INSERT",next);
        trigger(db,prefix,fenced,table,"UPDATE",updated);
        trigger(db,prefix,fenced,table,"DELETE",old);
    }

    static void trigger(SQLiteDatabase db,String prefix,String fenced,String table,String event,String condition) {
        db.execSQL("CREATE TRIGGER IF NOT EXISTS "+prefix+"_"+table+"_"+event+" AFTER "+event+" ON "+table+
                " WHEN CASE WHEN "+fenced+" THEN ("+condition+") ELSE 0 END "+
                "BEGIN SELECT RAISE(ABORT,'fleet_invoice_handoff_held'); END");
    }

    static boolean blockedPath(String path,String method) {
        if ("GET".equals(method)||"HEAD".equals(method)||"OPTIONS".equals(method)) return false;
        return path.equals("/api/sync")||path.equals("/api/sync/bike")||
                path.startsWith("/api/invoice-import")||
                path.matches("/api/(admin/|server/)?service-documents(/.*)?")||
                path.equals("/api/admin/service-trash")||path.equals("/api/admin/service-followup")||
                path.matches("/api/admin/fleet/[^/]+/history/.*")||path.matches("/api/server/snapshot(/.*)?");
    }

    private static String hash(String epoch,JSONObject handoff) throws Exception {
        String value=handoff.getString("manifestHash");
        long cursor=handoff.getLong("sourceCursor");
        if (handoff.getInt("version")!=1||!epoch.matches("[a-f0-9]{32}")||!value.matches("[a-f0-9]{64}")||
                cursor<0||cursor>9007199254740991L) throw invalid();
        return value;
    }

    private static IOException invalid() { return new IOException("Δεν επαληθεύτηκε η παράδοση της ουράς τιμολογίων Fleet."); }
}
