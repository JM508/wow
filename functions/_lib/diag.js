/* ══════════════════════════════════════════════════════════════
   应用异常自动上报 —— /api/diag（2026-12-19）
   ──────────────────────────────────────────────────────────────
   画质提升安卓应用在出现 ERROR / CRASH 时，把脱敏后的摘要 POST 过来，
   写入 D1 的 diag_reports 表。只收定位问题需要的字段，不收完整日志。

   对外契约
     POST /api/diag
       body: { app: "wow-upscale", ver: "2.3", vc: 45, level: "ERROR"|"CRASH",
               tag: "Infer", ts: "2026-12-19 17:40:00.123",
               msg: "……", model: "OPPO PLR110", os: "Android 14 (SDK 34)", cos: "ColorOS 15" }

   安全口径
     · 只认 app=wow-upscale，字段长度逐项截断，msg 上限 4000 字；
     · 每 IP 每小时 40 条上限，按 ip_hash 计数 —— IP 本身不入库，
       只存 sha256 前 8 字节的十六进制；
     · 只允许 POST，不提供读取接口，数据在 D1 控制台 / d1.mjs 查。
   ══════════════════════════════════════════════════════════════ */

import { fail, json } from "./http.js";

const APP = "wow-upscale";
const MAX_BODY = 8192;
const MAX_MSG = 4000;
const LEVELS = ["ERROR", "CRASH"];
const LIMIT_PER_HOUR = 40;

function clip(v, max) {
  const s = String(v == null ? "" : v).trim();
  return s.length > max ? s.slice(0, max) : s;
}

async function ipHash(request) {
  const ip = request.headers.get("cf-connecting-ip") ||
    (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "";
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode("diag|" + ip)
  );
  return Array.from(new Uint8Array(buf))
    .slice(0, 8)
    .map(function (b) { return b.toString(16).padStart(2, "0"); })
    .join("");
}

async function handlePost(context) {
  const { request, env } = context;
  const raw = await request.text();
  if (!raw || raw.length > MAX_BODY) {
    return fail(request, 400, "bad_body", "请求体为空或过大");
  }
  let body;
  try { body = JSON.parse(raw); } catch (e) {
    return fail(request, 400, "bad_json", "请求体不是合法 JSON");
  }
  const app = clip(body && body.app, 32);
  if (app !== APP) {
    return fail(request, 400, "invalid_app", "未知应用标识");
  }
  const level = clip(body.level, 8).toUpperCase();
  if (LEVELS.indexOf(level) === -1) {
    return fail(request, 400, "invalid_level", "level 只能是 ERROR 或 CRASH");
  }
  const msg = clip(body.msg, MAX_MSG);
  if (!msg) {
    return fail(request, 400, "empty_msg", "缺少异常摘要");
  }
  const ver = clip(body.ver, 16) || "?";
  const vc = Math.max(0, Math.floor(Number(body.vc) || 0));
  const tag = clip(body.tag, 48) || "-";
  const ts = clip(body.ts, 40);
  const model = clip(body.model, 96);
  const os = clip(body.os, 64);
  const cos = clip(body.cos, 32);

  const ip = await ipHash(request);
  const hourAgo = new Date(Date.now() - 3600000).toISOString();
  const cnt = await env.DB.prepare(
    "SELECT COUNT(*) AS n FROM diag_reports WHERE ip_hash = ?1 AND created_at > ?2"
  ).bind(ip, hourAgo).first();
  if (cnt && Number(cnt.n) >= LIMIT_PER_HOUR) {
    return fail(request, 429, "rate_limited", "上报过于频繁，请稍后再试");
  }

  await env.DB.prepare(
    "INSERT INTO diag_reports (created_at, ip_hash, app, ver, vc, level, tag, ts, msg, model, os, cos)" +
    " VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)"
  ).bind(
    new Date().toISOString(), ip, app, ver, vc, level, tag, ts, msg,
    model || null, os || null, cos || null
  ).run();

  return json(request, { ok: true }, 200);
}

export async function handleDiag(context) {
  const { request, env } = context;
  if (!env || !env.DB) {
    return fail(request, 503, "d1_unavailable", "D1 尚未绑定，本接口暂不可用");
  }
  const method = request.method.toUpperCase();
  if (method !== "POST") {
    return fail(request, 405, "method_not_allowed", "只支持 POST");
  }
  try {
    return await handlePost(context);
  } catch (e) {
    console.error("diag report error", e && e.stack ? e.stack : e);
    return fail(request, 500, "internal_error", "上报写入失败，请稍后重试");
  }
}
