CREATE TABLE employee_contact (
    employee_id uuid PRIMARY KEY REFERENCES employee(id),
    phone text,
    personal_email text,
    address text
);

ALTER TABLE client_interaction
    ADD CONSTRAINT client_interaction_exactly_one_owner
    CHECK ((client_id IS NULL) <> (employee_id IS NULL));

CREATE TABLE overtime_policy (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    weekly_threshold_minutes integer NOT NULL CHECK (weekly_threshold_minutes > 0),
    daily_threshold_minutes integer CHECK (daily_threshold_minutes > 0),
    effective_from date NOT NULL,
    source text NOT NULL,
    approved_by uuid REFERENCES user_account(id),
    approved_at timestamptz,
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (name, version)
);

ALTER TABLE timesheet_period
    ADD COLUMN overtime_policy_id uuid REFERENCES overtime_policy(id);

CREATE TABLE follow_up_task (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid NOT NULL REFERENCES client(id),
    assigned_employee_id uuid NOT NULL REFERENCES employee(id),
    title text NOT NULL,
    due_at timestamptz,
    status text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN', 'DONE', 'CANCELLED')),
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notification_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    recipient text NOT NULL,
    subject text NOT NULL,
    body_text text NOT NULL,
    state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'SENT', 'FAILED')),
    attempt_count integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    created_at timestamptz NOT NULL DEFAULT now(),
    sent_at timestamptz
);

CREATE INDEX notification_outbox_pending_idx
    ON notification_outbox (next_attempt_at) WHERE state = 'PENDING';
CREATE INDEX follow_up_employee_status_idx
    ON follow_up_task (assigned_employee_id, status, due_at);
