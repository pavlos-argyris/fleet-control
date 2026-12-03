package gr.argyrismitsos.fleetdirect;

import android.content.Context;
import android.database.Cursor;
import org.sqlite.database.sqlite.SQLiteDatabase;
import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;

/** Holds the remote journal in a separate private SQLite replica before cutover. */
final class FleetCloudReplica {
    static final long MAX_DOCUMENT_BYTES=15L*1024*1024;
    private static final long MAX_CURSOR=9007199254740991L;
    private static final Set<String> KINDS=new HashSet<>(Arrays.asList("machine","service","mileage","invoice"));
    private FleetCloudReplica() { }

    interface Pull { JSONObject page(long cursor) throws Exception; }
    interface DocumentPull { void copy(String sha256,long expectedSize,OutputStream output) throws Exception; }
    interface InvoiceWriter { JSONObject apply(JSONObject journal,File pdf) throws Exception; }
    interface WorkspaceWriter { JSONObject apply(JSONObject journal) throws Exception; }

    static JSONObject sync(Context context,String epoch,Pull pull,DocumentPull documents) throws Exception {
        if (!ScopedContext.owns(context)||!epoch.matches("[a-f0-9]{32}")) throw invalidDelta();
        File location=new File(context.getNoBackupFilesDir(),"fleet-cloud-replica-"+epoch+".sqlite");
        File directory=new File(context.getNoBackupFilesDir(),"fleet-cloud-documents");
        try (SQLiteDatabase database=SQLiteDatabase.openDatabase(location.getPath(),null,SQLiteDatabase.CREATE_IF_NECESSARY)) {
            initialize(database,epoch);
            long cursor=readCursor(database,epoch);
            boolean more=false;
            for (int count=0;count<6;count++) {
                JSONObject page=pull.page(cursor);
                cursor=apply(database,epoch,cursor,page,directory,documents);
                more=page.getBoolean("hasMore");
                if (!more) break;
            }
            try (Cursor pending=database.rawQuery("SELECT count(*) FROM fleet_cloud_invoice_delivery WHERE status='pending'",null)) {
                return new JSONObject().put("cursor",cursor).put("hasMore",more)
                        .put("pendingInvoices",pending.moveToFirst()?pending.getInt(0):0);
            }
        }
    }

    static void initialize(SQLiteDatabase db,String epoch) throws Exception {
        if (!epoch.matches("[a-f0-9]{32}")) throw invalidDelta();
        db.beginTransaction();
        try {
            db.execSQL("CREATE TABLE IF NOT EXISTS fleet_cloud_checkpoint(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL,cursor INTEGER NOT NULL)");
            db.execSQL("CREATE TABLE IF NOT EXISTS fleet_cloud_replica(kind TEXT NOT NULL,machine_id TEXT NOT NULL,record_id TEXT NOT NULL,"+
                    "service_id TEXT NOT NULL,revision INTEGER NOT NULL,deleted INTEGER NOT NULL,data TEXT,"+
                    "PRIMARY KEY(kind,machine_id,record_id))");
            db.execSQL("CREATE TABLE IF NOT EXISTS fleet_cloud_invoice_delivery(cursor INTEGER PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,"+
                    "mutation TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','review')),reason TEXT NOT NULL DEFAULT '')");
            db.execSQL("CREATE INDEX IF NOT EXISTS fleet_cloud_invoice_pending ON fleet_cloud_invoice_delivery(cursor) WHERE status='pending'");
            db.execSQL("CREATE TABLE IF NOT EXISTS fleet_cloud_workspace_delivery(cursor INTEGER PRIMARY KEY,operation_id TEXT NOT NULL UNIQUE,"+
                    "mutation TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','review')),reason TEXT NOT NULL DEFAULT '')");
            db.execSQL("CREATE INDEX IF NOT EXISTS fleet_cloud_workspace_pending ON fleet_cloud_workspace_delivery(status,cursor)");
            db.execSQL("INSERT OR IGNORE INTO fleet_cloud_checkpoint(id,epoch,cursor) VALUES(1,?,0)",new Object[]{epoch});
            readCursor(db,epoch);
            db.setTransactionSuccessful();
        } finally { db.endTransaction(); }
    }

    static long apply(SQLiteDatabase db,String epoch,long previous,JSONObject page,File directory,DocumentPull documents) throws Exception {
        if (!epoch.equals(page.getString("epoch"))) throw invalidDelta();
        JSONArray changes=page.getJSONArray("changes");
        long next=integer(page,"nextCursor");
        boolean more=bool(page,"hasMore");
        if (changes.length()>24 || next<previous || (next==previous&&(more||changes.length()!=0))) throw invalidDelta();
        copyInvoiceFiles(changes,directory,documents);
        db.beginTransaction();
        try {
            if (readCursor(db,epoch)!=previous) throw invalidDelta();
            long position=previous;
            for (int i=0;i<changes.length();i++) {
                JSONObject change=changes.getJSONObject(i);
                long cursor=integer(change,"cursor");
                if (cursor<=position||cursor>next) throw invalidDelta();
                enqueueWorkspace(db,change,cursor);
                writeRecord(db,change);
                enqueueInvoice(db,change,cursor);
                position=cursor;
            }
            if (position!=next) throw invalidDelta();
            if (next>previous) db.execSQL("UPDATE fleet_cloud_checkpoint SET cursor=? WHERE id=1 AND epoch=?",new Object[]{next,epoch});
            db.setTransactionSuccessful();
            return next;
        } finally { db.endTransaction(); }
    }

    private static void enqueueInvoice(SQLiteDatabase db,JSONObject change,long cursor) throws Exception {
        String operation=change.optString("operationId");
        if (!operation.startsWith("invoice:")) return;
        if (!operation.matches("invoice:[a-f0-9]{64}")||!"invoice".equals(change.getString("kind"))||
                bool(change,"deleted")||integer(change,"revision")!=1) throw invalidDelta();
        db.execSQL("INSERT INTO fleet_cloud_invoice_delivery(cursor,operation_id,mutation) VALUES(?,?,?)",
                new Object[]{cursor,operation,change.toString()});
    }

    private static void enqueueWorkspace(SQLiteDatabase db,JSONObject change,long cursor) throws Exception {
        String operation=change.optString("operationId");
        if (!operation.startsWith("workspace:")) return;
        if (!operation.matches("workspace:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}:[01]")||
                "invoice".equals(change.getString("kind"))||bool(change,"deleted")||!change.has("before")) throw invalidDelta();
        try (Cursor current=db.rawQuery("SELECT data FROM fleet_cloud_replica WHERE kind=? AND machine_id=? AND record_id=?",
                new String[]{change.getString("kind"),change.getString("machineId"),change.getString("recordId")})) {
            if (current.moveToFirst()) {
                if (current.isNull(0)||change.optJSONObject("before")==null||
                        !NativeMigrationCoordinator.canonical(new JSONObject(current.getString(0))).equals(
                                NativeMigrationCoordinator.canonical(change.getJSONObject("before")))) throw invalidDelta();
            } else if (!change.isNull("before")) throw invalidDelta();
        }
        db.execSQL("INSERT INTO fleet_cloud_workspace_delivery(cursor,operation_id,mutation) VALUES(?,?,?)",
                new Object[]{cursor,operation,change.toString()});
    }

    static JSONObject deliverWorkspace(Context context,String epoch,WorkspaceWriter writer)throws Exception {
        if (!ScopedContext.owns(context)||!epoch.matches("[a-f0-9]{32}")) throw invalidDelta();
        File location=new File(context.getNoBackupFilesDir(),"fleet-cloud-replica-"+epoch+".sqlite");
        try (SQLiteDatabase db=SQLiteDatabase.openDatabase(location.getPath(),null,0)) {
            long cursor=readCursor(db,epoch);
            JSONArray pending=new JSONArray();
            try (Cursor rows=db.rawQuery("SELECT mutation FROM fleet_cloud_workspace_delivery WHERE status='pending' AND NOT EXISTS("+
                    "SELECT 1 FROM fleet_cloud_workspace_delivery WHERE status='review') ORDER BY cursor LIMIT 12",null)) {
                while (rows.moveToNext()) pending.put(new JSONObject(rows.getString(0)));
            }
            for (int i=0;i<pending.length();i++) {
                JSONObject change=pending.getJSONObject(i);
                JSONObject response=writer.apply(new JSONObject().put("epoch",epoch).put("change",change));
                JSONObject receipt=new JSONObject(response.getString("body"));
                boolean applied=response.getInt("status")==200&&"applied".equals(receipt.optString("status"))&&
                        change.getString("operationId").equals(receipt.optString("operationId"));
                String reason=receipt.optString("reason");
                boolean review=response.getInt("status")==409&&"review".equals(receipt.optString("status"))&&reason.matches("fleet_cloud_[a-z_]{1,60}");
                if (!applied&&!review) throw invalidDelta();
                db.execSQL("UPDATE fleet_cloud_workspace_delivery SET status=?,reason=? WHERE cursor=? AND operation_id=? AND status='pending'",
                        new Object[]{applied?"applied":"review",review?reason:"",integer(change,"cursor"),change.getString("operationId")});
                if (review) break;
            }
            JSONObject result=new JSONObject().put("cursor",cursor);
            try (Cursor counts=db.rawQuery("SELECT status,count(*) FROM fleet_cloud_workspace_delivery GROUP BY status",null)) {
                while(counts.moveToNext()) result.put(counts.getString(0),counts.getInt(1));
            }
            return result;
        }
    }

    /** Separate SQLite transactions are intentional. A lost acknowledgement
     * reuses the receipt already committed by the Direct writer. */
    static int deliverInvoices(SQLiteDatabase db,String epoch,File directory,InvoiceWriter writer) throws Exception {
        readCursor(db,epoch);
        JSONArray pending=new JSONArray();
        try (Cursor rows=db.rawQuery("SELECT mutation FROM fleet_cloud_invoice_delivery WHERE status='pending' ORDER BY cursor LIMIT 4",null)) {
            while (rows.moveToNext()) pending.put(new JSONObject(rows.getString(0)));
        }
        for (int i=0;i<pending.length();i++) {
            JSONObject change=pending.getJSONObject(i);
            JSONObject invoice=change.getJSONObject("data");
            String sha=invoice.getString("sha256");
            if (!sha.matches("[a-f0-9]{64}")||Files.isSymbolicLink(directory.toPath())) throw invalidDocument();
            File pdf=new File(directory,sha);
            if (Files.isSymbolicLink(pdf.toPath())||!matchesDocument(pdf,sha,integer(invoice,"size"))) throw invalidDocument();
            JSONObject response=writer.apply(new JSONObject().put("epoch",epoch).put("change",change),pdf);
            JSONObject receipt=new JSONObject(response.getString("body"));
            int status=response.getInt("status");
            String reason=receipt.optString("reason");
            JSONObject saved=receipt.optJSONObject("document");
            boolean accepted=status==200&&"applied".equals(receipt.optString("status"))&&saved!=null&&
                    change.getString("machineId").equals(saved.optString("bikeId"))&&change.getString("serviceId").equals(saved.optString("entryId"));
            boolean review=status==409&&"review".equals(receipt.optString("status"))&&reason.matches("invoice_[a-z_]{1,64}");
            if (!accepted&&!review) throw new IOException("Η τοπική καταχώριση τιμολογίου δεν επιβεβαιώθηκε.");
            db.execSQL("UPDATE fleet_cloud_invoice_delivery SET status=?,reason=? WHERE cursor=? AND operation_id=? "+
                    "AND (status='pending' OR (status='review' AND ?='applied'))",
                    new Object[]{accepted?"applied":"review",review?reason:"",integer(change,"cursor"),change.getString("operationId"),
                            accepted?"applied":"review"});
        }
        return pending.length();
    }

    static JSONObject deliver(Context context,String epoch,InvoiceWriter writer) throws Exception {
        if (!ScopedContext.owns(context)||!epoch.matches("[a-f0-9]{32}")) throw invalidDelta();
        File location=new File(context.getNoBackupFilesDir(),"fleet-cloud-replica-"+epoch+".sqlite");
        File directory=new File(context.getNoBackupFilesDir(),"fleet-cloud-documents");
        try (SQLiteDatabase database=SQLiteDatabase.openDatabase(location.getPath(),null,0)) {
            long cursor=readCursor(database,epoch);
            deliverInvoices(database,epoch,directory,writer);
            JSONObject result=new JSONObject().put("cursor",cursor);
            try (Cursor counts=database.rawQuery("SELECT status,count(*) FROM fleet_cloud_invoice_delivery GROUP BY status",null)) {
                while (counts.moveToNext()) result.put(counts.getString(0),counts.getInt(1));
            }
            return result;
        }
    }

    private static void copyInvoiceFiles(JSONArray changes,File directory,DocumentPull documents) throws Exception {
        for (int i=0;i<changes.length();i++) {
            JSONObject change=changes.getJSONObject(i);
            if (!"invoice".equals(change.getString("kind"))||bool(change,"deleted")) continue;
            JSONObject invoice=change.getJSONObject("data");
            long size=integer(invoice,"size");
            if (size==0||size>MAX_DOCUMENT_BYTES) throw invalidDocument();
            copyDocument(directory,documents,invoice.getString("sha256"),size);
            String source=invoice.optString("sourceSha256");
            if (!source.isEmpty()) copyDocument(directory,documents,source,0);
        }
    }

    private static void copyDocument(File directory,DocumentPull documents,String sha,long expectedSize) throws Exception {
        if (!sha.matches("[a-f0-9]{64}")||Files.isSymbolicLink(directory.toPath())||
                (!directory.isDirectory()&&!directory.mkdir()&&!directory.isDirectory())) throw invalidDocument();
        File installed=new File(directory,sha);
        if (Files.isSymbolicLink(installed.toPath())||(installed.exists()&&!installed.isFile())) throw invalidDocument();
        if (matchesDocument(installed,sha,expectedSize)) return;
        File pending=File.createTempFile("fleet-file-",".part",directory);
        try {
            try (FileOutputStream output=new FileOutputStream(pending)) {
                documents.copy(sha,expectedSize,output);
                output.getFD().sync();
            }
            if (!matchesDocument(pending,sha,expectedSize)) throw invalidDocument();
            Files.move(pending.toPath(),installed.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
            NativeColdRuntime.sync(directory);
        } finally { Files.deleteIfExists(pending.toPath()); }
    }

    private static boolean matchesDocument(File file,String sha,long size) throws Exception {
        long bytes=file.length();
        return file.isFile()&&bytes>0&&bytes<=MAX_DOCUMENT_BYTES&&(size==0||bytes==size)&&sha.equals(NativeDatabaseSnapshot.digest(file));
    }

    private static long readCursor(SQLiteDatabase db,String epoch) throws Exception {
        try (Cursor found=db.rawQuery("SELECT cursor FROM fleet_cloud_checkpoint WHERE id=1 AND epoch=?",new String[]{epoch})) {
            if (!found.moveToFirst()) throw invalidDelta();
            return found.getLong(0);
        }
    }

    private static void writeRecord(SQLiteDatabase db,JSONObject change) throws Exception {
        String kind=change.getString("kind"),machine=id(change.getString("machineId")),key=id(change.getString("recordId"));
        String service=change.getString("serviceId");
        long expected=integer(change,"revision");
        boolean deleted=bool(change,"deleted");
        if (kind.equals("invoice")) id(service);
        else if (!service.isEmpty()) throw invalidDelta();
        if (!KINDS.contains(kind)||expected==0||(kind.equals("machine")&&!machine.equals(key))||
                (deleted?!change.has("data")||!change.isNull("data"):change.optJSONObject("data")==null)) throw invalidDelta();
        long current=0;
        try (Cursor row=db.rawQuery("SELECT revision,service_id FROM fleet_cloud_replica WHERE kind=? AND machine_id=? AND record_id=?",
                new String[]{kind,machine,key})) {
            if (row.moveToFirst()) {
                current=row.getLong(0);
                if (!service.equals(row.getString(1))) throw invalidDelta();
            }
        }
        if (current+1!=expected || (current==0&&deleted)) throw invalidDelta();
        String content=deleted?null:change.getJSONObject("data").toString();
        if (current==0) db.execSQL("INSERT INTO fleet_cloud_replica(kind,machine_id,record_id,service_id,revision,deleted,data) VALUES(?,?,?,?,?,?,?)",
                new Object[]{kind,machine,key,service,expected,0,content});
        else db.execSQL("UPDATE fleet_cloud_replica SET revision=?,deleted=?,data=? WHERE kind=? AND machine_id=? AND record_id=?",
                new Object[]{expected,deleted?1:0,content,kind,machine,key});
    }

    private static long integer(JSONObject value,String key) throws Exception {
        Object raw=value.get(key);
        if (!(raw instanceof Number)) throw invalidDelta();
        long integer=((Number)raw).longValue();
        if (integer<0||integer>MAX_CURSOR||((Number)raw).doubleValue()!=integer) throw invalidDelta();
        return integer;
    }

    private static boolean bool(JSONObject value,String key) throws Exception {
        Object raw=value.get(key);
        if (!(raw instanceof Boolean)) throw invalidDelta();
        return (Boolean)raw;
    }

    private static String id(String value) throws IOException {
        if (value.isEmpty()||value.length()>160||value.indexOf(0)>=0) throw invalidDelta();
        return value;
    }

    private static IOException invalidDelta() {
        return new IOException("Η δοκιμαστική SQLite δεν επιβεβαίωσε τη σειρά ή την έκδοση των αλλαγών Fleet.");
    }

    private static IOException invalidDocument() {
        return new IOException("Δεν επαληθεύτηκε το αρχείο της δοκιμαστικής αντιγραφής Fleet.");
    }
}
