CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TYPE record_status AS ENUM ('ACTIVE', 'INACTIVE');
CREATE TYPE employee_status AS ENUM ('ACTIVE', 'LEFT');
CREATE TYPE approval_state AS ENUM ('PENDING', 'APPROVED', 'REJECTED');
CREATE TYPE absence_state AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED');
CREATE TYPE payroll_state AS ENUM ('DRAFT', 'REVIEW', 'READY', 'ISSUED', 'BLOCKED');

CREATE TABLE user_account (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entra_oid text NOT NULL UNIQUE,
    display_name text NOT NULL,
    roles_initialized boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE role_assignment (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES user_account(id),
    role text NOT NULL CHECK (role IN ('Administrator', 'RH', 'Paie', 'Manager', 'Collaborateur', 'LectureSeule')),
    scope_employee_id uuid,
    assigned_by uuid REFERENCES user_account(id),
    assigned_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX role_assignment_scope_unique
    ON role_assignment (user_id, role, COALESCE(scope_employee_id, '00000000-0000-0000-0000-000000000000'::uuid));

CREATE TABLE client (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
    registration_number text,
    status record_status NOT NULL DEFAULT 'ACTIVE',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE client_contact (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid NOT NULL REFERENCES client(id),
    display_name text NOT NULL,
    email text,
    phone text,
    title text
);

CREATE TABLE client_address (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid NOT NULL REFERENCES client(id),
    label text NOT NULL,
    street text NOT NULL,
    postal_code text NOT NULL,
    city text NOT NULL,
    country_code char(2) NOT NULL
);

CREATE TABLE client_contract (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid NOT NULL REFERENCES client(id),
    reference text NOT NULL,
    starts_on date NOT NULL,
    ends_on date,
    status record_status NOT NULL DEFAULT 'ACTIVE',
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

CREATE TABLE employee (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    entra_oid text UNIQUE,
    display_name text NOT NULL,
    work_email text NOT NULL UNIQUE,
    manager_id uuid REFERENCES employee(id),
    employment_start date NOT NULL,
    employment_end date,
    contract_type text NOT NULL,
    weekly_contract_minutes integer NOT NULL CHECK (weekly_contract_minutes > 0),
    status employee_status NOT NULL DEFAULT 'ACTIVE',
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (employment_end IS NULL OR employment_end >= employment_start)
);

ALTER TABLE role_assignment
    ADD CONSTRAINT role_scope_employee_fk FOREIGN KEY (scope_employee_id) REFERENCES employee(id);

CREATE TABLE employee_compensation (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    reference_amount_minor bigint NOT NULL CHECK (reference_amount_minor >= 0),
    currency char(3) NOT NULL,
    valid_from date NOT NULL,
    valid_until date,
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (valid_until IS NULL OR valid_until >= valid_from)
);

CREATE TABLE mission (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid NOT NULL REFERENCES client(id),
    title text NOT NULL,
    starts_on date NOT NULL,
    ends_on date,
    status text NOT NULL CHECK (status IN ('DRAFT', 'ACTIVE', 'COMPLETED', 'CANCELLED')),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

CREATE TABLE mission_assignment (
    mission_id uuid NOT NULL REFERENCES mission(id),
    employee_id uuid NOT NULL REFERENCES employee(id),
    starts_on date NOT NULL,
    ends_on date,
    PRIMARY KEY (mission_id, employee_id, starts_on),
    CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

CREATE TABLE mission_rate (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    mission_id uuid NOT NULL REFERENCES mission(id),
    rate_minor bigint NOT NULL CHECK (rate_minor >= 0),
    currency char(3) NOT NULL,
    unit text NOT NULL CHECK (unit IN ('HOUR', 'DAY')),
    valid_from date NOT NULL,
    valid_until date,
    CHECK (valid_until IS NULL OR valid_until >= valid_from)
);

CREATE TABLE time_event (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    event_type text NOT NULL CHECK (event_type IN ('ARRIVAL', 'BREAK_START', 'BREAK_END', 'DEPARTURE')),
    occurred_at timestamptz NOT NULL,
    correction_reason text,
    approval approval_state NOT NULL DEFAULT 'PENDING',
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (correction_reason IS NULL OR length(trim(correction_reason)) >= 5)
);

CREATE TABLE timesheet_period (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    period_start date NOT NULL,
    period_end date NOT NULL,
    worked_minutes integer NOT NULL DEFAULT 0 CHECK (worked_minutes >= 0),
    overtime_minutes integer NOT NULL DEFAULT 0 CHECK (overtime_minutes >= 0),
    approval approval_state NOT NULL DEFAULT 'PENDING',
    approved_by uuid REFERENCES user_account(id),
    approved_at timestamptz,
    UNIQUE (employee_id, period_start, period_end),
    CHECK (period_end >= period_start)
);

CREATE TABLE absence_type (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code text NOT NULL UNIQUE,
    label text NOT NULL,
    paid boolean NOT NULL,
    active boolean NOT NULL DEFAULT true
);

CREATE TABLE absence_request (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    absence_type_id uuid NOT NULL REFERENCES absence_type(id),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    reason text,
    state absence_state NOT NULL DEFAULT 'PENDING',
    created_by uuid NOT NULL REFERENCES user_account(id),
    decided_by uuid REFERENCES user_account(id),
    decided_at timestamptz,
    decision_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at > starts_at)
);

CREATE TABLE leave_balance_ledger (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    absence_type_id uuid NOT NULL REFERENCES absence_type(id),
    amount_minutes integer NOT NULL CHECK (amount_minutes <> 0),
    source text NOT NULL,
    reference_id uuid,
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payroll_period (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    period char(7) NOT NULL UNIQUE CHECK (period ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
    state payroll_state NOT NULL DEFAULT 'DRAFT',
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payroll_rule_set (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    source text NOT NULL,
    effective_from date NOT NULL,
    effective_until date,
    created_by uuid NOT NULL REFERENCES user_account(id),
    UNIQUE (name, version),
    CHECK (effective_until IS NULL OR effective_until >= effective_from)
);

CREATE TABLE payroll_rule (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_set_id uuid NOT NULL REFERENCES payroll_rule_set(id),
    rule_key text NOT NULL,
    parameters jsonb NOT NULL,
    UNIQUE (rule_set_id, rule_key)
);

CREATE TABLE payroll_rule_approval (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    rule_set_id uuid NOT NULL REFERENCES payroll_rule_set(id),
    approved_by uuid NOT NULL REFERENCES user_account(id),
    approved_at timestamptz NOT NULL DEFAULT now(),
    approval_note text NOT NULL
);

CREATE TABLE payroll_employee_item (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_period_id uuid NOT NULL REFERENCES payroll_period(id),
    employee_id uuid NOT NULL REFERENCES employee(id),
    approved_minutes integer NOT NULL DEFAULT 0 CHECK (approved_minutes >= 0),
    absence_minutes integer NOT NULL DEFAULT 0 CHECK (absence_minutes >= 0),
    state approval_state NOT NULL DEFAULT 'PENDING',
    UNIQUE (payroll_period_id, employee_id)
);

CREATE TABLE payroll_variable (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_employee_item_id uuid NOT NULL REFERENCES payroll_employee_item(id),
    kind text NOT NULL,
    amount_minor bigint NOT NULL,
    currency char(3) NOT NULL,
    description text NOT NULL,
    state approval_state NOT NULL DEFAULT 'PENDING',
    created_by uuid NOT NULL REFERENCES user_account(id),
    approved_by uuid REFERENCES user_account(id),
    approved_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payroll_run (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_period_id uuid NOT NULL REFERENCES payroll_period(id),
    rule_set_id uuid REFERENCES payroll_rule_set(id),
    state payroll_state NOT NULL DEFAULT 'DRAFT',
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE payslip (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    payroll_run_id uuid NOT NULL REFERENCES payroll_run(id),
    employee_id uuid NOT NULL REFERENCES employee(id),
    number text NOT NULL UNIQUE,
    blob_name text NOT NULL UNIQUE,
    issued_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (payroll_run_id, employee_id)
);

CREATE TABLE document_metadata (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_employee_id uuid REFERENCES employee(id),
    client_id uuid REFERENCES client(id),
    blob_name text NOT NULL UNIQUE,
    content_type text NOT NULL,
    category text NOT NULL,
    created_by uuid NOT NULL REFERENCES user_account(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    retention_until date
);

CREATE TABLE client_interaction (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    client_id uuid REFERENCES client(id),
    employee_id uuid REFERENCES employee(id),
    interaction_type text NOT NULL,
    subject text NOT NULL,
    external_reference text,
    occurred_at timestamptz NOT NULL,
    created_by uuid NOT NULL REFERENCES user_account(id)
);

CREATE TABLE audit_log (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    actor_user_id uuid REFERENCES user_account(id),
    action text NOT NULL,
    entity_type text NOT NULL,
    entity_id text NOT NULL,
    changes jsonb NOT NULL DEFAULT '{}'::jsonb,
    correlation_id text,
    occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE privacy_request (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    employee_id uuid NOT NULL REFERENCES employee(id),
    request_type text NOT NULL CHECK (request_type IN ('EXPORT', 'ERASURE')),
    state text NOT NULL CHECK (state IN ('PENDING', 'APPROVED', 'REJECTED', 'COMPLETED')),
    requested_at timestamptz NOT NULL DEFAULT now(),
    reviewed_by uuid REFERENCES user_account(id),
    reviewed_at timestamptz,
    completed_at timestamptz
);

CREATE INDEX employee_manager_idx ON employee(manager_id);
CREATE INDEX time_event_employee_date_idx ON time_event(employee_id, occurred_at);
CREATE INDEX absence_employee_state_idx ON absence_request(employee_id, state);
CREATE INDEX audit_entity_date_idx ON audit_log(entity_type, entity_id, occurred_at DESC);
CREATE INDEX payroll_period_state_idx ON payroll_period(state, period);
