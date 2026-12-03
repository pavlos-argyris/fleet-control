(function startFleet(cloudSession) {
  "use strict";

  if (!cloudSession && window.FleetCloudAccess) {
    window.FleetCloudAccess.ready.then(startFleet);
    return;
  }

  const STORAGE_KEY = "moto-service-tracker-v1";
  const AUTH_TOKEN_PERSIST = "fleet-control-auth-token";
  const AUTH_TOKEN_SESSION = "fleet-control-session-token";
  const USER_CACHE = "fleet-control-user-cache";
  const SERVER_URL_KEY = "fleet-control-server-url";
  const DIRTY_KEY = "fleet-control-pending-fleet-change";
  const MAX_BIKES = 40;
  const MAX_SERVICE_ATTACHMENTS = 10;
  const WARNING_KM = 500;
  const URGENT_KM = 200;
  const MAJOR_SERVICE_INTERVAL_KM = 10000;
  const MILEAGE_CHECK_STALE_DAYS = 7;
  const MILEAGE_CHECK_ALERT_SIGNATURE_KEY = "fleet-control-mileage-check-alert-signature";
  const numberFormat = new Intl.NumberFormat("el-GR");
  const dateFormat = new Intl.DateTimeFormat("el-GR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric"
  });
  const config = window.FLEET_CONFIG || {};
  let apiBase = String(cloudSession ? config.apiBase : loadSetting(SERVER_URL_KEY) || config.apiBase || "").replace(/\/$/, "");
  if (config.independent && !cloudSession) apiBase = location.origin;
  window.FleetPrimary?.registerOrigin(apiBase);
  const isAndroidApp = Boolean(window.AndroidFleet);
  const isEmbedded = new URLSearchParams(window.location.search).get("embedded") === "1" || /\/fleet\/?$/.test(window.location.pathname);

  if (isEmbedded) {
    document.documentElement.classList.add("embedded-mode");
    const staticSync = document.querySelector(".fleet-live-chip");
    if (staticSync) staticSync.classList.add("is-hidden");
  }

  let bikes = loadBikes();
  let renderedBikeCards = null;
  const renderedCardById = new Map();
  let activeBikeId = null;
  let serviceOrderHomeScroll = 0;
  let homeListPosition = null;
  let serviceOrderPosition = null;
  let activeHistoryFilter = "service";
  let deferredInstallPrompt = null;
  let toastTimer = null;
  let syncTimer = null;
  let syncRunning = false;
  let syncFlight = null;
  let fleetLoaded = false;
  let cloudSnapshotVersion = null;
  let projectedFleet = false;
  const bikeViews = new Map();
  const bikeViewRequests = new Map();
  let qrAttentionCount = 0;
  let qrAttentionRequest = null;
  let historyPreloadTimer = 0;
  let historyPreloadRunning = false;
  const historyRetryAt = new Map();
  let minimumFleetRevision = 0;
  let mileageCheckSaving = false;
  let mileageSyncTimer = 0;
  let mileageSyncRunning = false;
  let mileageSyncQueued = false;
  let mileageRetryDelay = 1000;
  const adoptedMileageScopes = new Set();
  let syncQueued = false;
  let pendingEditAction = null;
  let webToken = "";
  let pendingFleetChange = loadSetting(DIRTY_KEY) === "1";
  const DIRTY_BIKE_KEY = DIRTY_KEY + "-bikes";
  let lastReadBikes=new Map(bikes.map(bike=>[String(bike.id),JSON.stringify(bike)]));
  let dirtyBikeIds;
  try { dirtyBikeIds = new Set(JSON.parse(loadSetting(DIRTY_BIKE_KEY) || "[]").map(String)); }
  catch (error) { dirtyBikeIds = new Set(); }
  if (!pendingFleetChange) dirtyBikeIds.clear();
  if (pendingFleetChange && !dirtyBikeIds.size) bikes.forEach(bike => dirtyBikeIds.add(String(bike.id)));

  let currentUser = cloudSession
    ? { id: "fleet-pin", username: "Fleet", role: "owner", permissions: cloudSession.canEdit ? ["fleet.view", "fleet.manage"] : ["fleet.view"] }
    : loadCachedUser();
  let archivedBikes = [];
  let qrScannerStream = null;
  let qrScannerFrame = 0;
  let qrScannerContext = "";
  let historyReportOpen = false;
  let historyEntrySaveQueue = Promise.resolve();
  const backgroundHistorySaves = new Map();

  if (cloudSession) webToken = cloudSession.csrf;
  else try {
    webToken = localStorage.getItem(AUTH_TOKEN_PERSIST) || sessionStorage.getItem(AUTH_TOKEN_SESSION) || "";
    if (!webToken && window.AndroidFleet && typeof window.AndroidFleet.getAuthToken === "function") {
      webToken = String(window.AndroidFleet.getAuthToken() || "");
      if (webToken) sessionStorage.setItem(AUTH_TOKEN_SESSION, webToken);
    }
  } catch (error) {}

  if (!webToken) {
    try { sessionStorage.setItem("fleet-control-return-to-fleet", "1"); } catch (error) {}
    returnToPortal(true);
    return;
  }

  const elements = {
    homeView: document.getElementById("homeView"),
    serviceOrderView: document.getElementById("serviceOrderView"),
    serviceOrderButton: document.getElementById("serviceOrderButton"),
    serviceOrderBackButton: document.getElementById("serviceOrderBackButton"),
    serviceOrderList: document.getElementById("serviceOrderList"),
    serviceOrderSummary: document.getElementById("serviceOrderSummary"),
    quickCheckView: document.getElementById("quickCheckView"),
    detailView: document.getElementById("detailView"),
    bikeCount: document.getElementById("bikeCount"),
    healthyCount: document.getElementById("healthyCount"),
    attentionCount: document.getElementById("attentionCount"),
    overdueCount: document.getElementById("overdueCount"),
    attentionMeter: document.getElementById("attentionMeter"),
    overviewStats: document.querySelectorAll("[data-overview-filter]"),
    overviewMessage: document.getElementById("overviewMessage"),
    fleetAlert: document.getElementById("fleetAlert"),
    fleetAlertTitle: document.getElementById("fleetAlertTitle"),
    fleetAlertText: document.getElementById("fleetAlertText"),
    mileageCheckAlert: document.getElementById("mileageCheckAlert"),
    mileageCheckAlertTitle: document.getElementById("mileageCheckAlertTitle"),
    mileageCheckAlertText: document.getElementById("mileageCheckAlertText"),
    listStatus: document.getElementById("listStatus"),
    exportFleetButton: document.getElementById("exportFleetButton"),
    fleetExportDialog: document.getElementById("fleetExportDialog"),
    fleetExportList: document.getElementById("fleetExportList"),
    createFleetExportButton: document.getElementById("createFleetExportButton"),
    historyReportDialog: document.getElementById("historyReportDialog"),
    historyReportTitle: document.getElementById("historyReportTitle"),
    historyReportBody: document.getElementById("historyReportBody"),
    historyReportPrintButton: document.getElementById("historyReportPrintButton"),
    historyReportCloseButton: document.getElementById("historyReportCloseButton"),
    emptyState: document.getElementById("emptyState"),
    bikeList: document.getElementById("bikeList"),
    archivedBikesSection: document.getElementById("archivedBikesSection"),
    archivedBikeList: document.getElementById("archivedBikeList"),
    refreshArchivedButton: document.getElementById("refreshArchivedButton"),
    addBikeButton: document.getElementById("addBikeButton"),
    pinSettingsButton: document.getElementById("pinSettingsButton"),
    installButton: document.getElementById("installButton"),
    syncIndicator: document.getElementById("syncIndicator"),
    syncStatus: document.getElementById("syncStatus"),
    webAccessButton: document.getElementById("webAccessButton"),
    webAccessLabel: document.getElementById("webAccessLabel"),
    downloadApkButton: document.getElementById("downloadApkButton"),
    openQuickCheckButton: document.getElementById("openQuickCheckButton"),
    quickCheckForm: document.getElementById("quickCheckForm"),
    quickBikeSelect: document.getElementById("quickBikeSelect"),
    quickBikePicker: document.getElementById("quickBikePicker"),
    quickBikePickerLabel: document.getElementById("quickBikePickerLabel"),
    quickBikePickerMeta: document.getElementById("quickBikePickerMeta"),
    quickBikePickerStatus: document.getElementById("quickBikePickerStatus"),
    quickCurrentKm: document.getElementById("quickCurrentKm"),
    quickMajorHint: document.getElementById("quickMajorHint"),
    quickCheckError: document.getElementById("quickCheckError"),
    quickCheckResult: document.getElementById("quickCheckResult"),
    quickCheckBackButton: document.getElementById("quickCheckBackButton"),
    detailBackButton: document.getElementById("detailBackButton"),
    detailEditButton: document.getElementById("detailEditButton"),
    detailCheckButton: document.getElementById("detailCheckButton"),
    detailServiceButton: document.getElementById("detailServiceButton"),
    detailExportButton: document.getElementById("detailExportButton"),
    detailArchiveButton: document.getElementById("detailArchiveButton"),
    detailName: document.getElementById("detailName"),
    detailStatusCard: document.getElementById("detailStatusCard"),
    detailStatusBadge: document.getElementById("detailStatusBadge"),
    detailLastCheck: document.getElementById("detailLastCheck"),
    detailCurrentKm: document.getElementById("detailCurrentKm"),
    detailNextService: document.getElementById("detailNextService"),
    detailRemaining: document.getElementById("detailRemaining"),
    detailLastService: document.getElementById("detailLastService"),
    detailInterval: document.getElementById("detailInterval"),
    detailMajorService: document.getElementById("detailMajorService"),
    detailMajorServiceHint: document.getElementById("detailMajorServiceHint"),
    historyCount: document.getElementById("historyCount"),
    detailHistory: document.getElementById("detailHistory"),
    historyFilterButtons: document.querySelectorAll("[data-history-filter]"),
    historyEntryDialog: document.getElementById("historyEntryDialog"),
    historyEntryForm: document.getElementById("historyEntryForm"),
    historyEntryDialogTitle: document.getElementById("historyEntryDialogTitle"),
    historyEntryContext: document.getElementById("historyEntryContext"),
    historyEntryBikeId: document.getElementById("historyEntryBikeId"),
    historyEntryId: document.getElementById("historyEntryId"),
    historyEntryType: document.getElementById("historyEntryType"),
    historyEntryKm: document.getElementById("historyEntryKm"),
    historyEntryDate: document.getElementById("historyEntryDate"),
    historyEntryServiceFields: document.getElementById("historyEntryServiceFields"),
    historyEntryWorkshop: document.getElementById("historyEntryWorkshop"),
    historyEntryCost: document.getElementById("historyEntryCost"),
    historyEntryNotes: document.getElementById("historyEntryNotes"),
    historyEntryOilChanged: document.getElementById("historyEntryOilChanged"),
    historyEntryMajorService: document.getElementById("historyEntryMajorService"),
    historyEntryTaskInputs: document.querySelectorAll('[name="historyEntryTask"]'),
    historyEntryReason: document.getElementById("historyEntryReason"),
    historyEntryError: document.getElementById("historyEntryError"),
    historyEntryDeleteButton: document.getElementById("historyEntryDeleteButton"),
    historyEntrySaveButton: document.getElementById("historyEntrySaveButton"),
    historyEntryInvoiceFile: document.getElementById("historyEntryInvoiceFile"),
    historyEntryInvoiceFileName: document.getElementById("historyEntryInvoiceFileName"),
    historyEntryInvoiceQrValue: document.getElementById("historyEntryInvoiceQrValue"),
    historyEntryInvoiceQrStatus: document.getElementById("historyEntryInvoiceQrStatus"),
    historyEntryQrScanButton: document.getElementById("historyEntryQrScanButton"),
    invoiceReviewDialog: document.getElementById("invoiceReviewDialog"),
    invoiceReviewForm: document.getElementById("invoiceReviewForm"),
    invoiceReviewContext: document.getElementById("invoiceReviewContext"),
    invoiceReviewSource: document.getElementById("invoiceReviewSource"),
    invoiceReviewMismatch: document.getElementById("invoiceReviewMismatch"),
    invoiceReviewPlate: document.getElementById("invoiceReviewPlate"),
    invoiceReviewOdometerKm: document.getElementById("invoiceReviewOdometerKm"),
    invoiceReviewSupplier: document.getElementById("invoiceReviewSupplier"),
    invoiceReviewNumber: document.getElementById("invoiceReviewNumber"),
    invoiceReviewDate: document.getElementById("invoiceReviewDate"),
    invoiceReviewTotal: document.getElementById("invoiceReviewTotal"),
    invoiceReviewWorkPerformed: document.getElementById("invoiceReviewWorkPerformed"),
    invoiceReviewComments: document.getElementById("invoiceReviewComments"),
    invoiceReviewRawDetails: document.getElementById("invoiceReviewRawDetails"),
    invoiceReviewRawText: document.getElementById("invoiceReviewRawText"),
    invoiceReviewError: document.getElementById("invoiceReviewError"),
    invoiceReviewKeepFileButton: document.getElementById("invoiceReviewKeepFileButton"),
    invoiceReviewSaveButton: document.getElementById("invoiceReviewSaveButton"),
    bikeDialog: document.getElementById("bikeDialog"),
    bikeForm: document.getElementById("bikeForm"),
    bikeDialogTitle: document.getElementById("bikeDialogTitle"),
    bikeId: document.getElementById("bikeId"),
    bikeName: document.getElementById("bikeName"),
    serviceInterval: document.getElementById("serviceInterval"),
    lastServiceKm: document.getElementById("lastServiceKm"),
    nextPreview: document.querySelector("#nextPreview strong"),
    bikeFormError: document.getElementById("bikeFormError"),
    serviceDialog: document.getElementById("serviceDialog"),
    serviceForm: document.getElementById("serviceForm"),
    serviceBikeId: document.getElementById("serviceBikeId"),
    serviceBikeName: document.getElementById("serviceBikeName"),
    serviceKm: document.getElementById("serviceKm"),
    serviceDate: document.getElementById("serviceDate"),
    serviceWorkshop: document.getElementById("serviceWorkshop"),
    serviceCost: document.getElementById("serviceCost"),
    serviceNotes: document.getElementById("serviceNotes"),
    serviceOilChanged: document.getElementById("serviceOilChanged"),
    serviceMajorService: document.getElementById("serviceMajorService"),
    serviceMajorHint: document.getElementById("serviceMajorHint"),
    serviceTaskInputs: document.querySelectorAll('[name="serviceTask"]'),
    serviceNextPreview: document.querySelector("#serviceNextPreview strong"),
    serviceFormError: document.getElementById("serviceFormError"),
    serviceMileageWarning: document.getElementById("serviceMileageWarning"),
    serviceInvoiceFile: document.getElementById("serviceInvoiceFile"),
    serviceInvoiceFileName: document.getElementById("serviceInvoiceFileName"),
    serviceInvoiceQrValue: document.getElementById("serviceInvoiceQrValue"),
    serviceInvoiceQrStatus: document.getElementById("serviceInvoiceQrStatus"),
    serviceQrScanButton: document.getElementById("serviceQrScanButton"),
    qrScannerDialog: document.getElementById("qrScannerDialog"),
    qrScannerForm: document.getElementById("qrScannerForm"),
    qrScannerVideo: document.getElementById("qrScannerVideo"),
    qrScannerStatus: document.getElementById("qrScannerStatus"),
    qrScannerError: document.getElementById("qrScannerError"),
    qrScannerManualButton: document.getElementById("qrScannerManualButton"),
    qrScannerCancelButton: document.getElementById("qrScannerCancelButton"),
    qrScannerCloseButton: document.getElementById("qrScannerCloseButton"),
    checkDialog: document.getElementById("checkDialog"),
    checkDialogForm: document.getElementById("checkDialogForm"),
    checkDialogBikeId: document.getElementById("checkDialogBikeId"),
    checkDialogBikeName: document.getElementById("checkDialogBikeName"),
    checkDialogKm: document.getElementById("checkDialogKm"),
    checkDialogError: document.getElementById("checkDialogError"),
    bikePickerDialog: document.getElementById("bikePickerDialog"),
    bikePickerSearch: document.getElementById("bikePickerSearch"),
    bikePickerList: document.getElementById("bikePickerList"),
    overviewDialog: document.getElementById("overviewDialog"),
    overviewDialogTitle: document.getElementById("overviewDialogTitle"),
    overviewDialogContext: document.getElementById("overviewDialogContext"),
    overviewDialogList: document.getElementById("overviewDialogList"),
    unlockDialog: document.getElementById("unlockDialog"),
    unlockForm: document.getElementById("unlockForm"),
    unlockPin: document.getElementById("unlockPin"),
    unlockError: document.getElementById("unlockError"),
    unlockSubmitButton: document.getElementById("unlockSubmitButton"),
    pinSettingsDialog: document.getElementById("pinSettingsDialog"),
    pinSettingsForm: document.getElementById("pinSettingsForm"),
    newPin: document.getElementById("newPin"),
    confirmPin: document.getElementById("confirmPin"),
    pinSettingsError: document.getElementById("pinSettingsError"),
    pinSettingsSubmitButton: document.getElementById("pinSettingsSubmitButton"),
    connectionSettingsButton: document.getElementById("connectionSettingsButton"),
    connectionSettingsDialog: document.getElementById("connectionSettingsDialog"),
    connectionSettingsForm: document.getElementById("connectionSettingsForm"),
    serverUrlInput: document.getElementById("serverUrlInput"),
    serverTestResult: document.getElementById("serverTestResult"),
    testServerButton: document.getElementById("testServerButton"),
    requestBackupButton: document.getElementById("requestBackupButton"),
    legacyImportButton: document.getElementById("legacyImportButton"),
    connectionSettingsError: document.getElementById("connectionSettingsError"),
    toast: document.getElementById("toast")
  };

  function returnToPortal(replace) {
    if (cloudSession) {
      if (replace) location.reload();
      else window.FleetCloudAccess.logout().catch(error => showToast(error.message));
      return;
    }
    const target = isEmbedded && window.parent !== window ? window.parent : window;
    if (replace) target.location.replace("./portal.html");
    else target.location.href = "./portal.html";
  }

  function loadSetting(key) {
    try { return localStorage.getItem(key) || ""; } catch (error) { return ""; }
  }

  function loadCachedUser() {
    try {
      const parsed = JSON.parse(localStorage.getItem(USER_CACHE) || "null");
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (error) { return null; }
  }

  function normalizedIso(value) {
    const parsed = new Date(value || "");
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : "";
  }

  function deletedHistoryIds(value) {
    if (!Array.isArray(value)) return [];
    return Array.from(new Set(value.map(function (id) { return String(id || "").trim().slice(0, 100); }).filter(Boolean))).slice(0, 500);
  }

  function historyStamp(entry) {
    return String(entry.updatedAt || entry.createdAt || (entry.date ? entry.date + "T00:00:00.000Z" : ""));
  }

  function correctedBikeMetrics(history, odometerFloorKm) {
    const entries = Array.isArray(history) ? history : [];
    const lastServiceKm = entries.reduce(function (highest, entry) {
      return entry.type === "service" && entry.oilChanged ? Math.max(highest, Number(entry.km) || 0) : highest;
    }, 0);
    const currentKm = entries.reduce(function (highest, entry) {
      return Math.max(highest, Number(entry.km) || 0);
    }, Math.max(lastServiceKm, Number(odometerFloorKm) || 0));
    const checks = entries.filter(function (entry) { return entry.type === "check"; })
      .map(function (entry) { return String(entry.date || ""); }).sort();
    return { lastServiceKm: lastServiceKm, currentKm: currentKm, lastCheckedAt: checks.pop() || "" };
  }

  function majorEntryMilestone(entry) {
    if (!entry || entry.type !== "service" || !entry.majorService) return 0;
    // The odometer reading at which the user marked the major service is the
    // baseline. It must not be rounded to the nearest 10,000 km.
    return Math.max(0, Math.round(Number(entry.km) || Number(entry.majorServiceMilestoneKm) || 0));
  }

  function deriveMajorTracking(history) {
    const completed = (Array.isArray(history) ? history : []).reduce(function (result, entry) {
      if (!entry || entry.type !== "service" || !entry.majorService) return result;
      const actualKm = majorEntryMilestone(entry);
      const stamp = historyStamp(entry);
      if (!result.recorded || actualKm > result.actualKm || (actualKm === result.actualKm && stamp >= result.stamp)) {
        return { recorded: true, actualKm: actualKm, stamp: stamp };
      }
      return result;
    }, { recorded: false, actualKm: 0, stamp: "" });
    const nextMajorServiceKm = completed.recorded ? completed.actualKm + MAJOR_SERVICE_INTERVAL_KM : 0;
    return {
      hasMajorService: completed.recorded,
      lastMajorServiceKm: completed.actualKm,
      lastMajorServiceMilestoneKm: completed.actualKm,
      // Kept as a compatibility field for older snapshots. It is no longer
      // used to create an alert; only a real major-service history entry does.
      pendingMajorServiceKm: 0,
      nextMajorServiceKm: nextMajorServiceKm,
      majorServiceTargetKm: nextMajorServiceKm
    };
  }

  function refreshMajorTracking(bike) {
    const tracking = deriveMajorTracking(bike.history);
    Object.keys(tracking).forEach(function (key) { bike[key] = tracking[key]; });
    return tracking;
  }

  function getMajorServicePlan(bike, serviceKm) {
    const tracking = Array.isArray(bike.history) ? deriveMajorTracking(bike.history) : bike;
    const referenceKm = Number.isFinite(Number(serviceKm)) ? Math.max(0, Math.round(Number(serviceKm))) : Number(bike.currentKm || 0);
    if (!tracking.hasMajorService) {
      return Object.assign({
        key: "untracked",
        label: "Δεν έχει καταχωρηθεί μεγάλο service",
        message: "Η μέτρηση των 10.000 χλμ. θα ξεκινήσει όταν δηλώσεις ότι έγινε μεγάλο service.",
        dueNow: false,
        atNextService: false,
        remainingKm: null
      }, tracking);
    }
    const remainingKm = tracking.nextMajorServiceKm - referenceKm;
    const dueNow = remainingKm <= 0;
    const atNextService = tracking.nextMajorServiceKm === Number(bike.nextServiceKm);
    const key = dueNow ? "due" : remainingKm <= WARNING_KM ? "soon" : "future";
    const label = dueNow ? "Μεγάλο service τώρα" : "Μεγάλο service στα " + formatKm(tracking.nextMajorServiceKm);
    const message = dueNow
      ? "Έφτασε η μέτρηση των 10.000 χλμ. από το τελευταίο μεγάλο service στα " + formatKm(tracking.lastMajorServiceKm) + "."
      : "Απομένουν " + formatKm(remainingKm) + " χλμ. από το τελευταίο μεγάλο service στα " + formatKm(tracking.lastMajorServiceKm) + ".";
    return Object.assign({ key: key, label: label, message: message, dueNow: dueNow, atNextService: atNextService, remainingKm: remainingKm }, tracking);
  }

  function loadBikes() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]");
      if (!Array.isArray(parsed)) return [];
      return parsed.map(normalizeBike).filter(Boolean);
    } catch (error) {
      return [];
    }
  }

  function normalizeBike(bike) {
    if (!bike || !bike.id || !bike.name) return null;
    const intervalKm = Math.max(1, Math.round(Number(bike.intervalKm) || 1));
    const maintenancePlans = window.FleetServiceModel ? window.FleetServiceModel.plans(bike.maintenancePlans) : [];
    const historyRestores=window.FleetOperationsModel?.lifecycle(bike.historyRestores)||[],historyDeletes=window.FleetOperationsModel?.lifecycle(bike.historyDeletes)||[];
    const historyDeletedIds = window.FleetOperationsModel?window.FleetOperationsModel.deletedIds(deletedHistoryIds(bike.historyDeletedIds),historyRestores,historyDeletes):deletedHistoryIds(bike.historyDeletedIds);
    const deleted = new Set(historyDeletedIds);
    const history = Array.isArray(bike.history)
      ? bike.history.slice(0, 500).map(function (entry) {
          const notes = String(entry.notes || "");
          const tasks = Array.isArray(entry.tasks)
            ? entry.tasks.map(function (task) { return String(task).trim(); }).filter(Boolean).slice(0, 5120)
            : (entry.type === "check" || !notes ? [] : notes.split(/\r?\n|,|•/).map(function (task) { return task.trim(); }).filter(Boolean).slice(0, 5120));
          const type = entry.type === "check" ? "check" : "service";
          const majorService = type === "service" && (typeof entry.majorService === "boolean"
            ? entry.majorService
            : tasks.some(function (task) { return /μεγάλ(?:ο|ου)\s+(?:σέρβις|service)/i.test(task); }));
          if (majorService && !tasks.some(function (task) { return task === "Μεγάλο service"; })) {
            tasks.unshift("Μεγάλο service");
            if (tasks.length > 5120) tasks.pop();
          }
          const normalized = {
            id: entry.id || uid(),
            ...(cloudSession && Number.isSafeInteger(entry.cloudRevision) ? { cloudRevision: entry.cloudRevision } : {}),
            type: type,
            km: Math.max(0, Math.round(Number(entry.km) || 0)),
            date: entry.date || today(),
            notes: notes,
            appointmentId:String(entry.appointmentId||'').slice(0,100),
            reviewJournal: window.FleetServiceModel ? window.FleetServiceModel.journal(entry.reviewJournal) : [],
            invoiceExpectation: window.FleetServiceModel ? window.FleetServiceModel.expectation(entry.invoiceExpectation) : null,
            kmAcknowledgments: window.FleetServiceModel ? window.FleetServiceModel.kmAcknowledgments(entry.kmAcknowledgments) : [],
            tasks: tasks,
            workshop: String(entry.workshop || "").trim().slice(0, 120),
            cost: String(entry.cost == null ? (entry.serviceCost || "") : entry.cost).trim().slice(0, 60),
            oilChanged: typeof entry.oilChanged === "boolean"
              ? entry.oilChanged
              : (entry.type !== "check" && (notes === "Αρχική καταχώρηση" || /λάδι/i.test(notes))),
            majorService: majorService,
            majorServiceMilestoneKm: majorService
              ? Math.max(0, Math.round(Number(entry.km) || Number(entry.majorServiceMilestoneKm) || 0))
              : 0,
            attachments: Array.isArray(entry.attachments) ? entry.attachments.map(function (file) {
              return {
                id: String(file.id || ""),
                key: String(file.key || ""),
                name: String(file.name || "τιμολόγιο"),
                uploadId: String(file.uploadId || ""),
                contentType: String(file.contentType || "application/octet-stream"),
                size: Math.max(0, Number(file.size) || 0),
                uploadedAt: normalizedIso(file.uploadedAt),
                qrValue: String(file.qrValue || file.qrUrl || "").trim().slice(0, 4000),
                qrUrl: String(file.qrUrl || (String(file.qrValue || "").trim().match(/^https?:\/\//i) ? file.qrValue : "")).trim().slice(0, 2000),
                renderJobId: String(file.renderJobId || "").trim().slice(0, 120),
                sourcePhoto: window.FleetServiceModel.sourcePhoto(file.sourcePhoto),
                ocrError: String(file.ocrError || "").trim().slice(0, 500),
                reviewSeenAt: normalizedIso(file.reviewSeenAt),
                ocr: file.ocr && typeof file.ocr === "object" ? file.ocr : null
              };
            }).filter(function (file) { return file.id && file.key; }).slice(0, 10) : [],
            invoiceData: entry.invoiceData && typeof entry.invoiceData === "object" ? normalizeInvoiceData(entry.invoiceData) : null,
            createdAt: normalizedIso(entry.createdAt),
            updatedAt: normalizedIso(entry.updatedAt) || normalizedIso(entry.createdAt)
          };
          if (cloudSession && normalized.cloudRevision) {
            normalized.cloudBasis = entry.cloudBasis ?? JSON.stringify(compactCloudHistory(normalized));
          }
          return normalized;
        }).filter(function (entry) { return !deleted.has(entry.id); })
      : [];
    const historyCorrectedAt = normalizedIso(bike.historyCorrectedAt);
    const odometerFloorKm = Math.max(0, Math.round(Number(bike.odometerFloorKm) || 0));
    const oilHistoryKm = history.reduce(function (highest, entry) {
      return entry.type === "service" && entry.oilChanged ? Math.max(highest, entry.km) : highest;
    }, 0);
    const corrected = correctedBikeMetrics(history, odometerFloorKm);
    const lastServiceKm = historyCorrectedAt
      ? corrected.lastServiceKm
      : Math.max(0, Math.round(Number(bike.lastServiceKm) || 0), oilHistoryKm);
    const currentKm = historyCorrectedAt
      ? Math.max(lastServiceKm, corrected.currentKm)
      : Math.max(lastServiceKm, Math.round(Number(bike.currentKm === undefined ? lastServiceKm : bike.currentKm) || 0));
    const nextServiceKm = lastServiceKm + intervalKm;

    const majorTracking = deriveMajorTracking(history);
    return {
      id: bike.id,
      ...(cloudSession && Number.isSafeInteger(bike.cloudRevision) ? { cloudRevision: bike.cloudRevision } : {}),
      ...(cloudSession ? { cloudNotesBasis: bike.cloudNotesBasis ?? JSON.stringify(window.FleetOperationsModel?.nextServiceNotes(bike.nextServiceNotes) || []) } : {}),
      name: String(bike.name),
      maintenancePlans: maintenancePlans,
      serviceAppointments:window.FleetOperationsModel?.appointments(bike.serviceAppointments)||[],
      nextServiceNotes:window.FleetOperationsModel?.nextServiceNotes(bike.nextServiceNotes)||[],
      historyRestores,historyDeletes,
      intervalKm: intervalKm,
      lastServiceKm: lastServiceKm,
      currentKm: currentKm,
      nextServiceKm: nextServiceKm,
      lastCheckedAt: historyCorrectedAt ? corrected.lastCheckedAt : bike.lastCheckedAt || "",
      createdAt: bike.createdAt || new Date().toISOString(),
      updatedAt: bike.updatedAt || new Date().toISOString(),
      history: history,
      historyDeletedIds: historyDeletedIds,
      historyCorrectedAt: historyCorrectedAt,
      odometerFloorKm: odometerFloorKm,
      hasMajorService: majorTracking.hasMajorService,
      lastMajorServiceKm: majorTracking.lastMajorServiceKm,
      lastMajorServiceMilestoneKm: majorTracking.lastMajorServiceMilestoneKm,
      pendingMajorServiceKm: majorTracking.pendingMajorServiceKm,
      nextMajorServiceKm: majorTracking.nextMajorServiceKm,
      majorServiceTargetKm: majorTracking.majorServiceTargetKm
    };
  }

  function persistBikes(cacheOnly) {
    if(cacheOnly===true&&config.independent&&!pendingFleetChange){localStorage.setItem(STORAGE_KEY,'[]');return true;}
    const payload=JSON.stringify(projectedFleet ? bikes.filter(bike => dirtyBikeIds.has(String(bike.id))) : bikes);
    try { localStorage.setItem(STORAGE_KEY,payload); }
    catch(error){
      // Evict only reproducible read caches. Never delete fleet data, outbox,
      // credentials, drafts or uploaded files to make a write appear successful.
      if(!['QuotaExceededError','NS_ERROR_DOM_QUOTA_REACHED'].includes(error?.name)&&Number(error?.code)!==22)throw error;
      const disposable=[];
      for(let i=0;i<localStorage.length;i++){const key=localStorage.key(i);if(key?.startsWith('fleet-view-cache-v1:')||key?.startsWith('fleet-shared-read-v1:'))disposable.push(key);}
      disposable.forEach(key=>localStorage.removeItem(key));
      try { localStorage.setItem(STORAGE_KEY,payload); }
      catch(second){
        // A verified server read is usable even when the optional synchronous
        // browser cache is full. Local edits still require durable storage.
        if(cacheOnly===true&&!pendingFleetChange&&(['QuotaExceededError','NS_ERROR_DOM_QUOTA_REACHED'].includes(second?.name)||Number(second?.code)===22))return false;
        throw new Error('Δεν χώρεσε η καταχώρηση στην τοπική αποθήκευση. Τα προηγούμενα δεδομένα διατηρήθηκαν. Μην κάνεις εκκαθάριση δεδομένων της εφαρμογής.');
      }
    }
    return true;
  }

  function persistDirtyBikes() {
    pendingFleetChange = dirtyBikeIds.size > 0;
    try {
      if (pendingFleetChange) { localStorage.setItem(DIRTY_KEY, "1"); localStorage.setItem(DIRTY_BIKE_KEY, JSON.stringify(Array.from(dirtyBikeIds))); }
      else { localStorage.removeItem(DIRTY_KEY); localStorage.removeItem(DIRTY_BIKE_KEY); }
    } catch (error) {}
  }

  function saveBikes(shouldSync) {
    if (shouldSync !== false) {
      let previous = new Map();
      try { previous = config.independent?lastReadBikes:new Map(JSON.parse(localStorage.getItem(STORAGE_KEY) || "[]").map(bike => [String(bike.id), JSON.stringify(bike)])); } catch (error) {}
      bikes.forEach(bike => { if (previous.get(String(bike.id)) !== JSON.stringify(bike)) dirtyBikeIds.add(String(bike.id)); });
      persistDirtyBikes();
    }
    persistBikes();
    if (shouldSync !== false) scheduleSync();
  }

  function mergeBikeRecords(first, second) {
    const firstTime = new Date(first.updatedAt || 0).getTime() || 0;
    const secondTime = new Date(second.updatedAt || 0).getTime() || 0;
    const latest = secondTime >= firstTime ? second : first;
    const historyRestores=window.FleetOperationsModel?.mergeLifecycle(first.historyRestores,second.historyRestores)||[],historyDeletes=window.FleetOperationsModel?.mergeLifecycle(first.historyDeletes,second.historyDeletes)||[];
    const historyDeletedIds = window.FleetOperationsModel?window.FleetOperationsModel.deletedIds((first.historyDeletedIds||[]).concat(second.historyDeletedIds||[]),historyRestores,historyDeletes):deletedHistoryIds((first.historyDeletedIds || []).concat(second.historyDeletedIds || []));
    const deleted = new Set(historyDeletedIds);
    const historyMap = new Map();
    (first.history || []).concat(second.history || []).forEach(function (entry) {
      const existing = historyMap.get(entry.id);
      if (!existing) historyMap.set(entry.id,entry);
      else if(historyStamp(entry)>=historyStamp(existing))historyMap.set(entry.id,Object.assign({},entry,{
        attachments:window.FleetServiceModel.preserveInvoiceFiles(entry.attachments,existing.attachments),
        appointmentId:entry.appointmentId||existing.appointmentId,
        invoiceExpectation:entry.invoiceExpectation||existing.invoiceExpectation,
        kmAcknowledgments:window.FleetServiceModel?window.FleetServiceModel.kmAcknowledgments((existing.kmAcknowledgments||[]).concat(entry.kmAcknowledgments||[]).filter((v,i,a)=>a.map(x=>x.signature).lastIndexOf(v.signature)===i)):[],
        reviewJournal:entry.reviewJournal?.length?entry.reviewJournal:existing.reviewJournal
      }));
    });
    const history = Array.from(historyMap.values()).filter(function (entry) { return !deleted.has(entry.id); }).sort(function (a, b) {
      return String(b.date).localeCompare(String(a.date)) || String(b.id).localeCompare(String(a.id));
    }).slice(0, 500);
    const serviceHistoryKm = history.reduce(function (highest, entry) {
      return entry.type === "service" && entry.oilChanged ? Math.max(highest, Number(entry.km) || 0) : highest;
    }, 0);
    const correctionTimes = [first.historyCorrectedAt || "", second.historyCorrectedAt || ""].sort();
    const historyCorrectedAt = correctionTimes.pop() || "";
    const odometerFloorKm = Math.max(Number(first.odometerFloorKm) || 0, Number(second.odometerFloorKm) || 0);
    const corrected = correctedBikeMetrics(history, odometerFloorKm);
    const lastServiceKm = historyCorrectedAt
      ? corrected.lastServiceKm
      : Math.max(Number(first.lastServiceKm) || 0, Number(second.lastServiceKm) || 0, serviceHistoryKm);
    return normalizeBike(Object.assign({}, latest, {
      historyRestores,historyDeletes,serviceAppointments:window.FleetOperationsModel?.appointments((first.serviceAppointments||[]).concat(second.serviceAppointments||[]))||[],
      nextServiceNotes:window.FleetOperationsModel?.nextServiceNotes((first.nextServiceNotes||[]).concat(second.nextServiceNotes||[]))||[],
      lastServiceKm: lastServiceKm,
      currentKm: historyCorrectedAt ? corrected.currentKm : Math.max(Number(first.currentKm) || 0, Number(second.currentKm) || 0, lastServiceKm),
      nextServiceKm: lastServiceKm + Number(latest.intervalKm),
      lastCheckedAt: historyCorrectedAt ? corrected.lastCheckedAt : [first.lastCheckedAt || "", second.lastCheckedAt || ""].sort().pop(),
      createdAt: [first.createdAt, second.createdAt].filter(Boolean).sort()[0],
      updatedAt: [first.updatedAt, second.updatedAt].filter(Boolean).sort().pop(),
      history: history,
      historyDeletedIds: historyDeletedIds,
      historyCorrectedAt: historyCorrectedAt,
      odometerFloorKm: odometerFloorKm
    }));
  }

  function mergeFleets(localBikes, remoteBikes) {
    const merged = new Map();
    localBikes.forEach(function (bike) { merged.set(bike.id, normalizeBike(bike)); });
    remoteBikes.forEach(function (bike) {
      const normalized = normalizeBike(bike);
      if (!normalized) return;
      const current = merged.get(normalized.id);
      merged.set(normalized.id, current ? mergeBikeRecords(current, normalized) : normalized);
    });
    return Array.from(merged.values()).filter(Boolean).slice(0, MAX_BIKES);
  }

  function setSyncState(state, message) {
    elements.syncIndicator.className = "sync-indicator " + state;
    try{if(state==="synced")localStorage.setItem("fleet-last-successful-sync",new Date().toISOString());
      const last=localStorage.getItem("fleet-last-successful-sync");if(last&&state!=="syncing")message+=" · "+new Intl.DateTimeFormat("el-GR",{hour:"2-digit",minute:"2-digit"}).format(new Date(last));
    }catch(error){}
    elements.syncStatus.textContent = message;
    elements.syncIndicator.title = message;
  }

  function fleetLoading(message, failed) {
    let notice = document.getElementById("fleetLoadNotice");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "fleetLoadNotice";
      notice.className = "fleet-load-notice";
      notice.setAttribute("role", "status");
      const text = document.createElement("span"), retry = document.createElement("button");
      retry.type = "button"; retry.className = "secondary-button";
      retry.textContent = "Νέα προσπάθεια"; retry.onclick = () => syncNow();
      notice.append(text, retry);
      const intro=elements.homeView.querySelector(".fleet-page-intro");
      if(intro)intro.after(notice);else elements.homeView.prepend(notice);
    }
    notice.hidden = !message;
    notice.querySelector("span").textContent = message || "";
    notice.querySelector("button").hidden = !failed;
    notice.querySelector("button").onclick = () => syncNow();
    notice.classList.toggle("has-error", Boolean(failed));
    if (!fleetLoaded && !bikes.length) {
      for (const id of ["bikeCount", "healthyCount", "attentionCount", "overdueCount"]) elements[id].textContent = "—";
      elements.emptyState.classList.add("is-hidden");
      if(elements.listStatus)elements.listStatus.textContent=failed?"Η λίστα δεν φορτώθηκε":"Φόρτωση…";
    }
  }

  function renderAccessState() {
    if (cloudSession) {
      elements.webAccessLabel.textContent = "Αποσύνδεση";
      elements.webAccessButton.setAttribute("aria-label", "Αποσύνδεση");
      elements.webAccessButton.classList.add("unlocked");
      elements.downloadApkButton.classList.add("is-hidden");
      elements.pinSettingsButton.classList.add("is-hidden");
      elements.connectionSettingsButton.classList.add("is-hidden");
      return;
    }
    if (isEmbedded) {
      elements.webAccessButton.classList.add("is-hidden");
      elements.downloadApkButton.classList.add("is-hidden");
      elements.installButton.classList.add("is-hidden");
      elements.pinSettingsButton.classList.add("is-hidden");
      elements.connectionSettingsButton.classList.add("is-hidden");
      return;
    }
    if (isAndroidApp) {
      elements.webAccessButton.classList.remove("is-hidden");
      elements.downloadApkButton.classList.add("is-hidden");
      elements.pinSettingsButton.classList.add("is-hidden");
      elements.connectionSettingsButton.classList.toggle("is-hidden", !webToken);
      elements.webAccessButton.classList.toggle("unlocked", Boolean(webToken));
      elements.webAccessLabel.textContent = webToken ? "Admin Panel" : "Σύνδεση";
      return;
    }
    elements.pinSettingsButton.classList.add("is-hidden");
    elements.connectionSettingsButton.classList.add("is-hidden");
    elements.webAccessButton.classList.remove("is-hidden");
    elements.downloadApkButton.classList.toggle("is-hidden", !webToken);
    elements.webAccessButton.classList.toggle("unlocked", Boolean(webToken));
    elements.webAccessLabel.textContent = webToken ? "Admin Panel" : "Σύνδεση";
    elements.webAccessButton.setAttribute(
      "aria-label",
      webToken ? "Επιστροφή στο Admin Panel" : "Σύνδεση στο Fleet Control"
    );
  }

  function requestHeaders(includeWriteCredentials, adminPin) {
    const headers = { "Content-Type": "application/json" };
    if (cloudSession) {
      if (includeWriteCredentials) headers["X-Fleet-CSRF"] = webToken;
      return headers;
    }
    if (includeWriteCredentials && webToken) headers.Authorization = "Bearer " + webToken;
    if (includeWriteCredentials && adminPin) headers["X-Admin-Pin"] = adminPin;
    return headers;
  }

  function updateInvoiceFileName(input, target) {
    if (!input || !target) return;
    const files = selectedInvoiceFiles(input);
    const buttonLabel = input.closest(".invoice-picker")?.querySelector(".invoice-picker-button span");
    if (!files.length) {
      target.textContent = "Δεν έχει επιλεγεί αρχείο";
      target.classList.remove("has-file");
      if (buttonLabel) buttonLabel.textContent = "Επίλεξε τιμολόγιο";
      return;
    }
    const sizeMb = files.reduce(function (total, file) { return total + Number(file.size || 0); }, 0) / (1024 * 1024);
    target.textContent = (files.length > 1 ? files.length + " τιμολόγια: " : "") + files.map(function (file) { return file.name; }).join(", ") + (sizeMb > 0 ? " · " + sizeMb.toFixed(2) + " MB" : "");
    target.classList.add("has-file");
    if (buttonLabel) buttonLabel.textContent = files.length > 1 ? "Αλλαγή τιμολογίων" : "Αλλαγή τιμολογίου";
  }

  function selectedInvoiceFiles(input) {
    return Array.from(input && (input.fleetDraftFiles || input.files) || []);
  }

  function invoiceSelectionError(entry, files, qrValue, allowQueued) {
    const existing = Array.isArray(entry && entry.attachments) ? entry.attachments : [];
    const qrUrl = normalizeQrUrl(qrValue);
    const duplicateQr = qrUrl && existing.some(function (file) { return normalizeQrUrl(file.qrUrl || file.qrValue) === qrUrl; });
    const additions = files.length || (normalizeQrValue(qrValue) && !duplicateQr ? 1 : 0);
    if (existing.length + additions > MAX_SERVICE_ATTACHMENTS) {
      return "Μπορείς να κρατήσεις έως " + MAX_SERVICE_ATTACHMENTS + " τιμολόγια σε ένα service. Υπάρχουν ήδη " + existing.length + ".";
    }
    if (additions && navigator.onLine === false && !allowQueued) return "Για την προσθήκη τιμολογίων χρειάζεται σύνδεση. Τα επιλεγμένα αρχεία παραμένουν εδώ για να ξαναδοκιμάσεις.";
    return "";
  }

  function normalizeQrValue(value) {
    return String(value || "").trim().slice(0, 4000);
  }

  function normalizeQrUrl(value) {
    const candidate = normalizeQrValue(value);
    try {
      const parsed = new URL(candidate);
      return ["http:", "https:"].includes(parsed.protocol) ? parsed.toString().slice(0, 2000) : "";
    } catch (error) {
      return "";
    }
  }

  function invoiceContextElements(context) {
    return context === "history"
      ? {
          input: elements.historyEntryInvoiceFile,
          qrInput: elements.historyEntryInvoiceQrValue,
          status: elements.historyEntryInvoiceQrStatus
        }
      : {
          input: elements.serviceInvoiceFile,
          qrInput: elements.serviceInvoiceQrValue,
          status: elements.serviceInvoiceQrStatus
        };
  }

  function setInvoiceQrStatus(context, value) {
    const target = invoiceContextElements(context);
    const qrUrl = normalizeQrUrl(value);
    if (target.qrInput) target.qrInput.value = qrUrl || normalizeQrValue(value);
    if (target.status) {
      target.status.textContent = qrUrl
        ? context === "history" ? "Το QR διαβάστηκε." : "✓ QR διαβάστηκε. Θα γίνει αυτόματη άντληση και, αν αποτύχει, μπορείς να ανεβάσεις φωτογραφία/PDF."
        : "";
      target.status.classList.toggle("has-qr", Boolean(qrUrl));
    }
  }

  function clearInvoiceQrStatus(context) {
    const target = invoiceContextElements(context);
    if (target.qrInput) target.qrInput.value = "";
    if (target.status) {
      target.status.textContent = "";
      target.status.classList.remove("has-qr");
    }
  }

  function invoiceLineText(value, limit) {
    const max = Number(limit) || 500;
    if (value == null) return "";
    if (typeof value === "string" || typeof value === "number") return stripInvoicePartCode(String(value).trim().slice(0, max));
    if (typeof value === "object" && !Array.isArray(value)) {
      const preferred = ["description", "name", "item", "text", "label", "title", "work", "service", "part", "product", "details", "value"];
      for (let i = 0; i < preferred.length; i += 1) {
        const key = preferred[i];
        if (value[key] != null && String(value[key]).trim()) return stripInvoicePartCode(String(value[key]).trim().slice(0, max));
      }
      try {
        return stripInvoicePartCode(Object.entries(value).filter(function (pair) { return pair[1] != null && String(pair[1]).trim(); }).map(function (pair) { return pair[0] + ": " + pair[1]; }).join(" · ").slice(0, max));
      } catch (error) { return ""; }
    }
    return stripInvoicePartCode(String(value).replace(/\[object Object\]/g, "").trim().slice(0, max));
  }

  function stopQrScanner(closeDialog) {
    if (qrScannerFrame) {
      cancelAnimationFrame(qrScannerFrame);
      qrScannerFrame = 0;
    }
    if (qrScannerStream) {
      qrScannerStream.getTracks().forEach(function (track) { track.stop(); });
      qrScannerStream = null;
    }
    if (elements.qrScannerVideo) elements.qrScannerVideo.srcObject = null;
    if (closeDialog && elements.qrScannerDialog && elements.qrScannerDialog.open) elements.qrScannerDialog.close();
  }

  function scanQrVideoFrame() {
    if (!qrScannerStream || !elements.qrScannerVideo || !elements.qrScannerDialog.open) return;
    const video = elements.qrScannerVideo;
    if (video.readyState < 2 || !video.videoWidth || !video.videoHeight) {
      qrScannerFrame = requestAnimationFrame(scanQrVideoFrame);
      return;
    }
    const maxSide = 1280;
    const scale = Math.min(1, maxSide / Math.max(video.videoWidth, video.videoHeight));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext("2d", { willReadFrequently: true });
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    try {
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = typeof window.jsQR === "function"
        ? window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" })
        : null;
      if (result && result.data) {
        const value = normalizeQrValue(result.data);
        setInvoiceQrStatus(qrScannerContext, value);
        stopQrScanner(true);
        if (qrScannerContext === "history") saveExistingServiceQr();
        else showToast("Το QR διαβάστηκε και το παράθυρο έκλεισε. Με την καταχώρηση θα ξεκινήσει η άντληση στο παρασκήνιο.");
        return;
      }
    } catch (error) {}
    qrScannerFrame = requestAnimationFrame(scanQrVideoFrame);
  }

  async function openQrScanner(context) {
    qrScannerContext = context === "history" ? "history" : "service";
    if (!elements.qrScannerDialog) return;
    stopQrScanner(false);
    elements.qrScannerStatus.textContent = "Ενεργοποίηση κάμερας…";
    elements.qrScannerError.textContent = "";
    if (!elements.qrScannerDialog.open) elements.qrScannerDialog.showModal();
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== "function") {
      elements.qrScannerStatus.textContent = "Η ζωντανή κάμερα δεν είναι διαθέσιμη εδώ.";
      elements.qrScannerError.textContent = "Χρησιμοποίησε «Χρήση φωτογραφίας/PDF» για να συνεχίσεις.";
      return;
    }
    try {
      qrScannerStream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } }
      });
      elements.qrScannerVideo.srcObject = qrScannerStream;
      await elements.qrScannerVideo.play();
      elements.qrScannerStatus.textContent = "Στρέψε την κάμερα στο QR του τιμολογίου.";
      qrScannerFrame = requestAnimationFrame(scanQrVideoFrame);
    } catch (error) {
      stopQrScanner(false);
      elements.qrScannerStatus.textContent = "Δεν ενεργοποιήθηκε η κάμερα.";
      elements.qrScannerError.textContent = "Έλεγξε την άδεια κάμερας ή χρησιμοποίησε φωτογραφία/PDF.";
    }
  }

  function openManualInvoicePicker() {
    const target = invoiceContextElements(qrScannerContext);
    stopQrScanner(true);
    if (target.input) target.input.click();
  }

  function normalizeInvoiceData(value) {
    if (!value || typeof value !== "object") return null;
    const result = {};
    ["supplier", "invoiceNumber", "invoiceDate", "mark", "plate", "odometerKm", "workPerformed", "comments", "laborAmount", "netAmount", "vatAmount", "totalAmount", "notes", "rawText", "source", "qrUrl", "confirmedAt", "reviewedBy", "reviewStatus", "ocrReprocessedAt", "ocrSource", "ocrFallbackUsed", "ocrFallbackReason", "ocrFallbackError", "localReadStatus", "localReadAt", "ocrConfidence", "qrJobId", "qrProcessingStatus", "qrProcessingStartedAt", "qrProcessingUpdatedAt", "qrProcessingError", "qrProcessingAttempts", "qrProcessingProgress", "qrProcessingStage", "reviewSeenAt", "plateResolution", "plateResolutionBikeId", "plateResolutionPlate", "plateResolutionRead", "correctedByUserAt", "serviceKmBeforeCorrection", "serviceKmAfterCorrection", "mileageResolution", "mileageResolutionEntryId", "mileageResolutionRead", "mileageResolutionServiceKm", "plateAutoCorrectedFrom", "confirmationMethod", "confirmationRuleVersion", "confirmationReason", "targetedOperationId", "lastReadFingerprint", "acknowledgedReadFingerprint", "lastReadCanonicalFingerprint", "acknowledgedReadCanonicalFingerprint", "lastReadFields", "acknowledgedReadFields", "reviewDocumentKey"].forEach(function (field) {
      if (value[field] != null && String(value[field]).trim()) result[field] = String(value[field]).trim().slice(0, ["rawText","workPerformed"].includes(field) ? 128000 : 2000);
    });
    ["analysisEngine","analysisVersion"].forEach(function(field){if(value[field])result[field]=String(value[field]).slice(0,100);});
    if(value.analysisCacheHit!=null)result.analysisCacheHit=value.analysisCacheHit===true||value.analysisCacheHit==="true";
    if(value.analysisDurationMs!=null)result.analysisDurationMs=Math.max(0,Math.min(600000,Number(value.analysisDurationMs)||0));
    if(value.analysisTimings&&typeof value.analysisTimings==="object")result.analysisTimings={...value.analysisTimings};
    if(value.fieldEvidence&&typeof value.fieldEvidence==="object")result.fieldEvidence={...value.fieldEvidence};
    if(Array.isArray(value.reviewIssues))result.reviewIssues=value.reviewIssues.slice(0,40).map(item=>({field:String(item.field||""),code:String(item.code||""),message:String(item.message||"").slice(0,400)}));
    if(value.textTruncated!=null)result.textTruncated=value.textTruncated===true;
    if(value.extractionChecks&&typeof value.extractionChecks==="object")result.extractionChecks=JSON.parse(JSON.stringify(value.extractionChecks));
    if (Array.isArray(value.parts)) result.parts = value.parts.map(function (part) { return invoiceLineText(part, 500); }).filter(Boolean).slice(0, 512);
    if (Array.isArray(value.lineItems)) result.lineItems = value.lineItems.map(function (part) { return invoiceLineText(part, 500); }).filter(Boolean).slice(0, 512);
    if (result.plate && !result.confirmedAt && !/^[ABEZHIKMNOPTYX]{3}[0-9]{3,4}$/.test(invoicePlateKey(result.plate))) delete result.plate;
    return Object.keys(result).length ? result : null;
  }

  function mergeInvoiceData(primary, fallback) {
    const first = normalizeInvoiceData(primary) || {};
    const second = normalizeInvoiceData(fallback) || {};
    const merged = { ...second, ...first };
    ["supplier", "invoiceNumber", "invoiceDate", "mark", "plate", "odometerKm", "workPerformed", "comments", "laborAmount", "netAmount", "vatAmount", "totalAmount", "notes", "rawText", "source", "qrUrl", "confirmedAt", "reviewedBy", "reviewStatus", "ocrReprocessedAt", "ocrSource", "ocrFallbackUsed", "ocrFallbackReason", "ocrFallbackError", "localReadStatus", "localReadAt", "ocrConfidence", "qrJobId", "qrProcessingStatus", "qrProcessingStartedAt", "qrProcessingUpdatedAt", "qrProcessingError", "qrProcessingAttempts", "qrProcessingProgress", "qrProcessingStage", "reviewSeenAt", "plateResolution", "plateResolutionBikeId", "plateResolutionPlate", "plateResolutionRead", "correctedByUserAt", "serviceKmBeforeCorrection", "serviceKmAfterCorrection", "mileageResolution", "mileageResolutionEntryId", "mileageResolutionRead", "mileageResolutionServiceKm", "plateAutoCorrectedFrom", "confirmationMethod", "confirmationRuleVersion", "confirmationReason", "targetedOperationId", "lastReadFingerprint", "acknowledgedReadFingerprint", "lastReadCanonicalFingerprint", "acknowledgedReadCanonicalFingerprint", "lastReadFields", "acknowledgedReadFields", "reviewDocumentKey"].forEach(function (field) {
      if (!String(first[field] || "").trim() && String(second[field] || "").trim()) merged[field] = second[field];
    });
    if (!Array.isArray(first.parts) && Array.isArray(second.parts)) merged.parts = second.parts;
    if (!Array.isArray(first.lineItems) && Array.isArray(second.lineItems)) merged.lineItems = second.lineItems;
    return normalizeInvoiceData(merged);
  }

  function invoiceDataFromAttachment(attachment) {
    if (!attachment) return null;
    const ocr = normalizeInvoiceData(attachment.ocr) || {};
    const qr = normalizeInvoiceData(attachment.qrData) || {};
    const merged = mergeInvoiceData(ocr, qr) || {};
    if (!merged.qrUrl && attachment.qrUrl) merged.qrUrl = attachment.qrUrl;
    if (!merged.source) merged.source = attachment.qrUrl ? "qr+ocr" : "ocr";
    return normalizeInvoiceData(merged);
  }

  function ensureAttachmentQr(attachment, qrValue) {
    if (!attachment) return attachment;
    const value = normalizeQrValue(qrValue || attachment.qrValue || attachment.qrUrl || (attachment.ocr && attachment.ocr.qrUrl));
    const url = normalizeQrUrl(attachment.qrUrl || value);
    if (value) attachment.qrValue = value;
    if (url) attachment.qrUrl = url;
    if (attachment.ocr && url && !attachment.ocr.qrUrl) attachment.ocr.qrUrl = url;
    return attachment;
  }

  function invoiceDataForEntry(entry) {
    if (!entry) return null;
    let merged = normalizeInvoiceData(entry.invoiceData) || null;
    (Array.isArray(entry.attachments) ? entry.attachments : []).forEach(function (file) {
      const attachmentData = invoiceDataFromAttachment(file);
      if (attachmentData) merged = mergeInvoiceData(merged, attachmentData);
    });
    return merged;
  }

  function serviceSupplier(entry) {
    const data = invoiceDataForEntry(entry) || {};
    if (data.supplier) return { label: "Προμηθευτής", value: data.supplier };
    if (entry && entry.workshop) return { label: "Συνεργείο", value: entry.workshop };
    return null;
  }

  function splitImportedWork(value, structured) {
    return String(value || "")
      .split(structured?/\r?\n|\s*[•;]+\s*/:/\r?\n|\s*[•;]+\s*|\s*,\s*/)
      .map(function (part) { return part.trim(); })
      .filter(Boolean)
      .slice(0, 512);
  }

  function cleanInvoiceWorkText(value) {
    const text = String(value || "");
    const folded = text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const match = /οροι\s+πληρωμης|τροπος\s+πληρωμης|πληρωμης\s+συναλλαγης|τοις\s+μετρητοις|payment\s+terms|cash\s+payment/.exec(folded);
    if (!match) return text.trim();
    // Convert the folded index back to the original, preserving Greek accents.
    let index = 0, length = 0;
    for (const letter of text) { if (length >= match.index) break; index += letter.length; length += letter.normalize("NFD").replace(/[\u0300-\u036f]/g, "").length; }
    return text.slice(0, index).replace(/[\s:;·—–-]+$/, "").trim();
  }

  function invoiceWorkItems(data) {
    const values = [];
    values.push.apply(values, splitImportedWork(data && data.workPerformed,Boolean(data?.lineItems?.length)));
    if (Array.isArray(data && data.lineItems)) values.push.apply(values, data.lineItems);
    if (Array.isArray(data && data.parts)) values.push.apply(values, data.parts);
    const result=[],seen=new Set();
    for(const item of values){const text=cleanInvoiceWorkText(invoiceLineText(item,500)),key=taskKey(text);if(!key||seen.has(key))continue;seen.add(key);result.push(text);if(result.length>=512)break;}
    return result;
  }

  function taskKey(value) {
    return String(value || "").toLocaleLowerCase("el")
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9α-ω]+/g, "");
  }

  function isOilTask(value) { return window.FleetServiceModel.isOilTask(value); }

  function mergeServiceTasks(existing, imported) {
    const result = [], keys = new Set();
    let oilIndex = -1;
    const oilDetail = function (value) {
      return String(value || "")
        .replace(/\b(change|changed|replacement|replace)\s+oil(s)?\b/ig, "")
        .replace(/\b(oil|ladi)\s+change\b/ig, "")
        .replace(/αλλαγ(?:η|ή)\s+λαδι(?:ών|ων|α)/ig, "")
        .replace(/λαδι(?:ών|ων|α)/ig, "")
        .replace(/[–—:;,·]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    };
    const add = function (raw) {
      const task = cleanInvoiceWorkText(invoiceLineText(raw, 500));
      if (!task) return;
      if (isOilTask(task) && oilIndex >= 0) {
        const current = result[oilIndex];
        const currentDetail = oilDetail(current);
        const nextDetail = oilDetail(task);
        const detail = currentDetail.length >= nextDetail.length ? currentDetail : nextDetail;
        keys.delete(taskKey(result[oilIndex]));
        result[oilIndex] = (detail ? "Αλλαγή λαδιών — " + detail : "Αλλαγή λαδιών").slice(0, 180);
        keys.add(taskKey(result[oilIndex]));
        return;
      }
      const key = taskKey(task);
      if (!key || keys.has(key)) return;
      keys.add(key);
      if (isOilTask(task)) oilIndex=result.length;
      result.push(task);
    };
    (Array.isArray(existing) ? existing : []).forEach(add);
    (Array.isArray(imported) ? imported : []).forEach(add);
    return result.slice(0, 5120);
  }

  function appendInvoiceWork(entry, data) {
    const existing = Array.isArray(entry && entry.tasks)
      ? entry.tasks
      : splitImportedWork(entry && entry.notes);
    entry.tasks = mergeServiceTasks(existing, invoiceWorkItems(data));
    entry.notes = entry.tasks.join("\n");
  }

  function serviceTasksForEntry(entry) {
    if (!entry || entry.type === "check") return [];
    const existing = Array.isArray(entry.tasks) ? entry.tasks : splitImportedWork(entry.notes);
    return mergeServiceTasks(existing, invoiceWorkItems(invoiceDataForEntry(entry)));
  }

  function historyEntriesForDisplay(entries) {
    return (Array.isArray(entries) ? entries : []).slice().sort(function (left, right) {
      const leftService = left && left.type !== "check";
      const rightService = right && right.type !== "check";
      if (leftService && rightService) {
        const leftKm = Number(left.km) || parseInvoiceKm((invoiceDataForEntry(left) || {}).odometerKm) || 0;
        const rightKm = Number(right.km) || parseInvoiceKm((invoiceDataForEntry(right) || {}).odometerKm) || 0;
        const kmDifference = rightKm - leftKm;
        if (kmDifference) return kmDifference;
      }
      const rightDate = String((right && (right.date || right.createdAt)) || "");
      const leftDate = String((left && (left.date || left.createdAt)) || "");
      return rightDate.localeCompare(leftDate);
    });
  }

  function parseInvoiceKm(value) {
    const digits = String(value || "").replace(/[^0-9]/g, "");
    const parsed = Number(digits);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
  }

  function compactInvoicePlate(value) {
    return String(value || "").trim().toLocaleUpperCase("el")
      .replace(/[\s_]+/g, "-")
      .replace(/[^A-Z0-9Α-ΩΆΈΉΊΌΎΏΪΫ-]+/g, "")
      .replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "ΜΗΧΑΝΑΚΙ";
  }

  function invoiceDateForName(value, fallback) {
    const candidate = String(value || "").trim();
    const iso = candidate.slice(0, 10);
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    const match = candidate.match(/(^|\D)(\d{1,2})[./-](\d{1,2})[./-](\d{4})(?:\D|$)/);
    if (match) return match[4] + "-" + String(match[3]).padStart(2, "0") + "-" + String(match[2]).padStart(2, "0");
    return /^\d{4}-\d{2}-\d{2}$/.test(String(fallback || "")) ? fallback : today();
  }

  function invoiceDisplayName(bike, data, entry, fallback) {
    const plate = compactInvoicePlate(bike && bike.name || (data && data.plate) || "ΜΗΧΑΝΑΚΙ");
    const date = invoiceDateForName(data && data.invoiceDate, entry && entry.date);
    const candidate = plate + "_" + date + ".pdf";
    const attachments = Array.isArray(entry && entry.attachments) ? entry.attachments : [];
    const taken = new Set(attachments.filter(function (item) { return String(item.key || "") !== String(fallback && fallback.key || ""); }).map(function (item) { return String(item.name || "").toLocaleLowerCase("el"); }));
    if (!taken.has(candidate.toLocaleLowerCase("el"))) return candidate;
    for (let index = 2; index <= 99; index += 1) {
      const next = plate + "_" + date + "_" + index + ".pdf";
      if (!taken.has(next.toLocaleLowerCase("el"))) return next;
    }
    return plate + "_" + date + "_" + Date.now() + ".pdf";
  }

  function invoicePlateKey(value) {
    const greek = "ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ";
    const latin = "ABEZHIKMNOPTYX";
    return String(value || "").normalize("NFKC").toUpperCase().normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[ΑΒΕΖΗΙΚΜΝΟΡΤΥΧ]/g, (letter) => latin.charAt(greek.indexOf(letter)))
      .replace(/[^A-Z0-9Α-Ω]/g, "");
  }

  function invoiceWarnings(bike, entry, data) {
    const warnings = [];
    const invoicePlate = invoicePlateKey(data && data.plate);
    const selectedPlate = invoicePlateKey(bike && bike.name);
    const plateResolved = data && data.confirmedAt && data.plateResolution === "kept-current" &&
      data.plateResolutionBikeId === String(bike && bike.id) && data.plateResolutionPlate === selectedPlate && data.plateResolutionRead === invoicePlate;
    if (data && data.plate && bike && bike.name && invoicePlate !== selectedPlate && !plateResolved) {
      warnings.push("Η πινακίδα του τιμολογίου (" + data.plate + ") δεν ταιριάζει με το επιλεγμένο μηχανάκι (" + bike.name + ").");
    }
    const invoiceKm = parseInvoiceKm(data && data.odometerKm);
    const serviceKm = Math.round(Number(entry && entry.km) || 0);
    if (invoiceKm && invoiceKm !== serviceKm && !(window.FleetServiceModel && window.FleetServiceModel.resolved(entry, data))) {
      warnings.push("Τα χιλιόμετρα του τιμολογίου (" + formatKm(invoiceKm) + ") διαφέρουν από την καταχώρηση service (" + formatKm(serviceKm) + ").");
    }
    return warnings;
  }

  function applyInvoiceReviewToEntry(bike, entry, attachment, reviewData) {
    const data = mergeInvoiceData(reviewData, attachment ? attachment.ocr : entry && entry.invoiceData);
    if (!bike || !entry || !data) return;
    if(reviewData.userReviewIntent)for(const field of ["supplier","invoiceNumber","invoiceDate","plate","odometerKm","totalAmount","netAmount","vatAmount","workPerformed","comments"])if(Object.hasOwn(reviewData,field))data[field]=String(reviewData[field]||"");
    const now = new Date().toISOString();
    const beforeReview = window.FleetServiceModel && window.FleetServiceModel.state(entry, attachment ? invoiceDataFromAttachment(attachment) : entry.invoiceData);
    if (reviewData.applyServiceKmCorrection === true && data.confirmedAt && data.serviceKmAfterCorrection && Number(data.serviceKmBeforeCorrection) === Number(entry.km)) {
      entry.km = parseInvoiceKm(data.serviceKmAfterCorrection);
      bike.historyCorrectedAt = now;
      recalculateCorrectedBike(bike);
    }
    appendInvoiceWork(entry, data);
    entry.invoiceData = data;
    if (data.supplier) entry.workshop = data.supplier;
    if (attachment) {
      attachment.ocr = reviewData.userReviewIntent ? Object.assign({},data) : mergeInvoiceData(data, attachment.ocr);
      attachment.qrData = data;
      if (data.qrUrl) attachment.qrUrl = data.qrUrl;
      attachment.name = invoiceDisplayName(bike, data, entry, attachment);
      ensureAttachmentQr(attachment, data.qrUrl);
    }
    if (reviewData.userReviewIntent && window.FleetServiceModel) window.FleetServiceModel.decision(entry, attachment ? attachment.key : "local", beforeReview, data, currentUser && currentUser.username, now, false);
    entry.updatedAt = now;
    bike.updatedAt = now;
    refreshMajorTracking(bike);
  }

  function canManageHistory() {
    if (!currentUser || !["owner", "manager", "fleet_manager"].includes(String(currentUser.role || ""))) return false;
    const permissions = Array.isArray(currentUser.permissions) ? currentUser.permissions : [];
    return permissions.includes("*") || permissions.includes("fleet.manage");
  }

  function renderArchiveAccess() {
    const visible = canManageHistory();
    if (elements.archivedBikesSection) elements.archivedBikesSection.classList.toggle("is-hidden", !visible);
    if (elements.detailArchiveButton) elements.detailArchiveButton.classList.toggle("is-hidden", !visible || !activeBikeId);
  }

  async function loadArchivedBikes() {
    if (!canManageHistory() || navigator.onLine === false) return;
    if (elements.refreshArchivedButton) {
      elements.refreshArchivedButton.disabled = true;
      elements.refreshArchivedButton.textContent = "Φόρτωση…";
    }
    try {
      const response = await fetch(apiBase + "/api/admin/vehicles/archived", {
        headers: requestHeaders(true), cache: "no-store"
      });
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload.error || "Δεν φορτώθηκαν τα διαγραμμένα μηχανάκια.");
      archivedBikes = Array.isArray(payload.vehicles) ? payload.vehicles : [];
      if (elements.archivedBikeList) {
        elements.archivedBikeList.innerHTML = archivedBikes.length ? archivedBikes.map(function (bike) {
          return '<article class="archived-bike-row"><div><strong>' + escapeHtml(bike.name) + '</strong><small>' + formatKm(bike.odometer) + ' · διαγράφηκε ' + escapeHtml(formatDate(bike.archivedAt)) + '</small>' + (bike.reason ? '<small>' + escapeHtml(bike.reason) + '</small>' : '') + '</div><button class="secondary-action compact-action" type="button" data-restore-bike="' + escapeHtml(bike.id) + '">Ανάκτηση</button></article>';
        }).join("") : '<p class="archived-empty">Δεν υπάρχουν διαγραμμένα μηχανάκια.</p>';
      }
    } catch (error) {
      if (elements.archivedBikeList) elements.archivedBikeList.innerHTML = '<p class="archived-empty">' + escapeHtml(error && error.message ? error.message : "Δεν φορτώθηκαν τα διαγραμμένα μηχανάκια.") + '</p>';
    } finally {
      if (elements.refreshArchivedButton) {
        elements.refreshArchivedButton.disabled = false;
        elements.refreshArchivedButton.textContent = "Ανανέωση";
      }
    }
  }

  async function archiveActiveBike() {
    const bike = getBike(activeBikeId);
    if (!bike || !canManageHistory()) return;
    if (!window.confirm("Να αφαιρεθεί το «" + bike.name + "» από τον ενεργό στόλο; Θα μεταφερθεί στα Διαγραμμένα και θα μπορείς να το ανακτήσεις.")) return;
    elements.detailArchiveButton.disabled = true;
    try {
      const response = await fetch(apiBase + "/api/admin/vehicles/" + encodeURIComponent(bike.id) + "/archive", {
        method: "POST", headers: requestHeaders(true),
        body: JSON.stringify({ confirmArchive: true, reason: "Αφαίρεση από τον ενεργό στόλο" }), cache: "no-store"
      });
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload.error || "Η διαγραφή δεν ολοκληρώθηκε.");
      bikes = bikes.filter(function (item) { return item.id !== bike.id; });
      saveBikes(false);
      showHome();
      await loadArchivedBikes();
      showToast("Το μηχανάκι μεταφέρθηκε στα διαγραμμένα. Μπορείς να το ανακτήσεις.");
    } catch (error) {
      showToast(error && error.message ? error.message : "Η διαγραφή δεν ολοκληρώθηκε.");
    } finally {
      elements.detailArchiveButton.disabled = false;
    }
  }

  async function restoreBike(bikeId) {
    if (!canManageHistory()) return;
    const archived = archivedBikes.find(function (item) { return String(item.id) === String(bikeId); });
    if (!archived || !window.confirm("Να ανακτηθεί το «" + archived.name + "» στον ενεργό στόλο;")) return;
    const button = elements.archivedBikeList && Array.from(elements.archivedBikeList.querySelectorAll("[data-restore-bike]")).find(function (item) {
      return String(item.dataset.restoreBike) === String(bikeId);
    });
    if (button) button.disabled = true;
    try {
      const response = await fetch(apiBase + "/api/admin/vehicles/" + encodeURIComponent(bikeId) + "/restore", {
        method: "POST", headers: requestHeaders(true), body: JSON.stringify({ reason: "Ανάκτηση από τα διαγραμμένα" }), cache: "no-store"
      });
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload.error || "Η ανάκτηση δεν ολοκληρώθηκε.");
      const restored = normalizeBike(payload.bike);
      if (restored) bikes = mergeFleets(bikes, [restored]);
      saveBikes(false);
      renderHome();
      await loadArchivedBikes();
      showToast("Το μηχανάκι ανακτήθηκε στον ενεργό στόλο.");
    } catch (error) {
      showToast(error && error.message ? error.message : "Η ανάκτηση δεν ολοκληρώθηκε.");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function refreshCurrentUser() {
    if (cloudSession) return;
    if (!webToken || navigator.onLine === false) return;
    const token = webToken;
    try {
      const response = await fetch(apiBase + "/api/auth/me", {
        headers: { Authorization: "Bearer " + webToken }, cache: "no-store"
      });
      if (!response.ok) return;
      const payload = await response.json();
      if (token !== webToken || !payload.user) return;
      currentUser = payload.user;
      startFleetLiveChanges();
      try { localStorage.setItem(USER_CACHE, JSON.stringify(currentUser)); } catch (error) {}
      renderArchiveAccess();
      if (!config.independent) loadArchivedBikes();
      if (activeBikeId) renderDetail();
    } catch (error) {}
  }

  function clearFleetSession() {
    if (cloudSession) {
      location.reload();
      return;
    }
    window.FleetLive?.stop();window.FleetSharedReads?.clear();
    webToken = "";
    cloudSnapshotVersion = null;
    minimumFleetRevision = 0;
    projectedFleet = false;
    bikeViews.clear();
    bikeViewRequests.clear();
    historyRetryAt.clear();
    qrAttentionCount = 0;
    clearTimeout(historyPreloadTimer);
    historyPreloadTimer = 0;
    clearTimeout(mileageSyncTimer);
    mileageSyncTimer = 0;
    mileageRetryDelay = 1000;
    adoptedMileageScopes.clear();
    renderMileageQueue([]);
    window.FleetFollowup?.reset();window.FleetOperations?.reset();
    currentUser = null;
    bikes = [];
    try {
      localStorage.removeItem(AUTH_TOKEN_PERSIST);
      sessionStorage.removeItem(AUTH_TOKEN_SESSION);
      localStorage.removeItem(STORAGE_KEY);
      localStorage.removeItem(DIRTY_KEY);
      localStorage.removeItem(DIRTY_BIKE_KEY);
      dirtyBikeIds.clear();
      localStorage.removeItem(USER_CACHE);
      sessionStorage.setItem("fleet-control-return-to-fleet", "1");
    } catch (error) {}
    try {
      if (window.AndroidFleet && typeof window.AndroidFleet.clearAuthToken === "function") window.AndroidFleet.clearAuthToken();
    } catch (error) {}
    renderAccessState();
    returnToPortal(true);
  }

  async function fetchReadWithRetry(url, options) {
    const attempts = (options.method || "GET") === "GET" ? 3 : 1;
    for (let attempt=0; attempt<attempts; attempt++) {
      let response;
      try { response = window.FleetSharedReads?await window.FleetSharedReads.fetch(url,options,currentUser):await fetch(url, options); }
      catch (error) {
        if (attempt+1 === attempts) throw error;
        await new Promise(resolve => setTimeout(resolve, 500*(attempt+1)));
        continue;
      }
      if (![429,502,503,504].includes(response.status) || attempt+1 === attempts) return response;
      if (response.body && response.body.cancel) await response.body.cancel().catch(function () {});
      await new Promise(resolve => setTimeout(resolve, 500*(attempt+1)));
    }
  }

  async function syncNow() {
    if (syncFlight) {
      syncQueued = true;
      return syncFlight;
    }
    syncFlight = runFleetSync().finally(() => { syncFlight = null; });
    return syncFlight;
  }

  async function runFleetSync() {
    if (navigator.onLine === false) {
      setSyncState("offline", "Χωρίς σύνδεση");
      if (!fleetLoaded) fleetLoading("Χωρίς σύνδεση με τον Server.", true);
      return;
    }
    syncRunning = true;
    const token = webToken;
    setSyncState("syncing", "Συγχρονισμός…");
    if (!fleetLoaded) fleetLoading("Φορτώνονται τα μηχανάκια…", false);
    const wantsUpload = Boolean(webToken && pendingFleetChange);
    if(wantsUpload)window.FleetSharedReads?.invalidate(["fleet","invoices"]);
    const canUpload = wantsUpload;
    try {
      if (canUpload) {
        const uploads = bikes.filter(bike => dirtyBikeIds.has(String(bike.id))).map(bike => ({ id: String(bike.id), json: JSON.stringify(bike) }));
        for (const upload of uploads) {
          const submitted = cloudSession ? JSON.stringify(compactCloudBike(JSON.parse(upload.json))) : upload.json;
          const reply = await fetch(apiBase + "/api/sync/bike", { method: "POST", headers: requestHeaders(true),
            body: '{"bike":' + submitted + '}', cache: "no-store" });
          const result = await reply.json().catch(function () { return {}; });
          if (token !== webToken) return;
          if (reply.status === 401) break;
          if (reply.ok && (result.saved !== true || !result.bike)) throw new Error("Ο Server δεν επιβεβαίωσε την αποθήκευση. Η αλλαγή παραμένει σε αναμονή.");
          if (!reply.ok && result.code !== "bike_archived") throw new Error(result.error || "Αποτυχία αποθήκευσης μηχανής (HTTP " + reply.status + ").");
          const live = bikes.find(bike => String(bike.id) === upload.id);
          if (result.code === 'bike_archived' || (live && JSON.stringify(live) === upload.json)) {
            dirtyBikeIds.delete(upload.id);
            if (projectedFleet && result.bike && Number.isSafeInteger(result.version)) {
              const accepted = normalizeBike(result.bike);
              if (accepted?.id === upload.id) bikes[bikes.indexOf(live)] = accepted;
              minimumFleetRevision = Math.max(minimumFleetRevision, result.version);
            }
          }
          persistDirtyBikes();
        }
      }
      let prepared = null;
      if (config.independent && !fleetLoaded) {
        try { prepared = await window.parent.FleetCardPreload?.take(token); } catch (error) {}
      }
      const view = config.independent ? '&view=cards' : '';
      const since = fleetLoaded && cloudSnapshotVersion !== null && cloudSnapshotVersion >= minimumFleetRevision
        ? '&sinceVersion=' + encodeURIComponent(cloudSnapshotVersion) : '';
      const response = prepared ? null : await fetchReadWithRetry(apiBase + "/api/sync?paged=1" + view + since, {
        method: "GET", headers: cloudSession ? requestHeaders(false) : { Authorization: "Bearer " + webToken }, cache: "no-store"
      });
      let payload;
      try { payload = prepared || await response.json(); }
      catch (error) { throw new Error("Ο Server δεν επέστρεψε έγκυρα δεδομένα συγχρονισμού."); }
      if (token !== webToken) return;
      if (response && !response.ok) {
        if (response.status === 401) {
          clearFleetSession();
        }
        throw new Error(payload.error || "Αποτυχία συγχρονισμού");
      }
      if (payload.view === 'cards') {
        applyFleetCards(payload);
        return;
      }
      if (payload.unchanged === true && fleetLoaded && cloudSnapshotVersion !== null && String(payload.version) === String(cloudSnapshotVersion)) {
        fleetLoaded = true; fleetLoading(payload.snapshot?.stale?"Αποθηκευμένα στοιχεία · η ενημέρωση συνεχίζεται στο παρασκήνιο.":"", false);
        setSyncState(pendingFleetChange ? "syncing" : "synced",pendingFleetChange ? "Εκκρεμεί…" : "Συγχρονίστηκε");
        if (projectedFleet) {
          setTimeout(refreshQrAttention, 0);
          scheduleHistoryPreload();
          scheduleMileageSync();
        }
        return;
      }
      if (!Array.isArray(payload.bikes)) throw new Error("Δεν επιστράφηκε έγκυρος στόλος. Τα δεδομένα διατηρούνται.");
      payload = await window.FleetServiceModel.completeFleetSnapshot(payload, async function (path) {
        const page = await fetchReadWithRetry(apiBase + path, { method: "GET", headers: cloudSession ? requestHeaders(false) : { Authorization: "Bearer " + webToken }, cache: "no-store" });
        const data = await page.json();
        if (!page.ok) throw Object.assign(new Error(data.error || "Δεν ολοκληρώθηκε η ανάγνωση μηχανών."), { status: page.status });
        return data;
      });
      const remote = payload.bikes;
      if (remote.some(function (bike) { return !bike || !bike.id || !bike.name; })) throw new Error("Ο Server επέστρεψε ελλιπή στοιχεία μηχανής. Ο στόλος διατηρείται· χρειάζεται επανέλεγχος.");
      bikes = mergeFleets(bikes, remote);
      const archivedIds = new Set(Array.isArray(payload.archivedBikeIds) ? payload.archivedBikeIds.map(function (id) { return String(id); }) : []);
      if (archivedIds.size) bikes = bikes.filter(function (bike) { return !archivedIds.has(String(bike.id)); });
      if(typeof lastReadBikes!=='undefined')lastReadBikes=new Map(bikes.map(bike=>[String(bike.id),JSON.stringify(bike)]));
      persistBikes(true);
      persistDirtyBikes();
      renderHome();
      if (activeBikeId) renderDetail();
      // Publish the revision only after the whole snapshot was applied. A
      // failed normalization/storage/render must retry the full response;
      // otherwise the next unchanged reply falsely confirms an empty fleet.
      cloudSnapshotVersion = payload.version === undefined ? null : payload.version;
      fleetLoaded = true;
      fleetLoading(payload.snapshot?.stale?"Αποθηκευμένα στοιχεία · η ενημέρωση συνεχίζεται στο παρασκήνιο.":"", false);
      setSyncState(pendingFleetChange ? "syncing" : "synced", pendingFleetChange ? "Εκκρεμεί…" : "Συγχρονίστηκε");
    } catch (error) {
      if (error.status === 401) clearFleetSession();
      setSyncState(navigator.onLine === false ? "offline" : "error", navigator.onLine === false ? "Χωρίς σύνδεση" : "Εκκρεμεί");
      fleetLoading(error.message || "Δεν φορτώθηκαν τα μηχανάκια. Δοκίμασε ξανά.", true);
    } finally {
      syncRunning = false;
      if (syncQueued) {
        syncQueued = false;
        setTimeout(syncNow, 80);
      }
    }
  }

  function applyFleetCards(payload) {
    const cards = payload.bikes;
    if (!Array.isArray(cards) || !Number.isSafeInteger(payload.version) || cards.length > MAX_BIKES ||
        new Set(cards.map(bike => bike?.id)).size !== cards.length ||
        cards.some(bike => !bike?.id || !bike.name || !Number.isFinite(bike.currentKm) || !Number.isFinite(bike.nextServiceKm))) {
      throw new Error('Δεν φορτώθηκαν έγκυρα στοιχεία μηχανών. Δοκίμασε ξανά.');
    }
    if (payload.version < Math.max(minimumFleetRevision, cloudSnapshotVersion || 0)) return;
    if (payload.snapshot?.stale && !cards.length && !fleetLoaded) throw new Error('Ενημερώνονται τα στοιχεία των μηχανών. Δοκίμασε ξανά.');
    const archived = new Set((payload.archivedBikeIds || []).map(String));
    const previous = new Map(bikes.map(bike => [bike.id, bike]));
    const revisionChanged = cloudSnapshotVersion !== payload.version;
    const entries = new Map(cards.map(card => {
      const saved = previous.get(card.id);
      const keep = dirtyBikeIds.has(card.id) || saved && !revisionChanged;
      return [card.id, keep && saved ? saved : card];
    }));
    for (const id of dirtyBikeIds) {
      if (archived.has(id)) dirtyBikeIds.delete(id);
      else if (!entries.has(id) && previous.has(id)) entries.set(id, previous.get(id));
    }
    if (revisionChanged) {
      bikeViews.clear();
      historyRetryAt.clear();
    }
    bikes = [...entries.values()];
    lastReadBikes = new Map(bikes.map(bike => [bike.id, JSON.stringify(bike)]));
    projectedFleet = true;
    cloudSnapshotVersion = payload.version;
    fleetLoaded = true;
    persistDirtyBikes();
    persistBikes(true);
    renderHome();
    if (activeBikeId) refreshBikeTab();
    fleetLoading('', false);
    setSyncState(pendingFleetChange ? 'syncing' : 'synced', pendingFleetChange ? 'Εκκρεμεί…' : 'Συγχρονίστηκε');
    setTimeout(refreshQrAttention, 0);
    scheduleHistoryPreload();
    scheduleMileageSync();
  }

  function compactCloudHistory({ id, type, date, km, notes, tasks, workshop, cost, oilChanged, majorService, cloudRevision }) {
    return { id, type, date, km, notes, tasks, workshop, cost, oilChanged, majorService, cloudRevision };
  }

  function compactCloudBike(bike) {
    const { id, name, intervalKm, lastServiceKm, cloudRevision, nextServiceNotes } = bike;
    const history = (bike.history || []).filter(entry =>
      !entry.cloudRevision || JSON.stringify(compactCloudHistory(entry)) !== entry.cloudBasis
    ).map(compactCloudHistory);
    const notes = JSON.stringify(nextServiceNotes || []);
    return { id, name, intervalKm, lastServiceKm, cloudRevision, history,
      ...(notes !== (bike.cloudNotesBasis || '[]') ? { nextServiceNotes } : {}) };
  }

  function scheduleSync() {
    clearTimeout(syncTimer);
    if (navigator.onLine === false) {
      setSyncState("offline", "Χωρίς σύνδεση");
      return;
    }
    setSyncState("syncing", "Εκκρεμεί…");
    syncTimer = setTimeout(syncNow, 280);
  }

  function hasEditAccess() {
    return Boolean(webToken && (!cloudSession || canManageHistory()));
  }

  function openUnlockDialog(action) {
    pendingEditAction = typeof action === "function" ? action : null;
    elements.unlockForm.reset();
    elements.unlockError.textContent = "";
    elements.unlockDialog.showModal();
    setTimeout(function () { elements.unlockPin.focus(); }, 60);
  }

  function requireEditAccess(action) {
    if (hasEditAccess()) return action();
    if (cloudSession) return showToast("Οι αλλαγές στο Fleet δεν είναι ενεργές.");
    try { sessionStorage.setItem("fleet-control-return-to-fleet", "1"); } catch (error) {}
    returnToPortal(false);
  }

  function requireAccountAccess(action) {
    if (hasEditAccess()) return action();
    if (cloudSession) return showToast("Οι αλλαγές στο Fleet δεν είναι ενεργές.");
    try { sessionStorage.setItem("fleet-control-return-to-fleet", "1"); } catch (error) {}
    returnToPortal(false);
  }

  async function handleUnlockSubmit(event) {
    event.preventDefault();
    const pin = elements.unlockPin.value.trim();
    elements.unlockError.textContent = "";
    if (!/^\d{4,6}$/.test(pin)) {
      elements.unlockError.textContent = "Το PIN έχει 4 έως 6 αριθμούς.";
      elements.unlockPin.focus();
      return;
    }
    elements.unlockSubmitButton.disabled = true;
    elements.unlockSubmitButton.textContent = "Έλεγχος…";
    try {
      if (navigator.onLine !== false) {
        const response = await fetch(apiBase + "/api/auth/verify-admin-pin", {
          method: "POST", headers: requestHeaders(true, pin), body: "{}", cache: "no-store"
        });
        const payload = await response.json().catch(function () { return {}; });
        if (!response.ok) throw new Error(payload.error || "Το PIN δεν είναι σωστό.");
      }
      elements.unlockDialog.close();
      const action = pendingEditAction;
      pendingEditAction = null;
      if (action) action();
      if (navigator.onLine === false) showToast("Η αλλαγή θα επιβεβαιωθεί όταν επανέλθει η σύνδεση.");
    } catch (error) {
      elements.unlockError.textContent = error && error.message ? error.message : "Δεν ήταν δυνατό το ξεκλείδωμα.";
      elements.unlockPin.focus();
      elements.unlockPin.select();
    } finally {
      elements.unlockSubmitButton.disabled = false;
      elements.unlockSubmitButton.textContent = "Ξεκλείδωμα";
    }
  }

  function openPinSettings() {
    elements.pinSettingsForm.reset();
    elements.pinSettingsError.textContent = "";
    elements.pinSettingsDialog.showModal();
    setTimeout(function () { elements.newPin.focus(); }, 60);
  }

  async function handlePinSettingsSubmit(event) {
    event.preventDefault();
    const pin = elements.newPin.value.trim();
    const confirmation = elements.confirmPin.value.trim();
    elements.pinSettingsError.textContent = "";
    if (!/^\d{4,6}$/.test(pin)) {
      elements.pinSettingsError.textContent = "Το PIN πρέπει να έχει 4 έως 6 αριθμούς.";
      elements.newPin.focus();
      return;
    }
    if (pin !== confirmation) {
      elements.pinSettingsError.textContent = "Τα δύο PIN δεν είναι ίδια.";
      elements.confirmPin.focus();
      return;
    }
    if (navigator.onLine === false) {
      elements.pinSettingsError.textContent = "Χρειάζεται σύνδεση στο ίντερνετ για αλλαγή PIN.";
      return;
    }
    elements.pinSettingsSubmitButton.disabled = true;
    elements.pinSettingsSubmitButton.textContent = "Αποθήκευση…";
    try {
      const response = await fetch(apiBase + "/api/pin", {
        method: "POST",
        headers: requestHeaders(true),
        body: JSON.stringify({ pin: pin }),
        cache: "no-store"
      });
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload.error || "Δεν ήταν δυνατή η αλλαγή PIN.");
      elements.pinSettingsDialog.close();
      showToast("Το PIN της διαδικτυακής έκδοσης άλλαξε.");
    } catch (error) {
      elements.pinSettingsError.textContent = error && error.message ? error.message : "Δεν ήταν δυνατή η αλλαγή PIN.";
    } finally {
      elements.pinSettingsSubmitButton.disabled = false;
      elements.pinSettingsSubmitButton.textContent = "Αποθήκευση PIN";
    }
  }

  function uid() {
    if (window.crypto && typeof window.crypto.randomUUID === "function") {
      return window.crypto.randomUUID();
    }
    return Date.now().toString(36) + Math.random().toString(36).slice(2);
  }

  function today() {
    const now = new Date();
    const offset = now.getTimezoneOffset();
    return new Date(now.getTime() - offset * 60000).toISOString().slice(0, 10);
  }

  function formatKm(value) {
    return numberFormat.format(Math.round(Number(value) || 0)) + " χλμ.";
  }

  function formatDate(value) {
    if (!value) return "—";
    const parts = String(value).split("-").map(Number);
    if (parts.length !== 3 || parts.some(function (part) { return !Number.isFinite(part); })) {
      return value;
    }
    return dateFormat.format(new Date(parts[0], parts[1] - 1, parts[2]));
  }

  function escapeHtml(value) {
    return String(value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function renderInvoiceOcrDetails(file, entry) {
    const fallback = (entry && entry.attachments || []).length <= 1 ? entry && entry.invoiceData : null;
    const hasRawText = file.ocr?.hasRawText || file.qrData?.hasRawText || fallback?.hasRawText;
    const data = mergeInvoiceData(invoiceDataFromAttachment(file), fallback) || {};
    if (!Object.keys(data).length && !hasRawText) return "";
    const fields = [
      ["Προμηθευτής", data.supplier],
      ["Αριθμός τιμολογίου", data.invoiceNumber],
      ["Ημερομηνία", data.invoiceDate],
      ["ΜΑΡΚ", data.mark],
      ["Πινακίδα", data.plate],
      ["Χιλιόμετρα", data.odometerKm],
      ["Κόστος εργασιών", data.laborAmount],
      ["ΦΠΑ", data.vatAmount],
      ["Σύνολο", data.totalAmount],
      ["Σχόλια", data.comments || data.notes]
    ].filter(function (item) { return String(item[1] || "").trim(); });
    const fieldRows = fields.map(function (item) {
      return '<div class="invoice-ocr-item"><span>' + escapeHtml(item[0]) + '</span><strong>' + escapeHtml(item[1]) + '</strong></div>';
    }).join("");
    const workItems = invoiceWorkItems(data);
    const work = workItems.length
      ? '<div class="invoice-ocr-long"><span>Εργασίες / γραμμές τιμολογίου</span><ul class="invoice-bullet-list">' + workItems.map(function (item) { return '<li>' + escapeHtml(item) + '</li>'; }).join("") + '</ul></div>'
      : "";
    const warnings = invoiceWarnings(getBike(activeBikeId), entry, data);
    const warningMarkup = warnings.length
      ? '<div class="invoice-ocr-warning" role="alert">' + warnings.map(function (item) { return '⚠ ' + escapeHtml(item); }).join('<br>') + '</div>'
      : "";
    const raw = data.rawText
      ? '<details class="invoice-raw-details"><summary>Πλήρες αναγνωρισμένο κείμενο</summary><pre>' + escapeHtml(data.rawText) + '</pre></details>'
      : hasRawText ? '<button type="button" class="secondary-button" data-load-invoice-text="' + escapeHtml(file.key) +
        '" data-invoice-text-entry="' + escapeHtml(entry.id) + '">Πλήρες αναγνωρισμένο κείμενο</button>' : "";
    const needsReview = Boolean(file && file.ocr && data && !data.confirmedAt);
    const review = needsReview
      ? '<button type="button" class="document-review-button" data-review-document="' + escapeHtml(file.key) + '" data-review-document-entry="' + escapeHtml(entry && entry.id || "") + '">Έλεγχος &amp; αποθήκευση στοιχείων</button>'
      : "";
    return '<details class="invoice-ocr-details"><summary>Αναλυτικά αποτελέσματα OCR</summary><div class="invoice-ocr-grid">' + fieldRows + '</div>' + warningMarkup + work + raw + review + '</details>';
  }

  function getBike(id) {
    return bikes.find(function (bike) { return bike.id === id; });
  }

  function bikeViewKey(id, view) {
    return JSON.stringify([id, view]);
  }

  function preparedBike(id) {
    return (bikeViews.get(bikeViewKey(id, 'history')) || bikeViews.get(bikeViewKey(id, 'history-preview')))?.bike;
  }

  function loadBikeView(id, view, background = false) {
    const key = bikeViewKey(id, view);
    if (bikeViews.has(key)) return Promise.resolve(bikeViews.get(key));
    if (bikeViewRequests.has(key)) return bikeViewRequests.get(key);
    const token = webToken, revision = cloudSnapshotVersion;
    const promise = (async function () {
      const path = '/api/sync/bike?view=' + view + '&id=' + encodeURIComponent(id);
      const headers = requestHeaders(true);
      if (background) headers['X-Fleet-Read-Priority'] = 'background';
      const response = await fetchReadWithRetry(apiBase + path, { headers, cache: 'no-store' });
      if (view === 'history-preview' && response.status === 400) return loadBikeView(id, 'history', background);
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Δεν φορτώθηκε η καρτέλα μηχανής.');
      if (token !== webToken || revision !== cloudSnapshotVersion || !getBike(id) || !Number.isSafeInteger(data.version) || data.version < minimumFleetRevision) {
        throw new Error('Η λίστα ενημερώθηκε. Άνοιξε ξανά την προβολή.');
      }
      if (view === 'files' ? !Array.isArray(data.files) : data.bike?.id !== id || (view.startsWith('history') && !Array.isArray(data.bike.history))) {
        throw new Error('Ο Server επέστρεψε ελλιπή στοιχεία μηχανής.');
      }
      bikeViews.set(key, data);
      return data;
    })();
    bikeViewRequests.set(key, promise);
    const finish = () => { if (bikeViewRequests.get(key) === promise) bikeViewRequests.delete(key); };
    promise.then(finish, finish);
    return promise;
  }

  async function loadBikeRecord(id) {
    let bike = getBike(id);
    if (!bike || Array.isArray(bike.history) || !projectedFleet) return bike;
    const data = await loadBikeView(id, 'history');
    bike = getBike(id);
    if (!bike || Array.isArray(bike.history)) return bike;
    const full = normalizeBike(data.bike);
    if (!full) throw new Error('Δεν φορτώθηκε το ιστορικό μηχανής.');
    bikes[bikes.indexOf(bike)] = full;
    lastReadBikes.set(id, JSON.stringify(full));
    return full;
  }

  async function loadFleetRecords(ids = bikes.map(bike => bike.id)) {
    const token = webToken, version = cloudSnapshotVersion;
    for (const id of ids) await loadBikeRecord(id);
    if (token !== webToken || version !== cloudSnapshotVersion) throw new Error('Η λίστα ενημερώθηκε. Άνοιξε ξανά την προβολή.');
    return bikes;
  }

  function withBikeRecord(id, action) {
    const bike = getBike(id);
    if (!bike) return;
    if (!projectedFleet || Array.isArray(bike.history)) return action(bike);
    return loadBikeRecord(id).then(record => record && action(record))
      .catch(error => showToast(error.message || 'Δεν φορτώθηκε το ιστορικό μηχανής.'));
  }

  function scheduleHistoryPreload(delay = 40) {
    if (historyPreloadTimer || historyPreloadRunning || !projectedFleet || !fleetScreenActive() || navigator.onLine === false) return;
    historyPreloadTimer = setTimeout(async function () {
      historyPreloadTimer = 0;
      if (!projectedFleet || !fleetScreenActive()) return;
      if (syncRunning || qrAttentionRequest || bikeViewRequests.size || pendingFleetChange || mileageCheckSaving || document.querySelector('dialog[open]')) {
        scheduleHistoryPreload(100);
        return;
      }
      const now = Date.now();
      const remaining = bikes.filter(item => !Array.isArray(item.history) && !preparedBike(item.id));
      const bike = remaining.find(item => (historyRetryAt.get(item.id) || 0) <= now);
      if (!bike) {
        if (remaining.length) scheduleHistoryPreload(Math.max(40, Math.min(...remaining.map(item => historyRetryAt.get(item.id))) - now));
        return;
      }
      historyPreloadRunning = true;
      try {
        await loadBikeView(bike.id, 'history-preview', true);
        historyRetryAt.delete(bike.id);
        if (!elements.serviceOrderView.classList.contains('is-hidden') &&
            bikes.every(item => Array.isArray(item.history) || preparedBike(item.id))) renderServiceOrder();
      }
      catch (error) { historyRetryAt.set(bike.id, Date.now() + 1500); }
      finally { historyPreloadRunning = false; }
      scheduleHistoryPreload();
    }, delay);
  }

  function refreshBikeTab() {
    renderDetail();
    const id = activeBikeId, bike = getBike(id);
    if (!projectedFleet || !bike || Array.isArray(bike.history)) return;
    const view = window.FleetUI?.currentBikeTab?.() || 'summary';
    if (preparedBike(id)) return;
    const load = loadBikeView(id, view === 'history' ? 'history-preview' : view);
    load.then(function () {
      if (activeBikeId === id) renderDetail();
    }).catch(function (error) {
      if (activeBikeId !== id || (window.FleetUI?.currentBikeTab?.() || 'summary') !== view) return;
      const target = view === 'history' ? elements.detailHistory : document.getElementById(view === 'files' ? 'uiBikeFiles' : 'detailLatestService');
      if (target) {
        target.textContent = error.message;
        const retry = document.createElement('button');
        retry.type = 'button';
        retry.className = 'secondary-button';
        retry.textContent = 'Νέα προσπάθεια';
        retry.onclick = refreshBikeTab;
        target.append(' ', retry);
      }
    });
  }

  function getStatus(bike) {
    const remainingKm = Number(bike.nextServiceKm) - Number(bike.currentKm);
    if (remainingKm < 0) {
      return {
        key: "overdue",
        label: "Εκπρόθεσμο",
        remainingKm: remainingKm,
        short: "Πέρασε κατά " + formatKm(Math.abs(remainingKm)),
        message: "Έχει ξεπεράσει το όριο του σέρβις κατά " + formatKm(Math.abs(remainingKm)) + "."
      };
    }
    if (remainingKm <= URGENT_KM) {
      return {
        key: "urgent",
        label: remainingKm === 0 ? "Σέρβις τώρα" : "Άμεσα",
        remainingKm: remainingKm,
        short: remainingKm === 0 ? "Έφτασε στο σέρβις" : "Απομένουν " + formatKm(remainingKm),
        message: remainingKm === 0
          ? "Έφτασε στα χιλιόμετρα του σέρβις."
          : "Είναι πολύ κοντά στο σέρβις. Απομένουν " + formatKm(remainingKm) + "."
      };
    }
    if (remainingKm <= WARNING_KM) {
      return {
        key: "soon",
        label: "Πλησιάζει",
        remainingKm: remainingKm,
        short: "Απομένουν " + formatKm(remainingKm),
        message: "Πλησιάζει το σέρβις. Απομένουν " + formatKm(remainingKm) + "."
      };
    }
    return {
      key: "ok",
      label: "Εντάξει",
      remainingKm: remainingKm,
      short: "Απομένουν " + formatKm(remainingKm),
      message: "Δεν πλησιάζει ακόμη το σέρβις. Απομένουν " + formatKm(remainingKm) + "."
    };
  }

  function severity(statusKey) {
    if (statusKey === "overdue") return 0;
    if (statusKey === "urgent") return 1;
    if (statusKey === "soon") return 2;
    return 3;
  }

  function majorNeedsAttention(bike) {
    const plan = getMajorServicePlan(bike);
    return Boolean(plan.hasMajorService) && Number(plan.remainingKm) <= WARNING_KM;
  }

  function sortedBikes() {
    return bikes.slice().sort(function (a, b) {
      const remainingA = Number(getStatus(a).remainingKm);
      const remainingB = Number(getStatus(b).remainingKm);
      return remainingA - remainingB ||
        a.name.localeCompare(b.name, "el");
    });
  }

  function mileageCheckAgeDays(bike) {
    const reference = String(bike && (bike.lastCheckedAt || bike.createdAt) || "");
    const time = Date.parse(reference);
    if (!Number.isFinite(time)) return 0;
    return Math.floor(Math.max(0, Date.now() - time) / 86400000);
  }

  function mileageCheckIsStale(bike) {
    return mileageCheckAgeDays(bike) >= MILEAGE_CHECK_STALE_DAYS;
  }

  function staleMileageChecks() {
    return sortedBikes().filter(mileageCheckIsStale);
  }

  function overviewBikes(filter) {
    return sortedBikes().filter(function (bike) {
      const key = getStatus(bike).key;
      if (filter === "ok") return key === "ok" && !majorNeedsAttention(bike);
      if (filter === "attention") return key === "soon" || key === "urgent" || majorNeedsAttention(bike);
      if (filter === "overdue") return key === "overdue";
      return true;
    });
  }

  function openOverviewDialog(filter, records, customCopy) {
    const safeFilter = ["all", "ok", "attention", "overdue"].includes(filter) ? filter : "all";
    const filtered = Array.isArray(records) ? records : overviewBikes(safeFilter);
    const copy = customCopy || {
      all: ["Σύνολο στόλου", "Όλα τα μηχανάκια, ταξινομημένα με προτεραιότητα όσα χρειάζονται service."],
      ok: ["Κανονική λειτουργία", "Μηχανάκια που απέχουν περισσότερο από 500 χλμ. από το επόμενο service."],
      attention: ["Πλησιάζει service", "Μηχανάκια που έχουν έως 500 χλμ. μέχρι το επόμενο service."],
      overdue: ["Εκπρόθεσμα", "Μηχανάκια που έχουν ξεπεράσει τα χιλιόμετρα του επόμενου service."]
    }[safeFilter];
    elements.overviewDialogTitle.textContent = copy[0] + " · " + filtered.length;
    elements.overviewDialogContext.textContent = copy[1];
    elements.overviewDialogList.innerHTML = filtered.length ? filtered.map(function (bike) {
      const status = getStatus(bike);
      const major = getMajorServicePlan(bike);
      const majorCopy = majorNeedsAttention(bike)
        ? '<small class="overview-major-copy">' + escapeHtml(major.label) + ' · ορόσημο ' + formatKm(major.nextMajorServiceKm) + '</small>'
        : "";
      return `
        <button class="picker-bike-option overview-bike-option" type="button" data-overview-bike="${escapeHtml(bike.id)}" aria-label="Άνοιγμα καρτέλας ${escapeHtml(bike.name)}">
          <span class="picker-option-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M4 17h2l2-7h8l2 7h2M7 17a2 2 0 1 0 0 .01M17 17a2 2 0 1 0 0 .01M9 10l2-4h3l2 4"/></svg>
          </span>
          <span class="picker-option-copy">
            <strong>${escapeHtml(bike.name)}</strong>
            <small>${formatKm(bike.currentKm)} τώρα · επόμενο ${formatKm(bike.nextServiceKm)}</small>
            ${majorCopy}
          </span>
          <span class="picker-option-state">
            <span class="status-pill ${status.key}">${escapeHtml(status.label)}</span>
            <small>${escapeHtml(status.short)}</small>
          </span>
        </button>
      `;
    }).join("") : '<p class="picker-empty">Δεν υπάρχουν μηχανάκια σε αυτή την κατηγορία.</p>';
    elements.overviewDialog.showModal();
  }

  function openMileageCheckOverview() {
    const staleChecks = staleMileageChecks();
    openOverviewDialog(
      "all",
      staleChecks,
      [
        "Έλεγχος χιλιομέτρων · " + staleChecks.length,
        "Δεν έχει καταχωρηθεί έλεγχος για τουλάχιστον " + MILEAGE_CHECK_STALE_DAYS + " ημέρες."
      ]
    );
  }

  function fleetMotionController() {
    try { if (isEmbedded && window.parent.FleetMotion && window.parent.FleetPortalLayout) return window.parent.FleetMotion; } catch (error) {}
    return window.FleetMotion;
  }

  function setDetailPresentation(active, view) {
    document.documentElement.classList.toggle("fleet-detail-view", Boolean(active));
    if (!isEmbedded || window.parent === window) return;
    try {
      window.parent.FleetPortalLayout?.setDetailMode(Boolean(active));
      window.parent.postMessage({ type: "fleet-control:embedded-view", view: view || (active ? "detail" : "home") }, "*");
    } catch (error) {}
  }

  function serviceDateKey(entry) {
    const value = String(entry && entry.date || "").trim().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
    const parsed = new Date(value + "T12:00:00Z");
    return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : "";
  }

  function latestServiceRows(records) {
    return (Array.isArray(records) ? records : []).map(function (bike) {
      const deleted = new Set(bike.historyDeletedIds || []);
      const services = (Array.isArray(bike.history) ? bike.history : []).filter(function (entry) {
        return entry && entry.type === "service" && !deleted.has(entry.id)
          && !/^Αρχικ[ήη]\s+(?:ένδειξη|ενδειξη|καταχώρηση|καταχωρηση)/iu.test(String(entry.notes || "").trim());
      }).slice().sort(function (a, b) {
        // Mileage, upload time and OCR/invoice dates must never determine recency.
        return serviceDateKey(b).localeCompare(serviceDateKey(a)) || String(a.id || "").localeCompare(String(b.id || ""));
      });
      const latest = services[0] || null;
      const oil = services.find(function (entry) { return entry.oilChanged && serviceDateKey(entry); }) || null;
      const mileageWarning = Boolean(oil && Number(bike.lastServiceKm) > Number(oil.km));
      return { bike: bike, latest: latest, oil: oil, date: serviceDateKey(latest), mileageWarning: mileageWarning };
    }).sort(function (a, b) {
      return b.date.localeCompare(a.date) || String(a.bike.name || "").localeCompare(String(b.bike.name || ""), "el") || String(a.bike.id || "").localeCompare(String(b.bike.id || ""));
    });
  }

  function renderServiceOrder() {
    const records = projectedFleet ? bikes.map(bike => Array.isArray(bike.history) ? bike : preparedBike(bike.id)) : bikes;
    if (records.some(bike => !bike)) {
      elements.serviceOrderSummary.textContent = 'Φορτώνονται τα τελευταία service…';
      elements.serviceOrderList.replaceChildren();
      return;
    }
    const rows = latestServiceRows(records);
    elements.serviceOrderSummary.textContent = rows.length + " μηχανάκια · " + rows.filter(function (row) { return row.date; }).length + " με ημερομηνία service";
    elements.serviceOrderList.innerHTML = rows.length ? rows.map(function (row, index) {
      const entry = row.latest;
      const date = row.date ? formatDate(row.date) : entry ? "Χωρίς έγκυρη ημερομηνία service" : "Χωρίς καταχωρημένο service";
      return '<button class="service-order-row' + (row.mileageWarning ? ' has-mileage-warning' : '') + '" type="button" data-service-order-bike="' + escapeHtml(row.bike.id) + '">' +
        '<span class="service-order-rank">' + (index + 1) + '</span><span class="service-order-copy"><strong>' + escapeHtml(row.bike.name) + '</strong><span>' + escapeHtml(date) + '</span>' +
        (entry ? '<small>Χιλιόμετρα service: ' + escapeHtml(formatKm(entry.km)) + '</small>' : '') +
        (row.oil ? '<small>Τελευταία αλλαγή λαδιών: ' + escapeHtml(formatDate(serviceDateKey(row.oil))) + ' · ' + escapeHtml(formatKm(row.oil.km)) + '</small>' : '') +
        (row.mileageWarning ? '<span class="service-order-warning">Έλεγξε τα χιλιόμετρα: η καρτέλα υπολογίζει τελευταία λάδια στα ' + escapeHtml(formatKm(row.bike.lastServiceKm)) + ', πάνω από τη χρονολογικά τελευταία αλλαγή.</span>' : '') +
        '</span><span class="service-order-arrow" aria-hidden="true">→</span></button>';
    }).join("") : '<div class="service-order-note">Δεν υπάρχουν μηχανάκια στον στόλο.</div>';
  }

  function openServiceOrder(pushState) {
    if (pushState !== false) {
      serviceOrderHomeScroll = window.scrollY || 0;
      if (!elements.homeView.classList.contains("is-hidden")) homeListPosition = window.FleetMotion?.capture(elements.homeView);
    }
    activeBikeId = null;
    elements.homeView.classList.add("is-hidden");
    elements.quickCheckView.classList.add("is-hidden");
    elements.detailView.classList.add("is-hidden");
    elements.serviceOrderView.classList.remove("is-hidden");
    setDetailPresentation(true, "service-order");
    renderServiceOrder();
    scheduleHistoryPreload(0);
    window.scrollTo(0, 0);
    if (pushState !== false) {
      try { history.pushState({ view: "service-order" }, "", "#latest-services"); } catch (error) {}
    }
  }

  function backFromServiceOrder() {
    if (history.state && history.state.view === "service-order") history.back();
    else { showHome(); window.scrollTo(0, serviceOrderHomeScroll); }
  }

  function renderHome() {
    renderQrAttention();
    if (!elements.serviceOrderView.classList.contains("is-hidden")) renderServiceOrder();
    const ordered = sortedBikes();
    const staleChecks = ordered.filter(mileageCheckIsStale);
    const majorAttention = ordered.filter(majorNeedsAttention);
    const attention = ordered.filter(function (bike) { return getStatus(bike).key !== "ok" || majorNeedsAttention(bike); });
    const totalAttention = new Set(attentionIds(attention.concat(staleChecks))).size;
    const upcoming = ordered.filter(function (bike) {
      const key = getStatus(bike).key;
      return ["soon", "urgent"].includes(key) || (key === "ok" && majorNeedsAttention(bike));
    });
    const healthy = ordered.filter(function (bike) { return getStatus(bike).key === "ok" && !majorNeedsAttention(bike); });
    const overdue = ordered.filter(function (bike) { return getStatus(bike).key === "overdue"; });

    elements.bikeCount.textContent = String(bikes.length);
    elements.healthyCount.textContent = String(healthy.length);
    elements.attentionCount.textContent = String(upcoming.length);
    elements.overdueCount.textContent = String(overdue.length);
    elements.attentionMeter.classList.toggle("has-alerts", upcoming.length > 0);
    elements.overviewMessage.textContent = bikes.length
      ? (totalAttention ? totalAttention + " χρειάζονται την προσοχή σου." : "Ο στόλος είναι ενημερωμένος.")
      : "Όλα οργανωμένα σε ένα σημείο.";
    elements.listStatus.textContent = bikes.length + (bikes.length === 1 ? " όχημα" : " οχήματα");
    elements.emptyState.classList.toggle("is-hidden", bikes.length > 0);
    elements.bikeList.classList.toggle("is-hidden", bikes.length === 0);
    elements.addBikeButton.disabled = bikes.length >= MAX_BIKES;

    renderFleetAlert(attention, overdue, majorAttention);
    renderMileageCheckAlert(staleChecks);
    renderQuickBikeSelect();

    const cards = ordered.map(function (bike) {
      const status = getStatus(bike);
      const major = getMajorServicePlan(bike);
      const checkText = bike.lastCheckedAt
        ? "Έλεγχος " + formatDate(bike.lastCheckedAt)
        : "Χωρίς πρόσφατο έλεγχο";
      return `
        <button class="bike-card" type="button" data-bike-id="${escapeHtml(bike.id)}" data-status="${status.key}"${mileageCheckIsStale(bike) ? ' data-mileage-check="stale"' : ''} aria-label="Άνοιγμα καρτέλας ${escapeHtml(bike.name)}">
          <div class="bike-card-main">
            <div class="bike-avatar" aria-hidden="true">
              <svg viewBox="0 0 24 24"><path d="M4 17h2l2-7h8l2 7h2M7 17a2 2 0 1 0 0 .01M17 17a2 2 0 1 0 0 .01M9 10l2-4h3l2 4"/></svg>
            </div>
            <div class="bike-card-title">
              <div class="bike-card-title-row">
                <h3>${escapeHtml(bike.name)}</h3>
                ${mileageCheckIsStale(bike) ? '<span class="mileage-check-badge" title="Χρειάζεται έλεγχος χιλιομέτρων" aria-label="Χρειάζεται έλεγχος χιλιομέτρων"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 6v6l4 2m5-2a9 9 0 1 1-18 0 9 9 0 0 1 18 0Z"/></svg><span>Έλεγχος</span></span>' : ''}
              </div>
              <p>${escapeHtml(checkText)}</p>
            </div>
            <svg class="bike-card-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
          </div>
          <div class="bike-card-metrics">
            <div class="bike-mini-metric">
              <span>Χιλιόμετρα τώρα</span>
              <strong>${formatKm(bike.currentKm)}</strong>
            </div>
            <div class="bike-mini-metric">
              <span>Επόμενο σέρβις</span>
              <strong>${formatKm(bike.nextServiceKm)}</strong>
            </div>
          </div>
          <div class="bike-card-footer">
            <span class="bike-status-stack">
              <span class="status-pill ${status.key}">${escapeHtml(status.label)}</span>
              ${majorNeedsAttention(bike) ? '<span class="major-service-chip ' + escapeHtml(major.key) + '">' + escapeHtml(major.label) + '</span>' : ''}
            </span>
            <small>${majorNeedsAttention(bike) ? escapeHtml(major.message) : escapeHtml(status.short)}</small>
          </div>
        </button>
      `;
    });
    const bikeCardsMarkup = cards.join("");
    // Keep the existing card nodes/paint layers when Back or an unchanged sync
    // yields identical content. Changed data still rebuilds the list normally.
    if (bikeCardsMarkup !== renderedBikeCards) {
      if (projectedFleet) {
        const list = elements.bikeList;
        const existing = new Map(Array.from(list.children).map(card => [card.dataset.bikeId, card]));
        ordered.forEach((bike, index) => {
          let card = existing.get(bike.id);
          existing.delete(bike.id);
          if (!card || renderedCardById.get(bike.id) !== cards[index]) {
            const template = document.createElement('template');
            template.innerHTML = cards[index].trim();
            const next = template.content.firstElementChild;
            if (card) card.replaceWith(next);
            card = next;
            renderedCardById.set(bike.id, cards[index]);
          }
          if (list.children[index] !== card) list.insertBefore(card, list.children[index] || null);
        });
        for (const [id, node] of existing) { node.remove(); renderedCardById.delete(id); }
      } else {
        elements.bikeList.innerHTML = bikeCardsMarkup;
        renderedCardById.clear();
      }
      renderedBikeCards = bikeCardsMarkup;
    }
  }

  function attentionIds(records) {
    return records.map(function (bike) { return String(bike && bike.id || ""); }).filter(Boolean);
  }

  function renderFleetAlert(attention, overdue, majorAttention) {
    if (!attention.length) {
      elements.fleetAlert.classList.add("is-hidden");
      elements.fleetAlert.dataset.alertFilter = "";
      return;
    }

    const target = overdue.length ? overdue : (majorAttention.length ? majorAttention : attention);
    const names = target.slice(0, 3).map(function (bike) { return bike.name; }).join(", ");
    const extra = target.length > 3 ? " +" + (target.length - 3) : "";
    elements.fleetAlert.classList.remove("is-hidden", "danger");
    elements.fleetAlert.dataset.alertFilter = overdue.length ? "overdue" : "attention";

    if (overdue.length) {
      elements.fleetAlert.classList.add("danger");
      elements.fleetAlertTitle.textContent = overdue.length === 1
        ? "1 μηχανάκι έχει περάσει το σέρβις"
        : overdue.length + " μηχανάκια έχουν περάσει το σέρβις";
      elements.fleetAlertText.textContent = names + extra;
    } else if (majorAttention.length) {
      elements.fleetAlertTitle.textContent = majorAttention.length === 1
        ? "1 μηχανάκι χρειάζεται μεγάλο service"
        : majorAttention.length + " μηχανάκια χρειάζονται μεγάλο service";
      elements.fleetAlertText.textContent = names + extra + " · η υπενθύμιση παραμένει μέχρι να δηλωθεί ότι έγινε";
    } else {
      elements.fleetAlertTitle.textContent = attention.length === 1
        ? "1 μηχανάκι πλησιάζει το σέρβις"
        : attention.length + " μηχανάκια πλησιάζουν το σέρβις";
      elements.fleetAlertText.textContent = names + extra;
    }
  }

  function renderMileageCheckAlert(staleChecks) {
    if (!elements.mileageCheckAlert) return;
    if (!staleChecks.length) {
      elements.mileageCheckAlert.classList.add("is-hidden");
      try { localStorage.removeItem(MILEAGE_CHECK_ALERT_SIGNATURE_KEY); } catch (error) {}
      return;
    }
    const names = staleChecks.slice(0, 3).map(function (bike) { return bike.name; }).join(", ");
    const extra = staleChecks.length > 3 ? " +" + (staleChecks.length - 3) : "";
    elements.mileageCheckAlert.classList.remove("is-hidden");
    elements.mileageCheckAlert.dataset.alertFilter = "mileage";
    elements.mileageCheckAlertTitle.textContent = staleChecks.length === 1
      ? "Χρειάζεται έλεγχος χιλιομέτρων"
      : staleChecks.length + " μηχανάκια χρειάζονται έλεγχο χιλιομέτρων";
    elements.mileageCheckAlertText.textContent = names + extra + " · δεν έχει γίνει έλεγχος για τουλάχιστον " + MILEAGE_CHECK_STALE_DAYS + " ημέρες.";

    if (window.AndroidFleet && typeof window.AndroidFleet.notifyAlert === "function") {
      const signature = staleChecks.map(function (bike) { return String(bike.id) + ":" + String(bike.lastCheckedAt || bike.createdAt || ""); }).sort().join("|");
      try {
        const previous = localStorage.getItem(MILEAGE_CHECK_ALERT_SIGNATURE_KEY) || "";
        if (signature !== previous) {
          localStorage.setItem(MILEAGE_CHECK_ALERT_SIGNATURE_KEY, signature);
          window.AndroidFleet.notifyAlert(
            "mileage-check-stale",
            "Έλεγχος χιλιομέτρων",
            names + extra + " · δεν έχει γίνει έλεγχος για " + MILEAGE_CHECK_STALE_DAYS + "+ ημέρες.",
            "warning"
          );
        }
      } catch (error) {}
    }
  }

  function renderQuickBikeSelect() {
    const selected = elements.quickBikeSelect.value;
    const bike = getBike(selected);
    if (!bike) elements.quickBikeSelect.value = "";
    elements.quickBikePicker.disabled = bikes.length === 0;
    elements.quickCurrentKm.disabled = bikes.length === 0;
    elements.quickCheckForm.querySelector('button[type="submit"]').disabled = bikes.length === 0 || mileageCheckSaving;
    if (bike) {
      const status = getStatus(bike);
      elements.quickBikePickerLabel.textContent = bike.name;
      elements.quickBikePickerMeta.textContent = formatKm(bike.currentKm) + " τώρα · επόμενο " + formatKm(bike.nextServiceKm);
      elements.quickBikePickerStatus.textContent = status.label;
      elements.quickBikePickerStatus.className = "picker-status " + status.key;
    } else {
      elements.quickBikePickerLabel.textContent = bikes.length ? "Διάλεξε μηχανάκι" : "Δεν υπάρχουν μηχανάκια";
      elements.quickBikePickerMeta.textContent = bikes.length ? "Πάτησε για να ανοίξει η λίστα" : "Πρόσθεσε πρώτα ένα μηχανάκι";
      elements.quickBikePickerStatus.className = "picker-status is-hidden";
    }
    if (elements.quickMajorHint) {
      if (bike) {
        const major = getMajorServicePlan(bike);
        elements.quickMajorHint.className = "major-service-hint " + major.key;
        elements.quickMajorHint.innerHTML = "<strong>" + escapeHtml(major.label) + "</strong><span>" + escapeHtml(major.message) + "</span>";
      } else {
        elements.quickMajorHint.className = "major-service-hint is-hidden";
        elements.quickMajorHint.textContent = "";
      }
    }
    renderBikePickerList(elements.bikePickerSearch.value || "");
  }

  function renderBikePickerList(query) {
    const needle = String(query || "").trim().toLocaleLowerCase("el");
    const matches = bikes.slice().sort(function (a, b) {
      const left = invoicePlateKey(a.name) || a.name;
      const right = invoicePlateKey(b.name) || b.name;
      return left.localeCompare(right, 'el', { numeric: true }) || String(a.id).localeCompare(String(b.id));
    }).filter(function (bike) {
      return !needle || bike.name.toLocaleLowerCase("el").includes(needle);
    });
    if (!matches.length) {
      elements.bikePickerList.innerHTML = '<p class="picker-empty">Δεν βρέθηκε μηχανάκι.</p>';
      return;
    }
    elements.bikePickerList.innerHTML = matches.map(function (bike) {
      const status = getStatus(bike);
      const selected = elements.quickBikeSelect.value === bike.id;
      return `
        <button class="picker-bike-option${selected ? " selected" : ""}" type="button" data-pick-bike="${escapeHtml(bike.id)}">
          <span class="picker-option-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24"><path d="M4 17h2l2-7h8l2 7h2M7 17a2 2 0 1 0 0 .01M17 17a2 2 0 1 0 0 .01M9 10l2-4h3l2 4"/></svg>
          </span>
          <span class="picker-option-copy">
            <strong>${escapeHtml(bike.name)}</strong>
            <small>${formatKm(bike.currentKm)} τώρα · σέρβις ${formatKm(bike.nextServiceKm)}</small>
          </span>
          <span class="picker-option-state">
            <span>${escapeHtml(status.label)}</span>
            <small>${escapeHtml(status.short)}</small>
          </span>
        </button>
      `;
    }).join("");
  }

  function openBikePicker() {
    if (!bikes.length) return;
    elements.bikePickerSearch.value = "";
    renderBikePickerList("");
    elements.bikePickerDialog.showModal();
  }

  function selectQuickBike(bikeId) {
    const bike = getBike(bikeId);
    if (!bike) return;
    elements.quickBikeSelect.value = bike.id;
    elements.quickCheckError.textContent = "";
    elements.quickCheckResult.classList.add("is-hidden");
    elements.quickCurrentKm.value = bike.currentKm;
    renderQuickBikeSelect();
    elements.bikePickerDialog.close();
  }

  function openQuickCheck(pushState, bikeId) {
    fleetMotionController()?.finish();
    if (pushState !== false && !elements.homeView.classList.contains("is-hidden")) homeListPosition = window.FleetMotion?.capture(elements.homeView);
    const requestedBike = bikeId ? getBike(bikeId) : getBike(elements.quickBikeSelect.value);
    elements.serviceOrderView.classList.add("is-hidden");
    if (requestedBike) {
      elements.quickBikeSelect.value = requestedBike.id;
      elements.quickCurrentKm.value = requestedBike.currentKm;
    }
    elements.homeView.classList.add("is-hidden");
    elements.detailView.classList.add("is-hidden");
    elements.quickCheckView.classList.remove("is-hidden");
    setDetailPresentation(true, "quick-check");
    renderQuickBikeSelect();
    window.scrollTo(0, 0);
    if (pushState !== false) {
      try {
        history.pushState({ view: "quick-check", bikeId: requestedBike ? requestedBike.id : "" }, "", "#kilometers");
      } catch (error) {}
    }
    setTimeout(function () {
      if (requestedBike) elements.quickCurrentKm.focus();
      else elements.quickBikePicker.focus();
    }, 60);
  }

  function showHome() {
    fleetMotionController()?.finish();
    const closingBikeId = activeBikeId;
    const update = function () {
      activeBikeId = null;
      elements.serviceOrderView.classList.add("is-hidden");
      elements.quickCheckView.classList.add("is-hidden");
      elements.detailView.classList.add("is-hidden");
      elements.homeView.classList.remove("is-hidden");
      setDetailPresentation(false, "home");
      renderArchiveAccess();
      renderHome();
      if (homeListPosition && window.FleetMotion) window.FleetMotion.restore(elements.homeView, homeListPosition, true);
      else window.scrollTo(0, 0);
    };
    const resolveCard = function () { return Array.from(elements.bikeList.querySelectorAll("[data-bike-id]")).find(node => node.dataset.bikeId === closingBikeId); };
    if (closingBikeId && fleetMotionController()) fleetMotionController().card({ opening: false, resolveCard, detail: elements.detailView, update });
    else update();
  }

  function openDetail(bikeId, pushState) {
    fleetMotionController()?.finish();
    const bike = getBike(bikeId);
    if (!bike) { showHome(); return; }
    const fromHome = !elements.homeView.classList.contains("is-hidden");
    const resolveCard = function () { return Array.from(elements.bikeList.querySelectorAll("[data-bike-id]")).find(node => node.dataset.bikeId === bikeId); };
    if (fromHome) homeListPosition = window.FleetMotion?.capture(elements.homeView, resolveCard());
    if (!elements.serviceOrderView.classList.contains("is-hidden")) serviceOrderPosition = window.FleetMotion?.capture(elements.serviceOrderView);
    const update = function () {
      activeBikeId = bikeId;
      activeHistoryFilter = "service";
      refreshBikeTab();
      elements.serviceOrderView.classList.add("is-hidden");
      elements.homeView.classList.add("is-hidden");
      elements.quickCheckView.classList.add("is-hidden");
      elements.detailView.classList.remove("is-hidden");
      setDetailPresentation(true, "detail");
      renderArchiveAccess();
      window.scrollTo(0, 0);
      elements.detailName.setAttribute("tabindex", "-1");
      elements.detailName.focus({ preventScroll: true });
    };
    if (pushState !== false) {
      try {
        history.replaceState(Object.assign({}, history.state, { fleetListPosition: fromHome ? homeListPosition : serviceOrderPosition }), "");
        history.pushState({ view: "detail", bikeId: bikeId }, "", "#bike=" + encodeURIComponent(bikeId));
      } catch (error) {}
    }
    if (fromHome && fleetMotionController()) fleetMotionController().card({ opening: true, resolveCard, detail: elements.detailView, update });
    else update();
  }

  function stripInvoicePartCode(value) {
    const original = String(value || "").trim();
    let text = original;
    text = text.replace(/^\s*(?:κωδ(?:ικός)?|κωδ\.?|code|sku|item\s*code|ref(?:erence)?)[\s:#№-]*[A-ZΑ-Ω0-9][A-ZΑ-Ω0-9./_-]{1,}\s*(?:[-–—:|]\s*)?/iu, "");
    text = text.replace(/^\s*[A-ZΑ-Ω]{1,6}[-_/]?\d{3,}\s*[-–—:|]\s*/iu, "");
    text = text.replace(/^\s*\d{4,}\s*[-–—:|]\s*/, "");
    text = text.replace(/^\s*\d{4,}\s+(?=[A-Za-zΑ-ΩΆΈΉΊΌΎΏΪΫα-ωάέήίόύώϊϋ])/u, "");
    return (text.trim() || original).slice(0, 500);
  }

  function qrTimestampMs(value) {
    const raw = String(value == null ? "" : value).trim();
    if (/^-?\d+(?:\.\d+)?$/.test(raw)) {
      const numeric = Number(raw);
      if (Number.isFinite(numeric)) return Math.abs(numeric) < 100000000000 ? numeric * 1000 : numeric;
    }
    const parsed = Date.parse(raw);
    return Number.isFinite(parsed) ? parsed : NaN;
  }

  function qrElapsedLabelValue(seconds) {
    const numeric = Number(seconds);
    if (!Number.isFinite(numeric)) return "Χρόνος: —";
    const safeSeconds = Math.max(0, Math.floor(numeric));
    if (safeSeconds > 600) return "Χρόνος: >10:00";
    const minutes = Math.floor(safeSeconds / 60);
    const rest = String(safeSeconds % 60).padStart(2, "0");
    return minutes ? "Χρόνος: " + minutes + ":" + rest : "Χρόνος: 00:" + rest;
  }

  function qrProgressModel(data, now) {
    const value = data || {};
    const status = String(value.qrProcessingStatus || "processing");
    const rawProgress = Number(value.qrProcessingProgress);
    const reported = Math.max(5, Math.min(status === "completed" ? 100 : 95, Number.isFinite(rawProgress) ? rawProgress : 5));
    const started = qrTimestampMs(value.qrProcessingStartedAt);
    const updated = qrTimestampMs(value.qrProcessingUpdatedAt || value.qrProcessingStartedAt);
    const current = Number.isFinite(now) ? now : Date.now();
    const elapsedSeconds = Number.isFinite(started) ? Math.max(0, Math.floor((current - started) / 1000)) : 0;
    if (status === "completed") return { progress: 100, elapsedSeconds: elapsedSeconds, estimated: false };
    if (status === "error") return { progress: reported, elapsedSeconds: elapsedSeconds, estimated: false };
    const sinceUpdate = Number.isFinite(updated) ? Math.max(0, Math.floor((current - updated) / 1000)) : elapsedSeconds;
    const cap = reported <= 5 ? 55 : reported <= 55 ? 70 : reported <= 70 ? 95 : 98;
    const estimated = reported + Math.min(Math.max(0, cap - reported), Math.floor(sinceUpdate / 3));
    const progress = Math.max(reported, Math.min(cap, estimated));
    return { progress: progress, elapsedSeconds: elapsedSeconds, estimated: progress !== reported };
  }

  function qrElapsedLabel(data) {
    const model = qrProgressModel(data);
    const seconds = model.elapsedSeconds;
    if (!seconds && !String(data && data.qrProcessingStartedAt || "").trim()) return "Μόλις ξεκίνησε";
    return qrElapsedLabelValue(seconds);
  }

  const wigglyProgressRings = new Set();
  let wigglyProgressFrame = 0;
  const requestWigglyFrame = typeof window.requestAnimationFrame === "function"
    ? window.requestAnimationFrame.bind(window)
    : function (callback) { return window.setTimeout(function () { callback(Date.now()); }, 32); };

  function wigglyProgressReducedMotion() {
    return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }

  function clampWigglyProgress(value) {
    const numeric = Number(value);
    return Number.isFinite(numeric) ? Math.max(0, Math.min(100, numeric)) : 0;
  }

  function isWigglyProgressAttached(canvas) {
    return Boolean(canvas && (typeof canvas.isConnected === "boolean"
      ? canvas.isConnected
      : document.documentElement.contains(canvas)));
  }

  function drawWigglyProgressRing(canvas, time) {
    if (!isWigglyProgressAttached(canvas)) {
      wigglyProgressRings.delete(canvas);
      return;
    }
    let geometry = canvas.__wigglyGeometry;
    const deviceScale = Math.min(2, Math.max(1, Number(window.devicePixelRatio) || 1));
    if (!geometry || geometry.viewportWidth !== window.innerWidth || geometry.scale !== deviceScale) {
      const rect = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
      const computed = window.getComputedStyle ? window.getComputedStyle(canvas) : null;
      const cssWidth = Number(rect && rect.width) || Number(canvas.clientWidth) || Number.parseFloat(computed && computed.width) || 48;
      const cssHeight = Number(rect && rect.height) || Number(canvas.clientHeight) || Number.parseFloat(computed && computed.height) || cssWidth;
      geometry = { size: Math.max(24, Math.round(Math.min(cssWidth, cssHeight))), viewportWidth: window.innerWidth, scale: deviceScale };
      canvas.__wigglyGeometry = geometry;
    }
    const size = geometry.size;
    const pixelSize = Math.max(1, Math.round(size * deviceScale));
    if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
      canvas.width = pixelSize;
      canvas.height = pixelSize;
    }
    const context = canvas.getContext && canvas.getContext("2d");
    if (!context) return;
    context.setTransform(deviceScale, 0, 0, deviceScale, 0, 0);
    context.clearRect(0, 0, size, size);

    const targetProgress = clampWigglyProgress(canvas.dataset.progress);
    let displayedProgress = Number(canvas.__wigglyProgress);
    if (!Number.isFinite(displayedProgress)) displayedProgress = targetProgress;
    if (wigglyProgressReducedMotion()) displayedProgress = targetProgress;
    else displayedProgress += (targetProgress - displayedProgress) * .12;
    if (Math.abs(displayedProgress - targetProgress) < .05) displayedProgress = targetProgress;
    canvas.__wigglyProgress = displayedProgress;

    const status = String(canvas.dataset.status || "processing");
    const colors = status === "error"
      ? { track: "#f0d9de", value: "#c44052", glow: "rgba(196,64,82,.72)" }
      : status === "delayed"
        ? { track: "#f2e2bd", value: "#d9941b", glow: "rgba(217,148,27,.72)" }
        : status === "completed" || status === "confirmed"
          ? { track: "#d8ece7", value: "#0f9f82", glow: "rgba(15,159,130,.68)" }
          : { track: "#d8ece7", value: "#12bfa5", glow: "rgba(18,191,165,.76)" };
    const center = size / 2;
    const radius = size * .355;
    const lineWidth = Math.max(2.5, size * .078);
    const reducedMotion = wigglyProgressReducedMotion();
    const phase = reducedMotion ? 0 : (Number(time) || 0) * .00105;
    const rotation = reducedMotion || ["completed", "confirmed", "error"].includes(status) ? 0 : phase * .72;
    const steps = 180;
    const pointAt = function (fraction) {
      const angle = -Math.PI / 2 + ((fraction % 1 + 1) % 1) * Math.PI * 2;
      const wave = Math.sin(angle * 5 + phase * 3.2) * size * .026
        + Math.sin(angle * 9 - phase * 2.1) * size * .014
        + Math.sin(angle * 16 + phase * 1.25) * size * .006;
      const pulse = 1 + Math.sin(phase * 1.35) * .018;
      const distance = (radius + wave) * pulse;
      return { x: center + Math.cos(angle) * distance, y: center + Math.sin(angle) * distance };
    };
    const trace = function (fraction, start) {
      const count = Math.max(1, Math.round(steps * Math.max(0, Math.min(1, fraction))));
      context.beginPath();
      for (let index = 0; index <= count; index += 1) {
        const point = pointAt(index / steps + (start || 0));
        if (!index) context.moveTo(point.x, point.y);
        else context.lineTo(point.x, point.y);
      }
    };

    context.save();
    context.lineCap = "round";
    context.lineJoin = "round";
    trace(1);
    context.strokeStyle = colors.track;
    context.lineWidth = lineWidth;
    context.stroke();
    if (displayedProgress > 0) {
      trace(displayedProgress / 100, rotation / (Math.PI * 2));
      context.strokeStyle = colors.value;
      context.lineWidth = lineWidth;
      context.shadowColor = colors.glow;
      context.shadowBlur = size * .09;
      context.stroke();
      context.shadowBlur = 0;
      context.globalAlpha = .86;
      context.setLineDash([Math.max(1, size * .035), Math.max(2, size * .085)]);
      context.lineDashOffset = -(phase * size * 1.8);
      context.strokeStyle = colors.glow;
      context.lineWidth = Math.max(1.1, lineWidth * .34);
      context.stroke();
      context.setLineDash([]);
      context.globalAlpha = 1;
    }
    context.restore();
  }

  function animateWigglyProgressRings(time) {
    wigglyProgressFrame = 0;
    wigglyProgressRings.forEach(function (canvas) { drawWigglyProgressRing(canvas, time); });
    if (wigglyProgressRings.size && !wigglyProgressReducedMotion()) {
      wigglyProgressFrame = requestWigglyFrame(animateWigglyProgressRings);
    }
  }

  function refreshWigglyProgressRings(root) {
    const scope = root || document;
    if (!scope || !scope.querySelectorAll) return;
    scope.querySelectorAll("[data-wiggly-progress]").forEach(function (canvas) { wigglyProgressRings.add(canvas); });
    if (wigglyProgressReducedMotion()) {
      wigglyProgressRings.forEach(function (canvas) { drawWigglyProgressRing(canvas, Date.now()); });
    } else if (!wigglyProgressFrame) {
      wigglyProgressFrame = requestWigglyFrame(animateWigglyProgressRings);
    }
  }

  function qrEntryState(entry) {
    return window.FleetServiceModel.qrDocumentState(entry);
  }

  const qrNoticeMemory = new Set();
  const qrRetries = new Set();
  function notifyQrFailures(rows) {
    if(!fleetScreenActive())return;
    const key='fleet-qr-notices:'+String(currentUser?.id||'local');let saved=[];
    try{saved=JSON.parse(localStorage.getItem(key)||'[]');}catch(error){}
    const seen=new Set(Array.isArray(saved)?saved:[]),fresh=[];
    for(const row of rows){
      if(row.state.needsVerification)continue;
      const data=row.state.data,id=[row.bike.id,row.entry.id,data.qrJobId||data.qrUrl,row.state.status,data.qrProcessingStartedAt||'initial'].join('|');
      if(seen.has(id)||qrNoticeMemory.has(key+id))continue;
      seen.add(id);qrNoticeMemory.add(key+id);fresh.push(row);
    }
    if(!fresh.length)return;
    try{localStorage.setItem(key,JSON.stringify([...seen].slice(-100)));}catch(error){}
    const first=fresh[0];
    showToast(fresh.length>1?fresh.length+' τιμολόγια χρειάζονται έλεγχο. Άνοιξε την προειδοποίηση στο Fleet.':first.bike.name+' · '+formatDate(first.entry.date)+': '+(first.state.data.qrProcessingError||'Η επεξεργασία καθυστερεί. Έλεγξε τον Server ή πάτησε Επανάληψη.'));
  }

  function renderQrAttention() {
    const list=document.getElementById('bikeList');if(!list)return;
    const rows=projectedFleet ? [] : window.FleetServiceModel.qrAttentionRows(bikes);let banner=document.getElementById('qrAttentionBanner');
    if(!banner){banner=document.createElement('button');banner.id='qrAttentionBanner';banner.type='button';banner.className='secondary-action ui-qr-attention';list.before(banner);}
    if (projectedFleet) {
      banner.hidden = !qrAttentionCount;
      banner.textContent = qrAttentionCount + (qrAttentionCount === 1 ? ' τιμολόγιο χρειάζεται έλεγχο' : ' τιμολόγια χρειάζονται έλεγχο');
      banner.onclick = async function () {
        const token = webToken;
        try {
          const response = await fetchReadWithRetry(apiBase + '/api/sync?view=qr-attention&details=1', { headers: requestHeaders(false), cache: 'no-store' });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || 'Δεν φορτώθηκαν οι εκκρεμότητες QR.');
          if (token !== webToken) return;
          if (!Array.isArray(result.entryIds) || result.count !== result.entryIds.length) throw new Error('Δεν επιβεβαιώθηκε η λίστα εκκρεμοτήτων QR.');
          qrAttentionCount = result.count;
          renderQrAttention();
          if (result.entryIds.length) window.FleetFollowup.open('pending', { entryIds: result.entryIds, qrAlerts: true });
        } catch (error) { showToast(error.message); }
      };
      return;
    }
    banner.hidden=!rows.length;
    if(rows.length){const first=rows[0];banner.innerHTML='<strong>'+rows.length+' '+(rows.length===1?'τιμολόγιο χρειάζεται έλεγχο':'τιμολόγια χρειάζονται έλεγχο')+'</strong><small>'+escapeHtml(first.bike.name+' · '+formatDate(first.entry.date))+' · Πάτησε για έλεγχο και επανάληψη</small>';banner.onclick=()=>window.FleetFollowup.open('pending',{entryIds:rows.map(row=>row.key),qrAlerts:true});}
    notifyQrFailures(rows);
  }

  function refreshQrAttention() {
    if (!projectedFleet || !fleetScreenActive() || qrAttentionRequest || !webToken) return;
    const token = webToken;
    const request = (async function () {
      try {
        const response = await fetchReadWithRetry(apiBase + '/api/sync?view=qr-attention', { headers: requestHeaders(false), cache: 'no-store' });
        const result = await response.json();
        if (response.ok && token === webToken && Number.isSafeInteger(result.count) && result.count >= 0) {
          qrAttentionCount = result.count;
          renderQrAttention();
        }
      } catch (error) { /* Keep the previous confirmed count. */ }
    })();
    qrAttentionRequest = request;
    request.finally(() => { if (qrAttentionRequest === request) qrAttentionRequest = null; });
  }

  function qrProcessingMarkup(entry) {
    const data = qrEntryState(entry)?.data || normalizeInvoiceData(entry && entry.invoiceData) || {};
    const status = String(data.qrProcessingStatus || "processing");
    const progressModel = qrProgressModel(data);
    const progress = progressModel.progress;
    const delayed = status === "delayed";
    const failed = status === "error" || status === "cancelled";
    const statusClass = failed ? " error" : delayed ? " delayed" : "";
    const statusLabel = failed ? "Το τιμολόγιο δεν ολοκληρώθηκε" : delayed ? "Χρειάζεται έλεγχος · διαθέσιμη επανάληψη" : "Το PDF δημιουργείται στον Server";
    const error = data.qrProcessingError ? '<p class="qr-processing-error">' + escapeHtml(data.qrProcessingError) + '</p>' : "";
    const retry = (failed || delayed) && canManageHistory()
      ? '<button type="button" class="document-retry-button" data-retry-qr="' + escapeHtml(data.qrJobId || 'legacy') + '" data-retry-qr-entry="' + escapeHtml(entry && entry.id || "") + '"'+(qrRetries.has(String(entry?.id))?' disabled':'')+'>Επανάληψη</button>'
      : "";
    return '<div class="history-documents"><div class="history-document-row qr-processing-card' + statusClass + '"><div class="qr-processing-main"><div class="qr-progress-ring" style="--progress:' + progress + '" aria-label="' + progress + '%"><canvas class="qr-progress-canvas" data-wiggly-progress data-progress="' + progress + '" data-status="' + escapeHtml(status) + '" width="96" height="96" aria-hidden="true"></canvas><strong>' + progress + '%</strong></div><div><strong>' + statusLabel + '</strong><span>' + escapeHtml(String(data.qrProcessingStage || "Αναμονή από τον Server")) + '</span><small>' + qrElapsedLabel(data) + (progressModel.estimated ? " · εκτίμηση" : "") + '</small>' + error + '</div></div>' + retry + '</div></div>';
  }

  function renderServiceReminders(bike,checkedIds) {
    const target=document.getElementById('serviceReminders'),pending=(bike?.nextServiceNotes||[]).filter(n=>n.status==='pending'),selected=new Set(checkedIds||[]);
    target.innerHTML=pending.length?'<p class="next-service-notice"><strong>'+pending.length+(pending.length===1?' εργασία περιμένει από προηγούμενη σημείωση':' εργασίες περιμένουν από προηγούμενη σημείωση')+'</strong><span>Επίλεξε μόνο όσες έγιναν σε αυτό το service. Θα προστεθούν στις εργασίες του και θα ολοκληρωθούν στη λίστα.</span></p>'+pending.map(n=>'<label class="next-service-check"><input type="checkbox" data-next-note-done value="'+escapeHtml(n.id)+'" '+(selected.has(n.id)?'checked':'')+'><span>'+escapeHtml(n.text)+'<small>Έγινε σε αυτό το service</small></span></label>').join(''):'<p class="service-action-help">Δεν υπάρχουν εκκρεμείς σημειώσεις για αυτή τη μηχανή.</p>';
  }
  function renderNextServiceCard(bike) {
    const card=document.getElementById('nextServiceCard');if(!card)return;
    const notes=window.FleetOperationsModel.nextServiceNotes(bike.nextServiceNotes),pending=notes.filter(n=>n.status==='pending'),past=notes.filter(n=>n.status!=='pending').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,20),manage=canManageHistory();
    if(card.dataset.bikeId!==bike.id){document.getElementById('nextServiceAdd').value='';document.getElementById('nextServiceError').textContent='';card.dataset.bikeId=bike.id;document.getElementById('nextServicePast').open=false;}
    document.getElementById('nextServiceCount').textContent=pending.length+(pending.length===1?' εκκρεμής':' εκκρεμείς');
    document.getElementById('nextServiceEditor').hidden=!manage;
    const buttons=(n,restore)=>manage?'<button type="button" class="ghost-button" data-next-note-action="'+(restore?'restore':'remove')+'" data-next-note-id="'+escapeHtml(n.id)+'" aria-label="'+(restore?'Επαναφορά: ':'Αφαίρεση: ')+escapeHtml(n.text)+'">'+(restore?'Επαναφορά':'Αφαίρεση')+'</button>':'';
    const list=pending.map(n=>'<div class="next-service-row"><span>'+escapeHtml(n.text)+'</span>'+buttons(n,false)+'</div>').join('')||'<p class="service-action-help">Δεν έχεις σημειώσει επόμενες εργασίες.</p>';
    if(document.getElementById('nextServiceList').innerHTML!==list)document.getElementById('nextServiceList').innerHTML=list;
    document.getElementById('nextServicePast').hidden=!past.length;
    document.getElementById('nextServicePastList').innerHTML=past.map(n=>'<div class="next-service-row"><span>'+escapeHtml(n.text)+'<small>'+(n.status==='completed'?'Ολοκληρώθηκε':'Αφαιρέθηκε')+' · '+escapeHtml(formatDate(n.updatedAt.slice(0,10)))+'</small></span>'+buttons(n,true)+'</div>').join('');
  }
  async function saveNextServiceNotes(action,id) {
    if(!canManageHistory())return showToast('Χρειάζεται πρόσβαση διαχείρισης.');
    const bikeId=activeBikeId,card=document.getElementById('nextServiceCard'),error=document.getElementById('nextServiceError');
    let bike = getBike(bikeId);
    if (projectedFleet && bike && !Array.isArray(bike.history)) {
      try { bike = await loadBikeRecord(bikeId); }
      catch (failure) { if (activeBikeId === bikeId) error.textContent=failure.message; return; }
    }
    if (activeBikeId !== bikeId) return;
    if(!bike||card.dataset.bikeId!==bike.id)return;
    const oldNotes=bike.nextServiceNotes,oldTime=bike.updatedAt;
    try {
      const O=window.FleetOperationsModel,notes=O.nextServiceNotes(bike.nextServiceNotes);let next;
      const now=new Date(Math.max(Date.now(),Date.parse(bike.updatedAt)||0,...notes.map(n=>Date.parse(n.updatedAt)+1))).toISOString();
      if(action==='add'){
        const text=document.getElementById('nextServiceAdd').value;if(!text.trim())throw new Error('Γράψε τουλάχιστον μία επόμενη εργασία.');
        next=O.changeNextServiceNotes(notes,{text,now,uid});
        if(next.length===notes.length)throw new Error('Οι εργασίες αυτές υπάρχουν ήδη στη λίστα.');
      }else{
        const note=notes.find(n=>n.id===id);if(!note)throw new Error('Η σημείωση άλλαξε. Άνοιξε ξανά την καρτέλα.');
        if(action==='restore'&&notes.filter(n=>n.status==='pending').length>=50)throw new Error('Μπορείς να έχεις έως 50 εκκρεμείς εργασίες.');
        next=O.nextServiceNotes(notes.map(n=>n.id===id?{...n,status:action==='restore'?'pending':'removed',updatedAt:now,completedEntryId:''}:n));
      }
      bike.nextServiceNotes=next;bike.updatedAt=now;saveBikes();
      if(action==='add')document.getElementById('nextServiceAdd').value='';error.textContent='';renderNextServiceCard(bike);
      showToast(action==='add'?'Οι επόμενες εργασίες αποθηκεύτηκαν. Θα εμφανιστούν στο νέο service.':action==='restore'?'Η εργασία επέστρεψε στις εκκρεμείς.':'Η σημείωση αφαιρέθηκε. Μπορείς να την επαναφέρεις από τις παλιές σημειώσεις.');
    }catch(e){bike.nextServiceNotes=oldNotes;bike.updatedAt=oldTime;error.textContent=e.message||'Δεν αποθηκεύτηκε η αλλαγή. Δοκίμασε ξανά.';}
  }

  function renderDetail() {
    const bike = getBike(activeBikeId);
    if (!bike) return;
    window.FleetUI?.setBikeContext(bike.id);
    const view = window.FleetUI?.currentBikeTab?.() || 'summary';
    const files = bikeViews.get(bikeViewKey(bike.id, 'files'))?.files;
    const prepared = Array.isArray(bike.history) ? bike : preparedBike(bike.id);
    if (!projectedFleet || view === 'files') {
      if (!projectedFleet || prepared || files) window.FleetUI?.renderBikeFiles(prepared || bike, prepared ? undefined : files);
      else document.getElementById('uiBikeFiles').textContent = 'Φορτώνονται τα τιμολόγια…';
    }
    const summary = bikeViews.get(bikeViewKey(bike.id, 'summary'));
    const service = prepared ? latestServiceRows([prepared])[0].latest : summary?.lastService;
    const latest = document.getElementById('detailLatestService');
    if (latest) {
      const tasks = service && (prepared ? serviceTasksForEntry(service) : service.tasks);
      latest.innerHTML = service
        ? '<p><strong>' + escapeHtml(formatDate(service.date)) + ' · ' + escapeHtml(formatKm(service.km)) + '</strong></p>' +
          (tasks?.length ? '<ul class="service-task-list">' + tasks.map(task => '<li>' + escapeHtml(task) + '</li>').join('') + '</ul>' : '')
        : (prepared || summary ? 'Δεν έχει καταχωριστεί service.' : 'Φορτώνεται το τελευταίο service…');
    }
    const notesCard = document.getElementById('nextServiceCard');
    notesCard.hidden = projectedFleet && !prepared && !summary;
    if (!notesCard.hidden) renderNextServiceCard(prepared || { ...bike, nextServiceNotes: summary?.bike.nextServiceNotes });
    const status = getStatus(bike);
    const major = getMajorServicePlan(bike);
    renderArchiveAccess();
    elements.detailName.textContent = bike.name;
    elements.detailStatusCard.className = "detail-status-card status-" + status.key;
    elements.detailStatusBadge.textContent = status.label;
    elements.detailLastCheck.textContent = bike.lastCheckedAt
      ? "Τελευταίος έλεγχος " + formatDate(bike.lastCheckedAt)
      : "Δεν έχει γίνει έλεγχος";
    elements.detailCurrentKm.textContent = formatKm(bike.currentKm);
    elements.detailNextService.textContent = formatKm(bike.nextServiceKm);
    elements.detailRemaining.textContent = status.remainingKm < 0
      ? "Πέρασε " + formatKm(Math.abs(status.remainingKm))
      : formatKm(status.remainingKm);
    elements.detailLastService.textContent = formatKm(bike.lastServiceKm);
    elements.detailInterval.textContent = formatKm(bike.intervalKm);
    elements.detailMajorService.textContent = major.label;
    elements.detailMajorServiceHint.textContent = major.message;
    elements.detailMajorServiceHint.className = "detail-major-hint " + major.key;
    if (projectedFleet && view !== 'history') return;
    if (projectedFleet && !prepared) {
      elements.historyCount.textContent = '—';
      elements.detailHistory.textContent = 'Φορτώνεται το ιστορικό…';
      return;
    }
    const selectedEntries = (prepared?.history || []).filter(entry => activeHistoryFilter === 'all' || entry.type === activeHistoryFilter);
    const historyEntries = historyEntriesForDisplay(selectedEntries);
    elements.historyFilterButtons.forEach(function (button) {
      const selected = button.dataset.historyFilter === activeHistoryFilter;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-selected', String(selected));
    });
    elements.historyCount.textContent = historyEntries.length +
      (historyEntries.length === 1 ? " εγγραφή" : " εγγραφές");

    if (!historyEntries.length) {
      elements.detailHistory.innerHTML = '<p class="history-empty">Δεν υπάρχουν ακόμη καταχωρήσεις.</p>';
      return;
    }

    elements.detailHistory.innerHTML = historyEntries.map(function (entry) {
      const isService = entry.type !== "check";
      const shiftManaged = String(entry.id || "").startsWith("shift-");
      const title = isService
        ? (/^Αρχική/.test(entry.notes || "") ? "Αρχική ένδειξη" : "Σέρβις")
        : "Έλεγχος χιλιομέτρων";
      const icon = isService
        ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14.7 6.3a5 5 0 0 0-6.4 6.4L3 18l3 3 5.3-5.3a5 5 0 0 0 6.4-6.4l-3 3-3-3 3-3Z"/></svg>'
        : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 17h2l2-7h8l2 7h2M7 17a2 2 0 1 0 0 .01M17 17a2 2 0 1 0 0 .01M9 10l2-4h3l2 4"/></svg>';
      const tasks = isService ? serviceTasksForEntry(entry) : [];
      const taskList = tasks.length
        ? '<ul class="service-task-list">' + tasks.map(function (task) { return "<li>" + escapeHtml(task) + "</li>"; }).join("") + "</ul>"
        : "";
      const oilBadge = isService && entry.oilChanged
        ? '<span class="oil-reset-badge">Νέος κύκλος λαδιών</span>'
        : "";
      const majorBadge = isService && entry.majorService
        ? '<span class="major-service-history-badge">Μεγάλο service · καταγράφηκε στα ' + formatKm(majorEntryMilestone(entry)) + '</span>'
        : "";
      const supplier = isService ? serviceSupplier(entry) : null;
      const workshop = supplier
        ? '<p class="history-workshop">' + escapeHtml(supplier.label) + ': ' + escapeHtml(supplier.value) + '</p>'
        : "";
      const entryInvoiceData = isService ? invoiceDataForEntry(entry) : null;
      const serviceCost = isService ? reportCost(entry) : "—";
      const costMarkup = isService && serviceCost !== "—"
        ? '<p class="history-cost"><strong>Κόστος service:</strong> ' + escapeHtml(serviceCost) + '</p>'
        : "";
      const mismatchWarnings = isService ? Array.from(new Set((entry.attachments || []).length
        ? entry.attachments.flatMap(function (file) { return invoiceWarnings(bike, entry, invoiceDataFromAttachment(file) || {}); })
        : invoiceWarnings(bike, entry, entryInvoiceData || {}))) : [];
      const warningMarkup = mismatchWarnings.length
        ? '<div class="history-invoice-warning" role="alert">' + mismatchWarnings.map(function (item) { return '⚠ ' + escapeHtml(item); }).join('<br>') + '</div>'
        : "";
      const sourceBadge = shiftManaged ? '<span class="history-source-badge">Από βάρδια</span>' : "";
      const attachments = isService && Array.isArray(entry.attachments) && entry.attachments.length
        ? '<div class="history-documents">' + entry.attachments.map(function (file) {
            const ocr = file.ocr && file.ocr.workPerformed ? ' · ' + escapeHtml(String(file.ocr.workPerformed).slice(0, 160)) : '';
            const safeName = escapeHtml(file.name);
            const viewButton = '<button type="button" class="document-button" data-view-document="' + escapeHtml(file.key) + '">📎 ' + safeName + ocr + '</button>';
            const downloadButton = '<button type="button" class="document-download-button" data-download-document="' + escapeHtml(file.key) + '" data-download-document-name="' + safeName + '" aria-label="Λήψη τιμολογίου">Λήψη</button>';
            const deleteButton = canManageHistory() && !shiftManaged
              ? '<button type="button" class="document-delete-button" data-delete-document="' + escapeHtml(file.key) + '" data-delete-document-entry="' + escapeHtml(entry.id) + '" aria-label="Διαγραφή τιμολογίου">Διαγραφή</button>'
              : '';
            const sources=(file.sourcePhoto?'<button type="button" class="document-button" data-view-document="'+escapeHtml(file.sourcePhoto.key)+'">Φωτογραφία</button>':'')+(file.qrUrl?'<button type="button" class="document-button" data-view-qr="'+escapeHtml(file.qrUrl)+'">QR</button>':'');
            return '<div class="history-document-row"><div class="history-document-main">' + viewButton + downloadButton + sources + '</div>' + deleteButton + renderInvoiceOcrDetails(file, entry) + '</div>';
          }).join("") + '</div>'
        : "";
      const qrData = normalizeInvoiceData(entry && entry.invoiceData) || {};
      const qrProgress = isService && qrEntryState(entry)?.visible
        ? qrProcessingMarkup(entry) : "";
      const historyActions = canManageHistory() && !shiftManaged
        ? '<div class="history-entry-actions"><button type="button" data-edit-history="' + escapeHtml(entry.id) + '" aria-label="Επεξεργασία καταχώρησης">Επεξεργασία</button><button class="danger" type="button" data-delete-history="' + escapeHtml(entry.id) + '" aria-label="Διαγραφή καταχώρησης">Διαγραφή</button></div>'
        : "";
      const backgroundSaveMarkup = backgroundHistorySaveMarkup(bike.id, entry.id);
      return `
        <article class="history-entry ${isService ? "service" : "check"}" data-history-entry="${escapeHtml(entry.id)}">
          <div class="history-icon">${icon}</div>
          <div class="history-content">
            <div class="history-top">
              <strong>${escapeHtml(title)}</strong>
              <time datetime="${escapeHtml(entry.date)}">${formatDate(entry.date)}</time>
            </div>
            <span class="history-km">${formatKm(entry.km)}</span>
            ${workshop}
            ${costMarkup}
            ${warningMarkup}
            ${entryInvoiceData && entryInvoiceData.correctedByUserAt ? '<small class="invoice-user-correction">✓ Ελέγχθηκε / διορθώθηκε από χρήστη</small>' : ""}
            ${oilBadge}
            ${majorBadge}
            ${sourceBadge}
            ${taskList}
            ${attachments}
            ${qrProgress}
            ${backgroundSaveMarkup}
            ${historyActions}
          </div>
        </article>
      `;
    }).join("");
    refreshWigglyProgressRings(elements.detailHistory);
    notifyQrFailures(window.FleetServiceModel.qrAttentionRows([bike]));
  }

  function getHistoryEntry(bike, entryId) {
    return bike && Array.isArray(bike.history)
      ? bike.history.find(function (entry) { return String(entry.id) === String(entryId); })
      : null;
  }

  function ensureLocalOilBaseline(bike, now) {
    if ((bike.history || []).some(function (entry) { return entry.type === "service" && entry.oilChanged; })) return;
    const previousKm = Math.max(0, Math.round(Number(bike.lastServiceKm) || 0));
    if (!previousKm) return;
    bike.history.push({
      id: uid(), type: "service", km: previousKm,
      date: /^\d{4}-\d{2}-\d{2}/.test(String(bike.createdAt || "")) ? String(bike.createdAt).slice(0, 10) : today(),
      notes: "Ιστορικό τελευταίας αλλαγής λαδιών", tasks: ["Ιστορικό τελευταίας αλλαγής λαδιών"],
      workshop: "", oilChanged: true, createdAt: now, updatedAt: now
    });
  }

  function recalculateCorrectedBike(bike) {
    const deleted = new Set(deletedHistoryIds(bike.historyDeletedIds));
    bike.history = (Array.isArray(bike.history) ? bike.history : []).filter(function (entry) { return !deleted.has(entry.id); });
    const metrics = correctedBikeMetrics(bike.history, bike.odometerFloorKm);
    bike.lastServiceKm = metrics.lastServiceKm;
    bike.currentKm = Math.max(metrics.lastServiceKm, metrics.currentKm);
    bike.nextServiceKm = bike.lastServiceKm + Number(bike.intervalKm);
    bike.lastCheckedAt = metrics.lastCheckedAt;
    bike.historyDeletedIds = Array.from(deleted).slice(0, 500);
    bike.updatedAt = new Date().toISOString();
    refreshMajorTracking(bike);
    return bike;
  }

  function openHistoryEntryDialog(entryId) {
    const bike = getBike(activeBikeId);
    const entry = getHistoryEntry(bike, entryId);
    if (!bike || !entry || !canManageHistory() || String(entry.id).startsWith("shift-")) return;
    const isService = entry.type !== "check";
    elements.historyEntryForm.reset();
    updateInvoiceFileName(elements.historyEntryInvoiceFile, elements.historyEntryInvoiceFileName);
    clearInvoiceQrStatus("history");
    elements.historyEntryError.textContent = "";
    elements.historyEntryBikeId.value = bike.id;
    elements.historyEntryId.value = entry.id;
    elements.historyEntryType.value = isService ? "service" : "check";
    elements.historyEntryDialogTitle.textContent = isService ? "Επεξεργασία σέρβις" : "Επεξεργασία ελέγχου χιλιομέτρων";
    elements.historyEntryContext.textContent = bike.name;
    elements.historyEntryKm.value = entry.km;
    elements.historyEntryDate.value = entry.date || today();
    elements.historyEntryServiceFields.classList.toggle("is-hidden", !isService);
    elements.historyEntryWorkshop.value = isService ? entry.workshop || "" : "";
    elements.historyEntryCost.value = isService ? entry.cost || "" : "";
    const tasks = isService && Array.isArray(entry.tasks) ? entry.tasks.filter(Boolean) : [];
    const common = new Set(Array.from(elements.historyEntryTaskInputs).map(function (input) { return input.value; }));
    elements.historyEntryTaskInputs.forEach(function (input) { input.checked = tasks.includes(input.value); });
    elements.historyEntryOilChanged.checked = isService && Boolean(entry.oilChanged);
    elements.historyEntryMajorService.checked = isService && Boolean(entry.majorService);
    elements.historyEntryNotes.value = tasks.filter(function (task) { return !common.has(task); }).join("\n");
    elements.historyEntryReason.value = "";
    elements.historyEntryDialog.showModal();
  }

  function localHistoryEdit(bike, entryId, payload) {
    const entry = getHistoryEntry(bike, entryId);
    if (!entry) throw new Error("Η καταχώρηση δεν βρέθηκε.");
    const now = new Date().toISOString();
    ensureLocalOilBaseline(bike, now);
    entry.km = payload.km;
    entry.date = payload.date;
    entry.createdAt = normalizedIso(entry.createdAt) || now;
    entry.updatedAt = now;
    if (entry.type === "service") {
      entry.tasks = payload.tasks;
      entry.notes = payload.tasks.join("\n");
      entry.workshop = payload.workshop;
      entry.cost = payload.cost;
      entry.oilChanged = payload.oilChanged;
      entry.majorService = payload.majorService;
      entry.majorServiceMilestoneKm = payload.majorService ? payload.km : 0;
    }
    bike.historyCorrectedAt = now;
    return recalculateCorrectedBike(bike);
  }

  function localHistoryDelete(bike, entryId) {
    const entry = getHistoryEntry(bike, entryId);
    if (!entry) throw new Error("Η καταχώρηση δεν βρέθηκε.");
    const now = new Date().toISOString();
    ensureLocalOilBaseline(bike, now);
    bike.history = bike.history.filter(function (item) { return item.id !== entryId; });
    bike.historyDeletedIds = deletedHistoryIds([entryId].concat(bike.historyDeletedIds || []));
    bike.historyCorrectedAt = now;
    return recalculateCorrectedBike(bike);
  }

  async function remoteHistoryAction(bikeId, entryId, action, payload) {
    const response = await fetch(apiBase + "/api/admin/fleet/" + encodeURIComponent(bikeId) + "/history/" + encodeURIComponent(entryId) + "/" + action, {
      method: "POST", headers: requestHeaders(true), body: JSON.stringify(payload), cache: "no-store"
    });
    const data = await response.json().catch(function () { return {}; });
    if (!response.ok) {
      if (response.status === 401) {
        try { sessionStorage.setItem("fleet-control-return-to-fleet", "1"); } catch (error) {}
        returnToPortal(true);
      }
      throw Object.assign(new Error(data.error || "Η διόρθωση δεν ολοκληρώθηκε."),{status:response.status});
    }
    return data;
  }

  async function readQrFromFile(file) {
    const isImage = file && (String(file.type || "").startsWith("image/") || /\.(jpe?g|png|webp|heic|heif)$/i.test(String(file.name || "")));
    if (!isImage || typeof window.jsQR !== "function") return "";
    let source;
    let objectUrl = "";
    try {
      if (typeof createImageBitmap === "function") {
        try { source = await createImageBitmap(file, { imageOrientation: "from-image" }); } catch (error) { source = null; }
      }
      if (!source) {
        objectUrl = URL.createObjectURL(file);
        source = await new Promise(function (resolve, reject) {
          const image = new Image();
          image.onload = function () { resolve(image); };
          image.onerror = reject;
          image.src = objectUrl;
        });
      }
      const maxSide = 2400;
      const sourceWidth = Number(source.width || source.videoWidth || 0);
      const sourceHeight = Number(source.height || source.videoHeight || 0);
      if (!sourceWidth || !sourceHeight) return "";
      const scale = Math.min(1, maxSide / Math.max(sourceWidth, sourceHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(sourceWidth * scale));
      canvas.height = Math.max(1, Math.round(sourceHeight * scale));
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(source, 0, 0, canvas.width, canvas.height);
      const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
      const result = window.jsQR(pixels.data, pixels.width, pixels.height, { inversionAttempts: "attemptBoth" });
      return normalizeQrValue(result && result.data);
    } catch (error) {
      return "";
    } finally {
      if (source && typeof source.close === "function") source.close();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
  }

  async function resolveQrValue(value) {
    const qrValue = normalizeQrValue(value);
    if (!qrValue) return null;
    try {
      const response = await fetch(apiBase + "/api/service-documents/resolve-qr", {
        method: "POST",
        headers: requestHeaders(true),
        body: JSON.stringify({ value: qrValue }),
        cache: "no-store"
      });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) return { qrValue: qrValue, qrUrl: normalizeQrUrl(qrValue), error: data.error || "Δεν ήταν δυνατή η ανάγνωση της ηλεκτρονικής σελίδας." };
      return data;
    } catch (error) {
      return { qrValue: qrValue, qrUrl: normalizeQrUrl(qrValue), error: "Δεν ήταν δυνατή η επικοινωνία με την ηλεκτρονική σελίδα." };
    }
  }

  async function importQrDocument(bikeId, entryId, value, allowDuplicate, sourcePhotoKey) {
    const qrValue = normalizeQrValue(value);
    if (!qrValue) return null;
    try {
      const response = await fetch(apiBase + "/api/service-documents/import-qr", {
        method: "POST",
        headers: requestHeaders(true),
        body: JSON.stringify({ bikeId: String(bikeId), entryId: String(entryId), value: qrValue, allowDuplicate:allowDuplicate===true, sourcePhotoKey:sourcePhotoKey||"" }),
        cache: "no-store"
      });
      const data = await response.json().catch(function () { return {}; });
      if(data.code==="duplicate_invoice"&&!allowDuplicate){
        if(window.confirm("Το τιμολόγιο υπάρχει ήδη:\n"+(data.matches||[]).map(function(item){return item.bikeName+" · "+item.serviceDate;}).join("\n")+"\nΝα το προσθέσω και σε αυτό το service;"))return importQrDocument(bikeId,entryId,value,true,sourcePhotoKey);
        return {ok:false,error:"Το διπλό τιμολόγιο δεν προστέθηκε.",matches:data.matches};
      }
      if (!response.ok) throw new Error(data.error || "Δεν ήταν δυνατή η άντληση του τιμολογίου από το QR.");
      return data;
    } catch (error) {
      return { ok: false, qrValue: qrValue, qrUrl: normalizeQrUrl(qrValue), error: error && error.message ? error.message : "Δεν ήταν δυνατή η άντληση του τιμολογίου από το QR." };
    }
  }

  function updateQrProcessingLocal(bikeId, entryId, state) {
    const bike = getBike(bikeId);
    const entry = getHistoryEntry(bike, entryId);
    if (!bike || !entry) return;
    const current = normalizeInvoiceData(entry.invoiceData) || {};
    // Link a successful result before rendering its completion status. Otherwise
    // a genuine completed callback briefly looks like a missing-document error.
    if (state?.status === 'completed' && state.attachment?.key) {
      entry.attachments=(entry.attachments||[]).filter(file=>file.key!==state.attachment.key&&file.key!==state.attachment.sourcePhoto?.key).concat([state.attachment]);
    }
    const rawProgress = Number(state && state.progress);
    const storedProgress = Number(current.qrProcessingProgress);
    const safeProgress = Number.isFinite(rawProgress) ? rawProgress : Number.isFinite(storedProgress) ? storedProgress : 5;
    const next = Object.assign({}, current, {
      qrJobId: String(state && (state.jobId || state.id) || current.qrJobId || ""),
      qrProcessingStatus: String(state && state.status || "processing"),
      qrProcessingStartedAt: String(state && state.startedAt || current.qrProcessingStartedAt || new Date().toISOString()),
      qrProcessingUpdatedAt: new Date().toISOString(),
      qrProcessingError: String(state && (state.error || state.message) || ""),
      qrProcessingAttempts: String(Number(state && state.attempts || current.qrProcessingAttempts || 0)),
      qrProcessingProgress: String(Math.max(0, Math.min(100, safeProgress))),
      qrProcessingStage: String(state && (state.stage || state.progressStage) || current.qrProcessingStage || "Σε επεξεργασία από τον Server")
    });
    if (state && state.qrUrl && !next.qrUrl) next.qrUrl = normalizeQrUrl(state.qrUrl);
    entry.invoiceData = normalizeInvoiceData(next);
    entry.updatedAt = new Date().toISOString();
    bike.updatedAt = entry.updatedAt;
    saveBikes(false);
    if (activeBikeId && String(activeBikeId) === String(bikeId) && elements.detailHistory) renderDetail();
  }

  async function waitForQrDocumentJob(jobId, bikeId, entryId) {
    if (!jobId) return { status: "error", error: "Δεν βρέθηκε αναγνωριστικό εργασίας QR." };
    const attempts = 42;
    let latest = { status: "processing", jobId: jobId, progress: 5, stage: "Σε επεξεργασία από τον Server", attempts: 0 };
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      if (attempt > 0) await new Promise(function (resolve) { setTimeout(resolve, 3000); });
      try {
        const response = await fetch(apiBase + "/api/service-documents/jobs/" + encodeURIComponent(jobId), {
          headers: requestHeaders(true), cache: "no-store"
        });
        const data = await response.json().catch(function () { return {}; });
        if (!response.ok) {
          latest = { status: "delayed", jobId: jobId, progress: latest.progress, stage: "Δεν απαντά ο Server · θα ξαναδοκιμάσει", error: "Δεν ήταν δυνατή η ενημέρωση της εργασίας." };
          updateQrProcessingLocal(bikeId, entryId, latest);
          continue;
        }
        latest = Object.assign({ jobId: jobId }, data);
        updateQrProcessingLocal(bikeId, entryId, latest);
        if (data.status === "completed" && data.attachment) {
          const attachment = data.attachment;
          attachment.qrValue = attachment.qrValue || data.qrValue || "";
          attachment.qrUrl = attachment.qrUrl || data.qrUrl || normalizeQrUrl(attachment.qrValue);
          attachment.qrData = data.extracted || attachment.ocr || null;
          return { status: "completed", jobId: jobId, attachment: attachment, progress: 100, stage: "Ολοκληρώθηκε", attempts: data.attempts || 0 };
        }
        if (data.status === "error") return latest;
      } catch (error) {
        // The service is already saved. A later normal sync can still deliver
        // the attachment if the temporary status request is interrupted.
      }
    }
    latest.status = latest.status === "error" ? "error" : "delayed";
    latest.stage = latest.stage || "Καθυστέρηση · άνοιξε την καρτέλα για επανάληψη";
    latest.error = latest.error || "Η επεξεργασία διαρκεί περισσότερο από το αναμενόμενο.";
    updateQrProcessingLocal(bikeId, entryId, latest);
    return latest;
  }

  async function uploadServiceDocument(bikeId, entryId, file, qrOverride) {
    if (!file) return null;
    const qrValue = normalizeQrValue(qrOverride) || await readQrFromFile(file);
    const body = new FormData();
    body.append("bikeId", String(bikeId));
    body.append("entryId", String(entryId));
    if (qrValue) body.append("qrValue", qrValue);
    body.append("file", file, file.name || "invoice");
    if(file.fleetUploadId)body.append("uploadId",file.fleetUploadId);
    const headers = {};
    if (webToken) headers.Authorization = "Bearer " + webToken;
    const response = await fetch(apiBase + "/api/service-documents", {
      method: "POST", headers: headers, body: body, cache: "no-store"
    });
    const data = await response.json().catch(function () { return {}; });
    if (!response.ok) throw new Error(data.error || "Η επισύναψη του τιμολογίου απέτυχε.");
    const attachment = data.attachment || null;
    if (!attachment) return null;
    if(qrValue&&String(attachment.contentType||'').startsWith('image/')){
      const imported=await importQrDocument(bikeId,entryId,qrValue,false,attachment.key);
      if(imported?.attachment)return imported.attachment;
      if(imported?.queued&&imported.jobId){attachment.pendingPdfJobId=imported.jobId;updateQrProcessingLocal(bikeId,entryId,{jobId:imported.jobId,status:'processing',progress:5,stage:'Η φωτογραφία και το QR αποθηκεύτηκαν · δημιουργείται το ηλεκτρονικό PDF',qrUrl:normalizeQrUrl(qrValue)});return attachment;}
      attachment.pendingPdfError='Η φωτογραφία αποθηκεύτηκε, αλλά το ηλεκτρονικό PDF δεν ξεκίνησε: '+(imported?.error||'Χρειάζεται επανάληψη.');
      attachment.ocrError=attachment.pendingPdfError;updateQrProcessingLocal(bikeId,entryId,{status:'error',progress:5,stage:'Το PDF δεν ξεκίνησε',error:attachment.pendingPdfError,qrUrl:normalizeQrUrl(qrValue)});
    }
    if (qrValue) {
      attachment.qrValue = qrValue;
      attachment.qrUrl = normalizeQrUrl(qrValue);
      const qrResult = await resolveQrValue(qrValue);
      if (qrResult) {
        attachment.qrUrl = qrResult.qrUrl || attachment.qrUrl;
        attachment.qrData = qrResult.extracted || null;
        attachment.qrError = qrResult.error || "";
      }
    }
    if (attachment.contentType === "application/pdf" || (attachment.contentType && attachment.contentType.indexOf("image/") === 0)) {
      try {
        const ocrResponse = await fetch(apiBase + "/api/service-documents/ocr", { method: "POST", headers: { "Content-Type": "application/json", ...(webToken ? { Authorization: "Bearer " + webToken } : {}) }, body: JSON.stringify({ key: attachment.key }), cache: "no-store" });
        const ocr = await ocrResponse.json().catch(function () { return {}; });
        if(ocrResponse.ok&&ocr.queued)showToast("Η ανάγνωση μπήκε στην τοπική ουρά του Server.");
        if (ocrResponse.ok && ocr.extracted) attachment.ocr = ocr.extracted;
        if (ocr.error) attachment.ocrError = ocr.error;
      } catch (error) {
        attachment.ocrError = "Δεν ολοκληρώθηκε η ανάγνωση OCR.";
      }
    }
    return attachment;
  }

  async function attachInvoiceToEntry(bikeId, entryId, file, qrValue, options) {
    options = options || {};
    let attachment = null;
    let qrFallbackMessage = "";
    let queuedQrJob = null;
    const normalizedQr = normalizeQrValue(qrValue);
    const localBike = getBike(bikeId);
    const localEntry = getHistoryEntry(localBike, entryId);
    if (normalizedQr && localBike && localEntry) {
      const qrUrl = normalizeQrUrl(normalizedQr);
      if (qrUrl) {
        localEntry.invoiceData = mergeInvoiceData({ qrUrl: qrUrl, source: "qr" }, localEntry.invoiceData);
        localEntry.updatedAt = new Date().toISOString();
        localBike.updatedAt = localEntry.updatedAt;
        saveBikes(false);
      }
    }
    if (normalizedQr && !(file && options.preferFile)) {
      const imported = await importQrDocument(bikeId, entryId, normalizedQr);
      if (imported && imported.attachment) {
        attachment = imported.attachment;
        attachment.qrValue = imported.qrValue || normalizedQr;
        attachment.qrUrl = imported.qrUrl || normalizeQrUrl(normalizedQr);
        attachment.qrData = imported.extracted || null;
        attachment.ocrError = imported.extractionError || "";
        if (imported.extracted && !attachment.ocr) attachment.ocr = imported.extracted;
        ensureAttachmentQr(attachment, normalizedQr);
      } else if (imported && imported.queued && imported.jobId) {
        queuedQrJob = imported.jobId;
        updateQrProcessingLocal(bikeId, entryId, {
          jobId: imported.jobId,
          status: "processing",
          progress: imported.progress || 5,
          stage: imported.stage || "QR αποθηκεύτηκε · αναμονή Server",
          qrUrl: imported.qrUrl || normalizeQrUrl(normalizedQr)
        });
        showToast("Το QR στάλθηκε στον Server για δημιουργία PDF…");
      } else {
        qrFallbackMessage = imported && imported.error
          ? imported.error
          : "Δεν βρέθηκε διαθέσιμο PDF από το QR.";
      }
    }
    if (!attachment && file) {
      attachment = await uploadServiceDocument(bikeId, entryId, file, normalizedQr);
      ensureAttachmentQr(attachment, normalizedQr);
      if (qrFallbackMessage) showToast("Το QR δεν έδωσε αρχείο. Χρησιμοποιήθηκε η φωτογραφία/PDF.");
    }
    if (!attachment && queuedQrJob && !file) {
      if (options.deferQrCompletion) {
        return { queued: true, jobId: queuedQrJob, status: "processing", qrValue: normalizedQr, qrUrl: normalizeQrUrl(normalizedQr) };
      }
      // The service form has already closed. Poll in this background task so
      // the local history is enriched as soon as the Server finishes the PDF.
      const jobResult = await waitForQrDocumentJob(queuedQrJob, bikeId, entryId);
      if (jobResult && jobResult.attachment) {
        attachment = jobResult.attachment;
        ensureAttachmentQr(attachment, normalizedQr);
      } else {
        const delayed = jobResult || { status: "delayed", jobId: queuedQrJob, progress: 5, stage: "Ο Server συνεχίζει στο παρασκήνιο" };
        showToast(delayed.status === "error" ? "Η επεξεργασία του QR απέτυχε. Υπάρχει κουμπί επανάληψης στο ιστορικό." : "Το QR αποθηκεύτηκε. Ο Server συνεχίζει στο παρασκήνιο.");
        return { queued: true, jobId: queuedQrJob, status: delayed.status, error: delayed.error || "", progress: delayed.progress || 5, stage: delayed.stage || "Σε επεξεργασία", qrValue: normalizedQr, qrUrl: normalizeQrUrl(normalizedQr) };
      }
    }
    if (!attachment) {
      if (qrFallbackMessage) throw new Error(qrFallbackMessage);
      return null;
    }
    const latestBike = getBike(bikeId);
    const latestEntry = getHistoryEntry(latestBike, entryId);
    if (!latestBike || !latestEntry) throw new Error("Το service δεν βρέθηκε μετά τον συγχρονισμό.");
    const reviewData = options.background
      ? invoiceDataFromAttachment(attachment)
      : await reviewInvoiceAttachment(attachment, latestBike, latestEntry);
    if (reviewData) applyInvoiceReviewToEntry(latestBike, latestEntry, attachment, reviewData);
    latestEntry.invoiceData = normalizeInvoiceData(Object.assign({}, latestEntry.invoiceData || {}, {
      qrJobId: attachment.pendingPdfJobId || queuedQrJob || (attachment && attachment.renderJobId) || "",
      qrProcessingStatus: attachment.pendingPdfJobId ? "processing" : attachment.pendingPdfError ? "error" : "completed",
      qrProcessingProgress: attachment.pendingPdfJobId || attachment.pendingPdfError ? "5" : "100",
      qrProcessingStage: attachment.pendingPdfJobId ? "Η φωτογραφία και το QR αποθηκεύτηκαν · δημιουργείται PDF" : attachment.pendingPdfError ? "Το PDF δεν ξεκίνησε" : "Ολοκληρώθηκε",
      qrProcessingError: attachment.pendingPdfError || "",
      qrProcessingUpdatedAt: new Date().toISOString()
    }));
    const existingAttachments = Array.isArray(latestEntry.attachments)
      ? latestEntry.attachments.filter(function (item) { return String(item.key) !== String(attachment.key) && String(item.key) !== String(attachment.sourcePhoto?.key || ""); })
      : [];
    latestEntry.attachments = existingAttachments.concat([attachment]);
    latestEntry.updatedAt = new Date().toISOString();
    latestBike.updatedAt = latestEntry.updatedAt;
    saveBikes();
    return attachment;
  }

  async function attachInvoicesToEntry(bikeId, entryId, files, qrValue, options) {
    files = Array.from(files || []).filter(function(file){const entry=getHistoryEntry(getBike(bikeId),entryId);return !file.fleetUploadId || !(entry && entry.attachments || []).some(function(a){return a.uploadId === file.fleetUploadId;});});
    options = options || {};
    const entry = getHistoryEntry(getBike(bikeId), entryId);
    const selectionError = invoiceSelectionError(entry, files, qrValue);
    if (selectionError) throw new Error(selectionError);
    const items = files.length ? files.map(function (file, index) {
      return { file: file, qrValue: index === 0 ? qrValue : "" };
    }) : normalizeQrValue(qrValue) ? [{ file: null, qrValue: qrValue }] : [];
    const result = { total: items.length, attachments: [], queued: [], failures: [] };
    for (const item of items) {
      try {
        const attachment = await attachInvoiceToEntry(bikeId, entryId, item.file, item.qrValue, Object.assign({}, options, { preferFile: Boolean(item.file) }));
        if (!attachment) throw new Error("Δεν αποθηκεύτηκε το τιμολόγιο.");
        if (attachment.queued) result.queued.push(attachment);
        else result.attachments.push(attachment);
      } catch (error) {
        result.failures.push({ file: item.file, qrValue: item.qrValue, name: item.file && item.file.name || "QR", error: error && error.message || "Η προσθήκη απέτυχε." });
      }
    }
    return result;
  }

  function invoiceBatchMessage(result) {
    const saved = result.attachments.length;
    if (result.failures.length) return "Προστέθηκαν " + saved + " από " + result.total + " τιμολόγια. Απέτυχε: " + result.failures.map(function (item) { return item.name; }).join(", ") + ". " + result.failures[0].error;
    if (result.queued.length) return "Το QR στάλθηκε στον Server. Η επεξεργασία συνεχίζεται στο παρασκήνιο.";
    return saved === 1 ? "Το τιμολόγιο προστέθηκε στο service." : "Προστέθηκαν " + saved + " τιμολόγια στο service.";
  }

  async function retryQrDocumentJob(bikeId, entryId, jobId) {
    if(qrRetries.has(String(entryId)))return;
    const original=getHistoryEntry(getBike(bikeId),entryId);if(!original)return;
    qrRetries.add(String(entryId));
    try {
      const request=async id=>{
        const response=await fetch(apiBase+'/api/admin/service-documents/restart',{method:'POST',headers:requestHeaders(true),body:JSON.stringify({jobId:id||'',bikeId,entryId,qrUrl:original.invoiceData?.qrUrl||''}),cache:'no-store'});
        return {response,data:await response.json().catch(()=>({}))};
      };
      let restarted=await request(jobId==='legacy'?'':jobId);
      // Old applied jobs may have expired from the queue. The stored QR still
      // allows a fenced new attempt without deleting any existing documents.
      if(restarted.response.status===404&&original.invoiceData?.qrUrl)restarted=await request('');
      if(!restarted.response.ok)throw new Error(restarted.data.error||'Δεν ξεκίνησε η νέα προσπάθεια.');
      const data=restarted.data,nextJob=data.jobId||jobId;
      if(data.attachment){updateQrProcessingLocal(bikeId,entryId,{...data,jobId:nextJob,status:'completed',progress:100,stage:'Ολοκληρώθηκε'});saveBikes();showToast('Το υπάρχον τιμολόγιο συνδέθηκε με το service.');return;}
      if(!nextJob||nextJob==='legacy')throw new Error('Δεν δόθηκε αναγνωριστικό νέας προσπάθειας.');
      updateQrProcessingLocal(bikeId,entryId,{jobId:nextJob,status:'processing',progress:5,stage:'Νέα προσπάθεια · αναμονή Server',startedAt:new Date().toISOString(),error:''});
      showToast('Η νέα προσπάθεια ξεκίνησε. Τα υπάρχοντα τιμολόγια διατηρούνται.');
      const result=await waitForQrDocumentJob(nextJob,bikeId,entryId);
      if(result?.attachment){updateQrProcessingLocal(bikeId,entryId,result);saveBikes();showToast('Το τιμολόγιο ολοκληρώθηκε και προστέθηκε στο service.');}
    } catch(error) {
      showToast(error?.message||'Η επανάληψη δεν ξεκίνησε. Δοκίμασε ξανά.');
    } finally {
      qrRetries.delete(String(entryId));
      if(String(activeBikeId)===String(bikeId))renderDetail();
    }
  }

  function invoiceReviewPayload(attachment) {
    const data = invoiceDataFromAttachment(attachment) || {};
    return {
      ...data,
      supplier: String(data.supplier || "").trim(),
      invoiceNumber: String(data.invoiceNumber || "").trim(),
      invoiceDate: String(data.invoiceDate || "").trim(),
      mark: String(data.mark || "").trim(),
      plate: String(data.plate || "").trim(),
      odometerKm: String(data.odometerKm || "").trim(),
      totalAmount: String(data.totalAmount || "").trim(),
      workPerformed: String(data.workPerformed || "").trim(),
      comments: String(data.comments || data.notes || "").trim(),
      laborAmount: String(data.laborAmount || "").trim(),
      netAmount: String(data.netAmount || "").trim(),
      vatAmount: String(data.vatAmount || "").trim(),
      parts: Array.isArray(data.parts) ? data.parts.slice() : [],
      rawText: String(data.rawText || "").trim(),
      source: String(data.source || (attachment.qrUrl ? "qr+ocr" : "ocr")),
      qrUrl: String(attachment.qrUrl || data.qrUrl || "").trim()
    };
  }

  function reviewInvoiceAttachment(attachment, bike, entry) {
    const initial = invoiceReviewPayload(attachment);
    const hasData = Object.keys(initial).some(function (key) { return !["source", "qrUrl", "parts", "rawText"].includes(key) && String(initial[key] || "").trim(); }) || initial.rawText;
    if (!hasData && !initial.qrUrl) return Promise.resolve(null);
    if (elements.serviceDialog.open) elements.serviceDialog.close();
    if (elements.historyEntryDialog.open) elements.historyEntryDialog.close();
    elements.invoiceReviewContext.textContent = (bike ? bike.name : "Το service") + " · " + (attachment.name || "τιμολόγιο");
    elements.invoiceReviewSource.textContent = initial.qrUrl
      ? "Βρέθηκε QR και ηλεκτρονική σελίδα τιμολογίου. Έλεγξε τα στοιχεία πριν αποθηκευτούν."
      : "Τα στοιχεία διαβάστηκαν από το αρχείο. Έλεγξε τα πριν αποθηκευτούν.";
    elements.invoiceReviewPlate.value = initial.plate;
    elements.invoiceReviewOdometerKm.value = initial.odometerKm;
    elements.invoiceReviewSupplier.value = initial.supplier;
    elements.invoiceReviewNumber.value = initial.invoiceNumber;
    elements.invoiceReviewDate.value = initial.invoiceDate;
    elements.invoiceReviewTotal.value = initial.totalAmount;
    elements.invoiceReviewWorkPerformed.value = invoiceWorkItems(initial).join("\n");
    elements.invoiceReviewComments.value = initial.comments;
    elements.invoiceReviewRawText.textContent = initial.rawText || "Δεν επιστράφηκε πλήρες κείμενο.";
    elements.invoiceReviewRawDetails.classList.toggle("is-hidden", !initial.rawText);
    const warning = invoiceWarnings(bike, entry, initial).map(function (item) { return "⚠ " + item; }).join("\n");
    elements.invoiceReviewMismatch.textContent = warning;
    elements.invoiceReviewMismatch.classList.toggle("is-hidden", !warning);
    elements.invoiceReviewError.textContent = attachment.ocrError || attachment.qrError || "";
    if (window.FleetServiceUI) window.FleetServiceUI.reviewExtras(elements.invoiceReviewForm, initial, function(field) {
      const values = { plate: elements.invoiceReviewPlate.value, odometerKm: elements.invoiceReviewOdometerKm.value, totalAmount: elements.invoiceReviewTotal.value, invoiceDate: elements.invoiceReviewDate.value };
      window.FleetServiceUI.pdfEvidence(function(){ return servicePdfBlob(attachment.key); }, field, values[field], attachment.name);
    }, function(){ window.FleetServiceUI.journal(entry, function(id){ return undoInvoiceDecision(bike, entry, id); }); });
    elements.invoiceReviewDialog.showModal();
    return new Promise(function (resolve) {
      let settled = false;
      const finish = function (accepted) {
        if (settled) return;
        settled = true;
        if (elements.invoiceReviewDialog.open) elements.invoiceReviewDialog.close();
        elements.invoiceReviewForm.removeEventListener("submit", onSubmit);
        elements.invoiceReviewKeepFileButton.removeEventListener("click", onKeep);
        elements.invoiceReviewDialog.removeEventListener("cancel", onCancel);
        elements.invoiceReviewDialog.removeEventListener("close", onClose);
        if (!accepted) return resolve(null);
        const result = {
          ...initial,
          correctedByUserAt: new Date().toISOString(),
          supplier: elements.invoiceReviewSupplier.value.trim(),
          invoiceNumber: elements.invoiceReviewNumber.value.trim(),
          invoiceDate: elements.invoiceReviewDate.value.trim(),
          mark: initial.mark,
          plate: elements.invoiceReviewPlate.value.trim(),
          odometerKm: elements.invoiceReviewOdometerKm.value.trim(),
          totalAmount: elements.invoiceReviewTotal.value.trim(),
          workPerformed: elements.invoiceReviewWorkPerformed.value.trim(),
          lineItems: elements.invoiceReviewWorkPerformed.value.split(/\r?\n/).map(function (item) { return item.trim(); }).filter(Boolean),
          comments: elements.invoiceReviewComments.value.trim(),
          laborAmount: initial.laborAmount,
          vatAmount: initial.vatAmount,
          parts: initial.parts,
          rawText: initial.rawText,
          source: initial.source,
          qrUrl: initial.qrUrl,
          confirmedAt: new Date().toISOString()
        };
        if (window.FleetServiceUI) {
          const tools = elements.invoiceReviewForm.querySelector("[data-service-review-tools]");
          result.netAmount = tools.querySelector("[data-service-net]").value.trim();
          result.vatAmount = tools.querySelector("[data-service-vat]").value.trim();
        }
        const submittedReview = normalizeInvoiceData(result) || {};
        for (const field of ["supplier","invoiceNumber","invoiceDate","plate","odometerKm","totalAmount","netAmount","vatAmount","workPerformed","comments"]) submittedReview[field] = String(result[field] || "");
        resolve(Object.assign(submittedReview, { userReviewIntent: true, applyServiceKmCorrection: Boolean(initial.serviceKmAfterCorrection) }));
      };
      const onSubmit = async function (event) {
        event.preventDefault();
        delete initial.serviceKmBeforeCorrection;
        delete initial.serviceKmAfterCorrection;
        const nextKm = parseInvoiceKm(elements.invoiceReviewOdometerKm.value);
        if (nextKm > 2000000000) { elements.invoiceReviewError.textContent = "Γράψε σωστά τα χιλιόμετρα."; return; }
        if (nextKm && nextKm !== Number(entry.km)) {
          const choice = window.FleetServiceUI ? await window.FleetServiceUI.mileage(entry.km, nextKm) : (window.confirm("Να διορθωθούν τα χιλιόμετρα του service;") ? "apply" : null);
          if (!choice) return;
          initial.mileageResolution = choice;
          initial.mileageResolutionEntryId = String(entry.id);
          initial.mileageResolutionRead = String(nextKm);
          initial.mileageResolutionServiceKm = String(choice === "apply" ? nextKm : entry.km);
          if (choice === "apply") { initial.serviceKmBeforeCorrection = String(entry.km); initial.serviceKmAfterCorrection = String(nextKm); }
        }
        if (elements.invoiceReviewPlate.value && invoicePlateKey(elements.invoiceReviewPlate.value) !== invoicePlateKey(bike.name)) {
          if (!window.confirm("Η πινακίδα διαφέρει. Να κρατηθεί το τιμολόγιο στο " + bike.name + ";")) return;
          initial.plateResolution = "kept-current";
          initial.plateResolutionBikeId = String(bike.id);
          initial.plateResolutionPlate = invoicePlateKey(bike.name);
          initial.plateResolutionRead = invoicePlateKey(elements.invoiceReviewPlate.value);
        }
        finish(true);
      };
      const onKeep = function () { finish(false); };
      const onCancel = function (event) { event.preventDefault(); finish(false); };
      const onClose = function () { finish(false); };
      elements.invoiceReviewForm.addEventListener("submit", onSubmit);
      elements.invoiceReviewKeepFileButton.addEventListener("click", onKeep);
      elements.invoiceReviewDialog.addEventListener("cancel", onCancel);
      elements.invoiceReviewDialog.addEventListener("close", onClose);
    });
  }

  async function reviewStoredServiceDocument(entryId, key) {
    const bike = getBike(activeBikeId), entry = getHistoryEntry(bike,entryId);
    const attachment=entry && (entry.attachments||[]).find(file=>String(file.key)===String(key));
    if (!bike || !entry || !attachment) return;
    const expected=String(entry.updatedAt||'');
    const reviewData=await reviewInvoiceAttachment(attachment,bike,entry);
    if (!reviewData) return;
    try {
      const result=await serviceReviewApi('/api/admin/service-documents/review', {bikeId:bike.id,entryId:entry.id,key:attachment.key,invoiceData:reviewData,keepOnCurrent:true,updateServiceKm:reviewData.applyServiceKmCorrection===true,mileageDecision:reviewData.mileageResolution,expectedServiceKm:Number(entry.km),expectedEntryUpdatedAt:expected});
      mergeBackgroundBike(result.bike); saveBikes(); renderDetail();
      showToast('Ο έλεγχος αποθηκεύτηκε. Οι δύο ενδείξεις διατηρούνται στο ιστορικό.');
    } catch(error) { showToast(error.message || 'Δεν αποθηκεύτηκε ο έλεγχος. Δοκίμασε ξανά.'); }
  }

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      const reader = new FileReader();
      reader.onload = function () {
        const value = String(reader.result || "");
        resolve(value.indexOf(",") >= 0 ? value.slice(value.indexOf(",") + 1) : value);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function openServiceDocument(attachment) {
    if (!attachment || !attachment.key) return;
    try {
      const headers = webToken ? { Authorization: "Bearer " + webToken } : {};
      const response = await fetch(apiBase + "/api/service-documents/" + attachment.key.split("/").map(encodeURIComponent).join("/"), { headers: headers, cache: "no-store" });
      if (!response.ok) throw new Error("Το τιμολόγιο δεν είναι διαθέσιμο.");
      const blob = await response.blob();
      if(String(blob.type).startsWith("image/")){window.FleetServiceUI?.previewDocument(()=>Promise.resolve(blob),"Αρχική φωτογραφία τιμολογίου");return;}
      if (window.AndroidFleet && typeof window.AndroidFleet.openPdf === "function") {
        window.AndroidFleet.openPdf(await blobToBase64(blob), attachment.name || "τιμολόγιο.pdf");
        return;
      }
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener");
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    } catch (error) { showToast(error.message || "Δεν ήταν δυνατή η προβολή του τιμολογίου."); }
  }

  async function downloadServiceDocument(attachment) {
    if (!attachment || !attachment.key) return;
    try {
      const headers = webToken ? { Authorization: "Bearer " + webToken } : {};
      const response = await fetch(apiBase + "/api/service-documents/" + attachment.key.split("/").map(encodeURIComponent).join("/"), { headers: headers, cache: "no-store" });
      if (!response.ok) throw new Error("Το τιμολόγιο δεν είναι διαθέσιμο.");
      const blob = await response.blob();
      if (window.AndroidFleet && typeof window.AndroidFleet.savePdf === "function") {
        window.AndroidFleet.savePdf(await blobToBase64(blob), attachment.name || "τιμολόγιο.pdf");
        return;
      }
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.name || "τιμολόγιο";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
    } catch (error) { showToast(error.message || "Δεν ήταν δυνατή η λήψη του τιμολογίου."); }
  }

  async function deleteServiceDocument(entryId, key) {
    const bike = getBike(activeBikeId);
    const entry = getHistoryEntry(bike, entryId);
    if (!bike || !entry || !key || !canManageHistory() || navigator.onLine === false) {
      if (navigator.onLine === false) showToast("Η διαγραφή τιμολογίου απαιτεί σύνδεση.");
      return;
    }
    const attachment = Array.isArray(entry.attachments)
      ? entry.attachments.find(function (file) { return String(file.key) === String(key); })
      : null;
    if (!attachment) return;
    if (!window.confirm("Να διαγραφεί οριστικά το τιμολόγιο «" + attachment.name + "» από το ιδιωτικό R2;")) return;
    const button = Array.from(elements.detailHistory.querySelectorAll("[data-delete-document]"))
      .find(function (candidate) { return candidate.dataset.deleteDocument === key; });
    if (button) button.disabled = true;
    try {
      const response = await fetch(apiBase + "/api/service-documents", {
        method: "DELETE",
        headers: requestHeaders(true),
        body: JSON.stringify({ bikeId: bike.id, entryId: entry.id, key: key }),
        cache: "no-store"
      });
      const data = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(data.error || "Η διαγραφή του τιμολογίου απέτυχε.");
      if (data.bike) replaceCorrectedBike(data.bike);
      showToast("Το τιμολόγιο διαγράφηκε οριστικά.");
    } catch (error) {
      if (button) button.disabled = false;
      showToast(error && error.message ? error.message : "Η διαγραφή του τιμολογίου απέτυχε.");
    }
  }

  function replaceCorrectedBike(value) {
    const normalized = normalizeBike(value);
    const index = bikes.findIndex(function (bike) { return bike.id === normalized.id; });
    if (index >= 0) bikes[index] = normalized;
    persistBikes();
    renderHome();
    renderDetail();
  }

  function mergeBackgroundBike(value) {
    const incoming = normalizeBike(value);
    if (!incoming) throw new Error("Δεν επιστράφηκε η ενημερωμένη μηχανή.");
    const index = bikes.findIndex(function (bike) { return bike.id === incoming.id; });
    if (index >= 0) bikes[index] = mergeBikeRecords(bikes[index], incoming);
    else bikes.push(incoming);
    persistBikes();
    renderHome();
    if (activeBikeId) renderDetail();
  }

  function backgroundHistorySaveMarkup(bikeId, entryId) {
    return Array.from(backgroundHistorySaves.values()).filter(function (job) {
      return job.bikeId === bikeId && job.entryId === entryId;
    }).map(function (job) {
      if (job.status === "error") return '<div class="history-invoice-warning" role="alert">Η αποθήκευση δεν ολοκληρώθηκε: ' + escapeHtml(job.error) + ' <button type="button" class="document-retry-button" data-retry-service-save="' + escapeHtml(job.id) + '">' + (job.requiresPreview?'Επανέλεγχος αλλαγών':'Επανάληψη') + '</button></div>';
      return '<div class="history-invoice-warning" role="status">' + (job.saved ? "Αποστολή τιμολογίων / QR στο παρασκήνιο…" : "Αποθήκευση αλλαγών στο παρασκήνιο…") + '</div>';
    }).join("");
  }

  function enqueueHistoryEntrySave(job) {
    job.status = "queued";
    backgroundHistorySaves.set(job.id, job);
    if (activeBikeId) renderDetail();
    historyEntrySaveQueue = historyEntrySaveQueue.catch(function () {}).then(function () {
      return runBackgroundHistorySave(job);
    });
  }

  async function runBackgroundHistorySave(job) {
    job.status = "running";
    try {
      if (!job.saved) {
        const result = await remoteHistoryAction(job.bikeId, job.entryId, "edit", job.payload);
        mergeBackgroundBike(result.bike);
        job.saved = true;
      }
      let invoiceResult = null;
      if (job.files.length || normalizeQrValue(job.qrValue)) {
        invoiceResult = await attachInvoicesToEntry(job.bikeId, job.entryId, job.files, job.qrValue, { background: true, deferQrCompletion: true });
        if (invoiceResult.failures.length) {
          job.files = invoiceResult.failures.filter(function (item) { return item.file; }).map(function (item) { return item.file; });
          job.qrValue = invoiceResult.failures.find(function (item) { return item.qrValue; })?.qrValue || "";
          throw new Error(invoiceBatchMessage(invoiceResult));
        }
      }
      backgroundHistorySaves.delete(job.id);
      showToast(job.label + " · " + (invoiceResult ? invoiceBatchMessage(invoiceResult) : "Οι αλλαγές αποθηκεύτηκαν."));
    } catch (error) {
      job.status = "error";
      job.requiresPreview=!job.saved&&Number(error.status)===409;
      job.error = error && error.message || "Η αποθήκευση απέτυχε.";
      showToast(job.label + " · " + job.error + " Μπορείς να πατήσεις Επανάληψη στο ιστορικό.");
    } finally {
      renderHome();
      if (activeBikeId) renderDetail();
    }
  }

  async function handleHistoryEntrySubmit(event) {
    event.preventDefault();
    const bike = getBike(elements.historyEntryBikeId.value);
    const entry = getHistoryEntry(bike, elements.historyEntryId.value);
    if (!bike || !entry || !canManageHistory()) return;
    const km = Math.round(Number(elements.historyEntryKm.value));
    const date = elements.historyEntryDate.value;
    const isService = entry.type === "service";
    const selected = isService ? Array.from(elements.historyEntryTaskInputs).filter(function (input) { return input.checked; }).map(function (input) { return input.value; }) : [];
    const custom = isService ? elements.historyEntryNotes.value.split(/\r?\n/).map(function (task) { return task.trim(); }).filter(Boolean) : [];
    let tasks = Array.from(new Set(selected.concat(custom))).slice(0, 5120);
    if (isService) {
      tasks = elements.historyEntryOilChanged.checked
        ? ["Αλλαγή λαδιών"].concat(tasks.filter(function (task) { return task !== "Αλλαγή λαδιών"; })).slice(0, 5120)
        : tasks.filter(function (task) { return task !== "Αλλαγή λαδιών"; });
      tasks = elements.historyEntryMajorService.checked
        ? ["Μεγάλο service"].concat(tasks.filter(function (task) { return task !== "Μεγάλο service"; })).slice(0, 5120)
        : tasks.filter(function (task) { return task !== "Μεγάλο service"; });
    }
    elements.historyEntryError.textContent = "";
    if (!Number.isFinite(km) || km < 0 || elements.historyEntryKm.value === "") {
      elements.historyEntryError.textContent = "Γράψε σωστά τα χιλιόμετρα.";
      return elements.historyEntryKm.focus();
    }
    if (!date) {
      elements.historyEntryError.textContent = "Διάλεξε ημερομηνία.";
      return elements.historyEntryDate.focus();
    }
    if (isService && !tasks.length) {
      elements.historyEntryError.textContent = "Διάλεξε ή γράψε τουλάχιστον μία εργασία.";
      return;
    }
    const invoiceFiles = isService ? selectedInvoiceFiles(elements.historyEntryInvoiceFile) : [];
    const invoiceQrValue = isService && elements.historyEntryInvoiceQrValue ? elements.historyEntryInvoiceQrValue.value : "";
    const targetedQr = invoiceQrValue && !invoiceFiles.length;
    const selectionError = invoiceSelectionError(entry, invoiceFiles, invoiceQrValue, targetedQr);
    if (selectionError) {
      elements.historyEntryError.textContent = selectionError;
      return;
    }
    const payload = {
      km: km, date: date, tasks: tasks,
      workshop: isService ? elements.historyEntryWorkshop.value.trim().slice(0, 120) : "",
      cost: isService ? elements.historyEntryCost.value.trim().slice(0, 60) : "",
      oilChanged: isService && elements.historyEntryOilChanged.checked,
      majorService: isService && elements.historyEntryMajorService.checked,
      ...(Number.isSafeInteger(entry.cloudRevision) ? { cloudRevision: entry.cloudRevision } : {}),
      reason: elements.historyEntryReason.value.trim().slice(0, 500)
    };
    if(typeof confirmServiceImpact==='function'&&!await confirmServiceImpact(bike,entry,'edit',payload))return;
    if (targetedQr) {
      try { await queueExistingServiceQr(bike,entry,invoiceQrValue); }
      catch (error) { elements.historyEntryError.textContent=error.message;return; }
      processServiceOutbox();
    }
    if (navigator.onLine === false) {
      localHistoryEdit(bike, entry.id, payload);
      saveBikes();
      elements.historyEntryDialog.close();
      renderHome();
      if (activeBikeId) renderDetail();
      showToast("Η διόρθωση αποθηκεύτηκε και θα συγχρονιστεί.");
      return;
    }
    const job = { id: uid(), bikeId: bike.id, entryId: entry.id, payload: payload, files: invoiceFiles.slice(), qrValue: targetedQr ? "" : String(invoiceQrValue || ""), saved: false, label: bike.name + " · " + formatDate(date) };
    elements.historyEntryDialog.close();
    showToast("Οι αλλαγές αποθηκεύονται στο παρασκήνιο. Μπορείς να συνεχίσεις στο επόμενο service.");
    enqueueHistoryEntrySave(job);
  }

  async function deleteHistoryEntry(entryId) {
    const bike = getBike(activeBikeId);
    const entry = getHistoryEntry(bike, entryId);
    if (!bike || !entry || !canManageHistory() || String(entry.id).startsWith("shift-")) return;
    if (navigator.onLine === false) {
      elements.historyEntryError.textContent = "Η ασφαλής διαγραφή απαιτεί σύνδεση, ώστε να αποθηκευτεί στον Κάδο ανακύκλωσης.";
      return;
    }
    const entryLabel = entry.type === "service" ? "το σέρβις" : "τον έλεγχο χιλιομέτρων";
    const deletePayload={confirmDelete:true,reason:elements.historyEntryReason.value.trim().slice(0,500)};
    if(typeof confirmServiceImpact==='function'){if(!await confirmServiceImpact(bike,entry,'delete',deletePayload))return;}else if(!window.confirm('Να μεταφερθεί η καταχώρηση στον Κάδο;'))return;
    elements.historyEntryError.textContent = "";
    elements.historyEntrySaveButton.disabled = true;
    elements.historyEntryDeleteButton.disabled = true;
    try {
      const result = await remoteHistoryAction(bike.id, entry.id, "delete", deletePayload);
      replaceCorrectedBike(result.bike);
      if (elements.historyEntryDialog.open) elements.historyEntryDialog.close();
      showToast("Η καταχώρηση μεταφέρθηκε στον Κάδο ανακύκλωσης.");
    } catch (error) {
      elements.historyEntryError.textContent = error && error.message ? error.message : "Η διαγραφή δεν ολοκληρώθηκε.";
      if (!elements.historyEntryDialog.open) showToast(elements.historyEntryError.textContent);
    } finally {
      elements.historyEntrySaveButton.disabled = false;
      elements.historyEntryDeleteButton.disabled = false;
    }
  }

  function updateMileage(bike, km, date, checkId = uid()) {
    const previous=Object.assign({},bike,{history:(bike.history||[]).slice()});
    const now = new Date().toISOString();
    bike.currentKm = Math.max(Number(bike.currentKm) || 0, km);
    bike.lastCheckedAt = date;
    bike.updatedAt = now;
    bike.history = (bike.history || []).filter(entry => entry.id !== checkId);
    bike.history.unshift({
      id: checkId,
      type: "check",
      km: km,
      date: date,
      notes: "",
      tasks: [],
      workshop: "",
      oilChanged: false,
      majorService: false,
      majorServiceMilestoneKm: 0,
      createdAt: now,
      updatedAt: now
    });
    refreshMajorTracking(bike);
    try {saveBikes();}catch(error){Object.assign(bike,previous);throw error;}
    const status = getStatus(bike);
    status.majorPlan = getMajorServicePlan(bike);
    return status;
  }

  function showCheckResult(bike, status, waitingForSync) {
    const majorCopy = status.majorPlan && majorNeedsAttention(bike)
      ? "<small class=\"check-major-note\">" + escapeHtml(status.majorPlan.label + ": " + status.majorPlan.message) + "</small>"
      : "";
    elements.quickCheckResult.className = "check-result " + status.key;
    elements.quickCheckResult.innerHTML =
      "<div><strong>" + (waitingForSync ? "Σε αναμονή επιβεβαίωσης" : "✓ Ο έλεγχος αποθηκεύτηκε") + " · " + escapeHtml(bike.name) +
      "</strong><span>Τωρινή ένδειξη: " + escapeHtml(formatKm(bike.currentKm)) + " · Επόμενο service: " + escapeHtml(formatKm(bike.nextServiceKm)) +
      "</span><strong>" + escapeHtml(status.short) + "</strong><span>" + escapeHtml(status.message) + "</span>" + majorCopy + "</div>";
  }

  function mileageDraftKey(bikeId, km, date) {
    return JSON.stringify([bikeId, km, date]);
  }

  function mileageAuthority() {
    const origin = new URL(apiBase || location.href).origin;
    let instance = window.FleetPrimary?.generation(origin);
    try { instance ||= window.parent.FleetPrimary?.generation(origin); } catch (error) {}
    const key = 'fleet-mileage-instance:' + origin;
    try {
      if (instance) localStorage.setItem(key, instance);
      else instance = localStorage.getItem(key);
    } catch (error) {}
    return instance || '';
  }

  function mirrorMileageCheck(mileage, authority, token) {
    if (!config.independent || !authority) return;
    try { window.AndroidFleet?.stageMileageCheck?.(JSON.stringify({ mileage }), authority, token); }
    catch (error) { /* The browser queue is already durable. */ }
  }

  async function adoptLegacyMileageChecks(scope, authority) {
    const storage = window.FleetServiceStorage;
    const oldScopes = authority ? [scope + '|' + authority, scope + '|'] : [scope + '|'];
    for (const oldScope of oldScopes) {
      if (adoptedMileageScopes.has(oldScope)) continue;
      for (const row of await storage.list(oldScope, 'mileage-check')) {
        const adopted = await storage.claim(scope, 'mileage-check', row.key, { ...row.data, authority }, row.at);
        if (adopted.data.id === row.data.id) await storage.remove(oldScope, 'mileage-check', row.key);
      }
      adoptedMileageScopes.add(oldScope);
    }
  }

  async function queueMileage(bike, km, date) {
    const scope = serviceStorageScope(), token = webToken, authority = mileageAuthority();
    const key = mileageDraftKey(bike.id, km, date);
    await adoptLegacyMileageChecks(scope, authority);
    const {data} = await window.FleetServiceStorage.claim(scope, 'mileage-check', key, { bikeId: bike.id, id: uid(), km, date, authority });
    if (scope !== serviceStorageScope() || token !== webToken) throw new Error('Η σύνδεση άλλαξε. Ο έλεγχος έμεινε αποθηκευμένος στον αρχικό λογαριασμό.');
    const {id} = data;
    if (authority === data.authority && !dirtyBikeIds.has(bike.id)) mirrorMileageCheck({ bikeId: bike.id, id, km, date }, authority, token);
    return data;
  }

  function applyMileageReceipt(result, mileage) {
    minimumFleetRevision = Math.max(minimumFleetRevision, result.version);
    const current = getBike(mileage.bikeId);
    if (!current) return null;
    if (result.version < (cloudSnapshotVersion || 0) || dirtyBikeIds.has(current.id)) return current;
    const addCheck = source => ({ ...source, ...result.card,
      history: [result.entry, ...source.history.filter(entry => entry.id !== mileage.id)].slice(0, 500)
    });
    const consecutive = result.version === cloudSnapshotVersion + 1;
    for (const view of ['history', 'history-preview', 'summary', 'files']) {
      const key = bikeViewKey(current.id, view), cached = bikeViews.get(key);
      if (consecutive && Array.isArray(cached?.bike?.history)) {
        bikeViews.set(key, { ...cached, version: result.version, bike: addCheck(cached.bike) });
      } else if (!consecutive) bikeViews.delete(key);
    }
    if (consecutive) cloudSnapshotVersion = result.version;
    else {
      bikeViews.clear();
      if (fleetScreenActive()) setTimeout(syncNow, 0);
    }
    let updated = result.card;
    if (consecutive && Array.isArray(current.history)) updated = addCheck(current);
    bikes[bikes.indexOf(current)] = updated;
    lastReadBikes.set(updated.id, JSON.stringify(updated));
    return updated;
  }

  function renderMileageQueue(rows) {
    const output = document.getElementById('quickMileageQueue');
    if (!output) return;
    const failures = rows.filter(row => row.data?.syncError);
    const pending = rows.length - failures.length;
    output.textContent = [
      pending ? pending + ' σε αναμονή αποστολής' : '',
      failures.length ? failures.length + ' χρειάζονται έλεγχο. ' + failures[0].data.syncError : ''
    ].filter(Boolean).join(' · ');
    output.hidden = !rows.length;
  }

  function scheduleMileageSync(wait = 0) {
    if (!webToken || !canManageHistory() || !window.FleetServiceStorage) return;
    if (mileageSyncRunning) {
      mileageSyncQueued = true;
      return;
    }
    clearTimeout(mileageSyncTimer);
    mileageSyncTimer = setTimeout(processMileageChecks, wait);
  }

  async function processMileageChecks() {
    if (mileageSyncRunning || !webToken || !canManageHistory()) return;
    mileageSyncRunning = true;
    mileageSyncQueued = false;
    const scope = serviceStorageScope(), token = webToken, storage = window.FleetServiceStorage;
    const active = () => token === webToken && scope === serviceStorageScope() && canManageHistory();
    let retry = false;
    try {
      await adoptLegacyMileageChecks(scope, mileageAuthority());
      const rows = await storage.list(scope, 'mileage-check');
      if (!active()) return;
      renderMileageQueue(rows);
      if (navigator.onLine === false) return;
      rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
      for (const row of rows) {
        if (!active()) return;
        if (row.data.syncError) continue;
        const { bikeId, id, km, date, authority } = row.data;
        if (dirtyBikeIds.has(bikeId)) { retry = true; continue; }
        const mileage = { bikeId, id, km, date };
        const instance = mileageAuthority();
        if (authority && instance && authority !== instance) {
          await storage.put(scope, 'mileage-check', row.key, { ...row.data, syncError: 'Άλλαξε ο Server. Έλεγξε την ένδειξη πριν την υποβάλεις ξανά.' });
          continue;
        }
        mirrorMileageCheck(mileage, authority || instance, token);
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 16000);
        let result;
        try {
          result = await window.FleetFollowupAdapter.api('/api/sync/bike', {
            method: 'POST', body: { mileage }, signal: controller.signal,
            headers: { 'X-Fleet-Operation': id, ...(authority ? { 'X-Fleet-Instance': authority } : {}) }
          });
          if (!result.saved || result.card?.id !== bikeId || result.entry?.id !== id || !Number.isSafeInteger(result.version)) {
            throw new Error('Ο Server δεν επιβεβαίωσε τον έλεγχο χιλιομέτρων.');
          }
        } catch (error) {
          if ([400, 404, 422].includes(error.status) || ['bike_archived', 'mileage_outdated', 'mileage_id_conflict', 'mileage_instance_changed', 'operation_conflict', 'operation_authorization_changed'].includes(error.code)) {
            await storage.put(scope, 'mileage-check', row.key, { ...row.data, syncError: error.message });
            try { window.AndroidFleet?.finishMileageCheck?.(id, token); } catch (ignored) {}
            continue;
          }
          retry = true;
          break;
        } finally { clearTimeout(timeout); }
        await storage.remove(scope, 'mileage-check', row.key);
        try { window.AndroidFleet?.finishMileageCheck?.(id, token); } catch (ignored) {}
        if (!active()) return;
        const updated = applyMileageReceipt(result, mileage);
        if (updated) {
          renderHome();
          if (activeBikeId === bikeId) renderDetail();
          const status = { ...getStatus(updated), majorPlan: getMajorServicePlan(updated) };
          if (elements.quickCheckResult.dataset.mileageId === id && elements.quickBikeSelect.value === bikeId && !elements.quickCheckResult.classList.contains('is-hidden')) {
            showCheckResult(updated, status, false);
          }
          notifyMileageService(updated, status);
        }
      }
      const remaining = await storage.list(scope, 'mileage-check');
      if (active()) renderMileageQueue(remaining);
    } catch (error) {
      retry = true;
    } finally {
      mileageSyncRunning = false;
      if (!active()) {
        if (mileageSyncQueued) scheduleMileageSync();
      } else if (retry && navigator.onLine !== false) {
        scheduleMileageSync(mileageRetryDelay);
        mileageRetryDelay = Math.min(30000, mileageRetryDelay * 2);
      } else {
        mileageRetryDelay = 1000;
        if (mileageSyncQueued) scheduleMileageSync();
      }
    }
  }

  async function handleQuickCheck(event) {
    event.preventDefault();
    if (mileageCheckSaving) return;
    elements.quickCheckError.textContent = "";
    elements.quickCheckResult.classList.add("is-hidden");

    let bike = getBike(elements.quickBikeSelect.value);
    const km = Math.round(Number(elements.quickCurrentKm.value));
    if (!bike) {
      elements.quickCheckError.textContent = "Διάλεξε ποιο μηχανάκι έλεγξες.";
      elements.quickBikePicker.focus();
      return;
    }
    if (!Number.isFinite(km) || km < 0 || elements.quickCurrentKm.value === "") {
      elements.quickCheckError.textContent = "Γράψε σωστά τα τωρινά χιλιόμετρα.";
      elements.quickCurrentKm.focus();
      return;
    }
    if (km < bike.lastServiceKm) {
      elements.quickCheckError.textContent = "Τα χιλιόμετρα δεν γίνεται να είναι λιγότερα από την τελευταία αλλαγή λαδιών.";
      elements.quickCurrentKm.focus();
      return;
    }

    let status;
    const date = today();
    mileageCheckSaving = true;
    renderQuickBikeSelect();
    try {
      if (config.independent || projectedFleet) {
        const pending = await queueMileage(bike, km, date);
        if (elements.quickBikeSelect.value === bike.id) {
          const preview = { ...bike, currentKm: Math.max(km, bike.currentKm) };
          showCheckResult(preview, { ...getStatus(preview), majorPlan: getMajorServicePlan(preview) }, true);
          elements.quickCheckResult.dataset.mileageId = pending.id;
          elements.quickBikePicker.focus();
        }
        showToast('Ο έλεγχος μπήκε στην ουρά αποστολής.');
        scheduleMileageSync();
        return;
      }
      status = updateMileage(bike, km, date);
    }
    catch(error){elements.quickCheckError.textContent='Ο έλεγχος δεν αποθηκεύτηκε: '+(error.message||'Δοκίμασε ξανά.');showToast(elements.quickCheckError.textContent);return;}
    finally { mileageCheckSaving = false; renderQuickBikeSelect(); }
    renderHome();
    if(activeBikeId===bike.id)renderDetail();
    elements.quickBikeSelect.value = bike.id;
    elements.quickCurrentKm.value = bike.currentKm;
    showCheckResult(bike, status, false);
    elements.quickCheckResult.scrollIntoView?.({block:'nearest',behavior:window.matchMedia?.('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
    showToast(status.key === "ok" ? "Ο έλεγχος αποθηκεύτηκε." : bike.name + ": " + status.message);
    notifyMileageService(bike, status);
  }

  function notifyMileageService(bike, status) {
    if ((status.key !== "ok" || majorNeedsAttention(bike)) && window.AndroidFleet && typeof window.AndroidFleet.notifyService === "function") {
      const notificationMessage = majorNeedsAttention(bike)
        ? status.message + " " + status.majorPlan.message
        : status.message;
      try { window.AndroidFleet.notifyService(bike.name, notificationMessage, status.key === "ok" ? "soon" : status.key); }
      catch (error) { /* The check is already verified. */ }
    }
  }

  function openConnectionSettings() {
    elements.connectionSettingsForm.reset();
    elements.connectionSettingsError.textContent = "";
    elements.serverTestResult.classList.add("is-hidden");
    elements.serverUrlInput.value = apiBase;
    elements.connectionSettingsDialog.showModal();
  }

  function normalizedServerUrl(value) {
    const url = String(value || "").trim().replace(/\/$/, "");
    if (!/^https:\/\/[^\s/]+(?:\/.*)?$/i.test(url)) throw new Error("Η διεύθυνση πρέπει να αρχίζει με https://");
    return url;
  }

  async function testServerUrl() {
    elements.connectionSettingsError.textContent = "";
    elements.serverTestResult.className = "check-result is-hidden";
    let candidate;
    try {
      candidate = normalizedServerUrl(elements.serverUrlInput.value);
    } catch (error) {
      elements.connectionSettingsError.textContent = error.message;
      return;
    }
    elements.testServerButton.disabled = true;
    elements.testServerButton.textContent = "Έλεγχος…";
    try {
      const response = await fetch(candidate + "/api/status", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload.error || "Ο server δεν απάντησε.");
      elements.serverTestResult.className = "check-result " + (payload.serverOnline ? "ok" : "soon");
      elements.serverTestResult.innerHTML = "<div><strong>" +
        (payload.serverOnline ? "Ο server είναι συνδεδεμένος" : "Η web πύλη λειτουργεί") +
        "</strong><span>" +
        (payload.serverOnline ? "Η σύνδεση είναι έτοιμη." : "Το κινητό-server είναι προσωρινά εκτός σύνδεσης.") +
        "</span></div>";
    } catch (error) {
      elements.connectionSettingsError.textContent = error && error.message ? error.message : "Δεν ήταν δυνατή η σύνδεση.";
    } finally {
      elements.testServerButton.disabled = false;
      elements.testServerButton.textContent = "Έλεγχος σύνδεσης";
    }
  }

  function saveServerSettings(event) {
    event.preventDefault();
    try {
      apiBase = normalizedServerUrl(elements.serverUrlInput.value);
      window.FleetPrimary?.registerOrigin(apiBase);
      localStorage.setItem(SERVER_URL_KEY, apiBase);
      elements.connectionSettingsDialog.close();
      showToast("Η διεύθυνση του server αποθηκεύτηκε.");
      syncNow();
    } catch (error) {
      elements.connectionSettingsError.textContent = error.message;
    }
  }

  async function requestServerBackup() {
    elements.connectionSettingsError.textContent = "";
    elements.requestBackupButton.disabled = true;
    elements.requestBackupButton.textContent = "Αποστολή…";
    try {
      const response = await fetch(apiBase + "/api/backup/request", {
        method: "POST",
        headers: requestHeaders(true),
        body: "{}",
        cache: "no-store"
      });
      const payload = await response.json().catch(function () { return {}; });
      if (!response.ok) throw new Error(payload.error || "Το αίτημα backup απέτυχε.");
      showToast("Το αίτημα backup στάλθηκε στον server.");
    } catch (error) {
      elements.connectionSettingsError.textContent = error && error.message ? error.message : "Το αίτημα backup απέτυχε.";
    } finally {
      elements.requestBackupButton.disabled = false;
      elements.requestBackupButton.textContent = "Backup τώρα";
    }
  }

  async function importLegacyFleet() {
    const legacyBase = String(config.legacyApiBase || "").replace(/\/$/, "");
    if (!legacyBase) return;
    elements.connectionSettingsError.textContent = "";
    elements.legacyImportButton.disabled = true;
    elements.legacyImportButton.textContent = "Μεταφορά…";
    try {
      const response = await fetch(legacyBase + "/api/sync", { cache: "no-store" });
      const payload = await response.json();
      if (!response.ok || !Array.isArray(payload.bikes)) throw new Error("Δεν βρέθηκαν τα δεδομένα της παλιάς εφαρμογής.");
      bikes = mergeFleets(bikes, payload.bikes);
      saveBikes();
      renderHome();
      showToast("Η μεταφορά ολοκληρώθηκε: " + payload.bikes.length + " μηχανάκια.");
    } catch (error) {
      elements.connectionSettingsError.textContent = error && error.message ? error.message : "Η μεταφορά απέτυχε.";
    } finally {
      elements.legacyImportButton.disabled = false;
      elements.legacyImportButton.textContent = "Μεταφορά δεδομένων από την παλιά εφαρμογή";
    }
  }

  async function downloadLatestApk() {
    if (!webToken) return void returnToPortal(false);
    elements.downloadApkButton.disabled = true;
    try {
      const response = await fetch(apiBase + "/download/client.apk", {
        headers: { Authorization: "Bearer " + webToken },
        cache: "no-store"
      });
      if (!response.ok) {
        const payload = await response.json().catch(function () { return {}; });
        throw new Error(payload.error || "Η λήψη απέτυχε.");
      }
      const blob = await response.blob();
      const href = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = href;
      link.download = "Fleet_Control.apk";
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(function () { URL.revokeObjectURL(href); }, 1000);
    } catch (error) {
      showToast(error && error.message ? error.message : "Η λήψη απέτυχε.");
    } finally {
      elements.downloadApkButton.disabled = false;
    }
  }

  function openBikeDialog(bike) {
    elements.bikeForm.reset();
    elements.bikeFormError.textContent = "";
    elements.nextPreview.textContent = "—";
    if (bike) {
      elements.bikeDialogTitle.textContent = "Επεξεργασία μηχανής";
      elements.bikeId.value = bike.id;
      elements.bikeName.value = bike.name;
      elements.serviceInterval.value = bike.intervalKm;
      elements.lastServiceKm.value = bike.lastServiceKm;
      elements.nextPreview.textContent = formatKm(Number(bike.lastServiceKm) + Number(bike.intervalKm));
    } else {
      if (bikes.length >= MAX_BIKES) {
        showToast("Έχεις φτάσει το όριο των 40 μηχανών.");
        return;
      }
      elements.bikeDialogTitle.textContent = "Νέο μηχανάκι";
      elements.bikeId.value = "";
    }
    elements.bikeDialog.showModal();
    setTimeout(function () { elements.bikeName.focus(); }, 60);
  }

  function updateBikePreview() {
    const interval = Math.round(Number(elements.serviceInterval.value));
    const lastKm = Math.round(Number(elements.lastServiceKm.value));
    elements.nextPreview.textContent =
      interval > 0 && lastKm >= 0 && elements.lastServiceKm.value !== ""
        ? formatKm(lastKm + interval)
        : "—";
  }

  function handleBikeSubmit(event) {
    event.preventDefault();
    const id = elements.bikeId.value;
    const name = elements.bikeName.value.trim();
    const intervalKm = Math.round(Number(elements.serviceInterval.value));
    const lastServiceKm = Math.round(Number(elements.lastServiceKm.value));

    elements.bikeFormError.textContent = "";
    if (!name) {
      elements.bikeFormError.textContent = "Γράψε έναν κωδικό ή την πινακίδα.";
      elements.bikeName.focus();
      return;
    }
    if (!Number.isFinite(intervalKm) || intervalKm < 1) {
      elements.bikeFormError.textContent = "Γράψε σωστό διάστημα σέρβις.";
      elements.serviceInterval.focus();
      return;
    }
    if (!Number.isFinite(lastServiceKm) || lastServiceKm < 0 || elements.lastServiceKm.value === "") {
      elements.bikeFormError.textContent = "Γράψε σωστά τα χιλιόμετρα του τελευταίου σέρβις.";
      elements.lastServiceKm.focus();
      return;
    }

    const duplicate = bikes.find(function (bike) {
      return bike.id !== id &&
        bike.name.toLocaleLowerCase("el") === name.toLocaleLowerCase("el");
    });
    if (duplicate) {
      elements.bikeFormError.textContent = "Υπάρχει ήδη μηχανάκι με αυτόν τον κωδικό ή πινακίδα.";
      elements.bikeName.focus();
      return;
    }

    if (id) {
      const bike = getBike(id);
      if (!bike) return;
      const previousLastServiceKm = Number(bike.lastServiceKm || 0);
      const now = new Date().toISOString();
      bike.name = name;
      bike.intervalKm = intervalKm;
      if (bike.historyCorrectedAt && previousLastServiceKm !== lastServiceKm) {
        const oilEntries = (bike.history || []).filter(function (entry) { return entry.type === "service" && entry.oilChanged; })
          .sort(function (a, b) { return Number(b.km || 0) - Number(a.km || 0); });
        if (oilEntries.length) {
          oilEntries[0].km = lastServiceKm;
          oilEntries[0].updatedAt = now;
        } else {
          bike.history = Array.isArray(bike.history) ? bike.history : [];
          bike.history.unshift({
            id: uid(), type: "service", km: lastServiceKm, date: today(),
            notes: "Διόρθωση τελευταίας αλλαγής λαδιών", tasks: ["Διόρθωση τελευταίας αλλαγής λαδιών"],
            workshop: "", oilChanged: true, createdAt: now, updatedAt: now
          });
        }
        bike.historyCorrectedAt = now;
        recalculateCorrectedBike(bike);
      } else {
        bike.lastServiceKm = lastServiceKm;
        bike.currentKm = Math.max(bike.currentKm, lastServiceKm);
        bike.nextServiceKm = lastServiceKm + intervalKm;
      }
      bike.updatedAt = now;
      showToast("Οι αλλαγές αποθηκεύτηκαν.");
    } else {
      const now = new Date().toISOString();
      bikes.push(normalizeBike({
        id: uid(),
        name: name,
        intervalKm: intervalKm,
        lastServiceKm: lastServiceKm,
        currentKm: lastServiceKm,
        nextServiceKm: lastServiceKm + intervalKm,
        lastCheckedAt: "",
        createdAt: now,
        updatedAt: now,
        history: [{
          id: uid(),
          type: "service",
          km: lastServiceKm,
          date: today(),
          notes: "Αρχική ένδειξη αλλαγής λαδιών",
          tasks: ["Αρχική ένδειξη αλλαγής λαδιών"],
          workshop: "",
          oilChanged: true,
          majorService: false,
          majorServiceMilestoneKm: 0,
          createdAt: now,
          updatedAt: now
        }]
      }));
      showToast("Το μηχανάκι προστέθηκε στον στόλο.");
    }

    saveBikes();
    renderHome();
    if (activeBikeId) renderDetail();
    elements.bikeDialog.close();
  }

  function openServiceDialog(bike) {
    if (elements.serviceDialog.open) saveServiceDraft();
    clearTimeout(draftTimer);
    elements.serviceForm.reset();
    elements.serviceInvoiceFile.fleetDraftFiles = null;
    updateInvoiceFileName(elements.serviceInvoiceFile, elements.serviceInvoiceFileName);
    clearInvoiceQrStatus("service");
    elements.serviceFormError.textContent = "";
    elements.serviceBikeId.value = bike.id;
    elements.serviceBikeName.textContent = bike.name + " · κάθε " + formatKm(bike.intervalKm);
    elements.serviceKm.value = Math.max(bike.currentKm, bike.lastServiceKm);
    elements.serviceKm.min = 0;
    elements.serviceDate.value = today();
    renderServiceReminders(bike);
    elements.serviceNextPreview.textContent = "Δεν αλλάζει — " + formatKm(bike.nextServiceKm);
    elements.serviceDialog.showModal();
    if (typeof installServiceDraftTools === "function") installServiceDraftTools(bike);
    updateServicePreview();
    const focusRequest=Symbol(),initialFocus=document.activeElement;
    elements.serviceForm.fleetFocusRequest=focusRequest;
    let interacted=false;
    const markInteraction=()=>{interacted=true;};
    const focusEvents=['pointerdown','keydown','input','focusin'];
    focusEvents.forEach(type=>elements.serviceForm.addEventListener(type,markInteraction,true));
    setTimeout(function () {
      focusEvents.forEach(type=>elements.serviceForm.removeEventListener(type,markInteraction,true));
      if(interacted||!elements.serviceDialog.open||elements.serviceForm.fleetFocusRequest!==focusRequest||elements.serviceBikeId.value!==bike.id||document.activeElement!==initialFocus)return;
      elements.serviceKm.focus();
      elements.serviceKm.select();
    }, 60);
  }

  function updateServicePreview() {
    const bike = getBike(elements.serviceBikeId.value);
    const serviceKm = Math.round(Number(elements.serviceKm.value));
    elements.serviceNextPreview.textContent =
      bike && elements.serviceOilChanged.checked && Number.isFinite(serviceKm) && serviceKm >= Number(bike.lastServiceKm || 0) && elements.serviceKm.value !== ""
        ? formatKm(serviceKm + Number(bike.intervalKm))
        : bike ? "Δεν αλλάζει — " + formatKm(bike.nextServiceKm) : "—";
    if (elements.serviceMileageWarning) {
      const earlier = bike && elements.serviceKm.value !== "" && Number.isFinite(serviceKm) && serviceKm >= 0 && serviceKm < Number(bike.lastServiceKm || 0);
      elements.serviceMileageWarning.classList.toggle("is-hidden", !earlier);
      elements.serviceMileageWarning.textContent = earlier ? "Προειδοποίηση: το service είναι πριν από την τελευταία αλλαγή λαδιών (" + formatKm(bike.lastServiceKm) + "). Μπορείς να το καταχωρήσεις στο ιστορικό με επιβεβαίωση." : "";
    }
    if (!bike || !elements.serviceMajorHint) return;
    const plan = getMajorServicePlan(bike, Number.isFinite(serviceKm) ? serviceKm : bike.currentKm);
    if (elements.serviceMajorService.checked) {
      elements.serviceMajorHint.className = "major-service-hint selected";
      elements.serviceMajorHint.innerHTML = "<strong>Μεγάλο service επιλεγμένο</strong><span>Θα καταγραφεί στα " + formatKm(serviceKm) + " και από εκεί θα ξεκινήσει νέος κύκλος 10.000 χλμ. Δεν αλλάζει τον κύκλο λαδιών.</span>";
      return;
    }
    elements.serviceMajorHint.className = "major-service-hint " + plan.key;
    elements.serviceMajorHint.innerHTML = "<strong>" + escapeHtml(plan.label) + "</strong><span>" + escapeHtml(plan.message) + "</span>";
  }

  async function handleServiceSubmit(event) {
    event.preventDefault();
    if (elements.serviceForm.dataset.submitting === '1') return;
    elements.serviceForm.dataset.submitting = '1';
    try {
    const bike = getBike(elements.serviceBikeId.value);
    if (!bike) return;
    const serviceKm = Math.round(Number(elements.serviceKm.value));
    const serviceDate = elements.serviceDate.value;
    const oilChanged = elements.serviceOilChanged.checked;
    const majorService = elements.serviceMajorService.checked;
    const selectedTasks = Array.from(elements.serviceTaskInputs).filter(function (input) {
      return input.checked;
    }).map(function (input) { return input.value; });
    const customTasks = elements.serviceNotes.value.split(/\r?\n/).map(function (task) {
      return task.trim();
    }).filter(Boolean);
    const completedNotes = Array.from(elements.serviceForm.querySelectorAll('[data-next-note-done]:checked')).map(input=>input.value);
    const nextNotesText = document.getElementById('serviceNextNotes').value;
    const reminderTasks = (bike.nextServiceNotes||[]).filter(n=>n.status==='pending'&&completedNotes.includes(n.id)).map(n=>n.text);
    const tasks = Array.from(new Set(selectedTasks.concat(customTasks,reminderTasks)));
    elements.serviceFormError.textContent = "";
    if(tasks.length>5120){elements.serviceFormError.textContent='Διάλεξε έως 5.120 εργασίες για το service, μαζί με όσες σημείωσες ότι έγιναν από τις υπενθυμίσεις.';return;}
    try { window.FleetOperationsModel.changeNextServiceNotes(bike.nextServiceNotes,{text:nextNotesText,completedIds:completedNotes,uid}); }
    catch(error){elements.serviceFormError.textContent=error.message;return;}

    if (!Number.isFinite(serviceKm) || serviceKm < 0 || elements.serviceKm.value === "") {
      elements.serviceFormError.textContent = "Γράψε σωστά τα χιλιόμετρα του σέρβις.";
      elements.serviceKm.focus();
      return;
    }
    if (!serviceDate) {
      elements.serviceFormError.textContent = "Διάλεξε ημερομηνία.";
      elements.serviceDate.focus();
      return;
    }
    if (!tasks.length) {
      elements.serviceFormError.textContent = "Διάλεξε ή γράψε τουλάχιστον μία εργασία.";
      return;
    }
    const invoiceFiles = selectedInvoiceFiles(elements.serviceInvoiceFile);
    const invoiceQrValue = elements.serviceInvoiceQrValue && elements.serviceInvoiceQrValue.value;
    const selectionError = invoiceSelectionError(null, invoiceFiles, invoiceQrValue, typeof queueServiceDocuments === "function" && Boolean(window.indexedDB));
    if (selectionError) {
      elements.serviceFormError.textContent = selectionError;
      return;
    }
    if(window.FleetOperations&&window.FleetOperationsModel){
      const preview=window.FleetOperationsModel.impact(bike,'create',{id:'preview',type:'service',km:serviceKm,date:serviceDate,tasks,oilChanged,majorService,attachments:[]});
      if((preview.changed||preview.warnings.length)&&!await window.FleetOperations.confirmImpact(preview,'Πριν καταχωρήσεις το service'))return;
    }else{
    if (serviceKm < Number(bike.lastServiceKm || 0) && !window.confirm("Προειδοποίηση: το service στα " + formatKm(serviceKm) + " έχει λιγότερα χιλιόμετρα από την τελευταία αλλαγή λαδιών στα " + formatKm(bike.lastServiceKm) + ". Θα προστεθεί στο ιστορικό χωρίς να μειωθούν τα τρέχοντα χιλιόμετρα ή η ενεργή μέτρηση λαδιών. Θέλεις να συνεχίσεις;")) {
      elements.serviceKm.focus();
      return;
    }

    const latestServiceDate=(bike.history||[]).filter(function(e){return e.type==="service";}).map(function(e){return String(e.date||"");}).sort().pop()||"";
    if(serviceDate<latestServiceDate&&(serviceKm>Number(bike.currentKm)||oilChanged&&serviceKm>Number(bike.lastServiceKm))&&
      !window.confirm("Η ημερομηνία είναι παλαιότερη από το τελευταίο service αλλά αλλάζει τα τρέχοντα χιλιόμετρα ή τον κύκλο λαδιών.\nΤρέχοντα: "+formatKm(bike.currentKm)+" → "+formatKm(Math.max(bike.currentKm,serviceKm))+"\nΕπόμενα λάδια: "+formatKm(bike.nextServiceKm)+" → "+formatKm(oilChanged&&serviceKm>=bike.lastServiceKm?serviceKm+bike.intervalKm:bike.nextServiceKm)+"\nΝα συνεχίσω;"))return;
    }
    const now = new Date().toISOString();
    const previousBikeState = JSON.parse(JSON.stringify(bike));
    const startsOilCycle = oilChanged && serviceKm >= Number(bike.lastServiceKm || 0);
    if (startsOilCycle) {
      bike.lastServiceKm = serviceKm;
      bike.nextServiceKm = serviceKm + Number(bike.intervalKm);
    }
    bike.currentKm = Math.max(bike.currentKm, serviceKm);
    bike.updatedAt = now;
    bike.history = Array.isArray(bike.history) ? bike.history : [];
    const entryId = uid();
    const hasInvoice = Boolean(invoiceFiles.length || invoiceQrValue);
    const newEntry = {
      id: entryId,
      type: "service",
      km: serviceKm,
      date: serviceDate,
      notes: tasks.join("\n"),
      tasks: tasks,
      workshop: "",
      cost: "",
      oilChanged: oilChanged,
      majorService: majorService,
      majorServiceMilestoneKm: majorService ? serviceKm : 0,
      attachments: [],
      createdAt: now,
      updatedAt: now
    };
    if (invoiceQrValue) {
      newEntry.invoiceData = mergeInvoiceData({ qrUrl: normalizeQrUrl(invoiceQrValue), source: "qr" }, null);
    }
    if (hasInvoice && typeof queueServiceDocuments === "function" && window.indexedDB) {
      try { await queueServiceDocuments(bike.id,entryId,invoiceFiles,invoiceQrValue); }
      catch(error) { Object.assign(bike,previousBikeState); elements.serviceFormError.textContent = "Δεν αποθηκεύτηκαν τα τιμολόγια: " + error.message; return; }
    }
    bike.nextServiceNotes=window.FleetOperationsModel.changeNextServiceNotes(bike.nextServiceNotes,{text:nextNotesText,completedIds:completedNotes,sourceEntryId:entryId,completedEntryId:entryId,now,uid});
    bike.history.unshift(newEntry);
    refreshMajorTracking(bike);
    try {saveBikes();}catch(error){
      Object.assign(bike,previousBikeState);
      if(hasInvoice&&typeof serviceStorageScope==='function'&&window.FleetServiceStorage){try{await window.FleetServiceStorage.remove(serviceStorageScope(),'outbox',entryId);}catch(ignored){}}
      elements.serviceFormError.textContent='Το service δεν αποθηκεύτηκε: '+(error.message||'Δοκίμασε ξανά.');showToast(elements.serviceFormError.textContent);return;
    }
    renderHome();
    if (activeBikeId === bike.id) renderDetail();
    const saveNext=Boolean(event.submitter&&event.submitter.dataset.saveNext!==undefined);
    const completed=()=>{if(!saveNext&&typeof openDetail==='function'){const changed=history.state?.view!=='detail'||String(history.state.bikeId)!==String(bike.id);openDetail(bike.id,changed);window.FleetUI?.setBikeTab('summary');showToast('✓ Το service αποθηκεύτηκε · '+bike.name);}};
    if(!saveNext&&window.FleetNavigation?.afterClose)window.FleetNavigation.afterClose(elements.serviceDialog,completed);
    else if(!saveNext&&elements.serviceDialog.addEventListener)elements.serviceDialog.addEventListener('close',completed,{once:true});
    elements.serviceDialog.close();
    if (typeof clearServiceDraft === "function") clearServiceDraft(bike.id);
    if(saveNext)openServiceDialog(bike);
    if (hasInvoice && typeof processServiceOutbox === "function" && window.indexedDB) {
      processServiceOutbox(); showToast("Το service αποθηκεύτηκε. Τα τιμολόγια παραμένουν στην ουρά μέχρι να ολοκληρωθούν."); return;
    }
    const normalMessage = startsOilCycle
      ? "Νέο επόμενο σέρβις: " + formatKm(bike.nextServiceKm)
      : "Το σέρβις καταχωρήθηκε. Η μέτρηση λαδιών δεν άλλαξε.";
    showToast(majorService ? normalMessage + " Καταγράφηκε και μεγάλο service στα " + formatKm(serviceKm) + "." : normalMessage);
    if (hasInvoice) {
      if (navigator.onLine === false) {
        showToast("Το service αποθηκεύτηκε. Το τιμολόγιο θα ανέβει όταν υπάρχει σύνδεση.");
      } else {
        showToast(invoiceQrValue
          ? "Το service καταχωρήθηκε. Το QR επεξεργάζεται στο παρασκήνιο."
          : "Το service καταχωρήθηκε. Το τιμολόγιο επεξεργάζεται στο παρασκήνιο.");
        Promise.resolve().then(async function () {
          try {
            await syncNow();
            const result = await attachInvoicesToEntry(bike.id, entryId, invoiceFiles, invoiceQrValue, { background: true, deferQrCompletion: true });
            renderHome();
            if (activeBikeId === bike.id) renderDetail();
            showToast(invoiceBatchMessage(result));
          } catch (error) {
            showToast(error && error.message ? error.message : "Το service αποθηκεύτηκε, αλλά το τιμολόγιο δεν ολοκληρώθηκε.");
          }
        });
      }
    }
    } finally {
      delete elements.serviceForm.dataset.submitting;
    }
  }

  function openCheckDialog(bike) {
    // Keep the old entry point for links/bookmarks, but use the same full
    // screen flow as the home action.
    openQuickCheck(true, bike && bike.id);
  }

  function handleCheckDialogSubmit(event) {
    event.preventDefault();
    const bike = getBike(elements.checkDialogBikeId.value);
    if (!bike) return;
    const km = Math.round(Number(elements.checkDialogKm.value));
    elements.checkDialogError.textContent = "";

    if (!Number.isFinite(km) || km < 0 || elements.checkDialogKm.value === "") {
      elements.checkDialogError.textContent = "Γράψε σωστά τα τωρινά χιλιόμετρα.";
      elements.checkDialogKm.focus();
      return;
    }
    if (km < bike.lastServiceKm) {
      elements.checkDialogError.textContent = "Τα χιλιόμετρα δεν γίνεται να είναι λιγότερα από την τελευταία αλλαγή λαδιών.";
      elements.checkDialogKm.focus();
      return;
    }

    const status = updateMileage(bike, km, today());
    renderHome();
    renderDetail();
    elements.checkDialog.close();
    showToast(bike.name + ": " + status.message);
  }

  function showToast(message) {
    clearTimeout(toastTimer);
    elements.toast.textContent = message;
    elements.toast.classList.add("show");
    toastTimer = setTimeout(function () {
      elements.toast.classList.remove("show");
    }, 3400);
  }

  function reportQrSvg(value) {
    const qrValue = normalizeQrValue(value);
    if (!qrValue || typeof window.qrcode !== "function") return "";
    try {
      const qr = window.qrcode(0, "M");
      qr.addData(qrValue);
      qr.make();
      return qr.createSvgTag(3, 4, "QR ηλεκτρονικού τιμολογίου");
    } catch (error) {
      return "";
    }
  }

  function reportInvoiceBlock(file, entry) {
    const data = mergeInvoiceData(invoiceDataFromAttachment(file), (entry && entry.attachments || []).length <= 1 ? entry && entry.invoiceData : null) || {};
    const qrValue = (file && (file.qrUrl || file.qrValue)) || data.qrUrl;
    const qr = reportQrSvg(qrValue);
    const meta = [
      data.supplier ? "Προμηθευτής: " + data.supplier : "",
      data.invoiceNumber ? "Αρ.: " + data.invoiceNumber : "",
      data.totalAmount ? "Σύνολο: " + data.totalAmount : ""
    ].filter(Boolean).join(" · ");
    const actions = file && file.key
      ? '<div class="report-invoice-actions"><button type="button" data-report-view-document="' + escapeHtml(file.key) + '">Άνοιγμα PDF</button><button type="button" data-report-download-document="' + escapeHtml(file.key) + '" data-report-download-name="' + escapeHtml(file.name || "τιμολόγιο.pdf") + '">Λήψη PDF</button></div>'
      : "";
    const qrBlock = qr
      ? '<div class="report-qr-wrap">' + qr + '<span>Σάρωση για ηλεκτρονικό τιμολόγιο</span></div>'
      : '<div class="report-qr-missing">Δεν αποθηκεύτηκε QR</div>';
    return '<div class="report-invoice-block"><div class="report-invoice-copy"><strong>' + escapeHtml(file.name || "τιμολόγιο") + '</strong>' + (meta ? '<small>' + escapeHtml(meta) + '</small>' : '') + actions + '</div>' + qrBlock + '</div>';
  }

  function reportInvoiceCell(entry) {
    const attachments = Array.isArray(entry.attachments) ? entry.attachments : [];
    if (attachments.length) return attachments.map(function (file) { return reportInvoiceBlock(file, entry); }).join("");
    const data = normalizeInvoiceData(entry && entry.invoiceData) || {};
    return data.qrUrl ? reportInvoiceBlock({ name: "QR τιμολογίου", qrUrl: data.qrUrl, ocr: data }, entry) : "—";
  }

  function reportCost(entry) {
    const files = Array.isArray(entry && entry.attachments) ? entry.attachments : [];
    const seen = new Set();
    const amounts = [];
    let missing = false;
    files.forEach(function (file, index) {
      const key = String(file.key || file.id || index);
      if (seen.has(key)) return;
      seen.add(key);
      const data = invoiceDataFromAttachment(file) || {};
      const cents = invoiceMoneyCents(data.totalAmount);
      if (cents !== null) amounts.push(cents); else missing = true;
    });
    if (amounts.length) return ((amounts.reduce(function (total, cents) { return total + cents; }, 0)) / 100).toLocaleString("el-GR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €" + (missing ? " · εκκρεμεί κόστος τιμολογίου" : "");
    const data = normalizeInvoiceData(entry && entry.invoiceData) || {};
    return entry && entry.cost || (files.length <= 1 && data.totalAmount) || "—";
  }

  function invoiceMoneyCents(value) {
    if (typeof window !== "undefined" && window.FleetServiceModel) return window.FleetServiceModel.cents(value);
    let text = String(value == null ? "" : value).replace(/€|EUR|ευρώ|\s/gi, "");
    if (!/^\d+(?:[.,]\d+)*$/.test(text)) return null;
    const last = Math.max(text.lastIndexOf(","), text.lastIndexOf("."));
    const decimal = last >= 0 && text.length - last - 1 <= 2;
    let whole = decimal ? text.slice(0, last) : text;
    const fraction = decimal ? text.slice(last + 1).padEnd(2, "0") : "00";
    if (decimal && whole.includes(text[last])) return null;
    if (/[.,]/.test(whole) && !/^\d{1,3}(?:[.,]\d{3})+$/.test(whole)) return null;
    whole = whole.replace(/[.,]/g, "");
    const cents = Number(whole) * 100 + Number(fraction);
    return Number.isSafeInteger(cents) ? cents : null;
  }

  function reportServiceDateCell(entry) {
    const seen = new Set();
    const files = Array.isArray(entry.attachments) ? entry.attachments : [];
    const dataList = files.length ? files.map(invoiceDataFromAttachment) : [entry.invoiceData];
    dataList.forEach(function (data) {
      const value = String(data && data.invoiceDate || "").trim();
      if (!value) return;
      const valid = /^\d{4}-\d{2}-\d{2}/.test(value) || /(^|\D)\d{1,2}[./-]\d{1,2}[./-]\d{4}(?:\D|$)/.test(value);
      seen.add(valid ? formatDate(invoiceDateForName(value, "")) : value);
    });
    return '<strong>' + escapeHtml(formatDate(entry.date)) + '</strong>' + Array.from(seen).map(function (date) {
      return '<small class="report-invoice-date">Τιμολόγιο: ' + escapeHtml(date) + '</small>';
    }).join("");
  }

  function reportHeaderMarkup(title, subtitle, items) {
    return '<header class="history-report-header"><div class="history-report-brand"><span class="history-report-brand-mark">FC</span><span><strong>FLEET CONTROL</strong><small>SERVICE HISTORY</small></span></div><div class="history-report-heading"><span class="history-report-kicker">ΑΝΑΛΥΤΙΚΗ ΑΝΑΦΟΡΑ</span><h1>' + escapeHtml(title) + '</h1><p>' + escapeHtml(subtitle || "Ιστορικό συντήρησης στόλου") + '</p></div><div class="history-report-meta">' + (items || []).map(function (item) { return '<span><small>' + escapeHtml(item[0]) + '</small><strong>' + escapeHtml(item[1] == null || item[1] === "" ? "—" : item[1]) + '</strong></span>'; }).join("") + '</div></header>';
  }

  function reportRowsForBike(bike) {
    return historyEntriesForDisplay((bike.history || []).filter(function (entry) { return entry.type === "service"; })).map(function (entry) {
      const tasks = serviceTasksForEntry(entry);
      const taskMarkup = tasks.length
        ? '<ul class="report-task-list report-task-list-compact">' + tasks.map(function (task) { return '<li>' + escapeHtml(task) + '</li>'; }).join("") + '</ul>'
        : "—";
      const supplier = serviceSupplier(entry);
      return `<tr><td>${reportServiceDateCell(entry)}</td><td>${window.FleetServiceUI ? window.FleetServiceUI.kmDetail(entry) : escapeHtml(formatKm(entry.km))}</td><td>${taskMarkup}</td><td>${escapeHtml(supplier ? supplier.value : "—")}</td><td>${escapeHtml(reportCost(entry))}</td><td>${reportInvoiceCell(entry)}</td></tr>`;
    }).join("");
  }

  function showHistoryReport(title, markup) {
    if (!elements.historyReportDialog || !elements.historyReportBody) return;
    elements.historyReportTitle.textContent = title;
    elements.historyReportBody.innerHTML = markup;
    elements.historyReportDialog.showModal();
    historyReportOpen = true;
    try {
      if (window.AndroidFleet && typeof window.AndroidFleet.setHistoryReportOpen === "function") window.AndroidFleet.setHistoryReportOpen(true);
    } catch (error) {}
    try { history.pushState({ view: "fleet-report" }, "", "#fleet-report"); } catch (error) {}
  }

  function closeHistoryReport(fromHistory) {
    if (!historyReportOpen) return;
    historyReportOpen = false;
    if (elements.historyReportDialog && elements.historyReportDialog.open) elements.historyReportDialog.close();
    try {
      if (window.AndroidFleet && typeof window.AndroidFleet.setHistoryReportOpen === "function") window.AndroidFleet.setHistoryReportOpen(false);
    } catch (error) {}
    if (!fromHistory && history.state && history.state.view === "fleet-report") {
      try { history.back(); } catch (error) {}
    }
  }

  window.FleetControlCloseHistoryReport = function () {
    closeHistoryReport(false);
  };

  function exportActiveBikeHistory() {
    const id = activeBikeId;
    if (!getBike(id)) return;
    if (!projectedFleet || bikes.every(bike => Array.isArray(bike.history))) return showServiceCostsReport([id]);
    return loadFleetRecords().then(records => {
      if (activeBikeId === id) showServiceCostsReport([id], undefined, records);
    }).catch(error => showToast(error.message));
  }

  function openFleetExportDialog() {
    elements.fleetExportList.innerHTML = bikes.map(function (bike) {
      const serviceCount = Array.isArray(bike.history) ? bike.history.filter(entry => entry.type === "service").length : null;
      const status = getStatus(bike);
      return '<label class="fleet-export-card"><input type="checkbox" value="' + escapeHtml(bike.id) + '" data-export-bike><span class="fleet-export-check" aria-hidden="true">✓</span><span class="fleet-export-card-copy"><strong>' + escapeHtml(bike.name) + '</strong><small>' + escapeHtml(formatKm(bike.currentKm) + ' · επόμενο ' + formatKm(bike.nextServiceKm)) + '</small>' + (serviceCount === null ? '' : '<em>' + serviceCount + ' service</em>') + '</span><span class="fleet-export-status status-' + escapeHtml(status.key) + '">' + escapeHtml(status.label) + '</span></label>';
    }).join("") || '<p class="history-empty">Δεν υπάρχουν μηχανάκια.</p>';
    updateFleetExportSelection();
    elements.fleetExportDialog.showModal();
  }

  function updateFleetExportSelection() {
    const allInputs = elements.fleetExportList ? Array.from(elements.fleetExportList.querySelectorAll("[data-export-bike]")) : [];
    allInputs.forEach(function (input) { input.closest(".fleet-export-card")?.classList.toggle("is-selected", input.checked); });
    const selected = allInputs.filter(function (input) { return input.checked; }).length;
    const count = document.getElementById("fleetExportSelectionCount");
    if (count) count.textContent = selected + (selected === 1 ? " επιλεγμένο" : " επιλεγμένα");
    const selectAll = document.getElementById("fleetExportSelectAll");
    if (selectAll) selectAll.textContent = selected && selected === allInputs.length ? "Κατάργηση όλων" : "Επιλογή όλων";
  }

  async function exportSelectedFleetHistory() {
    const ids=Array.from(elements.fleetExportList.querySelectorAll('[data-export-bike]:checked')).map(input=>input.value);
    if (!ids.length) return showToast('Επίλεξε τουλάχιστον ένα μηχανάκι.');
    if (!projectedFleet || bikes.every(bike => Array.isArray(bike.history))) {
      elements.fleetExportDialog.close();
      return showServiceCostsReport(ids);
    }
    elements.createFleetExportButton.disabled = true;
    try {
      const records = await loadFleetRecords();
      if (elements.fleetExportDialog.open) {
        elements.fleetExportDialog.close();
        showServiceCostsReport(ids, undefined, records);
      }
    } catch (error) { showToast(error.message); }
    finally { elements.createFleetExportButton.disabled = false; }
  }

  async function serviceReviewApi(path, body) {
    const response=await fetch(apiBase+path,{method:'POST',headers:requestHeaders(true),body:JSON.stringify(body),cache:'no-store'});
    const result=await response.json().catch(()=>({}));if(!response.ok)throw new Error(result.error||'Δεν ολοκληρώθηκε η αποθήκευση.');return result;
  }
  async function servicePdfBlob(key) {
    const response=await fetch(apiBase+'/api/service-documents/'+key.split('/').map(encodeURIComponent).join('/'),{headers:requestHeaders(false),cache:'no-store'});
    if(!response.ok)throw new Error('Το PDF δεν είναι διαθέσιμο.');return response.blob();
  }
  async function undoInvoiceDecision(bike,entry,id) {
    const result=await serviceReviewApi('/api/admin/service-documents/undo-review',{bikeId:bike.id,entryId:entry.id,revisionId:id});
    mergeBackgroundBike(result.bike);saveBikes();renderDetail();showToast('Η απόφαση αναιρέθηκε.');
  }
  function showServiceCostsReport(ids, options, records = bikes) {
    options=options||{basis:'service',from:'',to:''};const M=window.FleetServiceModel,U=window.FleetServiceUI;
    const selected=records.filter(b=>ids.includes(String(b.id))),summary=M.summary(selected,options),all=M.summary(records,options);
    const reportRows=[];const sections=summary.rows.map(row=>{
      const lines=row.entries.map(({entry,cents,hasAmount,files})=>{
        const shown=Object.assign({},entry,{attachments:files});
        reportRows.push([row.bike.name,entry.date,Number(entry.km),files.map(f=>M.invoice(f).odometerKm||'').join(' / '),files.map(f=>M.invoice(f).serviceKmBeforeCorrection||'').filter(Boolean).join(' / '),(entry.tasks||[]).join('; '),hasAmount?cents/100:'',files.map(f=>M.invoice(f).invoiceDate||'').join(' / ')]);
        return '<tr><td>'+reportServiceDateCell(shown)+'</td><td>'+U.kmDetail(entry)+'</td><td>'+escapeHtml((entry.tasks||[]).join(' · '))+'</td><td>'+escapeHtml(serviceSupplier(entry)?.value||'—')+'</td><td>'+escapeHtml(hasAmount?M.euro(cents):'Χωρίς ποσό')+'</td><td>'+reportInvoiceCell(shown)+'</td></tr>';
      }).join('');
      return '<section class="history-report-bike-section"><div class="history-report-bike-heading"><h2>'+escapeHtml(row.bike.name)+'</h2><strong>'+escapeHtml(M.euro(row.cents))+'</strong></div><p>'+row.entries.length+' service'+(row.missing?' · '+row.missing+' χωρίς ποσό':'')+(row.pending?' · '+row.pending+' χωρίς επιβεβαίωση':'')+'</p><table><thead><tr><th>Ημερομηνία</th><th>Χιλιόμετρα</th><th>Εργασίες</th><th>Προμηθευτής</th><th>Τελικό κόστος</th><th>Τιμολόγιο / QR</th></tr></thead><tbody>'+(lines||'<tr><td colspan="6">Δεν υπάρχουν service στην περίοδο.</td></tr>')+'</tbody></table></section>';
    }).join('');
    const controls='<div class="service-report-controls"><label>Ημερομηνία βάσει<select data-cost-basis><option value="service" '+(options.basis==='service'?'selected':'')+'>Service</option><option value="invoice" '+(options.basis==='invoice'?'selected':'')+'>Τιμολογίου</option></select></label><label>Από<input data-cost-from type="date" value="'+escapeHtml(options.from)+'"></label><label>Έως<input data-cost-to type="date" value="'+escapeHtml(options.to)+'"></label><button type="button" class="secondary-button" data-cost-filter>Εφαρμογή περιόδου</button><button type="button" class="secondary-button" data-cost-xlsx>Λήψη Excel</button></div>';
    const markup='<div class="history-report-content">'+reportHeaderMarkup('Πλήρες ιστορικό service','Κόστος και ενδείξεις χιλιομέτρων',[["Μηχανάκια",selected.length],["Περίοδος",(options.from||'Αρχή')+' – '+(options.to||'Σήμερα')],["Ημερομηνία βάσει",options.basis==='invoice'?'Τιμολογίου':'Service']])+controls+'<div class="service-cost-summary"><div><small>Επιλεγμένα μηχανάκια</small><strong>'+escapeHtml(M.euro(summary.cents))+'</strong></div><div><small>Όλος ο ενεργός στόλος · ίδια περίοδος</small><strong>'+escapeHtml(M.euro(all.cents))+'</strong></div></div><p>Τα ποσά περιλαμβάνουν ΦΠΑ και πιστωτικά. '+(summary.missing?summary.missing+' τιμολόγια/service χωρίς ποσό· το σύνολο είναι ελλιπές. ':'')+(summary.pending?summary.pending+' τιμολόγια δεν έχουν ακόμη επιβεβαιωθεί. ':'')+(summary.duplicates?'Διπλά αρχεία με ίδιο κλειδί υπολογίζονται μία φορά. ':'')+'</p>'+sections+'</div>';
    if(elements.historyReportDialog.open){elements.historyReportTitle.textContent='Πλήρες ιστορικό service';elements.historyReportBody.innerHTML=markup;}else showHistoryReport('Πλήρες ιστορικό service',markup);
    const container=elements.historyReportBody;
    container.querySelector('[data-cost-filter]').onclick=()=>{const from=container.querySelector('[data-cost-from]').value,to=container.querySelector('[data-cost-to]').value;if(from&&to&&from>to)return showToast('Η αρχή πρέπει να είναι πριν από το τέλος της περιόδου.');showServiceCostsReport(ids,{basis:container.querySelector('[data-cost-basis]').value,from,to},records);};
    container.querySelector('[data-cost-xlsx]').onclick=async()=>{const rows=[['Πινακίδα','Ημερομηνία service','Χλμ. service','Χλμ. τιμολογίου','Αρχικά χλμ.','Εργασίες','Τελικό κόστος €','Ημερομηνίες τιμολογίων'],...reportRows,[],['Σύνολο επιλεγμένων','','','','','',summary.cents/100],['Σύνολο ενεργού στόλου','','','','','',all.cents/100]];const blob=window.FleetServiceExport.workbook(rows),name='Fleet_Service_History.xlsx';if(window.AndroidFleet?.exportHistoryExcel){window.AndroidFleet.exportHistoryExcel(await blobToBase64(blob),name);return;}const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),60000);};
  }
  async function confirmServiceImpact(bike,entry,action,payload) {
    if(!window.FleetOperations||!window.FleetOperationsModel)return true;
    const scope=serviceStorageScope(),formWasOpen=elements.historyEntryDialog.open;let data;
    try{
    if(navigator.onLine===false){data={impact:window.FleetOperationsModel.impact(bike,action,action==='delete'?entry:Object.assign({},entry,payload))};}
    else data=await window.FleetFollowupAdapter.api('/api/admin/service-impact',{method:'POST',body:{bikeId:bike.id,entryId:entry.id,action,changes:payload}});
    if(scope!==serviceStorageScope()||formWasOpen&&!elements.historyEntryDialog.open)return false;
    if(!await window.FleetOperations.confirmImpact(data.impact,action==='delete'?'Πριν μεταφέρεις στον κάδο':'Πριν αποθηκεύσεις τις αλλαγές'))return false;
    if(scope!==serviceStorageScope()||formWasOpen&&!elements.historyEntryDialog.open)return false;
    if(data.impactToken){payload.impactToken=data.impactToken;payload.expectedEntryUpdatedAt=data.expectedEntryUpdatedAt;}
    return true;
    }catch(error){elements.historyEntryError.textContent=error.message||'Δεν φορτώθηκε η προεπισκόπηση. Δοκίμασε ξανά.';showToast(elements.historyEntryError.textContent);return false;}
  }
  function serviceStorageScope() {return apiBase+'|'+String(currentUser?.id||currentUser?.userId||currentUser?.username||'');}
  let draftTimer=null,draftWrites=Promise.resolve(),outboxRunning=false;
  function captureServiceDraft() {
    return {km:elements.serviceKm.value,date:elements.serviceDate.value,tasks:Array.from(elements.serviceTaskInputs).filter(i=>i.checked).map(i=>i.value),notes:elements.serviceNotes.value,nextServiceNotes:document.getElementById('serviceNextNotes').value,completedNextNoteIds:Array.from(elements.serviceForm.querySelectorAll('[data-next-note-done]:checked')).map(i=>i.value),qr:elements.serviceInvoiceQrValue.value,files:selectedInvoiceFiles(elements.serviceInvoiceFile)};
  }
  function saveServiceDraft() {
    if(!window.FleetServiceStorage||!elements.serviceDialog.open||!currentUser)return;
    const data=captureServiceDraft(),scope=serviceStorageScope(),key=elements.serviceBikeId.value;
    if(data.files.reduce((n,f)=>n+f.size,0)>100*1024*1024)return showToast('Το προσχέδιο μπορεί να κρατήσει έως 100 MB τιμολογίων.');
    draftWrites=draftWrites.catch(()=>{}).then(()=>window.FleetServiceStorage.put(scope,'draft',key,data)).catch(e=>showToast('Δεν αποθηκεύτηκε το προσχέδιο: '+e.message));
  }
  function clearServiceDraft(id) {
    clearTimeout(draftTimer);elements.serviceInvoiceFile.fleetDraftFiles=null;const scope=serviceStorageScope();
    draftWrites=draftWrites.catch(()=>{}).then(()=>window.FleetServiceStorage.remove(scope,'draft',id)).catch(e=>showToast('Το service αποθηκεύτηκε, αλλά δεν καθαρίστηκε το προσχέδιο: '+e.message));
  }
  function installServiceDraftTools(bike) {
    elements.serviceInvoiceFile.fleetDraftFiles=null;
    const scope=serviceStorageScope(),toolbar=elements.serviceForm.querySelector('[data-service-draft-tools]');if(!toolbar)return;
    const session=Symbol();toolbar.fleetDraftSession=session;
    const active=()=>toolbar.fleetDraftSession===session&&scope===serviceStorageScope()&&elements.serviceDialog.open&&elements.serviceBikeId.value===bike.id&&toolbar.isConnected;
    toolbar.innerHTML='<button type="button" class="service-choice" data-draft-recover><strong>Ανάκτηση προσχεδίου</strong><small>Επαναφέρει όσα είχες αφήσει χωρίς καταχώρηση για αυτό το μηχανάκι, μαζί με QR και αρχεία.</small></button><button type="button" class="service-choice" data-service-templates><strong>Πρότυπα εργασιών</strong><small>Αποθήκευσε και εφάρμοσε συνηθισμένους συνδυασμούς εργασιών και σημειώσεων.</small></button><p data-draft-status role="status">Το προσχέδιο αποθηκεύεται αυτόματα σε αυτή τη συσκευή για τον λογαριασμό σου. Δεν είναι καταχωρημένο service.</p>';
    toolbar.querySelector('[data-draft-recover]').onclick=async()=>{
      const button=toolbar.querySelector('[data-draft-recover]');if(button.disabled)return;button.disabled=true;
      try{
        await draftWrites;const row=await window.FleetServiceStorage.get(scope,'draft',bike.id);if(!active())return;
        if(!row)return showToast('Δεν υπάρχει αποθηκευμένο προσχέδιο για αυτό το μηχανάκι.');
        if(!window.confirm('Να ανακτήσω το αποθηκευμένο προσχέδιο; Τα στοιχεία, οι εργασίες, το QR και τα αρχεία που εμφανίζονται τώρα στη φόρμα θα αντικατασταθούν. Δεν καταχωρείται service μέχρι να πατήσεις αποθήκευση.'))return;
        clearTimeout(draftTimer);const d=row.data;
        elements.serviceKm.value=d.km||'';elements.serviceDate.value=d.date||'';elements.serviceNotes.value=d.notes||'';elements.serviceInvoiceQrValue.value=d.qr||'';
        document.getElementById('serviceNextNotes').value=d.nextServiceNotes||'';
        renderServiceReminders(getBike(bike.id),d.completedNextNoteIds||[]);
        elements.serviceTaskInputs.forEach(i=>i.checked=(d.tasks||[]).includes(i.value));elements.serviceInvoiceFile.value='';elements.serviceInvoiceFile.fleetDraftFiles=d.files||[];
        updateInvoiceFileName(elements.serviceInvoiceFile,elements.serviceInvoiceFileName);updateServicePreview();
        elements.serviceInvoiceQrStatus.textContent=d.qr?'QR ανακτημένου προσχεδίου · θα σταλεί με την καταχώρηση.':'';
        toolbar.querySelector('[data-draft-status]').textContent='Το προσχέδιο ανακτήθηκε. Έλεγξε τα στοιχεία και πάτησε «Καταχώρηση» ή «Αποθήκευση & επόμενο».';
        showToast('Το προσχέδιο ανακτήθηκε. Έλεγξε τα στοιχεία πριν αποθηκεύσεις.');
      }catch(e){showToast(e.message);}finally{button.disabled=false;}
    };
    toolbar.querySelector('[data-service-templates]').onclick=async()=>{
      try{
        const records=await window.FleetServiceStorage.list(scope,'template');if(!active())return;
        const d=window.FleetServiceUI.dialog('Πρότυπα εργασιών','<p class="service-section-help">Ένα πρότυπο θυμάται τις επιλεγμένες εργασίες και τις «Άλλες εργασίες». Με την εφαρμογή του αντικαθιστά μόνο αυτά τα δύο πεδία. Χιλιόμετρα, ημερομηνία, QR, αρχεία και σημειώσεις για το επόμενο service παραμένουν όπως είναι. Αποθηκεύεται μόνο σε αυτή τη συσκευή και στον λογαριασμό σου.</p>'+(records.length?records.map(r=>'<button type="button" class="service-choice" data-template="'+escapeHtml(r.key)+'"><strong>'+escapeHtml(r.data.name)+'</strong><small>'+escapeHtml((r.data.tasks||[]).concat(r.data.notes?[r.data.notes]:[]).join(' · '))+'</small></button>').join(''):'<p class="service-template-empty">Δεν έχεις αποθηκευμένα πρότυπα. Διάλεξε εργασίες στη φόρμα service, δώσε ένα όνομα παρακάτω και αποθήκευσέ τες ως πρότυπο.</p>')+'<label class="field"><span>Όνομα νέου προτύπου</span><input data-template-name maxlength="80" placeholder="π.χ. Λάδια και φίλτρο"></label><p data-template-error class="form-error" role="alert"></p><div class="service-tools-toolbar"><button type="button" class="primary-button" data-template-save>Αποθήκευση τρεχουσών εργασιών</button><button type="button" class="ghost-button" data-template-close>Πίσω στο service</button></div>');
        d.querySelectorAll('[data-template]').forEach(button=>button.onclick=()=>{
          if(!active())return d.close();
          if(!window.confirm('Να εφαρμοστεί το πρότυπο; Θα αντικαταστήσει τις επιλεγμένες εργασίες και τις «Άλλες εργασίες». Τα υπόλοιπα στοιχεία παραμένουν.'))return;
          const t=records.find(r=>r.key===button.dataset.template).data;
          elements.serviceTaskInputs.forEach(i=>i.checked=(t.tasks||[]).includes(i.value));elements.serviceNotes.value=t.notes||'';updateServicePreview();saveServiceDraft();d.close();showToast('Εφαρμόστηκε το πρότυπο. Δεν έχει καταχωρηθεί ακόμη το service.');
        });
        d.querySelector('[data-template-close]').onclick=()=>d.close();
        d.querySelector('[data-template-save]').onclick=async()=>{
          const button=d.querySelector('[data-template-save]'),error=d.querySelector('[data-template-error]');if(button.disabled||!active())return;
          const name=d.querySelector('[data-template-name]').value.trim(),data=captureServiceDraft();error.textContent='';
          if(!name||!data.tasks.length&&!data.notes.trim()){error.textContent='Γράψε όνομα και διάλεξε τουλάχιστον μία εργασία ή συμπλήρωσε «Άλλες εργασίες».';return;}
          if(records.length>=20){error.textContent='Μπορείς να αποθηκεύσεις έως 20 πρότυπα σε αυτή τη συσκευή.';return;}
          button.disabled=true;
          try{await window.FleetServiceStorage.put(scope,'template',uid(),{name,tasks:data.tasks,notes:data.notes});if(!active())return d.close();d.close();showToast('Το πρότυπο αποθηκεύτηκε. Το service δεν έχει ακόμη καταχωρηθεί.');}
          catch(e){if(d.open)error.textContent='Δεν αποθηκεύτηκε το πρότυπο: '+e.message;}finally{button.disabled=false;}
        };
      }catch(e){showToast(e.message);}
    };
    if(!elements.serviceForm.dataset.draftInstalled){
      elements.serviceForm.dataset.draftInstalled='1';
      elements.serviceForm.addEventListener('input',()=>{clearTimeout(draftTimer);draftTimer=setTimeout(saveServiceDraft,400);});
      elements.serviceInvoiceFile.addEventListener('change',()=>{elements.serviceInvoiceFile.fleetDraftFiles=null;saveServiceDraft();});
      elements.serviceDialog.addEventListener('cancel',saveServiceDraft);
      elements.serviceDialog.querySelectorAll('[data-close-dialog]').forEach(button=>button.addEventListener('click',saveServiceDraft,true));
    }
  }
  async function queueServiceDocuments(bikeId,entryId,files,qr) {
    const items=files.length?files.map((file,i)=>({file,qr:i===0?qr:'',uploadId:crypto.randomUUID(),done:false})):
      [{file:null,qr,uploadId:'',done:false,...(cloudSession ? {targetedOperationId:crypto.randomUUID()} : {})}];
    await window.FleetServiceStorage.put(serviceStorageScope(),'outbox',entryId,{bikeId,entryId,items,authorityGeneration:window.FleetPrimary?.generation(new URL(apiBase||location.href).origin)||''});
  }
  async function queueExistingServiceQr(bike, entry, value) {
    const qr = normalizeQrUrl(value);
    if (!qr || !qr.startsWith('https://')) throw new Error('Σκάναρε ένα QR ή γράψε τον σύνδεσμο HTTPS του τιμολογίου.');
    const scope = serviceStorageScope();
    const authorityGeneration = window.FleetPrimary?.generation(new URL(apiBase||location.href).origin) || '';
    const targetedOperationId = crypto.randomUUID();
    await window.FleetServiceStorage.put(scope,'outbox',targetedOperationId,{
      bikeId:bike.id,entryId:entry.id,authorityGeneration,items:[{qr,targetedOperationId,done:false}]
    });
    if (scope !== serviceStorageScope()) throw new Error('Το QR αποθηκεύτηκε στην ουρά του αρχικού λογαριασμού.');
  }
  async function saveExistingServiceQr() {
    const button=document.getElementById("saveExistingServiceQr");
    const bike=getBike(elements.historyEntryBikeId.value),entry=getHistoryEntry(bike,elements.historyEntryId.value);
    if (!button || !bike || entry?.type!=='service' || !canManageHistory() || button.disabled) return;
    const input=elements.historyEntryInvoiceQrValue;
    const value=input.value;
    const errorMessage=invoiceSelectionError(entry,[],input.value,true);
    elements.historyEntryError.textContent=errorMessage;
    if (errorMessage) return;
    button.disabled=elements.historyEntryQrScanButton.disabled=true;
    try {
      await queueExistingServiceQr(bike,entry,value);
      if (elements.historyEntryBikeId.value===bike.id && elements.historyEntryId.value===entry.id && input.value===value) {
        clearInvoiceQrStatus("history");
        elements.historyEntryInvoiceQrStatus.textContent='Το QR αποθηκεύτηκε στην ουρά.';
        elements.historyEntryInvoiceQrStatus.classList.add('has-qr');
      }
      processServiceOutbox();
    } catch (error) { elements.historyEntryError.textContent=error.message; }
    finally { button.disabled=elements.historyEntryQrScanButton.disabled=false; }
  }
  async function processTargetedQrOutbox(scope, row, active, manualRetry) {
    const job=row.data;
    if (job.retryAt > Date.now() && !manualRetry) return;
    try {
      if (!await verifyQueuedServiceTarget(job,active)) return;
      const item=job.items[0];
      const response=await fetch(apiBase+'/api/service-documents/import-targeted-qr',{
        method:'POST',headers:requestHeaders(true),cache:'no-store',
        body:JSON.stringify({bikeId:job.bikeId,entryId:job.entryId,value:item.qr,targetedOperationId:item.targetedOperationId})
      });
      const accepted=await response.json().catch(()=>({}));
      if (!response.ok || !accepted.ok || !(accepted.attachment?.key || accepted.queued && accepted.jobId)) {
        const error=new Error(accepted.error||'Ο Server δεν επιβεβαίωσε την παραλαβή του QR.');
        error.status=response.status;
        throw error;
      }
      await window.FleetServiceStorage.remove(scope,'outbox',row.key);
      if (scope===serviceStorageScope()) syncNow().catch(()=>{});
    } catch(error) {
      const firstError=!job.error;
      job.error=String(error.message||error).slice(0,400);
      job.attempts=(job.attempts||0)+1;
      const retryable=!error.status||error.status===408||error.status===429||error.status>=500;
      job.retryAt=retryable?Date.now()+Math.min(300000,5000*2**Math.min(job.attempts,6)):Number.MAX_SAFE_INTEGER;
      await window.FleetServiceStorage.put(scope,'outbox',row.key,job);
      if (firstError && scope===serviceStorageScope()) showToast(job.error);
    }
  }

  async function verifyQueuedServiceTarget(job, active) {
    const bikeId=String(job.bikeId), entryId=String(job.entryId);
    // The running sync may have started before this service was written.
    if (dirtyBikeIds.has(bikeId)) await syncNow();
    if (active() && dirtyBikeIds.has(bikeId)) await syncNow();
    if (!active()) return false;
    if (dirtyBikeIds.has(bikeId)) {
      throw new Error('Το σέρβις περιμένει επιβεβαίωση αποθήκευσης από τον Server.');
    }
    const query=new URLSearchParams({bikeId,entryId});
    const response=await fetch(apiBase+'/api/service-documents/target?'+query,{
      headers:requestHeaders(true),cache:'no-store'
    });
    const value=await response.json().catch(()=>({}));
    if (!active()) return false;
    if (response.ok && value.bikeId===bikeId && value.entryId===entryId && Number.isSafeInteger(value.version)) return true;
    if (response.status===404 && value.code!=='invoice_target_missing') {
      // An older Server can still prove the target through its committed history view.
      const history=await fetch(apiBase+'/api/sync/bike?view=history&id='+encodeURIComponent(bikeId),{
        headers:requestHeaders(true),cache:'no-store'
      });
      const proof=await history.json().catch(()=>({}));
      if (!active()) return false;
      if (history.ok && Number.isSafeInteger(proof.version) && String(proof.bike?.id)===bikeId &&
          proof.bike?.history?.filter(entry=>String(entry.id)===entryId && entry.type==='service').length===1) return true;
    }
    throw Object.assign(new Error(value.error||'Ο Server δεν επιβεβαίωσε το συγκεκριμένο σέρβις. Η εκκρεμότητα διατηρείται.'),{
      status:value.code==='invoice_target_missing'?404:undefined
    });
  }

  async function processLegacyServiceOutbox(scope, row, active, manualRetry) {
    const job=row.data;
    if (job.retryAt > Date.now() && !manualRetry) return;
    const storage=window.FleetServiceStorage;
    try {
      if (!await verifyQueuedServiceTarget(job,active)) return;
      const entry=getHistoryEntry(await loadBikeRecord(String(job.bikeId)),String(job.entryId));
      if (!active()) return;
      if (!entry || entry.type!=='service') throw new Error('Το ιστορικό του επιβεβαιωμένου σέρβις δεν φορτώθηκε. Το τιμολόγιο διατηρείται στην ουρά.');
      for (const item of job.items) {
        if (!active()) return;
        if (item.done) continue;
        const attached=(entry.attachments||[]).find(file=>item.uploadId&&file.uploadId===item.uploadId);
        if (attached && item.qr && !attached.renderJobId && !attached.ocr?.confirmedAt &&
            String(attached.contentType||'').startsWith('image/')) {
          const imported=await importQrDocument(job.bikeId,job.entryId,item.qr,false,attached.key);
          if (!imported?.attachment?.key && !(imported?.queued && imported.jobId)) {
            throw new Error(imported?.error||'Η αρχική εικόνα παραμένει αποθηκευμένη και η λήψη μέσω QR εκκρεμεί.');
          }
        } else if (!attached) {
          const file=item.file;
          if (file) file.fleetUploadId=item.uploadId;
          const result=await attachInvoicesToEntry(job.bikeId,job.entryId,file?[file]:[],item.qr,{background:true,deferQrCompletion:true});
          if (result.failures.length) throw new Error(result.failures[0].error);
          if (item.qr && result.attachments.some(attachment=>attachment.pendingPdfError)) {
            throw new Error(result.attachments.find(attachment=>attachment.pendingPdfError).pendingPdfError);
          }
        }
        item.done=true;
        delete job.error;
        delete job.retryAt;
        await storage.put(scope,'outbox',row.key,job);
      }
      await storage.remove(scope,'outbox',row.key);
      if (active()) { renderHome(); if (activeBikeId===job.bikeId) renderDetail(); }
    } catch (error) {
      const message=String(error.message||error).slice(0,400);
      const changed=job.error!==message;
      job.error=message;
      job.attempts=(job.attempts||0)+1;
      job.retryAt=Date.now()+Math.min(300000,5000*2**Math.min(job.attempts,6));
      await storage.put(scope,'outbox',row.key,job);
      if (changed && active()) showToast('Εκκρεμεί τιμολόγιο: '+message);
    }
  }

  async function processServiceOutbox(manualRetry = false) {
    if(outboxRunning||!webToken||!canManageHistory()||navigator.onLine===false||!window.FleetServiceStorage)return;
    outboxRunning=true;const scope=serviceStorageScope();
    const token=webToken;
    const generation=()=>window.FleetPrimary?.generation(new URL(apiBase||location.href).origin)||'';
    try {
      const rows=await window.FleetServiceStorage.list(scope,'outbox');
      for (const row of rows) {
        if(scope!==serviceStorageScope()||token!==webToken||!canManageHistory()||navigator.onLine===false)break;
        const job=row.data;
        const expected=job.authorityGeneration||'';
        if(expected!==generation()){
          const message='Άλλαξε ο κύριος Server. Έλεγξε την καταχώριση πριν επαναλάβεις τα εκκρεμή τιμολόγια.';
          if(job.error!==message){job.error=message;await window.FleetServiceStorage.put(scope,'outbox',row.key,job);}
          continue;
        }
        const active=()=>scope===serviceStorageScope()&&token===webToken&&canManageHistory()&&navigator.onLine!==false&&expected===generation();
        if(job.items?.[0]?.targetedOperationId) await processTargetedQrOutbox(scope,row,active,manualRetry===true);
        else await processLegacyServiceOutbox(scope,row,active,manualRetry===true);
      }
    }catch(error){console.warn('Δεν ολοκληρώθηκε η ουρά τιμολογίων.');}finally{outboxRunning=false;}
  }
  window.addEventListener('online',processServiceOutbox);setInterval(processServiceOutbox,60000);setTimeout(processServiceOutbox,5000);
  window.FleetFollowupAdapter={
    canManage:canManageHistory,context:serviceStorageScope,toast:showToast,getBikes:()=>bikes,
    loadBikes:keys=>loadFleetRecords(keys ? bikes.filter(bike => [...keys].some(key => String(key).startsWith(bike.id + ':'))).map(bike => bike.id) : undefined),
    getOutbox:async()=>currentUser&&window.FleetServiceStorage?window.FleetServiceStorage.list(serviceStorageScope(),'outbox'):[],
    retryOutbox:()=>processServiceOutbox(true),
    getPdfBlob:record=>servicePdfBlob(record.key),
    exportNativeZip:files=>window.AndroidFleet.exportInvoiceZip(JSON.stringify({files}),webToken),
    localDiagnostics:async()=>({outbox:(await window.FleetServiceStorage?.list(serviceStorageScope(),'outbox')||[]).length,failedSaves:Array.from(backgroundHistorySaves.values()).filter(j=>j.status==='error').length}),
    saveWorkbook:async(blob,name)=>{if(window.AndroidFleet?.exportHistoryExcel){window.AndroidFleet.exportHistoryExcel(await blobToBase64(blob),name);return;}const u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),60000);},
    saveDiagnosticReport:report=>{if(window.AndroidFleet?.exportDiagnosticReport)window.AndroidFleet.exportDiagnosticReport(JSON.stringify(report));else{const u=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],{type:'application/json'})),a=document.createElement('a');a.href=u;a.download='Fleet_Diagnostics.json';a.click();setTimeout(()=>URL.revokeObjectURL(u),60000);}},
    api:async(path,options)=>{options=options||{};if(cloudSession&&path==='/api/snapshot')return {bikes:await loadFleetRecords()};const response=await fetch(apiBase+path,{method:options.method||'GET',headers:{...requestHeaders(!!options.body),...options.headers},body:options.body?JSON.stringify(options.body):undefined,cache:'no-store',signal:options.signal});const data=await response.json().catch(()=>({}));if(!response.ok)throw Object.assign(new Error(data.error||'Δεν ολοκληρώθηκε η ενέργεια.'),{status:response.status,code:data.code,rayId:response.headers.get('cf-ray')||''});return data;},
    applyBike:bike=>{mergeBackgroundBike(bike);saveBikes();renderHome();if(activeBikeId===bike.id)renderDetail();},
    edit:(bikeId,entryId,purpose)=>withBikeRecord(bikeId,()=>{openDetail(bikeId);openHistoryEntryDialog(entryId);if(purpose==='invoice'){elements.historyEntryReason.value='Προσθήκη τιμολογίου σε υπάρχον service';elements.historyEntryInvoiceQrValue.focus();elements.historyEntryInvoiceQrValue.scrollIntoView({block:'nearest'});}}),
    review:record=>withBikeRecord(record.bikeId,()=>{openDetail(record.bikeId);return reviewStoredServiceDocument(record.entryId,record.key);}),
    openDocument:record=>openServiceDocument(record),
    retry:async record=>{const data=await window.FleetFollowupAdapter.api(record.key&&record.error?'/api/admin/service-documents/reprocess':'/api/admin/service-documents/restart',{method:'POST',body:record.key&&record.error?{key:record.key}:{jobId:record.jobId||record.invoiceData?.qrJobId||'',bikeId:record.bikeId,entryId:record.entryId,qrUrl:record.qrUrl}});showToast('Η νέα προσπάθεια καταχωρήθηκε.');return data;}
  };
  document.getElementById('nextServiceSave').onclick=()=>saveNextServiceNotes('add');
  document.getElementById('nextServiceCard').addEventListener('click',event=>{const button=event.target.closest('[data-next-note-action]');if(button)saveNextServiceNotes(button.dataset.nextNoteAction,button.dataset.nextNoteId);});
  const maintenanceButton=document.createElement('button');maintenanceButton.type='button';maintenanceButton.className='secondary-button';maintenanceButton.textContent='Συντήρηση ανά εργασία';
  elements.detailExportButton.after(maintenanceButton);maintenanceButton.onclick=()=>withBikeRecord(activeBikeId,bike=>window.FleetServiceUI.maintenance(bike,async plans=>{if(!canManageHistory())throw new Error('Χρειάζεται πρόσβαση διαχείρισης.');bike.maintenancePlans=plans;bike.updatedAt=new Date().toISOString();saveBikes();await syncNow();showToast('Τα όρια συντήρησης αποθηκεύτηκαν.');}));

  document.querySelectorAll("[data-close-dialog]").forEach(function (button) {
    button.addEventListener("click", function () {
      const dialog = document.getElementById(button.dataset.closeDialog);
      if (dialog && dialog.open) dialog.close();
    });
  });

  [
    elements.bikeDialog,
    elements.serviceDialog,
    elements.checkDialog,
    elements.historyEntryDialog,
    elements.bikePickerDialog,
    elements.overviewDialog,
    elements.fleetExportDialog,
    elements.invoiceReviewDialog,
    elements.unlockDialog,
    elements.pinSettingsDialog,
    elements.connectionSettingsDialog
  ].forEach(function (dialog) {
    dialog.addEventListener("click", function (event) {
      const rect = dialog.getBoundingClientRect();
      const isBackdrop =
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom;
      if (isBackdrop) dialog.close();
    });
  });

  elements.addBikeButton.addEventListener("click", function () {
    requireAccountAccess(function () { openBikeDialog(null); });
  });
  elements.openQuickCheckButton.addEventListener("click", function () {
    requireEditAccess(function () { openQuickCheck(true); });
  });
  elements.quickCheckForm.addEventListener("submit", function (event) {
    event.preventDefault();
    requireEditAccess(function () {
      handleQuickCheck({ preventDefault: function () {} });
    });
  });
  elements.quickBikePicker.addEventListener("click", openBikePicker);
  elements.overviewStats.forEach(function (card) {
    card.addEventListener("click", function () {
      openOverviewDialog(card.dataset.overviewFilter);
    });
  });
  elements.fleetAlert.addEventListener("click", function () {
    openOverviewDialog(elements.fleetAlert.dataset.alertFilter || "attention");
  });
  elements.mileageCheckAlert.addEventListener("click", openMileageCheckOverview);
  elements.bikePickerSearch.addEventListener("input", function () {
    renderBikePickerList(elements.bikePickerSearch.value);
  });
  elements.bikePickerList.addEventListener("click", function (event) {
    const option = event.target.closest("[data-pick-bike]");
    if (option) selectQuickBike(option.dataset.pickBike);
  });
  elements.overviewDialogList.addEventListener("click", function (event) {
    const option = event.target.closest("[data-overview-bike]");
    if (!option) return;
    elements.overviewDialog.close();
    openDetail(option.dataset.overviewBike, true);
  });
  elements.bikeList.addEventListener("click", function (event) {
    const card = event.target.closest("[data-bike-id]");
    if (card) openDetail(card.dataset.bikeId, true);
  });
  if (elements.archivedBikesSection) elements.archivedBikesSection.addEventListener("click", function (event) {
    const restore = event.target.closest("[data-restore-bike]");
    if (restore) restoreBike(restore.dataset.restoreBike);
  });
  elements.archivedBikesSection?.addEventListener('toggle', function () {
    if (elements.archivedBikesSection.open) loadArchivedBikes();
  });
  window.addEventListener('fleet-bike-tab', refreshBikeTab);
  document.getElementById('uiBikeFiles')?.addEventListener('click', function (event) {
    const open = event.target.closest('[data-view-document]');
    const download = event.target.closest('[data-download-document]');
    if (open) openServiceDocument({ key: open.dataset.viewDocument });
    if (download) downloadServiceDocument({ key: download.dataset.downloadDocument, name: download.dataset.downloadDocumentName });
  });
  if (elements.refreshArchivedButton) elements.refreshArchivedButton.addEventListener("click", loadArchivedBikes);
  elements.detailHistory.addEventListener("click", function (event) {
    const selectedBike = activeBikeId;
    const withSelectedBike = action => withBikeRecord(selectedBike, bike => {
      if (activeBikeId === selectedBike) return action(bike);
    });
    const invoiceText = event.target.closest('[data-load-invoice-text]');
    if (invoiceText) return withSelectedBike(bike => {
      const entry = getHistoryEntry(bike, invoiceText.dataset.invoiceTextEntry);
      const file = entry?.attachments?.find(item => item.key === invoiceText.dataset.loadInvoiceText);
      if (!file || !invoiceText.isConnected) return;
      const fallback = entry.attachments.length <= 1 ? entry.invoiceData : null;
      const text = mergeInvoiceData(invoiceDataFromAttachment(file), fallback)?.rawText;
      if (!text) return showToast('Το αναγνωρισμένο κείμενο δεν βρέθηκε.');
      const content = document.createElement('pre');
      content.textContent = text;
      invoiceText.replaceWith(content);
    });
    const retrySave = event.target.closest("[data-retry-service-save]");
    if (retrySave) return requireEditAccess(async function () {
      const job = backgroundHistorySaves.get(retrySave.dataset.retryServiceSave);
      if (job && job.status === "error") {
        if(job.requiresPreview){const bike=getBike(job.bikeId),entry=getHistoryEntry(bike,job.entryId);if(!bike||!entry)return showToast('Η καταχώρηση δεν βρέθηκε. Ανανέωσε το ιστορικό.');if(!await confirmServiceImpact(bike,entry,'edit',job.payload))return;job.requiresPreview=false;}
        enqueueHistoryEntrySave(job);
      }
    });
    const qrSource=event.target.closest("[data-view-qr]");if(qrSource)return void window.FleetServiceUI?.showQr(qrSource.dataset.viewQr);
    const retryQr = event.target.closest("[data-retry-qr]");
    if (retryQr) return requireEditAccess(() => withSelectedBike(() => retryQrDocumentJob(selectedBike, retryQr.dataset.retryQrEntry, retryQr.dataset.retryQr)));
    const deleteDocument = event.target.closest("[data-delete-document]");
    if (deleteDocument) return withSelectedBike(() => deleteServiceDocument(deleteDocument.dataset.deleteDocumentEntry, deleteDocument.dataset.deleteDocument));
    const reviewDocument = event.target.closest("[data-review-document]");
    if (reviewDocument) return withSelectedBike(() => reviewStoredServiceDocument(reviewDocument.dataset.reviewDocumentEntry, reviewDocument.dataset.reviewDocument));
    const downloadDocument = event.target.closest("[data-download-document]");
    if (downloadDocument) return downloadServiceDocument({ key: downloadDocument.dataset.downloadDocument, name: downloadDocument.dataset.downloadDocumentName || "τιμολόγιο" });
    const documentButton = event.target.closest("[data-view-document]");
    if (documentButton) return openServiceDocument({ key: documentButton.dataset.viewDocument });
    const edit = event.target.closest("[data-edit-history]");
    if (edit) return withSelectedBike(() => openHistoryEntryDialog(edit.dataset.editHistory));
    const remove = event.target.closest("[data-delete-history]");
    if (remove) return withSelectedBike(() => deleteHistoryEntry(remove.dataset.deleteHistory));
  });
  elements.detailBackButton.addEventListener("click", function () {
    if (history.state && history.state.view === "detail") {
      history.back();
    } else {
      showHome();
    }
  });
  elements.serviceOrderButton.addEventListener("click", function () { openServiceOrder(true); });
  elements.serviceOrderBackButton.addEventListener("click", backFromServiceOrder);
  elements.serviceOrderList.addEventListener("click", function (event) {
    const button = event.target.closest("[data-service-order-bike]");
    if (button) openDetail(button.dataset.serviceOrderBike, true);
  });
  elements.quickCheckBackButton.addEventListener("click", function () {
    if (history.state && history.state.view === "quick-check") {
      history.back();
    } else {
      showHome();
    }
  });
  elements.detailEditButton.addEventListener("click", function () {
    const bike = getBike(activeBikeId);
    if (bike) requireAccountAccess(() => withBikeRecord(bike.id, current => { if (activeBikeId === current.id) openBikeDialog(current); }));
  });
  elements.detailCheckButton.addEventListener("click", function () {
    const bike = getBike(activeBikeId);
    if (bike) requireAccountAccess(function () { openQuickCheck(true, bike.id); });
  });
  elements.detailServiceButton.addEventListener("click", function () {
    const bike = getBike(activeBikeId);
    if (bike) requireAccountAccess(() => withBikeRecord(bike.id, current => { if (activeBikeId === current.id) openServiceDialog(current); }));
  });
  elements.detailArchiveButton.addEventListener("click", archiveActiveBike);
  elements.detailExportButton.addEventListener("click", exportActiveBikeHistory);
  elements.exportFleetButton.addEventListener("click", openFleetExportDialog);
  elements.fleetExportList.addEventListener("change", updateFleetExportSelection);
  document.getElementById("fleetExportSelectAll").addEventListener("click", function () {
    const inputs = Array.from(elements.fleetExportList.querySelectorAll("[data-export-bike]"));
    const selectAll = inputs.some(function (input) { return !input.checked; });
    inputs.forEach(function (input) { input.checked = selectAll; });
    updateFleetExportSelection();
  });
  elements.createFleetExportButton.addEventListener("click", exportSelectedFleetHistory);
  elements.historyReportCloseButton.addEventListener("click", function () {
    closeHistoryReport(false);
  });
  elements.historyReportPrintButton.addEventListener("click", function () {
    if (window.AndroidFleet && typeof window.AndroidFleet.printCurrentPage === "function") {
      window.AndroidFleet.printCurrentPage();
    } else {
      window.print();
    }
  });
  elements.historyReportDialog.addEventListener("click", function (event) {
    const rect = elements.historyReportDialog.getBoundingClientRect();
    const isBackdrop = event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom;
    if (isBackdrop) closeHistoryReport(false);
  });
  elements.historyReportBody.addEventListener("click", function (event) {
    const view = event.target.closest("[data-report-view-document]");
    if (view) return openServiceDocument({ key: view.dataset.reportViewDocument });
    const download = event.target.closest("[data-report-download-document]");
    if (download) return downloadServiceDocument({ key: download.dataset.reportDownloadDocument, name: download.dataset.reportDownloadName || "τιμολόγιο.pdf" });
  });
  elements.bikeForm.addEventListener("submit", function (event) {
    event.preventDefault();
    requireEditAccess(function () {
      handleBikeSubmit({ preventDefault: function () {} });
    });
  });
  elements.serviceForm.addEventListener("submit", function (event) {
    event.preventDefault();
    requireEditAccess(function () {
      if(elements.serviceForm.dataset.saving)return;
      elements.serviceForm.dataset.saving="1";
      Promise.resolve(handleServiceSubmit({ preventDefault: function () {}, submitter:event.submitter })).catch(function(error){showToast(error.message);}).finally(function(){delete elements.serviceForm.dataset.saving;});
    });
  });
  elements.serviceInvoiceFile.addEventListener("change", function () {
    updateInvoiceFileName(elements.serviceInvoiceFile, elements.serviceInvoiceFileName);
  });
  elements.serviceQrScanButton.addEventListener("click", function () {
    openQrScanner("service");
  });
  elements.checkDialogForm.addEventListener("submit", function (event) {
    event.preventDefault();
    requireEditAccess(function () {
      handleCheckDialogSubmit({ preventDefault: function () {} });
    });
  });
  elements.historyEntryForm.addEventListener("submit", handleHistoryEntrySubmit);
  document.getElementById("saveExistingServiceQr")?.addEventListener("click", saveExistingServiceQr);
  elements.historyEntryInvoiceFile.addEventListener("change", function () {
    updateInvoiceFileName(elements.historyEntryInvoiceFile, elements.historyEntryInvoiceFileName);
  });
  elements.historyEntryQrScanButton.addEventListener("click", function () {
    openQrScanner("history");
  });
  elements.qrScannerManualButton.addEventListener("click", openManualInvoicePicker);
  elements.qrScannerCancelButton.addEventListener("click", function () {
    stopQrScanner(true);
  });
  elements.qrScannerCloseButton.addEventListener("click", function () {
    stopQrScanner(true);
  });
  elements.qrScannerDialog.addEventListener("close", function () {
    stopQrScanner(false);
  });
  elements.historyEntryDeleteButton.addEventListener("click", function () {
    deleteHistoryEntry(elements.historyEntryId.value);
  });
  elements.unlockForm.addEventListener("submit", handleUnlockSubmit);
  elements.pinSettingsForm.addEventListener("submit", handlePinSettingsSubmit);
  elements.pinSettingsButton.addEventListener("click", openPinSettings);
  elements.connectionSettingsButton.addEventListener("click", openConnectionSettings);
  elements.connectionSettingsForm.addEventListener("submit", saveServerSettings);
  elements.testServerButton.addEventListener("click", testServerUrl);
  elements.requestBackupButton.addEventListener("click", requestServerBackup);
  elements.legacyImportButton.addEventListener("click", importLegacyFleet);
  elements.downloadApkButton.addEventListener("click", downloadLatestApk);
  elements.syncIndicator.addEventListener("click", function () {
    syncNow();
  });
  elements.webAccessButton.addEventListener("click", function () {
    returnToPortal(false);
  });
  elements.serviceInterval.addEventListener("input", updateBikePreview);
  elements.lastServiceKm.addEventListener("input", updateBikePreview);
  elements.serviceKm.addEventListener("input", updateServicePreview);
  elements.serviceOilChanged.addEventListener("change", updateServicePreview);
  elements.serviceMajorService.addEventListener("change", updateServicePreview);
  elements.historyFilterButtons.forEach(function (button) {
    button.addEventListener("click", function () {
      activeHistoryFilter = button.dataset.historyFilter;
      renderDetail();
    });
  });

  function handleFleetNavigation(event) {
    fleetMotionController()?.finish();
    const leavingServiceOrder = !elements.serviceOrderView.classList.contains("is-hidden");
    if (historyReportOpen) {
      closeHistoryReport(true);
      return;
    }
    if (event.state && event.state.view === "detail" && getBike(event.state.bikeId)) {
      openDetail(event.state.bikeId, false);
    } else if (event.state && event.state.view === "quick-check") {
      openQuickCheck(false, event.state.bikeId);
    } else if (event.state && event.state.view === "service-order") {
      openServiceOrder(false);
      if (window.FleetMotion && serviceOrderPosition) window.FleetMotion.restore(elements.serviceOrderView, event.state.fleetListPosition || serviceOrderPosition);
    } else {
      if (event.state?.fleetListPosition) homeListPosition = event.state.fleetListPosition;
      showHome();
      if (leavingServiceOrder) window.scrollTo(0, serviceOrderHomeScroll);
    }
  }
  window.addEventListener("popstate", handleFleetNavigation);
  window.addEventListener("message", function (event) {
    if (event.source !== window.parent || event.data?.type !== "fleet-control:layout-ready") return;
    if (!elements.homeView.classList.contains("is-hidden") && homeListPosition) window.FleetMotion?.restore(elements.homeView, homeListPosition);
  });

  window.addEventListener("beforeinstallprompt", function (event) {
    event.preventDefault();
    deferredInstallPrompt = event;
    elements.installButton.classList.remove("is-hidden");
  });

  elements.installButton.addEventListener("click", async function () {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      elements.installButton.classList.add("is-hidden");
      return;
    }
    showToast("Chrome: μενού ⋮ και «Προσθήκη στην αρχική οθόνη».");
  });

  window.addEventListener("appinstalled", function () {
    elements.installButton.classList.add("is-hidden");
    showToast("Το Fleet Control εγκαταστάθηκε.");
  });

  if (window.matchMedia("(display-mode: standalone)").matches) {
    elements.installButton.classList.add("is-hidden");
  }

  if (!cloudSession && "serviceWorker" in navigator && window.location.protocol !== "file:") {
    window.addEventListener("load", function () {
      navigator.serviceWorker.register("./service-worker.js").catch(function () {});
    });
  }

  window.addEventListener("online", function () {
    scheduleMileageSync();
    refreshCurrentUser();
    syncNow();
  });
  window.addEventListener("offline", function () {
    setSyncState("offline", "Χωρίς σύνδεση");
  });
  let fleetLastPoll=0,fleetLiveTimer=0,fleetLiveScope='';
  function queueFleetLiveChanges(scopes){
    if(!webToken||!currentUser||!fleetScreenActive()||!scopes.some(s=>s==='fleet'||s==='invoices')||fleetLiveTimer)return;
    const token=webToken;
    fleetLiveTimer=setTimeout(function(){fleetLiveTimer=0;if(token!==webToken||!currentUser||!fleetScreenActive())return;fleetLastPoll=Date.now();syncNow();},Math.max(0,5000-(Date.now()-fleetLastPoll)));
  }
  function startFleetLiveChanges(){
    if(fleetLiveScope!==webToken){clearTimeout(fleetLiveTimer);fleetLiveTimer=0;fleetLiveScope=webToken;}
    if(!webToken||!currentUser)return;
    window.FleetLive?.start({apiBase,token:webToken,user:currentUser,isActive:fleetScreenActive,onChange:queueFleetLiveChanges});
  }
  function fleetScreenActive(){
    if(document.hidden)return false;
    try{return window.parent===window||!window.frameElement||!window.frameElement.closest('.is-hidden');}catch(_){return true;}
  }
  document.addEventListener("visibilitychange", function () {
    if (fleetScreenActive()) { scheduleMileageSync(); syncNow(); }
  });
  window.addEventListener('fleet-independent-instance', function () { mileageAuthority(); scheduleMileageSync(); });
  function hasVisibleQrProcessing() {
    const current = getBike(activeBikeId);
    const bike = Array.isArray(current?.history) ? current : preparedBike(activeBikeId);
    return Boolean(bike && Array.isArray(bike.history) && bike.history.some(function (entry) {
      const data = normalizeInvoiceData(entry && entry.invoiceData) || {};
      return entry && entry.type !== "check" && data.qrJobId && (["processing", "delayed"].includes(String(data.qrProcessingStatus || "")) || qrEntryState(entry)?.needsVerification);
    }));
  }
  let qrProgressRefreshRunning = false;
  async function refreshVisibleQrProgress() {
    if (qrProgressRefreshRunning || !fleetScreenActive() || !webToken || !activeBikeId || !hasVisibleQrProcessing()) return;
    const current = getBike(activeBikeId);
    const bike = Array.isArray(current?.history) ? current : await loadBikeRecord(activeBikeId).catch(() => null);
    if (!bike || bike.id !== activeBikeId || qrProgressRefreshRunning) return;
    const bikeId = bike && bike.id;
    const jobs = (bike && Array.isArray(bike.history) ? bike.history : []).map(function (entry) {
      const data = normalizeInvoiceData(entry && entry.invoiceData) || {};
      const verify=qrEntryState(entry)?.needsVerification;
      return entry && entry.type !== "check" && data.qrJobId && (verify || (!window.FleetLive?.connected() && ["processing", "delayed"].includes(String(data.qrProcessingStatus || ""))))
        ? { entry: entry, jobId: data.qrJobId } : null;
    }).filter(Boolean);
    if (!jobs.length) return;
    qrProgressRefreshRunning = true;
    let completed = false;
    try {
      await Promise.all(jobs.slice(0, 5).map(async function (job) {
        try {
          const response = await fetch(apiBase + "/api/service-documents/jobs/" + encodeURIComponent(job.jobId), {
            headers: requestHeaders(true), cache: "no-store"
          });
          const data = await response.json().catch(function () { return {}; });
          if (response.ok) {
            updateQrProcessingLocal(bikeId, job.entry.id, Object.assign({ jobId: job.jobId }, data));
            if (data.status === "completed" && data.attachment) completed = true;
          } else {
            updateQrProcessingLocal(bikeId, job.entry.id, {
              jobId: job.jobId,
              status: response.status === 404 ? "error" : "delayed",
              progress: 5,
              stage: response.status === 404 ? "Η παλιά εργασία δεν βρέθηκε · πάτησε Επανάληψη" : "Δεν απαντά ο Server · θα ξαναδοκιμάσει",
              error: data.error || "Δεν ήταν δυνατή η ενημέρωση της εργασίας."
            });
          }
        } catch (error) {}
      }));
      if (completed) await syncNow();
    } finally {
      qrProgressRefreshRunning = false;
    }
  }
  setInterval(function () {
    if (document.hidden || !activeBikeId || !elements.detailView || elements.detailView.classList.contains("is-hidden") || !hasVisibleQrProcessing()) return;
    renderDetail();
  }, 1000);
  setInterval(refreshVisibleQrProgress, 5000);
  setInterval(function(){if(!fleetScreenActive())return;const delay=window.FleetLive?.connected()?300000:60000;if(Date.now()-fleetLastPoll>=delay){fleetLastPoll=Date.now();syncNow();}}, 15000);

  try {
    history.scrollRestoration = "manual";
    history.replaceState({ view: "home" }, "");
  } catch (error) {}
  saveBikes(false);
  renderHome();
  renderAccessState();
  renderArchiveAccess();
  scheduleMileageSync();
  refreshCurrentUser();
  syncNow();
}());
