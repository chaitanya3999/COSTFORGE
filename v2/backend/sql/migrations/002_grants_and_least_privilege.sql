-- Migration 002: Explicit least-privilege GRANT/REVOKE statements (moved out of provisionRoles()).
-- NEVER edit an applied migration. All future grant changes go in new numbered files.

REVOKE CREATE ON SCHEMA public FROM PUBLIC, costforge_app, costforge_platform;
GRANT USAGE ON SCHEMA public TO costforge_app, costforge_platform;

GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO costforge_app;
REVOKE DELETE, TRUNCATE ON ALL TABLES IN SCHEMA public FROM costforge_app;

-- Soft-delete-only masters: explicit revoke of DELETE/TRUNCATE
REVOKE DELETE, TRUNCATE ON TABLE
  work_centres, machines, customers, parts, routing_operations, shifts, users
FROM costforge_app;

-- Append-only audit_logs: SELECT + INSERT only
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM costforge_app;

-- Minimal platform role grants (auth, roles, permissions, refresh_tokens, audit_logs INSERT/SELECT)
GRANT SELECT ON companies, roles, permissions, role_permissions TO costforge_platform;
GRANT SELECT, INSERT, UPDATE ON users, refresh_tokens TO costforge_platform;
GRANT SELECT, INSERT ON audit_logs TO costforge_platform;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM costforge_platform;
