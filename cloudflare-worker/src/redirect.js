// The former cloud origin has no business authority or proxy capability.
export const DIRECT_ORIGIN='https://fleet-control.duckdns.org';
export const FLEET_ORIGIN='https://fleet-control-fleet.pavlosargyris.workers.dev';
const fleetPaths=new Set(['/','/fleet','/fleet/','/fleet.html','/fleet-cloud','/fleet-cloud/']);
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
function retired(){return new Response('Fleet Control: use the Direct Android Server.',{status:410,headers});}
export default {fetch(request){
  if(request.method!=='GET'&&request.method!=='HEAD')return retired();
  // Only the Fleet entry points switch origin. Both redirects drop the old
  // path and query and leave authorization to the destination.
  const origin=fleetPaths.has(new URL(request.url).pathname)?FLEET_ORIGIN:DIRECT_ORIGIN;
  return new Response(null,{status:302,headers:{...headers,Location:origin+'/'}});
}};
// Preserve the existing class/namespace/migration identity and its stored data.
// Old alarms or hibernated sockets must not resume cloud business operations.
export class FleetEvents{
  fetch(){return retired();}
  alarm(){}
  webSocketMessage(socket){socket.close(1000,'Direct Server');}
  webSocketClose(){}
  webSocketError(){}
}
