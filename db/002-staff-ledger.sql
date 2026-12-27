-- Add staff invitations and payment idempotency.
BEGIN;
CREATE TABLE gym.staff_invitations (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), email text NOT NULL CHECK(length(email) BETWEEN 3 AND 254 AND email=lower(trim(email))), role text NOT NULL CHECK(role IN ('manager','receptionist','trainer')), invited_by uuid NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT now()+interval '7 days', accepted_at timestamptz, accepted_by uuid REFERENCES neon_auth."user"(id), revoked_at timestamptz, PRIMARY KEY(workspace_id,id), UNIQUE(id), FOREIGN KEY(workspace_id,invited_by) REFERENCES gym.workspace_users(workspace_id,user_id));

ALTER TABLE gym.staff_invitations ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gym.staff_invitations FROM PUBLIC;

CREATE INDEX gym_invitation_target ON gym.staff_invitations(email,expires_at) WHERE accepted_at IS NULL AND revoked_at IS NULL;

ALTER TABLE gym.payments ADD COLUMN request_id uuid NOT NULL DEFAULT gen_random_uuid();

CREATE UNIQUE INDEX gym_payment_request_once ON gym.payments(workspace_id,request_id);
COMMIT;
