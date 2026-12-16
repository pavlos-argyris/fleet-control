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
  // Preserve our push-only /fleet-ui/sw.js registration.
  try {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistrations().then(regs => {
        for (const reg of regs) {
          const scriptUrl = reg.active?.scriptURL || reg.installing?.scriptURL || reg.waiting?.scriptURL || '';
          if (scriptUrl.endsWith('/fleet-ui/sw.js')) continue;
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
    'trash': 'M3 6h18 M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6 M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2',
    'search': 'M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z M21 21l-4.35-4.35',
    'qr-code': 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h3v3h-3z M18 14h3v3h-3z M14 18h3v3h-3z M18 18h3v3h-3z',
    'send': 'M22 2 11 13 M22 2 15 22 11 13 2 9 22 2',
    'undo': 'M3 7v6h6 M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13',
    'shield-check': 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z M9 12l2 2 4-4',
    'folder-open': 'M2 6a2 2 0 0 1 2-2h5l2 2h9a2 2 0 0 1 2 2v2H2V6Z M2 10h20l-2 9a2 2 0 0 1-2 1H6a2 2 0 0 1-2-1l-2-9Z',
    'bell': 'M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9 M13.73 21a2 2 0 0 1-3.46 0'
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

  // --- Lifecycle & History Overrides (#150/#158/#180/#183 unified work + spare parts with dedup) ---
  function confirmedWorkMarkup(rows, escape) {
    const groups = new Map();
    for (const row of Array.isArray(rows) ? rows : []) {
      if (typeof row?.label !== 'string' || !row.label.trim()) continue;
      const key = [
        row.label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el'),
        row.kind || '',
        row.dimension || '',
        row.position || '',
        row.code || ''
      ].join('|');
      if (!groups.has(key)) {
        groups.set(key, {
          label: row.label,
          kind: row.kind || 'work',
          invoicedOnly: Boolean(row.invoicedOnly),
          quantity: Number(row.quantity) || 1,
          unit: row.unit || '',
          ids: new Set(),
          sources: new Map()
        });
      }
      const grp = groups.get(key);
      if (row.id) grp.ids.add(row.id);
      if (row.kind === 'work') { grp.kind = 'work'; grp.invoicedOnly = false; }
      const provenance = Array.isArray(row.provenance) ? row.provenance : [];
      for (const source of provenance) {
        if (source?.source === 'invoice' && source.invoiceId && source.documentId) {
          const identity = JSON.stringify([source.invoiceId, source.documentId, source.lineIndex]);
          grp.sources.set(identity, source);
        }
      }
      if (row.manual === true || provenance.some(source => source?.source === 'manual')) grp.sources.set('manual', null);
    }
    if (!groups.size) return '';
    const bullets = Array.from(groups.values(), ({ label, kind, invoicedOnly, quantity, ids }) => {
      const qtyHtml = quantity > 1 ? ` <span class="sb-item-qty">×${escape(String(quantity))}</span>` : '';
      const badgeHtml = invoicedOnly
        ? ' <span class="sb-item-kind-pill" title="Καταχωρισμένο στο επιβεβαιωμένο τιμολόγιο · δεν αποτελεί απόδειξη τοποθέτησης">Τιμολόγιο</span>'
        : '';
      return '<li data-confirmed-work="' + escape(JSON.stringify([...ids])) + '" data-item-kind="' + escape(kind) + '">' +
        svgIcon('check-circle', 'sb-confirmed-icon') +
        '<span class="sb-confirmed-text">' + escape(label) + qtyHtml + badgeHtml + '</span></li>';
    }).join('');
    return '<p class="sb-work-heading"><strong>Εργασίες και ανταλλακτικά</strong></p><ul class="service-task-list pt-confirmed-work">' + bullets + '</ul>';
  }

  root.FleetPremiumLifecycle = (entry, escape, { bikeId, canWrite } = {}) => {
    if (!Object.hasOwn(entry, 'lifecycle') && !Array.isArray(entry.confirmedItems)) return '';
    const phases = {
      planned: 'Προγραμματίστηκε',
      in_workshop: 'Στο συνεργείο',
      received: 'Παραλήφθηκε · αναμονή τιμολογίου',
      completed: 'Ολοκληρώθηκε',
      cancelled: 'Ακυρώθηκε'
    };
    const phase = Object.hasOwn(phases, entry.lifecycle) ? phases[entry.lifecycle] : '';
    const unconfirmedWork = rows => {
      if (!Array.isArray(rows)) return '';
      const confirmedKeys = new Set(
        (Array.isArray(entry.confirmedItems) ? entry.confirmedItems : (Array.isArray(entry.confirmedWork) ? entry.confirmedWork : []))
          .map(r => typeof r?.label === 'string' ? r.label.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el') : '')
          .filter(Boolean)
      );
      const items = rows
        .filter(row => typeof row === 'string' && row.trim() && !confirmedKeys.has(row.normalize('NFC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase('el')))
        .map(row => '<li>' + escape(row) + '</li>')
        .join('');
      return items ? '<div class="sb-requested-block"><p class="sb-requested-label"><strong>Ζητήθηκαν</strong> (μη επιβεβαιωμένες ακόμη)</p><ul class="sb-requested-list">' + items + '</ul></div>' : '';
    };
    const transferredNotesMarkup = () => {
      const transferred = Array.isArray(entry.transferredNotes) ? entry.transferredNotes : [];
      if (!transferred.length) return '';
      if (entry.lifecycle === 'completed') {
        const unconfirmed = Array.isArray(entry.unconfirmedSentNotes) ? entry.unconfirmedSentNotes : [];
        if (!unconfirmed.length) return '';
        const list = unconfirmed.map(note => {
          const btn = canWrite === true && bikeId && entry.id && Number.isSafeInteger(entry.cloudRevision)
            ? '<button type="button" class="secondary-button sb-note-carry-btn" data-sb-followup-note data-bike-id="' + escape(bikeId) +
              '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision +
              '" data-note-id="' + escape(note.id || '') + '" data-note-text="' + escape(note.text) + '">Μεταφορά στο επόμενο service</button>'
            : '';
          return '<li class="sb-sent-note-row"><span>' + escape(note.text) + '</span>' + btn + '</li>';
        }).join('');
        return '<div class="sb-sent-unconfirmed"><p class="sb-requested-label"><strong>Σημειώσεις κατά την αποστολή στο συνεργείο</strong> (δεν επιβεβαιώθηκαν από τιμολόγιο)</p><ul class="sb-sent-notes-list">' + list + '</ul></div>';
      }
      const pendingItems = transferred.map(note => '<li>' + escape(note.text) + '</li>').join('');
      return '<div class="sb-requested-block"><p class="sb-requested-label"><strong>Σημειώσεις αποστολής στο συνεργείο</strong></p><ul class="sb-requested-list">' + pendingItems + '</ul></div>';
    };
    const recordedDate = (label, value) => {
      if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}/.test(value)) return '';
      const [year, month, day] = value.slice(0, 10).split('-');
      return '<p class="sb-lifecycle-date">' + label + ' <time datetime="' + escape(value.slice(0, 10)) + '">' + day + '/' + month + '/' + year + '</time></p>';
    };
    const send = entry.workshopPhase === 'planned';
    const inWorkshop = entry.workshopPhase === 'in_workshop' && entry.lifecycle !== 'completed';
    const waitingFinish = entry.workshopPhase === 'received' && entry.lifecycle !== 'completed';
    const canMutate = canWrite === true && bikeId && entry.id && Number.isSafeInteger(entry.cloudRevision);
    const todayStr = root.FleetMaintenanceEngine?.athensToday?.() || new Date().toISOString().slice(0, 10);
    const control = !canMutate ? ''
      : send
        ? '<form class="pt-lifecycle-form" data-service-lifecycle="send" data-bike-id="' + escape(bikeId) +
          '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">' +
          '<label>Ημερομηνία αποστολής <input name="date" type="date" value="' + escape(todayStr) + '" required></label>' +
          '<label>Χιλιόμετρα <input name="km" type="number" min="0" max="2000000000" required></label>' +
          '<div class="sb-lifecycle-actions"><button type="submit" class="pt-secondary">Καταχώρηση αποστολής</button>' +
          '<button type="button" class="danger-button" data-sb-lifecycle-cancel data-bike-id="' + escape(bikeId) + '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">Ακύρωση</button></div></form>'
      : inWorkshop
        ? '<div class="sb-lifecycle-actions" data-sb-lifecycle-panel data-bike-id="' + escape(bikeId) + '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">' +
          '<button type="button" class="primary-button" data-sb-lifecycle-receive>Παραλαβή</button>' +
          '<button type="button" class="secondary-button" data-sb-lifecycle-attach>Σάρωση QR / Προσθήκη PDF</button>' +
          '<button type="button" class="secondary-button" data-sb-lifecycle-complete>Ολοκλήρωση χωρίς τιμολόγιο</button>' +
          '<button type="button" class="danger-button" data-sb-lifecycle-cancel data-bike-id="' + escape(bikeId) + '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">Ακύρωση αποστολής</button>' +
          '</div>'
      : waitingFinish
        ? '<div class="sb-lifecycle-actions" data-sb-lifecycle-panel data-bike-id="' + escape(bikeId) + '" data-entry-id="' + escape(entry.id) + '" data-revision="' + entry.cloudRevision + '">' +
          '<button type="button" class="secondary-button" data-sb-lifecycle-attach>Σάρωση QR / Προσθήκη PDF</button>' +
          '<button type="button" class="primary-button" data-sb-lifecycle-complete>Ολοκλήρωση χωρίς τιμολόγιο</button>' +
          '</div>'
      : '';

    const timeline = recordedDate('Αποστολή στο συνεργείο', entry.sentOn) +
      recordedDate('Παραλαβή', entry.receivedOn) +
      recordedDate('Καταχώρηση τιμολογίου', entry.invoiceRecordedAt) +
      recordedDate('Ακυρώθηκε', entry.cancelledAt);
    const notesBlock = (Array.isArray(entry.transferredNotes) && entry.transferredNotes.length)
      ? transferredNotesMarkup()
      : (entry.lifecycle === 'cancelled' ? '' : unconfirmedWork(entry.requestedWork));
    const itemsToShow = Array.isArray(entry.confirmedItems) ? entry.confirmedItems : entry.confirmedWork;
    const body = confirmedWorkMarkup(itemsToShow, escape) +
      notesBlock +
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

  const historyIcons = { major: 'wrench', oil: 'droplet', repair: 'settings', mileage: 'gauge', service: 'wrench', cancelled: 'undo' };
  const entryDocsMap = new WeakMap();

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

      const entryId = entry.dataset.historyEntry || '';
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

      // Extract attachment rows cleanly — zero filenames shown on normal history card
      const docs = [];
      content.querySelectorAll('.history-document-row').forEach((row, index) => {
        const viewBtn = row.querySelector('[data-view-document]');
        const dlBtn = row.querySelector('[data-download-document]');
        const qrBtn = row.querySelector('[data-view-qr]');
        const delBtn = row.querySelector('[data-delete-document]');
        const ocrDetails = row.querySelector('.invoice-ocr-details');
        const key = viewBtn?.dataset.viewDocument || dlBtn?.dataset.downloadDocument || '';
        const name = dlBtn?.dataset.downloadDocumentName || viewBtn?.textContent?.replace(/^📎\s*/, '').trim() || ('Τιμολόγιο ' + (index + 1));
        if (key) {
          docs.push({
            key,
            name,
            qrUrl: qrBtn?.dataset.viewQr || '',
            canDelete: Boolean(delBtn),
            entryId: delBtn?.dataset.deleteDocumentEntry || entryId,
            hasReviewBtn: Boolean(ocrDetails?.querySelector('[data-review-document]')),
            ocrHtml: ocrDetails ? ocrDetails.innerHTML : ''
          });
        }
        row.remove();
      });
      entryDocsMap.set(entry, docs);

      // Remove empty .history-documents wrapper if all rows were extracted (preserves queue cards)
      content.querySelectorAll('.history-documents').forEach(wrap => {
        if (!wrap.children.length) wrap.remove();
      });

      const taskList = content.querySelector('.service-task-list');
      const lifecycle = content.querySelector('.pt-lifecycle');
      const firstBody = lifecycle || taskList || content.querySelector('.history-workshop');
      if (firstBody) {
        const div = doc.createElement('hr');
        div.className = 'sb-divider';
        firstBody.before(div);
      }

      entry.querySelectorAll('[data-edit-history]').forEach(btn => {
        if (!btn.querySelector('svg')) {
          btn.textContent = '';
          btn.append(svgIconToNode('pencil'), doc.createTextNode(' Επεξεργασία'));
        }
      });
      entry.querySelectorAll('[data-delete-history]').forEach(btn => {
        btn.classList.add('sb-history-delete-icon');
        btn.setAttribute('aria-label', 'Διαγραφή service');
        btn.setAttribute('title', 'Διαγραφή service');
        btn.textContent = '';
        btn.append(svgIconToNode('trash'));
      });

      const queueCards = content.querySelectorAll('.history-documents');
      const actions = content.querySelector('.history-entry-actions');
      if (queueCards.length || actions) {
        const footer = doc.createElement('div');
        footer.className = 'sb-history-footer';
        footer.append(...queueCards);
        if (actions) footer.append(actions);
        content.append(footer);
      }

      if (docs.length > 0) {
        const body = doc.createElement('div');
        body.className = 'sb-history-body has-docs';
        const mainCol = doc.createElement('div');
        mainCol.className = 'sb-history-main';
        while (content.firstChild) mainCol.append(content.firstChild);

        const vbar = doc.createElement('aside');
        vbar.className = 'sb-invoice-vbar';
        vbar.setAttribute('aria-label', 'Ενέργειες τιμολογίου');
        const hasQr = docs.some(d => Boolean(d.qrUrl));
        vbar.innerHTML = `
          ${docs.length > 1 ? `<span class="sb-vbar-count" title="${docs.length} επισυναπτόμενα">${docs.length}</span>` : ''}
          <button type="button" class="sb-vbar-btn" data-sb-vbar="view" aria-label="Προβολή τιμολογίου" title="Προβολή PDF">${svgIcon('eye')}</button>
          <button type="button" class="sb-vbar-btn" data-sb-vbar="download" aria-label="Λήψη τιμολογίου" title="Λήψη PDF">${svgIcon('download')}</button>
          ${hasQr ? `<button type="button" class="sb-vbar-btn" data-sb-vbar="qr" aria-label="Προβολή QR τιμολογίου" title="Προβολή QR">${svgIcon('qr-code')}</button>` : ''}
          <button type="button" class="sb-vbar-btn" data-sb-vbar="more" aria-label="Περισσότερες ενέργειες τιμολογίου" title="Περισσότερα" aria-expanded="false">${svgIcon('more-vertical')}</button>
        `;
        body.append(mainCol, vbar);
        content.append(body);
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

    if (localStorage.getItem('fleet-sb-collapsed') === 'true') {
      html.dataset.sbCollapsed = 'true';
    }

    let currentSection = 'fleet';
    let homeSearchQuery = '';
    let homeSearchOpen = false;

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
        ${navButtonMarkup('invoices', 'receipt-text', 'Τιμολόγια', 'Σάρωση και έλεγχος', false, '<span class="sb-nav-badge" data-sb-invoice-badge hidden></span>')}
        ${navButtonMarkup('folder', 'folder-open', 'Ψηφιακός φάκελος στόλου', 'Άδειες, ασφαλιστήρια και ΚΤΕΟ', false)}
        ${navButtonMarkup('obligations', 'bell', 'Υποχρεώσεις στόλου', 'Λήξεις ασφαλειών & ΚΤΕΟ', false, '<span class="sb-nav-badge" data-sb-obligations-badge hidden></span>')}
        ${navButtonMarkup('cost', 'bar-chart-3', 'Οικονομικά στόλου', 'Σύνοψη & σύγκριση εξόδων', false)}
      </nav>
      <div class="sb-sidebar-footer">
        <div id="sbPreviewChip" class="sb-preview-chip" hidden></div>
        <div id="sbSyncMirror" class="sb-sync-pill" data-state="syncing" role="status" aria-live="polite">
          <span class="sb-sync-dot" aria-hidden="true"></span>
          <span class="sb-sync-text">Σύνδεση…</span>
        </div>
        <button type="button" class="sb-nav-item" data-sb-action="settings">
          ${iconBox('settings')}
          <span class="sb-nav-copy"><strong>Ρυθμίσεις</strong><small>Συντήρηση, PIN &amp; εργαλεία</small></span>
        </button>
        <button type="button" class="sb-nav-item" data-sb-action="lock">
          ${iconBox('lock')}
          <span class="sb-nav-copy"><strong id="sbSidebarLockLabel">Κλείδωμα / Πρόσβαση</strong><small id="sbSidebarLockMeta">Μόνο προβολή</small></span>
        </button>
      </div>`;
    shell.prepend(sidebar);

    // --- 2. Mobile 5-Tab Bottom Navigation ---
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
        <span class="sb-bottom-icon">${svgIcon(ic)}${id === 'invoices' ? '<span class="sb-nav-badge" data-sb-invoice-badge hidden></span>' : ''}</span>
        <span class="sb-bottom-label">${label}</span>
      </button>`
    ).join('');
    shell.append(bottomNav);

    // --- 3. Service Hub View ---
    const serviceHub = doc.createElement('section');
    serviceHub.id = 'sbServiceHub';
    serviceHub.className = 'view is-hidden sb-service-hub';
    serviceHub.setAttribute('aria-labelledby', 'sbServiceHubTitle');
    serviceHub.innerHTML = `
      <div class="sb-hub-header">
        <h2 id="sbServiceHubTitle">Ενότητα Service</h2>
        <p>Παρακολούθηση μηχανών που χρειάζονται συντήρηση, βρίσκονται στο συνεργείο, ιστορικό ή ανταλλακτικά.</p>
      </div>
      <div class="sb-seg-tabs" id="sbServiceTabs" role="tablist" aria-label="Προβολές Service">
        <button type="button" class="sb-seg-tab active" data-sb-svc-tab="overview" aria-selected="true">Εκκρεμότητες</button>
        <button type="button" class="sb-seg-tab" data-sb-svc-tab="history" aria-selected="false">Ιστορικό</button>
        <button type="button" class="sb-seg-tab" data-sb-svc-tab="parts" aria-selected="false">Ανταλλακτικά</button>
      </div>
      <div class="sb-hub-list" id="sbServiceOverviewPanel">
        <button type="button" class="sb-hub-card" data-sb-hub="attention">
          ${iconBox('alert-circle')}
          <span class="sb-hub-copy">
            <strong>Χρειάζονται service</strong>
            <small>Πλησιάζουν ή έχουν ξεπεράσει τα όρια συντήρησης</small>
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
      </div>
      <div class="sb-fleet-parts-panel" id="sbFleetPartsPanel" hidden>
        <div class="sb-parts-head-row">
          <div class="sb-seg-tabs sb-seg-tabs-sm" id="sbFpMode" role="tablist" aria-label="Λειτουργία ανταλλακτικών">
            <button type="button" class="sb-seg-tab active" data-sb-fp-mode="events" aria-selected="true">Ιστορικό</button>
            <button type="button" class="sb-seg-tab" data-sb-fp-mode="compare" aria-selected="false">Σύγκριση διάρκειας ζωής</button>
          </div>
        </div>
        <div class="sb-parts-toolbar">
          <input id="sbFpSearch" type="search" placeholder="Αναζήτηση ανταλλακτικού, μάρκας ή κωδικού..." aria-label="Αναζήτηση ανταλλακτικού στόλου">
        </div>
        <div class="sb-parts-filters" id="sbFpFilters">
          <label class="sb-filter-field"><span>Από</span><input id="sbFpFrom" type="date"></label>
          <label class="sb-filter-field"><span>Έως</span><input id="sbFpTo" type="date"></label>
          <label class="sb-filter-field"><span>Πινακίδα</span><select id="sbFpPlate"><option value="">Όλες</option></select></label>
          <label class="sb-filter-field"><span>Μάρκα</span><select id="sbFpMake"><option value="">Όλες</option></select></label>
          <label class="sb-filter-field"><span>Μοντέλο</span><select id="sbFpModel"><option value="">Όλα</option></select></label>
          <button type="button" class="ghost-button sb-clear-filters-btn" id="sbFpClearBtn">Καθαρισμός φίλτρων</button>
        </div>
        <div class="sb-chip-row" id="sbFpCats" aria-label="Κατηγορίες ανταλλακτικών"></div>
        <div class="sb-compare-controls" id="sbFpCompareControls" hidden>
          <div class="sb-chip-row" id="sbFpComp"></div>
          <div class="sb-sort-row">
            <button type="button" class="secondary-button sb-sort-btn active" data-sb-fp-sort="avg_desc">Μεγαλύτερο διάστημα ↓</button>
            <button type="button" class="secondary-button sb-sort-btn" data-sb-fp-sort="avg_asc">Μικρότερο διάστημα ↑</button>
          </div>
        </div>
        <div id="sbFpResults" class="sb-parts-results"></div>
      </div>`;
    app.append(serviceHub);

    // --- 4. Dialogs: Menu, Clean Invoices Hub, Settings, Detail Manage, Workshop ---
    const menuDialog = createDialog('sbMenuDialog', 'Fleet Control', 'Διαχείριση στόλου', `
      <div class="sb-sync-pill" id="sbMenuSyncPill" data-state="syncing" style="margin:8px 0 6px;">
        <span class="sb-sync-dot" aria-hidden="true"></span>
        <span class="sb-sync-text" id="sbMenuSyncText">Σύνδεση…</span>
      </div>
      <div class="sb-menu-list">
        ${menuRow('fleet', 'layout-grid', 'Μηχανάκια', 'Προβολή ολόκληρου του στόλου')}
        ${menuRow('kilometers', 'gauge', 'Ενημέρωση χιλιομέτρων', 'Γρήγορη καταχώριση')}
        ${menuRow('service', 'wrench', 'Service', 'Συνεργείο και συντήρηση')}
        ${menuRow('invoices', 'receipt-text', 'Τιμολόγια', 'Σάρωση και έλεγχος')}
        ${menuRow('folder', 'folder-open', 'Ψηφιακός φάκελος στόλου', 'Άδειες, ασφαλιστήρια και ΚΤΕΟ')}
        ${menuRow('obligations', 'bell', 'Υποχρεώσεις στόλου', 'Λήξεις ασφαλειών, ΚΤΕΟ & ειδοποιήσεις')}
        ${menuRow('cost', 'bar-chart-3', 'Οικονομικά στόλου', 'Σύνοψη & σύγκριση εξόδων')}
        <hr class="sb-divider">
        ${menuActionRow('settings', 'settings', 'Ρυθμίσεις', 'Συντήρηση στόλου, PIN & εργαλεία')}
        ${menuActionRow('lock', 'lock', 'Κλείδωμα εφαρμογής / Αποσύνδεση', 'Κατάσταση πρόσβασης')}
      </div>`);

    const invoicesDialog = createDialog('sbInvoicesDialog', 'Τιμολόγια', 'Σάρωση, έλεγχος εκκρεμοτήτων και ιστορικό', `
      <div class="sb-menu-list">
        <button type="button" class="sb-menu-row" id="sbInvScanBtn">
          ${iconBox('qr-code')}
          <span class="sb-menu-row-copy"><strong>Σάρωση νέου QR</strong><small>Άμεση υποβολή QR τιμολογίου στην ουρά</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbInvReviewBtn">
          ${iconBox('alert-circle')}
          <span class="sb-menu-row-copy"><strong>Εργασίες QR προς έλεγχο</strong><small>QR τιμολόγια που χρειάζονται επιβεβαίωση ή στόχευση</small></span>
          <span class="sb-hub-count" id="sbHubInvReviewCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbInvUnconfBtn">
          ${iconBox('receipt-text')}
          <span class="sb-menu-row-copy"><strong>Μη επιβεβαιωμένα συνημμένα</strong><small>Φωτογραφίες ή PDF που δεν έχουν ακόμη επιβεβαιωθεί</small></span>
          <span class="sb-hub-count" id="sbHubInvUnconfCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbInvProcBtn">
          ${iconBox('clock')}
          <span class="sb-menu-row-copy"><strong>Σε επεξεργασία</strong><small>Τιμολόγια που βρίσκονται ενεργά στην ουρά</small></span>
          <span class="sb-hub-count" id="sbHubInvProcCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbInvHistoryBtn">
          ${iconBox('receipt-text')}
          <span class="sb-menu-row-copy"><strong>Ιστορικό τιμολογίων</strong><small>Όλα τα καταχωρημένα PDF και OCR στοιχεία</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <hr class="sb-divider">
        <button type="button" class="sb-menu-row" data-sb-delegate-open-followup="missing">
          ${iconBox('clipboard-list')}
          <span class="sb-menu-row-copy"><strong>Service χωρίς τιμολόγιο</strong><small>Προσθήκη QR/PDF ή δήλωση αιτιολογίας</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" data-sb-delegate-ops="zip">
          ${iconBox('file-down')}
          <span class="sb-menu-row-copy"><strong>Λήψη τιμολογίων ZIP</strong><small>Ομαδοποίηση PDF ανά πινακίδα</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" id="sbInvDismissedBtn">
          ${iconBox('undo')}
          <span class="sb-menu-row-copy"><strong>Καταργημένες εκκρεμότητες</strong><small>Ασφαλής επαναφορά αν χρειαστεί</small></span>
          <span class="sb-hub-count" id="sbHubInvDismissedCount">0</span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`);

    const settingsDialog = createDialog('sbSettingsDialog', 'Ρυθμίσεις & Εργαλεία', 'Κεντρική συντήρηση, εφαρμογή & ιστορικό', `
      <div class="sb-menu-list">
        <button type="button" class="sb-menu-row" id="sbOpenCentralMaintBtn">
          ${iconBox('wrench')}
          <span class="sb-menu-row-copy"><strong>Συντήρηση στόλου</strong><small>Κατηγορίες, κλίμακες χλμ., ημέρες, ταξινόμηση &amp; ειδοποίηση χλμ.</small></span>
          ${svgIcon('chevron-right')}
        </button>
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
        <button type="button" class="sb-menu-row" data-sb-manage="merge">
          ${iconBox('clipboard-list')}
          <span class="sb-menu-row-copy"><strong>Συγχώνευση service</strong><small>Ενοποίηση διπλών service με διατήρηση αρχείων και αναίρεση</small></span>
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

    // --- 5. Clean Home Fleet Heading + Numeric Plate Search ---
    const bikeList = doc.getElementById('bikeList');
    const fleetHeading = doc.querySelector('#homeView .list-heading.ui-fleet-heading');
    const fleetHeadingTitle = fleetHeading?.querySelector('h2');
    if (fleetHeadingTitle) fleetHeadingTitle.textContent = 'Τα μηχανάκια μου';
    const headingActions = fleetHeading?.querySelector('.list-heading-actions');
    if (headingActions && !doc.getElementById('sbHomeSearchToggle')) {
      const searchToggle = doc.createElement('button');
      searchToggle.id = 'sbHomeSearchToggle';
      searchToggle.type = 'button';
      searchToggle.className = 'round-button sb-home-search-btn';
      searchToggle.setAttribute('aria-label', 'Αναζήτηση πινακίδας');
      searchToggle.setAttribute('aria-expanded', 'false');
      searchToggle.innerHTML = svgIcon('search');
      headingActions.append(searchToggle);
    }
    const fleetSearchWrap = doc.querySelector('.ui-fleet-search');
    if (fleetSearchWrap && !doc.getElementById('sbHomeSearchWrap')) {
      const searchBox = doc.createElement('div');
      searchBox.id = 'sbHomeSearchWrap';
      searchBox.className = 'sb-home-search';
      searchBox.hidden = true;
      searchBox.innerHTML = `
        <label class="sb-visually-hidden" for="sbHomeNumericSearch">Αριθμός πινακίδας</label>
        <input id="sbHomeNumericSearch" type="text" inputmode="numeric" pattern="[0-9]*" autocomplete="off" placeholder="Αριθμός πινακίδας (π.χ. 015)...">
        <button type="button" id="sbHomeSearchClear" class="round-button sb-search-clear" aria-label="Καθαρισμός αναζήτησης" hidden>${svgIcon('x')}</button>
        <button type="button" id="sbHomeSearchClose" class="secondary-button sb-search-close">Κλείσιμο</button>`;
      fleetSearchWrap.after(searchBox);

      const input = doc.getElementById('sbHomeNumericSearch');
      const clearBtn = doc.getElementById('sbHomeSearchClear');
      const closeBtn = doc.getElementById('sbHomeSearchClose');
      const toggleBtn = doc.getElementById('sbHomeSearchToggle');

      const setSearchOpen = open => {
        homeSearchOpen = open;
        searchBox.hidden = !open;
        toggleBtn?.setAttribute('aria-expanded', String(open));
        if (open) {
          input.focus();
          input.select?.();
        } else {
          homeSearchQuery = '';
          input.value = '';
          clearBtn.hidden = true;
          applyFleetControls();
          toggleBtn?.focus?.();
        }
      };

      toggleBtn?.addEventListener('click', () => setSearchOpen(!homeSearchOpen));
      clearBtn?.addEventListener('click', () => {
        homeSearchQuery = '';
        input.value = '';
        clearBtn.hidden = true;
        applyFleetControls();
        input.focus();
      });
      closeBtn?.addEventListener('click', () => setSearchOpen(false));
      input?.addEventListener('input', () => {
        const digits = input.value.replace(/\D+/g, '');
        if (input.value !== digits) input.value = digits;
        homeSearchQuery = digits;
        clearBtn.hidden = !digits;
        applyFleetControls();
      });
      input?.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          setSearchOpen(false);
        }
      });
    }

    const homeIntro = doc.querySelector('#homeView .fleet-page-intro');
    if (homeIntro && !homeIntro.querySelector('.sb-home-brand-icon')) {
      const brand = svgIconToNode('layout-grid');
      brand.classList.add('sb-home-brand-icon');
      homeIntro.prepend(brand);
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
        bikeListObserver.observe(bikeList, { childList: true });
      }
    };

    function plateDigits(name) {
      return (String(name || '').match(/\d+/g) || []).join('');
    }

    function applyFleetControls() {
      if (!bikeList) return;
      bikeListObserver?.disconnect();
      try {
        const cards = Array.from(bikeList.querySelectorAll('.bike-card'));
        const q = homeSearchQuery;
        let shown = 0;

        cards.forEach(card => {
          const name = card.querySelector('h3')?.textContent || '';
          const match = !q || plateDigits(name).includes(q);
          const nextHidden = String(!match);
          if (card.dataset.sbHidden !== nextHidden) card.dataset.sbHidden = nextHidden;
          if (card.dataset.uiFiltered === 'true') card.dataset.uiFiltered = 'false';
          if (match) shown++;
        });

        const empty = doc.getElementById('uiFleetSearchEmpty');
        if (empty) {
          empty.hidden = !(q && cards.length > 0 && shown === 0);
          if (!empty.hidden) empty.textContent = 'Δεν βρέθηκε μηχανάκι με αυτόν τον αριθμό πινακίδας.';
        }
        syncPerimeterObservers(cards);
        updateServiceHubCounts();
      } finally {
        observeBikeList();
      }
    }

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

      const docsTab = doc.createElement('button');
      docsTab.type = 'button';
      docsTab.dataset.uiBikeTab = 'documents';
      docsTab.setAttribute('aria-pressed', 'false');
      docsTab.textContent = 'Έγγραφα';
      detailTabs.append(docsTab);

      const finTab = doc.createElement('button');
      finTab.type = 'button';
      finTab.dataset.uiBikeTab = 'financials';
      finTab.setAttribute('aria-pressed', 'false');
      finTab.textContent = 'Οικονομικά';
      detailTabs.append(finTab);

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

      const docsPanel = doc.createElement('section');
      docsPanel.id = 'sbBikeDocuments';
      docsPanel.className = 'ui-bike-panel';
      docsPanel.dataset.uiBikePanel = 'documents';
      docsPanel.hidden = true;
      const finPanel = doc.createElement('section');
      finPanel.id = 'sbBikeFinancials';
      finPanel.className = 'ui-bike-panel';
      finPanel.dataset.uiBikePanel = 'financials';
      finPanel.hidden = true;
      if (filesPanel) filesPanel.after(docsPanel, finPanel);
      else detailTabs.closest('#detailView')?.append(docsPanel, finPanel);

      doc.getElementById('sbEditPlansBtn')?.addEventListener('click', () => {
        openBikeMaintenanceDialog().catch(err => root.FleetFollowupAdapter?.toast?.(err?.message || 'Δεν άνοιξε η συντήρηση.'));
      });
      if (!doc._sbDetailMaintBound) {
        doc._sbDetailMaintBound = true;
        doc.addEventListener('click', e => {
          if (!e.target?.closest?.('#detailMaintenanceButton')) return;
          e.preventDefault();
          e.stopImmediatePropagation();
          openBikeMaintenanceDialog().catch(err => root.FleetFollowupAdapter?.toast?.(err?.message || 'Δεν άνοιξε η συντήρηση.'));
        }, true);
      }

      const origSetBikeTab = root.FleetUI?.setBikeTab;
      const origSetBikeContext = root.FleetUI?.setBikeContext;
      if (root.FleetUI && typeof origSetBikeTab === 'function') {
        let activeTab = root.FleetUI.currentBikeTab?.() || 'summary';
        const customTabs = new Set(['maintenance', 'documents', 'financials']);
        root.FleetUI.setBikeTab = (name, move = true) => {
          if (customTabs.has(name)) {
            activeTab = name;
            doc.querySelectorAll('[data-ui-bike-panel]').forEach(p => { p.hidden = p.dataset.uiBikePanel !== name; });
            doc.querySelectorAll('[data-ui-bike-tab]').forEach(b => {
              const on = b.dataset.uiBikeTab === name;
              b.classList.toggle('active', on);
              b.setAttribute('aria-pressed', String(on));
            });
            if (name === 'maintenance') renderMaintenancePanel().catch(() => {});
            root.dispatchEvent(new CustomEvent('fleet:bike-tab-change', {
              detail: { tab: name, bikeId: root.FleetSlateData?.getActiveBikeId?.() || '' }
            }));
            return;
          }
          activeTab = name;
          maintPanel.hidden = true;
          docsPanel.hidden = true;
          finPanel.hidden = true;
          [maintTab, docsTab, finTab].forEach(t => {
            t.classList.remove('active');
            t.setAttribute('aria-pressed', 'false');
          });
          origSetBikeTab(name, move);
          if (name === 'history' && doc.getElementById('sbBikeHistoryMode')?.dataset.mode === 'parts') {
            loadBikePartsPanel().catch(() => {});
          }
          root.dispatchEvent(new CustomEvent('fleet:bike-tab-change', {
            detail: { tab: name, bikeId: root.FleetSlateData?.getActiveBikeId?.() || '' }
          }));
        };
        if (typeof origSetBikeContext === 'function') {
          root.FleetUI.setBikeContext = id => {
            origSetBikeContext(id);
            activeTab = root.FleetUI.currentBikeTab?.() || 'summary';
            [
              [maintTab, maintPanel, 'maintenance'],
              [docsTab, docsPanel, 'documents'],
              [finTab, finPanel, 'financials']
            ].forEach(([tabEl, panelEl, key]) => {
              panelEl.hidden = activeTab !== key;
              tabEl.classList.toggle('active', activeTab === key);
              tabEl.setAttribute('aria-pressed', String(activeTab === key));
            });
            if (activeTab === 'history' && doc.getElementById('sbBikeHistoryMode')?.dataset.mode === 'parts') {
              loadBikePartsPanel().catch(() => {});
            }
            root.dispatchEvent(new CustomEvent('fleet:bike-context', { detail: { bikeId: id, tab: activeTab } }));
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
      const E = root.FleetMaintenanceEngine;
      const cfg = root.FleetSlateData?.getCentralSettings?.();
      const items = E ? E.evaluateBikeMaintenance(bike, cfg, bike.maintenanceOverride, E.athensToday()) : [];
      if (!items.length) {
        list.innerHTML = '<p style="color:var(--sb-muted);">Δεν έχουν οριστεί ενεργές κατηγορίες συντήρησης.</p>';
        return;
      }
      const fmtGr = d => E?.formatDateGr?.(d) || String(d || '');
      const sourceLabels = { central: 'Κεντρική ρύθμιση', override: 'Εξαίρεση', local: 'Τοπική', legacy_plan: 'Τοπική' };
      list.innerHTML = items.map(item => {
        const badgeText = item.statusLabel || (item.status === 'overdue' ? 'Εκπρόθεσμο'
          : item.status === 'soon' ? 'Πλησιάζει'
          : item.status === 'ok' ? 'Εντάξει'
          : item.status === 'unknown' ? 'Δεν έχει καταχωριστεί' : 'Χωρίς όριο');
        const parts = [];
        if (item.status === 'unknown') {
          parts.push(item.needsReview ? 'Απαιτείται έλεγχος ιστορικού' : 'Δεν υπάρχει επιβεβαιωμένη καταχώρηση στο ιστορικό');
        } else if (item.status === 'no_limit' || item.status === 'none') {
          parts.push('Χωρίς ενεργό όριο χλμ. ή ημερών');
        } else if (item.triggerReason === 'days' && item.remainingKm != null && item.remainingKm > 0) {
          parts.push(item.remainingDays < 0
            ? `Ημερολογιακό όριο: εκπρόθεσμο ${Math.abs(item.remainingDays)} ημ.`
            : (item.remainingDays === 0
              ? 'Ημερολογιακό όριο: έληξε σήμερα'
              : `Ημερολογιακό όριο: απομένουν ${item.remainingDays} ημ.`));
          parts.push(`Υπόλοιπο ${item.remainingKm.toLocaleString('el-GR')} χλμ.`);
        } else {
          if (item.remainingKm != null) {
            parts.push(item.remainingKm < 0
              ? `Εκπρόθεσμο ${Math.abs(item.remainingKm).toLocaleString('el-GR')} χλμ.`
              : `Απομένουν ${item.remainingKm.toLocaleString('el-GR')} χλμ.`);
          }
          if (item.remainingDays != null) {
            parts.push(item.remainingDays < 0
              ? `Εκπρόθεσμο ${Math.abs(item.remainingDays)} ημ.`
              : `Απομένουν ${item.remainingDays} ημ.`);
          }
        }
        if (item.lastDate || item.lastKm != null) {
          parts.push(`Τελευταίο: ${item.lastDate ? fmtGr(item.lastDate) : '—'}${item.lastKm != null ? ' · ' + Number(item.lastKm).toLocaleString('el-GR') + ' χλμ.' : ''}`);
        }
        if (item.activeTier) {
          parts.push(`Κλίμακα ${Number(item.activeTier.fromKm).toLocaleString('el-GR')}–${item.activeTier.toKm != null ? Number(item.activeTier.toKm).toLocaleString('el-GR') : '∞'} χλμ.`);
        }
        const pct = Math.max(0, Math.min(100, Number(item.progressPct) || 0));
        const srcLabel = sourceLabels[item.source] || 'Κεντρική ρύθμιση';
        const reviewNote = item.needsReview && item.reviewMessage
          ? `<div class="sb-maint-review">${esc(item.reviewMessage)}</div>`
          : '';
        return `<div class="sb-maint-card" data-maint-id="${esc(item.id)}" data-status="${esc(item.status)}">
          <div class="sb-maint-body">
            <div class="sb-maint-top">
              <strong>${esc(item.name)}</strong>
              <span class="sb-source-pill">${esc(srcLabel)}</span>
            </div>
            <small>${esc(parts.join(' · '))}</small>
            ${reviewNote}
            <div class="sb-maint-progress" aria-hidden="true"><span style="width:${pct}%"></span></div>
          </div>
          <span class="sb-status-pill ${esc(item.status || 'ok')}">${esc(badgeText)}</span>
        </div>`;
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
        <text id="sbSummaryRingUnit" class="sb-summary-ring-unit" x="42" y="55" text-anchor="middle">χλμ.</text>
      </svg>`;
      hero.append(ringWrap);

      const reasonBanner = doc.createElement('p');
      reasonBanner.id = 'sbDetailStatusReason';
      reasonBanner.className = 'sb-detail-status-reason';
      reasonBanner.hidden = true;
      hero.after(reasonBanner);

      const syncSummaryWidgets = () => {
        const curKmText = doc.getElementById('detailCurrentKm')?.textContent || '—';
        const kmSub = doc.getElementById('sbDetailKm');
        if (kmSub && kmSub.textContent !== curKmText) kmSub.textContent = curKmText;

        const activeId = root.FleetSlateData?.getActiveBikeId?.();
        const bike = root.FleetSlateData?.getPreparedBike?.(activeId) || root.FleetSlateData?.getBike?.(activeId);
        const ringNum = doc.getElementById('sbSummaryRingNum');
        const ringUnit = doc.getElementById('sbSummaryRingUnit');
        const ringFill = doc.getElementById('sbSummaryRingFill');
        const reasonEl = doc.getElementById('sbDetailStatusReason');
        if (!ringNum || !ringFill) return;
        if (bike) {
          const st = root.FleetSlateData.getStatus(bike);
          const pct = Number.isFinite(st.progressPct) ? Math.max(0, Math.min(100, st.progressPct)) : 0;
          let numText = '—';
          let unitText = 'χλμ.';
          if (st.key === 'unknown' && st.primaryNeedsReview) {
            numText = '!';
            unitText = 'έλεγχος';
          } else if ((st.triggerReason === 'days' || st.remainingKm == null) && st.remainingDays != null) {
            numText = String(Math.abs(Math.round(Number(st.remainingDays))));
            unitText = 'ημ.';
          } else if (st.remainingKm != null) {
            numText = Math.abs(Math.round(Number(st.remainingKm))).toLocaleString('el-GR');
          } else if (st.key === 'unknown') {
            unitText = 'άγνωστο';
          }
          const dash = `${pct} 100`;
          if (ringNum.textContent !== numText) ringNum.textContent = numText;
          if (ringUnit && ringUnit.textContent !== unitText) ringUnit.textContent = unitText;
          if (ringFill.getAttribute('stroke-dasharray') !== dash) ringFill.setAttribute('stroke-dasharray', dash);
          if (reasonEl) {
            const showCalendarReason = st.triggerReason === 'days' && st.remainingKm != null && st.remainingKm > 0;
            const showReviewReason = Boolean(st.summary?.needsReview && st.reviewMessage);
            if (showReviewReason) {
              reasonEl.hidden = false;
              reasonEl.dataset.kind = st.key === 'unknown' ? 'review' : 'warn';
              reasonEl.textContent = showCalendarReason ? `${st.message} · ${st.reviewMessage}` : st.reviewMessage;
            } else if (showCalendarReason) {
              reasonEl.hidden = false;
              reasonEl.dataset.kind = st.key === 'overdue' ? 'danger' : 'warn';
              reasonEl.textContent = st.message;
            } else {
              reasonEl.hidden = true;
              reasonEl.textContent = '';
              delete reasonEl.dataset.kind;
            }
          }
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
      svcBtn.setAttribute('aria-label', 'Νέο service');
      svcBtn.innerHTML = `${svgIcon('wrench')} Νέο service`;
      if (!doc.getElementById('sbSendWorkshopButton')) {
        const wsBtn = doc.createElement('button');
        wsBtn.id = 'sbSendWorkshopButton';
        wsBtn.type = 'button';
        wsBtn.className = 'secondary-action sb-workshop-send-btn';
        wsBtn.setAttribute('aria-label', 'Προς συνεργείο');
        wsBtn.innerHTML = `${svgIcon('send')} Προς συνεργείο`;
        svcBtn.after(wsBtn);
      }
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
        renderInvoiceSummary(root.FleetSlateData?.getInvoiceSummary?.());
        root.FleetSlateData?.refreshInvoiceSummary?.();
        invoicesDialog.showModal();
        return;
      }
      if (['folder', 'obligations', 'cost', 'comparison'].includes(route)) {
        const ev = new CustomEvent('fleet:section', { detail: route, cancelable: true });
        if (!root.dispatchEvent(ev)) {
          setActiveRoute(route === 'comparison' ? 'cost' : route);
          return;
        }
        if (route === 'cost') {
          root.FleetOperations?.open?.('cost');
        }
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
        setServiceHubTab(fleetPartsState.tab === 'parts' ? 'parts' : 'overview');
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
      if (act === 'merge') openServiceMergeDialog(root.FleetSlateData?.getActiveBikeId?.());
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
      return bikes.filter(b =>
        b.workshopPhase === 'in_workshop' ||
        (Array.isArray(b.history) && b.history.some(e => e.type === 'service' && e.workshopPhase === 'in_workshop' && e.lifecycle !== 'completed'))
      );
    }

    function updateServiceHubCounts() {
      const bikes = root.FleetSlateData?.getBikes?.() || [];
      let need = 0;
      bikes.forEach(b => {
        const key = root.FleetSlateData?.getStatus?.(b)?.key || b.maintenanceSummary?.statusKey;
        if (key === 'soon' || key === 'urgent' || key === 'overdue') need++;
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
      if (needDesc) needDesc.textContent = need === 0 ? 'Δεν υπάρχουν εκκρεμή service αυτή τη στιγμή' : 'Πλησιάζουν ή έχουν ξεπεράσει τα όρια συντήρησης';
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

    // --- 8.5 Parts History & Fleet Comparison Controller (#183) ---
    const historyPanel = doc.querySelector('[data-ui-bike-panel="history"]');
    const detailHistEl = doc.getElementById('detailHistory');
    const bikePartsState = { mode: 'all', q: '', category: '', comparableKey: '', lastBikeId: '' };
    const fleetPartsState = { tab: 'overview', mode: 'events', q: '', category: '', comparableKey: '', dateFrom: '', dateTo: '', plate: '', make: '', model: '', sort: 'avg_desc' };
    let returnContext = null; // { kind: 'bike-parts' | 'fleet-parts' }

    function formatEuroCents(cents) {
      if (!Number.isSafeInteger(cents)) return '';
      return (cents / 100).toFixed(2).replace('.', ',') + ' €';
    }
    function formatKmNum(km) {
      if (!Number.isSafeInteger(km)) return 'Μη διαθέσιμο';
      return km.toLocaleString('el-GR') + ' χλμ.';
    }
    function formatDateGrShort(iso) {
      return root.FleetMaintenanceEngine?.formatDateGr?.(iso) || iso || '—';
    }

    if (historyPanel && detailHistEl && !doc.getElementById('sbBikeHistoryMode')) {
      const modeBar = doc.createElement('div');
      modeBar.id = 'sbBikeHistoryMode';
      modeBar.className = 'sb-seg-tabs sb-seg-tabs-bike';
      modeBar.dataset.mode = 'all';
      modeBar.innerHTML = `
        <button type="button" class="sb-seg-tab active" data-sb-bh-mode="all" aria-selected="true">Όλα τα service</button>
        <button type="button" class="sb-seg-tab" data-sb-bh-mode="parts" aria-selected="false">Ανταλλακτικά</button>`;
      const returnBanner = doc.createElement('div');
      returnBanner.id = 'sbBikePartsReturnBanner';
      returnBanner.className = 'sb-return-banner';
      returnBanner.hidden = true;
      returnBanner.innerHTML = `<button type="button" class="secondary-button" id="sbBpBackToPartsBtn">← Επιστροφή στα Ανταλλακτικά</button>`;
      const bikePartsPanel = doc.createElement('div');
      bikePartsPanel.id = 'sbBikePartsPanel';
      bikePartsPanel.className = 'sb-bike-parts-panel';
      bikePartsPanel.hidden = true;
      bikePartsPanel.innerHTML = `
        <div class="sb-parts-toolbar">
          <input id="sbBpSearch" type="search" placeholder="Αναζήτηση ανταλλακτικού (π.χ. σιαγώνες, λάστιχα, C7HSA)..." aria-label="Αναζήτηση ανταλλακτικών μηχανής">
        </div>
        <div class="sb-chip-row" id="sbBpCats" aria-label="Κατηγορίες ανταλλακτικών μηχανής"></div>
        <div id="sbBpCompWrap" class="sb-comp-wrap" hidden>
          <small class="sb-parts-hint">Επίλεξε συγκεκριμένο τύπο/διάσταση για συγκρίσιμα διαστήματα χλμ.:</small>
          <div class="sb-chip-row" id="sbBpComp"></div>
        </div>
        <div id="sbBpMetrics" class="sb-parts-metrics"></div>
        <div id="sbBpTimeline" class="sb-parts-timeline"></div>`;
      detailHistEl.before(modeBar, returnBanner, bikePartsPanel);

      modeBar.addEventListener('click', e => {
        const btn = e.target.closest('[data-sb-bh-mode]');
        if (!btn) return;
        setBikeHistoryMode(btn.dataset.sbBhMode);
      });

      returnBanner.addEventListener('click', async e => {
        if (!e.target.closest('#sbBpBackToPartsBtn')) return;
        const ctx = returnContext;
        returnContext = null;
        returnBanner.hidden = true;
        doc.querySelectorAll('.sb-entry-highlight').forEach(el => el.classList.remove('sb-entry-highlight'));
        if (ctx?.kind === 'fleet-parts') {
          doc.getElementById('detailBackButton')?.click();
          openSection('service');
          setServiceHubTab('parts');
          return;
        }
        setBikeHistoryMode('parts');
      });

      let bpTimer = null;
      doc.getElementById('sbBpSearch')?.addEventListener('input', e => {
        bikePartsState.q = e.target.value || '';
        clearTimeout(bpTimer);
        bpTimer = setTimeout(() => loadBikePartsPanel().catch(() => {}), 140);
      });
      doc.getElementById('sbBpCats')?.addEventListener('click', e => {
        const chip = e.target.closest('[data-sb-bp-cat]');
        if (!chip) return;
        const key = chip.dataset.sbBpCat || '';
        bikePartsState.category = bikePartsState.category === key ? '' : key;
        bikePartsState.comparableKey = '';
        loadBikePartsPanel().catch(() => {});
      });
      doc.getElementById('sbBpComp')?.addEventListener('click', e => {
        const chip = e.target.closest('[data-sb-bp-comp]');
        if (!chip) return;
        const key = chip.dataset.sbBpComp || '';
        bikePartsState.comparableKey = bikePartsState.comparableKey === key ? '' : key;
        loadBikePartsPanel().catch(() => {});
      });
      doc.getElementById('sbBpTimeline')?.addEventListener('click', e => {
        const row = e.target.closest('[data-sb-bp-service]');
        if (!row) return;
        const sid = row.dataset.sbBpService;
        returnContext = { kind: 'bike-parts' };
        setBikeHistoryMode('all');
        highlightServiceCard(sid, '← Επιστροφή στα Ανταλλακτικά');
      });
    }

    function setBikeHistoryMode(mode) {
      bikePartsState.mode = mode === 'parts' ? 'parts' : 'all';
      const bar = doc.getElementById('sbBikeHistoryMode');
      const panel = doc.getElementById('sbBikePartsPanel');
      const ret = doc.getElementById('sbBikePartsReturnBanner');
      if (bar) {
        bar.dataset.mode = bikePartsState.mode;
        bar.querySelectorAll('[data-sb-bh-mode]').forEach(b => {
          const on = b.dataset.sbBhMode === bikePartsState.mode;
          b.classList.toggle('active', on);
          b.setAttribute('aria-selected', String(on));
        });
      }
      if (detailHistEl) detailHistEl.hidden = bikePartsState.mode === 'parts';
      if (panel) panel.hidden = bikePartsState.mode !== 'parts';
      if (bikePartsState.mode === 'parts') {
        if (ret) ret.hidden = true;
        loadBikePartsPanel().catch(() => {});
      }
    }

    function highlightServiceCard(serviceId, backLabel) {
      const ret = doc.getElementById('sbBikePartsReturnBanner');
      const btn = doc.getElementById('sbBpBackToPartsBtn');
      if (ret && btn) {
        btn.textContent = backLabel || '← Επιστροφή στα Ανταλλακτικά';
        ret.hidden = false;
      }
      doc.querySelectorAll('.sb-entry-highlight').forEach(el => el.classList.remove('sb-entry-highlight'));
      if (!serviceId) return;
      const target = detailHistEl?.querySelector(`[data-history-entry="${CSS?.escape ? CSS.escape(serviceId) : serviceId}"]`);
      if (target) {
        target.classList.add('sb-entry-highlight');
        target.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
      }
    }

    async function loadBikePartsPanel() {
      const bikeId = root.FleetSlateData?.getActiveBikeId?.();
      const catsEl = doc.getElementById('sbBpCats');
      const compWrap = doc.getElementById('sbBpCompWrap');
      const compEl = doc.getElementById('sbBpComp');
      const metricsEl = doc.getElementById('sbBpMetrics');
      const timelineEl = doc.getElementById('sbBpTimeline');
      if (!bikeId || !catsEl || !metricsEl || !timelineEl) return;
      if (bikePartsState.lastBikeId && bikePartsState.lastBikeId !== bikeId) {
        bikePartsState.q = '';
        bikePartsState.category = '';
        bikePartsState.comparableKey = '';
        const sIn = doc.getElementById('sbBpSearch');
        if (sIn) sIn.value = '';
      }
      bikePartsState.lastBikeId = bikeId;

      const qs = new URLSearchParams({ bikeId });
      if (bikePartsState.q) qs.set('q', bikePartsState.q);
      if (bikePartsState.category) qs.set('category', bikePartsState.category);
      if (bikePartsState.comparableKey) qs.set('comparableKey', bikePartsState.comparableKey);

      metricsEl.innerHTML = '<p class="sb-parts-loading">Φόρτωση ανταλλακτικών…</p>';
      let data;
      try {
        data = await root.FleetFollowupAdapter.api('/api/admin/parts-history?' + qs.toString(), { forceRead: true });
      } catch (err) {
        metricsEl.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Αποτυχία φόρτωσης.')}</p>`;
        timelineEl.innerHTML = '';
        return;
      }

      const cats = Array.isArray(data.categories) ? data.categories : [];
      catsEl.innerHTML = `<button type="button" class="sb-chip${!bikePartsState.category ? ' active' : ''}" data-sb-bp-cat="">Όλα (${data.totalEvents || 0})</button>` +
        cats.map(c => `<button type="button" class="sb-chip${bikePartsState.category === c.key ? ' active' : ''}" data-sb-bp-cat="${esc(c.key)}">${esc(c.label)} · ${c.count}</button>`).join('');

      const compOpts = Array.isArray(data.comparableOptions) ? data.comparableOptions : [];
      if (compWrap && compEl) {
        if (compOpts.length > 1 && (bikePartsState.category || bikePartsState.q)) {
          compWrap.hidden = false;
          compEl.innerHTML = `<button type="button" class="sb-chip${!bikePartsState.comparableKey ? ' active' : ''}" data-sb-bp-comp="">Όλοι οι τύποι</button>` +
            compOpts.map(o => `<button type="button" class="sb-chip${bikePartsState.comparableKey === o.key ? ' active' : ''}" data-sb-bp-comp="${esc(o.key)}">${esc(o.label)} (${o.count})</button>`).join('');
        } else {
          compWrap.hidden = true;
          compEl.innerHTML = '';
        }
      }

      const sum = data.summary || {};
      const singleComparable = Boolean(data.selectedComparable);
      const lastDate = formatDateGrShort(sum.lastChangeDate);
      const lastKmTxt = Number.isSafeInteger(sum.lastChangeKm) ? formatKmNum(sum.lastChangeKm) : 'Άγνωστα χλμ.';
      const avgTxt = singleComparable
        ? (sum.avgIntervalKm !== null ? formatKmNum(sum.avgIntervalKm) : (sum.statusLabel || 'Ανεπαρκές ιστορικό'))
        : (compOpts.length > 1 ? 'Επίλεξε συγκεκριμένο ανταλλακτικό' : '—');
      const sinceTxt = singleComparable && Number.isSafeInteger(sum.kmSinceLastChange)
        ? formatKmNum(sum.kmSinceLastChange)
        : '—';

      metricsEl.innerHTML = `
        <div class="sb-parts-summary-card">
          ${compOpts.find(c => c.key === data.selectedComparable)?.label ? `<strong class="sb-parts-summary-title">${esc(compOpts.find(c => c.key === data.selectedComparable).label)}</strong>` : ''}
          <div class="sb-parts-summary-grid">
            <div><span>Τελευταία αλλαγή</span><strong>${esc(sum.lastChangeDate ? `${lastDate} · ${lastKmTxt}` : 'Καμία καταγραφή')}</strong></div>
            <div><span>Χλμ. από τελευταία αλλαγή</span><strong>${esc(sinceTxt)}</strong></div>
            <div><span>Μέσο καταγεγραμμένο διάστημα αλλαγών</span><strong>${esc(avgTxt)}</strong>${sum.smallSample ? '<small class="sb-small-sample">Μικρό δείγμα (1 διάστημα)</small>' : ''}</div>
          </div>
          ${data.requiresComparableSelection ? '<p class="sb-parts-hint" style="margin:6px 0 0;">Η κατηγορία περιλαμβάνει διαφορετικά μεγέθη/θέσεις. Επίλεξε συγκεκριμένο ανταλλακτικό παραπάνω για αριθμητικούς δείκτες.</p>' : ''}
        </div>`;

      const events = Array.isArray(data.events) ? data.events : [];
      if (!events.length) {
        timelineEl.innerHTML = '<p class="sb-parts-empty">Δεν βρέθηκαν επιβεβαιωμένες καταγραφές ανταλλακτικών.</p>';
        return;
      }
      timelineEl.innerHTML = events.map(ev => {
        const dt = formatDateGrShort(ev.date);
        const kmStr = ev.km !== null ? formatKmNum(ev.km) : 'Άγνωστα χλμ.';
        const costStr = ev.costCents !== null ? ` · ${formatEuroCents(ev.costCents)}` : '';
        const qtyStr = ev.quantity > 1 ? ` ×${ev.quantity}` : '';
        const badge = ev.invoicedOnly ? '<span class="sb-item-kind-pill">Τιμολόγιο</span>' : '';
        const deltaHtml = ev.deltaKm !== null
          ? `<div class="sb-parts-delta">${ev.deltaKm.toLocaleString('el-GR')} χλμ. από προηγούμενη αλλαγή</div>`
          : (ev.deltaInvalidReason ? '<div class="sb-parts-delta is-muted">Διάστημα μη διαθέσιμο (κενό/reset χλμ.)</div>' : '');
        return `
          <button type="button" class="sb-parts-timeline-item" data-sb-bp-service="${esc(ev.serviceId)}">
            <div class="sb-parts-item-main">
              <strong>${esc(dt)} · ${esc(kmStr)}${esc(costStr)}</strong>
              <span>${esc(ev.label + qtyStr)} ${badge}${ev.supplier ? ` · ${esc(ev.supplier)}` : ''}</span>
            </div>
            ${svgIcon('chevron-right')}
          </button>${deltaHtml}`;
      }).join('');
    }

    function setServiceHubTab(tabName) {
      fleetPartsState.tab = ['overview', 'history', 'parts'].includes(tabName) ? tabName : 'overview';
      const ov = doc.getElementById('sbServiceOverviewPanel');
      const fp = doc.getElementById('sbFleetPartsPanel');
      doc.querySelectorAll('#sbServiceTabs [data-sb-svc-tab]').forEach(btn => {
        const on = btn.dataset.sbSvcTab === fleetPartsState.tab;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', String(on));
      });
      if (fleetPartsState.tab === 'history') {
        fleetPartsState.tab = 'overview';
        if (ov) ov.hidden = false;
        if (fp) fp.hidden = true;
        serviceHub.classList.add('is-hidden');
        doc.getElementById('serviceOrderButton')?.click();
        return;
      }
      if (ov) ov.hidden = fleetPartsState.tab !== 'overview';
      if (fp) fp.hidden = fleetPartsState.tab !== 'parts';
      if (fleetPartsState.tab === 'parts') {
        loadFleetPartsPanel().catch(() => {});
      }
    }

    doc.getElementById('sbServiceTabs')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-svc-tab]');
      if (!btn) return;
      setServiceHubTab(btn.dataset.sbSvcTab);
    });
    doc.getElementById('sbFpMode')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-fp-mode]');
      if (!btn) return;
      fleetPartsState.mode = btn.dataset.sbFpMode === 'compare' ? 'compare' : 'events';
      doc.querySelectorAll('#sbFpMode [data-sb-fp-mode]').forEach(b => {
        const on = b.dataset.sbFpMode === fleetPartsState.mode;
        b.classList.toggle('active', on);
        b.setAttribute('aria-selected', String(on));
      });
      const cc = doc.getElementById('sbFpCompareControls');
      if (cc) cc.hidden = fleetPartsState.mode !== 'compare';
      loadFleetPartsPanel().catch(() => {});
    });
    let fpTimer = null;
    doc.getElementById('sbFpSearch')?.addEventListener('input', e => {
      fleetPartsState.q = e.target.value || '';
      clearTimeout(fpTimer);
      fpTimer = setTimeout(() => loadFleetPartsPanel().catch(() => {}), 140);
    });
    [['sbFpFrom', 'dateFrom'], ['sbFpTo', 'dateTo'], ['sbFpPlate', 'plate'], ['sbFpMake', 'make'], ['sbFpModel', 'model']].forEach(([id, key]) => {
      doc.getElementById(id)?.addEventListener('change', e => {
        fleetPartsState[key] = e.target.value || '';
        loadFleetPartsPanel().catch(() => {});
      });
    });
    doc.getElementById('sbFpClearBtn')?.addEventListener('click', () => {
      Object.assign(fleetPartsState, { q: '', category: '', comparableKey: '', dateFrom: '', dateTo: '', plate: '', make: '', model: '' });
      ['sbFpSearch', 'sbFpFrom', 'sbFpTo', 'sbFpPlate', 'sbFpMake', 'sbFpModel'].forEach(id => {
        const el = doc.getElementById(id);
        if (el) el.value = '';
      });
      loadFleetPartsPanel().catch(() => {});
    });
    doc.getElementById('sbFpCats')?.addEventListener('click', e => {
      const chip = e.target.closest('[data-sb-fp-cat]');
      if (!chip) return;
      const k = chip.dataset.sbFpCat || '';
      fleetPartsState.category = fleetPartsState.category === k ? '' : k;
      fleetPartsState.comparableKey = '';
      loadFleetPartsPanel().catch(() => {});
    });
    doc.getElementById('sbFpComp')?.addEventListener('click', e => {
      const chip = e.target.closest('[data-sb-fp-comp]');
      if (!chip) return;
      fleetPartsState.comparableKey = chip.dataset.sbFpComp || '';
      loadFleetPartsPanel().catch(() => {});
    });
    doc.getElementById('sbFpCompareControls')?.addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-fp-sort]');
      if (!btn) return;
      fleetPartsState.sort = btn.dataset.sbFpSort;
      doc.querySelectorAll('[data-sb-fp-sort]').forEach(b => b.classList.toggle('active', b === btn));
      loadFleetPartsPanel().catch(() => {});
    });
    doc.getElementById('sbFpResults')?.addEventListener('click', async e => {
      const row = e.target.closest('[data-sb-fp-open-bike]');
      if (!row) return;
      const bId = row.dataset.sbFpOpenBike;
      const sId = row.dataset.sbFpOpenService;
      returnContext = { kind: 'fleet-parts' };
      serviceHub.classList.add('is-hidden');
      setBikeHistoryMode('all');
      await root.FleetSlateData?.openBikeAtService?.(bId, sId);
      highlightServiceCard(sId, '← Επιστροφή στα Ανταλλακτικά στόλου');
    });

    function fillSelect(sel, values, emptyLabel, current) {
      if (!sel) return;
      const opts = [`<option value="">${emptyLabel}</option>`].concat(
        (values || []).map(v => `<option value="${esc(v)}"${v === current ? ' selected' : ''}>${esc(v)}</option>`)
      );
      sel.innerHTML = opts.join('');
    }

    async function loadFleetPartsPanel() {
      const catsEl = doc.getElementById('sbFpCats');
      const compEl = doc.getElementById('sbFpComp');
      const compCtrl = doc.getElementById('sbFpCompareControls');
      const resEl = doc.getElementById('sbFpResults');
      if (!catsEl || !resEl) return;

      const qs = new URLSearchParams({ sort: fleetPartsState.sort });
      if (fleetPartsState.q) qs.set('q', fleetPartsState.q);
      if (fleetPartsState.category) qs.set('category', fleetPartsState.category);
      if (fleetPartsState.comparableKey) qs.set('comparableKey', fleetPartsState.comparableKey);
      if (fleetPartsState.dateFrom) qs.set('dateFrom', fleetPartsState.dateFrom);
      if (fleetPartsState.dateTo) qs.set('dateTo', fleetPartsState.dateTo);
      if (fleetPartsState.plate) qs.set('plate', fleetPartsState.plate);
      if (fleetPartsState.make) qs.set('make', fleetPartsState.make);
      if (fleetPartsState.model) qs.set('model', fleetPartsState.model);

      resEl.innerHTML = '<p class="sb-parts-loading">Φόρτωση ανταλλακτικών στόλου…</p>';
      let data;
      try {
        data = await root.FleetFollowupAdapter.api('/api/admin/parts-history?' + qs.toString(), { forceRead: true });
      } catch (err) {
        resEl.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Σφάλμα φόρτωσης.')}</p>`;
        return;
      }

      fillSelect(doc.getElementById('sbFpPlate'), data.filterOptions?.plates, 'Όλες', fleetPartsState.plate);
      fillSelect(doc.getElementById('sbFpMake'), data.filterOptions?.makes, 'Όλες', fleetPartsState.make);
      fillSelect(doc.getElementById('sbFpModel'), data.filterOptions?.models, 'Όλα', fleetPartsState.model);

      const cats = Array.isArray(data.categories) ? data.categories : [];
      catsEl.innerHTML = `<button type="button" class="sb-chip${!fleetPartsState.category ? ' active' : ''}" data-sb-fp-cat="">Όλα (${data.totalEvents || 0})</button>` +
        cats.map(c => `<button type="button" class="sb-chip${fleetPartsState.category === c.key ? ' active' : ''}" data-sb-fp-cat="${esc(c.key)}">${esc(c.label)} · ${c.count}</button>`).join('');

      const compOpts = Array.isArray(data.comparableOptions) ? data.comparableOptions : [];
      if (fleetPartsState.mode === 'compare') {
        if (compCtrl) compCtrl.hidden = false;
        if (!fleetPartsState.comparableKey && compOpts.length) {
          fleetPartsState.comparableKey = compOpts[0].key;
          if (compOpts.length > 1) return loadFleetPartsPanel();
        }
        if (compEl) {
          compEl.innerHTML = compOpts.map(o => `<button type="button" class="sb-chip${(fleetPartsState.comparableKey || data.selectedComparable) === o.key ? ' active' : ''}" data-sb-fp-comp="${esc(o.key)}">${esc(o.label)} (${o.count})</button>`).join('');
        }
        const cmp = data.comparison || {};
        const intLbl = cmp.sampleIntervals === 1 ? '1 διάστημα' : `${cmp.sampleIntervals} διαστήματα`;
        const bikeLbl = cmp.sampleBikes === 1 ? '1 όχημα' : `${cmp.sampleBikes} οχήματα`;
        const fleetAvgTxt = cmp.fleetAvgKm !== null && cmp.fleetAvgKm !== undefined
          ? `${formatKmNum(cmp.fleetAvgKm)} <small>(${intLbl} · ${bikeLbl})</small>`
          : 'Ανεπαρκές ιστορικό στόλου';
        const periodHtml = (fleetPartsState.dateFrom || fleetPartsState.dateTo) && data.periodRuleNote
          ? `<p class="sb-parts-hint">${esc(data.periodRuleNote)}</p>` : '';
        const rows = Array.isArray(cmp.rows) ? cmp.rows : [];
        const rowsHtml = rows.length
          ? rows.map(r => `
              <div class="sb-compare-card" data-sb-compare-bike="${esc(r.bikeId)}">
                <div class="sb-compare-top">
                  <strong>${esc(r.plate)}</strong>
                  <span class="sb-compare-avg">${r.avgIntervalKm !== null ? esc(formatKmNum(r.avgIntervalKm)) : esc(r.statusLabel || 'Ανεπαρκές ιστορικό')}</span>
                </div>
                <div class="sb-compare-meta">
                  <span>Επιβεβαιωμένες αλλαγές: ${r.confirmedCount} · Έγκυρα διαστήματα: ${r.validIntervalCount}</span>
                  ${r.smallSample ? '<span class="sb-small-sample">Μικρό δείγμα</span>' : ''}
                </div>
                <div class="sb-compare-meta">
                  <span>Τελευταίο διάστημα: ${r.lastIntervalKm !== null ? esc(formatKmNum(r.lastIntervalKm)) : '—'}</span>
                  <span>Τελευταίο service: ${esc(formatDateGrShort(r.lastChangeDate))}</span>
                </div>
                ${r.kmSinceLastChange !== null ? `<div class="sb-compare-since">Χλμ. από τελευταία αλλαγή: ${esc(formatKmNum(r.kmSinceLastChange))} (ανολοκλήρωτο)</div>` : ''}
              </div>`).join('')
          : '<p class="sb-parts-empty">Επίλεξε κατηγορία ή ανταλλακτικό για σύγκριση διάρκειας ζωής μεταξύ οχημάτων.</p>';

        resEl.innerHTML = `
          <div class="sb-parts-summary-card">
            <strong class="sb-parts-summary-title">${esc(cmp.comparableLabel || 'Σύγκριση ανταλλακτικού')}</strong>
            <div class="sb-fleet-avg-line"><span>Μέσος όρος στόλου:</span> <strong>${fleetAvgTxt}</strong></div>
            ${periodHtml}
            <p class="sb-parts-disclaimer">${esc(cmp.disclaimer || '')}</p>
          </div>
          <div class="sb-compare-list">${rowsHtml}</div>`;
        return;
      }

      if (compCtrl) compCtrl.hidden = true;
      const events = Array.isArray(data.events) ? data.events : [];
      if (!events.length) {
        resEl.innerHTML = '<p class="sb-parts-empty">Δεν βρέθηκαν επιβεβαιωμένες καταγραφές για τα επιλεγμένα φίλτρα.</p>';
        return;
      }
      resEl.innerHTML = `<div class="sb-parts-timeline">${events.map(ev => {
        const dt = formatDateGrShort(ev.date);
        const kmStr = ev.km !== null ? formatKmNum(ev.km) : 'Άγνωστα χλμ.';
        const costStr = ev.costCents !== null ? ` · ${formatEuroCents(ev.costCents)}` : '';
        const qtyStr = ev.quantity > 1 ? ` ×${ev.quantity}` : '';
        const badge = ev.invoicedOnly ? '<span class="sb-item-kind-pill">Τιμολόγιο</span>' : '';
        return `
          <button type="button" class="sb-parts-timeline-item" data-sb-fp-open-bike="${esc(ev.bikeId)}" data-sb-fp-open-service="${esc(ev.serviceId)}">
            <div class="sb-parts-item-main">
              <strong>${esc(ev.plate)} · ${esc(dt)} · ${esc(kmStr)}${esc(costStr)}</strong>
              <span>${esc(ev.label + qtyStr)} ${badge}${ev.supplier ? ` · ${esc(ev.supplier)}` : ''}</span>
            </div>
            ${svgIcon('chevron-right')}
          </button>`;
      }).join('')}</div>`;
    }

    root.addEventListener('fleet:sync-updated', () => {
      if (!serviceHub.classList.contains('is-hidden') && fleetPartsState.tab === 'parts') {
        loadFleetPartsPanel().catch(() => {});
      }
      if (doc.getElementById('sbBikeHistoryMode')?.dataset.mode === 'parts') {
        loadBikePartsPanel().catch(() => {});
      }
    });

    // --- 9. Invoices Nav Badge & Clean Hub Actions (§3 & §8) ---
    function renderInvoiceSummary(summary) {
      const loaded = Boolean(summary?.loaded);
      const qrRev = Math.max(0, Number(summary?.qrReviewCount ?? summary?.reviewCount ?? 0));
      const unconf = Math.max(0, Number(summary?.unconfirmedAttachmentCount || 0));
      const proc = Math.max(0, Number(summary?.processingCount || 0));
      const pending = Math.max(0, Number(summary?.pendingCount ?? summary?.totalPendingCount ?? (qrRev + unconf)));
      const dismissed = Math.max(0, Number(summary?.dismissedCount || 0));
      const show = loaded && pending > 0;
      const badgeLabel = pending > 99 ? '99+' : String(pending);
      doc.querySelectorAll('[data-sb-invoice-badge]').forEach(el => {
        el.hidden = !show;
        el.textContent = show ? badgeLabel : '';
        if (show) el.setAttribute('aria-label', `${pending} εκκρεμή τιμολόγια και συνημμένα`);
        else el.removeAttribute('aria-label');
      });
      const rEl = doc.getElementById('sbHubInvReviewCount');
      const uEl = doc.getElementById('sbHubInvUnconfCount');
      const pEl = doc.getElementById('sbHubInvProcCount');
      const dEl = doc.getElementById('sbHubInvDismissedCount');
      if (rEl) rEl.textContent = loaded ? String(qrRev) : '—';
      if (uEl) uEl.textContent = loaded ? String(unconf) : '—';
      if (pEl) pEl.textContent = loaded ? String(proc) : '—';
      if (dEl) dEl.textContent = loaded ? String(dismissed) : '—';
    }

    const qrImportDialog = createDialog('sbQrImportDialog', 'Σάρωση νέου QR', 'Υποβολή QR τιμολογίου στην ουρά του Server', `
      <form id="sbQrImportForm" class="sb-modal-form">
        <label class="sb-field"><span>Σύνδεσμος QR τιμολογίου</span>
          <input id="sbQrImportInput" type="url" required maxlength="4096" placeholder="https://...">
        </label>
        <p id="sbQrImportStatus" class="sb-form-status" role="status"></p>
        <div class="sb-modal-actions">
          <button type="button" class="secondary-button" id="sbQrImportCamBtn">Σάρωση με κάμερα</button>
          <button type="submit" class="primary-button" id="sbQrImportSubmitBtn">Υποβολή στην ουρά</button>
          <button type="button" class="ghost-button" id="sbQrImportCloseBtn">Κλείσιμο</button>
        </div>
      </form>`);
    let pendingQrImport = null;
    doc.getElementById('sbQrImportCamBtn')?.addEventListener('click', () => {
      const scanFn = root.FleetFollowupAdapter?.scanQr;
      if (typeof scanFn !== 'function') {
        root.FleetFollowupAdapter?.toast?.('Η κάμερα QR δεν είναι διαθέσιμη σε αυτή τη συσκευή.');
        return;
      }
      scanFn(val => {
        const inp = doc.getElementById('sbQrImportInput');
        if (inp) inp.value = val;
        doc.getElementById('sbQrImportForm')?.requestSubmit();
      });
    });
    doc.getElementById('sbQrImportCloseBtn')?.addEventListener('click', () => qrImportDialog.close());
    doc.getElementById('sbQrImportForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const inp = doc.getElementById('sbQrImportInput');
      const status = doc.getElementById('sbQrImportStatus');
      const submitBtn = doc.getElementById('sbQrImportSubmitBtn');
      const val = inp?.value?.trim() || '';
      if (!val || submitBtn.disabled) return;
      if (pendingQrImport?.value !== val) {
        pendingQrImport = { value: val, targetedOperationId: root.crypto?.randomUUID?.() || String(Date.now()) };
      }
      submitBtn.disabled = true;
      try {
        const res = await root.FleetFollowupAdapter.api('/api/service-documents/import-qr', { method: 'POST', body: pendingQrImport });
        if (!res?.jobId) throw new Error('Δεν επιβεβαιώθηκε η καταχώριση QR.');
        pendingQrImport = null;
        if (inp) inp.value = '';
        if (status) status.textContent = 'Το QR καταχωρίστηκε στην ουρά του Server.';
        root.FleetSlateData?.refreshInvoiceSummary?.();
      } catch (err) {
        if (status) status.textContent = err?.message || 'Αποτυχία υποβολής QR.';
      } finally {
        submitBtn.disabled = false;
      }
    });
    qrImportDialog.addEventListener('close', () => root.FleetSlateData?.refreshInvoiceSummary?.());

    const invoiceHistoryDialog = createDialog('sbInvoiceHistoryDialog', 'Ιστορικό τιμολογίων', 'Καταχωρημένα τιμολόγια PDF και OCR στοιχεία', `
      <div class="sb-modal-toolbar">
        <input id="sbInvHistSearch" type="search" placeholder="Φίλτρο πινακίδας ή προμηθευτή..." aria-label="Αναζήτηση τιμολογίων">
      </div>
      <div id="sbInvHistList" class="sb-menu-list"></div>
      <div class="sb-modal-actions">
        <button type="button" class="secondary-button" id="sbInvHistMoreBtn" hidden>Φόρτωση περισσότερων</button>
        <button type="button" class="ghost-button" id="sbInvHistCloseBtn">Κλείσιμο</button>
      </div>`);
    let invHistRows = [];
    let invHistCursor = '';
    async function loadInvoiceHistory(append = false) {
      const list = doc.getElementById('sbInvHistList');
      const moreBtn = doc.getElementById('sbInvHistMoreBtn');
      if (!append) {
        invHistRows = [];
        invHistCursor = '';
        if (list) list.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση τιμολογίων…</p>';
      }
      const qs = append && invHistCursor ? '?cursor=' + encodeURIComponent(invHistCursor) : '';
      try {
        const res = await root.FleetFollowupAdapter.api('/api/admin/service-documents' + qs, { forceRead: true });
        invHistRows = append ? [...invHistRows, ...(res.documents || [])] : (res.documents || []);
        invHistCursor = res.hasMore ? (res.nextCursor || '') : '';
        if (moreBtn) moreBtn.hidden = !invHistCursor;
        renderInvoiceHistoryList();
      } catch (err) {
        if (list) list.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Σφάλμα φόρτωσης τιμολογίων.')}</p>`;
      }
    }
    function renderInvoiceHistoryList() {
      const list = doc.getElementById('sbInvHistList');
      const q = (doc.getElementById('sbInvHistSearch')?.value || '').trim().toLocaleLowerCase('el');
      if (!list) return;
      const filtered = invHistRows.filter(r => {
        if (!q) return true;
        return [r.bikeName, r.ocr?.supplier, r.ocr?.invoiceNumber, r.name].some(v => String(v || '').toLocaleLowerCase('el').includes(q));
      });
      if (!filtered.length) {
        list.innerHTML = '<p style="color:var(--sb-muted);margin:6px 0;">Δεν βρέθηκαν τιμολόγια.</p>';
        return;
      }
      list.innerHTML = filtered.map(r => {
        const idx = invHistRows.indexOf(r);
        const dt = root.FleetMaintenanceEngine?.formatDateGr?.(r.invoiceDate || r.serviceDate) || r.serviceDate || '—';
        const sup = r.ocr?.supplier ? `${r.ocr.supplier} · ` : '';
        const amt = r.ocr?.totalAmount ? ` · ${r.ocr.totalAmount}€` : '';
        const stLabel = r.linkStateLabel || (r.status === 'confirmed' ? 'Επιβεβαιωμένο' : r.status === 'error' ? 'Σφάλμα' : r.status === 'processing' ? 'Σε επεξεργασία' : (r.isImageAttachment ? 'Μη επιβεβαιωμένη φωτογραφία' : 'Προς έλεγχο'));
        return `<div class="sb-maint-card sb-invhist-card">
          <div class="sb-maint-body">
            <div class="sb-maint-top"><strong>${esc(r.bikeName || 'Μηχανάκι')}</strong><span class="sb-source-pill">${esc(stLabel)}</span></div>
            <small>${esc(`${sup}${dt}${amt}`)}</small>
          </div>
          <div class="sb-invhist-actions">
            ${r.key ? `<button type="button" class="sb-vbar-btn" data-sb-invhist-view="${idx}" aria-label="Προβολή αρχείου">${svgIcon('eye')}</button>` : ''}
            ${r.key ? `<button type="button" class="sb-vbar-btn" data-sb-invhist-dl="${idx}" aria-label="Λήψη αρχείου">${svgIcon('download')}</button>` : ''}
            ${r.qrUrl ? `<button type="button" class="sb-vbar-btn" data-sb-invhist-qr="${idx}" aria-label="Προβολή QR">${svgIcon('qr-code')}</button>` : ''}
            ${r.isImageAttachment && r.status !== 'confirmed' ? `<button type="button" class="secondary-button" data-sb-invhist-reprocess="${idx}">QR από φωτο</button>` : ''}
            ${r.jobId && r.canUndoManualLink ? `<button type="button" class="secondary-button" data-sb-invhist-undo="${idx}">Αναίρεση επιλογής</button>` : ''}
          </div>
        </div>`;
      }).join('');
    }
    doc.getElementById('sbInvHistSearch')?.addEventListener('input', renderInvoiceHistoryList);
    doc.getElementById('sbInvHistMoreBtn')?.addEventListener('click', () => loadInvoiceHistory(true));
    doc.getElementById('sbInvHistCloseBtn')?.addEventListener('click', () => invoiceHistoryDialog.close());
    doc.getElementById('sbInvHistList')?.addEventListener('click', async e => {
      const v = e.target.closest('[data-sb-invhist-view]');
      if (v) return void root.FleetSlateData?.openDocument?.(invHistRows[Number(v.dataset.sbInvhistView)]?.key);
      const d = e.target.closest('[data-sb-invhist-dl]');
      if (d) {
        const rec = invHistRows[Number(d.dataset.sbInvhistDl)];
        return void root.FleetSlateData?.downloadDocument?.(rec?.key, rec?.name);
      }
      const q = e.target.closest('[data-sb-invhist-qr]');
      if (q) return void root.FleetSlateData?.showQr?.(invHistRows[Number(q.dataset.sbInvhistQr)]?.qrUrl);
      const rp = e.target.closest('[data-sb-invhist-reprocess]');
      if (rp && !rp.disabled) {
        const rec = invHistRows[Number(rp.dataset.sbInvhistReprocess)];
        if (!rec) return;
        rp.disabled = true;
        try {
          const res = await root.FleetFollowupAdapter.api('/api/admin/service-documents/reprocess-photo', {
            method: 'POST',
            body: { bikeId: rec.bikeId, entryId: rec.entryId, key: rec.key }
          });
          root.FleetFollowupAdapter?.toast?.(res.message || 'Ο έλεγχος QR ολοκληρώθηκε.');
          root.FleetSlateData?.refreshInvoiceSummary?.();
          await loadInvoiceHistory(false);
        } catch (err) {
          rp.disabled = false;
          root.FleetFollowupAdapter?.toast?.(err?.message || 'Αποτυχία ελέγχου QR.');
        }
        return;
      }
      const un = e.target.closest('[data-sb-invhist-undo]');
      if (un && !un.disabled) {
        const rec = invHistRows[Number(un.dataset.sbInvhistUndo)];
        if (!rec?.jobId) return;
        un.disabled = true;
        try {
          await root.FleetFollowupAdapter.api('/api/admin/service-documents/undo-manual-link', {
            method: 'POST',
            body: { jobId: rec.jobId, confirm: true }
          });
          root.FleetFollowupAdapter?.toast?.('Η χειροκίνητη επιλογή αναιρέθηκε.');
          root.FleetSlateData?.refreshInvoiceSummary?.();
          await loadInvoiceHistory(false);
        } catch (err) {
          un.disabled = false;
          root.FleetFollowupAdapter?.toast?.(err?.message || 'Αποτυχία αναίρεσης.');
        }
      }
    });

    const dismissedJobsDialog = createDialog('sbDismissedJobsDialog', 'Καταργημένες εκκρεμότητες', 'Μπορούν να επανέλθουν με ασφάλεια στη λίστα ελέγχου', `
      <div id="sbDismissedList" class="sb-menu-list"></div>
      <div class="sb-modal-actions"><button type="button" class="ghost-button" id="sbDismissedCloseBtn">Κλείσιμο</button></div>`);
    doc.getElementById('sbDismissedCloseBtn')?.addEventListener('click', () => dismissedJobsDialog.close());
    async function openDismissedJobsDialog() {
      const list = doc.getElementById('sbDismissedList');
      if (list) list.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση…</p>';
      dismissedJobsDialog.showModal();
      try {
        const { dismissed = [] } = await root.FleetFollowupAdapter.api('/api/admin/service-documents/job-inspect?dismissed=1', { forceRead: true });
        if (!dismissed.length) {
          list.innerHTML = '<p style="color:var(--sb-muted);margin:6px 0;">Δεν υπάρχουν καταργημένες εκκρεμότητες.</p>';
          return;
        }
        list.innerHTML = dismissed.map(item => `<div class="sb-maint-card">
          <div class="sb-maint-body">
            <strong>${esc(item.bikeName || item.bikeId || item.machineId || 'Τιμολόγιο QR')}</strong>
            <small>${esc(item.jobReasonLabel || item.reason || item.name || '')}${item.dismissReason ? ' · Αιτιολογία: ' + esc(item.dismissReason) : ''}</small>
          </div>
          <button type="button" class="secondary-button" data-sb-reopen-job="${esc(item.jobId)}">Επαναφορά</button>
        </div>`).join('');
      } catch (err) {
        list.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Σφάλμα φόρτωσης.')}</p>`;
      }
    }
    doc.getElementById('sbDismissedList')?.addEventListener('click', async e => {
      const btn = e.target.closest('[data-sb-reopen-job]');
      if (!btn || btn.disabled) return;
      const why = (root.prompt('Αιτιολογία επαναφοράς στον έλεγχο:', 'Επαναφορά στον έλεγχο από χρήστη') || '').trim();
      if (why.length < 3) return;
      btn.disabled = true;
      try {
        await root.FleetFollowupAdapter.api('/api/admin/service-documents/reopen', {
          method: 'POST',
          body: { jobId: btn.dataset.sbReopenJob, reason: why, confirm: true }
        });
        root.FleetFollowupAdapter.toast('Η εκκρεμότητα επανήλθε στον έλεγχο.');
        root.FleetSlateData?.refreshInvoiceSummary?.();
        await openDismissedJobsDialog();
      } catch (err) {
        btn.disabled = false;
        root.FleetFollowupAdapter.toast(err?.message || 'Αποτυχία επαναφοράς.');
      }
    });

    const mergeServiceDialog = createDialog('sbMergeServiceDialog', 'Συγχώνευση service', 'Ενοποίηση διπλών service με διατήρηση αρχείων και δυνατότητα αναίρεσης', `
      <form id="sbMergeForm" class="sb-modal-form">
        <input id="sbMergeBikeId" type="hidden">
        <label class="sb-field"><span>Κύριο service (παραμένει)</span><select id="sbMergePrimary" required></select></label>
        <label class="sb-field"><span>Δευτερεύον service (ενσωματώνεται)</span><select id="sbMergeSecondary" required></select></label>
        <label class="sb-field"><span>Αιτιολογία (προαιρετικά)</span><input id="sbMergeReason" type="text" maxlength="500" placeholder="π.χ. Διπλή καταχώρηση ίδιου service"></label>
        <div id="sbMergePreviewBox" class="sb-form-status" role="status"></div>
        <p id="sbMergeError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="button" class="secondary-button" id="sbMergePreviewBtn">Προεπισκόπηση</button>
          <button type="submit" class="primary-button" id="sbMergeConfirmBtn">Επιβεβαίωση συγχώνευσης</button>
          <button type="button" class="ghost-button" id="sbMergeCloseBtn">Κλείσιμο</button>
        </div>
      </form>
      <hr class="sb-divider">
      <div class="sb-field"><span>Ιστορικό συγχωνεύσεων</span><div id="sbMergeHistoryList" class="sb-menu-list"></div></div>`);
    doc.getElementById('sbMergeCloseBtn')?.addEventListener('click', () => mergeServiceDialog.close());

    function formatMergeServiceOption(entry) {
      const dt = root.FleetMaintenanceEngine?.formatDateGr?.(entry.date) || entry.date || '—';
      const kmTxt = entry.km != null ? Number(entry.km).toLocaleString('el-GR') + ' χλμ.' : 'Χωρίς χλμ.';
      const invCnt = Array.isArray(entry.attachments) ? entry.attachments.length : 0;
      const tasksTxt = Array.isArray(entry.tasks) && entry.tasks.length ? ' · ' + entry.tasks.slice(0, 2).join(', ') : '';
      const invTxt = invCnt ? ` · ${invCnt} αρχ.` : ' · Χωρίς τιμολόγιο';
      return `${dt} · ${kmTxt}${entry.workshop ? ' · ' + entry.workshop : ''}${invTxt}${tasksTxt}`;
    }

    async function renderMergeHistoryList(bikeId) {
      const box = doc.getElementById('sbMergeHistoryList');
      if (!box) return;
      try {
        const res = await root.FleetFollowupAdapter.api('/api/admin/service-merge?bikeId=' + encodeURIComponent(bikeId), { forceRead: true });
        const merges = Array.isArray(res?.merges) ? res.merges : [];
        if (!merges.length) {
          box.innerHTML = '<p style="color:var(--sb-muted);margin:4px 0;">Δεν υπάρχουν συγχωνεύσεις για αυτή τη μηχανή.</p>';
          return;
        }
        box.innerHTML = merges.map(m => `<div class="sb-maint-card">
          <div class="sb-maint-body">
            <strong>${m.unmergedAt ? 'Αναιρέθηκε' : 'Ενεργή συγχώνευση'}</strong>
            <small>${esc(String(m.mergedAt || '').slice(0, 10))}${m.reason ? ' · ' + esc(m.reason) : ''}</small>
          </div>
          ${m.unmergedAt ? '' : `<button type="button" class="secondary-button" data-sb-unmerge="${esc(m.mergeId || m.id)}">Αναίρεση</button>`}
        </div>`).join('');
      } catch (err) {
        box.innerHTML = `<p style="color:var(--sb-danger);">${esc(err?.message || 'Σφάλμα φόρτωσης ιστορικού συγχωνεύσεων.')}</p>`;
      }
    }

    async function openServiceMergeDialog(bikeId) {
      if (!bikeId) return;
      const bikeInp = doc.getElementById('sbMergeBikeId');
      const primSel = doc.getElementById('sbMergePrimary');
      const secSel = doc.getElementById('sbMergeSecondary');
      const prevBox = doc.getElementById('sbMergePreviewBox');
      const errEl = doc.getElementById('sbMergeError');
      const reasonEl = doc.getElementById('sbMergeReason');
      if (bikeInp) bikeInp.value = bikeId;
      if (prevBox) prevBox.textContent = '';
      if (errEl) errEl.textContent = '';
      if (reasonEl) reasonEl.value = '';
      mergeServiceDialog.showModal();
      const bike = await root.FleetSlateData?.ensureBikeHistory?.(bikeId);
      const services = (bike?.history || []).filter(e => e && e.type !== 'check');
      const opts = services.length
        ? services.map(s => `<option value="${esc(s.id)}">${esc(formatMergeServiceOption(s))}</option>`).join('')
        : '<option value="">Δεν υπάρχουν service</option>';
      if (primSel) primSel.innerHTML = opts;
      if (secSel) secSel.innerHTML = opts;
      if (secSel && services.length > 1) secSel.value = services[1].id;
      const confirmBtn = doc.getElementById('sbMergeConfirmBtn');
      const previewBtn = doc.getElementById('sbMergePreviewBtn');
      if (confirmBtn) confirmBtn.disabled = services.length < 2;
      if (previewBtn) previewBtn.disabled = services.length < 2;
      await renderMergeHistoryList(bikeId);
    }

    async function runMergePreview() {
      const bikeId = doc.getElementById('sbMergeBikeId')?.value || '';
      const primaryEntryId = doc.getElementById('sbMergePrimary')?.value || '';
      const secondaryEntryId = doc.getElementById('sbMergeSecondary')?.value || '';
      const prevBox = doc.getElementById('sbMergePreviewBox');
      const errEl = doc.getElementById('sbMergeError');
      if (errEl) errEl.textContent = '';
      if (!bikeId || !primaryEntryId || !secondaryEntryId || primaryEntryId === secondaryEntryId) {
        if (errEl) errEl.textContent = 'Επίλεξε δύο διαφορετικά service της ίδιας μηχανής.';
        return null;
      }
      const res = await root.FleetFollowupAdapter.api('/api/admin/service-merge/preview', {
        method: 'POST',
        body: { bikeId, primaryEntryId, secondaryEntryId }
      });
      if (prevBox && res?.preview && res?.merged) {
        const m = res.merged;
        const kmMismatch = res.primary?.km !== res.secondary?.km;
        prevBox.textContent = `Μετά τη συγχώνευση: ${m.tasks?.length || 0} εργασίες · ${m.totalInvoices || 0} αρχεία · ${m.movedJobs || 0} εργασίες QR${kmMismatch ? ' (Διαφορά χιλιομέτρων ' + res.primary?.km + ' / ' + res.secondary?.km + ')' : ''}`;
      }
      return res;
    }

    doc.getElementById('sbMergePreviewBtn')?.addEventListener('click', () => {
      runMergePreview().catch(err => {
        const errEl = doc.getElementById('sbMergeError');
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία προεπισκόπησης.';
      });
    });

    doc.getElementById('sbMergeForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      const bikeId = doc.getElementById('sbMergeBikeId')?.value || '';
      const primaryEntryId = doc.getElementById('sbMergePrimary')?.value || '';
      const secondaryEntryId = doc.getElementById('sbMergeSecondary')?.value || '';
      const reason = (doc.getElementById('sbMergeReason')?.value || '').trim();
      const errEl = doc.getElementById('sbMergeError');
      const btn = doc.getElementById('sbMergeConfirmBtn');
      if (!bikeId || !primaryEntryId || !secondaryEntryId || primaryEntryId === secondaryEntryId) {
        if (errEl) errEl.textContent = 'Επίλεξε δύο διαφορετικά service της ίδιας μηχανής.';
        return;
      }
      btn.disabled = true;
      if (errEl) errEl.textContent = '';
      try {
        await root.FleetFollowupAdapter.api('/api/admin/service-merge', {
          method: 'POST',
          body: { bikeId, primaryEntryId, secondaryEntryId, reason, confirm: true }
        });
        root.FleetFollowupAdapter?.toast?.('Τα service συγχωνεύτηκαν με ασφάλεια.');
        mergeServiceDialog.close();
        await root.FleetSlateData?.syncNow?.(true);
        root.FleetSlateData?.refreshInvoiceSummary?.();
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Η συγχώνευση απέτυχε.';
      } finally {
        btn.disabled = false;
      }
    });

    doc.getElementById('sbMergeHistoryList')?.addEventListener('click', async e => {
      const btn = e.target.closest('[data-sb-unmerge]');
      if (!btn || btn.disabled) return;
      const bikeId = doc.getElementById('sbMergeBikeId')?.value || '';
      const errEl = doc.getElementById('sbMergeError');
      btn.disabled = true;
      if (errEl) errEl.textContent = '';
      try {
        await root.FleetFollowupAdapter.api('/api/admin/service-merge/unmerge', {
          method: 'POST',
          body: { mergeId: btn.dataset.sbUnmerge, reason: 'Αναίρεση συγχώνευσης από χρήστη', confirm: true }
        });
        root.FleetFollowupAdapter?.toast?.('Η συγχώνευση αναιρέθηκε και τα service επανήλθαν.');
        await root.FleetSlateData?.syncNow?.(true);
        root.FleetSlateData?.refreshInvoiceSummary?.();
        await openServiceMergeDialog(bikeId);
      } catch (err) {
        btn.disabled = false;
        if (errEl) errEl.textContent = err?.message || 'Η αναίρεση συγχώνευσης απέτυχε.';
      }
    });

    doc.getElementById('sbInvScanBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      pendingQrImport = null;
      const status = doc.getElementById('sbQrImportStatus');
      if (status) status.textContent = '';
      const camBtn = doc.getElementById('sbQrImportCamBtn');
      if (camBtn) camBtn.hidden = !root.FleetFollowupAdapter?.scanQr;
      qrImportDialog.showModal();
    });
    doc.getElementById('sbInvReviewBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      root.FleetFollowup?.open?.('pending', { viewMode: 'qr_review' });
    });
    doc.getElementById('sbInvUnconfBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      root.FleetFollowup?.open?.('pending', { viewMode: 'unconfirmed_attachment' });
    });
    doc.getElementById('sbInvProcBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      root.FleetFollowup?.open?.('pending', { viewMode: 'processing' });
    });
    doc.getElementById('sbInvHistoryBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      invoiceHistoryDialog.showModal();
      loadInvoiceHistory(false);
    });
    doc.getElementById('sbInvDismissedBtn')?.addEventListener('click', () => {
      invoicesDialog.close();
      openDismissedJobsDialog();
    });

    // --- 10. History Vertical Invoice Bar Handlers (§4) ---
    const docSelectDialog = createDialog('sbDocSelectDialog', 'Επιλογή τιμολογίου', 'Το service έχει περισσότερα από ένα επισυναπτόμενα', `
      <div id="sbDocSelectList" class="sb-menu-list"></div>
      <div class="sb-modal-actions"><button type="button" class="ghost-button" id="sbDocSelectClose">Ακύρωση</button></div>`);
    doc.getElementById('sbDocSelectClose')?.addEventListener('click', () => docSelectDialog.close());

    const invoiceMoreDialog = createDialog('sbInvoiceMoreDialog', 'Ενέργειες τιμολογίου', '', `
      <div class="sb-menu-list" role="menu">
        <button type="button" class="sb-menu-row" role="menuitem" id="sbMoreOcrBtn">
          ${iconBox('clipboard-list')}
          <span class="sb-menu-row-copy"><strong>Αναλυτικά αποτελέσματα OCR</strong><small>Προβολή αναγνωρισμένων πεδίων &amp; εργασιών</small></span>
          ${svgIcon('chevron-right')}
        </button>
        <button type="button" class="sb-menu-row" role="menuitem" id="sbMoreDeleteBtn">
          ${iconBox('trash')}
          <span class="sb-menu-row-copy"><strong style="color:var(--sb-danger);">Διαγραφή τιμολογίου</strong><small>Διαγράφεται μόνο το αρχείο, όχι το service</small></span>
          ${svgIcon('chevron-right')}
        </button>
      </div>`);

    const ocrViewerDialog = createDialog('sbOcrViewerDialog', 'Αναλυτικά αποτελέσματα OCR', '', `
      <div id="sbOcrViewerBody" class="sb-ocr-viewer"></div>
      <div class="sb-modal-actions">
        <button type="button" class="primary-button" id="sbOcrReviewActionBtn" hidden>Έλεγχος &amp; αποθήκευση</button>
        <button type="button" class="ghost-button" id="sbOcrViewerCloseBtn">Κλείσιμο</button>
      </div>`);
    doc.getElementById('sbOcrViewerCloseBtn')?.addEventListener('click', () => ocrViewerDialog.close());

    let pendingMoreDoc = null;
    let pendingOcrDoc = null;
    function pickAttachment(docs, title, onPick) {
      if (!docs.length) return;
      if (docs.length === 1) return void onPick(docs[0]);
      const list = doc.getElementById('sbDocSelectList');
      const h2 = docSelectDialog.querySelector('.dialog-header h2');
      if (h2) h2.textContent = title;
      if (list) {
        list.innerHTML = docs.map((d, i) => `<button type="button" class="sb-menu-row" data-sb-pick-doc="${i}">
          ${iconBox('receipt-text')}
          <span class="sb-menu-row-copy"><strong>Τιμολόγιο ${i + 1}</strong><small>${esc(d.name)}</small></span>
          ${svgIcon('chevron-right')}
        </button>`).join('');
        list.onclick = ev => {
          const b = ev.target.closest('[data-sb-pick-doc]');
          if (!b) return;
          docSelectDialog.close();
          onPick(docs[Number(b.dataset.sbPickDoc)]);
        };
      }
      docSelectDialog.showModal();
    }

    function openOcrViewer(item) {
      pendingOcrDoc = item;
      const body = doc.getElementById('sbOcrViewerBody');
      const revBtn = doc.getElementById('sbOcrReviewActionBtn');
      if (body) {
        if (item.ocrHtml) {
          body.innerHTML = item.ocrHtml;
          body.querySelector('summary')?.remove();
          body.querySelectorAll('[data-review-document], [data-load-invoice-text]').forEach(el => {
            if (el.matches('[data-review-document]')) el.remove();
          });
        } else {
          body.innerHTML = '<p style="color:var(--sb-muted);">Δεν υπάρχουν αποθηκευμένα αναλυτικά αποτελέσματα OCR για αυτό το τιμολόγιο.</p>';
        }
      }
      if (revBtn) revBtn.hidden = !item.hasReviewBtn;
      ocrViewerDialog.showModal();
    }

    doc.getElementById('sbOcrReviewActionBtn')?.addEventListener('click', () => {
      if (!pendingOcrDoc) return;
      ocrViewerDialog.close();
      root.FleetSlateData?.openDocumentReview?.(pendingOcrDoc.entryId, pendingOcrDoc.key);
    });
    doc.getElementById('sbMoreOcrBtn')?.addEventListener('click', () => {
      if (!pendingMoreDoc) return;
      invoiceMoreDialog.close();
      openOcrViewer(pendingMoreDoc);
    });
    doc.getElementById('sbMoreDeleteBtn')?.addEventListener('click', () => {
      if (!pendingMoreDoc || !pendingMoreDoc.canDelete) return;
      const target = pendingMoreDoc;
      invoiceMoreDialog.close();
      root.FleetSlateData?.deleteDocument?.(target.entryId, target.key);
    });

    // --- 11. Workshop Send & Lifecycle Action Modals (§6 & §7) ---
    const workshopSendDialog = createDialog('sbWorkshopSendDialog', 'Αποστολή στο συνεργείο', 'Καταχώρηση αποστολής με αυτόματη μεταφορά ενεργών σημειώσεων', `
      <form id="sbWorkshopSendForm" class="sb-modal-form">
        <div class="sb-grid-2">
          <label class="sb-field"><span>Ημερομηνία</span><input id="sbWsDate" type="date" required></label>
          <label class="sb-field"><span>Τελευταία χιλιόμετρα</span><input id="sbWsKm" type="number" min="0" max="2000000000" required></label>
        </div>
        <div class="sb-requested-block">
          <span class="sb-requested-label"><strong>Ενεργές σημειώσεις «Επόμενο service»</strong> (θα μεταφερθούν αυτόματα)</span>
          <ul id="sbWsNotesPreview" class="sb-requested-list"></ul>
        </div>
        <label class="sb-field"><span>Πρόσθετη σημείωση (προαιρετικά)</span>
          <textarea id="sbWsExtraNote" rows="2" maxlength="500" placeholder="Παρατηρήσεις για το συνεργείο..."></textarea>
        </label>
        <p id="sbWsError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbWsSubmitBtn">Επιβεβαίωση αποστολής</button>
          <button type="button" class="ghost-button" id="sbWsCancelBtn">Άκυρο</button>
        </div>
      </form>`);
    doc.getElementById('sbWsCancelBtn')?.addEventListener('click', () => workshopSendDialog.close());
    let wsSendOp = null;
    doc.getElementById('sbSendWorkshopButton')?.addEventListener('click', async () => {
      const bikeId = root.FleetSlateData?.getActiveBikeId?.();
      if (!bikeId) return;
      const ensuredBike = await root.FleetSlateData?.ensureBikeHistory?.(bikeId);
      if (!root.FleetSlateData?.canWriteLifecycle?.(bikeId)) {
        root.FleetFollowupAdapter?.toast?.('Ξεκλείδωσε με PIN διαχειριστή για να στείλεις το μηχανάκι στο συνεργείο.');
        return;
      }
      const bike = ensuredBike || root.FleetSlateData?.getPreparedBike?.(bikeId) || root.FleetSlateData?.getBike?.(bikeId);
      if (!bike) return;
      const dateEl = doc.getElementById('sbWsDate');
      const kmEl = doc.getElementById('sbWsKm');
      const previewEl = doc.getElementById('sbWsNotesPreview');
      const noteEl = doc.getElementById('sbWsExtraNote');
      const errEl = doc.getElementById('sbWsError');
      if (dateEl) dateEl.value = root.FleetMaintenanceEngine?.athensToday?.() || new Date().toISOString().slice(0, 10);
      if (kmEl) kmEl.value = String(Math.round(Number(bike.currentKm) || 0));
      if (noteEl) noteEl.value = '';
      if (errEl) errEl.textContent = '';
      const activeNotes = (Array.isArray(bike.nextServiceNotes) ? bike.nextServiceNotes : []).filter(n => n.status === 'pending');
      if (previewEl) {
        previewEl.innerHTML = activeNotes.length
          ? activeNotes.map(n => `<li>${esc(n.text)}</li>`).join('')
          : '<li style="list-style:none;margin-left:-14px;color:var(--sb-muted);">Δεν υπάρχουν ενεργές σημειώσεις επόμενου service.</li>';
      }
      wsSendOp = {
        bikeId,
        entryId: root.crypto?.randomUUID?.() || String(Date.now()),
        operationId: root.crypto?.randomUUID?.() || String(Date.now())
      };
      workshopSendDialog.showModal();
    });
    doc.getElementById('sbWorkshopSendForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!wsSendOp) return;
      const submitBtn = doc.getElementById('sbWsSubmitBtn');
      const errEl = doc.getElementById('sbWsError');
      const date = doc.getElementById('sbWsDate')?.value;
      const km = Number(doc.getElementById('sbWsKm')?.value);
      const extraNote = doc.getElementById('sbWsExtraNote')?.value?.trim() || '';
      if (!date || !Number.isSafeInteger(km) || km < 0) {
        if (errEl) errEl.textContent = 'Συμπλήρωσε έγκυρη ημερομηνία και χιλιόμετρα.';
        return;
      }
      submitBtn.disabled = true;
      if (errEl) errEl.textContent = '';
      try {
        await root.FleetPremiumWriteLifecycle?.({
          bikeId: wsSendOp.bikeId,
          entryId: wsSendOp.entryId,
          revision: 0,
          operationId: wsSendOp.operationId,
          action: 'send',
          data: { date, km, ...(extraNote ? { notes: extraNote } : {}), transferNextNotes: true }
        });
        workshopSendDialog.close();
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία αποστολής στο συνεργείο.';
      } finally {
        submitBtn.disabled = false;
      }
    });

    const receiveDialog = createDialog('sbReceiveDialog', 'Παραλαβή από συνεργείο', 'Επιβεβαίωση επιστροφής (δεν απαιτείται τιμολόγιο)', `
      <form id="sbReceiveForm" class="sb-modal-form">
        <label class="sb-field"><span>Ημερομηνία παραλαβής</span><input id="sbRecDate" type="date" required></label>
        <label class="sb-field"><span>Παρατήρηση (προαιρετικά)</span><input id="sbRecNote" type="text" maxlength="500"></label>
        <label class="sb-check-row"><input id="sbRecCompleteNow" type="checkbox"> <span>Ολοκλήρωση service αμέσως (χωρίς αναμονή τιμολογίου)</span></label>
        <p id="sbRecError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbRecSubmitBtn">Επιβεβαίωση παραλαβής</button>
          <button type="button" class="ghost-button" id="sbRecCancelBtn">Άκυρο</button>
        </div>
      </form>`);
    doc.getElementById('sbRecCancelBtn')?.addEventListener('click', () => receiveDialog.close());
    let pendingReceiveCtx = null;
    doc.getElementById('sbReceiveForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!pendingReceiveCtx) return;
      const btn = doc.getElementById('sbRecSubmitBtn');
      const errEl = doc.getElementById('sbRecError');
      const date = doc.getElementById('sbRecDate')?.value;
      const notes = doc.getElementById('sbRecNote')?.value?.trim();
      const completeNow = Boolean(doc.getElementById('sbRecCompleteNow')?.checked);
      btn.disabled = true;
      try {
        const res = await root.FleetPremiumWriteLifecycle?.({
          bikeId: pendingReceiveCtx.bikeId,
          entryId: pendingReceiveCtx.entryId,
          revision: pendingReceiveCtx.revision,
          operationId: pendingReceiveCtx.receiveOperationId,
          action: 'receive',
          data: { date, ...(notes ? { notes } : {}) }
        });
        if (completeNow) {
          const nextRev = Number(res?.entry?.cloudRevision ?? (pendingReceiveCtx.revision + 1));
          await root.FleetPremiumWriteLifecycle?.({
            bikeId: pendingReceiveCtx.bikeId,
            entryId: pendingReceiveCtx.entryId,
            revision: nextRev,
            operationId: pendingReceiveCtx.completeOperationId,
            action: 'complete',
            data: notes ? { notes } : {}
          });
        }
        receiveDialog.close();
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία παραλαβής.';
      } finally {
        btn.disabled = false;
      }
    });

    const completeDialog = createDialog('sbCompleteDialog', 'Ολοκλήρωση χωρίς τιμολόγιο', 'Καταχώρηση εργασιών χειροκίνητα', `
      <form id="sbCompleteForm" class="sb-modal-form">
        <div class="sb-check-group">
          <label class="sb-check-row"><input id="sbCompOil" type="checkbox"> <span>Αλλαγή λαδιών</span></label>
          <label class="sb-check-row"><input id="sbCompMajor" type="checkbox"> <span>Μεγάλο service</span></label>
        </div>
        <label class="sb-field"><span>Εργασίες (μία ανά γραμμή)</span><textarea id="sbCompTasks" rows="3" placeholder="Αλλαγή λαδιών&#10;Έλεγχος φρένων"></textarea></label>
        <div class="sb-grid-2">
          <label class="sb-field"><span>Κόστος (€)</span><input id="sbCompCost" type="text" inputmode="decimal" placeholder="π.χ. 45"></label>
          <label class="sb-field"><span>Ημερομηνία παραλαβής</span><input id="sbCompDate" type="date" required></label>
        </div>
        <label class="sb-field"><span>Σχόλια</span><input id="sbCompNotes" type="text" maxlength="500"></label>
        <p id="sbCompError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbCompSubmitBtn">Ολοκλήρωση service</button>
          <button type="button" class="ghost-button" id="sbCompCancelBtn">Άκυρο</button>
        </div>
      </form>`);
    doc.getElementById('sbCompCancelBtn')?.addEventListener('click', () => completeDialog.close());
    let pendingCompleteCtx = null;
    doc.getElementById('sbCompleteForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!pendingCompleteCtx) return;
      const btn = doc.getElementById('sbCompSubmitBtn');
      const errEl = doc.getElementById('sbCompError');
      const tasks = (doc.getElementById('sbCompTasks')?.value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
      const oilChanged = Boolean(doc.getElementById('sbCompOil')?.checked);
      const majorService = Boolean(doc.getElementById('sbCompMajor')?.checked);
      const cost = (doc.getElementById('sbCompCost')?.value || '').trim();
      const notes = (doc.getElementById('sbCompNotes')?.value || '').trim();
      const date = doc.getElementById('sbCompDate')?.value;
      btn.disabled = true;
      try {
        let rev = pendingCompleteCtx.revision;
        if (pendingCompleteCtx.phase === 'in_workshop') {
          const recRes = await root.FleetPremiumWriteLifecycle?.({
            bikeId: pendingCompleteCtx.bikeId,
            entryId: pendingCompleteCtx.entryId,
            revision: rev,
            operationId: pendingCompleteCtx.receiveOperationId,
            action: 'receive',
            data: { date }
          });
          rev = Number(recRes?.entry?.cloudRevision ?? (rev + 1));
        }
        await root.FleetPremiumWriteLifecycle?.({
          bikeId: pendingCompleteCtx.bikeId,
          entryId: pendingCompleteCtx.entryId,
          revision: rev,
          operationId: pendingCompleteCtx.completeOperationId,
          action: 'complete',
          data: { tasks, oilChanged, majorService, ...(cost ? { cost } : {}), ...(notes ? { notes } : {}) }
        });
        completeDialog.close();
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία ολοκλήρωσης.';
      } finally {
        btn.disabled = false;
      }
    });

    const cancelSendDialog = createDialog('sbCancelSendDialog', 'Ακύρωση αποστολής στο συνεργείο', 'Οι σημειώσεις που μεταφέρθηκαν επανέρχονται στο Επόμενο service χωρίς διαγραφή νεότερων σημειώσεων.', `
      <form id="sbCancelSendForm" class="sb-modal-form">
        <label class="sb-field"><span>Αιτιολογία (προαιρετικά)</span><input id="sbCancelReason" type="text" maxlength="500" placeholder="π.χ. Δεν πραγματοποιήθηκε επίσκεψη"></label>
        <p id="sbCancelError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="danger-button" id="sbCancelConfirmBtn">Επιβεβαίωση ακύρωσης</button>
          <button type="button" class="ghost-button" id="sbCancelCloseBtn">Πίσω</button>
        </div>
      </form>`);
    doc.getElementById('sbCancelCloseBtn')?.addEventListener('click', () => cancelSendDialog.close());
    let pendingCancelCtx = null;
    doc.getElementById('sbCancelSendForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!pendingCancelCtx) return;
      const btn = doc.getElementById('sbCancelConfirmBtn');
      const errEl = doc.getElementById('sbCancelError');
      const reason = (doc.getElementById('sbCancelReason')?.value || '').trim();
      btn.disabled = true;
      try {
        await root.FleetPremiumWriteLifecycle?.({
          bikeId: pendingCancelCtx.bikeId,
          entryId: pendingCancelCtx.entryId,
          revision: pendingCancelCtx.revision,
          operationId: pendingCancelCtx.operationId,
          action: 'cancel_send',
          data: reason ? { reason } : {}
        });
        cancelSendDialog.close();
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία ακύρωσης αποστολής.';
      } finally {
        btn.disabled = false;
      }
    });

    // Delegate #detailHistory clicks for Vertical Bar & Lifecycle controls
    doc.getElementById('detailHistory')?.addEventListener('click', async e => {
      const vbarBtn = e.target.closest('[data-sb-vbar]');
      if (vbarBtn) {
        const entryEl = vbarBtn.closest('.history-entry');
        const docs = entryEl ? (entryDocsMap.get(entryEl) || []) : [];
        const act = vbarBtn.dataset.sbVbar;
        if (act === 'view') {
          pickAttachment(docs, 'Επιλογή τιμολογίου για προβολή', d => root.FleetSlateData?.openDocument?.(d.key));
        } else if (act === 'download') {
          pickAttachment(docs, 'Επιλογή τιμολογίου για λήψη', d => root.FleetSlateData?.downloadDocument?.(d.key, d.name));
        } else if (act === 'qr') {
          const qrDocs = docs.filter(d => Boolean(d.qrUrl));
          pickAttachment(qrDocs, 'Επιλογή QR τιμολογίου', d => root.FleetSlateData?.showQr?.(d.qrUrl));
        } else if (act === 'more') {
          pickAttachment(docs, 'Επιλογή τιμολογίου', d => {
            pendingMoreDoc = d;
            const delBtn = doc.getElementById('sbMoreDeleteBtn');
            if (delBtn) delBtn.hidden = !d.canDelete;
            invoiceMoreDialog.showModal();
          });
        }
        return;
      }

      const lcPanel = e.target.closest('[data-sb-lifecycle-panel]');
      if (lcPanel) {
        const { bikeId, entryId, revision } = lcPanel.dataset;
        const revNum = Number(revision);
        const todayStr = root.FleetMaintenanceEngine?.athensToday?.() || new Date().toISOString().slice(0, 10);
        if (e.target.closest('[data-sb-lifecycle-attach]')) {
          return void root.FleetSlateData?.openHistoryEdit?.(entryId);
        }
        if (e.target.closest('[data-sb-lifecycle-receive]')) {
          const mkId = () => root.crypto?.randomUUID?.() || String(Date.now() + '-' + Math.random());
          pendingReceiveCtx = { bikeId, entryId, revision: revNum, receiveOperationId: mkId(), completeOperationId: mkId() };
          const dEl = doc.getElementById('sbRecDate'); if (dEl) dEl.value = todayStr;
          const nEl = doc.getElementById('sbRecNote'); if (nEl) nEl.value = '';
          const cEl = doc.getElementById('sbRecCompleteNow'); if (cEl) cEl.checked = false;
          const er = doc.getElementById('sbRecError'); if (er) er.textContent = '';
          return void receiveDialog.showModal();
        }
        if (e.target.closest('[data-sb-lifecycle-complete]')) {
          const entryObj = root.FleetSlateData?.getEntry?.(bikeId, entryId);
          const mkId = () => root.crypto?.randomUUID?.() || String(Date.now() + '-' + Math.random());
          pendingCompleteCtx = { bikeId, entryId, revision: revNum, phase: entryObj?.workshopPhase || 'in_workshop', receiveOperationId: mkId(), completeOperationId: mkId() };
          const dEl = doc.getElementById('sbCompDate'); if (dEl) dEl.value = todayStr;
          const tEl = doc.getElementById('sbCompTasks'); if (tEl) tEl.value = (entryObj?.requestedWork || []).join('\n');
          const cEl = doc.getElementById('sbCompCost'); if (cEl) cEl.value = '';
          const nEl = doc.getElementById('sbCompNotes'); if (nEl) nEl.value = entryObj?.notes || '';
          const oEl = doc.getElementById('sbCompOil'); if (oEl) oEl.checked = Boolean(entryObj?.oilChanged);
          const mEl = doc.getElementById('sbCompMajor'); if (mEl) mEl.checked = Boolean(entryObj?.majorService);
          const er = doc.getElementById('sbCompError'); if (er) er.textContent = '';
          return void completeDialog.showModal();
        }
      }

      const cancelBtn = e.target.closest('[data-sb-lifecycle-cancel]');
      if (cancelBtn) {
        pendingCancelCtx = {
          bikeId: cancelBtn.dataset.bikeId,
          entryId: cancelBtn.dataset.entryId,
          revision: Number(cancelBtn.dataset.revision),
          operationId: root.crypto?.randomUUID?.() || String(Date.now() + '-' + Math.random())
        };
        const rEl = doc.getElementById('sbCancelReason'); if (rEl) rEl.value = '';
        const er = doc.getElementById('sbCancelError'); if (er) er.textContent = '';
        return void cancelSendDialog.showModal();
      }

      const followNoteBtn = e.target.closest('[data-sb-followup-note]');
      if (followNoteBtn && !followNoteBtn.disabled) {
        followNoteBtn.disabled = true;
        try {
          await root.FleetPremiumWriteLifecycle?.({
            bikeId: followNoteBtn.dataset.bikeId,
            entryId: followNoteBtn.dataset.entryId,
            revision: Number(followNoteBtn.dataset.revision),
            operationId: root.crypto?.randomUUID?.() || String(Date.now()),
            action: 'followup_note',
            data: { noteId: followNoteBtn.dataset.noteId, text: followNoteBtn.dataset.noteText }
          });
          followNoteBtn.textContent = 'Μεταφέρθηκε ✓';
        } catch (err) {
          followNoteBtn.disabled = false;
          root.FleetFollowupAdapter?.toast?.(err?.message || 'Αποτυχία μεταφοράς σημείωσης.');
        }
      }
    }, true);

    // --- 12. Central Fleet Maintenance Settings & Bike Overrides (§5 & §5.1) ---
    const centralMaintDialog = createDialog('sbCentralMaintenanceDialog', 'Συντήρηση στόλου', 'Κεντρικοί κανόνες, κλίμακες χλμ. και ταξινόμηση', `
      <form id="sbCentralMaintForm" class="sb-modal-form">
        <div class="sb-grid-2">
          <label class="sb-field"><span>Προεπιλεγμένη ταξινόμηση αρχικής</span>
            <select id="sbCmSort"><option value="alpha">Αλφαβητική</option><option value="priority">Προτεραιότητα συντήρησης</option></select>
          </label>
          <label class="sb-field"><span>Ειδοποίηση ελέγχου χλμ. (ημέρες)</span>
            <input id="sbCmStaleDays" type="number" min="1" max="365" required>
          </label>
        </div>
        <div id="sbCmCategories" class="sb-cm-categories"></div>
        <div>
          <button type="button" class="secondary-button" id="sbCmAddCategoryBtn">${svgIcon('plus')} Νέα κατηγορία συντήρησης</button>
        </div>
        <label class="sb-field"><span>Αιτιολογία αλλαγής (ιστορικό)</span><input id="sbCmReason" type="text" maxlength="200" placeholder="π.χ. Νέα κλίμακα λαδιών"></label>
        <p id="sbCmError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbCmSaveBtn">Αποθήκευση ρυθμίσεων</button>
          <button type="button" class="ghost-button" id="sbCmCancelBtn">Άκυρο</button>
        </div>
      </form>`);
    doc.getElementById('sbCmCancelBtn')?.addEventListener('click', () => centralMaintDialog.close());

    let cmDraft = null;
    let cmRevision = 0;
    function renderCentralMaintCategories() {
      const container = doc.getElementById('sbCmCategories');
      const errEl = doc.getElementById('sbCmError');
      if (!container || !cmDraft) return;
      container.innerHTML = cmDraft.categories.map((cat, ci) => `
        <section class="sb-cm-cat" data-cat-idx="${ci}">
          <div class="sb-cm-cat-head">
            <label class="sb-field" style="flex:1;"><span>Κατηγορία (${cat.builtIn ? 'Ενσωματωμένη' : 'Προσαρμοσμένη'})</span>
              <input type="text" data-cm-title="${ci}" value="${esc(cat.name)}" maxlength="80" required>
            </label>
            <label class="sb-check-row"><input type="checkbox" data-cm-enabled="${ci}" ${cat.enabled !== false ? 'checked' : ''}><span>Ενεργή</span></label>
            ${cat.builtIn ? '' : `<label class="sb-check-row"><input type="checkbox" data-cm-archived="${ci}" ${cat.archived === true ? 'checked' : ''}><span>Αρχειοθετημένη</span></label>`}
          </div>
          <div class="sb-cm-tiers">
            ${(cat.tiers || []).map((t, ti) => `
              <div class="sb-tier-row">
                <label>Από χλμ.<input type="number" min="0" data-t-from="${ci}:${ti}" value="${Number(t.fromKm) || 0}"></label>
                <label>Έως χλμ.<input type="number" min="0" data-t-to="${ci}:${ti}" value="${t.toKm ?? ''}" placeholder="∞"></label>
                <label>Κάθε χλμ.<input type="number" min="0" data-t-km="${ci}:${ti}" value="${Number(t.everyKm) || 0}"></label>
                <label>Κάθε ημ.<input type="number" min="0" data-t-days="${ci}:${ti}" value="${Number(t.everyDays) || 0}"></label>
                <label>Προειδ. χλμ.<input type="number" min="0" data-t-wkm="${ci}:${ti}" value="${Number(t.warnKm) || 0}"></label>
                <label>Προειδ. ημ.<input type="number" min="0" data-t-wdays="${ci}:${ti}" value="${Number(t.warnDays) || 0}"></label>
                ${(cat.tiers || []).length > 1 ? `<button type="button" class="danger-button sb-tier-del" data-t-del="${ci}:${ti}" aria-label="Αφαίρεση κλίμακας">×</button>` : ''}
              </div>
            `).join('')}
            <button type="button" class="secondary-button sb-tier-add" data-t-add="${ci}">${svgIcon('plus')} Προσθήκη κλίμακας χλμ.</button>
          </div>
        </section>
      `).join('');
      const E = root.FleetMaintenanceEngine;
      if (E && errEl) {
        const res = E.validateCentralConfig(cmDraft);
        errEl.textContent = res.ok ? '' : res.errors[0];
      }
    }

    function syncCmDraftFromDom() {
      if (!cmDraft) return;
      cmDraft.defaultHomeSort = doc.getElementById('sbCmSort')?.value === 'priority' ? 'priority' : 'alpha';
      cmDraft.mileageCheckStaleDays = Math.max(1, Number(doc.getElementById('sbCmStaleDays')?.value) || 7);
      cmDraft.categories.forEach((cat, ci) => {
        const titleEl = doc.querySelector(`[data-cm-title="${ci}"]`);
        const enEl = doc.querySelector(`[data-cm-enabled="${ci}"]`);
        const arEl = doc.querySelector(`[data-cm-archived="${ci}"]`);
        if (titleEl) cat.name = titleEl.value.trim();
        if (enEl) cat.enabled = enEl.checked;
        if (arEl) cat.archived = arEl.checked;
        cat.tiers.forEach((t, ti) => {
          const g = attr => doc.querySelector(`[data-t-${attr}="${ci}:${ti}"]`)?.value;
          t.fromKm = Math.max(0, Number(g('from')) || 0);
          const toRaw = g('to');
          t.toKm = toRaw === '' || toRaw == null ? null : Number(toRaw);
          t.everyKm = Math.max(0, Number(g('km')) || 0);
          t.everyDays = Math.max(0, Number(g('days')) || 0);
          t.warnKm = Math.max(0, Number(g('wkm')) || 0);
          t.warnDays = Math.max(0, Number(g('wdays')) || 0);
        });
      });
      const E = root.FleetMaintenanceEngine;
      const errEl = doc.getElementById('sbCmError');
      if (E && errEl) {
        const res = E.validateCentralConfig(cmDraft);
        errEl.textContent = res.ok ? '' : res.errors[0];
      }
    }

    doc.getElementById('sbCentralMaintForm')?.addEventListener('input', syncCmDraftFromDom);
    doc.getElementById('sbCentralMaintForm')?.addEventListener('click', e => {
      const addTierBtn = e.target.closest('[data-t-add]');
      if (addTierBtn && cmDraft) {
        syncCmDraftFromDom();
        const cat = cmDraft.categories[Number(addTierBtn.dataset.tAdd)];
        const prev = cat.tiers.at(-1);
        const nextFrom = prev?.toKm != null ? (Number(prev.toKm) + 1) : ((prev?.fromKm || 0) + 10000);
        cat.tiers.push({ fromKm: cat.tiers.length === 0 ? 0 : nextFrom, toKm: null, everyKm: prev?.everyKm || 3000, everyDays: prev?.everyDays || 180, warnKm: prev?.warnKm || 300, warnDays: prev?.warnDays || 14 });
        renderCentralMaintCategories();
        return;
      }
      const delTierBtn = e.target.closest('[data-t-del]');
      if (delTierBtn && cmDraft) {
        syncCmDraftFromDom();
        const [ci, ti] = delTierBtn.dataset.tDel.split(':').map(Number);
        if (cmDraft.categories[ci]?.tiers?.length > 1) {
          cmDraft.categories[ci].tiers.splice(ti, 1);
          renderCentralMaintCategories();
        }
      }
    });
    doc.getElementById('sbCmAddCategoryBtn')?.addEventListener('click', () => {
      if (!cmDraft) return;
      syncCmDraftFromDom();
      const idx = cmDraft.categories.length + 1;
      const catName = 'Νέα κατηγορία ' + idx;
      cmDraft.categories.push({
        id: 'custom-' + (root.crypto?.randomUUID?.()?.slice(0, 8) || Date.now()),
        name: catName,
        builtIn: false,
        enabled: true,
        archived: false,
        terms: [catName],
        tiers: [{ fromKm: 0, toKm: null, everyKm: 5000, everyDays: 365, warnKm: 500, warnDays: 14 }]
      });
      renderCentralMaintCategories();
    });
    doc.getElementById('sbCentralMaintForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!cmDraft) return;
      syncCmDraftFromDom();
      const btn = doc.getElementById('sbCmSaveBtn');
      const errEl = doc.getElementById('sbCmError');
      const v = root.FleetMaintenanceEngine?.validateCentralConfig?.(cmDraft);
      if (v && !v.ok) {
        if (errEl) errEl.textContent = v.errors[0];
        return;
      }
      btn.disabled = true;
      try {
        const res = await root.FleetFollowupAdapter.api('/api/admin/maintenance-settings', {
          method: 'POST',
          body: {
            expectedRevision: cmRevision,
            config: v?.config || cmDraft,
            reason: (doc.getElementById('sbCmReason')?.value || '').trim()
          }
        });
        cmRevision = Number(res.revision || cmRevision + 1);
        centralMaintDialog.close();
        root.FleetFollowupAdapter?.toast?.('Οι κεντρικές ρυθμίσεις συντήρησης αποθηκεύτηκαν.');
        await root.FleetSlateData?.syncNow?.(true);
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία αποθήκευσης ρυθμίσεων.';
      } finally {
        btn.disabled = false;
      }
    });
    doc.getElementById('sbOpenCentralMaintBtn')?.addEventListener('click', async () => {
      settingsDialog.close();
      const errEl = doc.getElementById('sbCmError'); if (errEl) errEl.textContent = '';
      centralMaintDialog.showModal();
      try {
        const res = await root.FleetFollowupAdapter.api('/api/admin/maintenance-settings', { forceRead: true });
        cmDraft = root.FleetMaintenanceEngine.normalizeCentralConfig(res.settings);
        cmRevision = Number(res.revision || 0);
      } catch {
        cmDraft = root.FleetMaintenanceEngine.normalizeCentralConfig(root.FleetSlateData?.getCentralSettings?.());
        cmRevision = Number(root.FleetSlateData?.getCentralSettingsRevision?.() || 0);
      }
      const sortEl = doc.getElementById('sbCmSort'); if (sortEl) sortEl.value = cmDraft.defaultHomeSort || 'alpha';
      const staleEl = doc.getElementById('sbCmStaleDays'); if (staleEl) staleEl.value = String(cmDraft.mileageCheckStaleDays || 7);
      renderCentralMaintCategories();
    });

    const bikeMaintDialog = createDialog('sbBikeMaintenanceModal', 'Όρια συντήρησης μηχανής', 'Εξαιρέσεις από την κεντρική ρύθμιση & τοπικές κατηγορίες', `
      <form id="sbBikeMaintForm" class="sb-modal-form">
        <div id="sbBmBody" class="sb-cm-categories"></div>
        <div>
          <button type="button" class="secondary-button" id="sbBmAddLocalBtn">${svgIcon('plus')} Τοπική κατηγορία μηχανής</button>
        </div>
        <p id="sbBmError" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbBmSaveBtn">Αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbBmResetBtn">Επαναφορά σε κεντρικές</button>
          <button type="button" class="ghost-button" id="sbBmCancelBtn">Άκυρο</button>
        </div>
      </form>`);
    doc.getElementById('sbBmCancelBtn')?.addEventListener('click', () => bikeMaintDialog.close());
    let bmState = null;
    function renderBikeMaintDraft() {
      const body = doc.getElementById('sbBmBody');
      if (!body || !bmState) return;
      const centralRows = bmState.central.categories.filter(c => c.enabled !== false && c.archived !== true).map(c => {
        const ov = bmState.overrides[c.id] || null;
        const firstOvTier = ov?.tiers?.[0] || c.tiers?.[0] || {};
        return `<section class="sb-cm-cat">
          <div class="sb-cm-cat-head">
            <strong>${esc(c.name)} (Κεντρική)</strong>
            <label class="sb-check-row"><input type="checkbox" data-bm-use="${esc(c.id)}" ${ov ? 'checked' : ''}><span>Εξαίρεση</span></label>
          </div>
          <div class="sb-grid-2" ${ov ? '' : 'hidden'}>
            <label class="sb-field"><span>Όριο χλμ. (0 = ανενεργό)</span><input type="number" min="0" data-bm-km="${esc(c.id)}" value="${ov?.mode === 'disabled' ? 0 : (Number(firstOvTier.everyKm) || 0)}"></label>
            <label class="sb-field"><span>Όριο ημερών (0 = ανενεργό)</span><input type="number" min="0" data-bm-days="${esc(c.id)}" value="${ov?.mode === 'disabled' ? 0 : (Number(firstOvTier.everyDays) || 0)}"></label>
          </div>
        </section>`;
      }).join('');
      const localRows = bmState.localCategories.map((loc, li) => {
        const lt = loc.tiers?.[0] || {};
        return `<section class="sb-cm-cat">
          <div class="sb-cm-cat-head">
            <input type="text" data-bml-title="${li}" value="${esc(loc.name)}" maxlength="80" placeholder="Όνομα κατηγορίας" style="flex:1;" required>
            <button type="button" class="danger-button" data-bml-del="${li}">Αφαίρεση</button>
          </div>
          <div class="sb-grid-2">
            <label class="sb-field"><span>Όριο χλμ.</span><input type="number" min="0" data-bml-km="${li}" value="${Number(lt.everyKm) || 0}"></label>
            <label class="sb-field"><span>Όριο ημερών</span><input type="number" min="0" data-bml-days="${li}" value="${Number(lt.everyDays) || 0}"></label>
          </div>
        </section>`;
      }).join('');
      body.innerHTML = centralRows + localRows;
    }
    async function openBikeMaintenanceDialog() {
      const id = root.FleetSlateData?.getActiveBikeId?.();
      if (!id) return;
      const ensured = await root.FleetSlateData?.ensureBikeHistory?.(id);
      const bike = ensured || root.FleetSlateData?.getPreparedBike?.(id) || root.FleetSlateData?.getBike?.(id);
      if (!bike) return;
      const cfg = root.FleetMaintenanceEngine.normalizeCentralConfig(root.FleetSlateData?.getCentralSettings?.());
      const curOv = bike.maintenanceOverride || {};
      bmState = {
        bikeId: id,
        revision: Number(curOv.revision || 0),
        central: cfg,
        overrides: JSON.parse(JSON.stringify(curOv.overrides || {})),
        localCategories: JSON.parse(JSON.stringify(curOv.localCategories || []))
      };
      const er = doc.getElementById('sbBmError'); if (er) er.textContent = '';
      renderBikeMaintDraft();
      bikeMaintDialog.showModal();
    }
    function syncBikeMaintDraft() {
      if (!bmState) return;
      bmState.central.categories.forEach(c => {
        const use = doc.querySelector(`[data-bm-use="${CSS.escape(c.id)}"]`)?.checked;
        if (!use) { delete bmState.overrides[c.id]; return; }
        const km = Math.max(0, Number(doc.querySelector(`[data-bm-km="${CSS.escape(c.id)}"]`)?.value) || 0);
        const days = Math.max(0, Number(doc.querySelector(`[data-bm-days="${CSS.escape(c.id)}"]`)?.value) || 0);
        bmState.overrides[c.id] = km === 0 && days === 0
          ? { mode: 'disabled', tiers: [] }
          : { mode: 'custom', tiers: [{ fromKm: 0, toKm: null, everyKm: km, everyDays: days, warnKm: Math.min(500, km), warnDays: Math.min(14, days) }] };
      });
      bmState.localCategories.forEach((loc, li) => {
        const t = doc.querySelector(`[data-bml-title="${li}"]`)?.value?.trim();
        if (t !== undefined) {
          loc.name = t;
          loc.terms = [t];
        }
        const km = Math.max(0, Number(doc.querySelector(`[data-bml-km="${li}"]`)?.value) || 0);
        const days = Math.max(0, Number(doc.querySelector(`[data-bml-days="${li}"]`)?.value) || 0);
        loc.enabled = true;
        loc.tiers = [{ fromKm: 0, toKm: null, everyKm: km, everyDays: days, warnKm: Math.min(300, km), warnDays: Math.min(14, days) }];
      });
    }
    doc.getElementById('sbBmBody')?.addEventListener('change', e => {
      if (e.target.matches('[data-bm-use]')) {
        syncBikeMaintDraft();
        renderBikeMaintDraft();
      }
    });
    doc.getElementById('sbBmBody')?.addEventListener('click', e => {
      const del = e.target.closest('[data-bml-del]');
      if (del && bmState) {
        syncBikeMaintDraft();
        bmState.localCategories.splice(Number(del.dataset.bmlDel), 1);
        renderBikeMaintDraft();
      }
    });
    doc.getElementById('sbBmAddLocalBtn')?.addEventListener('click', () => {
      if (!bmState) return;
      syncBikeMaintDraft();
      bmState.localCategories.push({
        id: 'local-' + (root.crypto?.randomUUID?.()?.slice(0, 8) || Date.now()),
        name: 'Τοπική συντήρηση',
        enabled: true,
        terms: ['Τοπική συντήρηση'],
        tiers: [{ fromKm: 0, toKm: null, everyKm: 4000, everyDays: 0, warnKm: 300, warnDays: 0 }]
      });
      renderBikeMaintDraft();
    });
    doc.getElementById('sbBmResetBtn')?.addEventListener('click', async () => {
      if (!bmState) return;
      const errEl = doc.getElementById('sbBmError');
      try {
        await root.FleetFollowupAdapter.api('/api/admin/maintenance-settings/bike', {
          method: 'POST',
          body: { bikeId: bmState.bikeId, expectedRevision: bmState.revision, resetToCentral: true }
        });
        bikeMaintDialog.close();
        root.FleetFollowupAdapter?.toast?.('Επαναφέρθηκαν οι κεντρικές ρυθμίσεις για αυτό το όχημα.');
        await root.FleetSlateData?.syncNow?.(true);
        renderMaintenancePanel().catch(() => {});
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία επαναφοράς.';
      }
    });
    doc.getElementById('sbBikeMaintForm')?.addEventListener('submit', async e => {
      e.preventDefault();
      if (!bmState) return;
      syncBikeMaintDraft();
      const btn = doc.getElementById('sbBmSaveBtn');
      const errEl = doc.getElementById('sbBmError');
      btn.disabled = true;
      try {
        await root.FleetFollowupAdapter.api('/api/admin/maintenance-settings/bike', {
          method: 'POST',
          body: {
            bikeId: bmState.bikeId,
            expectedRevision: bmState.revision,
            overrides: bmState.overrides,
            localCategories: bmState.localCategories
          }
        });
        bikeMaintDialog.close();
        root.FleetFollowupAdapter?.toast?.('Τα όρια συντήρησης αποθηκεύτηκαν.');
        await root.FleetSlateData?.syncNow?.(true);
        renderMaintenancePanel().catch(() => {});
      } catch (err) {
        if (errEl) errEl.textContent = err?.message || 'Αποτυχία αποθήκευσης.';
      } finally {
        btn.disabled = false;
      }
    });

    root.addEventListener('fleet:invoice-summary', e => renderInvoiceSummary(e.detail));
    root.addEventListener('fleet:sync-updated', () => {
      applyFleetControls();
      updateServiceHubCounts();
      if (root.FleetSlateData?.getInvoiceSummary) {
        renderInvoiceSummary(root.FleetSlateData.getInvoiceSummary());
      }
    });
    if (root.FleetSlateData) {
      renderInvoiceSummary(root.FleetSlateData.getInvoiceSummary?.());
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

    root.FleetSlateNav = {
      openSection,
      setActiveRoute,
      highlightServiceCard: (sid, label) => highlightServiceCard(sid, label)
    };

    // Observe view visibility to keep active tab synchronized cleanly
    const syncActiveFromViews = () => {
      if (!doc.getElementById('sbFolderHubView')?.classList.contains('is-hidden')) return setActiveRoute('folder');
      if (!doc.getElementById('sbObligationsView')?.classList.contains('is-hidden')) return setActiveRoute('obligations');
      if (!doc.getElementById('sbFinancialsView')?.classList.contains('is-hidden')) return setActiveRoute('cost');
      if (!doc.getElementById('sbComparisonView')?.classList.contains('is-hidden')) return setActiveRoute('cost');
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

  function navButtonMarkup(route, icon, title, desc, active, badgeHtml = '') {
    return `<button type="button" class="sb-nav-item${active ? ' active' : ''}" data-sb-route="${route}" aria-pressed="${active}">
      ${iconBox(icon)}
      <span class="sb-nav-copy"><strong>${title}</strong><small>${desc}</small></span>
      ${badgeHtml}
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
