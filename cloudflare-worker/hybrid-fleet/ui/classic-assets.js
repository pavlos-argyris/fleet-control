import { classicUiEnabled, fleetWebReadEnabled } from '../shared/features.js';
export async function routeFleetClassicPage(request, env) {
  if (!fleetWebReadEnabled(env) || !classicUiEnabled(env) || !env.FLEET_CLASSIC_ASSETS) return null;
  const url = new URL(request.url);
  if (!['/', '/fleet-cloud', '/fleet-ui/', '/fleet-ui/index.html'].includes(url.pathname)) return null;
  if (!['GET', 'HEAD'].includes(request.method)) return new Response(null, { status: 405 });
  const asset = await env.FLEET_CLASSIC_ASSETS.fetch(new URL('/fleet-ui/index.html', url));
  if (!asset.ok) return new Response('Η οθόνη του Fleet δεν φορτώθηκε.', { status: 503 });
  const headers = new Headers(asset.headers);
  headers.set('Cache-Control', 'no-store');
  headers.set('Cloudflare-CDN-Cache-Control', 'no-store');
  headers.set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; frame-src blob:; worker-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'");
  headers.set('Referrer-Policy', 'no-referrer');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Permissions-Policy', 'camera=(self), microphone=()');
  return new Response(request.method === 'HEAD' ? null : asset.body, { status: asset.status, headers });
}
