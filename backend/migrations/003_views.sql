CREATE TABLE saved_views (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    query jsonb NOT NULL,
    layout text NOT NULL CHECK (layout IN ('list','table')),
    columns uuid[] NOT NULL DEFAULT '{}',
    PRIMARY KEY (workspace_id, object_id),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE
);
