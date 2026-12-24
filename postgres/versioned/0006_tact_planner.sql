CREATE TABLE public.tact_workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_user_id uuid NOT NULL UNIQUE REFERENCES public.users(id),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  timezone text NOT NULL DEFAULT 'Europe/Moscow' CHECK (btrim(timezone) <> ''),
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, owner_user_id)
);

CREATE TABLE public.tact_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.tact_workspaces(id),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  objective text CHECK (char_length(objective) <= 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id)
);

CREATE TABLE public.tact_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL,
  project_id uuid NOT NULL,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  outcome text CHECK (char_length(outcome) <= 4000),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.tact_projects(workspace_id, id)
);

CREATE TABLE public.tact_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.tact_workspaces(id),
  project_id uuid,
  plan_id uuid,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 160),
  next_action text CHECK (char_length(next_action) <= 4000),
  acceptance text CHECK (char_length(acceptance) <= 4000),
  result text CHECK (char_length(result) <= 4000),
  status text NOT NULL DEFAULT 'inbox'
    CHECK (status IN ('inbox', 'ready', 'in_progress', 'review', 'done', 'cancelled')),
  priority text CHECK (priority IN ('high', 'medium', 'low')),
  required boolean NOT NULL DEFAULT true,
  blocked_reason text CHECK (char_length(btrim(blocked_reason)) BETWEEN 1 AND 4000),
  planned_on date,
  planned_week date,
  completed_at timestamptz,
  completed_by uuid,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.tact_projects(workspace_id, id),
  FOREIGN KEY (workspace_id, project_id, plan_id) REFERENCES public.tact_plans(workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, completed_by) REFERENCES public.tact_workspaces(id, owner_user_id),
  CHECK (plan_id IS NULL OR project_id IS NOT NULL),
  CHECK (num_nonnulls(planned_on, planned_week) <= 1),
  CHECK (planned_week IS NULL OR extract(isodow FROM planned_week) = 1),
  CHECK (status NOT IN ('review', 'done') OR (result IS NOT NULL AND btrim(result) <> '')),
  CHECK (
    (status = 'done' AND completed_at IS NOT NULL AND completed_by IS NOT NULL)
    OR (status <> 'done' AND completed_at IS NULL AND completed_by IS NULL)
  )
);

CREATE TABLE public.tact_task_dependencies (
  workspace_id uuid NOT NULL,
  task_id uuid NOT NULL,
  requires_task_id uuid NOT NULL,
  PRIMARY KEY (workspace_id, task_id, requires_task_id),
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tact_tasks(workspace_id, id),
  FOREIGN KEY (workspace_id, requires_task_id) REFERENCES public.tact_tasks(workspace_id, id),
  CHECK (task_id <> requires_task_id)
);

CREATE TABLE public.tact_commands (
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  command_type text NOT NULL CHECK (command_type IN (
    'create_project', 'create_plan', 'create_task', 'schedule', 'block', 'transition', 'dependency'
  )),
  payload_hash text NOT NULL CHECK (payload_hash ~ '^[0-9a-f]{64}$'),
  receipt jsonb NOT NULL CHECK (jsonb_typeof(receipt) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, request_id),
  FOREIGN KEY (workspace_id, actor_user_id) REFERENCES public.tact_workspaces(id, owner_user_id)
);

CREATE TABLE public.tact_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  workspace_id uuid NOT NULL,
  request_id uuid NOT NULL,
  project_id uuid,
  plan_id uuid,
  task_id uuid,
  event_type text NOT NULL CHECK (event_type IN (
    'create_project', 'create_plan', 'create_task', 'schedule', 'block', 'transition', 'dependency'
  )),
  revision integer CHECK (revision > 0),
  detail text CHECK (char_length(detail) <= 4000),
  result text CHECK (char_length(result) <= 4000),
  from_status text CHECK (from_status IN ('inbox', 'ready', 'in_progress', 'review', 'done', 'cancelled')),
  to_status text CHECK (to_status IN ('inbox', 'ready', 'in_progress', 'review', 'done', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, request_id),
  FOREIGN KEY (workspace_id, request_id) REFERENCES public.tact_commands(workspace_id, request_id),
  FOREIGN KEY (workspace_id, project_id) REFERENCES public.tact_projects(workspace_id, id),
  FOREIGN KEY (workspace_id, project_id, plan_id) REFERENCES public.tact_plans(workspace_id, project_id, id),
  FOREIGN KEY (workspace_id, task_id) REFERENCES public.tact_tasks(workspace_id, id),
  CHECK (plan_id IS NULL OR project_id IS NOT NULL),
  CHECK (project_id IS NOT NULL OR task_id IS NOT NULL)
);

CREATE INDEX tact_tasks_project_idx ON public.tact_tasks (workspace_id, project_id, plan_id);
CREATE INDEX tact_tasks_schedule_idx ON public.tact_tasks (workspace_id, planned_on, planned_week);
CREATE INDEX tact_dependencies_reverse_idx ON public.tact_task_dependencies (workspace_id, requires_task_id);
CREATE INDEX tact_events_task_idx ON public.tact_events (workspace_id, task_id, id DESC);
CREATE INDEX tact_events_project_idx ON public.tact_events (workspace_id, project_id, id DESC);
