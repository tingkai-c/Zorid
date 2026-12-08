CREATE TABLE auth_identities (
    issuer text NOT NULL,
    subject text NOT NULL,
    actor_id text NOT NULL UNIQUE REFERENCES actors,
    workspace_id text NOT NULL UNIQUE REFERENCES workspaces,
    PRIMARY KEY (issuer, subject)
);
