-- +goose Up
ALTER TABLE requests.requests
    DROP CONSTRAINT requests_channel_check,
    DROP CONSTRAINT marketplace_name;

-- Preserve the original marketplace text for existing sales.
UPDATE requests.requests
SET channel = CASE translate(lower(btrim(marketplace)), 'ДРОМАВИТ', 'дромавит')
    WHEN 'дром' THEN 'drom'
    WHEN 'drom' THEN 'drom'
    WHEN 'drom.ru' THEN 'drom'
    WHEN 'авито' THEN 'avito'
    WHEN 'avito' THEN 'avito'
    WHEN 'avito.ru' THEN 'avito'
    ELSE 'other'
END
WHERE channel = 'marketplace';

ALTER TABLE requests.requests
    ADD CONSTRAINT requests_channel_check CHECK (channel IN ('site','direct','drom','avito','other')),
    ADD CONSTRAINT marketplace_name CHECK (marketplace = '' OR channel IN ('drom','avito','other'));
