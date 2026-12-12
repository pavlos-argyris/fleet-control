package gr.argyrismitsos.fleetdirect;

import android.content.Context;
import android.net.Uri;
import android.util.Base64;
import gr.argyrismitsos.fleetserver.SealedLocalState;
import org.json.JSONObject;

import javax.net.ssl.HttpsURLConnection;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.ByteArrayInputStream;
import java.io.OutputStream;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.net.SocketTimeoutException;

final class FleetCloudSetup {
    private static final String STORE = "direct.fleet-initial-transfer.device.v1";
    private static final String KEY = "fleet.direct.initial-transfer.device.v1";
    private static final String BASE = "https://fleet-control-fleet.pavlosargyris.workers.dev";
    private static final String MODE = "initial-transfer";
    private static final String SETUP = "/fleet-cloud/setup";
    private static final String STATE = "/api/fleet-sync/v1/state";
    private static final String INVOICE_HANDOFF = "/api/fleet-sync/v1/invoice-handoff";
    private static final String FLEET_OWNERSHIP = "/api/fleet-sync/v1/ownership";
    private static final String DELTA = "/api/fleet-sync/v1/delta?cursor=";
    private static final String DOCUMENT = "/api/fleet-sync/v1/invoice-document?sha256=";
    private static final int DEFAULT_MINUTES = 15;
    private static final int RESPONSE_LIMIT = 4096;
    private static final SecureRandom random = new SecureRandom();
    private static final ExecutorService worker = Executors.newSingleThreadExecutor(command -> new Thread(command,"fleet-cloud-approval"));
    private static final FleetCloudWakeup wakeups = new FleetCloudWakeup(worker);

    private FleetCloudSetup() { }

    private static JSONObject stored(Context context) throws Exception {
        if (!ScopedContext.owns(context)) throw new SecurityException("Private Fleet setup");
        return SealedLocalState.read(context, STORE, KEY);
    }

    static synchronized JSONObject configure(Context context, String action, int minutes) throws Exception {
        // DirectControlProvider has checked the active local owner session.
        JSONObject state = stored(context);
        if ("interval".equals(action)) {
            if (minutes != 5 && minutes != 15 && minutes != 30 && minutes != 60 && minutes != 1440) {
                throw new IOException("Η συχνότητα Fleet δεν αναγνωρίστηκε.");
            }
            if (minutes<state.optInt("minutes",DEFAULT_MINUTES)&&!state.optString("replayFailure").endsWith(":capacity")) {
                state.put("nextReplayAt",Math.min(state.optLong("nextReplayAt"),System.currentTimeMillis()+minutes*60000L));
            }
            state.put("minutes",minutes);
            SealedLocalState.write(context, STORE, KEY, state);
            schedule(context);
            return status(state);
        }
        if ("settings".equals(action)) {
            if (!deploymentInfo().optBoolean("enrollmentAvailable")) {
                throw new IOException("Η ρύθμιση PIN θα είναι διαθέσιμη όταν εγκριθεί η πρόσβαση Fleet στο Cloudflare.");
            }
            JSONObject result = status(state);
            result.put("setupUrl", BASE + SETUP);
            return result;
        }
        if ("approve".equals(action) || "rotate".equals(action)) {
            JSONObject active = state.optJSONObject("active");
            JSONObject candidate = state.optJSONObject("candidate");
            if ("rotate".equals(action) && active == null) throw new IOException("Εκκρεμεί η πρώτη έγκριση του Server.");
            if ("rotate".equals(action)&&isStaged(state)) {
                IndependentRuntime direct=IndependentRuntime.get(context);
                if (direct.fleetInvoiceFenceActive()||direct.fleetWorkspaceFenceActive()) {
                    throw new IOException("Η έγκριση του Server δεσμεύεται από την ενεργή παράδοση Fleet.");
                }
            }
            if ("approve".equals(action) && active != null && candidate == null) throw new IOException("Ο Server είναι ήδη εγκεκριμένος.");
            if (candidate == null) {
                candidate = new JSONObject().put("id", token(24)).put("secret", token(32));
                if (active != null) candidate.put("replaces", active.getString("id"));
                state.put("candidate", candidate);
                if (!state.has("journalId")) state.put("journalId", UUID.randomUUID().toString().replace("-", ""));
                state.put("connection","awaiting_approval");
                SealedLocalState.write(context, STORE, KEY, state);
            }
            schedule(context);
            String digest = digest(candidate.getString("secret"));
            if (active == null || !deploymentInfo().optBoolean("enrollmentAvailable")) {
                String approval = candidate.getString("id") + ":" + digest;
                if (candidate.has("replaces")) approval += ":" + candidate.getString("replaces");
                boolean ready=state.has("backupSha256")&&state.optString("backupGeneration")
                        .equals(IndependentConfig.read(context).optString("generation"));
                return ready?status(state).put("deviceApproval", approval):status(state);
            }
            Uri.Builder fragment = new Uri.Builder().appendQueryParameter("device", candidate.getString("id"))
                    .appendQueryParameter("proof", digest);
            if (candidate.has("replaces")) fragment.appendQueryParameter("replace", candidate.getString("replaces"));
            return status(state).put("setupUrl", BASE + SETUP + "#" + fragment.build().getEncodedQuery())
                    .put("approvalCode", digest.substring(0, 8).toUpperCase(Locale.ROOT));
        }
        if ("replay".equals(action)) {
            if (!isStaged(state)) throw new IOException("Εκκρεμεί η αρχική μεταφορά Fleet.");
            schedule(context,FleetCloudWakeup.MANUAL);
            return status(state);
        }
        if (!"status".equals(action)) throw new IOException("Η ενέργεια Fleet δεν αναγνωρίστηκε.");
        schedule(context);
        return status(state);
    }

    static void schedule(Context context) { schedule(context,FleetCloudWakeup.PERIODIC); }

    static void schedule(Context context,int reason) {
        wakeups.schedule(reason,trigger -> {
            if (DirectHost.paused(context)) return;
            prepareBaselineIfDue(context);
            JSONObject remote=refreshIfDue(context,trigger);
            stageBaselineIfDue(context);
            replayIfDue(context,trigger,remote);
        });
    }

    private static synchronized JSONObject refreshIfDue(Context context,int reason) {
        try {
            JSONObject state = stored(context);
            long now = System.currentTimeMillis();
            if (state.optLong("nextCloudContactAt")>now) return null;
            return refresh(context,state,reason!=FleetCloudWakeup.PERIODIC);
        } catch (Exception unavailable) {
            // Old installations and locked/offline devices keep serving Direct.
            return null;
        }
    }

    private static void prepareBaselineIfDue(Context context) {
        String checkpoint = null;
        try {
            JSONObject baseline = reserveBaseline(context);
            if (baseline == null) return;
            checkpoint = baseline.getString("job");
            IndependentRuntime.get(context).armFleetCloudSource(baseline.getString("journalId"),baseline.getString("generation"));
            try (FleetDataStore store = new FleetDataStore(context)) {
                JSONObject proof = BackupJobs.fleetMigrationBaseline(context, store, checkpoint);
                completeBaseline(context, checkpoint, proof, false);
            }
        } catch (Exception failure) {
            if (checkpoint != null) try { completeBaseline(context, checkpoint, null, true); }
            catch (Exception unavailable) { }
        }
    }

    private static synchronized JSONObject reserveBaseline(Context context) throws Exception {
        JSONObject state=stored(context);
        long now=System.currentTimeMillis();
        String journalId=state.optString("journalId");
        if (journalId.isEmpty() || (!state.has("candidate")&&!state.has("active")) ||
                DirectHost.paused(context) || !DirectHost.primary(context).optBoolean("ready")) return null;
        String generation=IndependentConfig.read(context).optString("generation");
        if (generation.isEmpty()) return null;
        JSONObject fleetAuthority=state.optJSONObject("fleetAuthority");
        if (fleetAuthority!=null&&"cloud".equals(fleetAuthority.optString("phase"))&&
                !generation.equals(state.optString("sourceGeneration"))) return null;
        String key=journalId+":"+generation;
        String checkpoint=UUID.nameUUIDFromBytes(("fleet-cloud-baseline:"+key).getBytes(StandardCharsets.UTF_8)).toString();
        if (checkpoint.equals(state.optString("backupJob")) &&
                (state.has("backupSha256") || state.optLong("nextBackupAt")>now)) return null;
        if (!checkpoint.equals(state.optString("backupJob"))) {
            state.remove("backupSha256");
            state.remove("backupVerifiedAt");
            state.remove("sourceCursor");
            state.remove("sourceGeneration");
            state.remove("sourceJournal");
            state.remove("sourceDeltaPrepared");
        }
        state.put("backupJob",checkpoint).put("migration","preparing_backup").put("nextBackupAt",now+300000L);
        state.put("backupGeneration",generation);
        SealedLocalState.write(context, STORE, KEY, state);
        return new JSONObject().put("job",checkpoint).put("journalId",journalId).put("generation",generation);
    }

    private static synchronized void completeBaseline(Context context,String checkpoint,JSONObject proof,boolean failed) throws Exception {
        JSONObject state=stored(context);
        if (!checkpoint.equals(state.optString("backupJob"))) return;
        if (proof!=null && checkpoint.equals(proof.optString("id")) && proof.getString("databaseSha256").matches("[a-f0-9]{64}")) {
            state.put("backupSha256",proof.getString("databaseSha256"));
            state.put("migration","backup_verified").put("backupVerifiedAt",proof.getLong("verifiedAt"));
        } else {
            state.put("migration",failed?"backup_verification_failed":"waiting_for_backup_slot");
            state.put("nextBackupAt",System.currentTimeMillis()+(failed?3600000L:60000L));
        }
        SealedLocalState.write(context, STORE, KEY, state);
    }

    private static void stageBaselineIfDue(Context context) {
        JSONObject transfer=null;
        try {
            transfer=reserveTransfer(context);
            if (transfer==null) return;
            JSONObject credential=transfer.getJSONObject("credential");
            String epoch=transfer.getString("epoch"),generation=transfer.getString("generation");
            long sourceCursor=FleetCloudArchive.stage(context,transfer.getString("job"),transfer.getString("source"),generation,
                    epoch,transfer.getString("journalId"),transfer.getBoolean("sourceDeltas"),transport(context,credential,epoch,generation));
            completeTransfer(context,transfer,sourceCursor,true,false);
        } catch (Exception failure) {
            if (transfer!=null) try { completeTransfer(context,transfer,-1,false,failure instanceof CapacityExceeded); }
            catch (Exception unavailable) { }
        }
    }

    private static FleetCloudBaseline.Transport transport(Context context,JSONObject credential,String epoch,String generation) {
        return new FleetCloudBaseline.Transport() {
            private void check() throws Exception {
                if (DirectHost.paused(context)||!generation.equals(IndependentConfig.read(context).optString("generation"))) {
                    throw new java.io.InterruptedIOException();
                }
            }
            @Override public JSONObject send(String path,JSONObject payload) throws Exception {
                check();
                byte[] bytes=payload.toString().getBytes(StandardCharsets.UTF_8);
                return request(path,credential,epoch,"POST","application/json",bytes.length,new ByteArrayInputStream(bytes));
            }
            @Override public JSONObject putFile(String sha,String type,long size,InputStream input) throws Exception {
                check();
                return request("/api/fleet-sync/v1/invoice-file?sha256="+sha,credential,epoch,"PUT",type,size,input);
            }
        };
    }

    private static synchronized JSONObject reserveTransfer(Context context) throws Exception {
        JSONObject state=stored(context);
        long now=System.currentTimeMillis();
        if (state.optInt("baselineVersion")!=1||!state.has("active")||!state.has("backupSha256")||
                !"approved".equals(state.optString("connection"))||state.has("candidate")||DirectHost.paused(context)||
                now-state.optLong("lastContactAt")>(state.optInt("minutes",DEFAULT_MINUTES)+1)*60000L||
                state.optLong("nextTransferAt")>now) return null;
        String job=state.getString("backupJob");
        if (job.equals(state.optString("stagedBackupJob"))) return null;
        String generation=IndependentConfig.read(context).optString("generation");
        if (!generation.equals(state.optString("backupGeneration"))) return null;
        state.put("migration","copying_baseline").put("nextTransferAt",now+60000L);
        SealedLocalState.write(context,STORE,KEY,state);
        return new JSONObject().put("job",job).put("source",state.getString("backupSha256"))
                .put("sourceDeltas",state.optInt("sourceDeltaVersion")==1)
                .put("journalId",state.getString("journalId"))
                .put("generation",generation).put("epoch",state.getString("epoch")).put("credential",state.getJSONObject("active"));
    }

    private static synchronized void completeTransfer(Context context,JSONObject transfer,long sourceCursor,boolean saved,boolean capacity) throws Exception {
        JSONObject state=stored(context);
        String job=transfer.getString("job");
        String generation=transfer.getString("generation");
        if (!job.equals(state.optString("backupJob"))||!transfer.getString("epoch").equals(state.optString("epoch"))||
                !generation.equals(IndependentConfig.read(context).optString("generation"))) return;
        if (saved) {
            state.put("migration","baseline_staged").put("stagedBackupJob",job).put("baselineStagedAt",System.currentTimeMillis())
                    .put("sourceGeneration",generation).put("sourceCursor",sourceCursor)
                    .put("sourceDeltaPrepared",transfer.getBoolean("sourceDeltas"));
            state.remove("transferFailures");
        } else {
            int attempts=Math.min(10,state.optInt("transferFailures")+1);
            state.put("migration",capacity?"baseline_capacity":"baseline_retry").put("transferFailures",attempts)
                    .put("nextTransferAt",System.currentTimeMillis()+(capacity?3600000L:Math.min(3600000L,30000L<<attempts)));
        }
        SealedLocalState.write(context,STORE,KEY,state);
    }

    private static boolean isStaged(JSONObject state) {
        String job=state.optString("backupJob");
        return !job.isEmpty()&&job.equals(state.optString("stagedBackupJob"))&&state.optInt("baselineVersion")==1;
    }

    private static void replayIfDue(Context context,int trigger,JSONObject refreshed) {
        JSONObject replica=null,progress=null;
        final String[] stage={"reserve"};
        try {
            replica=reserveReplay(context,trigger);
            if (replica==null) return;
            String epoch=replica.getString("epoch");
            JSONObject credential=replica.getJSONObject("credential");
            String generation=replica.getString("sourceGeneration");
            String journalId=replica.getString("journalId");
            long sourceCursor=replica.getLong("sourceCursor");
            String source=replica.getString("source");
            IndependentRuntime direct=IndependentRuntime.get(context);
            stage[0]="authority";
            JSONObject remote=refreshed;
            if (remote==null&&(replica.has("fleetAuthority")||replica.has("invoiceHandoff")||
                    direct.fleetInvoiceFenceActive()||direct.fleetWorkspaceFenceActive())) remote=request(STATE,credential);
            if (remote!=null&&(!epoch.equals(remote.optString("epoch"))||!MODE.equals(remote.optString("mode"))))
                throw new IOException("Άλλαξε ο προορισμός Fleet.");
            JSONObject handoff=advanceInvoiceHandoff(direct,remote,replica.getBoolean("sourceDeltas"),credential,epoch,journalId,source,generation,sourceCursor);
            stage[0]="delta";
            progress=FleetCloudReplica.sync(context,epoch,cursor->{
                stage[0]="delta";
                if (DirectHost.paused(context)) throw new java.io.InterruptedIOException();
                return request(DELTA+cursor,credential,epoch,"GET",null,0,null);
            },(sha,size,output)->{
                stage[0]="document";
                if (DirectHost.paused(context)) throw new java.io.InterruptedIOException();
                downloadDocument(credential,epoch,sha,size,output);
            });
            stage[0]="local_replay";
            advanceWorkspace(direct,context,remote,replica,progress,credential,epoch,journalId,source,generation,sourceCursor,stage);
            stage[0]="source_progress";
            JSONObject sourceProof=new JSONObject().put("verified",false);
            if (direct.fleetInvoiceFenceActive()) {
                if (handoff!=null&&("processing".equals(handoff.optString("phase"))||"delivering".equals(handoff.optString("phase")))) {
                    JSONObject owner=handoff;
                    JSONObject delivery=FleetCloudReplica.deliver(context,epoch,(mutation,pdf)->
                            direct.applyFleetInvoice(epoch,generation,owner,mutation,pdf));
                    progress.put("replicaPendingInvoices",delivery.optInt("pending"));
                    handoff.put("applied",delivery.optInt("applied")).put("review",delivery.optInt("review"));
                    if ("delivering".equals(handoff.optString("phase"))&&delivery.optInt("review")==0&&
                            delivery.optInt("pending")==0&&delivery.getLong("cursor")>=handoff.getLong("cursor")&&
                            delivery.optInt("applied")==handoff.getInt("completed")) {
                        JSONObject ack=invoiceHandoff(credential,epoch,handoff,"finish",delivery);
                        direct.releaseFleetInvoices(epoch,journalId,source,generation,sourceCursor,ack);
                        handoff=ack;
                    }
                }
                progress.put("invoiceHandoff",handoff).put("invoiceHandoffHeld",direct.fleetInvoiceFenceActive());
            } else if (sourceCursor>=0) try {
                if (replica.getBoolean("sourceDeltas")) {
                    direct.captureFleetCloudChanges(epoch,journalId,source,generation,sourceCursor);
                    JSONObject receipt=FleetCloudCatchUp.send(context.getNoBackupFilesDir(),epoch,source,sourceCursor,
                            transport(context,credential,epoch,generation));
                    long acknowledged=receipt.getLong("cursor");
                    sourceProof=direct.fleetCloudSourceProgress(journalId,generation,acknowledged).put("acknowledgedCursor",acknowledged);
                    if (receipt.getBoolean("acknowledged")) sourceProof.put("lastAcknowledgedAt",System.currentTimeMillis());
                } else sourceProof=direct.fleetCloudSourceProgress(journalId,generation,sourceCursor);
            } catch (Exception unavailable) {
                sourceProof.put("retry",true);
                if (unavailable instanceof CapacityExceeded) sourceProof.put("capacity",true);
            }
            progress.put("sourceJournal",sourceProof).put("invoiceHandoff",handoff);
            completeReplay(context,epoch,progress,"");
        } catch (Exception failure) {
            String reason=failure instanceof CapacityExceeded||failure instanceof Throttled?"capacity":
                    failure instanceof Rejected?"authorization":failure instanceof SocketTimeoutException?"timeout":"failed";
            if (replica!=null) try { completeReplay(context,replica.getString("epoch"),progress,stage[0]+":"+reason); }
            catch (Exception unavailable) { }
        }
    }

    private static void advanceWorkspace(IndependentRuntime direct,Context context,JSONObject remote,JSONObject replica,JSONObject progress,
            JSONObject credential,String epoch,String journalId,String source,String generation,long initial,String[] stage)throws Exception {
        if (remote==null) return;
        JSONObject authority=remote.optJSONObject("fleetAuthority");
        if (authority==null||authority.optInt("version")!=1) {
            if (direct.fleetWorkspaceFenceActive()) throw new IOException("Δεν επιβεβαιώθηκε η κυριότητα Fleet.");
            return;
        }
        if ("offer".equals(authority.optString("phase"))&&replica.getBoolean("sourceDeltas")&&
                !progress.getBoolean("hasMore")&&progress.getLong("cursor")==authority.getLong("journalCursor")&&
                direct.holdFleetWorkspace(epoch,journalId,source,generation,initial,authority)) {
            authority=workspaceReceipt(credential,epoch,authority,"hold",0);
        }
        if ("cloud".equals(authority.optString("phase"))) {
            direct.confirmFleetWorkspace(epoch,generation,authority);
            JSONObject receipt=authority;
            JSONObject delivery=FleetCloudReplica.deliverWorkspace(context,epoch,
                    mutation->direct.applyFleetWorkspace(epoch,generation,receipt,mutation),
                    (mutation,pdf)->direct.applyFleetWorkspaceInvoice(epoch,generation,receipt,mutation,pdf));
            progress.put("workspaceDelivery",delivery).put("workspaceActive",true)
                    .put("replicaPendingInvoices",delivery.getInt("pendingInvoices"));
            if (delivery.getBoolean("canContinue")) progress.put("hasMore",true);
            if (delivery.getInt("review")>0) progress.put("workspaceReview",true);
            long acknowledged=receipt.getLong("appliedCursor");
            progress.put("workspaceAcknowledgedCursor",acknowledged);
            if (delivery.optLong("appliedCursor",-1)>=receipt.getLong("journalCursor")) {
                long cursor=delivery.getLong("appliedCursor");
                long saved=direct.recordFleetWorkspaceCheckpoint(epoch,generation,receipt,cursor);
                progress.put("workspaceAppliedCursor",saved);
                if (cursor>acknowledged) {
                    stage[0]="acknowledgement";
                    JSONObject reported=workspaceReceipt(credential,epoch,receipt,"report",cursor);
                    if (reported.optInt("version")!=1||!"cloud".equals(reported.optString("phase"))||
                            reported.getLong("journalCursor")!=receipt.getLong("journalCursor")||
                            reported.getLong("sourceCursor")!=receipt.getLong("sourceCursor")||reported.getLong("appliedCursor")<cursor)
                        throw new IOException("Δεν επιβεβαιώθηκε η παραλαβή Fleet.");
                    progress.put("workspaceAcknowledgedCursor",reported.getLong("appliedCursor"));
                }
            }
        }
    }

    private static JSONObject workspaceReceipt(JSONObject credential,String epoch,JSONObject authority,String action,long cursor)throws Exception {
        JSONObject requestBody=new JSONObject().put("version",1).put("action",action)
                .put("sourceCursor",authority.getLong("sourceCursor")).put("journalCursor",authority.getLong("journalCursor"));
        if ("report".equals(action)) requestBody.put("appliedCursor",cursor);
        byte[] body=requestBody.toString().getBytes(StandardCharsets.UTF_8);
        return request(FLEET_OWNERSHIP,credential,epoch,"POST","application/json",body.length,new ByteArrayInputStream(body));
    }

    private static JSONObject advanceInvoiceHandoff(IndependentRuntime direct,JSONObject remote,boolean sourceDeltas,JSONObject credential,
            String epoch,String journalId,String source,String generation,long initial) throws Exception {
        if (remote==null) return null;
        JSONObject handoff=remote.optJSONObject("invoiceHandoff");
        if (handoff==null||handoff.optInt("version")!=1) return null;
        String phase=handoff.optString("phase");
        if ("finished".equals(phase)) {
            direct.releaseFleetInvoices(epoch,journalId,source,generation,initial,handoff);
            return handoff;
        }
        if ("offer".equals(phase)&&sourceDeltas&&
                direct.holdFleetInvoices(epoch,journalId,source,generation,initial,handoff)) {
            return invoiceHandoff(credential,epoch,handoff,"hold",null);
        }
        return handoff;
    }

    private static JSONObject invoiceHandoff(JSONObject credential,String epoch,JSONObject handoff,String action,
            JSONObject delivery) throws Exception {
        JSONObject body=new JSONObject().put("version",1).put("action",action)
                .put("manifestHash",handoff.getString("manifestHash")).put("sourceCursor",handoff.getLong("sourceCursor"));
        if (delivery!=null) body.put("cursor",delivery.getLong("cursor")).put("applied",delivery.optInt("applied"));
        byte[] bytes=body.toString().getBytes(StandardCharsets.UTF_8);
        return request(INVOICE_HANDOFF,credential,epoch,"POST","application/json",bytes.length,new ByteArrayInputStream(bytes));
    }

    private static synchronized JSONObject reserveReplay(Context context,int trigger) throws Exception {
        JSONObject state=stored(context);
        long now=System.currentTimeMillis();
        if (!isStaged(state)||!state.has("active")||!"approved".equals(state.optString("connection"))||
                state.has("candidate")||state.optLong("nextCloudContactAt")>now||!FleetCloudWakeup.due(now,state.optLong("nextReplayAt"),trigger,
                        state.optString("replayFailure").endsWith(":capacity"))||DirectHost.paused(context)) return null;
        if (!IndependentConfig.read(context).optString("generation").equals(state.optString("sourceGeneration"))) {
            if (!"authority:generation_changed".equals(state.optString("replayFailure"))) {
                state.put("replayFailure","authority:generation_changed").put("lastReplayFailureAt",now).put("replicaPending",true);
                SealedLocalState.write(context,STORE,KEY,state);
            }
            return null;
        }
        state.put("nextReplayAt",now+60000L).put("lastReplayAttemptAt",now);
        SealedLocalState.write(context,STORE,KEY,state);
        return new JSONObject().put("epoch",state.getString("epoch")).put("credential",state.getJSONObject("active"))
                .put("sourceCursor",state.optLong("sourceCursor",-1)).put("sourceGeneration",state.optString("sourceGeneration"))
                .put("journalId",state.getString("journalId"))
                .put("source",state.optString("backupSha256"))
                .put("invoiceHandoff",state.optJSONObject("invoiceHandoff"))
                .put("fleetAuthority",state.optJSONObject("fleetAuthority"))
                .put("sourceDeltas",state.optInt("sourceDeltaVersion")==1&&state.optBoolean("sourceDeltaPrepared"));
    }

    private static synchronized void completeReplay(Context context,String epoch,JSONObject progress,String failure) throws Exception {
        JSONObject state=stored(context);
        if (!epoch.equals(state.optString("epoch"))||!isStaged(state)) return;
        long now=System.currentTimeMillis();
        state.put("replicaPending",!failure.isEmpty()||progress==null||progress.optBoolean("hasMore")||progress.optBoolean("workspaceReview"));
        if (!failure.isEmpty()) {
            int attempts=Math.min(5,state.optInt("replayFailures")+1);
            long delay=failure.endsWith(":capacity")?3600000L:Math.min(300000L,15000L<<attempts);
            state.put("replayFailure",failure).put("lastReplayFailureAt",now).put("replayFailures",attempts)
                    .put("nextReplayAt",now+delay);
        } else {
            state.remove("replayFailure");
            state.remove("replayFailures");
        }
        if (progress!=null) {
            state.put("replicaCursor",progress.getLong("cursor"));
            if (progress.has("workspaceAppliedCursor")) state.put("workspaceAppliedCursor",progress.getLong("workspaceAppliedCursor"));
            if (progress.has("workspaceAcknowledgedCursor")) state.put("workspaceAcknowledgedCursor",progress.getLong("workspaceAcknowledgedCursor"));
        }
        if (failure.isEmpty()&&progress!=null) {
            JSONObject source=progress.getJSONObject("sourceJournal"),previous=state.optJSONObject("sourceJournal");
            if (source.has("acknowledgedCursor")&&!source.has("lastAcknowledgedAt")&&previous!=null&&
                    previous.optLong("acknowledgedCursor",-1)==source.optLong("acknowledgedCursor")) {
                source.put("lastAcknowledgedAt",previous.optLong("lastAcknowledgedAt",0));
            }
            state.put("replicaCursor",progress.getLong("cursor")).put("lastReplicaAt",now)
                    .put("replicaPendingInvoices",progress.optInt("replicaPendingInvoices",progress.getInt("pendingInvoices")))
                    .put("invoiceHandoffDelivery",progress.optJSONObject("invoiceHandoff"))
                    .put("invoiceHandoffHeld",progress.optBoolean("invoiceHandoffHeld"))
                    .put("workspaceActive",progress.optBoolean("workspaceActive"))
                    .put("workspaceDelivery",progress.optJSONObject("workspaceDelivery"))
                    .put("sourceJournal",source);
            if (source.optBoolean("capacity")) state.put("nextReplayAt",now+3600000L);
            else if (!progress.optBoolean("invoiceHandoffHeld")&&!progress.optBoolean("hasMore")&&
                    !source.optBoolean("retry")&&source.optLong("pending",0)==0) {
                state.put("nextReplayAt",now+state.optInt("minutes",DEFAULT_MINUTES)*60000L);
            }
        }
        SealedLocalState.write(context,STORE,KEY,state);
    }

    private static JSONObject refresh(Context context, JSONObject state, boolean manual) throws Exception {
        if (!state.has("backupSha256")) return null;
        JSONObject candidate = state.optJSONObject("candidate");
        JSONObject active = state.optJSONObject("active"), credential = candidate == null ? active : candidate;
        long interval=state.optInt("minutes", DEFAULT_MINUTES) * 60000L;
        JSONObject progress=state.optJSONObject("baselineProgress");
        JSONObject ledger=progress==null?null:progress.optJSONObject("ledger");
        boolean preparing=state.optInt("baselineVersion")==1&&
                (ledger==null||!"ready".equals(ledger.optString("state")));
        if (candidate!=null||preparing||"offline".equals(state.optString("connection"))) interval=Math.min(interval,300000L);
        if (credential == null || (!manual && System.currentTimeMillis() - state.optLong("lastCheckedAt") < interval)) return null;
        JSONObject verified=null;
        long started = System.currentTimeMillis();
        state.put("lastCheckedAt", started);
        try {
            JSONObject remote = request(STATE, credential);
            String epoch = remote.optString("epoch");
            if (remote.optInt("schemaVersion") != 1 || !MODE.equals(remote.optString("mode")) || !epoch.matches("[a-f0-9]{32}") ||
                    remote.optInt("baselineVersion")!=1 || remote.optInt("sourceDeltaVersion")!=1) {
                throw new IOException("Δεν επιβεβαιώθηκε ο προορισμός της αρχικής μεταφοράς Fleet.");
            }
            String previous = state.optString("epoch");
            if (!previous.isEmpty() && !previous.equals(epoch)) {
                state.put("connection", "epoch_changed");
            } else {
                if (candidate != null) {
                    candidate.remove("replaces");
                    state.put("active", candidate);
                    state.remove("candidate");
                }
                state.put("epoch", epoch).put("connection", "approved").put("lastContactAt", started)
                        .put("baselineVersion",remote.optInt("baselineVersion",0))
                        .put("sourceDeltaVersion",remote.optInt("sourceDeltaVersion",0))
                        .put("invoiceHandoff",remote.optJSONObject("invoiceHandoff"))
                        .put("fleetAuthority",remote.optJSONObject("fleetAuthority"))
                        .put("sourceProgress",remote.optJSONObject("sourceProgress"))
                        .put("baselineProgress",remote.optJSONObject("baselineProgress"));
                verified=remote;
            }
            state.remove("nextCloudContactAt");
        } catch (Throttled quota) {
            state.put("nextCloudContactAt",started+300000L);
        } catch (Rejected unapproved) {
            state.put("connection", candidate == null ? "revoked" : "awaiting_approval");
        } catch (Exception unavailable) {
            state.put("connection",active==null&&candidate!=null?"awaiting_approval":"offline");
        }
        SealedLocalState.write(context, STORE, KEY, state);
        return verified;
    }

    private static JSONObject status(JSONObject state) throws Exception {
        JSONObject candidate = state.optJSONObject("candidate");
        String connection = state.optString("connection", state.has("active") ? "approved" :
                candidate == null ? "waiting_for_setup" : "awaiting_approval");
        JSONObject delivery=state.optJSONObject("invoiceHandoffDelivery");
        JSONObject result=new JSONObject().put("connection", connection).put("approved", state.has("active"))
                .put("pendingApproval", candidate != null).put("lastContactAt", state.optLong("lastContactAt"))
                .put("minutes", state.optInt("minutes",DEFAULT_MINUTES)).put("migration", state.optString("migration","pending_reconciliation"))
                .put("backupVerifiedAt",state.optLong("backupVerifiedAt")).put("baselineStagedAt",state.optLong("baselineStagedAt"))
                .put("lastReplicaAt",state.optLong("lastReplicaAt")).put("replicaCursor",state.optLong("replicaCursor"))
                .put("replicaPending",state.optBoolean("replicaPending"))
                .put("replicaPendingInvoices",state.optInt("replicaPendingInvoices"))
                .put("lastReplayAttemptAt",state.optLong("lastReplayAttemptAt"))
                .put("lastReplayFailureAt",state.optLong("lastReplayFailureAt"))
                .put("replayFailure",state.optString("replayFailure"))
                .put("nextReplayAt",state.optLong("nextReplayAt"))
                .put("workspaceAppliedCursor",state.optLong("workspaceAppliedCursor"))
                .put("workspaceAcknowledgedCursor",state.optLong("workspaceAcknowledgedCursor"))
                .put("workspaceActive",state.optBoolean("workspaceActive"))
                .put("workspaceDelivery",state.optJSONObject("workspaceDelivery"))
                .put("sourceJournal",state.optJSONObject("sourceJournal"))
                .put("sourceProgress",state.optJSONObject("sourceProgress"))
                .put("baselineProgress",state.optJSONObject("baselineProgress"));
        if (delivery!=null) result.put("invoiceHandoff",new JSONObject().put("phase",delivery.optString("phase"))
                .put("remaining",delivery.optInt("remaining")).put("applied",delivery.optInt("applied"))
                .put("review",delivery.optInt("review")).put("held",state.optBoolean("invoiceHandoffHeld")));
        return result;
    }

    private static JSONObject deploymentInfo() throws Exception {
        JSONObject info = request("/api/fleet-web/v1/setup-info", null);
        if (info.optInt("protocol") != 1 || !MODE.equals(info.optString("mode")) || !info.optString("setupPath").equals(SETUP)) {
            throw new IOException("Εκκρεμεί η επαλήθευση του Cloudflare Fleet.");
        }
        return info;
    }

    private static JSONObject request(String path, JSONObject credential) throws Exception {
        return request(path,credential,"","GET",null,0,null);
    }

    private static HttpsURLConnection connection(String path,JSONObject credential,String epoch,String method,String accept) throws Exception {
        HttpsURLConnection connection = (HttpsURLConnection) new URL(BASE + path).openConnection();
        connection.setConnectTimeout(5000);
        connection.setReadTimeout(5000);
        connection.setInstanceFollowRedirects(false);
        connection.setUseCaches(false);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Accept", accept);
        if (!epoch.isEmpty()) connection.setRequestProperty("X-Fleet-Epoch",epoch);
        if (credential != null) connection.setRequestProperty("Authorization", "Bearer " +
                credential.getString("id") + "." + credential.getString("secret"));
        return connection;
    }

    private static void requireResponse(HttpsURLConnection connection) throws Exception {
        int status=connection.getResponseCode();
        if (status==401||status==403) throw new Rejected();
        if (status==429) throw new Throttled();
        if (status==409) {
            try (InputStream stream=connection.getErrorStream()) {
                if (stream!=null) {
                    byte[] bytes=new byte[512];
                    int count=0;
                    for (int length;count<bytes.length&&(length=stream.read(bytes,count,bytes.length-count))>0;) count+=length;
                    String error=new JSONObject(new String(bytes,0,count,StandardCharsets.UTF_8)).optString("error");
                    if ("initial_transfer_capacity".equals(error)||"initial_transfer_media_not_admitted".equals(error)) throw new CapacityExceeded();
                }
            } catch (org.json.JSONException malformed) { }
        }
        if (status!=200) throw new IOException("Εκκρεμεί η διαθεσιμότητα του Cloudflare Fleet.");
    }

    private static void downloadDocument(JSONObject credential,String epoch,String sha,long expectedSize,OutputStream output) throws Exception {
        if (!sha.matches("[a-f0-9]{64}")) throw new IOException("Μη έγκυρο αποτύπωμα Fleet.");
        HttpsURLConnection connection=connection(DOCUMENT+sha,credential,epoch,"GET","*/*");
        connection.setRequestProperty("Accept-Encoding","identity");
        try {
            requireResponse(connection);
            String sizeHeader=connection.getHeaderField("X-Fleet-Size");
            long size=sizeHeader!=null&&sizeHeader.matches("[0-9]{1,8}")?Long.parseLong(sizeHeader):0;
            int transportSize=connection.getContentLength();
            if (!sha.equals(connection.getHeaderField("X-Fleet-Sha256"))||size<=0||size>FleetCloudReplica.MAX_DOCUMENT_BYTES||
                    (transportSize>=0&&transportSize!=size)||(expectedSize!=0&&size!=expectedSize)) {
                throw new IOException("Δεν επιβεβαιώθηκε το μέγεθος του αρχείου Fleet.");
            }
            try (InputStream input=connection.getInputStream()) {
                byte[] block=new byte[8192];
                long copied=0;
                for (int count;(count=input.read(block))!=-1;) {
                    if (Thread.currentThread().isInterrupted()) throw new java.io.InterruptedIOException();
                    copied+=count;
                    if (copied>size) throw new IOException("Το αρχείο Fleet υπερβαίνει το επιβεβαιωμένο μέγεθος.");
                    output.write(block,0,count);
                }
                if (copied!=size) throw new IOException("Η λήψη του αρχείου Fleet δεν ολοκληρώθηκε.");
            }
        } finally { connection.disconnect(); }
    }

    private static JSONObject request(String path,JSONObject credential,String epoch,String method,String type,long size,InputStream upload) throws Exception {
        HttpsURLConnection connection=connection(path,credential,epoch,method,"application/json");
        try {
            if (upload!=null) {
                connection.setDoOutput(true);
                connection.setRequestProperty("Content-Type",type);
                connection.setFixedLengthStreamingMode(size);
                try (OutputStream output=connection.getOutputStream()) {
                    byte[] block=new byte[8192];
                    for (int count;(count=upload.read(block))!=-1;) {
                        if (Thread.currentThread().isInterrupted()) throw new java.io.InterruptedIOException();
                        output.write(block,0,count);
                    }
                }
            }
            requireResponse(connection);
            try (InputStream input = connection.getInputStream(); ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                byte[] block = new byte[1024];
                for (int length; (length = input.read(block)) >= 0;) {
                    int limit=path.startsWith(DELTA)?512*1024:RESPONSE_LIMIT;
                    if (output.size() + length > limit) throw new IOException("Μη έγκυρη απάντηση Fleet.");
                    output.write(block, 0, length);
                }
                return new JSONObject(new String(output.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private static String token(int bytes) {
        byte[] secret = new byte[bytes];
        random.nextBytes(secret);
        return Base64.encodeToString(secret, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
    }

    private static String digest(String secret) throws Exception {
        byte[] bytes = MessageDigest.getInstance("SHA-256").digest(secret.getBytes(StandardCharsets.UTF_8));
        StringBuilder text = new StringBuilder();
        for (byte value : bytes) text.append(Character.forDigit((value >> 4) & 15, 16)).append(Character.forDigit(value & 15, 16));
        return text.toString();
    }

    private static final class Rejected extends IOException { }
    private static final class Throttled extends IOException { }
    private static final class CapacityExceeded extends IOException { }
}
