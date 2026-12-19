-- ══════════════════════════════════════════════════════════════
--   007 · 应用异常自动上报（2026-12-19）
--   ──────────────────────────────────────────────────────────────
--   画质提升安卓应用出现 ERROR / CRASH 时，把脱敏后的摘要 POST 到
--   /api/diag，存进这张表。只留定位问题需要的字段：
--   版本、级别、标签、时间、摘要、机型、系统、ColorOS 版本，以及
--   服务端算出的 IP 短哈希（限流用，IP 本身不入库）。
--
--   执行：node scripts/d1.mjs exec schema/007_diag_reports.sql
-- ══════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS diag_reports (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT    NOT NULL,
  ip_hash    TEXT    NOT NULL,
  app        TEXT    NOT NULL CHECK (length(app) BETWEEN 1 AND 32),
  ver        TEXT    NOT NULL CHECK (length(ver) BETWEEN 1 AND 16),
  vc         INTEGER NOT NULL CHECK (vc >= 0),
  level      TEXT    NOT NULL CHECK (level IN ('ERROR', 'CRASH')),
  tag        TEXT    NOT NULL CHECK (length(tag) BETWEEN 1 AND 48),
  ts         TEXT    NOT NULL CHECK (length(ts) BETWEEN 1 AND 40),
  msg        TEXT    NOT NULL CHECK (length(msg) BETWEEN 1 AND 4000),
  model      TEXT             CHECK (model IS NULL OR length(model) <= 96),
  os         TEXT             CHECK (os IS NULL OR length(os) <= 64),
  cos        TEXT             CHECK (cos IS NULL OR length(cos) <= 32)
);

CREATE INDEX IF NOT EXISTS idx_diag_created ON diag_reports (created_at);
CREATE INDEX IF NOT EXISTS idx_diag_ip ON diag_reports (ip_hash, created_at);
