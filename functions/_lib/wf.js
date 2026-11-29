/* ══════════════════════════════════════════════════════════════
   敲木鱼 · 点击次数榜（2026-11-21）
   ──────────────────────────────────────────────────────────────
   与扫雷榜同一条技术链路（Pages Functions + D1），差异只在排序口径：
     · 扫雷比「用时越短越好」，木鱼比「敲得越多越好」
     · 每个昵称只留一行（主键就是 nickname），新值比旧值大才更新点击数
     · 同一台设备换昵称时，把旧昵称那一行的点击数并到新昵称上再删旧行
       —— 这样个人中心改名后，榜上不会留一条旧名字的成绩

   接口
     GET  /api/scores/wf?limit=100[&nickname=xxx]
     POST /api/scores/wf { nickname, clicks, deviceId?, region?, avatar? }

   防刷：同一设备每天最多 240 次写入（前端累计到一定次数或间隔才上报，
   正常敲一天也到不了这个量；没有上限的话几十行 JS 就能把库写满）。
   ══════════════════════════════════════════════════════════════ */

import { json, fail } from "./http.js";
import { regionOf, provinceOnly } from "./region.js";

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 200;
const MAX_NICK = 24;
const MAX_REGION = 32;
const MAX_AVATAR = 40960;            // 与 schema CHECK 一致：静态图 2~6KB，动图最多 40KB
const MAX_BODY = 65536;              // 40KB 的头像 data URL + JSON 包装，留一倍余量
/* 头像只收这四种位图。SVG 能带脚本，即使在 <img> 里不执行也不该往库里塞。 */
const AVATAR_MIME = /^data:image\/(png|jpeg|webp|gif)[;,]/i;
const MAX_CLICKS = 10000000;         // 一千万次，够任何正常人敲十年
const DAY_MAX_BY_DEVICE = 240;
const GUEST_RE = /^访客 [0-9]{1,4}$/;

function todayStartISO() {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  return d.toISOString();
}

/* 昵称清洗：去掉控制字符与首尾空白，压掉连续空白 */
function cleanText(v) {
  if (v === null || v === undefined) return "";
  return String(v)
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function toInt(v, min, max) {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  if (n < min || n > max) return null;
  return n;
}

/* ═══════════ 读 ═══════════ */

async function list(env, url, request) {
  const q = url.searchParams;

  let limit = toInt(q.get("limit"), 1, MAX_LIMIT);
  if (q.has("limit") && limit === null) {
    return fail(request, 400, "invalid_limit", "limit 需为 1-" + MAX_LIMIT + " 的整数");
  }
  if (limit === null) limit = DEFAULT_LIMIT;

  const nickRaw = q.get("nickname");
  const nickname = nickRaw === null ? null : cleanText(nickRaw);
  if (nickname !== null && (nickname.length < 1 || nickname.length > MAX_NICK)) {
    return fail(request, 400, "invalid_nickname", "昵称长度需在 1-" + MAX_NICK + " 之间");
  }

  /* 查某人：只回一条，前端拿它渲染「我的名次」 */
  if (nickname !== null) {
    const row = await env.DB.prepare(
      "SELECT clicks, updated_at FROM wf_scores WHERE nickname = ?1"
    ).bind(nickname).first();
    return json(request, { game: "wf", nickname: nickname, row: row || null });
  }

  const res = await env.DB.prepare(
    "SELECT nickname, clicks, region, avatar, updated_at FROM wf_scores" +
    " ORDER BY clicks DESC, updated_at ASC LIMIT ?1"
  ).bind(limit).all();

  const rows = (res && res.results) || [];
  return json(request, { game: "wf", count: rows.length, rows: rows });
}

/* ═══════════ 写 ═══════════ */

async function readBody(request) {
  const raw = await request.text();
  if (raw.length > MAX_BODY) return { tooLarge: true };
  try {
    return { body: JSON.parse(raw) };
  } catch (e) {
    return { invalid: true };
  }
}

async function submit(request, env) {
  const parsed = await readBody(request);
  if (parsed.tooLarge) return fail(request, 413, "payload_too_large", "请求体超过 " + MAX_BODY + " 字节");
  if (parsed.invalid) return fail(request, 400, "invalid_json", "请求体不是合法 JSON");
  const body = parsed.body || {};

  const nickname = cleanText(body.nickname);
  if (nickname.length < 1 || nickname.length > MAX_NICK) {
    return fail(request, 400, "invalid_nickname", "昵称长度需在 1-" + MAX_NICK + " 之间");
  }

  const clicks = toInt(body.clicks, 1, MAX_CLICKS);
  if (clicks === null) {
    return fail(request, 400, "invalid_clicks", "clicks 需为 1-" + MAX_CLICKS + " 的整数");
  }

  const deviceId = cleanText(body.deviceId) || null;
  if (deviceId !== null && (deviceId.length < 8 || deviceId.length > 64)) {
    return fail(request, 400, "invalid_device", "deviceId 长度需在 8-64 之间");
  }
  if (GUEST_RE.test(nickname) && !deviceId) {
    return fail(request, 400, "missing_device_id", "访客成绩必须带 deviceId");
  }

  const clientRegion = cleanText(body.region) || null;
  if (clientRegion !== null && clientRegion.length > MAX_REGION) {
    return fail(request, 400, "invalid_region", "region 不能超过 " + MAX_REGION + " 字");
  }
  const region = regionOf(request) || provinceOnly(clientRegion);

  const avatar = typeof body.avatar === "string" ? body.avatar : null;
  if (avatar !== null && (avatar.length > MAX_AVATAR || !AVATAR_MIME.test(avatar))) {
    return fail(request, 400, "invalid_avatar", "头像需为 PNG / JPEG / WebP / GIF 的 data URL，且不超过 " + MAX_AVATAR + " 字节");
  }

  if (deviceId) {
    const c = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM wf_scores WHERE device_id = ?1 AND updated_at >= ?2"
    ).bind(deviceId, todayStartISO()).first();
    if (c && Number(c.n) >= DAY_MAX_BY_DEVICE) {
      return fail(request, 429, "daily_quota_exceeded", "这台设备今天的上报次数已用完");
    }
  }

  const now = new Date().toISOString();
  const cur = await env.DB.prepare(
    "SELECT clicks FROM wf_scores WHERE nickname = ?1"
  ).bind(nickname).first();

  let inserted = false;
  let row;
  if (!cur) {
    row = await env.DB.prepare(
      "INSERT INTO wf_scores (nickname, clicks, device_id, region, avatar, created_at, updated_at)" +
      " VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) RETURNING nickname, clicks, region, updated_at"
    ).bind(nickname, clicks, deviceId, region, avatar, now, now).first();
    inserted = true;
  } else if (clicks > Number(cur.clicks)) {
    row = await env.DB.prepare(
      "UPDATE wf_scores SET clicks = ?2, region = ?3, avatar = ?4, updated_at = ?5" +
      (deviceId ? ", device_id = ?6" : "") +
      " WHERE nickname = ?1 RETURNING nickname, clicks, region, updated_at"
    ).bind(...(deviceId
      ? [nickname, clicks, region, avatar, now, deviceId]
      : [nickname, clicks, region, avatar, now])).first();
    inserted = true;
  } else {
    /* 点击数没涨（同一进度重复上报）：只把头像 / 属地刷新一下，
       用户刚换头像时榜上那张脸要能立刻跟着换。 */
    const upd = await env.DB.prepare(
      "UPDATE wf_scores SET region = ?2, avatar = ?3, updated_at = ?4" +
      (deviceId ? ", device_id = ?5" : "") +
      " WHERE nickname = ?1"
    ).bind(...(deviceId
      ? [nickname, region, avatar, now, deviceId]
      : [nickname, region, avatar, now])).run();
    const changed = (upd && upd.meta && Number(upd.meta.changes)) || 0;
    /* 0 行说明这一行在 SELECT 与 UPDATE 之间没了（并发改名 / 手动清库）。
       不当作成功含糊过去，留给日志和下面的 inserted:false 说话。 */
    if (!changed) {
      console.error("wf refresh touched 0 rows", JSON.stringify({ nickname: nickname, hasDevice: !!deviceId }));
    }
    row = { nickname: nickname, clicks: Number(cur.clicks), region: region, updated_at: now };
  }

  /* 没拿到返回行 = 这次写入其实没落地。以前照样回 ok:true，前端会当成功。 */
  if (!row) {
    console.error("wf write returned no row", JSON.stringify({
      inserted: inserted, nickname: nickname, clicks: clicks, hasDevice: !!deviceId
    }));
    return fail(request, 500, "write_failed", "成绩没有写入，请稍后重试");
  }

  /* 改名联动：这台设备以前用别的昵称上榜时，把那些行的次数并到新昵称再删旧行。
     主键是 nickname，不合并的话「换个名字敲」会凭空多出第二条成绩。
     口径是「同设备即同一个人」——同一台设备上的两个账号会被并到一起，
     这是已知取舍（见 OPEN-DECISIONS），要改得先定归属规则。 */
  let merged = 0;
  if (deviceId) {
    const olds = await env.DB.prepare(
      "SELECT nickname, clicks, avatar FROM wf_scores WHERE device_id = ?1 AND nickname <> ?2"
    ).bind(deviceId, nickname).all();
    for (const o of (olds && olds.results) || []) {
      if (Number(o.clicks) > Number(row.clicks)) {
        row = await env.DB.prepare(
          "UPDATE wf_scores SET clicks = ?2, updated_at = ?3 WHERE nickname = ?1" +
          " RETURNING nickname, clicks, region, updated_at"
        ).bind(nickname, Number(o.clicks), now).first() || row;
      }
      await env.DB.prepare("DELETE FROM wf_scores WHERE nickname = ?1").bind(o.nickname).run();
      merged++;
    }
  }

  return json(request, {
    game: "wf", ok: true, inserted: inserted, merged: merged, row: row || null
  });
}

/* ═══════════ 入口 ═══════════ */

/* ═══════════ 改：排行榜上的头像 / 昵称（2026-11-28） ═══════════
   wf_scores 的主键就是昵称，所以改名不是一句 UPDATE 能完事的：
     1) 先按 device_id 找回属于这台设备的旧行（没有就不动，改了也不是你的）
     2) 新名字已经有人 → 点击数取两边最大值，再把旧行删掉（与提交时的合并口径一致）
        新名字没人用 → 直接把昵称改过去
     3) 只改头像时就是一条 UPDATE，更新行不动 updated_at（那是同分排序用的） */
async function profile(request, env) {
  const parsed = await readBody(request);
  if (parsed.tooLarge) return fail(request, 413, "payload_too_large", "请求体超过 " + MAX_BODY + " 字节");
  if (parsed.invalid) return fail(request, 400, "invalid_json", "请求体不是合法 JSON");
  const b = parsed.body || {};

  const deviceId = cleanText(b.deviceId);
  if (deviceId.length < 8 || deviceId.length > 64) {
    return fail(request, 400, "invalid_device", "deviceId 长度需在 8-64 之间");
  }
  const nickname = cleanText(b.nickname);
  if (nickname.length < 1 || nickname.length > MAX_NICK) {
    return fail(request, 400, "invalid_nickname", "昵称长度需在 1-" + MAX_NICK + " 之间");
  }

  let avatar;
  if (b.avatar !== undefined) {
    if (b.avatar === null || b.avatar === "") {
      avatar = "";
    } else {
      const a = String(b.avatar);
      if (a.length > MAX_AVATAR) return fail(request, 413, "avatar_too_large", "头像超过 " + MAX_AVATAR + " 字节");
      if (!AVATAR_MIME.test(a)) return fail(request, 400, "invalid_avatar", "头像需为 PNG / JPEG / WebP / GIF 图片");
      avatar = a;
    }
  }

  let newNick = null;
  if (b.newNickname !== undefined && b.newNickname !== null) {
    const n = cleanText(b.newNickname);
    if (n !== "" && n !== nickname) {
      if (n.length > MAX_NICK) return fail(request, 400, "invalid_nickname", "昵称长度需在 1-" + MAX_NICK + " 之间");
      newNick = n;
    }
  }

  if (avatar === undefined && !newNick) {
    return fail(request, 400, "nothing_to_update", "没有需要更新的字段");
  }

  const oldRow = await env.DB.prepare(
    "SELECT nickname, clicks FROM wf_scores WHERE nickname = ?1 AND device_id = ?2"
  ).bind(nickname, deviceId).first();
  if (!oldRow) {
    /* 榜上没有这台设备的行：改名/换脸都没有对象，回 200 免得前端当报错 */
    return json(request, { ok: true, game: "wf", changed: 0, reason: "no_row" });
  }

  if (!newNick) {
    const r = await env.DB.prepare(
      "UPDATE wf_scores SET avatar = ?1 WHERE nickname = ?2 AND device_id = ?3"
    ).bind(avatar, nickname, deviceId).run();
    return json(request, {
      ok: true, game: "wf", nickname: nickname,
      changed: (r && r.meta && Number(r.meta.changes)) || 0
    });
  }

  const clash = await env.DB.prepare(
    "SELECT nickname FROM wf_scores WHERE nickname = ?1"
  ).bind(newNick).first();

  if (clash) {
    const res = await env.DB.batch([
      env.DB.prepare(
        "UPDATE wf_scores SET clicks = MAX(clicks, ?1), avatar = COALESCE(?2, avatar) WHERE nickname = ?3"
      ).bind(oldRow.clicks, avatar === undefined ? null : avatar, newNick),
      env.DB.prepare(
        "DELETE FROM wf_scores WHERE nickname = ?1 AND device_id = ?2"
      ).bind(nickname, deviceId)
    ]);
    let changed = 0;
    for (const r of (res || [])) changed += (r && r.meta && Number(r.meta.changes)) || 0;
    return json(request, { ok: true, game: "wf", nickname: newNick, merged: true, changed: changed });
  }

  const r = await env.DB.prepare(
    "UPDATE wf_scores SET nickname = ?1, avatar = COALESCE(?2, avatar) WHERE nickname = ?3 AND device_id = ?4"
  ).bind(newNick, avatar === undefined ? null : avatar, nickname, deviceId).run();
  return json(request, {
    ok: true, game: "wf", nickname: newNick,
    changed: (r && r.meta && Number(r.meta.changes)) || 0
  });
}

export async function handleWf(context) {
  const { request, env } = context;

  if (!env || !env.DB) {
    return fail(request, 503, "d1_unavailable", "D1 尚未绑定，本接口暂不可用");
  }

  const method = request.method.toUpperCase();
  const url = new URL(request.url);

  try {
    if (method === "GET" || method === "HEAD") return await list(env, url, request);
    if (method === "POST") return await submit(request, env);
    if (method === "PATCH") return await profile(request, env);
    return fail(request, 405, "method_not_allowed", "只支持 GET / POST / PATCH");
  } catch (e) {
    console.error("wf api error", e && e.stack ? e.stack : e);
    return fail(request, 500, "internal_error", "数据处理失败，请稍后重试");
  }
}
