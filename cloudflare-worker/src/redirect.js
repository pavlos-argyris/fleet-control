// The former cloud origin has no business authority or proxy capability.
export const DIRECT_ORIGIN='https://fleet-control.duckdns.org';
export const FLEET_ORIGIN='https://fleet-control-fleet.pavlosargyris.workers.dev';
const fleetPaths=new Set(['/','/fleet','/fleet/','/fleet.html','/fleet-cloud','/fleet-cloud/','/fleet-ui','/fleet-ui/','/fleet-ui/index.html']);
const headers={'Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
// The old root-scoped PWA cannot update through an HTTP redirect. Retire
// only its fetch interceptor; never clear caches, IndexedDB or local storage.
const retireServiceWorker = `self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.registration.unregister()));`;
function retired(){return new Response('Fleet Control: use the Direct Android Server.',{status:410,headers});}
export default {fetch(request){
  if(request.method!=='GET'&&request.method!=='HEAD')return retired();
  const path = new URL(request.url).pathname;
  if(path==='/service-worker.js') return new Response(request.method==='HEAD'?null:retireServiceWorker,{
    status:200,headers:{...headers,'Content-Type':'application/javascript; charset=utf-8','Service-Worker-Allowed':'/'}
  });
  // An old Fleet UI must never interpret the Direct HTML entry point as JSON.
  if(path==='/api/sync'||path==='/api/sync/bike'||path.startsWith('/fleet-ui/api/')) {
    return new Response(request.method==='HEAD'?null:JSON.stringify({
      error:'Η παλιά διεύθυνση Fleet καταργήθηκε. Άνοιξε ξανά την ανεξάρτητη εφαρμογή Fleet.',
      code:'fleet_origin_retired',fleetOrigin:FLEET_ORIGIN
    }),{status:410,headers:{...headers,'Content-Type':'application/json; charset=utf-8'}});
  }
  // Only the Fleet entry points switch origin. Both redirects drop the old
  // path and query and leave authorization to the destination.
  const origin=fleetPaths.has(path)?FLEET_ORIGIN:DIRECT_ORIGIN;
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

