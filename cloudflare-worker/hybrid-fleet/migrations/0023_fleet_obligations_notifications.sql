CREATE TABLE fleet_notification_events (
  id TEXT PRIMARY KEY NOT NULL,
  dedup_key TEXT NOT NULL UNIQUE,
  domain TEXT NOT NULL CHECK (domain IN ('insurance', 'kteo')),
  machine_id TEXT NOT NULL,
  machine_name TEXT NOT NULL DEFAULT '',
  source_record_id TEXT NOT NULL DEFAULT '',
  threshold_kind TEXT NOT NULL CHECK (
    threshold_kind IN ('before_30d', 'before_15d', 'before_7d', 'before_1d', 'overdue_daily', 'coverage_gap')
  ),
  due_date TEXT NOT NULL,
  trigger_date TEXT NOT NULL,
  status TEXT NOT NULL CHECK (
    status IN ('pending', 'sent', 'delivery_unavailable', 'delivery_failed', 'acknowledged', 'cancelled')
  ),
  delivery_channel TEXT NOT NULL DEFAULT 'in_app' CHECK (delivery_channel IN ('in_app', 'web_push')),
  deep_link TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  sent_at TEXT,
  acknowledged_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT NOT NULL DEFAULT '',
  error_code TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX fleet_notification_events_status
  ON fleet_notification_events (status, trigger_date DESC, domain, machine_id);

CREATE INDEX fleet_notification_events_machine
  ON fleet_notification_events (machine_id, domain, status);

CREATE TABLE fleet_admin_push_subscriptions (
  id TEXT PRIMARY KEY NOT NULL,
  owner_scope TEXT NOT NULL DEFAULT 'fleet-owner' CHECK (owner_scope = 'fleet-owner'),
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth_secret TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  last_success_at TEXT,
  last_error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX fleet_admin_push_active
  ON fleet_admin_push_subscriptions (active, owner_scope);

CREATE TABLE fleet_notification_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_date_athens TEXT NOT NULL,
  trigger_source TEXT NOT NULL CHECK (trigger_source IN ('cron', 'manual', 'write_hook')),
  evaluated_count INTEGER NOT NULL DEFAULT 0,
  created_count INTEGER NOT NULL DEFAULT 0,
  cancelled_count INTEGER NOT NULL DEFAULT 0,
  pushed_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  ran_at TEXT NOT NULL
);
