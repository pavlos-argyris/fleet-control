// Presentation overrides apply only to the generated independent Cloud bundle.
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Premium Teal anchor changed: ' + anchor.slice(0, 80));
  return source.replace(anchor, () => replacement);
}

export function premiumApp(app) {
  const footer = '<div class="bike-card-footer">';
  app = replaceOnce(app, footer, [
    '<div class="pt-cycle"><span>Κύκλος συντήρησης</span>',
    '<meter min="0" max="${Math.max(1, Number(bike.intervalKm) || 0)}"',
    'value="${Math.max(0, Math.min(Number(bike.intervalKm) || 0, Number(bike.currentKm) - Number(bike.nextServiceKm) + (Number(bike.intervalKm) || 0))) || 0}"',
    'aria-label="Κύκλος συντήρησης"></meter></div>',
    footer
  ].join(' '));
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
    '  window.FleetFollowupAdapter={'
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

export function premiumPage(page, version) {
  page = replaceOnce(page, '<html lang="el">', '<html lang="el" data-fleet-ui="premium">');
  page = replaceOnce(page, 'content="#111827"', 'content="#154E55"');
  page = replaceOnce(page, '</head>', `  <link rel="stylesheet" href="./assets/v${version}/premium-teal.css">\n</head>`);
  return replaceOnce(page, '</body>', `  <script src="./assets/v${version}/premium-teal.js" defer></script>\n</body>`);
}
