package gr.argyrismitsos.fleetdirect;

import android.database.Cursor;
import org.sqlite.database.sqlite.SQLiteDatabase;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.List;

/** Reads both durable delivery queues in the order of the Cloudflare journal. */
final class FleetCloudDelivery {
    private static String open(String fields) {
        return "SELECT "+fields+",0 AS invoice FROM fleet_cloud_workspace_delivery WHERE status IN ('pending','review')"+
                " UNION ALL SELECT "+fields+",1 AS invoice FROM fleet_cloud_invoice_delivery WHERE status IN ('pending','review')";
    }

    private FleetCloudDelivery() { }

    static final class Entry {
        final JSONObject mutation;
        final boolean invoice,review;
        Entry(JSONObject mutation,boolean invoice,boolean review) {
            this.mutation=mutation;
            this.invoice=invoice;
            this.review=review;
        }
    }

    static List<Entry> pending(SQLiteDatabase db)throws Exception {
        List<Entry> entries=new ArrayList<>();
        Cursor rows=db.rawQuery(open("cursor,mutation,status")+" ORDER BY cursor LIMIT 12",null);
        try {
            while (rows.moveToNext()) entries.add(new Entry(new JSONObject(rows.getString(1)),rows.getInt(3)==1,"review".equals(rows.getString(2))));
        } finally { rows.close(); }
        return entries;
    }

    static JSONObject status(SQLiteDatabase db,long cursor)throws Exception {
        int pending=0,review=0,pendingInvoices=0;
        long firstPending=Long.MAX_VALUE,firstReview=Long.MAX_VALUE;
        Cursor rows=db.rawQuery("SELECT status,invoice,count(*),min(cursor) FROM ("+open("cursor,status")+") GROUP BY status,invoice",null);
        try {
            while (rows.moveToNext()) {
                int count=rows.getInt(2);
                long first=rows.getLong(3);
                if ("review".equals(rows.getString(0))) {
                    review+=count;
                    firstReview=Math.min(firstReview,first);
                } else {
                    pending+=count;
                    firstPending=Math.min(firstPending,first);
                    if (rows.getInt(1)==1) pendingInvoices=count;
                }
            }
        } finally { rows.close(); }
        JSONObject result=new JSONObject().put("cursor",cursor).put("pending",pending).put("review",review)
                .put("pendingInvoices",pendingInvoices).put("canContinue",firstPending<firstReview);
        long first=Math.min(firstPending,firstReview);
        if (first==Long.MAX_VALUE) return result.put("appliedCursor",cursor);
        // A numeric cursor gap is possible. Report only an actual journal point
        // whose preceding deliveries completed, never a manufactured cursor.
        Cursor prefix=db.rawQuery("SELECT max(cursor) FROM ("+
                "SELECT max(cursor) AS cursor FROM fleet_cloud_workspace_delivery WHERE status='applied' AND cursor<?"+
                " UNION ALL SELECT max(cursor) AS cursor FROM fleet_cloud_invoice_delivery WHERE status='applied' AND cursor<?)",
                new String[]{Long.toString(first),Long.toString(first)});
        try {
            if (prefix.moveToFirst()&&!prefix.isNull(0)) result.put("appliedCursor",prefix.getLong(0));
        } finally { prefix.close(); }
        return result;
    }
}
