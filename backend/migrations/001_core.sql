CREATE TABLE workspaces (
    id text PRIMARY KEY
);

CREATE TABLE actors (
    id text PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('user', 'agent'))
);

CREATE TABLE memberships (
    workspace_id text NOT NULL REFERENCES workspaces,
    actor_id text NOT NULL REFERENCES actors,
    role text NOT NULL CHECK (role IN ('reader', 'writer')),
    PRIMARY KEY (workspace_id, actor_id)
);

CREATE TABLE credentials (
    token_hash bytea PRIMARY KEY,
    workspace_id text NOT NULL,
    actor_id text NOT NULL,
    FOREIGN KEY (workspace_id, actor_id) REFERENCES memberships
);

CREATE TABLE objects (
    workspace_id text NOT NULL REFERENCES workspaces,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    title text NOT NULL CHECK (length(title) > 0),
    version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
    PRIMARY KEY (workspace_id, id)
);

-- An entry is both the committed operation receipt and its audit record.
CREATE TABLE object_operations (
    workspace_id text NOT NULL,
    actor_id text NOT NULL,
    operation_key text NOT NULL,
    request_hash bytea NOT NULL,
    action text NOT NULL CHECK (action IN ('create', 'update')),
    object_id uuid NOT NULL,
    response jsonb NOT NULL,
    committed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (workspace_id, actor_id, operation_key),
    FOREIGN KEY (workspace_id, actor_id) REFERENCES memberships,
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects
);
