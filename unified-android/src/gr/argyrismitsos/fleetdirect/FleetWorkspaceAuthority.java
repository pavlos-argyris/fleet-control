package gr.argyrismitsos.fleetdirect;

import android.database.Cursor;
import org.sqlite.database.sqlite.SQLiteDatabase;
import org.json.JSONObject;
import java.io.IOException;

/** Persistent local write fence. A lost Cloud acknowledgement keeps the fence in force. */
final class FleetWorkspaceAuthority {
    private static final String TABLE="fleet_cloud_workspace_authority";
    private static final String CHECKPOINT="fleet_cloud_backup_checkpoint";
    private static final String FENCED="EXISTS(SELECT 1 FROM "+TABLE+" WHERE id=1 AND replay=0)";
    private static final String BIKE="SELECT CAST(json_extract(b.value,'$.id') AS TEXT),json_remove(b.value,"+
            "'$.history','$.currentKm','$.lastCheckedAt','$.updatedAt') FROM json_each(@.data,'$.bikes') b";

    private FleetWorkspaceAuthority() { }

    static void initialize(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS "+TABLE+"(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL,"+
                "source_cursor INTEGER NOT NULL,journal_cursor INTEGER NOT NULL,"+
                "confirmed INTEGER NOT NULL CHECK(confirmed IN (0,1)),replay INTEGER NOT NULL CHECK(replay IN (0,1)))");
        db.execSQL("CREATE TABLE IF NOT EXISTS "+CHECKPOINT+"(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL,"+
                "cutover_cursor INTEGER NOT NULL,applied_cursor INTEGER NOT NULL CHECK(applied_cursor>=cutover_cursor))");
    }

    static boolean held(SQLiteDatabase db) {
        Cursor row=db.rawQuery("SELECT 1 FROM "+TABLE+" WHERE id=1",null);
        try { return row.moveToFirst(); }
        finally { row.close(); }
    }

    static boolean blockedPath(String path,String method) {
        return FleetInvoiceHandoff.blockedPath(path,method)||(!"GET".equals(method)&&!"HEAD".equals(method)&&
                !"OPTIONS".equals(method)&&path.matches("/api/(?:admin/)?(?:fleet|vehicle-archives)(?:/.*)?"));
    }

    static boolean hold(SQLiteDatabase db,String epoch,String journalId,String generation,JSONObject offer)throws Exception {
        validate(epoch,offer,"offer");
        long source=offer.getLong("sourceCursor");
        db.beginTransaction();
        try {
            if (FleetInvoiceHandoff.held(db)||FleetCloudSourceJournal.checkpoint(db,journalId,generation)!=source) return false;
            FleetInvoiceHandoff.installGuards(db,"fleet_workspace",FENCED);
            String old=BIKE.replace("@","OLD"),next=BIKE.replace("@","NEW");
            FleetInvoiceHandoff.trigger(db,"fleet_workspace_bikes",FENCED,"fleet_snapshot","UPDATE",
                    "OLD.data IS NOT NEW.data AND (EXISTS("+old+" EXCEPT "+next+") OR EXISTS("+next+" EXCEPT "+old+"))");
            db.execSQL("INSERT INTO "+TABLE+"(id,epoch,source_cursor,journal_cursor,confirmed,replay) VALUES(1,?,?,?,0,0) "+
                    "ON CONFLICT(id) DO UPDATE SET source_cursor=excluded.source_cursor,journal_cursor=excluded.journal_cursor "+
                    "WHERE epoch=excluded.epoch AND source_cursor<=excluded.source_cursor AND journal_cursor<=excluded.journal_cursor AND confirmed=0",
                    new Object[]{epoch,source,offer.getLong("journalCursor")});
            if (!matches(db,epoch,offer,false)) throw invalid();
            db.setTransactionSuccessful();
            return true;
        } finally { db.endTransaction(); }
    }

    static void confirm(SQLiteDatabase db,String epoch,JSONObject receipt)throws Exception {
        validate(epoch,receipt,"cloud");
        if (!matches(db,epoch,receipt,false)) throw invalid();
        db.execSQL("UPDATE "+TABLE+" SET confirmed=1 WHERE id=1 AND confirmed=0");
    }

    static long checkpoint(SQLiteDatabase db,String epoch,JSONObject receipt,long cursor)throws Exception {
        validate(epoch,receipt,"cloud");
        long cutover=receipt.getLong("journalCursor");
        if (!position(cursor)||cursor<cutover) throw invalid();
        db.beginTransaction();
        try {
            if (!matches(db,epoch,receipt,true)) throw invalid();
            db.execSQL("INSERT INTO "+CHECKPOINT+"(id,epoch,cutover_cursor,applied_cursor) VALUES(1,?,?,?) "+
                    "ON CONFLICT(id) DO UPDATE SET applied_cursor=excluded.applied_cursor WHERE epoch=excluded.epoch "+
                    "AND cutover_cursor=excluded.cutover_cursor AND applied_cursor<excluded.applied_cursor",new Object[]{epoch,cutover,cursor});
            Cursor row=db.rawQuery("SELECT applied_cursor FROM "+CHECKPOINT+" WHERE id=1 AND epoch=? AND cutover_cursor=?",
                    new String[]{epoch,Long.toString(cutover)});
            try {
                if (!row.moveToFirst()||row.getLong(0)<cursor) throw invalid();
                long saved=row.getLong(0);
                db.setTransactionSuccessful();
                return saved;
            } finally { row.close(); }
        } finally { db.endTransaction(); }
    }

    static BusinessRuntime.TransactionHooks replay(SQLiteDatabase db,String epoch,JSONObject receipt) {
        return new BusinessRuntime.TransactionHooks() {
            @Override public void begin()throws Exception {
                if (!db.inTransaction()||!matches(db,epoch,receipt,true)) throw invalid();
                db.execSQL("UPDATE "+TABLE+" SET replay=1 WHERE id=1 AND confirmed=1");
            }
            @Override public void beforeCommit() {
                db.execSQL("UPDATE "+TABLE+" SET replay=0 WHERE id=1");
            }
        };
    }

    private static boolean matches(SQLiteDatabase db,String epoch,JSONObject value,boolean confirmed)throws Exception {
        Cursor row=db.rawQuery("SELECT 1 FROM "+TABLE+" WHERE id=1 AND epoch=? AND source_cursor=? AND journal_cursor=?"+
                (confirmed?" AND confirmed=1":""),new String[]{epoch,Long.toString(value.getLong("sourceCursor")),
                Long.toString(value.getLong("journalCursor"))});
        try { return row.moveToFirst(); }
        finally { row.close(); }
    }

    private static void validate(String epoch,JSONObject value,String phase)throws Exception {
        if (!epoch.matches("[a-f0-9]{32}")||value.getInt("version")!=1||!phase.equals(value.getString("phase"))||
                !position(value.getLong("sourceCursor"))||!position(value.getLong("journalCursor"))) throw invalid();
    }

    private static boolean position(long value) { return value>=0&&value<=9007199254740991L; }
    private static IOException invalid() { return new IOException("Δεν επαληθεύτηκε η ανάληψη Fleet από το Cloudflare."); }
}
