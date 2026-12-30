(function () {
  const api = '/api/fleet-web/v1';
  const element = id => document.getElementById(id);
  const dialog = element('unlockDialog');
  const form = element('unlockForm');
  const pin = element('unlockPin');
  const errorOutput = element('unlockError');
  const button = element('unlockSubmitButton');
  const messages = {
    invalid_pin: 'Το PIN δεν είναι σωστό.',
    pin_temporarily_blocked: 'Οι προσπάθειες σύνδεσης ξεπέρασαν το όριο. Δοκίμασε αργότερα.',
    fleet_data_unverified: 'Η επαλήθευση των νέων καταχωρίσεων εκκρεμεί.'
  };
  let session;

  async function request(path, body) {
    const response = await fetch(api + path, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json', 'X-Fleet-CSRF': session?.csrf || '' } : {},
      body: body ? JSON.stringify(body) : undefined,
      cache: 'no-store', credentials: 'same-origin', redirect: 'error'
    });
    const value = await response.json();
    if (!response.ok) {
      throw Object.assign(new Error(messages[value.error] || 'Η σύνδεση με το Fleet δεν επιβεβαιώθηκε.'), {
        status: response.status
      });
    }
    return value;
  }

  // The PWA and browser tabs can share a cookie while keeping different in-memory tokens.
  // Never weaken server-side CSRF validation or retry an ambiguous write.
  let refreshInFlight;
  async function refreshSession() {
    if (!refreshInFlight) {
      refreshInFlight = request('/session').then(auth => {
        if (auth.authenticated !== true || auth.scope !== 'fleet-owner' || !auth.csrf) {
          throw new Error('Η συνεδρία του Fleet δεν επιβεβαιώθηκε.');
        }
        session = auth;
        return auth;
      }).finally(() => { refreshInFlight = undefined; });
    }
    return refreshInFlight;
  }

  async function fleetFetch(input, init = {}) {
    const url = new URL(input, location.origin);
    const method = String(init.method || 'GET').toUpperCase();
    const headers = new Headers(init.headers || {});
    const fleetRoute = url.origin === location.origin &&
      (url.pathname.startsWith('/fleet-ui/api/') || url.pathname.startsWith(api + '/'));
    if (!fleetRoute) {
      if (headers.has('X-Fleet-CSRF')) throw new Error('Μη έγκυρος προορισμός Fleet.');
      return fetch(input, init);
    }
    if (method === 'GET' || method === 'HEAD') return fetch(input, init);
    if (!session?.csrf) return fetch(input, init);
    const sent = session.csrf;
    headers.set('X-Fleet-CSRF', sent);
    const options = { ...init, headers, credentials: 'same-origin', redirect: 'error' };
    const response = await fetch(input, options);
    if (response.status !== 403 || init.signal?.aborted) return response;
    const rejected = await response.clone().json().catch(() => null);
    if (rejected?.error !== 'csrf_required') return response;
    // The guard rejects before any mutation. Replay only reusable request bodies,
    // with the identical payload and operation ID, and only when the token changed.
    const body = init.body;
    if (body != null && typeof body !== 'string' && !(body instanceof FormData) &&
        !(body instanceof Blob) && !(body instanceof URLSearchParams)) return response;
    let fresh;
    try { fresh = session?.csrf !== sent ? session : await refreshSession(); }
    catch { return response; }
    if (!fresh?.csrf || fresh.csrf === sent || init.signal?.aborted) return response;
    const retryHeaders = new Headers(headers);
    retryHeaders.set('X-Fleet-CSRF', fresh.csrf);
    return fetch(input, { ...options, headers: retryHeaders });
  }

  function showLogin() {
    pin.maxLength = 4;
    pin.pattern = '[0-9]{4}';
    pin.placeholder = '••••';
    dialog.querySelector('h2').textContent = 'Σύνδεση στο Fleet';
    dialog.querySelector('.dialog-context').textContent = 'Χρησιμοποίησε το PIN του Fleet.';
    for (const control of dialog.querySelectorAll('[data-close-dialog]')) control.hidden = true;
    dialog.addEventListener('cancel', event => event.preventDefault());
    button.textContent = 'Σύνδεση';
    const setup = document.createElement('a');
    setup.href = '/fleet-cloud/setup';
    setup.textContent = 'Ρυθμίσεις πρόσβασης';
    errorOutput.after(setup);
    dialog.showModal();
    pin.focus();
  }

  const ready = new Promise(resolve => {
    async function open(auth) {
      session = auth;
      const { canEdit } = await request('/status');
      element('cloudFleetShell').classList.remove('is-hidden');
      if (dialog.open) dialog.close();
      form.removeEventListener('submit', login);
      resolve({ csrf: session.csrf, canEdit });
    }

    async function login(event) {
      event.preventDefault();
      if (button.disabled) return;
      const value = pin.value.trim();
      if (!/^[0-9]{4}$/.test(value)) {
        errorOutput.textContent = 'Το PIN πρέπει να έχει τέσσερα ψηφία.';
        return;
      }
      button.disabled = true;
      errorOutput.textContent = '';
      form.reset();
      try { await open(await request('/login', { pin: value })); }
      catch (error) { errorOutput.textContent = error.message; }
      finally { button.disabled = false; }
    }

    form.addEventListener('submit', login);
    request('/session').then(open).catch(error => {
      if (error.status !== 401) errorOutput.textContent = error.message;
      showLogin();
    });
  });

  window.FLEET_CONFIG = Object.freeze({ apiBase: location.origin + '/fleet-ui', independent: true });
  window.FleetCloudAccess = Object.freeze({
    ready,
    fetch: fleetFetch,
    logout: async () => {
      await request('/logout', {});
      location.reload();
    }
  });
}());
