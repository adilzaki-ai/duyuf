-- =====================================================================
-- Duyuf — Migration 0020: the Mutawif, their page, their card, and headcounts
--
-- mutawif: the guide who travels with one or more groups. A group may name
-- one (pilgrim_group.mutawif_id); the leader's name and phone stay as they
-- were.
--
-- Two secrets per Mutawif, both stored only as SHA-256 hashes the app role
-- cannot read (like a Rafeeq card, core/auth.py):
--   link: their personal page (/m#mw_…): their groups, each pilgrim's phone,
--         calls for help from their pilgrims, and headcounts.
--   card: the QR code on the badge they wear (/m#mv_…). It opens a page
--         that only says the card is valid and whose it is: name, photo,
--         operator, groups. It opens nothing else.
-- A new link or card stops the old one.
--
-- headcount: the Mutawif counts a group at the bus, the hotel, the airport
-- or a site, scanning each pilgrim's Rafeeq card or tapping their name.
-- Finishing it can report the ones missing: one urgent "lost" incident each,
-- in the ordinary incident feed.
-- =====================================================================

SET search_path = duyuf, public;

CREATE TABLE mutawif (
    id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id          uuid NOT NULL DEFAULT current_tenant() REFERENCES tenant(id),
    name               text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
    name_ar            text CHECK (length(name_ar) <= 120),
    phone              text NOT NULL CHECK (phone ~ '^\+?[0-9 ]{8,20}$'),
    -- ISO 639-1, the languages they speak with pilgrims
    languages          text[] NOT NULL DEFAULT '{}',
    -- a small JPEG for the badge, made in the browser (about 240 px wide)
    photo              text CHECK (photo IS NULL OR (photo LIKE 'data:image/jpeg;base64,%' AND length(photo) <= 200000)),
    active             boolean NOT NULL DEFAULT true,
    note               text CHECK (length(note) <= 300),
    link_hash          text UNIQUE,
    link_issued_at     timestamptz,
    link_last_used_at  timestamptz,
    card_hash          text UNIQUE,
    card_issued_at     timestamptz,
    created_at         timestamptz NOT NULL DEFAULT now(),
    updated_at         timestamptz NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, id),
    UNIQUE (tenant_id, phone)
);

ALTER TABLE pilgrim_group ADD COLUMN mutawif_id uuid;
ALTER TABLE pilgrim_group ADD CONSTRAINT pilgrim_group_mutawif_fk
    FOREIGN KEY (tenant_id, mutawif_id) REFERENCES mutawif (tenant_id, id);
CREATE INDEX pilgrim_group_mutawif_idx ON pilgrim_group (tenant_id, mutawif_id) WHERE mutawif_id IS NOT NULL;

CREATE TABLE headcount (
    id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id    uuid NOT NULL DEFAULT current_tenant() REFERENCES tenant(id),
    group_id     uuid NOT NULL,
    mutawif_id   uuid,
    place        text NOT NULL CHECK (place IN ('bus', 'hotel', 'airport', 'site', 'other')),
    note         text CHECK (length(note) <= 120),
    -- how many were expected when it started: everyone in the group not yet gone home
    expected     smallint NOT NULL CHECK (expected >= 0),
    started_by   text NOT NULL,
    started_at   timestamptz NOT NULL DEFAULT now(),
    finished_at  timestamptz,
    here         smallint,
    reported     smallint,
    FOREIGN KEY (tenant_id, group_id) REFERENCES pilgrim_group (tenant_id, id),
    FOREIGN KEY (tenant_id, mutawif_id) REFERENCES mutawif (tenant_id, id),
    UNIQUE (tenant_id, id)
);

-- One count going at a time per group.
CREATE UNIQUE INDEX headcount_one_open ON headcount (tenant_id, group_id) WHERE finished_at IS NULL;
CREATE INDEX headcount_group_idx ON headcount (tenant_id, group_id, started_at DESC);

CREATE TABLE headcount_mark (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    tenant_id     uuid NOT NULL DEFAULT current_tenant() REFERENCES tenant(id),
    headcount_id  uuid NOT NULL,
    pilgrim_id    uuid NOT NULL,
    how           text NOT NULL CHECK (how IN ('scan', 'tap')),
    marked_at     timestamptz NOT NULL DEFAULT now(),
    UNIQUE (headcount_id, pilgrim_id),
    FOREIGN KEY (tenant_id, headcount_id) REFERENCES headcount (tenant_id, id) ON DELETE CASCADE,
    FOREIGN KEY (tenant_id, pilgrim_id) REFERENCES pilgrim (tenant_id, id) ON DELETE CASCADE
);

DO $$
DECLARE t text;
BEGIN
    FOREACH t IN ARRAY ARRAY['mutawif', 'headcount', 'headcount_mark'] LOOP
        EXECUTE format('ALTER TABLE duyuf.%I ENABLE ROW LEVEL SECURITY', t);
        EXECUTE format('ALTER TABLE duyuf.%I FORCE ROW LEVEL SECURITY', t);
        EXECUTE format($f$
            CREATE POLICY tenant_isolation ON duyuf.%I TO duyuf_app
            USING (tenant_id = duyuf.current_tenant())
            WITH CHECK (tenant_id = duyuf.current_tenant())
        $f$, t);
        EXECUTE format('CREATE POLICY tenant_owner ON duyuf.%I TO CURRENT_USER USING (true) WITH CHECK (true)', t);
    END LOOP;
END $$;

-- A Mutawif is switched off, never deleted (their headcounts point at them).
-- Staff write the hashes when they make a link or card; nobody reads one back.
GRANT SELECT (id, tenant_id, name, name_ar, phone, languages, photo, active, note, link_issued_at,
              link_last_used_at, card_issued_at, created_at, updated_at) ON mutawif TO duyuf_app;
GRANT INSERT (tenant_id, name, name_ar, phone, languages, photo, active, note) ON mutawif TO duyuf_app;
GRANT UPDATE (name, name_ar, phone, languages, photo, active, note, link_hash, link_issued_at,
              link_last_used_at, card_hash, card_issued_at, updated_at) ON mutawif TO duyuf_app;
GRANT UPDATE (mutawif_id) ON pilgrim_group TO duyuf_app;
GRANT SELECT, INSERT, UPDATE ON headcount TO duyuf_app;
GRANT SELECT, INSERT, DELETE ON headcount_mark TO duyuf_app;
