package gr.argyrismitsos.fleetserver;

import android.content.Context;
import gr.argyrismitsos.fleetupdates.BackendPolicy;
import org.json.JSONObject;
import java.io.*;
import java.nio.channels.*;
import java.util.concurrent.locks.ReentrantReadWriteLock;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.locks.ReentrantLock;

/** Local control plane. The file lock fences both processes, including commits in flight. */
public final class BackendMode {
    public static final String CLOUD="https://fleet-control.pavlosargyris.workers.dev", DIRECT="https://fleet-control.duckdns.org";
    public static final String CONTROL_AUTHORITY="gr.argyrismitsos.fleetserver.direct-control";
    public static final String DIRECT_PREFERENCES_PREFIX="fleet_direct_";
    private static final ReentrantReadWriteLock gate=new ReentrantReadWriteLock(true);
    private static final ReentrantLock readerGate = new ReentrantLock();
    private static int readers;private static RandomAccessFile readerFile;private static FileLock readerLock;
    private static volatile Context application;
    private BackendMode(){}
    public static void initialize(Context c){application=c.getApplicationContext();}
    private static File file(Context c,String name){File directory=new File(c.getApplicationInfo().dataDir,"files");if(!directory.isDirectory()&&!directory.mkdirs())throw new IllegalStateException("Private mode storage unavailable");return new File(directory,"backend-mode"+name);}
    private static JSONObject stored(Context c)throws Exception{
        File file=file(c,".json");if(!file.exists())return new JSONObject().put("schema",1).put("revision",0).put("selectedMode","cloudflare").put("activeMode","cloudflare").put("cloudUrl",CLOUD).put("directUrl",DIRECT).put("updatedAt",0);
        try(InputStream in=new FileInputStream(file);ByteArrayOutputStream out=new ByteArrayOutputStream()){byte[] b=new byte[1024];int n;while((n=in.read(b))!=-1){if(out.size()+n>8192)throw new IOException("Invalid mode record");out.write(b,0,n);}JSONObject state=new JSONObject(new String(out.toByteArray(),"UTF-8"));
            if(state.getInt("schema")!=1||state.getLong("revision")<0||!valid(state.getString("activeMode"))||!valid(state.getString("selectedMode"))||!CLOUD.equals(state.getString("cloudUrl"))||!DIRECT.equals(state.getString("directUrl")))throw new IOException("Invalid mode record");return state;}
    }
    private static boolean approved(JSONObject state){return "direct".equals(state.optString("activeMode"))&&!state.optBoolean("pending")&&state.optBoolean("directApproved",true);}
    public static boolean approved(Context c){try{return approved(stored(c));}catch(Exception invalid){return false;}}
    public static JSONObject read(Context c)throws Exception{
        JSONObject state=stored(c);
        if(BackendPolicy.DIRECT_ONLY){boolean ready=approved(state);state.put("selectedMode","direct").put("activeMode","direct").put("directOnly",true).put("directApproved",ready).put("pending",!ready).put("reason",ready?"":"Ολοκλήρωσε backup, HTTPS και έλεγχο σύνδεσης από 4G/5G.");}
        else state.put("directOnly",false);
        return state;
    }
    private static boolean valid(String mode){return "cloudflare".equals(mode)||"direct".equals(mode);}
    public static boolean direct(Context c){try{return "direct".equals(read(c).getString("activeMode"));}catch(Exception invalid){return true;/* Never resume cloud work on corrupt state. */}}
    public static final class Guard implements AutoCloseable {
        private boolean closed;private final boolean write;private RandomAccessFile file;private FileLock lock;
        private Guard(Context c,boolean write)throws Exception{this(c,write,0);}

        private Guard(Context c, boolean write, long timeoutMs) throws Exception {
            this.write = write;
            if (write) {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(45);
                if (!gate.writeLock().tryLock(45, TimeUnit.SECONDS)) throw new IOException("Οι εργασίες δεν ολοκληρώθηκαν. Η προηγούμενη επιλογή διατηρήθηκε.");
                try {
                    file = new RandomAccessFile(BackendMode.file(c, ".lock"), "rw");
                    while (lock == null) {
                        lock = file.getChannel().tryLock();
                        if (lock != null) break;
                        if (System.nanoTime() > deadline) throw new IOException("Οι εργασίες του Server συνεχίζονται. Επανάλαβε την επιλογή σε λίγο.");
                        Thread.sleep(25);
                    }
                } catch (Exception failure) {
                    try { if (file != null) file.close(); } finally { gate.writeLock().unlock(); }
                    throw failure;
                }
                return;
            }

            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
            if (timeoutMs == 0) gate.readLock().lock();
            else if (!gate.readLock().tryLock(timeoutMs, TimeUnit.MILLISECONDS)) throw new TimeoutException();
            try {
                if (timeoutMs == 0) readerGate.lock();
                else if (!readerGate.tryLock(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS)) throw new TimeoutException();
                try {
                    if (readers == 0) {
                        RandomAccessFile source = new RandomAccessFile(BackendMode.file(c, ".lock"), "rw");
                        try {
                            if (timeoutMs == 0) readerLock = source.getChannel().lock(0, Long.MAX_VALUE, true);
                            else {
                                while (readerLock == null) {
                                    long remaining = deadline - System.nanoTime();
                                    if (remaining <= 0) throw new TimeoutException();
                                    readerLock = source.getChannel().tryLock(0, Long.MAX_VALUE, true);
                                    if (readerLock == null) TimeUnit.NANOSECONDS.sleep(Math.min(remaining, 25000000L));
                                }
                            }
                            readerFile = source;
                        } catch (Exception failure) {
                            source.close();
                            throw failure;
                        }
                    }
                    readers++;
                } finally {
                    readerGate.unlock();
                }
            } catch (Exception failure) {
                gate.readLock().unlock();
                throw failure;
            }
        }

        public void close() throws IOException {
            if (closed) return;
            closed = true;
            if (write) {
                try { lock.release(); } finally { try { file.close(); } finally { gate.writeLock().unlock(); } }
                return;
            }
            readerGate.lock();
            try {
                if (--readers == 0) {
                    try { readerLock.release(); }
                    finally {
                        try { readerFile.close(); } finally { readerLock = null; readerFile = null; }
                    }
                }
            } finally {
                readerGate.unlock();
                gate.readLock().unlock();
            }
        }
    }
    public static Guard guard(Context c)throws Exception{return new Guard(c,false);}
    public static Guard guard(Context c,long timeoutMs)throws Exception{
        if (timeoutMs <= 0) throw new IllegalArgumentException("Positive fence timeout required");
        return new Guard(c,false,timeoutMs);
    }
    public static Guard cloudRequest()throws Exception{Context c=application;if(c==null)return null;Guard result=guard(c);try{if(direct(c))throw new IOException("Επιλεγμένος Direct Server. Η παλιά cloud ενέργεια δεν στάλθηκε.");return result;}catch(Exception e){result.close();throw e;}}
    public static JSONObject select(Context c,String mode,long expected,boolean ready,String reason)throws Exception{
        if(!valid(mode))throw new IOException("Μη έγκυρη λειτουργία.");
        if(BackendPolicy.DIRECT_ONLY&&!mode.equals("direct"))throw new IOException("Η επιλογή Cloudflare είναι προσωρινά ανενεργή. Χρησιμοποίησε τον Direct Server.");
        try(Guard ignored=new Guard(c,true)){JSONObject state=read(c);if(state.getLong("revision")!=expected)throw new IOException("Η επιλογή άλλαξε. Ανανέωσε την κατάσταση.");
            String active=mode.equals("direct")&&!ready?state.getString("activeMode"):mode;
            state.put("selectedMode",mode).put("activeMode",active).put("pending",!active.equals(mode)).put("reason",reason).put("revision",expected+1).put("updatedAt",System.currentTimeMillis());
            if(BackendPolicy.DIRECT_ONLY)state.put("directApproved",ready).put("pending",!ready);
            File target=file(c,".json"),temporary=file(c,".new");try(FileOutputStream out=new FileOutputStream(temporary)){out.write(state.toString().getBytes("UTF-8"));out.getFD().sync();}if(!temporary.renameTo(target))throw new IOException("Η επιλογή δεν αποθηκεύτηκε.");
            java.io.FileDescriptor fd=android.system.Os.open(target.getParent(),android.system.OsConstants.O_RDONLY,0);try{android.system.Os.fsync(fd);}finally{android.system.Os.close(fd);}return state;
        }
    }
}
