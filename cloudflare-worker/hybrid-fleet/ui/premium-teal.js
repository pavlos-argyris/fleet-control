/* Fleet Control — Slate Blue Soft Color UI Controller */
(function () {
  'use strict';

  const doc = document;
  const root = window;
  const html = doc.documentElement;

  // Enforce exclusively Light Mode & ignore stale dark preferences
  html.dataset.fleetTheme = 'light';
  try { localStorage.removeItem('fleet-cloud-theme'); } catch {}

  // Ensure stale service workers / caches never block updated Cloud UI assets
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(regs => {
        for (const reg of regs) {
          if (!reg.scope || reg.scope.includes('/fleet-ui')) reg.unregister().catch(() => {});
        }
      }).catch(() => {});
    }
    if (root.caches?.keys) {
      root.caches.keys().then(keys => {
        for (const key of keys) {
          if (/^fleet-/i.test(key)) root.caches.delete(key).catch(() => {});
        }
      }).catch(() => {});
    }
  } catch {}

  const ICON_PATHS = {
    'layout-grid': 'M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z',
    'droplet': 'M12 2.7 5.6 9.8a8 8 0 1 0 12.8 0Z',
    'check-circle': 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0Z M8 12l2.5 2.5L16 9',
    'gauge': 'm12 14 4-4M3.34 19a10 10 0 1 1 17.32 0',
    'wrench': 'M14.7 6.3a1 1 0 0 0 0 1.4l1.6 1.6a1 1 0 0 0 1.4 0l3.77-3.77a6 6 0 0 1-7.94 7.94l-6.91 6.91a2.12 2.12 0 0 1-3-3l6.91-6.91a6 6 0 0 1 7.94-7.94l-3.76 3.76Z',
    'receipt-text': 'M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z M14 8H8 M16 12H8 M13 16H8',
    'menu': 'M4 6h16M4 12h16M4 18h16',
    'bar-chart-3': 'M3 3v18h18M18 17V9M13 17V5M8 17v-3',
    'settings': 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'lock': 'M5 11h14v10H5z M7 11V7a5 5 0 0 1 10 0v4',
    'file-down': 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z M14 2v4a2 2 0 0 0 2 2h4 M12 18v-6 M9 15l3 3 3-3',
    'clipboard-list': 'M9 4h6v3H9z M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2 M12 11h4 M12 16h4 M8 11h.01 M8 16h.01',
    'chevron-left': 'm15 18-6-6 6-6',
    'chevron-right': 'm9 18 6-6-6-6',
    'more-vertical': 'M12 5h.01M12 12h.01M12 19h.01',
    'x': 'M18 6 6 18M6 6l12 12',
    'plus': 'M5 12h14M12 5v14',
    'alert-circle': 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M12 8v4 M12 16h.01',
    'clock': 'M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20Z M12 6v6l4 2',
    'panel-left': 'M3 5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z M9 3v18',
    'eye': 'M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z M12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z',
    'download': 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4 M7 10l5 5 5-5 M12 15V3',
    'pencil': 'M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z',
    'trash': 'M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2'
  };

  function svgIcon(name, cls) {
    const raw = ICON_PATHS[name] || ICON_PATHS['layout-grid'];
    const paths = raw.split(/\s+(?=M)/).map(d => `<path d="${d}"/>`).join('');
    return `<svg class="sb-icon${cls ? ' ' + cls : ''}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`;
  }

  function iconBox(name) {
    return `<span class="sb-icon-box" aria-hidden="true">${svgIcon(name)}</span>`;
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  // --- Lifecycle & History Overrides (Mockup 05 — visible bullets, NO collapse, full #150/#158 contracts) ---
  function confirmedWorkMarkup(rows, escape) {
    const groups = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row?.label !== 'string' || !row.label.trim()) continue;
      const key = row.label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el');
      if (!groups.has(key)) groups.set(key, { label: row.label, ids: new Set(), sources: new Map() });
      const { ids, sources } = groups.get(key);
      if (row.id) ids.add(row.id);
      const provenance = Array.isArray(row.provenance) ? row.provenance : [];
      for (const source of provenance) {
        if (source?.source === 'invoice' && source.invoiceId && source.documentId) {
          const identity = JSON.stringify([source.invoiceId, source.documentId, source.lineIndex]);
          sources.set(identity, source);
        }
      }
      if (row.manual === true || provenance.some(source => source?.source === 'manual')) sources.set('manual', null);
    }
    if (!groups.size) return '';
    const bullets = Array.from(groups.values(), ({ label, ids, sources }) => {
      const evidence = Array.from(sources.values(), source => {
        if (!source) return '<li>Χειροκίνητη καταχώρηση</li>';
        const line = Number.isSafeInteger(source.lineIndex) && source.lineIndex >= 0 ? ' · γραμμή ' + (source.lineIndex + 1) : '';
        const quantity = source.quantity ? ' · ποσότητα ' + escape(String(source.quantity)) : '';
        return '<li data-invoice-id="' + escape(source.invoiceId) + '" data-document-id="' + escape(source.documentId) +
          '">Τιμολόγιο' + line + quantity + '</li>';
      }).join('');
      return '<li data-confirmed-work="' + escape(JSON.stringify([...ids])) + '">' + svgIcon('check-circle', 'sb-confirmed-icon') + escape(label) +
        (evidence ? '<details class="pt-work-evidence"><summary>Πηγές</summary><ul>' + evidence + '</ul></details>' : '') + '</li>';
    }).join('');
    return '<p class="sb-work-heading"><strong>Επιβεβαιωμένες εργασίες</strong></p><ul class="service-task-list pt-confirmed-work">' + bullets + '</ul>';
  }

  root.FleetPremiumLifecycle = (entry, escape, { bikeId, canWrite } = {}) => {
    if (!Object.hasOwn(entry, 'lifecycle')) return '';
    const phases = {
      planned: 'Προγραμματίστηκε',
      in_workshop: 'Στο συνεργείο',
      received: 'Παραλήφθηκε · αναμονή τιμολογίου',
      completed: 'Ολοκληρώθηκε'
    };
    const phase = Object.hasOwn(phases, entry.lifecycle) ? phases[entry.lifecycle] : '';
    const unconfirmedWork = rows => {
      if (!Array.isArray(rows)) return '';
      const confirmedKeys = new Set(
        (Array.isArray(entry.confirmedWork) ? entry.confirmedWork : [])
          .map(r => typeof r?.label === 'string' ? r.label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el') : '')
          .filter(Boolean)
      );
      const items = rows
        .filter(row => typeof row === 'string' && row.trim() && !confirmedKeys.has(row.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el')))
        .map(row => '<li>' + escape(row) + '</li>')
        .join('');
      return items ? '<div class="sb-requested-block"><p class="sb-requested-label"><strong>Ζητήθηκαν</strong> (μη επιβεβαιωμένες ακόμη)</p><ul class="sb-requested-list">' + items + '</ul></div>' : '';
    };
    const recordedDate = (label, value) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
      const [year, month, day] = value.slice(0, 10).split('-');
      return '<p class="sb-lifecycle-date">' + label + ' <time datetime="' + escape(value.slice(0, 10)) + '">' + day + '/' + month + '/' + year + '</time></p>';
    };
    const send = entry.workshopPhase === 'planned';
    const receive = entry.workshopPhase === 'in_workshop';
    const control = canWrite === true && bikeId && entry.id && Number.isSafeInteger(entry.cloudRevision) && (send || receive)
      ? '<form class="pt-lifecycle-form" data-service-lifecycle="' + (send ? 'send' : 'receive') + '" data-bike-id="' + escape(bikeId) +
        '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">' +
        '<label>Ημερομηνία ' + (send ? 'αποστολής' : 'παραλαβής') + ' <input name="date" type="date" required></label>' +
        (send ? '<label>Χιλιόμετρα <input name="km" type="number" min="0" max="2000000000" required></label>' : '') +
        '<button type="submit" class="pt-secondary">' + (send ? 'Καταχώρηση αποστολής' : 'Καταχώρηση παραλαβής') + '</button></form>' : '';

    const timeline = recordedDate('Αποστολή στο συνεργείο', entry.sentOn) +
      recordedDate('Παραλαβή', entry.receivedOn) +
      recordedDate('Καταχώρηση τιμολογίου', entry.invoiceRecordedAt);
    const body = confirmedWorkMarkup(entry.confirmedWork, escape) +
      unconfirmedWork(entry.requestedWork) +
      timeline +
      control;
    if (!phase && !body) return '';
    return '<div class="pt-lifecycle">' +
      (phase ? '<div class="sb-history-badges"><span class="pt-lifecycle-state">' + escape(phase) + '</span></div>' : '') +
      body +
      '</div>';
  };

  root.FleetPremiumQueue = Object.freeze({
    history(data, retryMarkup, escape) {
      const failed = ['error', 'cancelled', 'delayed'].includes(data.qrProcessingStatus);
      const stage = data.qrProcessingError || data.qrProcessingStage || 'Στην ουρά';
      return '<div class="history-documents"><div class="sb-queue-card" data-tone="' + (failed ? 'error' : 'neutral') + '"><strong>' +
        (failed ? 'Χρειάζεται έλεγχος' : 'Κατάσταση τιμολογίου') + '</strong><span>' +
        escape(stage) + '</span>' + retryMarkup + '</div></div>';
    }
  });

  const historyIcons = { major: 'wrench', oil: 'droplet', repair: 'settings', mileage: 'gauge', service: 'wrench' };

  root.FleetPremiumHistory = (target, markup) => {
    target.innerHTML = markup;
    target.querySelectorAll('.history-entry').forEach(entry => {
      const content = entry.querySelector('.history-content');
      const icon = entry.querySelector('.history-icon');
      const top = content?.querySelector('.history-top');
      const km = content?.querySelector('.history-km');
      const time = top?.querySelector('time');
      const title = top?.querySelector('strong');
      if (!content || !icon || !top || !km || !time || !title) return;

      icon.innerHTML = svgIcon(historyIcons[entry.dataset.historyCategory]);
      const header = doc.createElement('header');
      header.className = 'sb-history-header';
      const heading = doc.createElement('div');
      heading.className = 'sb-history-heading';
      const meta = doc.createElement('div');
      meta.className = 'sb-history-head-meta';
      meta.append(time, km);
      heading.append(title, meta);
      header.append(icon, heading);
      const cost = content.querySelector('.history-cost');
      if (cost) {
        cost.classList.add('sb-history-cost');
        cost.querySelector('strong')?.classList.add('sb-visually-hidden');
        header.append(cost);
      }
      entry.prepend(header);
      top.remove();

      // Add crisp divider before tasks/content if bullets or workshop exist
      const taskList = content.querySelector('.service-task-list');
      const lifecycle = content.querySelector('.pt-lifecycle');
      const firstBody = lifecycle || taskList || content.querySelector('.history-workshop');
      if (firstBody) {
        const div = doc.createElement('hr');
        div.className = 'sb-divider';
        firstBody.before(div);
      }

      // Style invoice & footer action buttons cleanly without emoji glyphs
      entry.querySelectorAll('.document-button').forEach(btn => {
        btn.textContent = btn.textContent.replace(/^📎\s*/, '').trim();
        btn.prepend(svgIconToNode('eye'));
      });
      entry.querySelectorAll('.document-download-button').forEach(btn => {
        if (!btn.querySelector('svg')) {
          btn.textContent = '';
          btn.append(svgIconToNode('download'), doc.createTextNode(' Λήψη'));
        }
      });
      entry.querySelectorAll('[data-edit-history]').forEach(btn => {
        if (!btn.querySelector('svg')) {
          btn.textContent = '';
          btn.append(svgIconToNode('pencil'), doc.createTextNode(' Επεξεργασία'));
        }
      });

      const documents = content.querySelectorAll('.history-documents');
      const actions = content.querySelector('.history-entry-actions');
      if (documents.length || actions) {
        const footer = doc.createElement('div');
        footer.className = 'sb-history-footer';
        footer.append(...documents);
        if (actions) footer.append(actions);
        content.append(footer);
      }
    });
  };

  function svgIconToNode(name) {
    const tmp = doc.createElement('span');
    tmp.innerHTML = svgIcon(name);
    return tmp.firstElementChild;
  }

  function install() {
    const shell = doc.getElementById('cloudFleetShell');
    const app = doc.getElementById('app');
    if (!shell || !app || doc.getElementById('sbSidebar')) return;

    // Persist collapsed sidebar state cleanly on desktop
    if (localStorage.getItem('fleet-sb-collapsed') === 'true') {
      html.dataset.sbCollapsed = 'true';
    }

    let currentSection = 'fleet';
    let fleetFilter = 'all';
    let fleetSort = 'alpha';
    let fleetView = localStorage.getItem('fleet-sb-view') === 'table' ? 'table' : 'tiles';

    // --- 1. Desktop Collapsible Sidebar ---
    const sidebar = doc.createElement('aside');
    sidebar.id = 'sbSidebar';
    sidebar.className = 'sb-sidebar';
    sidebar.setAttribute('aria-label', 'Πλοήγηση στόλου');
    sidebar.innerHTML = `
      <div class="sb-sidebar-brand">
        <div class="sb-brand-badge" aria-hidden="true">FC</div>
        <div class="sb-brand-copy">
          <strong>Fleet Control</strong>
          <small>Διαχείριση στόλου</small>
        </div>
        <button type="button" class="sb-collapse-btn" id="sbCollapseToggle" aria-label="Ελαχιστοποίηση μενού">${svgIcon('panel-left')}</button>
      </div>
      <nav class="sb-sidebar-nav" aria-label="Κύριες ενότητες">
        ${navButtonMarkup('fleet', 'layout-grid', 'Μηχανάκια', 'Προβολή ολόκληρου του στόλου', true)}
        ${navButtonMarkup('kilometers', 'gauge', 'Ενημέρωση χιλιομέτρων', 'Γρήγορη καταχώριση', false)}
        ${navButtonMarkup('service', 'wrench', 'Service', 'Συνεργείο και συντήρηση', false)}
        ${navButtonMarkup('invoices', 'receipt-text', 'Τιμολόγια', 'Σάρωση και επεξεργασία', false)}
        ${navButtonMarkup('cost', 'bar-chart-3', 'Οικονομικά', 'Κόστος συντήρησης', false)}
      </nav>
      <div class="sb-sidebar-footer">
        <div id="sbPreviewChip" class="sb-preview-chip" hidden></div>
        <div id="sbSyncMirror" class="sb-sync-pill" data-state="syncing" role="status" aria-live="polite">
          <span class="sb-sync-dot" aria-hidden="true"></span>
          <span class="sb-sync-text">Σύνδεση…</span>
        </div>
        <button type="button" class="sb-nav-item" data-sb-action="settings">
          ${iconBox('settings')}
          <span class="sb-nav-copy"><strong>Ρυθμίσεις</strong><small>PIN, σύνδεση &amp; εργαλεία</small></span>
        </button>
        <button type="button" class="sb-nav-item" data-sb-action="lock">
          ${iconBox('lock')}
          <span class="sb-nav-copy"><strong id="sbSidebarLockLabel">Κλείδωμα / Πρόσβαση</strong><small id="sbSidebarLockMeta">Μόνο προβολή</small></span>
        </button>
      </div>`;
    shell.prepend(sidebar);

    // --- 2. Mobile 5-Tab Bottom Navigation (Mockup 04) ---
    const bottomNav = doc.createElement('nav');
    bottomNav.id = 'sbBottomNav';
    bottomNav.className = 'sb-bottom-nav';
    bottomNav.setAttribute('aria-label', 'Κάτω μπάρα πλοήγησης');
    bottomNav.innerHTML = [
      ['fleet', 'layout-grid', 'Στόλος', true],
      ['kilometers', 'gauge', 'Χλμ.', false],
      ['service', 'wrench', 'Service', false],
      ['invoices', 'receipt-text', 'Τιμολόγια', false],
      ['menu', 'menu', 'Μενού', false]
    ].map(([id, ic, label, active]) =>
      `<button type="button" class="sb-bottom-tab${active ? ' active' : ''}" data-sb-route="${id}" aria-pressed="${active}">
        <span class="sb-bottom-icon">${svgIcon(ic)}</span>
        <span class="sb-bottom-label">${label}</span>
      </button>`
    ).join('');
    shell.append(bottomNav);

    // --- 3. Service Hub View (Mockup 09) ---
    const serviceHub = doc.createElement('section');
    serviceHub.id = 'sbServiceHub';
    serviceHub.className = 'view is-hidden sb-service-hub';
    serviceHub.setAttribute('aria-labelledby', 'sbServiceHubTitle');
    serviceHub.innerHTML = `
      <div class="sb-hub-header">
        <h2 id="sbServiceHubTitle">Ενότητα Service</h2>
        <p>Παρακολούθηση μηχανών που χρειάζονται συντήρηση, βρίσκονται στο συνεργείο ή ολοκληρώθηκαν.</p>
      </div>
      <div class="sb-hub-list">
        <button type="button" class="sb-hub-card" data-sb-hub="attention">
          ${iconBox('alert-circle')}
          <span class="sb-hub-copy">
            <strong>Χρειάζονται service</strong>
            <small>Πλησιάζουν ή έχουν ξεπεράσει τα χιλιόμετρα συντήρησης</small>
          </span>
          <span class="sb-hub-count" id="sbHubNeedCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-hub-card" data-sb-hub="workshop">
          ${iconBox('wrench')}
          <span class="sb-hub-copy">
            <strong>Στο συνεργείο</strong>
            <small>Μηχανάκια που έχουν σταλεί για επισκευή</small>
          </span>
          <span class="sb-hub-count" id="sbHubWorkshopCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-hub-card" data-sb-hub="completed">
          ${iconBox('clock')}
          <span class="sb-hub-copy">
            <strong>Ολοκληρωμένα service</strong>
            <small>Συγκεντρωτικό ιστορικό εργασιών</small>
          </span>
          <span class="sb-hub-count" id="sbHubDoneCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`;
    app.append(serviceHub);

    // --- 4. Dialogs: Main Menu (Mockup 02), Invoices, Settings, Detail Manage, Service Bucket ---
    const menuDialog = createDialog('sbMenuDialog', 'Fleet Control', 'Διαχείριση στόλου', `
      <div class="sb-sync-pill" id="sbMenuSyncPill" data-state="syncing" style="margin:8px 0 6px;">
        <span class="sb-sync-dot" aria-hidden="true"></span>
        <span class="sb-sync-text" id="sbMenuSyncText">Σύνδεση…</span>
      </div>
      <div class="sb-menu-list">
        ${menuRow('fleet', 'layout-grid', 'Μηχανάκια', 'Προβολή ολόκληρου του στόλου')}
        ${menuRow('kilometers', 'gauge', 'Ενημέρωση χιλιομέτρων', 'Γρήγορη καταχώριση')}
        ${menuRow('service', 'wrench', 'Service', 'Συνεργείο και συντήρηση')}
        ${menuRow('invoices', 'receipt-text', 'Τιμολόγια', 'Σάρωση και επεξεργασία')}
        ${menuRow('cost', 'bar-chart-3', 'Οικονομικά', 'Κόστος συντήρησης')}
        <hr class="sb-divider">
        ${menuActionRow('settings', 'settings', 'Ρυθμίσεις', 'PIN, σύνδεση, αντίγραφα & εργαλεία')}
        ${menuActionRow('lock', 'lock', 'Κλείδωμα εφαρμογής / Αποσύνδεση', 'Κατάσταση πρόσβασης')}
      </div>`);

    const invoicesDialog = createDialog('sbInvoicesDialog', 'Τιμολόγια', 'Σάρωση, εκκρεμότητες και μαζική λήψη', `
      <div class="sb-menu-list">
        <button type="button" class="sb-menu-row" data-sb-delegate-open-followup="missing">
          ${iconBox('receipt-text')}
          <span class="sb-menu-row-copy"><strong>Service χωρίς τιμολόγιο</strong><small>Προσθήκη QR/PDF ή δήλωση αιτιολογίας</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-open-followup="pending">
          ${iconBox('alert-circle')}
          <span class="sb-menu-row-copy"><strong>Εκκρεμότητες τιμολογίων</strong><small>Έλεγχος, OCR και νέα προσπάθεια αποστολής</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-ops="zip">
          ${iconBox('file-down')}
          <span class="sb-menu-row-copy"><strong>Λήψη τιμολογίων ZIP</strong><small>Ομαδοποίηση PDF ανά πινακίδα</small></span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`);

    const settingsDialog = createDialog('sbSettingsDialog', 'Ρυθμίσεις & Εργαλεία', 'Διαχείριση εφαρμογής, αντιγράφων και ιστορικού', `
      <div class="sb-menu-list">
        <button type="button" class="sb-menu-row" data-sb-click="pinSettingsButton">
          ${iconBox('lock')}
          <span class="sb-menu-row-copy"><strong>PIN διαδικτυακής έκδοσης</strong><small>Ορισμός ή αλλαγή PIN αλλαγών</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-click="connectionSettingsButton">
          ${iconBox('settings')}
          <span class="sb-menu-row-copy"><strong>Σύνδεση &amp; backup</strong><small>Server URL και άμεσο αντίγραφο</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-open-followup="mileage">
          ${iconBox('gauge')}
          <span class="sb-menu-row-copy"><strong>Έλεγχος ιστορικού χιλιομέτρων</strong><small>Εντοπισμός μικρότερων ενδείξεων</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-ops="trash">
          ${iconBox('trash')}
          <span class="sb-menu-row-copy"><strong>Κάδος service</strong><small>Ανάκτηση διαγραμμένων καταχωρήσεων</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-ops="diagnostics">
          ${iconBox('alert-circle')}
          <span class="sb-menu-row-copy"><strong>Διάγνωση προβλήματος</strong><small>Έλεγχος σύνδεσης και εκδόσεων</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-click="exportFleetButton">
          ${iconBox('file-down')}
          <span class="sb-menu-row-copy"><strong>Συγκεντρωτικό PDF στόλου</strong><small>Εξαγωγή ιστορικού σε ενιαίο PDF</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-click="addBikeButton">
          ${iconBox('plus')}
          <span class="sb-menu-row-copy"><strong>Νέο μηχανάκι</strong><small>Προσθήκη οχήματος στον στόλο</small></span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`);

    const detailManageDialog = createDialog('sbDetailManageDialog', 'Διαχείριση μηχανής', 'Ενέργειες οχήματος', `
      <div class="sb-menu-list">
        <button type="button" class="sb-menu-row" data-sb-manage="edit">
          ${iconBox('pencil')}
          <span class="sb-menu-row-copy"><strong>Επεξεργασία στοιχείων</strong><small>Πινακίδα, διάστημα και τελευταία αλλαγή λαδιών</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbDetailDeleteRow" data-sb-manage="delete">
          ${iconBox('trash')}
          <span class="sb-menu-row-copy"><strong style="color:var(--sb-danger);">Διαγραφή από τον στόλο</strong><small>Αφαίρεση με δυνατότητα ανάκτησης</small></span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`);

    const workshopDialog = createDialog('sbWorkshopDialog', 'Στο συνεργείο', 'Μηχανάκια που βρίσκονται αυτή τη στιγμή σε service', `
      <div id="sbWorkshopList" class="sb-menu-list"></div>`);

    // --- 5. Home Fleet Toolbar & Table View ---
    const bikeList = doc.getElementById('bikeList');
    const fleetSearchWrap = doc.querySelector('.ui-fleet-search');
    if (bikeList && fleetSearchWrap) {
      const controls = doc.createElement('div');
      controls.className = 'sb-fleet-controls';
      controls.innerHTML = `
        <div class="sb-filter-group" role="group" aria-label="Φίλτρα κατάστασης">
          <button type="button" class="sb-chip-btn active" data-sb-filter="all" aria-pressed="true">Όλα</button>
          <button type="button" class="sb-chip-btn" data-sb-filter="ok" aria-pressed="false">Κανονικά</button>
          <button type="button" class="sb-chip-btn" data-sb-filter="attention" aria-pressed="false">Πλησιάζει</button>
          <button type="button" class="sb-chip-btn" data-sb-filter="urgent" aria-pressed="false">Άμεσα</button>
        </div>
        <div class="sb-view-group" role="group" aria-label="Προβολή και ταξινόμηση">
          <button type="button" class="sb-chip-btn" id="sbSortToggle" aria-pressed="false">Ταξινόμηση: Α–Ω</button>
          <button type="button" class="sb-chip-btn active" data-sb-view="tiles" aria-label="Πλέγμα">${svgIcon('layout-grid')}</button>
          <button type="button" class="sb-chip-btn" data-sb-view="table" aria-label="Λίστα">${svgIcon('clipboard-list')}</button>
        </div>`;
      fleetSearchWrap.after(controls);

      const tableWrap = doc.createElement('div');
      tableWrap.id = 'sbFleetTableWrap';
      tableWrap.className = 'sb-table-wrap';
      tableWrap.hidden = fleetView !== 'table';
      tableWrap.innerHTML = `<table class="sb-table" aria-label="Πίνακας στόλου">
        <thead><tr><th>Πινακίδα</th><th>Τρέχοντα</th><th>Επόμενο service</th><th>Υπόλοιπο</th><th>Κατάσταση</th></tr></thead>
        <tbody id="sbFleetTableBody"></tbody>
      </table>`;
      bikeList.after(tableWrap);

      html.dataset.fleetView = fleetView;
      controls.querySelectorAll('[data-sb-view]').forEach(btn => {
        const active = btn.dataset.sbView === fleetView;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', String(active));
      });

      controls.addEventListener('click', e => {
        const fBtn = e.target.closest('[data-sb-filter]');
        if (fBtn) {
          fleetFilter = fBtn.dataset.sbFilter;
          controls.querySelectorAll('[data-sb-filter]').forEach(button => {
            button.classList.toggle('active', button === fBtn);
            button.setAttribute('aria-pressed', String(button === fBtn));
          });
          applyFleetControls();
          return;
        }
        const vBtn = e.target.closest('[data-sb-view]');
        if (vBtn) {
          fleetView = vBtn.dataset.sbView;
          html.dataset.fleetView = fleetView;
          try { localStorage.setItem('fleet-sb-view', fleetView); } catch {}
          controls.querySelectorAll('[data-sb-view]').forEach(button => {
            button.classList.toggle('active', button === vBtn);
            button.setAttribute('aria-pressed', String(button === vBtn));
          });
          tableWrap.hidden = fleetView !== 'table';
          applyFleetControls();
          return;
        }
        if (e.target.closest('#sbSortToggle')) {
          fleetSort = fleetSort === 'alpha' ? 'urgent' : 'alpha';
          const btn = controls.querySelector('#sbSortToggle');
          btn.textContent = fleetSort === 'alpha' ? 'Ταξινόμηση: Α–Ω' : 'Ταξινόμηση: Επείγοντα';
          btn.setAttribute('aria-pressed', String(fleetSort === 'urgent'));
          applyFleetControls();
        }
      });
    }

    const homeIntro = doc.querySelector('#homeView .fleet-page-intro');
    if (homeIntro) {
      const brand = svgIconToNode('layout-grid');
      brand.classList.add('sb-home-brand-icon');
      homeIntro.prepend(brand);
    }
    const mileageAlert = doc.getElementById('mileageCheckAlert');
    if (mileageAlert) {
      const icon = mileageAlert.querySelector('.alert-symbol');
      if (icon) icon.replaceChildren(svgIconToNode('gauge'));
      const arrow = svgIconToNode('chevron-right');
      arrow.classList.add('sb-mileage-arrow');
      mileageAlert.append(arrow);
    }

    const overviewIcons = { all: 'layout-grid', ok: 'check-circle', attention: 'clock', overdue: 'alert-circle' };
    doc.querySelectorAll('.overview-stat[data-overview-filter]').forEach(card => {
      const icon = card.querySelector('.overview-stat-icon');
      if (icon) icon.innerHTML = svgIcon(overviewIcons[card.dataset.overviewFilter]);
    });
    const majorServiceIcon = doc.querySelector('.major-service-symbol');
    if (majorServiceIcon) majorServiceIcon.innerHTML = svgIcon('wrench');

    const observedCards = new Set();
    const perimObserver = root.ResizeObserver
      ? new root.ResizeObserver(entries => {
          for (const { target } of entries) {
            const svg = target.querySelector('.sb-perimeter');
            const { width, height } = target.getBoundingClientRect();
            if (!svg || width < 5 || height < 5) continue;
            svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
            svg.querySelectorAll('rect').forEach(rect => {
              rect.setAttribute('width', String(width - 4));
              rect.setAttribute('height', String(height - 4));
            });
          }
        })
      : null;

    function syncPerimeterObservers(cards) {
      if (!perimObserver) return;
      const current = new Set(cards);
      for (const card of observedCards) {
        if (current.has(card)) continue;
        perimObserver.unobserve(card);
        observedCards.delete(card);
      }
      for (const card of current) {
        if (observedCards.has(card)) continue;
        perimObserver.observe(card, { box: 'border-box' });
        observedCards.add(card);
      }
    }

    let bikeListObserver = null;
    const observeBikeList = () => {
      if (bikeListObserver && bikeList) {
        bikeListObserver.observe(bikeList, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-ui-filtered'] });
      }
    };

    function applyFleetControls() {
      if (!bikeList) return;
      bikeListObserver?.disconnect();
      try {
        const cards = Array.from(bikeList.querySelectorAll('.bike-card'));
        // Sort cards only when order actually differs (avoids childList churn)
        if (cards.length > 1) {
          const sorted = cards.slice().sort((a, b) => {
            if (fleetSort === 'urgent') {
              const ra = Number(a.dataset.sbRemaining ?? 999999);
              const rb = Number(b.dataset.sbRemaining ?? 999999);
              if (ra !== rb) return ra - rb;
            }
            const na = a.querySelector('h3')?.textContent || '';
            const nb = b.querySelector('h3')?.textContent || '';
            return na.localeCompare(nb, 'el', { numeric: true });
          });
          sorted.forEach((c, idx) => {
            if (bikeList.children[idx] !== c) {
              bikeList.insertBefore(c, bikeList.children[idx] || null);
            }
          });
        }

        const tbody = doc.getElementById('sbFleetTableBody');
        const rows = [];
        let shown = 0;

        bikeList.querySelectorAll('.bike-card').forEach(card => {
          const st = card.dataset.status || 'ok';
          const matchFilter = fleetFilter === 'all'
            || (fleetFilter === 'ok' && st === 'ok')
            || (fleetFilter === 'attention' && st === 'soon')
            || (fleetFilter === 'urgent' && (st === 'urgent' || st === 'overdue'));
          const nextHidden = String(!matchFilter);
          if (card.dataset.sbHidden !== nextHidden) card.dataset.sbHidden = nextHidden;
          const visible = card.dataset.uiFiltered !== 'true' && nextHidden !== 'true';
          if (visible) {
            shown++;
            if (tbody && fleetView === 'table') {
              const plate = card.querySelector('h3')?.textContent || '';
              const cur = Number(card.dataset.sbCurrentKm || 0).toLocaleString('el-GR') + ' χλμ.';
              const nxt = Number(card.dataset.sbNextKm || 0).toLocaleString('el-GR') + ' χλμ.';
              const rem = Number(card.dataset.sbRemaining || 0);
              const remText = rem < 0 ? 'Πέρασε ' + Math.abs(rem).toLocaleString('el-GR') + ' χλμ.' : rem.toLocaleString('el-GR') + ' χλμ.';
              const stateBadge = card.querySelector('.sb-tile-state')?.textContent || (st === 'overdue' ? 'Εκπρόθεσμο' : (st === 'soon' || st === 'urgent' ? 'Πλησιάζει' : 'Κανονικό'));
              rows.push(`<tr data-bike-row="${esc(card.dataset.bikeId)}" tabindex="0">
                <td class="sb-table-plate">${esc(plate)}</td>
                <td>${esc(cur)}</td>
                <td>${esc(nxt)}</td>
                <td>${esc(remText)}</td>
                <td><span class="sb-status-pill ${esc(st)}">${esc(stateBadge)}</span></td>
              </tr>`);
            }
          }
        });

        if (tbody && fleetView === 'table') {
          const markup = rows.length ? rows.join('') : '<tr><td colspan="5" style="text-align:center;color:var(--sb-muted);">Δεν βρέθηκαν μηχανάκια με αυτά τα φίλτρα.</td></tr>';
          if (tbody.innerHTML !== markup) tbody.innerHTML = markup;
        }
        const empty = doc.getElementById('uiFleetSearchEmpty');
        if (empty && !doc.getElementById('uiFleetSearch')?.value) {
          empty.hidden = shown > 0 || cards.length === 0;
        }
        syncPerimeterObservers(cards);
        updateServiceHubCounts();
      } finally {
        observeBikeList();
      }
    }

    const tableBody = doc.getElementById('sbFleetTableBody');
    tableBody?.addEventListener('click', e => {
      const tr = e.target.closest('[data-bike-row]');
      if (tr) bikeList?.querySelector(`.bike-card[data-bike-id="${CSS.escape(tr.dataset.bikeRow)}"]`)?.click();
    });
    tableBody?.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') {
        const tr = e.target.closest('[data-bike-row]');
        if (tr) {
          e.preventDefault();
          bikeList?.querySelector(`.bike-card[data-bike-id="${CSS.escape(tr.dataset.bikeRow)}"]`)?.click();
        }
      }
    });

    if (bikeList) {
      let scheduled = false;
      bikeListObserver = new MutationObserver(() => {
        if (scheduled) return;
        scheduled = true;
        Promise.resolve().then(() => {
          scheduled = false;
          applyFleetControls();
        });
      });
      applyFleetControls();
    }

    // --- 6. Detail Header, Tabs (incl. Συντήρηση), Ring Gauge, 2x2 Actions & Notes (Mockups 03, 06, 07) ---
    const detailNav = doc.querySelector('#detailView .detail-nav');
    const detailName = doc.getElementById('detailName');
    if (detailNav && detailName && !doc.getElementById('sbDetailKm')) {
      const kmSub = doc.createElement('span');
      kmSub.id = 'sbDetailKm';
      kmSub.className = 'sb-detail-km-sub';
      kmSub.textContent = '—';
      detailName.after(kmSub);

      const menuBtn = doc.createElement('button');
      menuBtn.id = 'sbDetailMenuButton';
      menuBtn.type = 'button';
      menuBtn.className = 'round-button';
      menuBtn.setAttribute('aria-label', 'Μενού διαχείρισης μηχανής');
      menuBtn.innerHTML = svgIcon('more-vertical');
      detailNav.append(menuBtn);
      menuBtn.addEventListener('click', () => {
        const archiveBtn = doc.getElementById('detailArchiveButton');
        const deleteRow = doc.getElementById('sbDetailDeleteRow');
        if (deleteRow) deleteRow.hidden = !archiveBtn || archiveBtn.classList.contains('is-hidden');
        detailManageDialog.showModal();
      });
    }

    // Wrap FleetUI.setBikeTab cleanly to add Συντήρηση tab
    const detailTabs = doc.querySelector('#detailView .ui-bike-tabs');
    if (detailTabs && !detailTabs.querySelector('[data-ui-bike-tab="maintenance"]')) {
      const sumTab = detailTabs.querySelector('[data-ui-bike-tab="summary"]');
      if (sumTab) sumTab.textContent = 'Επισκόπηση';
      const filesTab = detailTabs.querySelector('[data-ui-bike-tab="files"]');
      const maintTab = doc.createElement('button');
      maintTab.type = 'button';
      maintTab.dataset.uiBikeTab = 'maintenance';
      maintTab.setAttribute('aria-pressed', 'false');
      maintTab.textContent = 'Συντήρηση';
      if (filesTab) filesTab.before(maintTab); else detailTabs.append(maintTab);

      const filesPanel = doc.querySelector('[data-ui-bike-panel="files"]');
      const maintPanel = doc.createElement('section');
      maintPanel.id = 'sbBikeMaintenance';
      maintPanel.className = 'ui-bike-panel';
      maintPanel.dataset.uiBikePanel = 'maintenance';
      maintPanel.hidden = true;
      maintPanel.innerHTML = `
        <div class="sb-card-header" style="margin-bottom:12px;">
          <div class="sb-card-header-copy">
            <h2>Συντήρηση ανά εργασία</h2>
            <small>Εκτίμηση κύκλων συντήρησης βάσει ιστορικού και χιλιομέτρων</small>
          </div>
          <button type="button" class="secondary-button" id="sbEditPlansBtn">${svgIcon('settings')} Όρια</button>
        </div>
        <div id="sbMaintList" class="sb-maint-grid"></div>`;
      if (filesPanel) filesPanel.before(maintPanel);

      doc.getElementById('sbEditPlansBtn')?.addEventListener('click', () => {
        root.FleetSlateData?.openMaintenance();
      });

      const origSetBikeTab = root.FleetUI?.setBikeTab;
      const origSetBikeContext = root.FleetUI?.setBikeContext;
      if (root.FleetUI && typeof origSetBikeTab === 'function') {
        let activeTab = root.FleetUI.currentBikeTab?.() || 'summary';
        root.FleetUI.setBikeTab = (name, move = true) => {
          if (name === 'maintenance') {
            activeTab = 'maintenance';
            doc.querySelectorAll('[data-ui-bike-panel]').forEach(p => { p.hidden = p.dataset.uiBikePanel !== 'maintenance'; });
            doc.querySelectorAll('[data-ui-bike-tab]').forEach(b => {
              const on = b.dataset.uiBikeTab === 'maintenance';
              b.classList.toggle('active', on);
              b.setAttribute('aria-pressed', String(on));
            });
            renderMaintenancePanel().catch(() => {});
            return;
          }
          activeTab = name;
          maintPanel.hidden = true;
          maintTab.classList.remove('active');
          maintTab.setAttribute('aria-pressed', 'false');
          origSetBikeTab(name, move);
        };
        if (typeof origSetBikeContext === 'function') {
          root.FleetUI.setBikeContext = id => {
            origSetBikeContext(id);
            activeTab = root.FleetUI.currentBikeTab?.() || 'summary';
            maintPanel.hidden = activeTab !== 'maintenance';
            maintTab.classList.toggle('active', activeTab === 'maintenance');
            maintTab.setAttribute('aria-pressed', String(activeTab === 'maintenance'));
          };
        }
        detailTabs.addEventListener('click', e => {
          const b = e.target.closest('[data-ui-bike-tab]');
          if (!b) return;
          root.FleetUI.setBikeTab(b.dataset.uiBikeTab);
        });
        root.FleetUI.currentBikeTab = () => activeTab;
      }
    }

    async function renderMaintenancePanel() {
      const list = doc.getElementById('sbMaintList');
      const id = root.FleetSlateData?.getActiveBikeId?.();
      if (!list || !id) return;
      let bike = root.FleetSlateData.getPreparedBike?.(id);
      if (!bike) {
        list.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση στοιχείων συντήρησης…</p>';
        try {
          bike = await root.FleetSlateData.loadBikeRecord(id);
        } catch (err) {
          list.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Δεν φορτώθηκε η συντήρηση.')}</p>`;
          return;
        }
      }
      const rows = root.FleetServiceModel?.maintenance?.(bike) || [];
      if (!rows.length) {
        list.innerHTML = '<p style="color:var(--sb-muted);">Δεν έχουν οριστεί εργασίες συντήρησης.</p>';
        return;
      }
      list.innerHTML = rows.map(item => {
        const badgeText = item.status === 'overdue' ? 'Εκπρόθεσμο'
          : item.status === 'soon' ? 'Πλησιάζει'
          : item.status === 'ok' ? 'Εντάξει' : 'Χωρίς όριο';
        const sub = item.remainingKm != null
          ? (item.remainingKm < 0 ? `Πέρασε ${Math.abs(item.remainingKm).toLocaleString('el-GR')} χλμ.` : `Απομένουν ${item.remainingKm.toLocaleString('el-GR')} χλμ.`)
          : item.lastDate ? `Τελευταίο: ${item.lastDate.split('-').reverse().join('/')}` : 'Δεν έχει καταχωριστεί';
        return `<div class="sb-maint-card"><div><strong>${esc(item.name || item.title)}</strong><small>${esc(sub)}</small></div><span class="sb-status-pill ${esc(item.status || 'ok')}">${badgeText}</span></div>`;
      }).join('');
    }

    // Wrap #detailStatusCard hero row + SVG circular gauge (Mockup 06)
    const statusCard = doc.getElementById('detailStatusCard');
    const primaryMetric = statusCard?.querySelector('.detail-primary-metric');
    if (statusCard && primaryMetric && !doc.getElementById('sbDetailRing')) {
      const hero = doc.createElement('div');
      hero.className = 'sb-summary-hero';
      primaryMetric.before(hero);
      hero.append(primaryMetric);

      const ringWrap = doc.createElement('div');
      ringWrap.id = 'sbDetailRing';
      ringWrap.innerHTML = `<svg class="sb-summary-ring" viewBox="0 0 84 84" aria-hidden="true">
        <circle class="sb-summary-ring-track" cx="42" cy="42" r="34"/>
        <circle id="sbSummaryRingFill" class="sb-summary-ring-fill" cx="42" cy="42" r="34" pathLength="100" stroke-dasharray="0 100" transform="rotate(-90 42 42)"/>
        <text id="sbSummaryRingNum" class="sb-summary-ring-value" x="42" y="40" text-anchor="middle">—</text>
        <text class="sb-summary-ring-unit" x="42" y="55" text-anchor="middle">χλμ.</text>
      </svg>`;
      hero.append(ringWrap);

      const syncSummaryWidgets = () => {
        const curKmText = doc.getElementById('detailCurrentKm')?.textContent || '—';
        const kmSub = doc.getElementById('sbDetailKm');
        if (kmSub && kmSub.textContent !== curKmText) kmSub.textContent = curKmText;

        const bike = root.FleetSlateData?.getBike?.(root.FleetSlateData?.getActiveBikeId?.());
        const ringNum = doc.getElementById('sbSummaryRingNum');
        const ringFill = doc.getElementById('sbSummaryRingFill');
        if (!ringNum || !ringFill) return;
        if (bike) {
          const st = root.FleetSlateData.getStatus(bike);
          const interval = Math.max(1, Number(bike.intervalKm) || 0);
          const pct = st.key === 'overdue' ? 100
            : Math.max(0, Math.min(100, Math.round(((Number(bike.currentKm) - Number(bike.nextServiceKm) + interval) / interval) * 100))) || 0;
          const rem = Math.abs(Math.round(Number(st.remainingKm) || 0)).toLocaleString('el-GR');
          const dash = `${pct} 100`;
          if (ringNum.textContent !== rem) ringNum.textContent = rem;
          if (ringFill.getAttribute('stroke-dasharray') !== dash) ringFill.setAttribute('stroke-dasharray', dash);
        }
      };

      const summaryObs = new MutationObserver(syncSummaryWidgets);
      summaryObs.observe(statusCard, { attributes: true, attributeFilter: ['class'] });
      const curKmEl = doc.getElementById('detailCurrentKm');
      const remKmEl = doc.getElementById('detailRemaining');
      if (curKmEl) summaryObs.observe(curKmEl, { childList: true, characterData: true, subtree: true });
      if (remKmEl) summaryObs.observe(remKmEl, { childList: true, characterData: true, subtree: true });
      syncSummaryWidgets();
    }

    // Refine 2x2 .detail-actions icons & wording (Mockup 07)
    const expBtn = doc.getElementById('detailExportButton');
    if (expBtn && !expBtn.querySelector('.sb-icon')) {
      expBtn.innerHTML = `${svgIcon('file-down')} Εξαγωγή PDF`;
    }
    const checkBtn = doc.getElementById('detailCheckButton');
    if (checkBtn) {
      checkBtn.innerHTML = `${svgIcon('gauge')} Ενημέρωση χλμ.`;
    }
    const svcBtn = doc.getElementById('detailServiceButton');
    if (svcBtn) {
      svcBtn.setAttribute('aria-label', 'Νέο σέρβις');
      svcBtn.innerHTML = `${svgIcon('wrench')} Νέο service`;
    }

    // Latest Service card header & history shortcut relocation (Mockup 07)
    const latestCard = doc.getElementById('detailLatestService')?.closest('.next-service-card');
    if (latestCard && !latestCard.querySelector('.sb-card-header')) {
      const h2 = latestCard.querySelector('h2');
      const header = doc.createElement('div');
      header.className = 'sb-card-header';
      header.innerHTML = `${iconBox('wrench')}<div class="sb-card-header-copy"></div>`;
      if (h2) header.querySelector('.sb-card-header-copy').append(h2);
      const sub = doc.createElement('div');
      sub.id = 'sbLatestMeta';
      sub.className = 'sb-latest-meta';
      header.querySelector('.sb-card-header-copy').append(sub);
      const div = doc.createElement('hr');
      div.className = 'sb-divider';
      latestCard.prepend(header, div);

      const shortcut = doc.querySelector('.ui-bike-history-shortcut');
      if (shortcut) latestCard.append(shortcut);

      const latestEl = doc.getElementById('detailLatestService');
      const syncLatestMeta = () => {
        const strong = latestEl.querySelector(':scope > p > strong');
        if (strong) {
          sub.textContent = strong.textContent;
          strong.parentElement.style.display = 'none';
        } else {
          sub.textContent = '';
        }
      };
      new MutationObserver(syncLatestMeta).observe(latestEl, { childList: true });
      syncLatestMeta();
    }

    // Next Service Notes card header & compact '+' button (Mockup 07)
    const notesHeader = doc.querySelector('#nextServiceCard > header');
    if (notesHeader && !notesHeader.querySelector('.sb-icon-box')) {
      const box = svgIconNodeFromHtml(iconBox('clipboard-list'));
      notesHeader.prepend(box);
      const saveBtn = doc.getElementById('nextServiceSave');
      if (saveBtn) {
        saveBtn.setAttribute('aria-label', 'Προσθήκη στη λίστα');
        saveBtn.innerHTML = svgIcon('plus');
      }
      const addInput = doc.getElementById('nextServiceAdd');
      if (addInput) {
        addInput.placeholder = 'Προσθήκη εργασίας...';
        addInput.rows = 1;
        addInput.addEventListener('keydown', e => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            saveBtn?.click();
          }
        });
      }
    }

    // --- 7. Full-Screen Mobile Bike Picker VisualViewport Fix (Mockup 08) ---
    const pickerDialog = doc.getElementById('bikePickerDialog');
    const pickerList = doc.getElementById('bikePickerList');
    if (pickerDialog && root.visualViewport) {
      const syncPickerHeight = () => {
        if (!pickerDialog.open) return;
        const h = Math.round(root.visualViewport.height);
        html.style.setProperty('--ui-visible-height', h + 'px');
      };
      root.visualViewport.addEventListener('resize', syncPickerHeight, { passive: true });
      root.visualViewport.addEventListener('scroll', syncPickerHeight, { passive: true });
      new MutationObserver(() => {
        if (pickerDialog.open) {
          syncPickerHeight();
          if (pickerList) pickerList.scrollTop = 0;
        }
      }).observe(pickerDialog, { attributes: true, attributeFilter: ['open'] });
    }

    // --- 8. Navigation, Dialog Wiring & Sync/Access Mirrors ---
    function setActiveRoute(route) {
      currentSection = route;
      sidebar.querySelectorAll('[data-sb-route]').forEach(btn => {
        const on = btn.dataset.sbRoute === route;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
      });
      bottomNav.querySelectorAll('[data-sb-route]').forEach(btn => {
        const on = btn.dataset.sbRoute === route;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-pressed', String(on));
      });
    }

    function openSection(route) {
      if (route === 'menu') {
        menuDialog.showModal();
        return;
      }
      if (route === 'invoices') {
        invoicesDialog.showModal();
        return;
      }
      if (route === 'cost') {
        root.FleetOperations?.open?.('cost');
        return;
      }
      if (route === 'service') {
        const ev = new CustomEvent('fleet:section', { detail: 'service', cancelable: true });
        if (!root.dispatchEvent(ev)) {
          setActiveRoute('service');
          return;
        }
        doc.querySelectorAll('#app > .view').forEach(v => v.classList.add('is-hidden'));
        serviceHub.classList.remove('is-hidden');
        updateServiceHubCounts();
        setActiveRoute('service');
        root.scrollTo?.(0, 0);
        return;
      }
      if (route === 'kilometers') {
        serviceHub.classList.add('is-hidden');
        root.dispatchEvent(new CustomEvent('fleet:section', { detail: 'kilometers', cancelable: true }));
        doc.getElementById('openQuickCheckButton')?.click();
        setActiveRoute('kilometers');
        return;
      }
      // fleet home
      serviceHub.classList.add('is-hidden');
      root.dispatchEvent(new CustomEvent('fleet:section', { detail: 'fleet', cancelable: true }));
      const backDetail = doc.getElementById('detailBackButton');
      const backQuick = doc.getElementById('quickCheckBackButton');
      const backSvc = doc.getElementById('serviceOrderBackButton');
      if (!doc.getElementById('detailView')?.classList.contains('is-hidden')) backDetail?.click();
      else if (!doc.getElementById('quickCheckView')?.classList.contains('is-hidden')) backQuick?.click();
      else if (!doc.getElementById('serviceOrderView')?.classList.contains('is-hidden')) backSvc?.click();
      else doc.getElementById('homeView')?.classList.remove('is-hidden');
      setActiveRoute('fleet');
    }

    function handleAction(action) {
      if (action === 'settings') settingsDialog.showModal();
      else if (action === 'lock') {
        const accessBtn = doc.getElementById('webAccessButton');
        if (accessBtn) accessBtn.click();
        else root.FleetCloudAccess?.logout?.();
      }
    }

    sidebar.addEventListener('click', e => {
      if (e.target.closest('#sbCollapseToggle')) {
        const next = html.dataset.sbCollapsed === 'true' ? 'false' : 'true';
        html.dataset.sbCollapsed = next;
        try { localStorage.setItem('fleet-sb-collapsed', next); } catch {}
        return;
      }
      const rBtn = e.target.closest('[data-sb-route]');
      if (rBtn) return openSection(rBtn.dataset.sbRoute);
      const aBtn = e.target.closest('[data-sb-action]');
      if (aBtn) return handleAction(aBtn.dataset.sbAction);
    });

    bottomNav.addEventListener('click', e => {
      const rBtn = e.target.closest('[data-sb-route]');
      if (rBtn) openSection(rBtn.dataset.sbRoute);
    });

    menuDialog.addEventListener('click', e => {
      const rBtn = e.target.closest('[data-sb-route]');
      if (rBtn) {
        menuDialog.close();
        openSection(rBtn.dataset.sbRoute);
        return;
      }
      const aBtn = e.target.closest('[data-sb-action]');
      if (aBtn) {
        menuDialog.close();
        handleAction(aBtn.dataset.sbAction);
      }
    });

    [invoicesDialog, settingsDialog].forEach(dlg => {
      dlg.addEventListener('click', e => {
        const fu = e.target.closest('[data-sb-delegate-open-followup]');
        if (fu) {
          dlg.close();
          doc.querySelector(`[data-open-followup="${fu.dataset.sbDelegateOpenFollowup}"]`)?.click();
          return;
        }
        const op = e.target.closest('[data-sb-delegate-ops]');
        if (op) {
          dlg.close();
          root.FleetOperations?.open?.(op.dataset.sbDelegateOps);
          return;
        }
        const cl = e.target.closest('[data-sb-click]');
        if (cl) {
          dlg.close();
          doc.getElementById(cl.dataset.sbClick)?.click();
        }
      });
    });

    detailManageDialog.addEventListener('click', e => {
      const act = e.target.closest('[data-sb-manage]')?.dataset.sbManage;
      if (!act) return;
      detailManageDialog.close();
      if (act === 'edit') doc.getElementById('detailEditButton')?.click();
      if (act === 'delete') doc.getElementById('detailArchiveButton')?.click();
    });

    serviceHub.addEventListener('click', e => {
      const card = e.target.closest('[data-sb-hub]')?.dataset.sbHub;
      if (!card) return;
      if (card === 'attention') {
        if (root.FleetSlateData?.openOverview) root.FleetSlateData.openOverview('attention');
        else doc.getElementById('attentionMeter')?.click();
      } else if (card === 'workshop') {
        openWorkshopDialog();
      } else if (card === 'completed') {
        serviceHub.classList.add('is-hidden');
        doc.getElementById('serviceOrderButton')?.click();
      }
    });

    workshopDialog.addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-open-bike]');
      if (!btn) return;
      workshopDialog.close();
      serviceHub.classList.add('is-hidden');
      root.FleetSlateData?.openBike?.(btn.dataset.sbOpenBike);
    });

    function getWorkshopBikes() {
      const bikes = root.FleetSlateData?.getBikes?.() || [];
      return bikes.filter(b => Array.isArray(b.history) && b.history.some(e => e.type === 'service' && e.workshopPhase === 'in_workshop'));
    }

    function updateServiceHubCounts() {
      const bikes = root.FleetSlateData?.getBikes?.() || [];
      let need = 0;
      bikes.forEach(b => {
        const key = root.FleetSlateData?.getStatus?.(b)?.key;
        const maj = root.FleetSlateData?.getMajorPlan?.(b);
        if (key && key !== 'ok' || (maj?.hasMajorService && Number(maj.remainingKm) <= 500)) need++;
      });
      const workshop = getWorkshopBikes().length;
      const done = bikes.length;
      const needEl = doc.getElementById('sbHubNeedCount');
      const wsEl = doc.getElementById('sbHubWorkshopCount');
      const doneEl = doc.getElementById('sbHubDoneCount');
      const needDesc = serviceHub.querySelector('[data-sb-hub="attention"] small');
      const wsDesc = serviceHub.querySelector('[data-sb-hub="workshop"] small');
      const doneDesc = serviceHub.querySelector('[data-sb-hub="completed"] small');
      if (needEl) needEl.textContent = String(need);
      if (wsEl) wsEl.textContent = String(workshop);
      if (doneEl) doneEl.textContent = String(done);
      if (needDesc) needDesc.textContent = need === 0 ? 'Δεν υπάρχουν εκκρεμή service αυτή τη στιγμή' : 'Πλησιάζουν ή έχουν ξεπεράσει τα χιλιόμετρα συντήρησης';
      if (wsDesc) wsDesc.textContent = workshop === 0 ? 'Κανένα μηχανάκι στο συνεργείο' : 'Μηχανάκια που έχουν σταλεί για επισκευή';
      if (doneDesc) doneDesc.textContent = done === 0 ? 'Χωρίς καταχωρημένα service ακόμη' : 'Συγκεντρωτικό ιστορικό εργασιών';
    }

    function openWorkshopDialog() {
      const list = doc.getElementById('sbWorkshopList');
      const items = getWorkshopBikes();
      if (list) {
        list.innerHTML = items.length
          ? items.map(b => `<button type="button" class="sb-menu-row" data-sb-open-bike="${esc(b.id)}">
              ${iconBox('wrench')}
              <span class="sb-menu-row-copy"><strong>${esc(b.name)}</strong><small>${Number(b.currentKm || 0).toLocaleString('el-GR')} χλμ. · Στο συνεργείο</small></span>
              ${svgIcon('chevron-right')}
            </button>`).join('')
          : '<p style="color:var(--sb-muted);padding:8px 0;margin:0;">Δεν υπάρχει μηχανάκι με ανοιχτή αποστολή στο συνεργείο αυτή τη στιγμή.</p>';
      }
      workshopDialog.showModal();
    }

    // Keep sync, access lock & preview chip mirrored smoothly
    function syncShellStatus() {
      const syncInd = doc.getElementById('syncIndicator');
      const syncText = doc.getElementById('syncStatus')?.textContent || 'Σύνδεση…';
      const state = syncInd?.classList.contains('error') ? 'error' : syncInd?.classList.contains('syncing') ? 'syncing' : 'online';
      const sbSync = doc.getElementById('sbSyncMirror');
      const menuSync = doc.getElementById('sbMenuSyncPill');
      if (sbSync) {
        sbSync.dataset.state = state;
        sbSync.querySelector('.sb-sync-text').textContent = syncText;
      }
      if (menuSync) {
        menuSync.dataset.state = state;
        menuSync.querySelector('.sb-sync-text').textContent = syncText;
      }
      const accessLabel = doc.getElementById('webAccessLabel')?.textContent || 'Μόνο προβολή';
      const lockMeta = doc.getElementById('sbSidebarLockMeta');
      if (lockMeta) lockMeta.textContent = accessLabel;
      const badge = doc.querySelector('.topbar .pt-preview-badge');
      const chip = doc.getElementById('sbPreviewChip');
      if (chip) {
        chip.hidden = !badge;
        if (badge) chip.textContent = badge.textContent;
      }
    }

    const topbar = shell.querySelector('.topbar');
    if (topbar) {
      new MutationObserver(syncShellStatus).observe(topbar, { childList: true, subtree: true, characterData: true, attributes: true });
      syncShellStatus();
    }

    // Observe view visibility to keep active tab synchronized cleanly
    const syncActiveFromViews = () => {
      if (!serviceHub.classList.contains('is-hidden')) return setActiveRoute('service');
      if (!doc.getElementById('quickCheckView')?.classList.contains('is-hidden')) return setActiveRoute('kilometers');
      if (!doc.getElementById('serviceOrderView')?.classList.contains('is-hidden')) return setActiveRoute('service');
      setActiveRoute('fleet');
    };
    ['homeView', 'quickCheckView', 'detailView', 'serviceOrderView'].forEach(id => {
      const el = doc.getElementById(id);
      if (el) new MutationObserver(syncActiveFromViews).observe(el, { attributes: true, attributeFilter: ['class', 'hidden'] });
    });

    // Handle lifecycle form submissions (idempotent operationId per signature)
    const lifecycleCommands = new WeakMap();
    doc.addEventListener('submit', async e => {
      const form = e.target.closest('form[data-service-lifecycle]');
      if (!form) return;
      e.preventDefault();
      const button = form.querySelector('button[type="submit"]');
      if (!button || button.disabled) return;
      const values = new FormData(form);
      const { bikeId, entryId, revision, serviceLifecycle: action } = form.dataset;
      const data = { date: values.get('date') };
      if (action === 'send') data.km = Number(values.get('km'));
      const signature = JSON.stringify(data);
      const previous = lifecycleCommands.get(form);
      const operationId = previous?.signature === signature ? previous.operationId : (root.crypto?.randomUUID?.() || String(Date.now()));
      lifecycleCommands.set(form, { signature, operationId });
      button.disabled = true;
      try {
        await root.FleetPremiumWriteLifecycle?.({
          bikeId, entryId, revision: Number(revision), operationId, action, data
        });
      } catch (err) {
        root.FleetFollowupAdapter?.toast?.(err?.message || 'Η αλλαγή service δεν αποθηκεύτηκε.');
      } finally {
        button.disabled = false;
      }
    });
  }

  function svgIconNodeFromHtml(markup) {
    const t = doc.createElement('template');
    t.innerHTML = markup.trim();
    return t.content.firstElementChild;
  }

  function navButtonMarkup(route, icon, title, desc, active) {
    return `<button type="button" class="sb-nav-item${active ? ' active' : ''}" data-sb-route="${route}" aria-pressed="${active}">
      ${iconBox(icon)}
      <span class="sb-nav-copy"><strong>${title}</strong><small>${desc}</small></span>
    </button>`;
  }

  function menuRow(route, icon, title, desc) {
    return `<button type="button" class="sb-menu-row" data-sb-route="${route}">
      ${iconBox(icon)}
      <span class="sb-menu-row-copy"><strong>${title}</strong><small>${desc}</small></span>
      ${svgIcon('chevron-right')}
    </button>`;
  }

  function menuActionRow(action, icon, title, desc) {
    return `<button type="button" class="sb-menu-row" data-sb-action="${action}">
      ${iconBox(icon)}
      <span class="sb-menu-row-copy"><strong>${title}</strong><small>${desc}</small></span>
      ${svgIcon('chevron-right')}
    </button>`;
  }

  function createDialog(id, title, subtitle, bodyHtml) {
    let d = doc.getElementById(id);
    if (d) return d;
    d = doc.createElement('dialog');
    d.id = id;
    d.className = 'app-dialog';
    d.innerHTML = `
      <div class="dialog-header">
        <div>
          <h2>${title}</h2>
          ${subtitle ? `<p class="dialog-context" style="margin:2px 0 0;color:var(--sb-muted);font-size:0.82rem;">${subtitle}</p>` : ''}
        </div>
        <button type="button" class="close-button" aria-label="Κλείσιμο">${svgIcon('x')}</button>
      </div>
      ${bodyHtml}`;
    d.querySelector('.close-button').onclick = () => d.close();
    d.addEventListener('click', e => { if (e.target === d) d.close(); });
    doc.body.append(d);
    return d;
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();
