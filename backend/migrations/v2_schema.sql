-- ============================================================
-- v2_schema.sql — Store Intelligence OS Extended Schema
-- ============================================================

-- Core events table (matches existing SQLAlchemy model exactly)
CREATE TABLE IF NOT EXISTS events (
    event_id        VARCHAR(36)  PRIMARY KEY,
    store_id        VARCHAR(64)  NOT NULL,
    camera_id       VARCHAR(64)  NOT NULL,
    visitor_id      VARCHAR(64)  NOT NULL,
    event_type      VARCHAR(32)  NOT NULL,
    timestamp       TIMESTAMPTZ  NOT NULL,          -- timezone-aware in postgres
    zone_id         VARCHAR(64),
    dwell_ms        INTEGER      DEFAULT 0,
    is_staff        BOOLEAN      DEFAULT FALSE,
    confidence      FLOAT        NOT NULL,
    queue_depth     INTEGER,
    sku_zone        VARCHAR(64),
    session_seq     INTEGER      NOT NULL,
    ingested_at     TIMESTAMPTZ  DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_events_store_timestamp ON events (store_id, timestamp DESC);
CREATE INDEX IF NOT EXISTS ix_events_visitor_type    ON events (visitor_id, event_type);
CREATE INDEX IF NOT EXISTS ix_events_store_type      ON events (store_id, event_type);

-- POS transactions table
CREATE TABLE IF NOT EXISTS pos_transactions (
    transaction_id          VARCHAR(64)  PRIMARY KEY,
    store_id                VARCHAR(64)  NOT NULL,
    timestamp               TIMESTAMPTZ  NOT NULL,
    basket_value_inr        FLOAT        NOT NULL,
    correlated_visitor_id   VARCHAR(64),
    sku_ids                 JSON,
    item_count              INTEGER
);

CREATE INDEX IF NOT EXISTS ix_pos_store_timestamp ON pos_transactions (store_id, timestamp DESC);

-- POS line items table
CREATE TABLE IF NOT EXISTS pos_line_items (
    id                      SERIAL       PRIMARY KEY,
    transaction_id          VARCHAR(64)  NOT NULL REFERENCES pos_transactions(transaction_id),
    store_id                VARCHAR(64)  NOT NULL,
    sku_id                  VARCHAR(64)  NOT NULL,
    category                VARCHAR(64),
    quantity                INTEGER      NOT NULL DEFAULT 1,
    unit_price_inr          FLOAT        NOT NULL
);

CREATE INDEX IF NOT EXISTS ix_pos_line_items_transaction ON pos_line_items (transaction_id);
CREATE INDEX IF NOT EXISTS ix_pos_line_items_store_sku ON pos_line_items (store_id, sku_id);

-- ============================================================
-- NEW TABLE 1: camera_registry
-- Stores all registered cameras. Source of truth for the system.
-- ============================================================
CREATE TABLE IF NOT EXISTS camera_registry (
    camera_id       VARCHAR(64)   PRIMARY KEY,
    store_id        VARCHAR(64)   NOT NULL,
    camera_type     VARCHAR(16)   NOT NULL CHECK (camera_type IN ('entry', 'floor', 'billing')),
    label           VARCHAR(128),                   -- human-readable name
    video_source    TEXT          NOT NULL,         -- file path or RTSP URL
    source_type     VARCHAR(16)   NOT NULL DEFAULT 'video_file',
    connection_status VARCHAR(16) NOT NULL DEFAULT 'unknown',
    last_connected_at TIMESTAMPTZ,
    timezone        VARCHAR(64)   NOT NULL DEFAULT 'Asia/Kolkata',
    clip_start_time TIMESTAMPTZ,                    -- used to derive frame timestamps
    is_active       BOOLEAN       NOT NULL DEFAULT TRUE,
    is_paused       BOOLEAN       NOT NULL DEFAULT FALSE,
    pause_frame     INTEGER,                        -- frame number where pause occurred
    pause_reason    TEXT,
    added_at        TIMESTAMPTZ   DEFAULT NOW(),
    updated_at      TIMESTAMPTZ   DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS ix_camera_store ON camera_registry (store_id);
CREATE INDEX IF NOT EXISTS ix_camera_active ON camera_registry (is_active, is_paused);

-- ============================================================
-- NEW TABLE 2: system_logs
-- Structured log drain — every important pipeline + API event goes here.
-- ============================================================
CREATE TABLE IF NOT EXISTS system_logs (
    log_id          BIGSERIAL    PRIMARY KEY,
    logged_at       TIMESTAMPTZ  DEFAULT NOW(),
    level           VARCHAR(10)  NOT NULL,          -- DEBUG, INFO, WARN, ERROR, CRITICAL
    service         VARCHAR(32)  NOT NULL,           -- 'api', 'pipeline', 'tracker', 'emit'
    component       VARCHAR(64),                    -- e.g. 'ingestion', 'metrics', 'detect'
    store_id        VARCHAR(64),
    camera_id       VARCHAR(64),
    trace_id        VARCHAR(36),
    message         TEXT         NOT NULL,
    metadata        JSONB                           -- arbitrary structured context
);

CREATE INDEX IF NOT EXISTS ix_logs_logged_at  ON system_logs (logged_at DESC);
CREATE INDEX IF NOT EXISTS ix_logs_level      ON system_logs (level);
CREATE INDEX IF NOT EXISTS ix_logs_store      ON system_logs (store_id, logged_at DESC);
CREATE INDEX IF NOT EXISTS ix_logs_camera     ON system_logs (camera_id, logged_at DESC);
CREATE INDEX IF NOT EXISTS ix_logs_trace      ON system_logs (trace_id);

-- ============================================================
-- NEW TABLE 3: frame_snapshot_index
-- Tracks metadata of latest cached frame per camera (actual bytes in Redis).
-- ============================================================
CREATE TABLE IF NOT EXISTS frame_snapshot_index (
    camera_id       VARCHAR(64)   PRIMARY KEY REFERENCES camera_registry(camera_id),
    store_id        VARCHAR(64)   NOT NULL,
    frame_number    INTEGER       NOT NULL,
    captured_at     TIMESTAMPTZ   NOT NULL,
    redis_key       VARCHAR(128)  NOT NULL,         -- key in Redis where JPEG bytes are stored
    width           INTEGER,
    height          INTEGER,
    detection_count INTEGER       DEFAULT 0         -- how many people visible in this frame
);
