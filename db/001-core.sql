-- Core gym schema; no browser grants or policies until authenticated API is implemented.
BEGIN;
CREATE SCHEMA IF NOT EXISTS gym;

REVOKE ALL ON SCHEMA gym FROM PUBLIC;

CREATE TABLE gym.workspaces (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 100), currency text NOT NULL DEFAULT 'GBP' CHECK(currency ~ '^[A-Z]{3}$'), timezone text NOT NULL DEFAULT 'Europe/London', created_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz);

CREATE TABLE gym.workspace_users (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), user_id uuid NOT NULL REFERENCES neon_auth."user"(id), role text NOT NULL CHECK(role IN ('owner','manager','receptionist','trainer','member')), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','invited','suspended')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,user_id));

CREATE TABLE gym.branches (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 100), address text NOT NULL DEFAULT '', active boolean NOT NULL DEFAULT true, PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,name));

CREATE TABLE gym.members (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), linked_user_id uuid, branch_id uuid NOT NULL, display_name text NOT NULL CHECK(length(trim(display_name)) BETWEEN 2 AND 120), member_number text NOT NULL CHECK(length(member_number) BETWEEN 1 AND 32), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive','suspended')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,member_number), UNIQUE(workspace_id,linked_user_id), FOREIGN KEY(workspace_id,linked_user_id) REFERENCES gym.workspace_users(workspace_id,user_id), FOREIGN KEY(workspace_id,branch_id) REFERENCES gym.branches(workspace_id,id));

CREATE TABLE gym.plans (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 100), price_minor bigint NOT NULL CHECK(price_minor>=0), term_days integer NOT NULL CHECK(term_days BETWEEN 1 AND 3660), active boolean NOT NULL DEFAULT true, PRIMARY KEY(workspace_id,id), UNIQUE(workspace_id,name));

CREATE TABLE gym.memberships (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, plan_id uuid NOT NULL, starts_on date NOT NULL, ends_on date NOT NULL CHECK(ends_on>=starts_on), agreed_price_minor bigint NOT NULL CHECK(agreed_price_minor>=0), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','cancelled','paused','expired')), created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id), FOREIGN KEY(workspace_id,plan_id) REFERENCES gym.plans(workspace_id,id));

CREATE TABLE gym.payments (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), membership_id uuid NOT NULL, amount_minor bigint NOT NULL CHECK(amount_minor>0), method text NOT NULL CHECK(method IN ('cash','card_external','bank_transfer','other')), reference text, recorded_by uuid NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,membership_id) REFERENCES gym.memberships(workspace_id,id), FOREIGN KEY(workspace_id,recorded_by) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE TABLE gym.checkins (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, branch_id uuid NOT NULL, checked_in_at timestamptz NOT NULL DEFAULT now(), checked_out_at timestamptz CHECK(checked_out_at>=checked_in_at), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id), FOREIGN KEY(workspace_id,branch_id) REFERENCES gym.branches(workspace_id,id));

CREATE UNIQUE INDEX gym_one_open_visit ON gym.checkins(workspace_id,member_id) WHERE checked_out_at IS NULL;

CREATE TABLE gym.audit_events (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), actor_user_id uuid NOT NULL, action text NOT NULL CHECK(length(action)<=100), object_id uuid, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,actor_user_id) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE INDEX gym_member_memberships ON gym.memberships(workspace_id,member_id,ends_on);

CREATE INDEX gym_branch_checkins ON gym.checkins(workspace_id,branch_id,checked_in_at DESC);

ALTER TABLE gym.workspaces ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.workspace_users ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.branches ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.members ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.plans ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.memberships ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.payments ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.checkins ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON ALL TABLES IN SCHEMA gym FROM PUBLIC;

ALTER DEFAULT PRIVILEGES IN SCHEMA gym REVOKE ALL ON TABLES FROM PUBLIC;
COMMIT;
