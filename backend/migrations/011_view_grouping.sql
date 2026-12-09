ALTER TABLE saved_views
    ADD COLUMN group_by uuid,
    ADD FOREIGN KEY (workspace_id, group_by)
        REFERENCES property_definitions(workspace_id, id);
