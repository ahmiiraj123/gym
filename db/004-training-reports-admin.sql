-- Private workout and progress data, reminder choices, trainer assignments and platform administration.
BEGIN;
CREATE TABLE gym.workout_plans (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, assigned_by uuid NOT NULL, title text NOT NULL CHECK(length(trim(title)) BETWEEN 2 AND 120), program text NOT NULL CHECK(length(trim(program)) BETWEEN 2 AND 2000), active boolean NOT NULL DEFAULT true, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id), FOREIGN KEY(workspace_id,assigned_by) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE TABLE gym.progress_logs (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id), id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL, exercise text NOT NULL CHECK(length(trim(exercise)) BETWEEN 2 AND 100), sets integer NOT NULL CHECK(sets BETWEEN 1 AND 100), reps integer NOT NULL CHECK(reps BETWEEN 1 AND 1000), load_kg numeric(7,2) CHECK(load_kg BETWEEN 0 AND 2000), performed_on date NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(workspace_id,id), FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id));

CREATE INDEX gym_progress_member ON gym.progress_logs(workspace_id,member_id,performed_on DESC);

CREATE TABLE gym.notification_preferences (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id),user_id uuid NOT NULL,renewal_reminders boolean NOT NULL DEFAULT true,class_reminders boolean NOT NULL DEFAULT true,PRIMARY KEY(workspace_id,user_id),FOREIGN KEY(workspace_id,user_id) REFERENCES gym.workspace_users(workspace_id,user_id));

CREATE TABLE gym.platform_admins (user_id uuid PRIMARY KEY REFERENCES neon_auth."user"(id),granted_at timestamptz NOT NULL DEFAULT now(),revoked_at timestamptz);

CREATE TABLE gym.platform_audit (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor_user_id uuid NOT NULL REFERENCES neon_auth."user"(id), workspace_id uuid REFERENCES gym.workspaces(id),action text NOT NULL,reason text NOT NULL,created_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE gym.workout_plans ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.progress_logs ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.notification_preferences ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.platform_admins ENABLE ROW LEVEL SECURITY;

ALTER TABLE gym.platform_audit ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gym.workout_plans,gym.progress_logs,gym.notification_preferences,gym.platform_admins,gym.platform_audit FROM PUBLIC;

CREATE TABLE gym.member_trainers (workspace_id uuid NOT NULL REFERENCES gym.workspaces(id),member_id uuid NOT NULL,trainer_id uuid NOT NULL,assigned_by uuid NOT NULL,assigned_at timestamptz NOT NULL DEFAULT now(),PRIMARY KEY(workspace_id,member_id,trainer_id),FOREIGN KEY(workspace_id,member_id) REFERENCES gym.members(workspace_id,id),FOREIGN KEY(workspace_id,trainer_id) REFERENCES gym.workspace_users(workspace_id,user_id),FOREIGN KEY(workspace_id,assigned_by) REFERENCES gym.workspace_users(workspace_id,user_id));

ALTER TABLE gym.member_trainers ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON gym.member_trainers FROM PUBLIC;
COMMIT;
