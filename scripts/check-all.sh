#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
python3 scripts/prepare-pdf-viewer.py
python3 scripts/check-source-safety.py
python3 scripts/test-cloud-return-preflight.py
node scripts/code-map.mjs --check
node --test scripts/test-fleet-code-map.mjs
node scripts/test-backend-mode.mjs
node scripts/test-direct-web-speed.mjs
node scripts/test-independent-work-queue.mjs
node scripts/test-independent-readmodels.mjs
node scripts/test-shared-reads.mjs
node scripts/test-backend-mode-native.mjs
node scripts/test-large-release.mjs
node scripts/test-d1-source-inventory.mjs
node scripts/test-courier-cash-core.mjs
node scripts/test-cash-auto-sqlite.mjs
node scripts/test-business-cloud-ports.mjs
node scripts/test-cloud-business-db.mjs
node scripts/test-cloud-business-runtime.mjs
node scripts/test-cloud-return.mjs
node scripts/test-cloud-backup.mjs
node scripts/test-cloud-return-client.mjs
node --check scripts/test-cash-pilot-native.mjs
node --check server-runtime/cash-auto.js
node --check server-runtime/cash-contract.js
node --check scripts/test-ordexa-cash-source-native.mjs
node --check server-runtime/cash-source.js
node --check server-runtime/standalone.js
node --check independent-web/transport.js
node --check independent-web/live.js
node --check independent-web/owner.js
node --check scripts/test-independent-business.mjs
node --check scripts/test-independent-network.mjs
node --check scripts/test-ordexa-order-evidence-native.mjs
node --check scripts/test-ordexa-diagnostic-native.mjs
node scripts/test-backup-recovery-evidence.mjs
node scripts/test-store-financial-report.mjs
node scripts/test-payroll-review-core.mjs
node scripts/test-fleet-health-core.mjs
node scripts/test-server-health-diagnostics.mjs
node scripts/test-server-authority-ui.mjs
node scripts/test-primary-transport.mjs
node scripts/test-native-management-ui.mjs
node scripts/test-server-primary-ui.mjs
node scripts/test-server-recovery-ui.mjs
node scripts/test-server-backup-recovery-ui.mjs
node scripts/test-android-manifest-audit.mjs
node scripts/test-apk-audit-core.mjs
node scripts/test-fetch-release-reference.mjs
node scripts/test-probe-primary-policy.mjs
node scripts/test-tail-error-safety.mjs
python3 scripts/prepare-static-assets.py --check
node scripts/prepare-direct-permissions.mjs --check
node scripts/test-direct-relay.mjs
node scripts/test-primary-state-atomic.mjs
node scripts/test-primary-authority.mjs
node scripts/test-direct-access-native.mjs
node scripts/test-direct-websocket-native.mjs
node scripts/test-direct-ui.mjs
node scripts/check-release-capacity.mjs
node scripts/test-web-release-inventory.mjs
node scripts/check-web-assets.mjs cloudflare-worker/public client-android/assets/www
node --check server-android/assets/www/app.js
node scripts/test-server-update-ui.mjs
node scripts/test-server-settings-recovery.mjs
node scripts/test-server-reconnect-ui.mjs
node scripts/test-client-ota-ui.mjs
node scripts/test-client-landscape.mjs
node scripts/test-ota-setup.mjs
node scripts/test-redirect-worker.mjs
node scripts/test-fleet-cloud-read-retry.mjs
node scripts/test-direct-publication.mjs
node --test scripts/test-publish-request.mjs
node scripts/test-ota-releases.mjs
node scripts/test-release-transport.mjs
node scripts/test-api-recovery.mjs
node scripts/test-worker-snapshot-load.mjs
node scripts/test-worker-model.mjs
node scripts/test-service-workflow.mjs
node scripts/test-qr-failure-alerts.mjs
node scripts/test-store-billing-api.mjs
node scripts/test-store-weekly-report.mjs
node scripts/test-store-billing-ui.mjs
node scripts/test-store-billing-d1.mjs
node scripts/test-store-primary-budget.mjs
node scripts/test-ordexa-ui.mjs
node scripts/test-ordexa-server-ui.mjs
node scripts/test-ordexa-core.mjs
node scripts/test-ordexa-d1.mjs
node scripts/test-ordexa-lifecycle.mjs
node scripts/test-ordexa-shifts.mjs
node scripts/test-ordexa-pay.mjs
node scripts/test-ordexa-pay-ui.mjs
node scripts/test-ordexa-server-engine.mjs
node scripts/test-direct-night-pay.mjs
node scripts/test-ordexa-server-api.mjs
node scripts/test-ordexa-day-fixes.mjs
node scripts/test-ordexa-edit-anytime.mjs
node scripts/test-ordexa-server-d1.mjs
node scripts/test-ordexa-pay-d1.mjs
node scripts/test-ordexa-migration.mjs
node scripts/test-invoice-retry-actions.mjs
node scripts/test-invoice-retry-ui.mjs
node scripts/test-invoice-retry-d1.mjs
node scripts/test-invoice-recovery.mjs
node scripts/test-direct-invoice-policy.mjs
node scripts/test-targeted-service-qr-d1.mjs
node scripts/test-hybrid-fleet-ledger.mjs
node scripts/test-hybrid-fleet-preflight.mjs
node scripts/test-hybrid-fleet-invoice-recovery.mjs
node scripts/test-fleet-cloud-replay.mjs
node scripts/test-fleet-maintenance-engine.mjs
node scripts/test-fleet-service-lifecycle-180.mjs
node scripts/test-fleet-invoice-resolution.mjs
node scripts/test-fleet-issue-190.mjs
node scripts/test-fleet-invoice-items-183.mjs
node scripts/test-fleet-supplier-normalization-183.mjs
node scripts/test-fleet-parts-history-183.mjs
node scripts/test-fleet-digital-folder.mjs
node scripts/test-fleet-insurance.mjs
node scripts/test-fleet-kteo.mjs
node scripts/test-fleet-notifications.mjs
node scripts/test-fleet-182-compliance-profile.mjs
node scripts/test-fleet-182-financials.mjs
node scripts/test-fleet-cloud-invoice-id-parity.mjs
node scripts/test-hybrid-fleet-impact-reader.mjs
node scripts/test-hybrid-fleet-impact-layout.mjs
node scripts/test-hybrid-fleet-invoice-reader.mjs
node scripts/test-hybrid-fleet-reader-runtime.mjs
node scripts/test-hybrid-fleet-baseline.mjs
if [[ ${FLEET_CLASSIC_BROWSER:-0} == 1 ]]; then
  node scripts/test-hybrid-fleet-classic.mjs
  FLEET_PREVIEW_LIFECYCLE=1 node scripts/test-fleet-premium-ui.mjs
  FLEET_PREVIEW_LIFECYCLE=1 node scripts/test-fleet-182-ui.mjs
else
  node scripts/test-hybrid-fleet-classic.mjs --worker-only
fi
node scripts/test-invoice-recovery-ui.mjs
node scripts/test-invoice-recovery-d1.mjs
node scripts/test-invoice-imports.mjs
node scripts/test-service-model.mjs
node scripts/test-fleet-operations-model.mjs
node scripts/test-next-service-model.mjs
node scripts/test-fleet-operations-ui.mjs
node scripts/test-service-followup.mjs
node scripts/test-sequential-review.mjs
node scripts/test-invoice-review-reliability.mjs
node scripts/test-invoice-review-d1.mjs
node scripts/test-pdf-evidence.mjs
node scripts/test-invoice-preview-zoom.mjs
node scripts/test-dialog-navigation.mjs
node scripts/test-new-service-ui.mjs
node scripts/test-view-cache.mjs
node scripts/test-invoice-import-ui.mjs
node scripts/test-invoice-improvements.mjs
node scripts/test-invoice-extraction.mjs
node scripts/test-invoice-auto-confirmation.mjs
node scripts/test-invoice-auto-d1.mjs
node scripts/test-invoice-library.mjs
node scripts/test-service-order.mjs
node scripts/test-ui-system.mjs
node scripts/test-navigation-motion.mjs
node scripts/test-scroll-stability.mjs
node scripts/test-progress-ring.mjs
node scripts/test-payroll-regressions.mjs
node scripts/test-schedule-regressions.mjs
node scripts/test-admin-simulations.mjs
node scripts/test-backup-restore-local.mjs
node scripts/test-mirror-compound-limit.mjs
node scripts/test-offload-d1.mjs
node scripts/test-offload-polling.mjs
node scripts/test-shared-requests.mjs
node scripts/test-live-changes.mjs
node scripts/test-change-events.mjs

node scripts/test-staff-schedule-payroll.mjs
node scripts/test-payroll-parity.mjs

node scripts/test-schedule-workbook.mjs
node scripts/test-personnel-migration.mjs
node scripts/test-personnel-d1.mjs
node scripts/test-schedule-excel-roundtrip.mjs

node scripts/test-schedule-management.mjs

node scripts/test-schedule-cpu.mjs
node scripts/test-schedule-cpu-d1.mjs

