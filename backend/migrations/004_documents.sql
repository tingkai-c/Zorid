CREATE TABLE documents (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    sequence bigint NOT NULL DEFAULT 0,
    checkpoint_sequence bigint NOT NULL DEFAULT 0,
    checkpoint bytea,
    PRIMARY KEY (workspace_id, object_id),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE,
    CHECK (checkpoint_sequence BETWEEN 0 AND sequence),
    CHECK ((checkpoint IS NULL) = (checkpoint_sequence = 0))
);

CREATE TABLE document_updates (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    sequence bigint NOT NULL CHECK (sequence > 0),
    update_bytes bytea NOT NULL,
    client_digest bytea,
    PRIMARY KEY (workspace_id, object_id, sequence),
    UNIQUE (workspace_id, object_id, client_digest),
    FOREIGN KEY (workspace_id, object_id) REFERENCES documents ON DELETE CASCADE
);
