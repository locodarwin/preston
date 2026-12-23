-- +goose Up
-- A personal library is called My Writing Projects now. One whose person gave
-- it a name of their own keeps that name. Its slug stays, so links still work,
-- and devices hear the name with the list of libraries as they next open.
UPDATE libraries SET name = 'My Writing Projects' WHERE is_personal = TRUE AND name = 'Personal';

-- +goose Down
UPDATE libraries SET name = 'Personal' WHERE is_personal = TRUE AND name = 'My Writing Projects';
