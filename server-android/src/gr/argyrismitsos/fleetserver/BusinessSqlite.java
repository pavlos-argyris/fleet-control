package gr.argyrismitsos.fleetserver;

import android.database.Cursor;
import android.database.sqlite.*;
import org.json.*;
import java.io.*;
import java.util.*;

/** D1-shaped operations on actual Android SQLite. SQL comes only from bundled handlers. */
public final class BusinessSqlite {
    private static final Map<String,long[]> timings=new TreeMap<String,long[]>();
    private static final Set<String> stages=new HashSet<String>(Arrays.asList("sql.query","sql.raw","sql.run","sql.batch","sql.exec","sql.request.begin","sql.request.end","queue.wait","business.request","export.pdf","export.xlsx","files.materialize","api.probe"));
    static void recordTiming(String stage,long nanos){if(!stages.contains(stage))return;nanos=Math.max(0,nanos);synchronized(timings){long[] t=timings.get(stage);if(t==null){t=new long[4];timings.put(stage,t);}t[0]++;t[1]+=nanos;t[2]=Math.max(t[2],nanos);if(nanos>=100000000)t[3]++;}}
    static JSONObject profile()throws Exception{JSONObject result=new JSONObject();synchronized(timings){for(Map.Entry<String,long[]> e:timings.entrySet()){long[] t=e.getValue();result.put(e.getKey(),new JSONObject().put("count",t[0]).put("totalMs",t[1]/1000000.0).put("maxMs",t[2]/1000000.0).put("meanMs",t[0]==0?0:t[1]/1000000.0/t[0]).put("over100ms",t[3]));}}return result;}
    private final SQLiteDatabase db;
    private boolean requestTransaction;
    public BusinessSqlite(SQLiteDatabase db){this.db=db;}
    private static Object[] values(JSONArray input)throws Exception {
        Object[] result=new Object[input==null?0:input.length()];
        for(int i=0;i<result.length;i++){Object value=input.get(i);if(value==JSONObject.NULL)value=null;if(value instanceof Boolean)value=((Boolean)value)?1L:0L;if(value!=null&&!(value instanceof String)&&!(value instanceof Number))throw new IllegalArgumentException("Invalid SQL parameter");result[i]=value;}
        return result;
    }
    private Cursor query(final String sql,final Object[] args){
        return db.rawQueryWithFactory(new SQLiteDatabase.CursorFactory(){public Cursor newCursor(SQLiteDatabase database,SQLiteCursorDriver driver,String table,SQLiteQuery statement){
            for(int i=0;i<args.length;i++){Object value=args[i];if(value==null)statement.bindNull(i+1);else if(value instanceof Float||value instanceof Double)statement.bindDouble(i+1,((Number)value).doubleValue());else if(value instanceof Number)statement.bindLong(i+1,((Number)value).longValue());else statement.bindString(i+1,(String)value);}
            return new SQLiteCursor(driver,table,statement);
        }},sql,null,null);
    }
    private static Object cell(Cursor cursor,int column)throws Exception {
        switch(cursor.getType(column)){
            case Cursor.FIELD_TYPE_NULL:return JSONObject.NULL;
            case Cursor.FIELD_TYPE_INTEGER:return cursor.getLong(column);
            case Cursor.FIELD_TYPE_FLOAT:return cursor.getDouble(column);
            case Cursor.FIELD_TYPE_BLOB:return new JSONArray(cursor.getBlob(column));
            default:return cursor.getString(column);
        }
    }
    private JSONArray rows(String sql,Object[] args,boolean first,boolean raw)throws Exception {
        Cursor cursor=query(sql,args);String[] columns=cursor.getColumnNames();JSONArray rows=new JSONArray();
        try{
            while(cursor.moveToNext()){
                if(rows.length()>=50000)throw new IOException("Η προβολή είναι πολύ μεγάλη. Επίλεξε μικρότερο διάστημα.");
                if(raw){JSONArray row=new JSONArray();for(int i=0;i<columns.length;i++)row.put(cell(cursor,i));rows.put(row);}
                else {JSONObject row=new JSONObject();for(int i=0;i<columns.length;i++)row.put(columns[i],cell(cursor,i));rows.put(row);}
                if(first)break;
            }
            return rows;
        }catch(SQLiteException error){
            // CursorWindow cannot carry a large historical cell. Re-read the same
            // snapshot into a private indexed result and retrieve bounded slices.
            if(!String.valueOf(error.getMessage()).matches("(?is).*(CursorWindow|Row too big|too big to fit).*"))throw error;
            cursor.close();cursor=null;return largeRows(sql,args,columns,first,raw);
        }finally{if(cursor!=null)cursor.close();}
    }
    private Object scalar(String sql,Object[] args)throws Exception {Cursor c=query(sql,args);try{return c.moveToFirst()?cell(c,0):JSONObject.NULL;}finally{c.close();}}
    private JSONArray largeRows(String sql,Object[] args,String[] columns,boolean first,boolean raw)throws Exception {
        boolean owned=!db.inTransaction();if(owned)db.beginTransaction();String table="__fleet_query_"+UUID.randomUUID().toString().replace("-","");
        try{
            StringBuilder fields=new StringBuilder(),names=new StringBuilder();for(int i=0;i<columns.length;i++){fields.append(",c").append(i);if(i>0)names.append(',');names.append('c').append(i);}
            db.execSQL("CREATE TEMP TABLE "+table+"(__ordinal INTEGER PRIMARY KEY"+fields+")");
            db.execSQL("INSERT INTO "+table+"("+names+") "+sql.replaceFirst(";\\s*$",""),args);
            int count=((Number)scalar("SELECT COUNT(*) FROM "+table,new Object[0])).intValue();if(count>50000)throw new IOException("Η προβολή είναι πολύ μεγάλη. Επίλεξε μικρότερο διάστημα.");if(first)count=Math.min(1,count);
            JSONArray result=new JSONArray();
            for(int row=1;row<=count;row++){
                JSONObject object=new JSONObject();JSONArray array=new JSONArray();
                for(int column=0;column<columns.length;column++){
                    String field="c"+column;String type=String.valueOf(scalar("SELECT typeof("+field+") FROM "+table+" WHERE __ordinal=?",new Object[]{row}));Object value;
                    if(type.equals("null"))value=JSONObject.NULL;
                    else if(type.equals("integer")||type.equals("real"))value=scalar("SELECT "+field+" FROM "+table+" WHERE __ordinal=?",new Object[]{row});
                    else {
                        long length=((Number)scalar("SELECT length(CAST("+field+" AS BLOB)) FROM "+table+" WHERE __ordinal=?",new Object[]{row})).longValue();if(length>50L*1024*1024)throw new IOException("Η εγγραφή υπερβαίνει το επιτρεπόμενο μέγεθος.");
                        ByteArrayOutputStream bytes=new ByteArrayOutputStream();
                        for(long start=0;start<length;start+=32768){String hex=String.valueOf(scalar("SELECT hex(substr(CAST("+field+" AS BLOB),?,32768)) FROM "+table+" WHERE __ordinal=?",new Object[]{start+1,row}));bytes.write(BusinessPrimitives.unhex(hex));}
                        value=type.equals("blob")?new JSONArray(bytes.toByteArray()):new String(bytes.toByteArray(),"UTF-8");
                    }
                    if(raw)array.put(value);else object.put(columns[column],value);
                }
                result.put(raw?array:object);
            }
            db.execSQL("DROP TABLE "+table);if(owned)db.setTransactionSuccessful();return result;
        }finally{try{db.execSQL("DROP TABLE IF EXISTS "+table);}finally{if(owned)db.endTransaction();}}
    }
    private JSONObject run(String sql,Object[] args)throws Exception {
        db.execSQL(sql,args);JSONArray rows=rows("SELECT changes() changes,last_insert_rowid() last_row_id",new Object[0],true,false);
        return new JSONObject().put("success",true).put("results",new JSONArray()).put("meta",rows.getJSONObject(0));
    }
    /** D1 exec entries are newline-separated. Android cannot step an empty
     * sqlite3_stmt, unlike Python's comment-only execute() no-op. Preserve SQL
     * verbatim, including quoted comment markers and complete trigger bodies. */
    private static boolean hasStatement(String sql){
        for(int i=0;i<sql.length();){
            char c=sql.charAt(i);
            if(Character.isWhitespace(c)||c==';'){i++;continue;}
            if(c=='-'&&i+1<sql.length()&&sql.charAt(i+1)=='-')return false;
            if(c=='/'&&i+1<sql.length()&&sql.charAt(i+1)=='*'){
                int end=sql.indexOf("*/",i+2);if(end<0)return false;i=end+2;continue;
            }
            return true;
        }
        return false;
    }
    public synchronized JSONObject call(String command,JSONObject value)throws Exception {
        long started=System.nanoTime();try{return execute(command,value);}finally{recordTiming(command,System.nanoTime()-started);}
    }
    private JSONObject execute(String command,JSONObject value)throws Exception {
        long started=System.nanoTime();String sql=value.optString("sql");Object[] args=values(value.optJSONArray("params"));
        if(command.equals("sql.request.begin")){
            if(requestTransaction||db.inTransaction())throw new IOException("Η υπηρεσία εξυπηρετεί ήδη άλλη συναλλαγή.");
            db.beginTransaction();requestTransaction=true;return new JSONObject();
        }
        if(command.equals("sql.request.end")){
            if(!requestTransaction)throw new IOException("Δεν υπάρχει ενεργή συναλλαγή.");
            try{if(value.optBoolean("commit"))db.setTransactionSuccessful();}finally{try{db.endTransaction();}finally{requestTransaction=false;}}
            return new JSONObject();
        }
        if(command.equals("sql.query"))return new JSONObject().put("success",true).put("results",rows(sql,args,value.optBoolean("first"),false));
        if(command.equals("sql.raw"))return new JSONObject().put("rows",rows(sql,args,false,true));
        if(command.equals("sql.run"))return run(sql,args);
        if(command.equals("sql.batch")||command.equals("sql.exec")){
            boolean owned=!db.inTransaction();String savepoint="fleet_batch_"+UUID.randomUUID().toString().replace("-","");if(owned)db.beginTransaction();else db.execSQL("SAVEPOINT "+savepoint);
            boolean complete=false;
            try{
                JSONArray results=new JSONArray();int count=0;
                if(command.equals("sql.exec")){for(String line:sql.split("\\r?\\n")){line=line.trim();if(hasStatement(line)){db.execSQL(line);count++;}}}
                else {JSONArray queries=value.getJSONArray("queries");for(int i=0;i<queries.length();i++){JSONObject q=queries.getJSONObject(i);String statement=q.getString("sql");Object[] params=values(q.optJSONArray("params"));if(statement.trim().matches("(?is)^(SELECT|PRAGMA|EXPLAIN)\\b.*"))results.put(new JSONObject().put("success",true).put("results",rows(statement,params,false,false)));else results.put(run(statement,params));count++;}}
                if(owned)db.setTransactionSuccessful();else db.execSQL("RELEASE SAVEPOINT "+savepoint);complete=true;return new JSONObject().put("results",results).put("count",count).put("duration",(System.nanoTime()-started)/1000000.0);
            }finally{if(owned)db.endTransaction();else if(!complete){db.execSQL("ROLLBACK TO SAVEPOINT "+savepoint);db.execSQL("RELEASE SAVEPOINT "+savepoint);}}
        }
        return null;
    }
}
