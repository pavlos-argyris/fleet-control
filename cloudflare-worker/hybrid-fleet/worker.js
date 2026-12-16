import { invoiceProcessingEnabled, notificationsEnabled, workspaceSchema } from './shared/features.js';
import { authorizeSync } from './auth/device.js';
import { currentEpoch, pullMutations, pushMutations } from './sync/ledger.js';
import { fleetError, readBody } from './shared/protocol.js';
import { routePin } from './auth/pin.js';
import { invoiceQueueStatus, runInvoiceQueue, sealInvoiceStage, stageInvoiceJobs } from './invoices/invoice-jobs.js';
import { readInvoiceFile, storeInvoiceFile } from './documents/invoice-files.js';
import { routeFleetSetup } from './auth/setup.js';
import { baselineEnabled, baselineOverview, baselineReadyForQueue, routeBaseline } from './sync/baseline.js';
import { advanceBaselineProjection } from './sync/baseline-projection.js';
import { advanceBaselineLedger } from './sync/baseline-ledger.js';
import { advanceBaselineInvoiceImport, baselineInvoiceImportReady } from './invoices/baseline-invoice-import.js';
import { routeSourceDelta, SOURCE_DELTA_ROUTE, sourceDeltaEnabled } from './sync/source-delta.js';
import { advanceSourceProjection, sourceProjectionStatus } from './sync/source-projection.js';
import { advanceSourceLedger, sourceLedgerCaughtUp } from './sync/source-ledger.js';
import { INITIAL_TRANSFER_HOST, initialEnrollmentConfigured, transferMode } from './sync/initial-transfer.js';
import { acceptInvoiceHandoff, INVOICE_HANDOFF_PATH, invoiceHandoffHeld, invoiceHandoffState,
  permittedInvoiceHandoff } from './sync/invoice-handoff.js';
import { routeFleetWebRead } from './ui/fleet-web-read.js';
import { routeFleetWorkspace } from './ui/fleet-workspace.js';
import { routeFleetClassicPage } from './ui/classic-assets.js';
import { routeFleetClassicRead } from './ui/classic-api.js';
import { routeFleetClassicWrite } from './ui/classic-write.js';
import { routeFleetWebWrite } from './ui/fleet-web-write.js';
import { ensureFleetNextSchema } from './database/schema-fleet-next.js';
import { routeFleetDocuments } from './documents/folder-api.js';
import { routeFleetInsurance } from './insurance/insurance-api.js';
import { routeFleetKteo } from './kteo/kteo-api.js';
import { routeFleetNotifications } from './notifications/obligations-api.js';
import { reconcileAndDispatchNotifications } from './notifications/obligations-engine.js';
import { routeFleetFinancials } from './financials/financial-api.js';
import { isComplianceSyncRoute, routeComplianceSync } from './sync/compliance-sync.js';
import { acceptFleetWorkspaceAuthority, cloudOwnsWorkspace, fleetWorkspaceAuthority, WORKSPACE_OWNERSHIP } from './sync/workspace-authority.js';

const routes = new Map([
  ['/api/fleet-sync/v1/state','GET'],
  ['/api/fleet-sync/v1/delta','GET'],
  ['/api/fleet-sync/v1/mutations','POST'],
  ['/api/fleet-sync/v1/invoice-jobs','POST'],
  ['/api/fleet-sync/v1/invoice-stage','POST'],
  ['/api/fleet-sync/v1/invoice-file','PUT'],
  ['/api/fleet-sync/v1/invoice-document','GET'],
  [INVOICE_HANDOFF_PATH,'POST'],
  [WORKSPACE_OWNERSHIP,'POST'],
  ['/api/fleet-sync/v1/invoice-status','GET']
]);
const response = (value, status=200) => Response.json(value,{
  status,headers:{'Cache-Control':'no-store','Referrer-Policy':'no-referrer',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"}
});

const notifyComplianceWrite = (env, machineId) =>
  reconcileAndDispatchNotifications(env, { triggerSource: 'write_hook', machineId });

// This receiver is separate from the public Direct redirect and the OTA channel.
export default {
  async scheduled(controller,env) {
    const mode=transferMode(env);
    if (!mode) return;
    if (notificationsEnabled(env)) {
      await ensureFleetNextSchema(env.FLEET_DB);
      await reconcileAndDispatchNotifications(env, { triggerSource: 'cron' });
    }
    if (baselineEnabled(env)) {
      const db=env.FLEET_DB;
      if (mode==='initial-transfer') {
        if (!await advanceBaselineProjection(db)&&!await advanceBaselineLedger(db)&&await baselineReadyForQueue(env)) {
          const indexing=await advanceSourceProjection(db);
          if (indexing||env.FLEET_SOURCE_LEDGER_APPLY!=='1'||await advanceSourceLedger(db,env.FLEET_INVOICE_HANDOFF_SCHEMA==='1',workspaceSchema(env))) return;
          if (await cloudOwnsWorkspace(env)) {
            await runInvoiceQueue(env);
            return;
          }
          if (env.FLEET_INITIAL_INVOICE_STAGE==='1'&&env.FLEET_INVOICE_HOSTS?.trim()&&await sourceLedgerCaughtUp(db)) {
            if (await advanceBaselineInvoiceImport(env)) return;
            if (await permittedInvoiceHandoff(env,await currentEpoch(db))) await runInvoiceQueue(env,true);
          }
        }
        return;
      }
      if (await advanceBaselineProjection(db)||await advanceBaselineLedger(db)||await advanceBaselineInvoiceImport(env)) return;
      if (!await baselineInvoiceImportReady(db)) return;
      if (sourceDeltaEnabled(env)&&await advanceSourceProjection(db)) return;
    }
    if (invoiceProcessingEnabled(env)&&await baselineReadyForQueue(env)) {
      await runInvoiceQueue(env);
    }
  },
  async fetch(request, env) {
    const url=new URL(request.url);
    const mode=transferMode(env),initial=mode==='initial-transfer';
    if (url.protocol!=='https:'||!mode||(initial&&url.host!==INITIAL_TRANSFER_HOST)) return response({error:'unavailable'},404);
    try {
      const setup=routeFleetSetup(request,mode,initial&&initialEnrollmentConfigured(env));
      if (setup) return setup;
      const classicPage=await routeFleetClassicPage(request,env);
      if (classicPage) return classicPage;
      const workspace=routeFleetWorkspace(request,env);
      if (workspace) return workspace;
      const pin=await routePin(request,env,response);
      if (pin) return pin;
      const fleet=await routeFleetWebRead(request,env,response);
      if (fleet) return fleet;
      const classic=await routeFleetClassicRead(request,env,response);
      if (classic) return classic;
      const classicWrite=await routeFleetClassicWrite(request,env,response);
      if (classicWrite) return classicWrite;
      const edited=await routeFleetWebWrite(request,env,response);
      if (edited) return edited;
      const folderDocs=await routeFleetDocuments(request,env,response);
      if (folderDocs) return folderDocs;
      const insurance=await routeFleetInsurance(request,env,response,notifyComplianceWrite);
      if (insurance) return insurance;
      const kteo=await routeFleetKteo(request,env,response,notifyComplianceWrite);
      if (kteo) return kteo;
      const notifications=await routeFleetNotifications(request,env,response);
      if (notifications) return notifications;
      const financials=await routeFleetFinancials(request,env,response);
      if (financials) return financials;
      const method=routes.get(url.pathname);
      const baseline=url.pathname==='/api/fleet-sync/v1/baseline'||url.pathname.startsWith('/api/fleet-sync/v1/baseline/');
      const sourceDelta=url.pathname.startsWith(SOURCE_DELTA_ROUTE);
      const complianceSync=isComplianceSyncRoute(url.pathname);
      if (!method&&!baseline&&!sourceDelta&&!complianceSync) return response({error:'unavailable'},404);
      if (method&&request.method!==method) return response({error:'method_not_allowed'},405);
      const db=env.FLEET_DB;
      const credential=await authorizeSync(request,db);
      const epoch=await currentEpoch(db);
      if (url.pathname==='/api/fleet-sync/v1/state') {
        const invoiceHandoff=initial?await invoiceHandoffState(env,credential,epoch):null;
        const fleetAuthority=initial?await fleetWorkspaceAuthority(env,credential,epoch):null;
        return response({epoch,schemaVersion:1,mode,...(invoiceHandoff?{invoiceHandoff}:{}),
        ...(fleetAuthority?{fleetAuthority}:{}),
        ...(sourceDeltaEnabled(env)?{sourceDeltaVersion:1,sourceProgress:await sourceProjectionStatus(db,epoch)}:{}),
        ...(baselineEnabled(env)?{baselineVersion:1,baselineProgress:await baselineOverview(db,epoch)}:{})});
      }
      if (request.headers.get('X-Fleet-Epoch')!==epoch) throw fleetError(409,'epoch_changed');
      if (url.pathname===INVOICE_HANDOFF_PATH) {
        if (!initial) throw fleetError(404,'invoice_handoff_unavailable');
        return response(await acceptInvoiceHandoff(env,credential,epoch,await readBody(request)));
      }
      if (url.pathname===WORKSPACE_OWNERSHIP) {
        if (!initial) throw fleetError(404,'fleet_ownership_unavailable');
        return response(await acceptFleetWorkspaceAuthority(env,credential,epoch,await readBody(request)));
      }
      if (initial&&request.method!=='GET'&&(baseline||sourceDelta||url.pathname.endsWith('/invoice-file'))&&
          await invoiceHandoffHeld(env,epoch)) throw fleetError(409,'invoice_handoff_held');
      if (initial&&['/api/fleet-sync/v1/mutations','/api/fleet-sync/v1/invoice-jobs','/api/fleet-sync/v1/invoice-stage'].includes(url.pathname)) {
        throw fleetError(409,'initial_transfer_only');
      }
      if (baseline) return await routeBaseline(request,env,credential,epoch,response)||response({error:'unavailable'},404);
      if (sourceDelta) return await routeSourceDelta(request,url.pathname,env,credential,epoch,response);
      if (complianceSync) return await routeComplianceSync(request,env,credential,epoch,response);
      if (['/api/fleet-sync/v1/mutations','/api/fleet-sync/v1/delta','/api/fleet-sync/v1/invoice-document'].includes(url.pathname)&&
          !await baselineReadyForQueue(env)) {
        throw fleetError(409,'baseline_working_ledger_unready');
      }
      if (url.pathname.endsWith('/mutations')) {
        const operations=await pushMutations(db,credential,epoch,await readBody(request));
        return response({epoch,operations});
      }
      if (url.pathname.endsWith('/invoice-jobs')) return response(await stageInvoiceJobs(env,credential,epoch,await readBody(request)));
      if (url.pathname.endsWith('/invoice-stage')) return response(await sealInvoiceStage(env,credential,epoch,await readBody(request)));
      if (url.pathname.endsWith('/invoice-file')) return response(await storeInvoiceFile(request,env,credential,url.searchParams.get('sha256'),initial?epoch:null));
      if (url.pathname.endsWith('/invoice-document')) return await readInvoiceFile(env,url.searchParams.get('sha256'));
      if (url.pathname.endsWith('/invoice-status')) return response(await invoiceQueueStatus(db));
      const value=url.searchParams.get('cursor') ?? '0';
      const cursor=Number(value);
      if (!/^\d{1,16}$/.test(value) || !Number.isSafeInteger(cursor)) throw fleetError(400,'invalid_cursor');
      return response({epoch,...await pullMutations(db,cursor,workspaceSchema(env))});
    } catch (error) {
      // Never send/log private URLs, credential headers, SQL errors or payloads.
      return response({error:error.status?error.code:'ledger_temporarily_unavailable'},error.status||503);
    }
  }
};
