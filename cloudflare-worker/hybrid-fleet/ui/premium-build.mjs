// Presentation overrides apply only to the generated independent Cloud bundle.
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Premium Teal anchor changed: ' + anchor.slice(0, 80));
  return source.replace(anchor, () => replacement);
}

export function premiumApp(app) {
  app = replaceOnce(app, '    const cards = ordered.map(function (bike) {', [
    '    const homeOrdered = ordered.slice().sort(function (a, b) {',
    '      const left = invoicePlateKey(a.name) || a.name;',
    '      const right = invoicePlateKey(b.name) || b.name;',
    '      return left.localeCompare(right, "el", { numeric: true }) || String(a.id).localeCompare(String(b.id));',
    '    });',
    '    const cards = homeOrdered.map(function (bike) {'
  ].join('\n'));
  const oldBikeCard = [
    '      const major = getMajorServicePlan(bike);',
    '      const checkText = bike.lastCheckedAt',
    '        ? "Έλεγχος " + formatDate(bike.lastCheckedAt)',
    '        : "Χωρίς πρόσφατο έλεγχο";',
    '      return `',
    '        <button class="bike-card" type="button" data-bike-id="${escapeHtml(bike.id)}" data-status="${status.key}"${mileageCheckIsStale(bike) ? \' data-mileage-check="stale"\' : \'\'} aria-label="Άνοιγμα καρτέλας ${escapeHtml(bike.name)}">',
    '          <div class="bike-card-main">',
    '            <div class="bike-avatar" aria-hidden="true">',
    '              <svg viewBox="0 0 24 24"><path d="M4 17h2l2-7h8l2 7h2M7 17a2 2 0 1 0 0 .01M17 17a2 2 0 1 0 0 .01M9 10l2-4h3l2 4"/></svg>',
    '            </div>',
    '            <div class="bike-card-title">',
    '              <div class="bike-card-title-row">',
    '                <h3>${escapeHtml(bike.name)}</h3>',
    '                ${mileageCheckIsStale(bike) ? \'<span class="mileage-check-badge" title="Χρειάζεται έλεγχος χιλιομέτρων" aria-label="Χρειάζεται έλεγχος χιλιομέτρων"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v6l4 2m5-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/></svg><span>Έλεγχος</span></span>\' : \'\'}',
    '              </div>',
    '              <p>${escapeHtml(checkText)}</p>',
    '            </div>',
    '            <svg class="bike-card-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>',
    '          </div>',
    '          <div class="bike-card-metrics">',
    '            <div class="bike-mini-metric">',
    '              <span>Χιλιόμετρα τώρα</span>',
    '              <strong>${formatKm(bike.currentKm)}</strong>',
    '            </div>',
    '            <div class="bike-mini-metric">',
    '              <span>Επόμενο σέρβις</span>',
    '              <strong>${formatKm(bike.nextServiceKm)}</strong>',
    '            </div>',
    '          </div>',
    '          <div class="bike-card-footer">',
    '            <span class="bike-status-stack">',
    '              <span class="status-pill ${status.key}">${escapeHtml(status.label)}</span>',
    '              ${majorNeedsAttention(bike) ? \'<span class="major-service-chip \' + escapeHtml(major.key) + \'">\' + escapeHtml(major.label) + \'</span>\' : \'\'}',
    '            </span>',
    '            <small>${majorNeedsAttention(bike) ? escapeHtml(major.message) : escapeHtml(status.short)}</small>',
    '          </div>',
    '        </button>',
    '      `;'
  ].join('\n');
  const newBikeCard = [
    '      const intervalKm = Math.max(1, Number(bike.intervalKm) || 0);',
    '      const progress = status.key === "overdue"',
    '        ? 100',
    '        : Math.max(0, Math.min(100, Math.round(((Number(bike.currentKm) - Number(bike.nextServiceKm) + intervalKm) / intervalKm) * 100))) || 0;',
    '      const remainingLabel = status.remainingKm < 0',
    '        ? "Εκπρόθεσμο " + formatKm(Math.abs(status.remainingKm))',
    '        : "Service σε " + formatKm(status.remainingKm);',
    '      const stateText = status.key === "ok" ? "" : escapeHtml(status.label);',
    '      return `',
    '        <button class="bike-card" type="button" data-bike-id="${escapeHtml(bike.id)}" data-status="${status.key}" data-sb-pct="${progress}" data-sb-remaining="${Number(status.remainingKm)}" data-sb-current-km="${Number(bike.currentKm) || 0}" data-sb-next-km="${Number(bike.nextServiceKm) || 0}" data-sb-interval="${Number(bike.intervalKm) || 0}"${mileageCheckIsStale(bike) ? \' data-mileage-check="stale"\' : \'\'} aria-label="Άνοιγμα καρτέλας ${escapeHtml(bike.name)} · ${escapeHtml(status.label)}">',
    '          <svg class="sb-perimeter" viewBox="0 0 170 110" preserveAspectRatio="none" aria-hidden="true">',
    '            <rect class="sb-perim-track" x="2" y="2" width="166" height="106" rx="11" vector-effect="non-scaling-stroke"/>',
    '            <rect class="sb-perim-fill" x="2" y="2" width="166" height="106" rx="11" pathLength="100" stroke-dasharray="${progress} 100" vector-effect="non-scaling-stroke"/>',
    '          </svg>',
    '          <span class="sb-tile-body">',
    '            <svg class="sb-icon sb-tile-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 17a3 3 0 1 1-6 0 3 3 0 0 1 6 0Zm16 0a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM4 17l5-8h8l3 8M9 9l2 8h4l3-6M15 5h3l1 5M6 9h4"/></svg>',
    '            <h3>${escapeHtml(bike.name)}</h3>',
    '            <span class="sb-tile-km">${formatKm(bike.currentKm)}</span>',
    '            <span class="sb-tile-remaining">${escapeHtml(remainingLabel)}</span>',
    '            ${stateText ? `<span class="sb-tile-state ${status.key}">${stateText}</span>` : \'\'}',
    '          </span>',
    '        </button>',
    '      `;'
  ].join('\n');
  app = replaceOnce(app, oldBikeCard, newBikeCard);
  app = replaceOnce(app, '        ordered.forEach((bike, index) => {', '        homeOrdered.forEach((bike, index) => {');
  app = replaceOnce(app, 'if (card) card.replaceWith(next);', [
    'if (card) {',
    '              const restoreFocus = document.activeElement === card;',
    '              card.replaceWith(next);',
    '              if (restoreFocus) next.focus({preventScroll:true});',
    '            }'
  ].join('\n'));
  app = replaceOnce(app, '            const ocr = file.ocr && file.ocr.workPerformed ? \' · \' + escapeHtml(String(file.ocr.workPerformed).slice(0, 160)) : \'\';\n', '');
  app = replaceOnce(app, " + safeName + ocr + '</button>'", " + safeName + '</button>'");
  app = replaceOnce(app, '            appointmentId:String(entry.appointmentId', [
    '            ...(cloudSession && Object.hasOwn(entry, "lifecycle") ? {',
    '              lifecycle: entry.lifecycle, workshopPhase: entry.workshopPhase, sentOn: entry.sentOn,',
    '              receivedOn: entry.receivedOn, invoiceRecordedAt: entry.invoiceRecordedAt,',
    '              requestedWork: entry.requestedWork, confirmedWork: entry.confirmedWork',
    '            } : {}),',
    '            ...(cloudSession && Array.isArray(entry.invoiceJobs) ? { invoiceJobs: entry.invoiceJobs } : {}),',
    '            appointmentId:String(entry.appointmentId'
  ].join('\n'));
  app = replaceOnce(app, '      const taskList = tasks.length',
    '      const lifecycleMarkup = isService ? window.FleetPremiumLifecycle?.(entry, escapeHtml, {\n' +
    '        bikeId: bike.id, canWrite: !shiftManaged && canWriteServiceLifecycle(bike.id)\n' +
    '      }) : "";\n' +
    '      const taskList = lifecycleMarkup || (tasks.length');
  app = replaceOnce(app, '        : "";\n      const oilBadge = isService',
    '        : "");\n      const oilBadge = isService');
  app = replaceOnce(app, 'const title = isService\n        ? (/^Αρχική/.test(entry.notes || "") ? "Αρχική ένδειξη" : "Σέρβις")\n        : "Έλεγχος χιλιομέτρων";',
    [
      'const initial = isService && /^Αρχική/.test(entry.notes || "");',
      '      const category = !isService ? "mileage" : initial ? "service"',
      '        : entry.majorService ? "major" : entry.oilChanged ? "oil"',
      '        : (Object.hasOwn(entry, "lifecycle") ? entry.confirmedWork?.map(row => row?.label) || [] : entry.tasks || [])',
      '          .some(label => typeof label === "string" && /^Επισκευή(?:$|[\\s:])/iu.test(label.normalize("NFC").trim())) ? "repair" : "service";',
      '      const title = initial ? "Αρχική ένδειξη" : ({ mileage: "Έλεγχος χιλιομέτρων", major: "Μεγάλο service",',
      '        oil: "Αλλαγή λαδιών", repair: "Επισκευές", service: "Σέρβις" })[category];'
    ].join('\n'));
  app = replaceOnce(app, 'data-history-entry="${escapeHtml(entry.id)}">', 'data-history-entry="${escapeHtml(entry.id)}" data-history-category="${category}">');
  app = replaceOnce(app, 'elements.detailHistory.innerHTML = historyEntries.map(function (entry) {',
    'const historyMarkup = historyEntries.map(function (entry) {');
  app = replaceOnce(app, '    refreshWigglyProgressRings(elements.detailHistory);', [
    '    if (window.FleetPremiumHistory) window.FleetPremiumHistory(elements.detailHistory, historyMarkup);',
    '    else elements.detailHistory.innerHTML = historyMarkup;',
    '    refreshWigglyProgressRings(elements.detailHistory);'
  ].join('\n'));
  app = replaceOnce(app, '  window.FleetFollowupAdapter={', [
    '  function canWriteServiceLifecycle(id) {',
    '    const history = bikeViews.get(bikeViewKey(id, "history")) || bikeViews.get(bikeViewKey(id, "history-preview"));',
    '    return Boolean(cloudSession && canManageHistory() && history?.canWriteServiceLifecycle === true);',
    '  }',
    '  window.FleetPremiumWriteLifecycle = async command => {',
    '    const {bikeId, entryId} = command, token = webToken;',
    '    if (activeBikeId !== bikeId || !canWriteServiceLifecycle(bikeId) || dirtyBikeIds.has(bikeId)) {',
    '      throw new Error("Η αλλαγή service δεν είναι διαθέσιμη. Ενημέρωσε πρώτα το ιστορικό.");',
    '    }',
    '    const result = await window.FleetFollowupAdapter.api("/api/admin/service-lifecycle", {method:"POST", body:command});',
    '    if (token !== webToken) return;',
    '    if (!Number.isSafeInteger(result.version) || result.entry?.id !== entryId) {',
    '      throw new Error("Ο Server δεν επέστρεψε επιβεβαίωση της αλλαγής service.");',
    '    }',
    '    minimumFleetRevision = Math.max(minimumFleetRevision, result.version);',
    '    await syncNow();',
    '    if (token === webToken) showToast("Η αλλαγή service καταχωρήθηκε.");',
    '  };',
    '  window.FleetSlateData = {',
    '    getBikes: () => bikes.slice(),',
    '    getBike: id => getBike(id),',
    '    getPreparedBike: id => { const b = getBike(id); return b && Array.isArray(b.history) ? b : preparedBike(id); },',
    '    loadBikeRecord: id => loadBikeRecord(id),',
    '    getStatus: bike => getStatus(bike),',
    '    getMajorPlan: bike => getMajorServicePlan(bike),',
    '    openBike: id => openDetail(id),',
    '    openOverview: filter => openOverviewDialog(filter),',
    '    canManage: () => canManageHistory(),',
    '    getActiveBikeId: () => activeBikeId,',
    '    openMaintenance: id => withBikeRecord(id || activeBikeId, bike => window.FleetServiceUI.maintenance(bike, async plans => { if (!canManageHistory()) throw new Error("Χρειάζεται πρόσβαση διαχείρισης."); bike.maintenancePlans = plans; bike.updatedAt = new Date().toISOString(); saveBikes(); await syncNow(); showToast("Τα όρια συντήρησης αποθηκεύτηκαν."); }))',
    '  };',
    '  window.FleetFollowupAdapter={'
  ].join('\n'));
  app = replaceOnce(app, "  const maintenanceButton=document.createElement('button');maintenanceButton.type='button';maintenanceButton.className='secondary-button';maintenanceButton.textContent='Συντήρηση ανά εργασία';",
    [
      '  const maintenanceButton = document.createElement("button");',
      '  maintenanceButton.id = "detailMaintenanceButton";',
      '  maintenanceButton.type = "button";',
      '  maintenanceButton.className = "secondary-button";',
      '  maintenanceButton.innerHTML = \'<svg class="sb-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16M8 5v4m8 1v4m-6 1v4"/></svg> Συντήρηση\';'
    ].join('\n'));
  for (const [from,to] of [
    ['current.qrProcessingStage || "Σε επεξεργασία από τον Server"','current.qrProcessingStage || "Στην ουρά του Fleet"'],
    ['progress: 5, stage: "Σε επεξεργασία από τον Server"','progress: 0, stage: "Στην ουρά του Fleet"'],
    ['Το QR στάλθηκε στον Server για δημιουργία PDF…','Το QR καταχωρήθηκε στην ουρά του Fleet.'],
    ['Το QR στάλθηκε στον Server. Η επεξεργασία συνεχίζεται στο παρασκήνιο.','Το QR καταχωρήθηκε στην ουρά. Η επεξεργασία συνεχίζεται στο παρασκήνιο.']
  ]) app = replaceOnce(app,from,to);
  app = replaceOnce(app, '    const progressModel = qrProgressModel(data);', [
    '    const queue = window.FleetPremiumQueue;',
    '    if (cloudSession && queue) {',
    '      const retry = (status === "error" || status === "cancelled" || status === "delayed") && canManageHistory()',
    '        ? \'<button type="button" class="document-retry-button" data-retry-qr="\' + escapeHtml(data.qrJobId || "legacy") + \'" data-retry-qr-entry="\' + escapeHtml(entry?.id || "") + \'"\' + (qrRetries.has(String(entry?.id)) ? " disabled" : "") + \'>Επανάληψη</button>\'',
    '        : "";',
    '      return queue.history(data, retry, escapeHtml);',
    '    }',
    '    const progressModel = qrProgressModel(data);'
  ].join('\n'));
  app = replaceOnce(app, '    elements.historyEntryDialog.showModal();', [
    '    if (cloudSession) elements.historyEntryForm.dataset.serviceFields = historyServiceFields();',
    '    elements.historyEntryDialog.showModal();',
    '  }',
    '',
    '  function historyServiceFields() {',
    '    return JSON.stringify([elements.historyEntryKm.value, elements.historyEntryDate.value, elements.historyEntryWorkshop.value,',
    '      elements.historyEntryCost.value, elements.historyEntryNotes.value, elements.historyEntryOilChanged.checked,',
    '      elements.historyEntryMajorService.checked, ...Array.from(elements.historyEntryTaskInputs, input => input.checked)]);'
  ].join('\n'));
  app = replaceOnce(app, '    const selected = isService ? Array.from(elements.historyEntryTaskInputs)', [
    '    if (cloudSession && isService && elements.historyEntryForm.dataset.serviceFields === historyServiceFields()) {',
    '      const files = selectedInvoiceFiles(elements.historyEntryInvoiceFile);',
    '      const qr = elements.historyEntryInvoiceQrValue.value;',
    '      if (files.length || qr) {',
    '        const error = invoiceSelectionError(entry, files, qr, Boolean(qr && !files.length));',
    '        elements.historyEntryError.textContent = error;',
    '        if (error) return;',
    '        try {',
    '          if (files.length) await queueServiceDocuments(bike.id, entry.id, files, qr);',
    '          else await queueExistingServiceQr(bike, entry, qr);',
    '          elements.historyEntryDialog.close();',
    '          showToast("Το τιμολόγιο μπήκε στην ουρά για το επιλεγμένο service.");',
    '          processServiceOutbox();',
    '        } catch (failure) { elements.historyEntryError.textContent = failure.message; }',
    '        return;',
    '      }',
    '    }',
    '    const selected = isService ? Array.from(elements.historyEntryTaskInputs)'
  ].join('\n'));
  app = replaceOnce(app, "'outbox',entryId,{bikeId,entryId,items,authorityGeneration:",
    "'outbox',cloudSession ? crypto.randomUUID() : entryId,{bikeId,entryId,items,authorityGeneration:");
  return app;
}

export function premiumServiceModel(model) {
  const updated = replaceOnce(model, "    const rawStatus=String(data.qrProcessingStatus||'processing');", [
    '    const cloudJob = entry.invoiceJobs?.find(job => String(job.jobId) === String(data.qrJobId));',
    "    const proven = attachment?.ocr?.reviewStatus === 'confirmed' && Boolean(attachment.ocr.confirmedAt) &&",
    "      !cloudJob?.reason && (!data.qrProcessingError || cloudJob == null);",
    "    const rawStatus=proven ? 'completed' : String(data.qrProcessingStatus||'processing');",
    '    if (proven) {',
    '      data.qrProcessingStatus = rawStatus;',
    '      data.qrProcessingError = "";',
    '    }'
  ].join('\n'));
  return replaceOnce(updated, "}else if(rawStatus==='processing'){", "}else if(rawStatus==='processing'&&!cloudJob){");
}

export function premiumFollowup(followup) {
  const actions = 'A().cloudQueue?Boolean(cloudRetryItem(r)):failed&&(r.canRestart||r.canRetry)';
  followup = replaceOnce(followup, actions,
    'A().cloudQueue?(Boolean(cloudRetryItem(r)) || (failed && r.historicalQr && r.qrUrl)):failed&&(r.canRestart||r.canRetry)');
  return replaceOnce(followup, 'if(A().cloudQueue)await submitCloudRetry([r],dialog,context);else{await A().retry(r);await load();}',
    'if(A().cloudQueue&&cloudRetryItem(r))await submitCloudRetry([r],dialog,context);else{await A().retry(r);await load();}');
}

export function premiumOperations(source) {
  source = replaceOnce(
    source,
    "panel.querySelector('[data-show-restored]').checked",
    "Boolean(panel.querySelector('[data-show-restored]')?.checked)"
  );
  source = replaceOnce(
    source,
    "panel.querySelector('[data-show-completed]').checked",
    "Boolean(panel.querySelector('[data-show-completed]')?.checked)"
  );
  source = replaceOnce(
    source,
    "  try{if(mode!=='diagnostics'){const data=await A().api('/api/snapshot');if(r!==revision||panel!==d||!valid(c))return;bikes=data.bikes||[];}setupFilters();await refresh();}catch(e){if(valid(c))error(e.message);}",
    "  setupFilters();\n  try{if(mode!=='diagnostics'){const data=await A().api('/api/snapshot');if(r!==revision||panel!==d||!valid(c))return;bikes=data.bikes||[];setupFilters();}await refresh();}catch(e){if(valid(c))error(e.message);}"
  );
  return source;
}

export function premiumPage(page, version) {
  page = replaceOnce(page, '<html lang="el">', '<html lang="el" data-fleet-ui="premium" data-fleet-theme="light">');
  page = replaceOnce(page, 'content="#111827"', 'content="#E8ECF0"');
  page = replaceOnce(page, '<h2>Διάλεξε μηχανάκι</h2>', '<h2>Επιλογή μηχανής</h2>');
  page = replaceOnce(page, 'placeholder="Αναζήτηση πινακίδας ή κωδικού"', 'placeholder="Αναζήτηση πινακίδας..."');
  page = replaceOnce(page, '<button type="button" class="secondary-button followup-launcher" data-open-operations="plans"><span><strong>Προγραμματισμένα service</strong><small>Ραντεβού συνεργείου και επιβεβαίωση όταν ολοκληρωθούν.</small></span><b aria-hidden="true">→</b></button>', '');
  page = replaceOnce(page, '</head>', `  <link rel="stylesheet" href="./assets/v${version}/premium-teal.css">\n</head>`);
  return replaceOnce(page, '</body>', `  <script src="./assets/v${version}/premium-teal.js" defer></script>\n</body>`);
}
