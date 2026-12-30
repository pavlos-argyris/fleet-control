/* Fleet Control #182 — Digital Folder, Insurance, KTEO, Obligations/Push, Financials & Comparison */
(function () {
  'use strict';

  const doc = document;
  const root = window;

  let csrfToken = '';
  let canWrite = false;
  let currentHashBusy = false;

  const finState = {
    period: 'year',
    from: '',
    to: '',
    basis: 'gross',
    scope: 'operating',
    sort: 'cost_per_1000km',
    dir: 'desc'
  };

  const docState = {
    subTab: 'insurance',
    folderCategoryFilter: ''
  };

  const obState = {
    bucket: '',
    domain: '',
    machineId: ''
  };

  const folderHubState = {
    filter: 'all'
  };

  const ICONS = {
    eye: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
    download: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/></svg>',
    more: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/></svg>',
    plus: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14"/><path d="M12 5v14"/></svg>',
    chevron: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    x: '<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>'
  };

  function esc(v) {
    return String(v ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function fmtDate(iso) {
    if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(String(iso))) return '—';
    const [y, m, d] = String(iso).slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }

  function fmtEuro(cents) {
    if (cents === null || cents === undefined || !Number.isSafeInteger(cents)) return 'Μη διαθέσιμο';
    return (cents / 100).toLocaleString('el-GR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + ' €';
  }

  function fmtKm(km) {
    if (km === null || km === undefined || !Number.isFinite(km)) return 'Μη διαθέσιμο';
    return Number(km).toLocaleString('el-GR') + ' χλμ.';
  }

  function parseEuroInputToCents(raw) {
    const clean = String(raw ?? '').trim().replace(/\s+/g, '').replace(/€/g, '').replace(',', '.');
    if (!clean) return null;
    const n = Number(clean);
    if (!Number.isFinite(n) || n < 0 || n > 10000000) return NaN;
    return Math.round(n * 100);
  }

  function makeOpId(prefix) {
    const id = root.crypto?.randomUUID?.() || (Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
    return `${prefix}-${id}`.slice(0, 120);
  }

  function toast(msg) {
    root.FleetFollowupAdapter?.toast?.(msg);
  }

  async function api(url, opts = {}) {
    const method = (opts.method || 'GET').toUpperCase();
    const headers = new Headers(opts.headers || {});
    if (method !== 'GET' && method !== 'HEAD') {
      if (csrfToken) headers.set('X-Fleet-CSRF', csrfToken);
      if (!(opts.body instanceof FormData) && opts.body !== undefined && !headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
    }
    const body = opts.body instanceof FormData
      ? opts.body
      : (opts.body !== undefined && typeof opts.body !== 'string' ? JSON.stringify(opts.body) : opts.body);
    const transport = root.FleetCloudAccess?.fetch || root.fetch.bind(root);
    const res = await transport(url, {
      method,
      headers,
      body,
      cache: 'no-store',
      credentials: 'same-origin'
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const err = new Error(humanErrorMessage(data.error) || 'Η ενέργεια δεν ολοκληρώθηκε.');
      err.code = data.error || '';
      err.status = res.status;
      throw err;
    }
    return data;
  }

  function humanErrorMessage(code) {
    const map = {
      invalid_operation_id: 'Μη έγκυρο αναγνωριστικό ενέργειας.',
      invalid_pdf_signature: 'Το αρχείο δεν είναι έγκυρο PDF (%PDF-).',
      invalid_pdf_eof: 'Το PDF φαίνεται ημιτελές ή κατεστραμμένο.',
      invalid_document_size: 'Το PDF υπερβαίνει το επιτρεπόμενο όριο (15 MB).',
      unsupported_document_type: 'Επιτρέπονται μόνο αρχεία PDF.',
      fleet_record_changed: 'Η εγγραφή άλλαξε από άλλο αίτημα. Ανανέωσε και προσπάθησε ξανά.',
      plate_change_confirmation_required: 'Η αλλαγή πινακίδας απαιτεί ρητή επιβεβαίωση.',
      vin_change_confirmation_required: 'Η αλλαγή VIN απαιτεί ρητή επιβεβαίωση.',
      plate_collision_active_machine: 'Υπάρχει ήδη ενεργό μηχανάκι με αυτή την πινακίδα.',
      vin_collision_active_machine: 'Υπάρχει ήδη ενεργό μηχανάκι με αυτόν τον αριθμό πλαισίου (VIN).',
      invalid_financial_period: 'Μη έγκυρο εύρος ημερομηνιών.',
      fleet_ownership_not_verified: 'Απαιτείται επαληθευμένη σύνδεση διαχειριστή για εγγραφή.'
    };
    return map[code] || code || '';
  }

  function createDialog(id, title, subtitle = '') {
    let d = doc.getElementById(id);
    if (!d) {
      d = doc.createElement('dialog');
      d.id = id;
      d.className = 'app-dialog';
      d.innerHTML = `
        <div class="dialog-header">
          <div>
            <h2 data-dlg-title></h2>
            <p class="dialog-context" data-dlg-sub style="margin:2px 0 0;color:var(--sb-muted);font-size:0.82rem;"></p>
          </div>
          <button type="button" class="close-button" aria-label="Κλείσιμο">${ICONS.x}</button>
        </div>
        <div data-dlg-body></div>`;
      d.querySelector('.close-button').onclick = () => d.close();
      d.addEventListener('click', e => { if (e.target === d) d.close(); });
      doc.body.append(d);
    }
    d.querySelector('[data-dlg-title]').textContent = title;
    const subEl = d.querySelector('[data-dlg-sub]');
    subEl.textContent = subtitle;
    subEl.hidden = !subtitle;
    return d;
  }

  async function openPdfPreviewDialog(url, title = 'Προβολή εγγράφου PDF') {
    const dlg = createDialog('sbNextPdfDialog', title, 'Ασφαλής προβολή πρωτοτύπου PDF');
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση PDF…</p>';
    dlg.showModal();
    let blobUrl = '';
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) throw new Error('Δεν ήταν δυνατή η φόρτωση του PDF.');
      const blob = await res.blob();
      blobUrl = URL.createObjectURL(blob);
      body.innerHTML = `<iframe class="sb-pdf-frame" title="${esc(title)}" src="${esc(blobUrl)}"></iframe>`;
    } catch (err) {
      body.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
    dlg.addEventListener('close', () => {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      body.innerHTML = '';
    }, { once: true });
  }

  async function downloadPdf(url, filename = 'document.pdf') {
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin' });
      if (!res.ok) throw new Error('Αποτυχία λήψης PDF.');
      const blob = await res.blob();
      const blobUrl = URL.createObjectURL(blob);
      const a = doc.createElement('a');
      a.href = blobUrl;
      a.download = filename || 'document.pdf';
      doc.body.append(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
    } catch (err) {
      toast(err.message);
    }
  }

  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  function hideAllCustomViews() {
    ['sbFolderHubView', 'sbObligationsView', 'sbFinancialsView', 'sbComparisonView'].forEach(id => {
      doc.getElementById(id)?.classList.add('is-hidden');
    });
  }

  function showCustomView(viewId) {
    doc.querySelectorAll('#app > .view').forEach(v => v.classList.add('is-hidden'));
    hideAllCustomViews();
    const target = doc.getElementById(viewId);
    if (target) target.classList.remove('is-hidden');
    root.scrollTo?.(0, 0);
  }

  function ensureCentralViews() {
    const app = doc.getElementById('app');
    if (!app) return;
    if (!doc.getElementById('sbFolderHubView')) {
      const v = doc.createElement('section');
      v.id = 'sbFolderHubView';
      v.className = 'view is-hidden sb-next-view';
      v.setAttribute('aria-label', 'Ψηφιακός φάκελος στόλου');
      app.append(v);
    }
    if (!doc.getElementById('sbObligationsView')) {
      const v = doc.createElement('section');
      v.id = 'sbObligationsView';
      v.className = 'view is-hidden sb-next-view';
      v.setAttribute('aria-label', 'Υποχρεώσεις στόλου');
      app.append(v);
    }
    if (!doc.getElementById('sbFinancialsView')) {
      const v = doc.createElement('section');
      v.id = 'sbFinancialsView';
      v.className = 'view is-hidden sb-next-view';
      v.setAttribute('aria-label', 'Οικονομικά στόλου');
      app.append(v);
    }
    if (!doc.getElementById('sbComparisonView')) {
      const v = doc.createElement('section');
      v.id = 'sbComparisonView';
      v.className = 'view is-hidden sb-next-view';
      v.setAttribute('aria-label', 'Σύγκριση στόλου');
      app.append(v);
    }
  }

  // --- Per-Bike Documents Tab (Ασφάλεια | ΚΤΕΟ | Φάκελος) ---
  async function renderBikeDocumentsPanel(bikeId, forcedSubTab = '') {
    const panel = doc.getElementById('sbBikeDocuments');
    if (!panel || !bikeId) return;
    if (forcedSubTab && ['insurance', 'kteo', 'folder'].includes(forcedSubTab)) {
      docState.subTab = forcedSubTab;
    }
    panel.innerHTML = `
      <div class="sb-seg-tabs" id="sbBikeDocSubTabs" role="tablist" aria-label="Κατηγορίες εγγράφων μηχανής">
        <button type="button" class="sb-seg-tab${docState.subTab === 'insurance' ? ' active' : ''}" data-sb-doc-sub="insurance" aria-selected="${docState.subTab === 'insurance'}">Ασφάλεια</button>
        <button type="button" class="sb-seg-tab${docState.subTab === 'kteo' ? ' active' : ''}" data-sb-doc-sub="kteo" aria-selected="${docState.subTab === 'kteo'}">ΚΤΕΟ</button>
        <button type="button" class="sb-seg-tab${docState.subTab === 'folder' ? ' active' : ''}" data-sb-doc-sub="folder" aria-selected="${docState.subTab === 'folder'}">Φάκελος</button>
      </div>
      <div id="sbBikeDocBody" style="margin-top:12px;"><p style="color:var(--sb-muted);">Φόρτωση…</p></div>`;

    panel.querySelector('#sbBikeDocSubTabs').addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-doc-sub]');
      if (!btn) return;
      docState.subTab = btn.dataset.sbDocSub;
      docState.folderCategoryFilter = '';
      renderBikeDocumentsPanel(bikeId).catch(() => {});
    });

    if (docState.subTab === 'insurance') return renderBikeInsuranceView(bikeId);
    if (docState.subTab === 'kteo') return renderBikeKteoView(bikeId);
    return renderBikeFolderView(bikeId);
  }

  function docActionButtons({ documentId, title, downloadUrl, hasMore = false, extraData = '' }) {
    const pdfBtns = documentId
      ? `<button type="button" class="sb-icon-btn" data-sb-pdf-view="${esc(documentId)}" data-sb-pdf-title="${esc(title)}" aria-label="Προβολή PDF">${ICONS.eye}</button>
         <button type="button" class="sb-icon-btn" data-sb-pdf-dl="${esc(downloadUrl || `/api/fleet-web/v1/folder/documents/${encodeURIComponent(documentId)}/download`)}" data-sb-pdf-name="${esc(title + '.pdf')}" aria-label="Λήψη PDF">${ICONS.download}</button>`
      : '';
    const moreBtn = hasMore
      ? `<button type="button" class="sb-icon-btn" ${extraData} aria-label="Περισσότερες ενέργειες">${ICONS.more}</button>`
      : '';
    return `<div class="sb-icon-actions">${pdfBtns}${moreBtn}</div>`;
  }

  async function renderBikeInsuranceView(bikeId) {
    const box = doc.getElementById('sbBikeDocBody');
    if (!box) return;
    try {
      const data = await api(`/api/fleet-web/v1/insurance?machineId=${encodeURIComponent(bikeId)}&includeArchived=1`);
      const active = data.activePolicy;
      const upcoming = data.upcomingPolicies || [];
      const expiredLatest = data.latestExpiredPolicy;
      const statusMap = {
        active: ['ok', 'Ενεργή ασφάλεια ✓'],
        future_only: ['future', 'Μελλοντική ασφάλεια'],
        expired: ['overdue', 'Ληγμένη ασφάλεια'],
        unknown: ['unknown', 'Χωρίς καταχώριση']
      };
      const [pillCls, pillLabel] = statusMap[data.machineStatus] || ['unknown', 'Άγνωστη κατάσταση'];
      const heroPolicy = active || upcoming[0] || expiredLatest || null;

      let heroBody = '<p class="sb-hero-sub">Δεν έχει καταχωριστεί ασφαλιστήριο για αυτή τη μηχανή.</p>';
      if (heroPolicy) {
        const refDate = data.machineStatus === 'future_only' ? heroPolicy.startDate : heroPolicy.endDate;
        const refTitle = data.machineStatus === 'future_only'
          ? 'Έναρξη μελλοντικού συμβολαίου'
          : (data.machineStatus === 'expired' ? 'Έληξε στις' : 'Λήξη ασφαλιστηρίου');
        const remainText = data.machineStatus === 'active'
          ? (data.daysRemaining === 0 ? 'Λήγει σήμερα' : `Απομένουν ${data.daysRemaining} ημέρες`)
          : data.machineStatus === 'future_only'
            ? `Ξεκινά στις ${fmtDate(heroPolicy.startDate)}${heroPolicy.startTime ? ' · ' + heroPolicy.startTime : ''}`
            : `Έληξε πριν ${data.daysOverdue ?? 0} ημέρες`;

        heroBody = `
          <p class="sb-hero-sub">${refTitle}</p>
          <p class="sb-hero-date">${fmtDate(refDate)}${heroPolicy.endTime && data.machineStatus !== 'future_only' ? ' <small style="font-size:0.82rem;color:var(--sb-muted);">(' + esc(heroPolicy.endTime) + ')</small>' : ''}</p>
          <p class="sb-hero-sub">${esc(remainText)}</p>
          <hr class="sb-divider">
          <div class="sb-kv-list">
            <div class="sb-kv-row"><span>Ασφαλιστική</span><strong>${esc(heroPolicy.insurer || 'Δεν καταχωρίστηκε')}</strong></div>
            <div class="sb-kv-row"><span>Έναρξη</span><strong>${fmtDate(heroPolicy.startDate)}${heroPolicy.startTime ? ' · ' + esc(heroPolicy.startTime) : ''}</strong></div>
            ${heroPolicy.policyNumber ? `<div class="sb-kv-row"><span>Συμβόλαιο</span><strong>${esc(heroPolicy.policyNumber)}</strong></div>` : ''}
            <div class="sb-kv-row"><span>Κόστος</span><strong>${fmtEuro(heroPolicy.costCents)}</strong></div>
          </div>
          ${docActionButtons({
            documentId: heroPolicy.documentId,
            title: `Ασφάλεια ${heroPolicy.insurer || ''} ${fmtDate(heroPolicy.startDate)}`,
            hasMore: canWrite,
            extraData: `data-sb-ins-more="${esc(heroPolicy.id)}"`
          })}`;
      }

      const alerts = [];
      if (data.currentUncoveredGap) {
        alerts.push(`<div class="sb-banner-danger">Πραγματικό κενό κάλυψης έως ${fmtDate(data.currentUncoveredGap.toDate)} (${data.currentUncoveredGap.gapDays} ημέρες).</div>`);
      }
      for (const g of data.gaps || []) {
        alerts.push(`<div class="sb-banner-warn">Εντοπίστηκε κενό κάλυψης ${fmtDate(g.fromDate)} – ${fmtDate(g.toDate)} (${g.gapDays} ημέρες).</div>`);
      }
      for (const o of data.overlaps || []) {
        alerts.push(`<div class="sb-banner-info">Επικάλυψη συμβολαίων ${fmtDate(o.fromDate)} – ${fmtDate(o.toDate)} (${o.overlapDays} ημέρες).</div>`);
      }

      const futureCard = active && upcoming.length
        ? upcoming.map(up => `
            <article class="sb-next-card">
              <div class="sb-next-card-head">
                <h3>Προγραμματισμένη ανανέωση</h3>
                <span class="sb-status-pill future">Μελλοντική</span>
              </div>
              <div class="sb-kv-list">
                <div class="sb-kv-row"><span>Περίοδος</span><strong>${fmtDate(up.startDate)} – ${fmtDate(up.endDate)}</strong></div>
                <div class="sb-kv-row"><span>Ασφαλιστική</span><strong>${esc(up.insurer || '—')}</strong></div>
                <div class="sb-kv-row"><span>Κόστος</span><strong>${fmtEuro(up.costCents)}</strong></div>
              </div>
              ${docActionButtons({ documentId: up.documentId, title: `Ασφάλεια ${up.insurer}`, hasMore: canWrite, extraData: `data-sb-ins-more="${esc(up.id)}"` })}
            </article>`).join('')
        : '';

      const historyRows = (data.policies || []).map(pol => `
        <div class="sb-compact-item">
          <div class="sb-compact-item-copy">
            <strong>${esc(pol.insurer || 'Ασφαλιστήριο')}${pol.archived ? ' · Αρχειοθετημένο' : ''}</strong>
            <small>${fmtDate(pol.startDate)} – ${fmtDate(pol.endDate)} · ${fmtEuro(pol.costCents)}${pol.policyNumber ? ' · #' + esc(pol.policyNumber) : ''}</small>
          </div>
          ${docActionButtons({
            documentId: pol.documentId,
            title: `Ασφάλεια ${pol.insurer || ''} ${fmtDate(pol.startDate)}`,
            hasMore: canWrite && !pol.archived,
            extraData: `data-sb-ins-more="${esc(pol.id)}"`
          })}
        </div>`).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχει ιστορικό ασφαλειών.</p>';

      box.innerHTML = `
        <div class="sb-next-view">
          ${alerts.join('')}
          <article class="sb-next-card">
            <div class="sb-next-card-head">
              <h3>Τρέχουσα κάλυψη</h3>
              <span class="sb-status-pill ${pillCls}">${pillLabel}</span>
            </div>
            ${heroBody}
          </article>
          ${futureCard}
          ${canWrite ? `<button type="button" class="primary-button" id="sbInsNewBtn">${ICONS.plus} ${heroPolicy ? 'Ανανέωση ασφάλειας' : 'Καταχώριση ασφάλειας'}</button>` : ''}
          <section class="sb-next-card">
            <div class="sb-next-card-head"><h3>Ιστορικό ασφαλειών</h3></div>
            <div class="sb-compact-list">${historyRows}</div>
          </section>
        </div>`;

      box.querySelector('#sbInsNewBtn')?.addEventListener('click', () => openInsuranceModal(bikeId, null));
      box.addEventListener('click', e => {
        const viewBtn = e.target.closest('[data-sb-pdf-view]');
        if (viewBtn) return openPdfPreviewDialog(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(viewBtn.dataset.sbPdfView)}/view`, viewBtn.dataset.sbPdfTitle);
        const dlBtn = e.target.closest('[data-sb-pdf-dl]');
        if (dlBtn) return downloadPdf(dlBtn.dataset.sbPdfDl, dlBtn.dataset.sbPdfName);
        const moreBtn = e.target.closest('[data-sb-ins-more]');
        if (moreBtn) {
          const pol = (data.policies || []).find(p => p.id === moreBtn.dataset.sbInsMore);
          if (pol) openInsuranceActionMenu(bikeId, pol);
        }
      });
    } catch (err) {
      box.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  function openInsuranceActionMenu(bikeId, pol) {
    const dlg = createDialog('sbNextInsMenu', 'Ενέργειες ασφαλιστηρίου', `${pol.insurer || 'Ασφάλεια'} · ${fmtDate(pol.startDate)} – ${fmtDate(pol.endDate)}`);
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <div class="sb-menu-list">
        <button type="button" class="sb-next-row-btn" id="sbInsEditAct"><span><strong>Επεξεργασία στοιχείων</strong><small style="display:block;color:var(--sb-muted);">Διόρθωση ημερομηνιών, εταιρείας, κόστους ή προσθήκη PDF</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" id="sbInsArchAct"><span style="color:var(--sb-danger);"><strong>Αρχειοθέτηση</strong><small style="display:block;color:var(--sb-muted);">Διατηρεί το PDF και το ιστορικό χωρίς φυσική διαγραφή</small></span>${ICONS.chevron}</button>
      </div>`;
    dlg.showModal();
    body.querySelector('#sbInsEditAct').onclick = () => { dlg.close(); openInsuranceModal(bikeId, pol); };
    body.querySelector('#sbInsArchAct').onclick = async () => {
      dlg.close();
      try {
        await api(`/api/fleet-web/v1/insurance/${encodeURIComponent(pol.id)}/archive`, {
          method: 'POST',
          body: { operationId: makeOpId('ins-arch'), expectedRevision: pol.revision, reason: 'Αρχειοθέτηση από καρτέλα ασφάλειας' }
        });
        toast('Το ασφαλιστήριο αρχειοθετήθηκε.');
        renderBikeInsuranceView(bikeId);
      } catch (err) { toast(err.message); }
    };
  }

  function openInsuranceModal(bikeId, existingPol) {
    const isEdit = Boolean(existingPol);
    const dlg = createDialog('sbNextInsModal', isEdit ? 'Επεξεργασία ασφαλιστηρίου' : 'Καταχώριση / Ανανέωση ασφάλειας', 'Ένα έτοιμο PDF ανά καταχώριση · τα πεδία επιβεβαιώνονται χειροκίνητα');
    const body = dlg.querySelector('[data-dlg-body]');
    const costInit = existingPol && existingPol.costCents !== null ? (existingPol.costCents / 100).toFixed(2) : '';
    body.innerHTML = `
      <form id="sbInsForm" class="sb-modal-form">
        ${!isEdit ? `<label class="sb-field"><span>Αρχείο PDF ασφαλιστηρίου (προαιρετικό)</span><input type="file" id="sbInsFile" accept="application/pdf,.pdf"></label>` : ''}
        <div id="sbInsExtractStatus" class="sb-banner-info" hidden></div>
        <div id="sbInsWarnings"></div>
        <div id="sbInsLocalPreview" hidden></div>
        <div class="sb-grid-2">
          <label class="sb-field"><span>Ασφαλιστική εταιρεία</span><input type="text" id="sbInsInsurer" value="${esc(existingPol?.insurer || '')}" maxlength="120"></label>
          <label class="sb-field"><span>Αρ. συμβολαίου</span><input type="text" id="sbInsNumber" value="${esc(existingPol?.policyNumber || '')}" maxlength="64"></label>
          <label class="sb-field"><span>Ημ. έναρξης *</span><input type="date" id="sbInsStart" value="${esc(existingPol?.startDate || '')}" required></label>
          <label class="sb-field"><span>Ώρα έναρξης</span><input type="time" id="sbInsStartTime" value="${esc(existingPol?.startTime || '')}"></label>
          <label class="sb-field"><span>Ημ. λήξης *</span><input type="date" id="sbInsEnd" value="${esc(existingPol?.endDate || '')}" required></label>
          <label class="sb-field"><span>Ώρα λήξης</span><input type="time" id="sbInsEndTime" value="${esc(existingPol?.endTime || '')}"></label>
          <label class="sb-field"><span>Κόστος (€)</span><input type="text" id="sbInsCost" inputmode="decimal" value="${esc(costInit)}" placeholder="π.χ. 72,00"></label>
          <label class="sb-field"><span>Πινακίδα εγγράφου</span><input type="text" id="sbInsPlate" value="${esc(existingPol?.plateOnPolicy || '')}" maxlength="32"></label>
        </div>
        <label class="sb-field"><span>Σημειώσεις</span><input type="text" id="sbInsNotes" value="${esc(existingPol?.notes || '')}" maxlength="400"></label>
        <p id="sbInsErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbInsSaveBtn">Επιβεβαίωση και αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbInsCancelBtn">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbInsCancelBtn').onclick = () => dlg.close();

    let selectedFile = null;
    let extractedStatus = existingPol?.extractionStatus || 'manual';
    let localPreviewUrl = '';
    dlg.addEventListener('close', () => { if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl); }, { once: true });

    const fileInput = body.querySelector('#sbInsFile');
    const stBox = body.querySelector('#sbInsExtractStatus');
    const warnBox = body.querySelector('#sbInsWarnings');
    const prevBox = body.querySelector('#sbInsLocalPreview');

    fileInput?.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      selectedFile = f || null;
      if (localPreviewUrl) { URL.revokeObjectURL(localPreviewUrl); localPreviewUrl = ''; }
      prevBox.hidden = true; prevBox.innerHTML = '';
      warnBox.innerHTML = '';
      if (!f) { stBox.hidden = true; return; }
      localPreviewUrl = URL.createObjectURL(f);
      prevBox.hidden = false;
      prevBox.innerHTML = `<details><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Προεπισκόπηση PDF</summary><iframe class="sb-pdf-frame" title="Προεπισκόπηση ασφαλιστηρίου" src="${esc(localPreviewUrl)}"></iframe></details>`;

      stBox.hidden = false;
      stBox.className = 'sb-banner-info';
      stBox.textContent = 'Ανάγνωση PDF σε εξέλιξη…';
      try {
        const fd = new FormData();
        fd.append('machineId', bikeId);
        fd.append('file', f);
        const ext = await api('/api/fleet-web/v1/insurance/extract', { method: 'POST', body: fd });
        const fld = ext.fields || {};
        if (fld.insurer) body.querySelector('#sbInsInsurer').value = fld.insurer;
        if (fld.policyNumber) body.querySelector('#sbInsNumber').value = fld.policyNumber;
        if (fld.startDate) body.querySelector('#sbInsStart').value = fld.startDate;
        if (fld.startTime) body.querySelector('#sbInsStartTime').value = fld.startTime;
        if (fld.endDate) body.querySelector('#sbInsEnd').value = fld.endDate;
        if (fld.endTime) body.querySelector('#sbInsEndTime').value = fld.endTime;
        if (Number.isSafeInteger(fld.costCents)) body.querySelector('#sbInsCost').value = (fld.costCents / 100).toFixed(2);
        if (fld.plateOnPolicy) body.querySelector('#sbInsPlate').value = fld.plateOnPolicy;
        extractedStatus = ext.ok ? 'extracted_confirmed' : 'needs_review';
        stBox.className = ext.ok ? 'sb-banner-info' : 'sb-banner-warn';
        stBox.textContent = ext.ok
          ? 'Τα διαθέσιμα στοιχεία προ-συμπληρώθηκαν. Έλεγξε και επιβεβαίωσε.'
          : 'Το PDF αποθηκεύεται κανονικά. Συμπλήρωσε ή διόρθωσε τα στοιχεία χειροκίνητα.';
        warnBox.innerHTML = (ext.warnings || []).map(w =>
          `<div class="${w.code === 'plate_mismatch' ? 'sb-banner-danger' : 'sb-banner-warn'}">${esc(w.message)}</div>`
        ).join('');
      } catch (err) {
        extractedStatus = 'needs_review';
        stBox.className = 'sb-banner-warn';
        stBox.textContent = `Η αυτόματη ανάγνωση δεν ολοκληρώθηκε (${err.message}). Μπορείς να αποθηκεύσεις με χειροκίνητη συμπλήρωση.`;
      }
    });

    body.querySelector('#sbInsForm').addEventListener('submit', async e => {
      e.preventDefault();
      const errEl = body.querySelector('#sbInsErr');
      const saveBtn = body.querySelector('#sbInsSaveBtn');
      errEl.textContent = '';
      const costCents = parseEuroInputToCents(body.querySelector('#sbInsCost').value);
      if (Number.isNaN(costCents)) { errEl.textContent = 'Μη έγκυρο ποσό κόστους (€).'; return; }
      const insurer = body.querySelector('#sbInsInsurer').value.trim();
      const policyNumber = body.querySelector('#sbInsNumber').value.trim();
      const startDate = body.querySelector('#sbInsStart').value;
      const startTime = body.querySelector('#sbInsStartTime').value;
      const endDate = body.querySelector('#sbInsEnd').value;
      const endTime = body.querySelector('#sbInsEndTime').value;
      const plateOnPolicy = body.querySelector('#sbInsPlate').value.trim();
      const notes = body.querySelector('#sbInsNotes').value.trim();

      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api(`/api/fleet-web/v1/insurance/${encodeURIComponent(existingPol.id)}`, {
            method: 'PATCH',
            body: {
              operationId: makeOpId('ins-upd'),
              expectedRevision: existingPol.revision,
              insurer, policyNumber, startDate, startTime, endDate, endTime, costCents, plateOnPolicy, notes
            }
          });
        } else if (selectedFile) {
          const fd = new FormData();
          fd.append('operationId', makeOpId('ins-new'));
          fd.append('machineId', bikeId);
          fd.append('insurer', insurer);
          fd.append('policyNumber', policyNumber);
          fd.append('startDate', startDate);
          fd.append('startTime', startTime);
          fd.append('endDate', endDate);
          fd.append('endTime', endTime);
          if (costCents !== null) fd.append('costCents', String(costCents));
          fd.append('plateOnPolicy', plateOnPolicy);
          fd.append('notes', notes);
          fd.append('extractionStatus', extractedStatus === 'extracted_confirmed' ? 'extracted_confirmed' : 'needs_review');
          fd.append('file', selectedFile);
          await api('/api/fleet-web/v1/insurance', { method: 'POST', body: fd });
        } else {
          await api('/api/fleet-web/v1/insurance', {
            method: 'POST',
            body: {
              operationId: makeOpId('ins-new'),
              machineId: bikeId,
              insurer, policyNumber, startDate, startTime, endDate, endTime, costCents, plateOnPolicy, notes,
              extractionStatus: 'manual'
            }
          });
        }
        dlg.close();
        toast('Το ασφαλιστήριο αποθηκεύτηκε.');
        renderBikeInsuranceView(bikeId);
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  // --- KTEO Sub-tab ---
  async function renderBikeKteoView(bikeId) {
    const box = doc.getElementById('sbBikeDocBody');
    if (!box) return;
    try {
      const data = await api(`/api/fleet-web/v1/kteo?machineId=${encodeURIComponent(bikeId)}&includeArchived=1`);
      const latest = data.latestRecord;
      const statusMap = {
        valid: ['ok', 'Σε ισχύ'],
        due_soon: ['soon', 'Πλησιάζει'],
        overdue: ['overdue', 'Εκπρόθεσμο'],
        not_required: ['neutral', 'Δεν απαιτείται'],
        unknown: ['unknown', 'Άγνωστο / μη καταχωρισμένο'],
        missing_record: ['missing', 'Χωρίς καταχώριση ΚΤΕΟ'],
        next_due_unknown: ['unknown', 'Εκκρεμεί ημερομηνία επόμενου']
      };
      const [pillCls, pillLabel] = statusMap[data.machineStatus] || ['unknown', 'Άγνωστο'];

      const reqStatus = data.requirement?.requirementStatus || 'unknown';
      const reqLabels = { required: 'Απαιτείται ΚΤΕΟ', not_required: 'Δεν απαιτείται ΚΤΕΟ', unknown: 'Απαίτηση ΚΤΕΟ: Άγνωστη' };

      let heroBody = `<p class="sb-hero-sub">${
        reqStatus === 'not_required'
          ? 'Έχει δηλωθεί ρητά ότι δεν απαιτείται ΚΤΕΟ.'
          : 'Δεν υπάρχει καταχωρισμένος έλεγχος ΚΤΕΟ.'
      }</p>`;

      if (latest) {
        const rem = data.daysRemaining !== null
          ? `Απομένουν ${data.daysRemaining} ημέρες`
          : (data.daysOverdue !== null ? `Εκπρόθεσμο κατά ${data.daysOverdue} ημέρες` : 'Χωρίς δηλωμένη ημερομηνία επόμενου ελέγχου');
        heroBody = `
          <p class="sb-hero-sub">Επόμενος έλεγχος</p>
          <p class="sb-hero-date">${latest.nextDueDate ? fmtDate(latest.nextDueDate) : 'Δεν καταχωρίστηκε'}</p>
          <p class="sb-hero-sub">${esc(rem)}</p>
          <hr class="sb-divider">
          <div class="sb-kv-list">
            <div class="sb-kv-row"><span>Τελευταίος έλεγχος</span><strong>${fmtDate(latest.inspectionDate)}</strong></div>
            ${latest.stationName ? `<div class="sb-kv-row"><span>Σταθμός ΚΤΕΟ</span><strong>${esc(latest.stationName)}</strong></div>` : ''}
            ${latest.certificateNumber ? `<div class="sb-kv-row"><span>Αρ. δελτίου</span><strong>${esc(latest.certificateNumber)}</strong></div>` : ''}
            <div class="sb-kv-row"><span>Κόστος</span><strong>${fmtEuro(latest.costCents)}</strong></div>
          </div>
          ${docActionButtons({
            documentId: latest.documentId,
            title: `ΚΤΕΟ ${fmtDate(latest.inspectionDate)}`,
            hasMore: canWrite,
            extraData: `data-sb-kteo-more="${esc(latest.id)}"`
          })}`;
      }

      const historyRows = (data.records || []).map(rec => `
        <div class="sb-compact-item">
          <div class="sb-compact-item-copy">
            <strong>${fmtDate(rec.inspectionDate)}${rec.archived ? ' · Αρχειοθετημένο' : ''}</strong>
            <small>${rec.nextDueDate ? 'Επόμενος: ' + fmtDate(rec.nextDueDate) : 'Χωρίς επόμενη ημερομηνία'} · ${fmtEuro(rec.costCents)}${rec.stationName ? ' · ' + esc(rec.stationName) : ''}</small>
          </div>
          ${docActionButtons({
            documentId: rec.documentId,
            title: `ΚΤΕΟ ${fmtDate(rec.inspectionDate)}`,
            hasMore: canWrite && !rec.archived,
            extraData: `data-sb-kteo-more="${esc(rec.id)}"`
          })}
        </div>`).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχει ιστορικό ελέγχων ΚΤΕΟ.</p>';

      box.innerHTML = `
        <div class="sb-next-view">
          <article class="sb-next-card">
            <div class="sb-next-card-head">
              <h3>ΚΤΕΟ</h3>
              <span class="sb-status-pill ${pillCls}">${pillLabel}</span>
            </div>
            <div class="sb-kv-row">
              <span>Καθεστώς απαίτησης: <strong>${esc(reqLabels[reqStatus] || reqStatus)}</strong></span>
              ${canWrite ? '<button type="button" class="secondary-button" id="sbKteoReqBtn">Αλλαγή καθεστώτος</button>' : ''}
            </div>
            ${data.requirement?.reason ? `<small style="color:var(--sb-muted);">Αιτιολογία: ${esc(data.requirement.reason)}</small>` : ''}
            <hr class="sb-divider">
            ${heroBody}
          </article>
          ${canWrite ? `<button type="button" class="primary-button" id="sbKteoNewBtn">${ICONS.plus} Καταχώριση νέου ΚΤΕΟ</button>` : ''}
          <section class="sb-next-card">
            <div class="sb-next-card-head"><h3>Ιστορικό ελέγχων</h3></div>
            <div class="sb-compact-list">${historyRows}</div>
          </section>
        </div>`;

      box.querySelector('#sbKteoReqBtn')?.addEventListener('click', () => openKteoRequirementModal(bikeId, data.requirement));
      box.querySelector('#sbKteoNewBtn')?.addEventListener('click', () => openKteoModal(bikeId, null));
      box.addEventListener('click', e => {
        const viewBtn = e.target.closest('[data-sb-pdf-view]');
        if (viewBtn) return openPdfPreviewDialog(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(viewBtn.dataset.sbPdfView)}/view`, viewBtn.dataset.sbPdfTitle);
        const dlBtn = e.target.closest('[data-sb-pdf-dl]');
        if (dlBtn) return downloadPdf(dlBtn.dataset.sbPdfDl, dlBtn.dataset.sbPdfName);
        const moreBtn = e.target.closest('[data-sb-kteo-more]');
        if (moreBtn) {
          const rec = (data.records || []).find(r => r.id === moreBtn.dataset.sbKteoMore);
          if (rec) openKteoActionMenu(bikeId, rec);
        }
      });
    } catch (err) {
      box.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  function openKteoRequirementModal(bikeId, req) {
    const dlg = createDialog('sbNextKteoReqModal', 'Καθεστώς απαίτησης ΚΤΕΟ', 'Ρητή επιλογή — δεν γίνεται εικασία από κυβισμό ή ηλικία');
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <form id="sbKteoReqForm" class="sb-modal-form">
        <label class="sb-field"><span>Καθεστώς</span>
          <select id="sbKteoReqSelect">
            <option value="required" ${req?.requirementStatus === 'required' ? 'selected' : ''}>Απαιτείται ΚΤΕΟ</option>
            <option value="not_required" ${req?.requirementStatus === 'not_required' ? 'selected' : ''}>Δεν απαιτείται ΚΤΕΟ</option>
            <option value="unknown" ${!req || req.requirementStatus === 'unknown' ? 'selected' : ''}>Άγνωστο / προς έλεγχο</option>
          </select>
        </label>
        <label class="sb-field"><span>Τεκμηρίωση / αιτιολογία</span><input type="text" id="sbKteoReqReason" value="${esc(req?.reason || '')}" maxlength="300" placeholder="π.χ. Κάτω των 50cc / εξαιρείται"></label>
        <p id="sbKteoReqErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button">Αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbKteoReqCancel">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbKteoReqCancel').onclick = () => dlg.close();
    body.querySelector('#sbKteoReqForm').onsubmit = async e => {
      e.preventDefault();
      try {
        await api('/api/fleet-web/v1/kteo/requirement', {
          method: 'PUT',
          body: {
            operationId: makeOpId('kteo-req'),
            machineId: bikeId,
            requirementStatus: body.querySelector('#sbKteoReqSelect').value,
            reason: body.querySelector('#sbKteoReqReason').value.trim(),
            expectedRevision: req?.revision ?? 0
          }
        });
        dlg.close();
        toast('Το καθεστώς ΚΤΕΟ ενημερώθηκε.');
        renderBikeKteoView(bikeId);
      } catch (err) {
        body.querySelector('#sbKteoReqErr').textContent = err.message;
      }
    };
  }

  function openKteoActionMenu(bikeId, rec) {
    const dlg = createDialog('sbNextKteoMenu', 'Ενέργειες ΚΤΕΟ', `${fmtDate(rec.inspectionDate)}${rec.stationName ? ' · ' + rec.stationName : ''}`);
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <div class="sb-menu-list">
        <button type="button" class="sb-next-row-btn" id="sbKteoEditAct"><span><strong>Επεξεργασία στοιχείων</strong><small style="display:block;color:var(--sb-muted);">Διόρθωση ημερομηνιών, σταθμού ή κόστους</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" id="sbKteoArchAct"><span style="color:var(--sb-danger);"><strong>Αρχειοθέτηση</strong><small style="display:block;color:var(--sb-muted);">Διατηρεί το PDF και το ιστορικό</small></span>${ICONS.chevron}</button>
      </div>`;
    dlg.showModal();
    body.querySelector('#sbKteoEditAct').onclick = () => { dlg.close(); openKteoModal(bikeId, rec); };
    body.querySelector('#sbKteoArchAct').onclick = async () => {
      dlg.close();
      try {
        await api(`/api/fleet-web/v1/kteo/${encodeURIComponent(rec.id)}/archive`, {
          method: 'POST',
          body: { operationId: makeOpId('kteo-arch'), expectedRevision: rec.revision, reason: 'Αρχειοθέτηση από καρτέλα ΚΤΕΟ' }
        });
        toast('Το δελτίο ΚΤΕΟ αρχειοθετήθηκε.');
        renderBikeKteoView(bikeId);
      } catch (err) { toast(err.message); }
    };
  }

  function openKteoModal(bikeId, existingRec) {
    const isEdit = Boolean(existingRec);
    const dlg = createDialog('sbNextKteoModal', isEdit ? 'Επεξεργασία ελέγχου ΚΤΕΟ' : 'Καταχώριση νέου ΚΤΕΟ', 'Η προθεσμία επόμενου ελέγχου καταχωρίζεται ρητά από το δελτίο');
    const body = dlg.querySelector('[data-dlg-body]');
    const costInit = existingRec && existingRec.costCents !== null ? (existingRec.costCents / 100).toFixed(2) : '';
    body.innerHTML = `
      <form id="sbKteoForm" class="sb-modal-form">
        ${!isEdit ? `<label class="sb-field"><span>Αρχείο PDF δελτίου ΚΤΕΟ (προαιρετικό)</span><input type="file" id="sbKteoFile" accept="application/pdf,.pdf"></label>` : ''}
        <div id="sbKteoExtractStatus" class="sb-banner-info" hidden></div>
        <div id="sbKteoWarnings"></div>
        <div id="sbKteoLocalPreview" hidden></div>
        <div class="sb-grid-2">
          <label class="sb-field"><span>Ημ. ελέγχου *</span><input type="date" id="sbKteoDate" value="${esc(existingRec?.inspectionDate || '')}" required></label>
          <label class="sb-field"><span>Επόμενος έλεγχος</span><input type="date" id="sbKteoNext" value="${esc(existingRec?.nextDueDate || '')}"></label>
          <label class="sb-field"><span>Αποτέλεσμα</span>
            <select id="sbKteoResult">
              <option value="passed" ${existingRec?.resultStatus === 'passed' ? 'selected' : ''}>Επιτυχής</option>
              <option value="conditional" ${existingRec?.resultStatus === 'conditional' ? 'selected' : ''}>Με ελλείψεις</option>
              <option value="failed" ${existingRec?.resultStatus === 'failed' ? 'selected' : ''}>Αποτυχία</option>
              <option value="unknown" ${existingRec?.resultStatus === 'unknown' ? 'selected' : ''}>Άγνωστο</option>
            </select>
          </label>
          <label class="sb-field"><span>Κόστος (€)</span><input type="text" id="sbKteoCost" inputmode="decimal" value="${esc(costInit)}" placeholder="π.χ. 30,00"></label>
          <label class="sb-field"><span>Σταθμός ΚΤΕΟ</span><input type="text" id="sbKteoStation" value="${esc(existingRec?.stationName || '')}" maxlength="120"></label>
          <label class="sb-field"><span>Αρ. δελτίου</span><input type="text" id="sbKteoCert" value="${esc(existingRec?.certificateNumber || '')}" maxlength="64"></label>
        </div>
        <label class="sb-field"><span>Πινακίδα εγγράφου</span><input type="text" id="sbKteoPlate" value="${esc(existingRec?.plateOnDocument || '')}" maxlength="32"></label>
        <label class="sb-field"><span>Σημειώσεις</span><input type="text" id="sbKteoNotes" value="${esc(existingRec?.notes || '')}" maxlength="400"></label>
        <p id="sbKteoErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbKteoSaveBtn">Επιβεβαίωση και αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbKteoCancelBtn">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbKteoCancelBtn').onclick = () => dlg.close();

    let selectedFile = null;
    let extractedStatus = existingRec?.extractionStatus || 'manual';
    let localPreviewUrl = '';
    dlg.addEventListener('close', () => { if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl); }, { once: true });

    const fileInput = body.querySelector('#sbKteoFile');
    const stBox = body.querySelector('#sbKteoExtractStatus');
    const warnBox = body.querySelector('#sbKteoWarnings');
    const prevBox = body.querySelector('#sbKteoLocalPreview');

    fileInput?.addEventListener('change', async () => {
      const f = fileInput.files?.[0];
      selectedFile = f || null;
      if (localPreviewUrl) { URL.revokeObjectURL(localPreviewUrl); localPreviewUrl = ''; }
      prevBox.hidden = true; prevBox.innerHTML = ''; warnBox.innerHTML = '';
      if (!f) { stBox.hidden = true; return; }
      localPreviewUrl = URL.createObjectURL(f);
      prevBox.hidden = false;
      prevBox.innerHTML = `<details><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Προεπισκόπηση PDF</summary><iframe class="sb-pdf-frame" title="Προεπισκόπηση ΚΤΕΟ" src="${esc(localPreviewUrl)}"></iframe></details>`;

      stBox.hidden = false;
      stBox.className = 'sb-banner-info';
      stBox.textContent = 'Ανάγνωση δελτίου ΚΤΕΟ…';
      try {
        const fd = new FormData();
        fd.append('machineId', bikeId);
        fd.append('file', f);
        const ext = await api('/api/fleet-web/v1/kteo/extract', { method: 'POST', body: fd });
        const fld = ext.fields || {};
        if (fld.inspectionDate) body.querySelector('#sbKteoDate').value = fld.inspectionDate;
        if (fld.nextDueDate) body.querySelector('#sbKteoNext').value = fld.nextDueDate;
        if (fld.stationName) body.querySelector('#sbKteoStation').value = fld.stationName;
        if (fld.certificateNumber) body.querySelector('#sbKteoCert').value = fld.certificateNumber;
        if (fld.plateOnDocument) body.querySelector('#sbKteoPlate').value = fld.plateOnDocument;
        if (Number.isSafeInteger(fld.costCents)) body.querySelector('#sbKteoCost').value = (fld.costCents / 100).toFixed(2);
        extractedStatus = ext.ok ? 'extracted_confirmed' : 'needs_review';
        stBox.className = ext.ok ? 'sb-banner-info' : 'sb-banner-warn';
        stBox.textContent = ext.ok ? 'Προ-συμπληρώθηκαν τα στοιχεία ΚΤΕΟ. Επιβεβαίωσε πριν αποθήκευση.' : 'Συμπλήρωσε ή διόρθωσε τα πεδία χειροκίνητα.';
        warnBox.innerHTML = (ext.warnings || []).map(w =>
          `<div class="${w.code === 'plate_mismatch' ? 'sb-banner-danger' : 'sb-banner-warn'}">${esc(w.message)}</div>`
        ).join('');
      } catch (err) {
        extractedStatus = 'needs_review';
        stBox.className = 'sb-banner-warn';
        stBox.textContent = `Απαιτείται χειροκίνητη συμπλήρωση (${err.message}).`;
      }
    });

    body.querySelector('#sbKteoForm').onsubmit = async e => {
      e.preventDefault();
      const errEl = body.querySelector('#sbKteoErr');
      const saveBtn = body.querySelector('#sbKteoSaveBtn');
      errEl.textContent = '';
      const costCents = parseEuroInputToCents(body.querySelector('#sbKteoCost').value);
      if (Number.isNaN(costCents)) { errEl.textContent = 'Μη έγκυρο ποσό κόστους (€).'; return; }
      const inspectionDate = body.querySelector('#sbKteoDate').value;
      const nextDueDate = body.querySelector('#sbKteoNext').value || null;
      const resultStatus = body.querySelector('#sbKteoResult').value;
      const stationName = body.querySelector('#sbKteoStation').value.trim();
      const certificateNumber = body.querySelector('#sbKteoCert').value.trim();
      const plateOnDocument = body.querySelector('#sbKteoPlate').value.trim();
      const notes = body.querySelector('#sbKteoNotes').value.trim();

      saveBtn.disabled = true;
      try {
        if (isEdit) {
          await api(`/api/fleet-web/v1/kteo/${encodeURIComponent(existingRec.id)}`, {
            method: 'PATCH',
            body: {
              operationId: makeOpId('kteo-upd'),
              expectedRevision: existingRec.revision,
              inspectionDate, nextDueDate, resultStatus, stationName, certificateNumber, plateOnDocument, costCents, notes
            }
          });
        } else if (selectedFile) {
          const fd = new FormData();
          fd.append('operationId', makeOpId('kteo-new'));
          fd.append('machineId', bikeId);
          fd.append('inspectionDate', inspectionDate);
          if (nextDueDate) fd.append('nextDueDate', nextDueDate);
          fd.append('resultStatus', resultStatus);
          fd.append('stationName', stationName);
          fd.append('certificateNumber', certificateNumber);
          fd.append('plateOnDocument', plateOnDocument);
          if (costCents !== null) fd.append('costCents', String(costCents));
          fd.append('notes', notes);
          fd.append('extractionStatus', extractedStatus === 'extracted_confirmed' ? 'extracted_confirmed' : 'needs_review');
          fd.append('file', selectedFile);
          await api('/api/fleet-web/v1/kteo', { method: 'POST', body: fd });
        } else {
          await api('/api/fleet-web/v1/kteo', {
            method: 'POST',
            body: {
              operationId: makeOpId('kteo-new'),
              machineId: bikeId,
              inspectionDate, nextDueDate, resultStatus, stationName, certificateNumber, plateOnDocument, costCents, notes,
              extractionStatus: 'manual'
            }
          });
        }
        dlg.close();
        toast('Ο έλεγχος ΚΤΕΟ αποθηκεύτηκε.');
        renderBikeKteoView(bikeId);
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    };
  }

  // --- Folder Sub-tab (5 Categories + Registration Review) ---
  async function renderBikeFolderView(bikeId) {
    const box = doc.getElementById('sbBikeDocBody');
    if (!box) return;
    try {
      const [docsRes, profRes] = await Promise.all([
        api(`/api/fleet-web/v1/folder/documents?machineId=${encodeURIComponent(bikeId)}&includeArchived=1&limit=100`),
        api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/profile`)
      ]);
      const docs = docsRes.rows || docsRes.documents || [];
      const activeDocs = docs.filter(d => !d.archived);
      const profile = profRes.profile || {};
      const byCat = cat => activeDocs.filter(d => d.category === cat);
      const catMeta = [
        ['registration', 'Άδεια κυκλοφορίας', byCat('registration').length ? 'Καταχωρισμένη' : 'Εκκρεμεί'],
        ['insurance', 'Ασφαλιστήρια', byCat('insurance').length ? `${byCat('insurance').length} έγγραφα` : 'Κανένα'],
        ['kteo', 'ΚΤΕΟ', byCat('kteo').length ? `${byCat('kteo').length} έγγραφα` : 'Κανένα'],
        ['purchase', 'Παραστατικά αγοράς', byCat('purchase').length ? `${byCat('purchase').length} έγγραφα` : 'Κανένα'],
        ['other', 'Λοιπά έγγραφα', byCat('other').length ? `${byCat('other').length} έγγραφα` : 'Κανένα']
      ];

      const selectedCat = docState.folderCategoryFilter;
      const listDocs = selectedCat ? docs.filter(d => d.category === selectedCat) : [];

      const profileSummaryRows = [
        ['Αρ. κυκλοφορίας', profile.plateOnLicense],
        ['Μάρκα / Μοντέλο', [profile.make, profile.model].filter(Boolean).join(' ')],
        ['Κυβισμός', profile.displacementCc ? `${profile.displacementCc} cc` : ''],
        ['Αρ. πλαισίου (VIN)', profile.vin],
        ['Ημ. 1ης κυκλοφορίας', profile.firstRegistrationDate ? fmtDate(profile.firstRegistrationDate) : ''],
        ['Καύσιμο / Ισχύς', [profile.fuel, profile.powerKw].filter(Boolean).join(' · ')],
        ['Χρώμα / Θέσεις', [profile.color, profile.seats ? `${profile.seats} θέσεις` : ''].filter(Boolean).join(' · ')],
        ['Κάτοχος', profile.holderName]
      ].filter(([, v]) => Boolean(v));

      const catListHtml = selectedCat
        ? `<section class="sb-next-card">
            <div class="sb-next-card-head">
              <h3>${esc(catMeta.find(c => c[0] === selectedCat)?.[1] || selectedCat)}</h3>
              <button type="button" class="ghost-button" id="sbFolderClearCat">Όλες οι κατηγορίες</button>
            </div>
            <div class="sb-compact-list">
              ${listDocs.length ? listDocs.map(d => `
                <div class="sb-compact-item">
                  <div class="sb-compact-item-copy">
                    <strong>${esc(d.title)}${d.archived ? ' · Αρχειοθετημένο' : ''}</strong>
                    <small>${d.documentDate ? fmtDate(d.documentDate) : fmtDate(d.createdAt)}${d.notes ? ' · ' + esc(d.notes) : ''}</small>
                  </div>
                  ${docActionButtons({
                    documentId: d.id,
                    title: d.title,
                    downloadUrl: d.downloadUrl,
                    hasMore: canWrite,
                    extraData: `data-sb-doc-more="${esc(d.id)}"`
                  })}
                </div>`).join('') : '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχουν έγγραφα σε αυτή την κατηγορία.</p>'}
            </div>
          </section>`
        : '';

      box.innerHTML = `
        <div class="sb-next-view">
          ${canWrite ? `<button type="button" class="primary-button" id="sbFolderAddBtn">${ICONS.plus} Προσθήκη εγγράφου</button>` : ''}
          <section class="sb-next-card">
            <div class="sb-compact-list">
              ${catMeta.map(([cat, label, countText]) => `
                <button type="button" class="sb-next-row-btn" data-sb-folder-cat="${cat}">
                  <span><strong>${esc(label)}</strong></span>
                  <span style="display:inline-flex;align-items:center;gap:6px;color:var(--sb-muted);font-weight:600;">${esc(countText)} ${ICONS.chevron}</span>
                </button>`).join('')}
            </div>
          </section>
          ${catListHtml}
          <section class="sb-next-card">
            <div class="sb-next-card-head">
              <h3>Στοιχεία άδειας κυκλοφορίας</h3>
              ${canWrite ? '<button type="button" class="secondary-button" id="sbRegEditProfileBtn">Ανάγνωση / Επεξεργασία άδειας</button>' : ''}
            </div>
            ${profileSummaryRows.length
              ? `<div class="sb-kv-list">${profileSummaryRows.map(([k, v]) => `<div class="sb-kv-row"><span>${esc(k)}</span><strong>${esc(v)}</strong></div>`).join('')}</div>`
              : '<p class="sb-hero-sub">Δεν έχουν καταχωριστεί αναλυτικά στοιχεία άδειας κυκλοφορίας ακόμη.</p>'}
          </section>
        </div>`;

      box.querySelector('#sbFolderAddBtn')?.addEventListener('click', () => openFolderAddPicker(bikeId, profile));
      box.querySelector('#sbRegEditProfileBtn')?.addEventListener('click', () => openRegistrationFlowModal(bikeId, profile, byCat('registration')[0] || null));
      box.querySelector('#sbFolderClearCat')?.addEventListener('click', () => {
        docState.folderCategoryFilter = '';
        renderBikeFolderView(bikeId);
      });
      box.addEventListener('click', e => {
        const catBtn = e.target.closest('[data-sb-folder-cat]');
        if (catBtn) {
          docState.folderCategoryFilter = docState.folderCategoryFilter === catBtn.dataset.sbFolderCat ? '' : catBtn.dataset.sbFolderCat;
          renderBikeFolderView(bikeId);
          return;
        }
        const viewBtn = e.target.closest('[data-sb-pdf-view]');
        if (viewBtn) return openPdfPreviewDialog(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(viewBtn.dataset.sbPdfView)}/view`, viewBtn.dataset.sbPdfTitle);
        const dlBtn = e.target.closest('[data-sb-pdf-dl]');
        if (dlBtn) return downloadPdf(dlBtn.dataset.sbPdfDl, dlBtn.dataset.sbPdfName);
        const moreBtn = e.target.closest('[data-sb-doc-more]');
        if (moreBtn) {
          const d = docs.find(x => x.id === moreBtn.dataset.sbDocMore);
          if (d) openFolderDocActionMenu(bikeId, d, profile);
        }
      });
    } catch (err) {
      box.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  function openFolderDocActionMenu(bikeId, d, profile) {
    const dlg = createDialog('sbNextDocMenu', 'Ενέργειες εγγράφου', d.title);
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <div class="sb-menu-list">
        ${d.category === 'registration' ? `<button type="button" class="sb-next-row-btn" id="sbDocReviewReg"><span><strong>Επανάληψη ανάγνωσης / Έλεγχος άδειας</strong></span>${ICONS.chevron}</button>` : ''}
        <button type="button" class="sb-next-row-btn" id="sbDocEditMeta"><span><strong>Επεξεργασία τίτλου / ημερομηνίας</strong></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" id="sbDocArchiveBtn"><span><strong>${d.archived ? 'Επαναφορά από αρχειοθέτηση' : 'Αρχειοθέτηση εγγράφου'}</strong><small style="display:block;color:var(--sb-muted);">Το πρωτότυπο PDF διατηρείται με ασφάλεια</small></span>${ICONS.chevron}</button>
      </div>`;
    dlg.showModal();
    body.querySelector('#sbDocReviewReg')?.addEventListener('click', () => { dlg.close(); openRegistrationFlowModal(bikeId, profile, d); });
    body.querySelector('#sbDocEditMeta').onclick = () => { dlg.close(); openDocumentMetaModal(bikeId, d); };
    body.querySelector('#sbDocArchiveBtn').onclick = async () => {
      dlg.close();
      try {
        const endpoint = d.archived ? 'restore' : 'archive';
        await api(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(d.id)}/${endpoint}`, {
          method: 'POST',
          body: { operationId: makeOpId('doc-' + endpoint), expectedRevision: d.revision, reason: 'Ενέργεια από φάκελο μηχανής' }
        });
        toast(d.archived ? 'Το έγγραφο επαναφέρθηκε.' : 'Το έγγραφο αρχειοθετήθηκε.');
        renderBikeFolderView(bikeId);
      } catch (err) { toast(err.message); }
    };
  }

  function openDocumentMetaModal(bikeId, d) {
    const dlg = createDialog('sbNextDocMeta', 'Επεξεργασία εγγράφου', d.title);
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <form id="sbDocMetaForm" class="sb-modal-form">
        <label class="sb-field"><span>Τίτλος *</span><input type="text" id="sbDmTitle" value="${esc(d.title)}" maxlength="120" required></label>
        <label class="sb-field"><span>Ημερομηνία εγγράφου</span><input type="date" id="sbDmDate" value="${esc(d.documentDate || '')}"></label>
        <label class="sb-field"><span>Σημειώσεις</span><input type="text" id="sbDmNotes" value="${esc(d.notes || '')}" maxlength="400"></label>
        <p id="sbDmErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button">Αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbDmCancel">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbDmCancel').onclick = () => dlg.close();
    body.querySelector('#sbDocMetaForm').onsubmit = async e => {
      e.preventDefault();
      try {
        await api(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(d.id)}`, {
          method: 'PATCH',
          body: {
            operationId: makeOpId('doc-meta'),
            expectedRevision: d.revision,
            title: body.querySelector('#sbDmTitle').value.trim(),
            documentDate: body.querySelector('#sbDmDate').value,
            notes: body.querySelector('#sbDmNotes').value.trim()
          }
        });
        dlg.close();
        toast('Τα στοιχεία εγγράφου ενημερώθηκαν.');
        renderBikeFolderView(bikeId);
      } catch (err) {
        body.querySelector('#sbDmErr').textContent = err.message;
      }
    };
  }

  function openFolderAddPicker(bikeId, profile) {
    const dlg = createDialog('sbNextFolderAddPick', 'Προσθήκη εγγράφου', 'Επίλεξε κατηγορία — ασφάλεια και ΚΤΕΟ δρομολογούνται στις ειδικές καταχωρίσεις');
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <div class="sb-menu-list">
        <button type="button" class="sb-next-row-btn" data-sb-add-cat="registration"><span><strong>Άδεια κυκλοφορίας (PDF)</strong><small style="display:block;color:var(--sb-muted);">Αυτόματη αναγνώριση πεδίων και οθόνη επιβεβαίωσης</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" data-sb-add-cat="insurance"><span><strong>Ασφαλιστήριο (PDF)</strong><small style="display:block;color:var(--sb-muted);">Άμεση καταχώριση στην καρτέλα Ασφάλεια</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" data-sb-add-cat="kteo"><span><strong>Δελτίο ΚΤΕΟ (PDF)</strong><small style="display:block;color:var(--sb-muted);">Άμεση καταχώριση στην καρτέλα ΚΤΕΟ</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" data-sb-add-cat="purchase"><span><strong>Παραστατικό αγοράς (PDF)</strong><small style="display:block;color:var(--sb-muted);">Αποθήκευση και προαιρετική σύνδεση με κόστος αγοράς</small></span>${ICONS.chevron}</button>
        <button type="button" class="sb-next-row-btn" data-sb-add-cat="other"><span><strong>Λοιπά έγγραφα (PDF)</strong><small style="display:block;color:var(--sb-muted);">Γενικό έγγραφο φακέλου (χωρίς οικονομική καταχώριση)</small></span>${ICONS.chevron}</button>
      </div>`;
    dlg.showModal();
    body.addEventListener('click', e => {
      const btn = e.target.closest('[data-sb-add-cat]');
      if (!btn) return;
      const cat = btn.dataset.sbAddCat;
      dlg.close();
      if (cat === 'insurance') {
        docState.subTab = 'insurance';
        renderBikeDocumentsPanel(bikeId, 'insurance').then(() => openInsuranceModal(bikeId, null));
        return;
      }
      if (cat === 'kteo') {
        docState.subTab = 'kteo';
        renderBikeDocumentsPanel(bikeId, 'kteo').then(() => openKteoModal(bikeId, null));
        return;
      }
      if (cat === 'registration') {
        openRegistrationFlowModal(bikeId, profile, null);
        return;
      }
      openGenericDocumentUploadModal(bikeId, cat, profile);
    });
  }

  function openGenericDocumentUploadModal(bikeId, category, profile) {
    const isPurchase = category === 'purchase';
    const dlg = createDialog('sbNextGenericUpload', isPurchase ? 'Παραστατικό αγοράς' : 'Προσθήκη εγγράφου', 'Μεμονωμένο έτοιμο αρχείο PDF');
    const body = dlg.querySelector('[data-dlg-body]');
    body.innerHTML = `
      <form id="sbGenDocForm" class="sb-modal-form">
        <label class="sb-field"><span>Αρχείο PDF *</span><input type="file" id="sbGdFile" accept="application/pdf,.pdf" required></label>
        <div id="sbGdPreview" hidden></div>
        <label class="sb-field"><span>Τίτλος εγγράφου *</span><input type="text" id="sbGdTitle" value="${isPurchase ? 'Παραστατικό αγοράς' : ''}" maxlength="120" required></label>
        <label class="sb-field"><span>Ημερομηνία</span><input type="date" id="sbGdDate"></label>
        <label class="sb-field"><span>Σημειώσεις</span><input type="text" id="sbGdNotes" maxlength="400"></label>
        ${isPurchase ? `
          <label class="sb-check-row"><input type="checkbox" id="sbGdLinkPurchase" checked><span>Ενημέρωση ξεχωριστού κόστους αγοράς μηχανής</span></label>
          <label class="sb-field" id="sbGdCostWrap"><span>Ποσό αγοράς (€)</span><input type="text" id="sbGdCost" inputmode="decimal" placeholder="π.χ. 2.150,00"></label>
        ` : ''}
        <p id="sbGdErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button" id="sbGdSaveBtn">Αποθήκευση PDF</button>
          <button type="button" class="ghost-button" id="sbGdCancelBtn">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbGdCancelBtn').onclick = () => dlg.close();
    let previewUrl = '';
    dlg.addEventListener('close', () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, { once: true });
    body.querySelector('#sbGdFile').addEventListener('change', e => {
      const f = e.target.files?.[0];
      const prev = body.querySelector('#sbGdPreview');
      if (previewUrl) { URL.revokeObjectURL(previewUrl); previewUrl = ''; }
      if (!f) { prev.hidden = true; return; }
      previewUrl = URL.createObjectURL(f);
      prev.hidden = false;
      prev.innerHTML = `<details><summary style="cursor:pointer;font-weight:600;font-size:0.86rem;">Προεπισκόπηση PDF</summary><iframe class="sb-pdf-frame" title="Προεπισκόπηση" src="${esc(previewUrl)}"></iframe></details>`;
    });

    body.querySelector('#sbGenDocForm').onsubmit = async e => {
      e.preventDefault();
      const errEl = body.querySelector('#sbGdErr');
      const saveBtn = body.querySelector('#sbGdSaveBtn');
      errEl.textContent = '';
      const f = body.querySelector('#sbGdFile').files?.[0];
      if (!f) { errEl.textContent = 'Επίλεξε αρχείο PDF.'; return; }
      let purchaseCostCents = null;
      if (isPurchase && body.querySelector('#sbGdLinkPurchase')?.checked) {
        purchaseCostCents = parseEuroInputToCents(body.querySelector('#sbGdCost').value);
        if (Number.isNaN(purchaseCostCents)) { errEl.textContent = 'Μη έγκυρο ποσό αγοράς.'; return; }
      }
      saveBtn.disabled = true;
      try {
        const fd = new FormData();
        fd.append('operationId', makeOpId('doc-new'));
        fd.append('machineId', bikeId);
        fd.append('category', category);
        fd.append('title', body.querySelector('#sbGdTitle').value.trim());
        fd.append('documentDate', body.querySelector('#sbGdDate').value);
        fd.append('notes', body.querySelector('#sbGdNotes').value.trim());
        fd.append('file', f);
        const created = await api('/api/fleet-web/v1/folder/documents', { method: 'POST', body: fd });
        if (isPurchase && body.querySelector('#sbGdLinkPurchase')?.checked && purchaseCostCents !== null) {
          await api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/purchase`, {
            method: 'PUT',
            body: {
              operationId: makeOpId('purch-doc'),
              expectedRevision: profile?.revision ?? 0,
              purchaseCostCents,
              purchaseDate: body.querySelector('#sbGdDate').value,
              purchaseDocumentId: created.document?.id || null,
              purchaseNotes: body.querySelector('#sbGdNotes').value.trim()
            }
          });
        }
        dlg.close();
        toast('Το έγγραφο αποθηκεύτηκε.');
        renderBikeFolderView(bikeId);
      } catch (err) {
        errEl.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    };
  }

  // --- Registration Certificate Upload + Full Field Review Modal ---
  function openRegistrationFlowModal(bikeId, profile, existingDoc) {
    const dlg = createDialog('sbNextRegDialog', 'Άδεια κυκλοφορίας & Αναγνώριση', 'Ασφαλές PDF · έλεγχος και επιβεβαίωση όλων των διαθέσιμων πεδίων');
    const body = dlg.querySelector('[data-dlg-body]');

    const REG_FIELDS = [
      ['plateOnLicense', 'Αρ. κυκλοφορίας (A)', 'text'],
      ['make', 'Μάρκα / Κατασκευαστής (D.1)', 'text'],
      ['model', 'Μοντέλο / Τύπος (D.2/D.3)', 'text'],
      ['displacementCc', 'Κυβισμός cc (P.1)', 'number'],
      ['vin', 'Αρ. πλαισίου / VIN (E)', 'text'],
      ['firstRegistrationDate', 'Ημ. 1ης κυκλοφορίας (B)', 'date'],
      ['fuel', 'Καύσιμο (P.3)', 'text'],
      ['powerKw', 'Ισχύς (P.2)', 'text'],
      ['color', 'Χρώμα (R)', 'text'],
      ['seats', 'Αριθμός θέσεων (S.1)', 'number'],
      ['holderName', 'Στοιχεία κατόχου (C.1)', 'text'],
      ['categoryCode', 'Κατηγορία (J)', 'text']
    ];

    let savedDocId = existingDoc?.id || profile?.registrationDocumentId || null;
    let currentExtraction = null;
    let localPreviewUrl = '';
    dlg.addEventListener('close', () => { if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl); }, { once: true });

    body.innerHTML = `
      <div class="sb-modal-form">
        <div class="sb-next-card">
          <label class="sb-field"><span>Ανέβασμα PDF άδειας κυκλοφορίας (και οι δύο όψεις σε 1 PDF)</span><input type="file" id="sbRegFile" accept="application/pdf,.pdf"></label>
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            ${savedDocId ? `<button type="button" class="secondary-button" id="sbRegReExtractBtn">Επανάληψη ανάγνωσης</button>` : ''}
            <button type="button" class="secondary-button" id="sbRegPreviewBtn" ${savedDocId ? '' : 'hidden'}>Προεπισκόπηση PDF</button>
          </div>
          <div id="sbRegStatus" class="sb-banner-info" hidden></div>
          <div id="sbRegWarnings"></div>
        </div>
        <details id="sbRegOcrFallbackWrap">
          <summary style="cursor:pointer;font-size:0.84rem;color:var(--sb-muted);">Ανάγνωση από επικόλληση κειμένου (εάν το PDF είναι σαρωμένη εικόνα)</summary>
          <div style="display:grid;gap:8px;margin-top:8px;">
            <textarea id="sbRegManualOcrText" rows="4" placeholder="Επικόλλησε αναγνωρισμένο κείμενο άδειας για προ-συμπλήρωση πεδίων…"></textarea>
            <button type="button" class="secondary-button" id="sbRegParseTextBtn">Ανάλυση κειμένου</button>
          </div>
        </details>
        <form id="sbRegReviewForm" class="sb-modal-form">
          <div id="sbRegReviewBanner" class="sb-banner-info" hidden></div>
          <div class="sb-grid-2" id="sbRegFieldsGrid"></div>
          <div id="sbRegMismatchConfirmWrap" class="sb-banner-danger" hidden>
            <label class="sb-check-row"><input type="checkbox" id="sbRegConfirmIdentity"><span>Επιβεβαιώνω ρητά την αλλαγή πινακίδας ή VIN για αυτό το μηχανάκι.</span></label>
          </div>
          <label class="sb-check-row"><input type="checkbox" id="sbRegSyncMachine" checked><span>Ενημέρωση μάρκας / μοντέλου στην καρτέλα μηχανής</span></label>
          <p id="sbRegErr" class="sb-form-status sb-error-text" role="alert"></p>
          <div class="sb-modal-actions">
            <button type="submit" class="primary-button" id="sbRegSaveBtn">Επιβεβαίωση και αποθήκευση</button>
            <button type="button" class="ghost-button" id="sbRegCancelBtn">Άκυρο</button>
          </div>
        </form>
      </div>`;

    dlg.showModal();
    body.querySelector('#sbRegCancelBtn').onclick = () => dlg.close();

    function renderFieldsGrid(extracted) {
      currentExtraction = extracted || null;
      const grid = body.querySelector('#sbRegFieldsGrid');
      const warnBox = body.querySelector('#sbRegWarnings');
      const revBanner = body.querySelector('#sbRegReviewBanner');
      const confirmWrap = body.querySelector('#sbRegMismatchConfirmWrap');
      const flds = extracted?.fields || {};

      if (extracted) {
        revBanner.hidden = false;
        revBanner.className = extracted.ok ? 'sb-banner-info' : 'sb-banner-warn';
        revBanner.textContent = extracted.ok
          ? 'Η ανάγνωση ολοκληρώθηκε — Επιβεβαίωσε τα αναγνωρισμένα στοιχεία'
          : 'Το πρωτότυπο PDF αποθηκεύτηκε. Συμπλήρωσε ή διόρθωσε τα πεδία χειροκίνητα.';
        warnBox.innerHTML = (extracted.warnings || []).map(w =>
          `<div class="${w.severity === 'critical' ? 'sb-banner-danger' : 'sb-banner-warn'}">${esc(w.message)}</div>`
        ).join('');
      }

      grid.innerHTML = REG_FIELDS.map(([key, label, type]) => {
        const ext = flds[key];
        const curVal = profile?.[key] ?? '';
        const val = ext?.value !== null && ext?.value !== undefined ? ext.value : curVal;
        const conf = ext?.confidence || (curVal ? 'manual' : 'missing');
        const confBadge = conf === 'low'
          ? '<span class="sb-status-pill soon">Χαμηλή βεβαιότητα</span>'
          : conf === 'missing'
            ? '<span class="sb-status-pill neutral">Δεν αναγνωρίστηκε</span>'
            : (ext ? '<span class="sb-status-pill ok">Αναγνωρίστηκε</span>' : '');
        const diffHtml = ext?.differs
          ? `<div class="sb-diff-old">Τρέχουσα τιμή: <strong>${esc(ext.currentValue)}</strong> → Νέα: <strong>${esc(ext.value)}</strong></div>`
          : '';
        return `<div class="sb-review-field${conf === 'low' ? ' is-low' : ''}">
          <div class="sb-review-field-head"><span><strong>${esc(label)}</strong></span>${confBadge}</div>
          <input type="${type}" data-reg-field="${esc(key)}" value="${esc(val ?? '')}" ${type === 'number' ? 'min="0"' : ''}>
          ${diffHtml}
        </div>`;
      }).join('');

      const hasMismatch = (extracted?.warnings || []).some(w => w.code === 'plate_mismatch' || w.code === 'vin_mismatch')
        || Boolean(flds.plateOnLicense?.differs || flds.vin?.differs);
      confirmWrap.hidden = !hasMismatch;
    }

    renderFieldsGrid(null);

    body.querySelector('#sbRegPreviewBtn').onclick = () => {
      if (localPreviewUrl) {
        const prevDlg = createDialog('sbNextLocalPdfPrev', 'Προεπισκόπηση PDF άδειας', '');
        prevDlg.querySelector('[data-dlg-body]').innerHTML = `<iframe class="sb-pdf-frame" title="Άδεια κυκλοφορίας" src="${esc(localPreviewUrl)}"></iframe>`;
        prevDlg.showModal();
        return;
      }
      if (savedDocId) {
        openPdfPreviewDialog(`/api/fleet-web/v1/folder/documents/${encodeURIComponent(savedDocId)}/view`, 'Άδεια κυκλοφορίας');
      }
    };

    async function runExtractionForStoredDoc(ocrText = '') {
      if (!savedDocId) return;
      const st = body.querySelector('#sbRegStatus');
      st.hidden = false;
      st.className = 'sb-banner-info';
      st.textContent = 'Ανάγνωση άδειας κυκλοφορίας…';
      try {
        const ext = await api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/registration/extract`, {
          method: 'POST',
          body: { documentId: savedDocId, ocrText }
        });
        st.hidden = true;
        renderFieldsGrid(ext);
      } catch (err) {
        st.className = 'sb-banner-warn';
        st.textContent = `Η ανάγνωση απέτυχε (${err.message}). Το PDF παραμένει ασφαλές.`;
      }
    }

    body.querySelector('#sbRegReExtractBtn')?.addEventListener('click', () => runExtractionForStoredDoc(''));
    body.querySelector('#sbRegParseTextBtn')?.addEventListener('click', () => {
      const txt = body.querySelector('#sbRegManualOcrText').value.trim();
      if (!txt) return;
      if (savedDocId) {
        runExtractionForStoredDoc(txt);
      } else {
        toast('Ανέβασε πρώτα το PDF ή αποθήκευσε τα πεδία.');
      }
    });

    body.querySelector('#sbRegFile').addEventListener('change', async e => {
      const f = e.target.files?.[0];
      if (!f) return;
      if (localPreviewUrl) URL.revokeObjectURL(localPreviewUrl);
      localPreviewUrl = URL.createObjectURL(f);
      body.querySelector('#sbRegPreviewBtn').hidden = false;
      const st = body.querySelector('#sbRegStatus');
      st.hidden = false;
      st.className = 'sb-banner-info';
      st.textContent = 'Ασφαλής αποθήκευση πρωτότυπου PDF και ανάγνωση…';
      try {
        // Step 1: Persist original PDF first (separate from extraction!)
        const upFd = new FormData();
        upFd.append('operationId', makeOpId('reg-pdf'));
        upFd.append('machineId', bikeId);
        upFd.append('category', 'registration');
        upFd.append('title', 'Άδεια κυκλοφορίας');
        upFd.append('file', f);
        const upRes = await api('/api/fleet-web/v1/folder/documents', { method: 'POST', body: upFd });
        savedDocId = upRes.document?.id || savedDocId;

        // Step 2: Extract fields from uploaded PDF
        const extFd = new FormData();
        extFd.append('file', f);
        const ext = await api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/registration/extract`, {
          method: 'POST',
          body: extFd
        });
        st.hidden = true;
        renderFieldsGrid(ext);
      } catch (err) {
        st.className = 'sb-banner-warn';
        st.textContent = `Σφάλμα κατά την αποθήκευση/ανάγνωση: ${err.message}`;
      }
    });

    body.querySelector('#sbRegReviewForm').onsubmit = async e => {
      e.preventDefault();
      const errEl = body.querySelector('#sbRegErr');
      const saveBtn = body.querySelector('#sbRegSaveBtn');
      errEl.textContent = '';

      const payload = {
        operationId: makeOpId('reg-prof'),
        expectedRevision: profile?.revision ?? 0,
        registrationDocumentId: savedDocId,
        fromRegistrationReview: Boolean(savedDocId),
        extractionStatus: currentExtraction ? (currentExtraction.isImageOnly ? 'needs_ocr' : 'extracted_edited') : 'manual',
        syncToMachineCard: body.querySelector('#sbRegSyncMachine').checked,
        confirmPlateChange: body.querySelector('#sbRegConfirmIdentity').checked,
        confirmVinChange: body.querySelector('#sbRegConfirmIdentity').checked
      };
      body.querySelectorAll('[data-reg-field]').forEach(inp => {
        const key = inp.dataset.regField;
        const val = inp.value.trim();
        if (key === 'displacementCc' || key === 'seats') {
          if (val !== '') payload[key] = Number(val);
        } else if (val !== '') {
          payload[key] = val;
        }
      });

      saveBtn.disabled = true;
      try {
        await api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/profile`, { method: 'POST', body: payload });
        dlg.close();
        toast('Τα στοιχεία άδειας κυκλοφορίας αποθηκεύτηκαν.');
        await root.FleetSlateData?.syncNow?.(true);
        renderBikeFolderView(bikeId);
      } catch (err) {
        if (err.code === 'plate_change_confirmation_required' || err.code === 'vin_change_confirmation_required') {
          body.querySelector('#sbRegMismatchConfirmWrap').hidden = false;
        }
        errEl.textContent = err.message;
      } finally {
        saveBtn.disabled = false;
      }
    };
  }

  // --- Central Digital Folder Completeness View ---
  async function renderFolderHubView() {
    const view = doc.getElementById('sbFolderHubView');
    if (!view) return;
    showCustomView('sbFolderHubView');
    view.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση ψηφιακού φακέλου στόλου…</p>';
    try {
      const data = await api(`/api/fleet-web/v1/folder/completeness?filter=${encodeURIComponent(folderHubState.filter)}`);
      const s = data.summary;
      const pct = (num, den) => den > 0 ? Math.round((num / den) * 100) : 100;
      const regPct = pct(s.registration.completeCount, s.registration.totalCount);
      const insPct = pct(s.insurance.completeCount, s.insurance.totalCount);
      const kteoPct = pct(s.kteo.requiredCompleteCount, s.kteo.requiredCount);

      const badgeCell = (status, extraNote = '') => {
        if (status === 'complete') return { cls: 'ok', sym: '✓', label: 'Καταχωρισμένο' + extraNote };
        if (status === 'not_required') return { cls: 'not_required', sym: '—', label: 'Δεν απαιτείται' };
        if (status === 'unknown') return { cls: 'unknown', sym: '?', label: 'Άγνωστο' };
        return { cls: 'missing', sym: '!', label: 'Λείπει' };
      };

      const rowsHtml = (data.machines || []).map(m => {
        const rB = badgeCell(m.registration.status);
        const iB = badgeCell(m.insurance.status, m.insurance.expiredOnlyPdf ? ' (ληγμένο)' : '');
        const kB = badgeCell(m.kteo.status);
        return `<tr>
          <td><strong>${esc(m.machineName)}</strong></td>
          <td><button type="button" class="sb-cell-btn ${rB.cls}" data-sb-deep="${esc(m.registration.deepLink)}" aria-label="${esc(m.machineName)} Άδεια: ${esc(rB.label)}"><span aria-hidden="true">${rB.sym}</span><span>${esc(rB.label)}</span></button></td>
          <td><button type="button" class="sb-cell-btn ${iB.cls}" data-sb-deep="${esc(m.insurance.deepLink)}" aria-label="${esc(m.machineName)} Ασφάλεια: ${esc(iB.label)}"><span aria-hidden="true">${iB.sym}</span><span>${esc(iB.label)}</span></button></td>
          <td><button type="button" class="sb-cell-btn ${kB.cls}" data-sb-deep="${esc(m.kteo.deepLink)}" aria-label="${esc(m.machineName)} ΚΤΕΟ: ${esc(kB.label)}"><span aria-hidden="true">${kB.sym}</span><span>${esc(kB.label)}</span></button></td>
        </tr>`;
      }).join('');

      view.innerHTML = `
        <div class="sb-next-head">
          <div class="sb-next-head-copy">
            <h2>Ψηφιακός φάκελος στόλου</h2>
            <p>Έλεγχος πληρότητας πραγματικών PDF (διακριτός από την τρέχουσα ισχύ κάλυψης).</p>
          </div>
          ${folderHubState.filter !== 'all' ? '<button type="button" class="secondary-button" id="sbFolderAllBtn">Εμφάνιση όλων</button>' : ''}
        </div>
        <div class="sb-progress-grid">
          <article class="sb-next-card">
            <div class="sb-next-card-head"><h3>Άδειες κυκλοφορίας</h3><strong>${s.registration.completeCount}/${s.registration.totalCount}</strong></div>
            <div class="sb-progress-track"><div class="sb-progress-fill${s.registration.missingCount === 0 ? ' is-complete' : ''}" style="width:${regPct}%"></div></div>
            <div class="sb-kv-row"><span>Εκκρεμούν ${s.registration.missingCount}</span><button type="button" class="secondary-button" data-sb-fhub-filter="registration_missing">Προβολή ›</button></div>
          </article>
          <article class="sb-next-card">
            <div class="sb-next-card-head"><h3>Ασφαλιστήρια PDF</h3><strong>${s.insurance.completeCount}/${s.insurance.totalCount}</strong></div>
            <div class="sb-progress-track"><div class="sb-progress-fill${s.insurance.missingCount === 0 ? ' is-complete' : ''}" style="width:${insPct}%"></div></div>
            <div class="sb-kv-row"><span>Εκκρεμούν ${s.insurance.missingCount} · Ενεργή κάλυψη: ${s.insurance.activeCoverageCount}</span><button type="button" class="secondary-button" data-sb-fhub-filter="insurance_missing">Προβολή ›</button></div>
            ${s.insurance.expiredOnlyPdfCount > 0 ? `<small style="color:var(--sb-repair-ink);">${s.insurance.expiredOnlyPdfCount} μηχανές έχουν μόνο παλαιό/ληγμένο PDF · <a href="#/obligations" style="color:var(--sb-major-ink);font-weight:600;text-decoration:underline;">Δες Υποχρεώσεις</a></small>` : ''}
          </article>
          <article class="sb-next-card">
            <div class="sb-next-card-head"><h3>ΚΤΕΟ PDF</h3><strong>${s.kteo.requiredCount === 0 ? 'Δεν απαιτείται' : `${s.kteo.requiredCompleteCount}/${s.kteo.requiredCount}`}</strong></div>
            <div class="sb-progress-track"><div class="sb-progress-fill${s.kteo.missingCount === 0 && s.kteo.requiredCount > 0 ? ' is-complete' : ''}" style="width:${s.kteo.requiredCount ? kteoPct : 0}%"></div></div>
            <div class="sb-kv-row"><span>Εκκρεμούν ${s.kteo.missingCount} · Άγνωστα: ${s.kteo.unknownRequirementCount}</span><button type="button" class="secondary-button" data-sb-fhub-filter="kteo_missing">Προβολή ›</button></div>
          </article>
        </div>
        <article class="sb-next-card">
          <div class="sb-next-card-head">
            <h3>Πληρότητα ανά μηχανάκι</h3>
            <button type="button" class="secondary-button" data-sb-fhub-filter="pending">Μόνο εκκρεμότητες</button>
          </div>
          <div class="sb-table-wrap">
            <table class="sb-comp-table">
              <thead><tr><th>Πινακίδα</th><th>Άδεια</th><th>Ασφ.</th><th>ΚΤΕΟ</th></tr></thead>
              <tbody>${rowsHtml || '<tr><td colspan="4" style="color:var(--sb-muted);">Δεν βρέθηκαν μηχανές για το επιλεγμένο φίλτρο.</td></tr>'}</tbody>
            </table>
          </div>
        </article>`;

      view.querySelector('#sbFolderAllBtn')?.addEventListener('click', () => {
        folderHubState.filter = 'all';
        renderFolderHubView();
      });
      view.querySelectorAll('[data-sb-fhub-filter]').forEach(btn => {
        btn.onclick = () => {
          folderHubState.filter = folderHubState.filter === btn.dataset.sbFhubFilter ? 'all' : btn.dataset.sbFhubFilter;
          renderFolderHubView();
        };
      });
      view.querySelectorAll('[data-sb-deep]').forEach(btn => {
        btn.onclick = () => navigateDeepLink(btn.dataset.sbDeep);
      });
    } catch (err) {
      view.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  // --- Central Obligations & Admin Push View ---
  async function renderObligationsView() {
    const view = doc.getElementById('sbObligationsView');
    if (!view) return;
    showCustomView('sbObligationsView');
    view.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση υποχρεώσεων στόλου…</p>';
    try {
      const qs = new URLSearchParams();
      if (obState.bucket) qs.set('bucket', obState.bucket);
      if (obState.domain) qs.set('domain', obState.domain);
      if (obState.machineId) qs.set('machineId', obState.machineId);

      const [obRes, notifRes, pushCfg] = await Promise.all([
        api('/api/fleet-web/v1/obligations' + (qs.toString() ? '?' + qs.toString() : '')),
        api('/api/fleet-web/v1/notifications?limit=25'),
        api('/api/fleet-web/v1/notifications/push-config')
      ]);

      const c = obRes.counters;
      const dueWithin30 = c.due7d + c.due30d;
      const machines = root.FleetSlateData?.getBikes?.() || [];

      const rowsHtml = (obRes.obligations || []).map(o => {
        const badgeCls = o.bucket === 'overdue' || o.bucket === 'gaps' ? 'overdue'
          : o.bucket === 'due_7d' ? 'overdue'
          : o.bucket === 'due_30d' ? 'soon' : 'unknown';
        const timeText = o.daysOverdue !== null
          ? `Έληξε πριν ${o.daysOverdue} ημέρες`
          : (o.daysRemaining !== null ? `Απομένουν ${o.daysRemaining} ημέρες` : o.details);
        return `<button type="button" class="sb-next-row-btn" data-sb-deep="${esc(o.deepLink)}">
          <span style="display:grid;gap:2px;">
            <strong>${esc(o.title)}</strong>
            <small style="color:var(--sb-muted);">${o.domain === 'insurance' ? 'Ασφάλεια' : 'ΚΤΕΟ'} · ${esc(timeText)}</small>
          </span>
          <span class="sb-status-pill ${badgeCls}">${o.bucket === 'overdue' ? 'Εκπρόθεσμο' : o.bucket === 'gaps' ? 'Κενό' : o.bucket === 'unknown' ? 'Έλεγχος' : fmtDate(o.dueDate)}</span>
        </button>`;
      }).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχουν υποχρεώσεις για τα επιλεγμένα φίλτρα.</p>';

      const pushSupported = 'Notification' in root && 'serviceWorker' in navigator && 'PushManager' in root;
      const perm = pushSupported ? Notification.permission : 'unsupported';
      const permMsg = !pushSupported
        ? 'Ο browser/συσκευή δεν υποστηρίζει Web Push.'
        : perm === 'denied'
          ? 'Η άδεια ειδοποιήσεων έχει απορριφθεί στις ρυθμίσεις του browser.'
          : (pushCfg.subscriptions?.some(s => s.active)
            ? 'Ενεργές ειδοποιήσεις διαχειριστή σε αυτή/συνδεδεμένη συσκευή.'
            : 'Ειδοποιήσεις ανενεργές (30, 15, 7, 1 ημ. πριν & ημερήσια μετά τη λήξη).');

      const notifsHtml = (notifRes.notifications || []).slice(0, 10).map(n => `
        <div class="sb-compact-item">
          <div class="sb-compact-item-copy">
            <strong>${esc(n.title)}</strong>
            <small>${fmtDate(n.triggerDate)} · Κατάσταση: ${esc(n.status)}</small>
          </div>
          ${['pending', 'sent', 'delivery_unavailable', 'delivery_failed'].includes(n.status) && canWrite
            ? `<button type="button" class="secondary-button" data-sb-ack-notif="${esc(n.id)}">Επιβεβαίωση</button>`
            : ''}
        </div>`).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν έχουν παραχθεί ειδοποιήσεις ακόμη.</p>';

      view.innerHTML = `
        <div class="sb-next-head">
          <div class="sb-next-head-copy">
            <h2>Υποχρεώσεις στόλου</h2>
            <p>Ασφάλειες &amp; ΚΤΕΟ · Ζώνη ώρας Europe/Athens · Ανεξάρτητα από Android Server.</p>
          </div>
          ${canWrite ? '<button type="button" class="secondary-button" id="sbObEvalBtn">Έλεγχος τώρα</button>' : ''}
        </div>
        <div class="sb-ob-chips">
          <button type="button" class="sb-ob-chip${obState.bucket === '' ? ' active' : ''}" data-sb-ob-bucket="">Όλα (${c.total})</button>
          <button type="button" class="sb-ob-chip is-critical${obState.bucket === 'overdue' ? ' active' : ''}" data-sb-ob-bucket="overdue">Εκπρόθεσμα ${c.overdue}</button>
          <button type="button" class="sb-ob-chip${obState.bucket === 'due_7d' ? ' active' : ''}" data-sb-ob-bucket="due_7d">Εντός 7 ημ. ${c.due7d}</button>
          <button type="button" class="sb-ob-chip${obState.bucket === 'due_30d' ? ' active' : ''}" data-sb-ob-bucket="due_30d">Εντός 30 ημ. ${dueWithin30}</button>
          <button type="button" class="sb-ob-chip is-critical${obState.bucket === 'gaps' ? ' active' : ''}" data-sb-ob-bucket="gaps">Κενά κάλυψης ${c.gaps}</button>
          <button type="button" class="sb-ob-chip${obState.bucket === 'unknown' ? ' active' : ''}" data-sb-ob-bucket="unknown">Προς έλεγχο ${c.unknown}</button>
        </div>
        <small style="color:var(--sb-muted);">Οι ειδοποιήσεις εντός 7 ημερών είναι υποσύνολο των 30 ημερών. Άγνωστες προθεσμίες παραμένουν διακριτές προς έλεγχο.</small>
        <div class="sb-fin-controls">
          <label class="sb-field"><span>Είδος</span>
            <select id="sbObDomainSel">
              <option value="">Όλα</option>
              <option value="insurance" ${obState.domain === 'insurance' ? 'selected' : ''}>Ασφάλεια</option>
              <option value="kteo" ${obState.domain === 'kteo' ? 'selected' : ''}>ΚΤΕΟ</option>
            </select>
          </label>
          <label class="sb-field"><span>Μηχανάκι</span>
            <select id="sbObMachineSel">
              <option value="">Όλες οι μηχανές</option>
              ${machines.map(m => `<option value="${esc(m.id)}" ${obState.machineId === m.id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
            </select>
          </label>
        </div>
        <section class="sb-next-card">
          <div class="sb-compact-list">${rowsHtml}</div>
        </section>
        <section class="sb-next-card">
          <div class="sb-next-card-head">
            <h3>Ειδοποιήσεις διαχειριστή (Δωρεάν Web Push)</h3>
            <span class="sb-status-pill ${perm === 'denied' ? 'overdue' : (pushCfg.subscriptions?.some(s => s.active) ? 'ok' : 'neutral')}">${perm === 'denied' ? 'Άδεια απορρίφθηκε' : (pushCfg.subscriptions?.some(s => s.active) ? 'Ενεργό' : 'Ανενεργό')}</span>
          </div>
          <p class="sb-hero-sub">${esc(permMsg)}</p>
          ${canWrite && pushSupported && pushCfg.webPushEnabled && perm !== 'denied' ? `
            <div style="display:flex;gap:8px;flex-wrap:wrap;">
              <button type="button" class="primary-button" id="sbPushEnableBtn">Ενεργοποίηση ειδοποιήσεων</button>
              ${pushCfg.subscriptions?.some(s => s.active) ? '<button type="button" class="ghost-button" id="sbPushDisableBtn">Απενεργοποίηση</button>' : ''}
            </div>` : ''}
          <hr class="sb-divider">
          <div class="sb-compact-list">${notifsHtml}</div>
        </section>`;

      view.querySelectorAll('[data-sb-ob-bucket]').forEach(btn => {
        btn.onclick = () => { obState.bucket = btn.dataset.sbObBucket; renderObligationsView(); };
      });
      view.querySelector('#sbObDomainSel')?.addEventListener('change', e => { obState.domain = e.target.value; renderObligationsView(); });
      view.querySelector('#sbObMachineSel')?.addEventListener('change', e => { obState.machineId = e.target.value; renderObligationsView(); });
      view.querySelectorAll('[data-sb-deep]').forEach(btn => {
        btn.onclick = () => navigateDeepLink(btn.dataset.sbDeep);
      });
      view.querySelector('#sbObEvalBtn')?.addEventListener('click', async () => {
        await api('/api/fleet-web/v1/notifications/evaluate', { method: 'POST', body: {} });
        toast('Ο έλεγχος υποχρεώσεων ενημερώθηκε.');
        renderObligationsView();
      });
      view.querySelectorAll('[data-sb-ack-notif]').forEach(btn => {
        btn.onclick = async () => {
          await api(`/api/fleet-web/v1/notifications/${encodeURIComponent(btn.dataset.sbAckNotif)}/acknowledge`, { method: 'POST', body: {} });
          renderObligationsView();
        };
      });
      view.querySelector('#sbPushEnableBtn')?.addEventListener('click', () => enableAdminWebPush(pushCfg));
      view.querySelector('#sbPushDisableBtn')?.addEventListener('click', async () => {
        for (const sub of (pushCfg.subscriptions || []).filter(s => s.active)) {
          await api(`/api/fleet-web/v1/notifications/push-subscriptions/${encodeURIComponent(sub.id)}`, { method: 'DELETE' });
        }
        toast('Οι ειδοποιήσεις Web Push απενεργοποιήθηκαν.');
        renderObligationsView();
      });
    } catch (err) {
      view.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  async function enableAdminWebPush(pushCfg) {
    try {
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') {
        toast('Δεν δόθηκε άδεια ειδοποιήσεων.');
        return renderObligationsView();
      }
      const reg = await navigator.serviceWorker.register('/fleet-ui/sw.js', { scope: '/fleet-ui/' });
      await navigator.serviceWorker.ready;
      let sub = await reg.pushManager.getSubscription();
      if (!sub) {
        if (!pushCfg?.vapidPublicKey) throw new Error('Λείπει το VAPID public key.');
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(pushCfg.vapidPublicKey)
        });
      }
      const json = sub.toJSON();
      await api('/api/fleet-web/v1/notifications/push-subscriptions', {
        method: 'POST',
        body: { endpoint: json.endpoint, keys: json.keys, userAgent: navigator.userAgent }
      });
      toast('Οι ειδοποιήσεις διαχειριστή ενεργοποιήθηκαν.');
      renderObligationsView();
    } catch (err) {
      toast(err.message || 'Δεν ολοκληρώθηκε η εγγραφή ειδοποιήσεων.');
      renderObligationsView();
    }
  }

  // --- Financials Controls & Helpers (#155 / #156) ---
  function finPeriodControlsHtml(idPrefix) {
    return `
      <div class="sb-fin-controls">
        <label class="sb-field"><span>Περίοδος</span>
          <select id="${idPrefix}Period">
            <option value="month" ${finState.period === 'month' ? 'selected' : ''}>Τρέχων μήνας</option>
            <option value="prev_month" ${finState.period === 'prev_month' ? 'selected' : ''}>Προηγούμενος μήνας</option>
            <option value="year" ${finState.period === 'year' ? 'selected' : ''}>Τρέχον έτος</option>
            <option value="6m" ${finState.period === '6m' ? 'selected' : ''}>Τελευταίοι 6 μήνες</option>
            <option value="all" ${finState.period === 'all' ? 'selected' : ''}>Συνολικά (ιστορικό)</option>
            <option value="custom" ${finState.period === 'custom' ? 'selected' : ''}>Προσαρμοσμένες</option>
          </select>
        </label>
        <label class="sb-field" id="${idPrefix}FromWrap" ${finState.period === 'custom' ? '' : 'hidden'}><span>Από</span><input type="date" id="${idPrefix}From" value="${esc(finState.from)}"></label>
        <label class="sb-field" id="${idPrefix}ToWrap" ${finState.period === 'custom' ? '' : 'hidden'}><span>Έως</span><input type="date" id="${idPrefix}To" value="${esc(finState.to)}"></label>
        <div class="sb-seg-tabs sb-seg-tabs-sm" role="group" aria-label="Βάση ποσών">
          <button type="button" class="sb-seg-tab${finState.basis === 'gross' ? ' active' : ''}" data-sb-fin-basis="gross" aria-pressed="${finState.basis === 'gross'}">Μικτά</button>
          <button type="button" class="sb-seg-tab${finState.basis === 'net' ? ' active' : ''}" data-sb-fin-basis="net" aria-pressed="${finState.basis === 'net'}">Καθαρά</button>
        </div>
      </div>`;
  }

  function bindFinPeriodControls(container, idPrefix, onReload) {
    const pSel = container.querySelector(`#${idPrefix}Period`);
    const fWrap = container.querySelector(`#${idPrefix}FromWrap`);
    const tWrap = container.querySelector(`#${idPrefix}ToWrap`);
    const fInp = container.querySelector(`#${idPrefix}From`);
    const tInp = container.querySelector(`#${idPrefix}To`);
    pSel?.addEventListener('change', () => {
      finState.period = pSel.value;
      const isCust = finState.period === 'custom';
      if (fWrap) fWrap.hidden = !isCust;
      if (tWrap) tWrap.hidden = !isCust;
      if (!isCust || (finState.from && finState.to)) onReload();
    });
    const checkCustom = () => {
      finState.from = fInp?.value || '';
      finState.to = tInp?.value || '';
      if (finState.period === 'custom' && finState.from && finState.to && finState.from <= finState.to) onReload();
    };
    fInp?.addEventListener('change', checkCustom);
    tInp?.addEventListener('change', checkCustom);
    container.querySelectorAll('[data-sb-fin-basis]').forEach(btn => {
      btn.onclick = () => {
        finState.basis = btn.dataset.sbFinBasis;
        onReload();
      };
    });
  }

  function finQueryString(extra = {}) {
    const qs = new URLSearchParams();
    qs.set('period', finState.period);
    if (finState.period === 'custom' && finState.from && finState.to) {
      qs.set('from', finState.from);
      qs.set('to', finState.to);
    }
    qs.set('basis', finState.basis);
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== '') qs.set(k, v);
    }
    return qs.toString();
  }

  // --- Per-Bike Financials Tab ---
  async function renderBikeFinancialsPanel(bikeId) {
    const panel = doc.getElementById('sbBikeFinancials');
    if (!panel || !bikeId) return;
    panel.innerHTML = '<p style="color:var(--sb-muted);">Υπολογισμός οικονομικής καρτέλας…</p>';
    try {
      const data = await api(`/api/fleet-web/v1/financials/machine/${encodeURIComponent(bikeId)}?${finQueryString()}`);
      const t = data.totals;
      const d = data.distance;
      const m = data.metrics;
      const p = data.purchase;

      const coverageNotes = [];
      if (data.coverage.unknownCostCount > 0) {
        coverageNotes.push(`Υπάρχουν ${data.coverage.unknownCostCount} εγγραφές με άγνωστο ποσό για τη βάση «${data.basis === 'net' ? 'Καθαρά' : 'Μικτά'}» (δεν προσμετρώνται ως 0 €).`);
      }
      if (data.coverage.hasUnallocatedSharedInvoice) {
        coverageNotes.push('Υπάρχει κοινό τιμολόγιο σε πολλαπλές μηχανές που δεν επιμερίστηκε αυθαίρετα.');
      }

      const expensesHtml = (data.expenses || []).slice(0, 20).map(exp => `
        <button type="button" class="sb-next-row-btn" data-sb-deep="${esc(exp.deepLink)}">
          <span style="display:grid;gap:2px;">
            <strong>${esc(exp.title)}</strong>
            <small style="color:var(--sb-muted);">${exp.expenseDate ? fmtDate(exp.expenseDate) : 'Άγνωστη ημ.'}${exp.subtitle ? ' · ' + esc(exp.subtitle) : ''}</small>
          </span>
          <span style="display:inline-flex;align-items:center;gap:6px;font-weight:700;">${exp.costKnown ? fmtEuro(exp.costCents) : 'Άγνωστο'} ${ICONS.chevron}</span>
        </button>`).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχουν καταγεγραμμένες δαπάνες σε αυτή την περίοδο.</p>';

      panel.innerHTML = `
        <div class="sb-next-view">
          ${finPeriodControlsHtml('sbBf')}
          <small style="color:var(--sb-muted);">Περίοδος: <strong>${esc(data.period.label)}</strong> · Βάση: <strong>${data.basis === 'net' ? 'Καθαρά ποσά' : 'Μικτά ποσά'}</strong></small>
          ${coverageNotes.length ? `<div class="sb-banner-warn">${coverageNotes.map(esc).join('<br>')}</div>` : ''}
          <article class="sb-next-card">
            <span style="font-size:0.86rem;color:var(--sb-muted);">Συνολικό καταγεγραμμένο λειτουργικό κόστος</span>
            <div class="sb-fin-hero-amount">${fmtEuro(t.operatingTotalCents)}</div>
          </article>
          <div class="sb-fin-kpi-grid">
            <div class="sb-fin-kpi"><span>Service / ανταλλακτικά</span><strong>${fmtEuro(t.serviceCents)}</strong></div>
            <div class="sb-fin-kpi"><span>Ασφάλεια</span><strong>${fmtEuro(t.insuranceCents)}</strong></div>
            <div class="sb-fin-kpi"><span>ΚΤΕΟ</span><strong>${fmtEuro(t.kteoCents)}</strong></div>
            <div class="sb-fin-kpi"><span>Διανυθέντα χλμ.</span><strong>${d.distanceKm !== null ? fmtKm(d.distanceKm) : 'Μη διαθέσιμο'}</strong></div>
          </div>
          <article class="sb-next-card">
            <div class="sb-kv-list">
              <div class="sb-kv-row"><span>Λειτουργικό κόστος / 1.000 χλμ.</span><strong>${m.operatingPer1000KmCents !== null ? fmtEuro(m.operatingPer1000KmCents) : 'Μη διαθέσιμο'}</strong></div>
              <div class="sb-kv-row"><span>Συντήρηση / 1.000 χλμ.</span><strong>${m.maintenancePer1000KmCents !== null ? fmtEuro(m.maintenancePer1000KmCents) : 'Μη διαθέσιμο'}</strong></div>
              ${m.operatingPerKmCents !== null ? `<div class="sb-kv-row"><span>Κόστος / χλμ.</span><strong>${fmtEuro(m.operatingPerKmCents)}</strong></div>` : ''}
            </div>
            ${d.reason ? `<small style="color:var(--sb-repair-ink);">${esc(d.reason)}</small>` : ''}
          </article>
          <article class="sb-next-card">
            <div class="sb-next-card-head">
              <h3>Κόστος αγοράς (χωριστά)</h3>
              ${canWrite ? '<button type="button" class="secondary-button" id="sbBfPurchaseBtn">Επεξεργασία</button>' : ''}
            </div>
            <div class="sb-kv-list">
              <div class="sb-kv-row"><span>Κόστος αγοράς</span><strong>${p.costCents !== null ? fmtEuro(p.costCents) : 'Δεν καταχωρίστηκε'}</strong></div>
              ${p.date ? `<div class="sb-kv-row"><span>Ημερομηνία αγοράς</span><strong>${fmtDate(p.date)}</strong></div>` : ''}
              ${p.totalInvestedCents !== null ? `<div class="sb-kv-row"><span>Συνολικά επενδεδυμένα (αγορά + λειτουργικά)</span><strong>${fmtEuro(p.totalInvestedCents)}</strong></div>` : ''}
              ${p.averageMonthlyOperatingCents !== null ? `<div class="sb-kv-row"><span>Μέσο μηνιαίο λειτουργικό (${p.coveredMonths} μήνες)</span><strong>${fmtEuro(p.averageMonthlyOperatingCents)}</strong></div>` : ''}
            </div>
            <small style="color:var(--sb-muted);">Το κόστος αγοράς δεν συμμετέχει στο λειτουργικό κόστος ή στο €/1.000 χλμ.</small>
          </article>
          <article class="sb-next-card">
            <div class="sb-next-card-head"><h3>Τελευταίες δαπάνες</h3></div>
            <div class="sb-compact-list">${expensesHtml}</div>
          </article>
        </div>`;

      bindFinPeriodControls(panel, 'sbBf', () => renderBikeFinancialsPanel(bikeId));
      panel.querySelector('#sbBfPurchaseBtn')?.addEventListener('click', () => openPurchaseModal(bikeId, p));
      panel.querySelectorAll('[data-sb-deep]').forEach(btn => {
        btn.onclick = () => navigateDeepLink(btn.dataset.sbDeep);
      });
    } catch (err) {
      panel.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  function openPurchaseModal(bikeId, purchase) {
    const dlg = createDialog('sbNextPurchaseModal', 'Κόστος αγοράς (χωριστά)', 'Δεν επηρεάζει το λειτουργικό κόστος ή τα €/1.000 χλμ.');
    const body = dlg.querySelector('[data-dlg-body]');
    const initCost = purchase?.costCents !== null && purchase?.costCents !== undefined ? (purchase.costCents / 100).toFixed(2) : '';
    body.innerHTML = `
      <form id="sbPurchaseForm" class="sb-modal-form">
        <label class="sb-field"><span>Κόστος αγοράς (€)</span><input type="text" id="sbPuCost" inputmode="decimal" value="${esc(initCost)}" placeholder="π.χ. 2150,00"></label>
        <label class="sb-field"><span>Ημερομηνία αγοράς</span><input type="date" id="sbPuDate" value="${esc(purchase?.date || '')}"></label>
        <label class="sb-field"><span>Σημειώσεις</span><input type="text" id="sbPuNotes" value="${esc(purchase?.notes || '')}" maxlength="400"></label>
        <p id="sbPuErr" class="sb-form-status sb-error-text" role="alert"></p>
        <div class="sb-modal-actions">
          <button type="submit" class="primary-button">Αποθήκευση</button>
          <button type="button" class="ghost-button" id="sbPuCancel">Άκυρο</button>
        </div>
      </form>`;
    dlg.showModal();
    body.querySelector('#sbPuCancel').onclick = () => dlg.close();
    body.querySelector('#sbPurchaseForm').onsubmit = async e => {
      e.preventDefault();
      const errEl = body.querySelector('#sbPuErr');
      const costCents = parseEuroInputToCents(body.querySelector('#sbPuCost').value);
      if (Number.isNaN(costCents)) { errEl.textContent = 'Μη έγκυρο ποσό.'; return; }
      try {
        await api(`/api/fleet-web/v1/vehicles/${encodeURIComponent(bikeId)}/purchase`, {
          method: 'PUT',
          body: {
            operationId: makeOpId('purch-upd'),
            expectedRevision: purchase?.profileRevision ?? 0,
            purchaseCostCents: costCents,
            purchaseDate: body.querySelector('#sbPuDate').value,
            purchaseNotes: body.querySelector('#sbPuNotes').value.trim()
          }
        });
        dlg.close();
        toast('Το κόστος αγοράς αποθηκεύτηκε.');
        renderBikeFinancialsPanel(bikeId);
      } catch (err) {
        errEl.textContent = err.message;
      }
    };
  }

  // --- Central Fleet Financials View ---
  async function renderFleetFinancialsView() {
    const view = doc.getElementById('sbFinancialsView');
    if (!view) return;
    showCustomView('sbFinancialsView');
    view.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση οικονομικών στόλου…</p>';
    try {
      const data = await api(`/api/fleet-web/v1/financials/fleet?${finQueryString()}`);
      const t = data.totals;
      const maxCat = Math.max(t.serviceCents, t.insuranceCents, t.kteoCents, 1);
      const maxMonth = Math.max(...(data.monthlySeries || []).map(m => m.operatingCents), 1);

      const chartCols = (data.monthlySeries || []).slice(-12).map(m => {
        const h = m.operatingCents > 0 ? Math.max(8, Math.round((m.operatingCents / maxMonth) * 82)) : 0;
        const lbl = m.isCurrentMonth ? m.label + '*' : m.label;
        return `<div class="sb-chart-col" title="${esc(m.label)}: ${fmtEuro(m.operatingCents)}${m.hasIncompleteData ? ' (σε εξέλιξη / ελλιπή)' : ''}">
          <span class="sb-chart-val">${m.operatingCents > 0 ? Math.round(m.operatingCents / 100) + '€' : (m.unknownCount > 0 ? '?' : '0')}</span>
          <div class="sb-chart-col-track"><div class="sb-chart-col-fill${m.hasIncompleteData ? ' is-partial' : ''}" style="height:${h}px"></div></div>
          <span class="sb-chart-lbl">${esc(lbl)}</span>
        </div>`;
      }).join('');

      const yearlyHtml = (data.yearlySeries || []).length > 1
        ? `<article class="sb-next-card">
            <div class="sb-next-card-head"><h3>Ετήσια εξέλιξη εξόδων</h3></div>
            <div class="sb-kv-list">
              ${data.yearlySeries.map(y => `<div class="sb-kv-row"><span>Έτος ${esc(y.year)}${y.isCurrentYear ? ' (τρέχον)' : ''}</span><strong>${fmtEuro(y.operatingCents)}</strong></div>`).join('')}
            </div>
          </article>`
        : '';

      view.innerHTML = `
        <div class="sb-next-head">
          <div class="sb-next-head-copy">
            <h2>Οικονομικά στόλου</h2>
            <p>${esc(data.period.label)} · Βάση: ${data.basis === 'net' ? 'Καθαρά' : 'Μικτά'}</p>
          </div>
          <button type="button" class="primary-button" id="sbOpenCompareBtn">Σύγκριση μηχανών ${ICONS.chevron}</button>
        </div>
        ${finPeriodControlsHtml('sbFf')}
        ${data.coverage.partialCostCoverage ? `<div class="sb-banner-warn">Ελλιπής κάλυψη: ${data.coverage.unknownCostCount} εγγραφές με άγνωστο ποσό, ${data.coverage.unallocatedSharedCount} μη επιμερισμένα κοινά τιμολόγια.</div>` : ''}
        <article class="sb-next-card">
          <span style="font-size:0.86rem;color:var(--sb-muted);">Συνολικά καταγεγραμμένα λειτουργικά έξοδα</span>
          <div class="sb-fin-hero-amount">${fmtEuro(t.operatingTotalCents)}</div>
          ${data.weightedMetrics.operatingPer1000KmCents !== null
            ? `<small style="color:var(--sb-muted);">Σταθμισμένο σύνολο: <strong>${fmtEuro(data.weightedMetrics.operatingPer1000KmCents)} / 1.000 χλμ.</strong> (${data.weightedMetrics.eligibleMachineCount}/${data.weightedMetrics.totalMachineCount} μηχανές με έγκυρα χλμ.)</small>`
            : ''}
        </article>
        <article class="sb-next-card">
          <div class="sb-next-card-head"><h3>Ανάλυση εξόδων</h3></div>
          <div class="sb-bar-row">
            <div class="sb-bar-head"><span>Service / ανταλλακτικά</span><strong>${fmtEuro(t.serviceCents)}</strong></div>
            <div class="sb-bar-track"><div class="sb-bar-fill" style="width:${Math.round((t.serviceCents / maxCat) * 100)}%"></div></div>
          </div>
          <div class="sb-bar-row">
            <div class="sb-bar-head"><span>Ασφάλειες</span><strong>${fmtEuro(t.insuranceCents)}</strong></div>
            <div class="sb-bar-track"><div class="sb-bar-fill is-ins" style="width:${Math.round((t.insuranceCents / maxCat) * 100)}%"></div></div>
          </div>
          <div class="sb-bar-row">
            <div class="sb-bar-head"><span>ΚΤΕΟ</span><strong>${fmtEuro(t.kteoCents)}</strong></div>
            <div class="sb-bar-track"><div class="sb-bar-fill is-kteo" style="width:${Math.round((t.kteoCents / maxCat) * 100)}%"></div></div>
          </div>
        </article>
        <article class="sb-next-card">
          <div class="sb-next-card-head"><h3>Εξέλιξη μηνιαίων εξόδων</h3></div>
          <div class="sb-chart-bars">${chartCols || '<p style="color:var(--sb-muted);">Χωρίς μηνιαία δεδομένα.</p>'}</div>
          <small style="color:var(--sb-muted);">* Τρέχων ημιτελής μήνας ή περίοδος με άγνωστα ποσά. Δεν περιλαμβάνει κόστος αγοράς.</small>
        </article>
        ${yearlyHtml}
        ${data.purchaseSummary.totalPurchaseCents !== null ? `
          <article class="sb-next-card">
            <div class="sb-kv-row"><span>Καταγεγραμμένο κόστος αγοράς (${data.purchaseSummary.recordedCount}/${data.purchaseSummary.totalMachines} μηχανές) — χωριστά</span><strong>${fmtEuro(data.purchaseSummary.totalPurchaseCents)}</strong></div>
          </article>` : ''}`;

      bindFinPeriodControls(view, 'sbFf', () => renderFleetFinancialsView());
      view.querySelector('#sbOpenCompareBtn')?.addEventListener('click', () => renderFleetComparisonView());
    } catch (err) {
      view.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  // --- Central Fleet Comparison View (#156) ---
  async function renderFleetComparisonView() {
    const view = doc.getElementById('sbComparisonView');
    if (!view) return;
    showCustomView('sbComparisonView');
    view.innerHTML = '<p style="color:var(--sb-muted);">Φόρτωση σύγκρισης στόλου…</p>';
    try {
      const qs = finQueryString({ scope: finState.scope, sort: finState.sort, dir: finState.dir });
      const data = await api(`/api/fleet-web/v1/financials/comparison?${qs}`);

      const valOf = row => finState.sort === 'cost_per_1000km'
        ? (row.per1000KmCents ?? 0)
        : (finState.sort === 'total_cost' ? (row.costCents ?? 0) : (row.distanceKm ?? 0));
      const maxVal = Math.max(...(data.ranked || []).map(valOf), 1);

      const rankedHtml = (data.ranked || []).map(row => {
        const w = Math.max(4, Math.round((valOf(row) / maxVal) * 100));
        const rightLabel = finState.sort === 'cost_per_1000km'
          ? fmtEuro(row.per1000KmCents) + ' / 1.000 χλμ.'
          : (finState.sort === 'total_cost' ? fmtEuro(row.costCents) : fmtKm(row.distanceKm));
        return `<button type="button" class="sb-next-card" style="text-align:left;cursor:pointer;" data-sb-cmp-bike="${esc(row.machineId)}">
          <div class="sb-bar-head"><strong>${esc(row.machineName)}</strong><strong>${esc(rightLabel)}</strong></div>
          <div class="sb-bar-track"><div class="sb-bar-fill" style="width:${w}%"></div></div>
          <div class="sb-bar-head" style="font-size:0.82rem;color:var(--sb-muted);">
            <span>${fmtEuro(row.costCents)} έξοδα${row.partialCostCoverage ? ' (ελλιπή)' : ''}</span>
            <span>${row.distanceKm !== null ? fmtKm(row.distanceKm) : 'Χλμ. μη διαθέσιμα'}</span>
          </div>
        </button>`;
      }).join('') || '<p style="color:var(--sb-muted);margin:0;">Δεν υπάρχουν μηχανές με διαθέσιμο συγκρίσιμο δείκτη.</p>';

      const unavailHtml = (data.unavailable || []).length
        ? `<article class="sb-next-card">
            <div class="sb-next-card-head"><h3>Μη διαθέσιμος δείκτης / Ανεπαρκές ιστορικό</h3></div>
            <div class="sb-compact-list">
              ${data.unavailable.map(row => `
                <button type="button" class="sb-next-row-btn" data-sb-cmp-bike="${esc(row.machineId)}">
                  <span style="display:grid;gap:2px;">
                    <strong>${esc(row.machineName)}</strong>
                    <small style="color:var(--sb-muted);">${esc(row.distanceReason || 'Ανεπαρκή δεδομένα')} · Έξοδα: ${fmtEuro(row.costCents)}</small>
                  </span>
                  ${ICONS.chevron}
                </button>`).join('')}
            </div>
          </article>`
        : '';

      view.innerHTML = `
        <div class="sb-next-head">
          <div class="sb-next-head-copy">
            <h2>Σύγκριση στόλου</h2>
            <p>${esc(data.period.label)} · Σύγκριση καταγεγραμμένων εξόδων</p>
          </div>
          <button type="button" class="secondary-button" id="sbCmpBackFin">← Οικονομικά στόλου</button>
        </div>
        ${finPeriodControlsHtml('sbCmp')}
        <div class="sb-seg-tabs" role="tablist" aria-label="Μετρική σύγκρισης">
          <button type="button" class="sb-seg-tab${finState.sort === 'cost_per_1000km' ? ' active' : ''}" data-sb-cmp-sort="cost_per_1000km">€/1.000 χλμ.</button>
          <button type="button" class="sb-seg-tab${finState.sort === 'total_cost' ? ' active' : ''}" data-sb-cmp-sort="total_cost">Έξοδα</button>
          <button type="button" class="sb-seg-tab${finState.sort === 'distance_km' ? ' active' : ''}" data-sb-cmp-sort="distance_km">Χλμ.</button>
        </div>
        <div class="sb-fin-controls">
          <div class="sb-seg-tabs sb-seg-tabs-sm" role="group" aria-label="Κατηγορία εξόδων">
            <button type="button" class="sb-seg-tab${finState.scope === 'maintenance' ? ' active' : ''}" data-sb-cmp-scope="maintenance">Συντήρηση</button>
            <button type="button" class="sb-seg-tab${finState.scope === 'operating' ? ' active' : ''}" data-sb-cmp-scope="operating">Λειτουργικό κόστος</button>
          </div>
          <button type="button" class="secondary-button" id="sbCmpDirBtn">${finState.dir === 'desc' ? 'Μεγαλύτερο πρώτα ↓' : 'Μικρότερο πρώτα ↑'}</button>
        </div>
        <div class="sb-compact-list">${rankedHtml}</div>
        ${unavailHtml}`;

      bindFinPeriodControls(view, 'sbCmp', () => renderFleetComparisonView());
      view.querySelector('#sbCmpBackFin').onclick = () => renderFleetFinancialsView();
      view.querySelectorAll('[data-sb-cmp-sort]').forEach(b => {
        b.onclick = () => { finState.sort = b.dataset.sbCmpSort; renderFleetComparisonView(); };
      });
      view.querySelectorAll('[data-sb-cmp-scope]').forEach(b => {
        b.onclick = () => { finState.scope = b.dataset.sbCmpScope; renderFleetComparisonView(); };
      });
      view.querySelector('#sbCmpDirBtn').onclick = () => {
        finState.dir = finState.dir === 'desc' ? 'asc' : 'desc';
        renderFleetComparisonView();
      };
      view.querySelectorAll('[data-sb-cmp-bike]').forEach(btn => {
        btn.onclick = () => navigateToBikeTab(btn.dataset.sbCmpBike, 'financials');
      });
    } catch (err) {
      view.innerHTML = `<p class="sb-banner-danger">${esc(err.message)}</p>`;
    }
  }

  // --- Navigation & Deep-Link Router ---
  async function navigateToBikeTab(bikeId, tab, extra = {}) {
    hideAllCustomViews();
    doc.getElementById('sbServiceHub')?.classList.add('is-hidden');
    await root.FleetSlateData?.openBike?.(bikeId);
    if (tab === 'documents') {
      if (extra.subTab) docState.subTab = extra.subTab;
      root.FleetUI?.setBikeTab?.('documents', false);
      renderBikeDocumentsPanel(bikeId, extra.subTab || '');
    } else if (tab === 'financials') {
      root.FleetUI?.setBikeTab?.('financials', false);
      renderBikeFinancialsPanel(bikeId);
    } else if (tab === 'history') {
      root.FleetUI?.setBikeTab?.('history', false);
      if (extra.serviceId) {
        await root.FleetSlateData?.ensureBikeHistory?.(bikeId);
        root.FleetSlateNav?.highlightServiceCard?.(extra.serviceId);
      }
    } else {
      root.FleetUI?.setBikeTab?.(tab || 'summary', false);
    }
    root.FleetSlateNav?.setActiveRoute?.('fleet');
  }

  async function navigateDeepLink(href) {
    if (!href || currentHashBusy) return;
    currentHashBusy = true;
    try {
      const idx = href.indexOf('#');
      const hashPath = idx >= 0 ? href.slice(idx + 1) : href;
      const parts = hashPath.replace(/^\/+/, '').split('/').filter(Boolean).map(decodeURIComponent);
      if (!parts.length) return;
      if (parts[0] === 'folder') {
        root.FleetSlateNav?.setActiveRoute?.('folder');
        await renderFolderHubView();
        return;
      }
      if (parts[0] === 'obligations') {
        root.FleetSlateNav?.setActiveRoute?.('obligations');
        await renderObligationsView();
        return;
      }
      if (parts[0] === 'financials') {
        root.FleetSlateNav?.setActiveRoute?.('cost');
        await renderFleetFinancialsView();
        return;
      }
      if (parts[0] === 'comparison') {
        root.FleetSlateNav?.setActiveRoute?.('cost');
        await renderFleetComparisonView();
        return;
      }
      if (parts[0] === 'machines' && parts[1]) {
        const machineId = parts[1];
        const target = parts[2] || 'summary';
        if (['insurance', 'kteo', 'folder'].includes(target)) {
          await navigateToBikeTab(machineId, 'documents', { subTab: target });
        } else if (target === 'financials') {
          await navigateToBikeTab(machineId, 'financials');
        } else if (target === 'history') {
          await navigateToBikeTab(machineId, 'history', { serviceId: parts[3] || '' });
        } else {
          await navigateToBikeTab(machineId, target);
        }
      }
    } finally {
      currentHashBusy = false;
    }
  }

  function install() {
    ensureCentralViews();

    root.addEventListener('fleet:section', e => {
      const route = e.detail;
      if (route === 'folder') {
        e.preventDefault();
        renderFolderHubView();
      } else if (route === 'obligations') {
        e.preventDefault();
        renderObligationsView();
      } else if (route === 'cost') {
        e.preventDefault();
        renderFleetFinancialsView();
      } else if (route === 'comparison') {
        e.preventDefault();
        renderFleetComparisonView();
      } else {
        hideAllCustomViews();
      }
    });

    root.addEventListener('fleet:bike-tab-change', e => {
      const { tab, bikeId } = e.detail || {};
      const id = bikeId || root.FleetSlateData?.getActiveBikeId?.();
      if (!id) return;
      if (tab === 'documents') renderBikeDocumentsPanel(id);
      if (tab === 'financials') renderBikeFinancialsPanel(id);
    });

    root.addEventListener('fleet:bike-context', e => {
      const { bikeId, tab } = e.detail || {};
      if (!bikeId) return;
      if (tab === 'documents') renderBikeDocumentsPanel(bikeId);
      if (tab === 'financials') renderBikeFinancialsPanel(bikeId);
    });

    root.addEventListener('hashchange', () => {
      if (location.hash.startsWith('#/')) navigateDeepLink(location.hash);
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', ev => {
        if (ev.data?.type === 'fleet:navigate' && ev.data.deepLink) {
          navigateDeepLink(ev.data.deepLink);
        }
      });
    }

    root.FleetCloudAccess?.ready?.then(session => {
      csrfToken = session?.csrf || '';
      canWrite = Boolean(session?.canEdit);
      if (location.hash.startsWith('#/')) {
        navigateDeepLink(location.hash);
      }
    });
  }

  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', install, { once: true });
  else install();
})();
