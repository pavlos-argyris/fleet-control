import { fleetWebReadEnabled, invoiceProcessingEnabled, workspaceEnabled } from '../shared/features.js';
import { applyFleetEdit, workspaceEditId } from '../database/workspace-edit.js';
import { currentEpoch } from '../sync/ledger.js';
import { fleetError, readBody, validFleetRecordId } from '../shared/protocol.js';
import { fleetWebWriteSession } from '../auth/pin.js';
import { workspaceAuthoritySql } from '../sync/workspace-authority.js';
import { stageInvoiceJobs } from '../invoices/invoice-jobs.js';

const route='/api/fleet-web/v1/changes';
const scanRoute='/api/fleet-web/v1/scan';

const invalid=()=>fleetError(400,'invalid_fleet_edit');

export async function requireFleetWorkspaceWrite(request,env) {
  const auth=await fleetWebWriteSession(request,env);
  if (!await env.FLEET_DB.prepare('SELECT '+workspaceAuthoritySql+' AS owned').first('owned'))
    throw fleetError(409,'fleet_ownership_not_verified');
  return auth;
}

export async function routeFleetWebWrite(request,env,respond,source) {
  const path=new URL(request.url).pathname;
  if (path!==route&&path!==scanRoute) return null;
  if (!fleetWebReadEnabled(env)||!workspaceEnabled(env)) return respond({error:'unavailable'},404);
  if (request.method!=='POST') throw fleetError(405,'method_not_allowed');
  const auth=await requireFleetWorkspaceWrite(request,env);
  const input=await readBody(request);
  if (path===route) return respond(await applyFleetEdit(env.FLEET_DB,auth,input));
  if (!invoiceProcessingEnabled(env)||!env.FLEET_INVOICE_READER||!env.FLEET_DOCUMENTS)
    throw fleetError(503,'invoice_reader_unavailable');
  const {operationId,machineId,serviceId,qrValue}=input??{};
  const automatic=machineId===''&&serviceId===''&&!source;
  if (!workspaceEditId.test(operationId||'')||(!automatic&&(!validFleetRecordId(machineId)||!validFleetRecordId(serviceId)))||
      typeof qrValue!=='string'||qrValue.length>4096||Object.keys(input).some(k=>!['operationId','machineId','serviceId','qrValue'].includes(k)))
    throw invalid();
  const epoch=await currentEpoch(env.FLEET_DB);
  return respond(await stageInvoiceJobs(env,{...auth,scope:'fleet-web'},epoch,{jobs:[{
    operationId,machineId,serviceId,qrValue:qrValue.trim(),sourceKey:source?.key || '',sourceSha256:source?.sha256 || '',
    explicitId:automatic?'':operationId,source:automatic?'automatic-scan':'targeted-scan',sourceId:operationId
  }]}));
}
