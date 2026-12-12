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
  return app;
}

export function premiumPage(page, version) {
  page = replaceOnce(page, '<html lang="el">', '<html lang="el" data-fleet-ui="premium">');
  page = replaceOnce(page, 'content="#111827"', 'content="#154E55"');
  page = replaceOnce(page, '</head>', `  <link rel="stylesheet" href="./assets/v${version}/premium-teal.css">\n</head>`);
  return replaceOnce(page, '</body>', `  <script src="./assets/v${version}/premium-teal.js" defer></script>\n</body>`);
}
