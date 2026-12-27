-- Add member account links, replay-resistant QR passes and class reservations.
BEGIN;
CREATE TABLE gym.member_invitations (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, email text NOT NULL CHECK(length(email) BETWEEN 3 AND 254 AND email=lower(trim(email))), invited_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days', accepted_at timestamptz, accepted_by uuid REFERENCES neon_auth."user"(id), revoked_at timestamptz, PRIMARY KEY(workspace_id,id), UNIQUE(id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id), FOREIGN KEY(workspace_id,invited_by) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE INDEX gym_member_invite_target ON gym.member_invitations(email,expires_at) WHERE accepted_at IS NULL AND revoked_at IS NULL;

CREATE TABLE gym.qr_passes (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, branch_id uuid NOT NULL, token_hash text NOT NULL UNIQUE CHECK(length(token_hash)=64), expires_at timestamptz NOT NULL DEFAULT now()+interval '90 seconds', used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id), FOREIGN KEY(workspace_id,branch_id) REFERENCES gym.branches(workspace_id,id));

CREATE TABLE gym.classes (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), branch_id uuid NOT NULL, trainer_id uuid, name text NOT NULL CHECK(length(trim(name)) BETWEEN 2 AND 100), starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL CHECK(ends_at>starts_at), capacity integer NOT NULL CHECK(capacity BETWEEN 1 AND 250), cancelled_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,branch_id) REFERENCES gym.branches(workspace_id,id), FOREIGN KEY(workspace_id,trainer_id) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE TABLE gym.class_bookings (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), class_id uuid NOT NULL, member_id uuid NOT NULL, status text NOT NULL DEFAULT 'booked' CHECK(status IN ('booked','cancelled')), booked_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,class_id,member_id), FOREIGN KEY(workspace_id,class_id) REFERENCES gym.classes(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id));

CREATE INDEX gym_classes_start ON gym.classes(workspace_id,starts_at);

ALTER TABLE gym.member_invitations ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.qr_passes ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.classes ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.class_bookings ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gym.member_invitations,gym.qr_passes,gym.classes,gym.class_bookings FROM PUBLIC;
COMMIT;
