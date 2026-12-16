// Presentation overrides apply only to the generated independent Cloud bundle.
function replaceOnce(source, anchor, replacement) {
  if (source.split(anchor).length !== 2) throw new Error('Premium Teal anchor changed: ' + anchor.slice(0, 80));
  return source.replace(anchor, () => replacement);
}

export function premiumApp(app) {
  app = replaceOnce(app, '  let cloudSnapshotVersion = null;', [
    '  let cloudSnapshotVersion = null;',
    '  let centralSettings = window.FleetMaintenanceEngine ? window.FleetMaintenanceEngine.DEFAULT_CENTRAL_CONFIG : null;',
    '  let centralSettingsRevision = 0;',
    '  let cloudConfigVersion = null;',
    '  let invoiceSummaryState = { loaded: false, qrReviewCount: 0, unconfirmedAttachmentCount: 0, processingCount: 0, pendingCount: 0, totalPendingCount: 0, reviewCount: 0, dismissedCount: 0 };'
  ].join('\n'));

  app = replaceOnce(app, '            appointmentId:String(entry.appointmentId', [
    '            ...(cloudSession && Object.hasOwn(entry, "lifecycle") ? {',
    '              lifecycle: entry.lifecycle, workshopPhase: entry.workshopPhase, sentOn: entry.sentOn,',
    '              receivedOn: entry.receivedOn, cancelledAt: entry.cancelledAt, invoiceRecordedAt: entry.invoiceRecordedAt,',
    '              requestedWork: entry.requestedWork, confirmedWork: entry.confirmedWork,',
    '              transferredNotes: entry.transferredNotes, confirmedSentNotes: entry.confirmedSentNotes,',
    '              unconfirmedSentNotes: entry.unconfirmedSentNotes, noteDecisions: entry.noteDecisions',
    '            } : {}),',
    '            ...(cloudSession && !Object.hasOwn(entry, "lifecycle") && Array.isArray(entry.confirmedWork) ? { confirmedWork: entry.confirmedWork } : {}),',
    '            ...(cloudSession && entry.serviceLifecycle ? { serviceLifecycle: entry.serviceLifecycle } : {}),',
    '            ...(cloudSession && entry.completion ? { completion: entry.completion } : {}),',
    '            ...(cloudSession && entry.manualFields ? { manualFields: entry.manualFields } : {}),',
    '            ...(cloudSession && Array.isArray(entry.invoiceJobs) ? { invoiceJobs: entry.invoiceJobs } : {}),',
    '            ...(cloudSession && Array.isArray(entry.confirmedItems) ? { confirmedItems: entry.confirmedItems } : {}),',
    '            ...(cloudSession && entry.resolvedSupplier ? { resolvedSupplier: String(entry.resolvedSupplier) } : {}),',
    '            appointmentId:String(entry.appointmentId'
  ].join('\n'));

  app = replaceOnce(app, '      name: String(bike.name),', [
    '      ...(cloudSession && bike.maintenanceOverride ? { maintenanceOverride: bike.maintenanceOverride } : {}),',
    '      ...(cloudSession && bike.maintenanceSummary ? { maintenanceSummary: bike.maintenanceSummary } : {}),',
    '      name: String(bike.name),'
  ].join('\n'));

  app = replaceOnce(app, '      const view = config.independent ? \'&view=cards\' : \'\';\n      const since = fleetLoaded && cloudSnapshotVersion !== null && cloudSnapshotVersion >= minimumFleetRevision\n        ? \'&sinceVersion=\' + encodeURIComponent(cloudSnapshotVersion) : \'\';', [
    '      const view = config.independent ? \'&view=cards\' : \'\';',
    '      const since = fleetLoaded && cloudSnapshotVersion !== null && cloudSnapshotVersion >= minimumFleetRevision',
    '        ? \'&sinceVersion=\' + encodeURIComponent(cloudSnapshotVersion) + (cloudConfigVersion ? \'&sinceConfig=\' + encodeURIComponent(cloudConfigVersion) : \'\') : \'\';'
  ].join('\n'));

  app = replaceOnce(app, '    const revisionChanged = cloudSnapshotVersion !== payload.version;', [
    '    if (payload.centralSettings) centralSettings = payload.centralSettings;',
    '    if (Number.isSafeInteger(payload.centralSettingsRevision)) centralSettingsRevision = payload.centralSettingsRevision;',
    '    const configChanged = payload.configVersion !== undefined && cloudConfigVersion !== payload.configVersion;',
    '    const revisionChanged = cloudSnapshotVersion !== payload.version || configChanged;'
  ].join('\n'));

  app = replaceOnce(app, '    cloudSnapshotVersion = payload.version;\n    fleetLoaded = true;', [
    '    cloudSnapshotVersion = payload.version;',
    '    if (payload.configVersion !== undefined) cloudConfigVersion = payload.configVersion;',
    '    fleetLoaded = true;',
    '    window.dispatchEvent(new CustomEvent("fleet:sync-updated"));',
    '    if (cloudSession) window.FleetSlateData?.refreshInvoiceSummary?.();'
  ].join('\n'));

  app = replaceOnce(app, [
    '      hasMajorService: majorTracking.hasMajorService,',
    '      lastMajorServiceKm: majorTracking.lastMajorServiceKm,',
    '      lastMajorServiceMilestoneKm: majorTracking.lastMajorServiceMilestoneKm,',
    '      pendingMajorServiceKm: majorTracking.pendingMajorServiceKm,',
    '      nextMajorServiceKm: majorTracking.nextMajorServiceKm,',
    '      majorServiceTargetKm: majorTracking.majorServiceTargetKm'
  ].join('\n'), [
    '      hasMajorService: (cloudSession && !majorTracking.hasMajorService && bike.hasMajorService) ? true : majorTracking.hasMajorService,',
    '      lastMajorServiceKm: (cloudSession && !majorTracking.hasMajorService && bike.hasMajorService) ? (Number(bike.lastMajorServiceKm) || 0) : majorTracking.lastMajorServiceKm,',
    '      lastMajorServiceMilestoneKm: (cloudSession && !majorTracking.hasMajorService && bike.hasMajorService) ? (Number(bike.lastMajorServiceMilestoneKm) || Number(bike.lastMajorServiceKm) || 0) : majorTracking.lastMajorServiceMilestoneKm,',
    '      pendingMajorServiceKm: majorTracking.pendingMajorServiceKm,',
    '      nextMajorServiceKm: (cloudSession && !majorTracking.hasMajorService && bike.hasMajorService) ? (Number(bike.nextMajorServiceKm) || 0) : majorTracking.nextMajorServiceKm,',
    '      majorServiceTargetKm: (cloudSession && !majorTracking.hasMajorService && bike.hasMajorService) ? (Number(bike.majorServiceTargetKm) || Number(bike.nextMajorServiceKm) || 0) : majorTracking.majorServiceTargetKm'
  ].join('\n'));

  app = replaceOnce(app, '  function sortedBikes() {', [
    '  function sortedBikes() {',
    '    if (cloudSession && window.FleetMaintenanceEngine) {',
    '      return window.FleetMaintenanceEngine.sortBikes(bikes, "priority", centralSettings, null, window.FleetMaintenanceEngine.athensToday());',
    '    }'
  ].join('\n'));

  app = replaceOnce(app, '  function getStatus(bike) {', [
    '  function getStatus(bike) {',
    '    if (cloudSession && window.FleetMaintenanceEngine && bike) {',
    '      const E = window.FleetMaintenanceEngine;',
    '      const summary = Array.isArray(bike.history)',
    '        ? E.evaluateBikeSummary(bike, centralSettings, bike.maintenanceOverride, E.athensToday())',
    '        : (bike.maintenanceSummary || E.evaluateBikeSummary(bike, centralSettings, bike.maintenanceOverride, E.athensToday()));',
    '      const key = summary.statusKey;',
    '      const remKm = summary.remainingKm;',
    '      const remDays = summary.remainingDays;',
    '      const trigger = summary.primaryTriggerReason || "none";',
    '      const cat = summary.primaryCategoryName || "συντήρηση";',
    '      let short = "";',
    '      let message = "";',
    '      if (key === "unknown") {',
    '        if (summary.primaryNeedsReview) {',
    '          short = "Απαιτείται έλεγχος";',
    '          message = summary.reviewMessage || "Εντοπίστηκε ασυμφωνία ιστορικού — απαιτείται έλεγχος.";',
    '        } else {',
    '          short = "Δεν έχει καταχωριστεί";',
    '          message = "Δεν υπάρχει επιβεβαιωμένο ιστορικό για τον υπολογισμό συντήρησης.";',
    '        }',
    '      } else if ((trigger === "days" || remKm == null) && remDays != null) {',
    '        const kmNote = remKm != null && remKm > 0 ? " (υπόλοιπο " + formatKm(remKm) + ")" : "";',
    '        short = remDays < 0 ? "Πέρασε κατά " + Math.abs(remDays) + " ημ." : (remDays === 0 ? "Έληξε σήμερα" : "Απομένουν " + remDays + " ημ.");',
    '        message = remDays < 0',
    '          ? "Έχει ξεπεράσει το ημερολογιακό όριο (" + cat + ") κατά " + Math.abs(remDays) + " ημέρες" + kmNote + "."',
    '          : (remDays === 0',
    '              ? "Έφτασε στο ημερολογιακό όριο (" + cat + ")" + kmNote + "."',
    '              : "Πλησιάζει το ημερολογιακό όριο (" + cat + "): απομένουν " + remDays + " ημέρες" + kmNote + ".");',
    '      } else if (remKm != null) {',
    '        const daysNote = trigger === "both" && remDays != null',
    '          ? (remDays <= 0 ? " · έληξε και το όριο ημερών" : " · απομένουν " + remDays + " ημ.")',
    '          : "";',
    '        short = remKm < 0 ? "Πέρασε κατά " + formatKm(Math.abs(remKm)) : (remKm === 0 ? "Έφτασε στο όριο" : "Απομένουν " + formatKm(remKm));',
    '        message = remKm < 0',
    '          ? "Έχει ξεπεράσει το όριο (" + cat + ") κατά " + formatKm(Math.abs(remKm)) + daysNote + "."',
    '          : (remKm === 0',
    '              ? "Έφτασε στο όριο (" + cat + ")" + daysNote + "."',
    '              : "Απομένουν " + formatKm(remKm) + " για " + cat + daysNote + ".");',
    '      } else {',
    '        short = "Χωρίς όριο";',
    '        message = "Δεν έχει οριστεί όριο συντήρησης.";',
    '      }',
    '      return {',
    '        key, label: summary.statusLabel, remainingKm: remKm, remainingDays: remDays,',
    '        progressPct: summary.progressPct, primaryCategoryName: summary.primaryCategoryName,',
    '        triggerReason: trigger,',
    '        needsReview: Boolean(summary.needsReview),',
    '        primaryNeedsReview: Boolean(summary.primaryNeedsReview),',
    '        reviewMessage: summary.reviewMessage || "",',
    '        unknown: key === "unknown", short, message, summary',
    '      };',
    '    }'
  ].join('\n'));

  app = replaceOnce(app, '  function majorNeedsAttention(bike) {', [
    '  function majorNeedsAttention(bike) {',
    '    if (cloudSession && window.FleetMaintenanceEngine) return false;'
  ].join('\n'));

  app = replaceOnce(app, '  function mileageCheckIsStale(bike) {\n    return mileageCheckAgeDays(bike) >= MILEAGE_CHECK_STALE_DAYS;\n  }', [
    '  function mileageCheckInfo(bike) {',
    '    if (cloudSession && window.FleetMaintenanceEngine) {',
    '      return window.FleetMaintenanceEngine.evaluateMileageCheck(bike, centralSettings);',
    '    }',
    '    const stale = mileageCheckAgeDays(bike) >= MILEAGE_CHECK_STALE_DAYS;',
    '    return { stale, unknown: !bike?.lastCheckedAt, label: bike?.lastCheckedAt ? "Τελευταίος έλεγχος " + formatDate(bike.lastCheckedAt) : "Δεν έχει καταχωριστεί έλεγχος" };',
    '  }',
    '  function mileageCheckIsStale(bike) {',
    '    return mileageCheckInfo(bike).stale;',
    '  }'
  ].join('\n'));

  app = replaceOnce(app, '    const cards = ordered.map(function (bike) {', [
    '    const homeOrdered = (cloudSession && window.FleetMaintenanceEngine)',
    '      ? window.FleetMaintenanceEngine.sortBikes(ordered, centralSettings?.defaultHomeSort || "alpha", centralSettings, null, window.FleetMaintenanceEngine.athensToday())',
    '      : ordered.slice().sort(function (a, b) {',
    '          const left = invoicePlateKey(a.name) || a.name;',
    '          const right = invoicePlateKey(b.name) || b.name;',
    '          return left.localeCompare(right, "el", { numeric: true }) || String(a.id).localeCompare(String(b.id));',
    '        });',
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
    '      const mc = mileageCheckInfo(bike);',
    '      const progress = Number.isFinite(status.progressPct) ? status.progressPct : 0;',
    '      const remainingLabel = status.key === "unknown"',
    '        ? (status.primaryNeedsReview ? "Έλεγχος ιστορικού" : "Δεν έχει καταχωριστεί")',
    '        : status.triggerReason === "days" && status.remainingDays != null',
    '          ? (status.remainingDays < 0 ? "Εκπρόθεσμο " + Math.abs(status.remainingDays) + " ημ." : (status.remainingDays === 0 ? "Λήξη σήμερα" : "Service σε " + status.remainingDays + " ημ."))',
    '          : status.remainingKm != null',
    '            ? (status.remainingKm < 0 ? "Εκπρόθεσμο " + formatKm(Math.abs(status.remainingKm)) : "Service σε " + formatKm(status.remainingKm))',
    '            : status.remainingDays != null',
    '              ? (status.remainingDays < 0 ? "Εκπρόθεσμο " + Math.abs(status.remainingDays) + " ημ." : "Service σε " + status.remainingDays + " ημ.")',
    '              : "Χωρίς όριο";',
    '      const stateText = status.key === "ok" ? "" : escapeHtml(status.label);',
    '      const staleTip = mc.unknown ? "Δεν έχει καταχωριστεί έλεγχος χιλιομέτρων" : (mc.label + " · χρειάζεται έλεγχος χιλιομέτρων");',
    '      const staleBadge = mc.stale',
    '        ? `<span class="sb-mileage-stale-badge" title="${escapeHtml(staleTip)}" aria-label="${escapeHtml(staleTip)}"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5"/><path d="M12 16h.01"/></svg></span>`',
    '        : "";',
    '      return `',
    '        <button class="bike-card" type="button" data-bike-id="${escapeHtml(bike.id)}" data-status="${status.key}" data-sb-pct="${progress}" data-sb-remaining="${status.remainingKm ?? ""}" data-sb-current-km="${Number(bike.currentKm) || 0}" data-sb-next-km="${Number(bike.nextServiceKm) || 0}" data-sb-interval="${Number(bike.intervalKm) || 0}"${mc.stale ? \' data-mileage-check="stale"\' : \'\'} aria-label="Άνοιγμα καρτέλας ${escapeHtml(bike.name)} · ${escapeHtml(status.label)}${mc.stale ? " · " + escapeHtml(staleTip) : ""}">',
    '          <svg class="sb-perimeter" viewBox="0 0 170 110" preserveAspectRatio="none" aria-hidden="true">',
    '            <rect class="sb-perim-track" x="2" y="2" width="166" height="106" rx="11" vector-effect="non-scaling-stroke"/>',
    '            <rect class="sb-perim-fill" x="2" y="2" width="166" height="106" rx="11" pathLength="100" stroke-dasharray="${progress} 100" vector-effect="non-scaling-stroke"/>',
    '          </svg>',
    '          ${staleBadge}',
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

  app = replaceOnce(app, [
    '    elements.detailRemaining.textContent = status.remainingKm < 0',
    '      ? "Πέρασε " + formatKm(Math.abs(status.remainingKm))',
    '      : formatKm(status.remainingKm);',
    '    elements.detailLastService.textContent = formatKm(bike.lastServiceKm);',
    '    elements.detailInterval.textContent = formatKm(bike.intervalKm);',
    '    elements.detailMajorService.textContent = major.label;',
    '    elements.detailMajorServiceHint.textContent = major.message;',
    '    elements.detailMajorServiceHint.className = "detail-major-hint " + major.key;'
  ].join('\n'), [
    '    elements.detailRemaining.textContent = status.key === "unknown"',
    '      ? (status.primaryNeedsReview ? "Προς έλεγχο" : "Δεν έχει καταχωριστεί")',
    '      : (status.triggerReason === "days" || status.remainingKm == null) && status.remainingDays != null',
    '        ? (status.remainingDays < 0 ? "Πέρασε " + Math.abs(status.remainingDays) + " ημ." : (status.remainingDays === 0 ? "Σήμερα" : status.remainingDays + " ημ."))',
    '        : status.remainingKm != null',
    '          ? (status.remainingKm < 0 ? "Πέρασε " + formatKm(Math.abs(status.remainingKm)) : formatKm(status.remainingKm))',
    '          : "Χωρίς όριο";',
    '    elements.detailLastService.textContent = formatKm(bike.lastServiceKm);',
    '    elements.detailInterval.textContent = formatKm(bike.intervalKm);',
    '    elements.detailMajorService.textContent = major.label;',
    '    elements.detailMajorServiceHint.textContent = major.message;',
    '    elements.detailMajorServiceHint.className = "detail-major-hint " + major.key;',
    '    if (cloudSession && status.summary) {',
    '      const items = status.summary.items || [];',
    '      const oilItem = items.find(i => i.id === "oil");',
    '      const majorItem = items.find(i => i.id === "major");',
    '      const primaryItem = items.find(i => i.id === status.summary.primaryCategoryId) || oilItem || items[0];',
    '      if (primaryItem) {',
    '        if (primaryItem.dueKm != null) elements.detailNextService.textContent = formatKm(primaryItem.dueKm);',
    '        else if (primaryItem.dueDate) elements.detailNextService.textContent = formatDate(primaryItem.dueDate);',
    '        if (primaryItem.lastKm != null) elements.detailLastService.textContent = formatKm(primaryItem.lastKm);',
    '        if (primaryItem.everyKm > 0) elements.detailInterval.textContent = formatKm(primaryItem.everyKm);',
    '        else if (primaryItem.everyDays > 0) elements.detailInterval.textContent = primaryItem.everyDays + " ημ.";',
    '      }',
    '      if (majorItem && majorItem.enabled !== false && majorItem.status !== "no_limit") {',
    '        if (majorItem.status === "unknown") {',
    '          elements.detailMajorService.textContent = majorItem.needsReview ? "Μεγάλο service · έλεγχος" : "Δεν έχει καταχωρηθεί μεγάλο service";',
    '          elements.detailMajorServiceHint.textContent = majorItem.reviewMessage || ("Η μέτρηση των " + formatKm(majorItem.everyKm || 10000) + " θα ξεκινήσει όταν καταχωρηθεί.");',
    '          elements.detailMajorServiceHint.className = "detail-major-hint untracked";',
    '        } else if (majorItem.dueKm != null) {',
    '          const dueNow = majorItem.remainingKm != null && majorItem.remainingKm <= 0;',
    '          elements.detailMajorService.textContent = dueNow ? "Μεγάλο service τώρα" : "Μεγάλο service στα " + formatKm(majorItem.dueKm);',
    '          elements.detailMajorServiceHint.textContent = dueNow',
    '            ? ("Έφτασε το όριο (" + formatKm(majorItem.dueKm) + ")" + (majorItem.lastKm != null ? " από τα " + formatKm(majorItem.lastKm) : "") + ".")',
    '            : ("Απομένουν " + formatKm(majorItem.remainingKm) + (majorItem.lastKm != null ? " από τα " + formatKm(majorItem.lastKm) : "") + ".");',
    '          elements.detailMajorServiceHint.className = "detail-major-hint " + (dueNow ? "due" : majorItem.status === "soon" ? "soon" : "future");',
    '        } else if (majorItem.dueDate) {',
    '          const dueNow = majorItem.remainingDays != null && majorItem.remainingDays <= 0;',
    '          elements.detailMajorService.textContent = dueNow ? "Μεγάλο service τώρα" : "Μεγάλο service στις " + formatDate(majorItem.dueDate);',
    '          elements.detailMajorServiceHint.textContent = dueNow ? "Έφτασε η ημερομηνία του μεγάλου service." : "Απομένουν " + majorItem.remainingDays + " ημέρες.";',
    '          elements.detailMajorServiceHint.className = "detail-major-hint " + (dueNow ? "due" : majorItem.status === "soon" ? "soon" : "future");',
    '        }',
    '      }',
    '    }'
  ].join('\n'));

  app = replaceOnce(app, '        if (response.ok && token === webToken && Number.isSafeInteger(result.count) && result.count >= 0) {\n          qrAttentionCount = result.count;\n          renderQrAttention();\n        }', [
    '        if (response.ok && token === webToken && Number.isSafeInteger(result.count) && result.count >= 0) {',
    '          const qrReview = Number(result.qrReviewCount ?? result.count ?? 0);',
    '          const unconf = Number(result.unconfirmedAttachmentCount || 0);',
    '          const proc = Number(result.processingCount || 0);',
    '          const pending = Number(result.pendingCount ?? result.totalPendingCount ?? result.count ?? 0);',
    '          qrAttentionCount = pending;',
    '          invoiceSummaryState = { loaded: true, qrReviewCount: qrReview, unconfirmedAttachmentCount: unconf, processingCount: proc, pendingCount: pending, totalPendingCount: pending, reviewCount: qrReview, dismissedCount: Number(result.dismissedCount || 0) };',
    '          window.dispatchEvent(new CustomEvent("fleet:invoice-summary", { detail: invoiceSummaryState }));',
    '          renderQrAttention();',
    '        }'
  ].join('\n'));

  app = replaceOnce(app, '            const ocr = file.ocr && file.ocr.workPerformed ? \' · \' + escapeHtml(String(file.ocr.workPerformed).slice(0, 160)) : \'\';\n', '');
  app = replaceOnce(app, " + safeName + ocr + '</button>'", " + safeName + '</button>'");

  app = replaceOnce(app, '      const taskList = tasks.length',
    '      const lifecycleMarkup = isService ? window.FleetPremiumLifecycle?.(entry, escapeHtml, {\n' +
    '        bikeId: bike.id, canWrite: !shiftManaged && canWriteServiceLifecycle(bike.id)\n' +
    '      }) : "";\n' +
    '      const taskList = lifecycleMarkup || (tasks.length');
  app = replaceOnce(app, '        : "";\n      const oilBadge = isService',
    '        : "");\n      const oilBadge = isService');

  app = replaceOnce(app, '      const oilBadge = isService && entry.oilChanged\n        ? \'<span class="oil-reset-badge">Νέος κύκλος λαδιών</span>\'\n        : "";', [
    '      const hasConfirmedOil = Array.isArray(entry.confirmedItems || entry.confirmedWork)',
    '        ? (entry.confirmedItems || entry.confirmedWork).some(row => /^Αλλαγή λαδιών(?:\\s|\\(|$)/.test(row?.label || ""))',
    '        : (Array.isArray(entry.tasks) && entry.tasks.some(t => window.FleetServiceModel?.isOilTask?.(t)));',
    '      const oilBadge = isService && entry.oilChanged && !hasConfirmedOil',
    '        ? \'<span class="oil-reset-badge">Νέος κύκλος λαδιών</span>\'',
    '        : "";'
  ].join('\n'));
  app = replaceOnce(app, 'const title = isService\n        ? (/^Αρχική/.test(entry.notes || "") ? "Αρχική ένδειξη" : "Σέρβις")\n        : "Έλεγχος χιλιομέτρων";',
    [
      'const initial = isService && /^Αρχική/.test(entry.notes || "");',
      '      const category = !isService ? "mileage" : initial ? "service"',
      '        : entry.serviceLifecycle?.phase === "cancelled" ? "cancelled"',
      '        : entry.majorService ? "major" : entry.oilChanged ? "oil"',
      '        : (Object.hasOwn(entry, "lifecycle") ? (entry.confirmedItems || entry.confirmedWork)?.map(row => row?.label) || [] : entry.tasks || [])',
      '          .some(label => typeof label === "string" && /^Επισκευή(?:$|[\\s:])/iu.test(label.normalize("NFC").trim())) ? "repair" : "service";',
      '      const title = initial ? "Αρχική ένδειξη" : ({ mileage: "Έλεγχος χιλιομέτρων", major: "Μεγάλο service",',
      '        oil: "Αλλαγή λαδιών", repair: "Επισκευές", cancelled: "Ακυρωμένη αποστολή", service: "Σέρβις" })[category];'
    ].join('\n'));
  app = replaceOnce(app, 'data-history-entry="${escapeHtml(entry.id)}">', 'data-history-entry="${escapeHtml(entry.id)}" data-history-category="${category}">');
  app = replaceOnce(app, 'elements.detailHistory.innerHTML = historyEntries.map(function (entry) {',
    'const historyMarkup = historyEntries.map(function (entry) {');
  app = replaceOnce(app, '    refreshWigglyProgressRings(elements.detailHistory);', [
    '    if (window.FleetPremiumHistory) window.FleetPremiumHistory(elements.detailHistory, historyMarkup);',
    '    else elements.detailHistory.innerHTML = historyMarkup;',
    '    refreshWigglyProgressRings(elements.detailHistory);'
  ].join('\n'));

  app = replaceOnce(app, '  function serviceSupplier(entry) {\n    const data = invoiceDataForEntry(entry) || {};\n    if (data.supplier) return { label: "Προμηθευτής", value: data.supplier };\n    if (entry && entry.workshop) return { label: "Συνεργείο", value: entry.workshop };\n    return null;\n  }', [
    '  function serviceSupplier(entry) {',
    '    const data = invoiceDataForEntry(entry) || {};',
    '    if (data.supplier) return { label: "Προμηθευτής", value: data.supplier };',
    '    if (entry && entry.resolvedSupplier) return { label: "Συνεργείο", value: entry.resolvedSupplier };',
    '    if (entry && entry.workshop) return { label: "Συνεργείο", value: entry.workshop };',
    '    return null;',
    '  }'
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
    '    if (command.action !== "followup_note" && (!Number.isSafeInteger(result.version) || result.entry?.id !== entryId)) {',
    '      throw new Error("Ο Server δεν επέστρεψε επιβεβαίωση της αλλαγής service.");',
    '    }',
    '    if (Number.isSafeInteger(result.version)) minimumFleetRevision = Math.max(minimumFleetRevision, result.version);',
    '    bikeViews.clear();',
    '    await syncNow();',
    '    if (activeBikeId === bikeId) {',
    '      await loadBikeView(bikeId, "history").catch(() => {});',
    '      renderDetail();',
    '    }',
    '    if (token === webToken) showToast("Η αλλαγή service καταχωρήθηκε.");',
    '    return result;',
    '  };',
    '  window.FleetSlateData = {',
    '    getBikes: () => bikes.slice(),',
    '    getBike: id => getBike(id),',
    '    getPreparedBike: id => { const b = getBike(id); return b && Array.isArray(b.history) ? b : preparedBike(id); },',
    '    loadBikeRecord: id => loadBikeRecord(id),',
    '    getCentralSettings: () => centralSettings,',
    '    getCentralSettingsRevision: () => centralSettingsRevision,',
    '    getInvoiceSummary: () => invoiceSummaryState,',
    '    refreshInvoiceSummary: async () => {',
    '      refreshQrAttention();',
    '      if (!cloudSession || !projectedFleet || !webToken) return invoiceSummaryState;',
    '      const token = webToken;',
    '      try {',
    '        const s = await window.FleetFollowupAdapter.api("/api/admin/service-documents/summary", { forceRead: true });',
    '        if (token === webToken && s?.loaded) {',
    '          const qrReview = Number(s.qrReviewCount ?? s.reviewCount ?? 0);',
    '          const unconf = Number(s.unconfirmedAttachmentCount || 0);',
    '          const proc = Number(s.processingCount || 0);',
    '          const pending = Number(s.pendingCount ?? s.totalPendingCount ?? (qrReview + unconf));',
    '          invoiceSummaryState = { loaded: true, qrReviewCount: qrReview, unconfirmedAttachmentCount: unconf, processingCount: proc, pendingCount: pending, totalPendingCount: pending, reviewCount: qrReview, dismissedCount: Number(s.dismissedCount || 0) };',
    '          qrAttentionCount = invoiceSummaryState.pendingCount;',
    '          window.dispatchEvent(new CustomEvent("fleet:invoice-summary", { detail: invoiceSummaryState }));',
    '        }',
    '      } catch {}',
    '      return invoiceSummaryState;',
    '    },',
    '    getEntry: (bikeId, entryId) => getHistoryEntry(getBike(bikeId || activeBikeId), entryId),',
    '    syncNow: async (force = false) => {',
    '      if (force) { cloudSnapshotVersion = null; cloudConfigVersion = null; bikeViews.clear(); }',
    '      await syncNow();',
    '      if (activeBikeId) await loadBikeView(activeBikeId, "history").catch(() => {});',
    '      renderHome();',
    '      if (activeBikeId) renderDetail();',
    '    },',
    '    getStatus: bike => getStatus(bike),',
    '    getMajorPlan: bike => getMajorServicePlan(bike),',
    '    openBike: id => openDetail(id),',
    '    openBikeAtService: async (id, entryId) => { await openDetail(id); await loadBikeView(id, "history").catch(() => {}); window.FleetUI?.setBikeTab?.("history", false); renderDetail(); return entryId; },',
    '    openOverview: filter => openOverviewDialog(filter),',
    '    openServiceModal: id => withBikeRecord(id || activeBikeId, bike => { if (activeBikeId === bike.id) openServiceDialog(bike); }),',
    '    openHistoryEdit: entryId => withBikeRecord(activeBikeId, () => openHistoryEntryDialog(entryId)),',
    '    openDocument: key => openServiceDocument({ key }),',
    '    openDocumentReview: (entryId, key) => withSelectedBike(() => reviewStoredServiceDocument(entryId, key)),',
    '    downloadDocument: (key, name) => downloadServiceDocument({ key, name: name || "τιμολόγιο.pdf" }),',
    '    showQr: qr => window.FleetServiceUI?.showQr(qr),',
    '    deleteDocument: (entryId, key) => withSelectedBike(() => deleteServiceDocument(entryId, key)),',
    '    ensureBikeHistory: async id => { const targetId = id || activeBikeId; if (!targetId) return null; if (cloudSession) { await loadBikeView(targetId, "history").catch(() => {}); return await loadBikeRecord(targetId).catch(() => getBike(targetId)); } return getBike(targetId); },',
    '    canManage: () => canManageHistory(),',
    '    canWriteLifecycle: id => canWriteServiceLifecycle(id || activeBikeId),',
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

  // Ensure deleteServiceDocument and deleteHistoryEntry update views + summary cleanly
  app = replaceOnce(app, 'if (data.bike) replaceCorrectedBike(data.bike);', [
    'if (data.bike) replaceCorrectedBike(data.bike);',
    '      if (cloudSession) { bikeViews.clear(); await loadBikeView(bike.id, "history").catch(() => {}); renderDetail(); window.FleetSlateData?.refreshInvoiceSummary?.(); }'
  ].join('\n'));

  app = replaceOnce(app, '      replaceCorrectedBike(result.bike);\n      if (elements.historyEntryDialog.open) elements.historyEntryDialog.close();', [
    '      replaceCorrectedBike(result.bike);',
    '      if (cloudSession) { bikeViews.clear(); await loadBikeView(bike.id, "history").catch(() => {}); renderDetail(); window.FleetSlateData?.refreshInvoiceSummary?.(); }',
    '      if (elements.historyEntryDialog.open) elements.historyEntryDialog.close();'
  ].join('\n'));

  app = replaceOnce(app, '    applyBike:bike=>{mergeBackgroundBike(bike);saveBikes();renderHome();if(activeBikeId===bike.id)renderDetail();},', [
    '    applyBike:bike=>{mergeBackgroundBike(bike);saveBikes();renderHome();if(cloudSession){bikeViews.clear();loadBikeView(bike.id,"history").then(()=>renderDetail()).catch(()=>{});window.FleetSlateData?.refreshInvoiceSummary?.();}else if(activeBikeId===bike.id)renderDetail();},'
  ].join('\n'));

  // Stable draftEntryId + submit lock in openServiceDialog / handleServiceSubmit so double-click or disconnect retries never create duplicate services
  app = replaceOnce(app, '    elements.serviceForm.reset();\n    elements.serviceInvoiceFile.fleetDraftFiles = null;', [
    '    elements.serviceForm.reset();',
    '    elements.serviceForm.dataset.draftEntryId = uid();',
    '    delete elements.serviceForm.dataset.submitting;',
    '    elements.serviceInvoiceFile.fleetDraftFiles = null;'
  ].join('\n'));

  app = replaceOnce(app, '    elements.serviceForm.dataset.submitting = \'1\';\n    try {', [
    '    elements.serviceForm.dataset.submitting = \'1\';',
    '    const _svcButtons = Array.from(elements.serviceForm.querySelectorAll(\'button[type="submit"],[data-save-next]\'));',
    '    _svcButtons.forEach(b => { b.disabled = true; });',
    '    try {'
  ].join('\n'));

  app = replaceOnce(app, '    const entryId = uid();', [
    '    const entryId = elements.serviceForm.dataset.draftEntryId || uid();',
    '    elements.serviceForm.dataset.draftEntryId = entryId;'
  ].join('\n'));

  app = replaceOnce(app, '    elements.serviceDialog.close();\n    if (typeof clearServiceDraft === "function") clearServiceDraft(bike.id);', [
    '    delete elements.serviceForm.dataset.draftEntryId;',
    '    elements.serviceDialog.close();',
    '    if (typeof clearServiceDraft === "function") clearServiceDraft(bike.id);'
  ].join('\n'));

  app = replaceOnce(app, '    } finally {\n      delete elements.serviceForm.dataset.submitting;', [
    '    } finally {',
    '      _svcButtons.forEach(b => { b.disabled = false; });',
    '      delete elements.serviceForm.dataset.submitting;'
  ].join('\n'));

  // Multi-scale QR image decoding (BarcodeDetector + multi-scale jsQR) & avoid duplicate import-qr when cloud upload already queued QR job
  app = replaceOnce(app, '      const maxSide = 2400;\n      const sourceWidth = Number(source.width || source.videoWidth || 0);\n      const sourceHeight = Number(source.height || source.videoHeight || 0);\n      if (!sourceWidth || !sourceHeight) return "";\n      const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));\n      const canvas = document.createElement("canvas");\n      canvas.width = Math.max(1, Math.round(sourceWidth * scale));\n      canvas.height = Math.max(1, Math.round(sourceHeight * scale));\n      const context = canvas.getContext("2d", { willReadFrequently: true });\n      context.drawImage(source, 0, 0, canvas.width, canvas.height);\n      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);\n      const result = window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });\n      return normalizeQrValue(result && result.data);', [
    '      if (typeof window.BarcodeDetector === "function") {',
    '        try {',
    '          const bd = new window.BarcodeDetector({ formats: ["qr_code"] });',
    '          const detected = await bd.detect(source);',
    '          const hit = Array.isArray(detected) ? detected.find(item => normalizeQrValue(item?.rawValue)) : null;',
    '          if (hit) return normalizeQrValue(hit.rawValue);',
    '        } catch {}',
    '      }',
    '      const sourceWidth = Number(source.width || source.videoWidth || 0);',
    '      const sourceHeight = Number(source.height || source.videoHeight || 0);',
    '      if (!sourceWidth || !sourceHeight) return "";',
    '      const canvas = document.createElement("canvas");',
    '      const context = canvas.getContext("2d", { willReadFrequently: true });',
    '      for (const maxSide of [2400, 1200]) {',
    '        const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));',
    '        canvas.width = Math.max(1, Math.round(sourceWidth * scale));',
    '        canvas.height = Math.max(1, Math.round(sourceHeight * scale));',
    '        context.drawImage(source, 0, 0, canvas.width, canvas.height);',
    '        const pixels = context.getImageData(0, 0, canvas.width, canvas.height);',
    '        const result = window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });',
    '        const value = normalizeQrValue(result && result.data);',
    '        if (value) return value;',
    '      }',
    '      return "";'
  ].join('\n'));

  app = replaceOnce(app, '    if(qrValue&&(photo||cloudSession)){', [
    '    if(cloudSession && data?.qrJob?.queued && data?.qrJob?.jobId){',
    '      attachment.pendingPdfJobId=data.qrJob.jobId;',
    '      updateQrProcessingLocal(bikeId,entryId,{jobId:data.qrJob.jobId,status:"processing",progress:5,stage:"Το αρχείο και το QR αποθηκεύτηκαν · δημιουργείται το ηλεκτρονικό PDF",qrUrl:normalizeQrUrl(data.qrJob.qrUrl||qrValue)});',
    '      return attachment;',
    '    }',
    '    if(qrValue&&(photo||cloudSession)){'
  ].join('\n'));

  return app;
}

export function premiumServiceModel(model) {
  const updatedModel = replaceOnce(model,
    "    options=options||{};const seen=new Set();let total=0,missing=0,pending=0,duplicates=0;",
    [
      "    options=options||{};const seen=new Set();let total=0,missing=0,pending=0,duplicates=0;",
      "    const fiscalKeys=(file,data)=>{",
      "      const keys=[];",
      "      if(file?.sha256)keys.push('sha:'+String(file.sha256).toLowerCase());",
      "      const q=String(file?.qrUrl||data?.qrUrl||'').trim();if(q)keys.push('qr:'+q);",
      "      const m=String(data?.mark||'').replace(/\\D+/g,'');if(m)keys.push('mark:'+m);",
      "      const sup=String(data?.supplier||'').normalize('NFD').replace(/[\\u0300-\\u036f]/g,'').toLowerCase().replace(/[^a-z0-9\\u0370-\\u03ff]+/g,' ').trim();",
      "      const num=String(data?.invoiceNumber||'').replace(/[^a-z0-9]/gi,'').toLowerCase();",
      "      const dt=date(data?.invoiceDate);",
      "      if(sup&&num&&dt)keys.push('inv:'+sup+'|'+num+'|'+dt);",
      "      if(file?.key)keys.push('key:'+String(file.key));",
      "      return keys;",
      "    };"
    ].join('\n')
  );
  const dedupedModel = replaceOnce(updatedModel,
    "          if(f.key&&seen.has(f.key)){duplicates++;continue;}if(f.key)seen.add(f.key);",
    "          const fKeys=fiscalKeys(f,data);if(fKeys.some(k=>seen.has(k))){duplicates++;continue;}for(const k of fKeys)seen.add(k);"
  );
  const updated = replaceOnce(dedupedModel, "    const rawStatus=String(data.qrProcessingStatus||'processing');", [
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
  followup = replaceOnce(followup,
    'if(A().cloudQueue&&r.jobId)actions+=button(\'attempts\',\'Ιστορικό προσπαθειών\',i);',
    [
      "if(A().cloudQueue&&r.pendingCategory==='unconfirmed_attachment'){",
      "  if(r.isImageAttachment){",
      "    actions+=button('reprocess-photo','Επανεπεξεργασία QR',i);",
      "    actions+=button('manual-qr','Χειροκίνητη σύνδεση QR',i);",
      "  }",
      "}",
      "if(A().cloudQueue&&r.jobId){",
      "  if(failed||r.status==='review'||r.canResolve){",
      "    actions+=button('check-existing','Έλεγχος υπάρχοντος τιμολογίου',i);",
      "    actions+=button('manual-link','Σύνδεση με υπάρχον service',i);",
      "    actions+=button('dismiss','Κατάργηση εκκρεμότητας',i);",
      "  }",
      "  if(r.canUndoManualLink)actions+=button('undo-manual-link','Αναίρεση επιλογής',i);",
      "  actions+=button('attempts','Ιστορικό προσπαθειών',i);",
      "}"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "let text=r.error||(r.warnings||[]).map(w=>w.message||w.label).join(' · ');",
    [
      "let text=r.error||(r.warnings||[]).map(w=>w.message||w.label).join(' · ');",
      "if(!text&&r.pendingCategory==='unconfirmed_attachment'){",
      "  text=r.qrScanStatus==='no_qr_found'?'Δεν εντοπίστηκε QR στη φωτογραφία. Μπορείς να επανεπεξεργαστείς τη φωτογραφία ή να συνδέσεις QR χειροκίνητα.'",
      "    :r.qrScanStatus==='qr_provider_not_verified'?'Εντοπίστηκε QR αλλά ο πάροχος δεν έχει επιβεβαιωθεί ακόμη.'",
      "    :'Μη επιβεβαιωμένο επισυναπτόμενο έγγραφο. Επίλεξε έλεγχο ή σύνδεση.';",
      "}"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "r.historicalQr?'QR ιστορικού':busy?(r.queueStatus==='queued'?'Στην ουρά':'Σε επεξεργασία'):failed?'Σφάλμα':'Προς έλεγχο'",
    "r.linkStateLabel||(r.pendingCategory==='unconfirmed_attachment'?(r.isImageAttachment?'Μη επιβεβαιωμένη φωτογραφία':'Μη επιβεβαιωμένο έγγραφο'):r.historicalQr?'QR ιστορικού':busy?(r.queueStatus==='queued'?'Στην ουρά':'Σε επεξεργασία'):failed?'Σφάλμα':'Προς έλεγχο')"
  );
  followup = replaceOnce(followup,
    "if(name==='attempts'){",
    [
      "if(name==='undo-manual-link'){",
      "  const r=data.invoices[index];",
      "  await pathApi('/api/admin/service-documents/undo-manual-link',{method:'POST',body:{jobId:r.jobId,confirm:true}});",
      "  A().toast('Η χειροκίνητη επιλογή service αναιρέθηκε.');",
      "  await load();",
      "  root.FleetSlateData?.refreshInvoiceSummary?.();",
      "  return;",
      "}",
      "if(name==='reprocess-photo'){",
      "  const r=data.invoices[index];",
      "  const res=await pathApi('/api/admin/service-documents/reprocess-photo',{method:'POST',body:{bikeId:r.bikeId,entryId:r.entryId,key:r.key}});",
      "  A().toast(res.message||'Ολοκληρώθηκε ο έλεγχος QR της φωτογραφίας.');",
      "  await load();",
      "  root.FleetSlateData?.refreshInvoiceSummary?.();",
      "  return;",
      "}",
      "if(name==='manual-qr'){",
      "  const r=data.invoices[index];",
      "  const qrUrl=await new Promise(resolve=>{",
      "    const dlg=U.dialog('Χειροκίνητη σύνδεση QR','<p class=\"service-section-help\">Επικόλλησε τον σύνδεσμο QR του τιμολογίου για αυτή τη φωτογραφία. Το πρωτότυπο αρχείο παραμένει στο ιστορικό.</p><form data-manual-qr-form><label class=\"field\"><span>Σύνδεσμος QR</span><input type=\"url\" data-manual-qr-input required maxlength=\"4096\" placeholder=\"https://...\"></label><div class=\"service-tools-toolbar\"><button type=\"button\" class=\"ghost-button\" data-manual-qr-cancel>Άκυρο</button><button type=\"submit\" class=\"primary-button\">Σύνδεση</button></div></form>');",
      "    let out='';dlg.querySelector('[data-manual-qr-cancel]').onclick=()=>dlg.close();",
      "    dlg.querySelector('[data-manual-qr-form]').onsubmit=ev=>{ev.preventDefault();out=(dlg.querySelector('[data-manual-qr-input]').value||'').trim();if(out)dlg.close();};",
      "    dlg.addEventListener('close',()=>resolve(out),{once:true});",
      "  });",
      "  if(!qrUrl)return;",
      "  const res=await pathApi('/api/admin/service-documents/reprocess-photo',{method:'POST',body:{bikeId:r.bikeId,entryId:r.entryId,key:r.key,qrValue:qrUrl}});",
      "  A().toast(res.message||'Το QR συνδέθηκε με τη φωτογραφία και μπήκε στην ουρά.');",
      "  await load();",
      "  root.FleetSlateData?.refreshInvoiceSummary?.();",
      "  return;",
      "}",
      "if(name==='check-existing'){",
      "  const r=data.invoices[index];",
      "  const res=await pathApi('/api/admin/service-documents/check-existing',{method:'POST',body:{jobId:r.jobId}});",
      "  A().toast(res.message||(res.resolved?'Επιβεβαιώθηκε.':'Δεν βρέθηκε ταύτιση.'));",
      "  await load();",
      "  root.FleetSlateData?.refreshInvoiceSummary?.();",
      "  return;",
      "}",
      "if(name==='dismiss'){",
      "  const r=data.invoices[index];",
      "  const why=await reason('Κατάργηση εκκρεμότητας','Η εκκρεμότητα θα βγει από τη λίστα ελέγχου και τον μετρητή. Το PDF, το QR, το service και τα οικονομικά στοιχεία διατηρούνται.');",
      "  if(!why)return;",
      "  await pathApi('/api/admin/service-documents/dismiss',{method:'POST',body:{jobId:r.jobId,reason:why,confirm:true}});",
      "  A().toast('Η εκκρεμότητα καταργήθηκε με ασφάλεια.');",
      "  await load();",
      "  root.FleetSlateData?.refreshInvoiceSummary?.();",
      "  return;",
      "}",
      "if(name==='manual-link'){",
      "  const r=data.invoices[index];",
      "  await openManualLinkDialog(r);",
      "  return;",
      "}",
      "if(name==='attempts'){"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    'if(A().cloudQueue)await submitCloudRetry([r],dialog,context);else{await A().retry(r);await load();}',
    'if(A().cloudQueue&&cloudRetryItem(r))await submitCloudRetry([r],dialog,context);else{await A().retry(r);await load();}');
  followup = replaceOnce(followup,
    '  function scanCloudInvoice(){',
    [
      '  async function openManualLinkDialog(record){',
      '    const context=A().context?.();',
      '    const [{targets=[]},info]=await Promise.all([',
      "      pathApi('/api/admin/service-documents/job-inspect?targets=1',{forceRead:true}),",
      "      pathApi('/api/admin/service-documents/job-inspect?jobId='+encodeURIComponent(record.jobId),{forceRead:true})",
      '    ]);',
      '    if(context!==A().context?.()||!dialog?.open)return;',
      '    const bikeOptions=targets.map(b=>`<option value="${esc(b.bikeId)}">${esc(b.bikeName)}</option>`).join(\'\');',
      '    const d=U.dialog(\'Σύνδεση με υπάρχον service\',`',
      '      <p class="service-section-help">${esc(info.job?.reasonMessage||record.error||\'Επίλεξε μηχανάκι και service για ασφαλή αντιστοίχιση.\')}</p>',
      '      ${info.job?.qrUrl?`<p class="service-action-help">QR: ${esc(info.job.qrUrl.slice(0,80))}</p>`:""}',
      '      <form data-manual-link-form>',
      '        <label class="field"><span>Μηχανάκι</span><select data-link-bike required>${bikeOptions}</select></label>',
      '        <label class="field"><span>Service</span><select data-link-service required></select></label>',
      '        <div data-link-preview role="status" class="service-section-help"></div>',
      '        <div class="service-tools-toolbar">',
      '          <button type="button" class="secondary-button" data-link-check>Προεπισκόπηση σύγκρουσης</button>',
      '          ${info.job?.canUndoManualLink ? \'<button type="button" class="secondary-button" data-link-undo>Αναίρεση επιλογής</button>\' : ""}',
      '          <button type="submit" class="primary-button">Επιβεβαίωση σύνδεσης</button>',
      '          <button type="button" class="ghost-button" data-link-cancel>Άκυρο</button>',
      '        </div>',
      '      </form>`);',
      '    const bikeSel=d.querySelector(\'[data-link-bike]\'), svcSel=d.querySelector(\'[data-link-service]\'), prevBox=d.querySelector(\'[data-link-preview]\'), submitBtn=d.querySelector(\'[type="submit"]\');',
      '    function fillServices(){',
      '      const b=targets.find(t=>t.bikeId===bikeSel.value);',
      '      const list=b?.services||[];',
      '      svcSel.innerHTML=list.length?list.map(s=>`<option value="${esc(s.entryId)}">${esc(s.displayLabel || (date(s.date)+" · "+(s.km!=null?km(s.km):"Χωρίς χλμ.")+(s.workshop?" · "+s.workshop:"")))}</option>`).join(\'\'):\'<option value="">Δεν υπάρχουν service</option>\';',
      '      submitBtn.disabled=!list.length;',
      '    }',
      '    if(record.bikeId&&targets.some(t=>t.bikeId===record.bikeId))bikeSel.value=record.bikeId;',
      '    fillServices();',
      '    if(record.entryId&&Array.from(svcSel.options).some(o=>o.value===record.entryId))svcSel.value=record.entryId;',
      '    bikeSel.onchange=()=>{fillServices();prevBox.textContent="";};',
      '    svcSel.onchange=()=>{prevBox.textContent="";};',
      '    d.querySelector(\'[data-link-cancel]\').onclick=()=>d.close();',
      '    const undoBtn=d.querySelector(\'[data-link-undo]\');',
      '    if(undoBtn)undoBtn.onclick=async()=>{',
      '      undoBtn.disabled=true;',
      '      try{',
      '        await pathApi(\'/api/admin/service-documents/undo-manual-link\',{method:\'POST\',body:{jobId:record.jobId,confirm:true}});',
      '        d.close();A().toast(\'Η χειροκίνητη επιλογή αναιρέθηκε.\');await load();root.FleetSlateData?.refreshInvoiceSummary?.();',
      '      }catch(err){prevBox.textContent=err.message;undoBtn.disabled=false;}',
      '    };',
      '    async function runPreview(){',
      '      if(!bikeSel.value||!svcSel.value)return null;',
      '      const res=await pathApi(\'/api/admin/service-documents/manual-link\',{method:\'POST\',body:{jobId:record.jobId,bikeId:bikeSel.value,entryId:svcSel.value,previewOnly:true}});',
      '      prevBox.textContent=res.message||"";',
      '      submitBtn.disabled=Boolean(res.conflict);',
      '      return res;',
      '    }',
      '    d.querySelector(\'[data-link-check]\').onclick=()=>runPreview().catch(err=>{prevBox.textContent=err.message;});',
      '    d.querySelector(\'[data-manual-link-form]\').onsubmit=async ev=>{',
      '      ev.preventDefault();',
      '      if(!bikeSel.value||!svcSel.value)return;',
      '      submitBtn.disabled=true;',
      '      try{',
      '        const chk=await runPreview();',
      '        if(chk?.conflict)return;',
      '        await pathApi(\'/api/admin/service-documents/manual-link\',{method:\'POST\',body:{jobId:record.jobId,bikeId:bikeSel.value,entryId:svcSel.value,confirm:true}});',
      '        d.close();',
      '        A().toast(\'Η σύνδεση αποθηκεύτηκε.\');',
      '        await load();',
      '        root.FleetSlateData?.refreshInvoiceSummary?.();',
      '      }catch(err){prevBox.textContent=err.message;submitBtn.disabled=false;}',
      '    };',
      '  }',
      '  function scanCloudInvoice(){'
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "let invoiceCoverage = false, qrAlerts = false, cloudSubmission = null, cloudBatchId = '', cloudBatchActive = false;",
    "let invoiceCoverage = false, qrAlerts = false, viewMode = 'all', cloudSubmission = null, cloudBatchId = '', cloudBatchActive = false;"
  );
  followup = replaceOnce(followup,
    "    return {missing,mileage,invoices,local:localPending};",
    [
      "    const categoryOf=r=>{if(r.pendingCategory)return r.pendingCategory;return ['processing','delayed'].includes(r.status)?'processing':r.jobId?'qr_review':'unconfirmed_attachment';};",
      "    const catCounts={all:invoices.length+localPending.length,qr_review:invoices.filter(r=>categoryOf(r)==='qr_review').length,unconfirmed_attachment:invoices.filter(r=>categoryOf(r)==='unconfirmed_attachment').length,processing:invoices.filter(r=>categoryOf(r)==='processing').length};",
      "    const scopedInvoices=viewMode==='qr_review'?invoices.filter(r=>categoryOf(r)==='qr_review'):viewMode==='unconfirmed_attachment'?invoices.filter(r=>categoryOf(r)==='unconfirmed_attachment'):viewMode==='review'?invoices.filter(r=>categoryOf(r)!=='processing'):viewMode==='processing'?invoices.filter(r=>categoryOf(r)==='processing'):invoices;",
      "    return {missing,mileage,invoices:scopedInvoices,local:(viewMode==='processing'||viewMode==='qr_review'||viewMode==='unconfirmed_attachment')?[]:localPending,catCounts};"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "    dialog.querySelector('[data-followup-tabs]').innerHTML=[['pending','Εκκρεμότητες'],['missing','Service χωρίς τιμολόγιο'],['mileage','Έλεγχος χιλιομέτρων']].map(([id,label])=>'<button type=\"button\" class=\"secondary-button '+(tab===id?'active':'')+'\" data-followup-tab=\"'+id+'\" aria-pressed=\"'+(tab===id)+'\">'+label+' <b>'+counts[id]+'</b></button>').join('');",
    [
      "    const subTabs=(tab==='pending'&&data.catCounts)?('<div class=\"service-tools-toolbar\" style=\"margin-top:6px\">'+[['all','Όλες',data.catCounts.all],['qr_review','Εργασίες QR',data.catCounts.qr_review],['unconfirmed_attachment','Μη επιβεβαιωμένα συνημμένα',data.catCounts.unconfirmed_attachment],['processing','Σε επεξεργασία',data.catCounts.processing]].map(([vm,lbl,cnt])=>'<button type=\"button\" class=\"secondary-button '+((viewMode===vm||(vm==='qr_review'&&viewMode==='review'))?'active':'')+'\" data-followup-view=\"'+vm+'\" aria-pressed=\"'+((viewMode===vm||(vm==='qr_review'&&viewMode==='review')))+'\">'+lbl+' <b>'+cnt+'</b></button>').join('')+'</div>'):'';",
      "    dialog.querySelector('[data-followup-tabs]').innerHTML=[['pending','Εκκρεμότητες'],['missing','Service χωρίς τιμολόγιο'],['mileage','Έλεγχος χιλιομέτρων']].map(([id,label])=>'<button type=\"button\" class=\"secondary-button '+(tab===id?'active':'')+'\" data-followup-tab=\"'+id+'\" aria-pressed=\"'+(tab===id)+'\">'+label+' <b>'+counts[id]+'</b></button>').join('')+subTabs;"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "    if(dialog?.open){tab=selected||tab;render();await load();if(options?.recover)await recoverAll(options.entryIds);return;}",
    [
      "    viewMode=options?.viewMode||'all';",
      "    if(options?.queueOnly===true){filter={...filter};}",
      "    if(dialog?.open){tab=selected||tab;render();await load();if(options?.recover)await recoverAll(options.entryIds);return;}"
    ].join('\n')
  );
  followup = replaceOnce(followup,
    "if(t){tab=t.dataset.followupTab;render();",
    "if(t){tab=t.dataset.followupTab;viewMode='all';render();"
  );
  followup = replaceOnce(followup,
    "const t=e.target.closest('[data-followup-tab]');",
    "const sv=e.target.closest('[data-followup-view]');if(sv){viewMode=sv.dataset.followupView;render();return;}const t=e.target.closest('[data-followup-tab]');"
  );
  followup = replaceOnce(followup,
    "    dialog.dataset.count=String(rows.length);dialog.followupData=data;",
    "    dialog.dataset.count=String(rows.length);dialog.followupData=data;root.FleetSlateData?.refreshInvoiceSummary?.();"
  );
  return followup;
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
  page = replaceOnce(page, '</head>', `  <link rel="stylesheet" href="./assets/v${version}/premium-teal.css">\n  <link rel="stylesheet" href="./assets/v${version}/fleet-next-182.css">\n</head>`);
  return replaceOnce(page, '</body>', `  <script src="./assets/v${version}/maintenance-engine.js" defer></script>\n  <script src="./assets/v${version}/premium-teal.js" defer></script>\n  <script src="./assets/v${version}/fleet-next-182.js" defer></script>\n</body>`);
}
