package gr.argyrismitsos.fleetdirect;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.os.Build;
import org.json.*;
import java.io.*;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.BooleanSupplier;
import gr.argyrismitsos.fleetserver.BackendMode;

/** Adapts the existing native Server controls to the independent authority. */
public final class DirectHost {
    private static final AtomicBoolean resumed=new AtomicBoolean();
    private static boolean started;
    private DirectHost(){}
    static void initialize(Context c){
        try{
            startup(c);
            if(!NativeColdRuntime.blocked(c)&&IndependentConfig.read(c).has("backupSha256"))IndependentRuntime.get(c);
        }catch(Exception error){c.getSharedPreferences(BackupManager.PREFS,0).edit().putBoolean("native_recovery_blocked",true).commit();c.getSharedPreferences("independent_ui",0).edit().putString("blocked","Η προετοιμασία Direct χρειάζεται έλεγχο πριν ανοίξει η βάση.").commit();}
    }
    static synchronized void startup(Context c)throws Exception{
        if(started){if(NativeColdRuntime.blocked(c))throw new IOException("Επανεκκίνησε για την έτοιμη ανάκτηση Direct.");return;}
        IndependentSqlite.initialize(c);JSONObject state=NativeColdRuntime.core(c).state();
        boolean direct=!state.optString("id").isEmpty()&&state.optString("id").equals(NativeColdRuntime.pending(c).optString("id"));
        if(direct){NativeColdRuntime.prepareStartup(c);if(c.getSharedPreferences(BackupManager.PREFS,0).getBoolean("native_recovery_startup_pending",false))NativeColdRuntime.applyIfPending(c);}
        else IndependentRestore.startup(c);
        if(NativeColdRuntime.blocked(c))throw new IOException("Η ανάκτηση Direct χρειάζεται συνέχεια πριν ανοίξει η βάση.");
        c.getSharedPreferences("independent_ui",0).edit().remove("blocked").commit();
        started=true;
    }
    static boolean paused(Context c){return NativeRecoveryController.replacing()||NativeColdRuntime.blocked(c)||c.getSharedPreferences(BackupManager.PREFS,0).getBoolean("native_recovery_pending",false)||c.getSharedPreferences(BackupManager.PREFS,0).getBoolean("ota_quiescing",false);}
    static JSONObject primary(Context c)throws Exception{
        JSONObject config=IndependentConfig.read(c);
        return new JSONObject().put("phase",c.getSharedPreferences(BackupManager.PREFS,0).getBoolean("native_recovery_pending",false)?"recovering":BackendMode.approved(c)?"active":"preparing").put("realm",BackendMode.DIRECT).put("ready",config.has("backupSha256")&&BackendMode.approved(c)).put("available",IndependentService.listenerOnline()).put("direct",true);
    }
    static void confirmReadiness(Context c,IndependentRuntime runtime)throws Exception{
        if(!gr.argyrismitsos.fleetupdates.BackendPolicy.DIRECT_ONLY||BackendMode.approved(c))return;
        JSONObject config=IndependentConfig.read(c);
        if(paused(c)||!config.has("backupSha256")||!config.getJSONObject("restoreProof").optBoolean("restoreVerified")||!IndependentTls.valid(c,config.optString("hostname"))||!IndependentService.listenerOnline()||!runtime.switchReadiness().optBoolean("ready"))throw new IOException("Ολοκλήρωσε την ασφαλή προετοιμασία και τον εξωτερικό έλεγχο HTTPS.");
        BackendMode.select(c,"direct",BackendMode.read(c).getLong("revision"),true,"");
    }
    static JSONObject access(Context c)throws Exception{return new JSONObject().put("enabled",true).put("paired",true).put("direct",true).put("realm",BackendMode.DIRECT).put("online",IndependentService.listenerOnline()).put("message","Σύνδεση στο fleet-control.duckdns.org με όνομα χρήστη και κωδικό.");}
    static void cloudOnly()throws IOException{throw new IOException("Η μεταφορά Cloudflare είναι διαθέσιμη στη λειτουργία Cloudflare. Ο διακόπτης διατηρεί ανεξάρτητα τα δεδομένα των δύο λειτουργιών.");}
    static JSONObject prepareBackup(Context c,FleetDataStore store,File directory,String id,BackupEnvelope envelope,NativeBackupBuilder.Progress progress)throws Exception{
        JSONObject config=IndependentConfig.read(c);
        JSONObject recovery=new JSONObject().put("schemaVersion",1).put("realm",IndependentConfig.realm(config)).put("authPepper",config.getString("authPepper")).put("recoveryToken",config.getString("recoveryToken")).put("ownerId",config.getString("ownerId")).put("sourceGeneration",config.getString("generation")).put("sourceFingerprint",BusinessRuntime.sha256(config.getString("instanceId").getBytes("UTF-8")));
        JSONObject settings=BackupManager.settingsPayload(c).put("workerUrl",IndependentConfig.realm(config)).put("sourceScopeRealm",config.getString("sourceScopeRealm"));
        JSONObject job=NativeBackupBuilder.prepare(c,store.getReadableDatabase(),directory,id,settings,recovery,envelope,true,progress);
        JSONObject proof=job.getJSONObject("nativeProof");if(!proof.optBoolean("restoreVerified")||!proof.optBoolean("documentsVerified"))throw new IOException("Δεν επαληθεύτηκε το πλήρες αντίγραφο Direct.");
        proof.put("checkedAt",new java.text.SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSSXXX",java.util.Locale.US).format(new java.util.Date())).put("fileName","Τοπικό πλήρες αντίγραφο Direct").put("protectionKeyId",envelope.keyId());
        if(!c.getSharedPreferences(BackupManager.PREFS,0).edit().putString(BackupManager.KEY_RESTORE_TEST,proof.toString()).commit())throw new IOException("Δεν καταγράφηκε η επαλήθευση του αντιγράφου.");
        return job;
    }
    static void wakeFleet(Context context,int reason) {
        if (BackendMode.direct(context)&&BackendMode.approved(context)&&!paused(context)) FleetCloudSetup.schedule(context,reason);
    }

    static ConnectivityManager.NetworkCallback watchFleetNetwork(Context context,ConnectivityManager connectivity,BooleanSupplier ready) {
        if (connectivity==null||Build.VERSION.SDK_INT<23) return null;
        ConnectivityManager.NetworkCallback callback=new ConnectivityManager.NetworkCallback() {
            private Network validated;
            @Override public void onCapabilitiesChanged(Network network,NetworkCapabilities capabilities) {
                if (!capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)) {
                    onLost(network);
                    return;
                }
                if (network.equals(validated)||Build.VERSION.SDK_INT==23&&!network.equals(connectivity.getActiveNetwork())) return;
                validated=network;
                if (ready.getAsBoolean()) wakeFleet(context,FleetCloudWakeup.RECONNECT);
            }
            @Override public void onLost(Network network) {
                if (network.equals(validated)) validated=null;
            }
        };
        try {
            if (Build.VERSION.SDK_INT>=24) {
                ConnectivityManager.class.getMethod("registerDefaultNetworkCallback",ConnectivityManager.NetworkCallback.class)
                        .invoke(connectivity,callback);
            } else {
                connectivity.registerNetworkCallback(new NetworkRequest.Builder()
                        .addCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET).build(),callback);
            }
        } catch (Exception unavailable) { return null; }
        return callback;
    }

    static void maintenance(Context c)throws Exception{
        if(NativeColdRuntime.blocked(c)||NativeRecoveryController.replacing()||c.getSharedPreferences(BackupManager.PREFS,0).getBoolean("native_recovery_pending",false))return;
        FleetCloudSetup.schedule(c);
        if(resumed.compareAndSet(false,true))OtaManager.resumeAfterRestart(c);
        OtaManager.check(c,false);
        try(FleetDataStore store=new FleetDataStore(c)){
            if(!paused(c))BackupManager.maybeAutomatic(c,store);
            OtaManager.maybeApply(c,store);
        }
    }
}
