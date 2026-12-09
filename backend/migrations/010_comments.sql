CREATE TABLE comment_threads (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    anchor jsonb,
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (workspace_id, object_id, id),
    FOREIGN KEY (workspace_id, object_id) REFERENCES objects ON DELETE CASCADE
);

CREATE TABLE comments (
    workspace_id text NOT NULL,
    object_id uuid NOT NULL,
    thread_id uuid NOT NULL,
    id uuid NOT NULL DEFAULT gen_random_uuid(),
    author_id text NOT NULL REFERENCES actors,
    body text NOT NULL CHECK (length(body) > 0),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    sequence bigint GENERATED ALWAYS AS IDENTITY,
    PRIMARY KEY (workspace_id, object_id, thread_id, id),
    FOREIGN KEY (workspace_id, object_id, thread_id) REFERENCES comment_threads ON DELETE CASCADE
);
