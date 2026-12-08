-- Web PIN sessions are bearer sessions bound to the current owner generation, not trusted browsers.
ALTER TABLE fleet_web_sessions RENAME TO fleet_web_sessions_legacy;

CREATE TABLE fleet_web_sessions (
  session_hash TEXT PRIMARY KEY NOT NULL,
  owner_generation TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX fleet_sessions_expiry ON fleet_web_sessions(expires_at);

-- Existing browser sessions cannot be migrated safely because they were authorized through device trust.
DROP TABLE fleet_web_sessions_legacy;
DROP TABLE fleet_trusted_devices;
