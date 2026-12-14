// Existing Worker variables opt in only with the string '1'.
// Issue #182 modules automatically activate when the #180 Cloud UI & service lifecycle
// are active unless explicitly disabled with '0', while keeping strict opt-in in unit tests.
export const classicUiEnabled = env => env.FLEET_CLASSIC_UI === '1';
export const fleetWebReadEnabled = env => env.FLEET_WEB_READ_ENABLED === '1';
export const maintenanceWritesEnabled = env => env.FLEET_WORKSPACE_MAINTENANCE === '1';
export const documentWritesEnabled = env => env.FLEET_WORKSPACE_DOCUMENTS === '1';
export const invoiceProcessingEnabled = env => env.FLEET_INVOICE_PROCESSING === '1';
export const invoiceAutoRecoveryEnabled = env => env.FLEET_INVOICE_AUTO_RECOVERY === '1';

export const workspaceSchema = env => env.FLEET_WORKSPACE_SCHEMA === '1';
export const workspaceEnabled = env => workspaceSchema(env) && env.FLEET_WORKSPACE_AUTHORITY === '1';

export const serviceLifecycleEnabled = env => workspaceEnabled(env) && maintenanceWritesEnabled(env) && env.FLEET_SERVICE_LIFECYCLE === '1';

const fleetNextAuto = env => classicUiEnabled(env) && serviceLifecycleEnabled(env);

export const digitalFolderEnabled = env => fleetWebReadEnabled(env) &&
  (env.FLEET_DIGITAL_FOLDER === '1' || (env.FLEET_DIGITAL_FOLDER !== '0' && fleetNextAuto(env)));
export const digitalFolderWritesEnabled = env => workspaceEnabled(env) && digitalFolderEnabled(env);
export const complianceSyncEnabled = env => env.FLEET_COMPLIANCE_SYNC !== '0' &&
  (digitalFolderEnabled(env) || env.FLEET_COMPLIANCE_SYNC === '1');

export const insuranceEnabled = env => digitalFolderEnabled(env) &&
  (env.FLEET_INSURANCE_ENABLED === '1' || (env.FLEET_INSURANCE_ENABLED !== '0' && fleetNextAuto(env)));
export const insuranceWritesEnabled = env => workspaceEnabled(env) && insuranceEnabled(env);

export const kteoEnabled = env => digitalFolderEnabled(env) &&
  (env.FLEET_KTEO_ENABLED === '1' || (env.FLEET_KTEO_ENABLED !== '0' && fleetNextAuto(env)));
export const kteoWritesEnabled = env => workspaceEnabled(env) && kteoEnabled(env);

export const notificationsEnabled = env => (insuranceEnabled(env) || kteoEnabled(env)) &&
  (env.FLEET_NOTIFICATIONS_ENABLED === '1' || (env.FLEET_NOTIFICATIONS_ENABLED !== '0' && fleetNextAuto(env)));

const hasStaticVapid = env => Boolean(
  env.FLEET_VAPID_PUBLIC_KEY?.trim() && env.FLEET_VAPID_PRIVATE_KEY?.trim() && env.FLEET_VAPID_SUBJECT?.trim()
);
export const webPushEnabled = env => notificationsEnabled(env) &&
  (env.FLEET_WEB_PUSH_ENABLED === '1' || (env.FLEET_WEB_PUSH_ENABLED !== '0' && fleetNextAuto(env))) &&
  (hasStaticVapid(env) || (Boolean(env.FLEET_DB) && env.FLEET_WEB_PUSH_AUTO_VAPID !== '0'));

export const financialsEnabled = env => fleetWebReadEnabled(env) &&
  (env.FLEET_FINANCIALS_ENABLED === '1' ||
    (env.FLEET_FINANCIALS_ENABLED !== '0' && (fleetNextAuto(env) || digitalFolderEnabled(env))) ||
    (classicUiEnabled(env) && digitalFolderEnabled(env)));
