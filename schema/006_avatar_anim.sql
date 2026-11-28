-- ══════════════════════════════════════════════════════════════
--   006 · 头像支持 GIF 动图：avatar 列上限 16384 → 40960
--   ──────────────────────────────────────────────────────────────
--   为什么不是 ALTER：SQLite 改不了已有列的 CHECK，只能重建表。
--   两张表都只是一个人几行成绩，重建是毫秒级，不需要停机窗口。
--
--   上限取 40KB 的依据：
--     · 静态头像在客户端已压成 96×96 webp，一张 2~6KB；
--     · 动图不能过 canvas（会只剩首帧），只能原样存，
--       128×128 的短动图大约 20~40KB，正好卡在这个上限内；
--     · 榜单一次最多取 100 行，最坏情况也不会把响应撑成几 MB
--       （实际只有少数人设动图，其余仍是几 KB 的小图）。
--
--   执行（本地或线上）：
--     node scripts/d1.mjs exec schema/006_avatar_anim.sql
--   ⚠️ 网页 Console 一次只认一条语句，整段贴进去会报「未检测到 SQL 语句」。
-- ══════════════════════════════════════════════════════════════

-- ── 扫雷榜 ──
DROP TABLE IF EXISTS ms_scores_new;

CREATE TABLE ms_scores_new (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  mode        TEXT    NOT NULL CHECK (mode IN ('easy', 'mid', 'hard', 'daily')),
  nickname    TEXT    NOT NULL CHECK (length(nickname) >= 1 AND length(nickname) <= 24),
  seconds     INTEGER NOT NULL CHECK (seconds >= 1 AND seconds <= 7200),
  device_id   TEXT             CHECK (device_id IS NULL OR length(device_id) BETWEEN 8 AND 64),
  region      TEXT             CHECK (region IS NULL OR length(region) <= 32),
  avatar      TEXT             CHECK (avatar IS NULL OR length(avatar) <= 40960),
  created_at  TEXT    NOT NULL
);

INSERT INTO ms_scores_new (id, mode, nickname, seconds, device_id, region, avatar, created_at)
  SELECT id, mode, nickname, seconds, device_id, region, avatar, created_at FROM ms_scores;

DROP TABLE ms_scores;
ALTER TABLE ms_scores_new RENAME TO ms_scores;

CREATE INDEX IF NOT EXISTS idx_ms_mode_time  ON ms_scores (mode, seconds, created_at);
CREATE INDEX IF NOT EXISTS idx_ms_device_day ON ms_scores (device_id, created_at);
CREATE INDEX IF NOT EXISTS idx_ms_name_best  ON ms_scores (mode, nickname, seconds, created_at);
CREATE INDEX IF NOT EXISTS idx_ms_name_day   ON ms_scores (nickname, created_at);

-- ── 敲木鱼榜（主键是 nickname，没有自增 id） ──
DROP TABLE IF EXISTS wf_scores_new;

CREATE TABLE wf_scores_new (
  nickname   TEXT    PRIMARY KEY CHECK (length(nickname) >= 1 AND length(nickname) <= 24),
  clicks     INTEGER NOT NULL CHECK (clicks >= 1 AND clicks <= 10000000),
  device_id  TEXT             CHECK (device_id IS NULL OR length(device_id) BETWEEN 8 AND 64),
  region     TEXT             CHECK (region IS NULL OR length(region) <= 32),
  avatar     TEXT             CHECK (avatar IS NULL OR length(avatar) <= 40960),
  created_at TEXT    NOT NULL,
  updated_at TEXT    NOT NULL
);

INSERT INTO wf_scores_new (nickname, clicks, device_id, region, avatar, created_at, updated_at)
  SELECT nickname, clicks, device_id, region, avatar, created_at, updated_at FROM wf_scores;

DROP TABLE wf_scores;
ALTER TABLE wf_scores_new RENAME TO wf_scores;

CREATE INDEX IF NOT EXISTS idx_wf_clicks     ON wf_scores (clicks DESC, updated_at ASC);
CREATE INDEX IF NOT EXISTS idx_wf_device_day ON wf_scores (device_id, updated_at);
