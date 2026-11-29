/* ══════════════════════════════════════════════════════════════
   Functions 内部工具（下划线开头，不会被当成路由）
   ──────────────────────────────────────────────────────────────
   统一 JSON 响应、错误体与跨域策略。

   跨域口径（2026-11-07 定：镜像域只读；11-15 单点放开；11-29 起按路径放开写入）
   · pages.dev 是本站主域，同源请求不涉及 CORS；
   · 镜像域 wow-blog.app.workbuddy.host 没有 Functions，页面仍然要能看榜，
     所以放行 **GET / HEAD**；
   · 写入（POST / PATCH）只对 WRITE_PATHS 里的路径放行 —— 镜像访客的榜单提交、
     头像昵称同步、壁纸下载收藏计数都要能写回主站，否则镜像流量全丢；
   · 其他来源、其他路径一律不发 CORS 头，浏览器自己会挡。
   ══════════════════════════════════════════════════════════════ */

const JSON_TYPE = "application/json; charset=utf-8";

/* 允许只读跨域的来源：镜像域。主域同源不需要出现在这里。 */
const READ_ORIGINS = ["https://wow-blog.app.workbuddy.host"];

/* 允许镜像域跨域写入的路径（2026-11-29）。故意写成白名单而不是「所有 POST」：
   新增写接口必须显式加进来，免得哪天多一个口子没人注意。
     · /api/scores/:game      榜单提交（POST）与头像 / 昵称同步（PATCH）
     · /api/wallpapers/stats  下载 / 收藏计数（POST） */
const WRITE_PATHS = [
  /^\/api\/scores\/[a-z0-9_-]+$/i,
  /^\/api\/wallpapers\/stats$/i
];
const WRITE_METHODS = ["POST", "PATCH"];

/* opts.write 仍然保留：调用方可以显式声明「这次要写」（如壁纸统计）。
   路径白名单是兜底 —— /api/scores/* 的响应分散在 ms.js / wf.js 的十几个分支里，
   逐处传 opts 只要漏一个分支就会缺 CORS 头，浏览器那边就是「写入成功但读不到」。 */
function writeAllowed(request, opts) {
  if (opts && opts.write) return true;
  try {
    const p = new URL(request.url).pathname;
    for (let i = 0; i < WRITE_PATHS.length; i++) if (WRITE_PATHS[i].test(p)) return true;
  } catch (e) { /* URL 解析失败就当不允许 */ }
  return false;
}

function baseHeaders() {
  return {
    "content-type": JSON_TYPE,
    /* 榜单数据随时在变，不允许任何中间层缓存。
       cache-control 管浏览器与共享缓存，cdn-cache-control 单独管 Cloudflare 边缘：
       只写前者时，若哪天有人给 /api/* 加了 Cache Rule，边缘仍会把空榜缓存下来，
       表现为「提交成功但榜单一直是旧的」。两枚都写，边缘与浏览器各管各的。 */
    "cache-control": "no-store",
    "cdn-cache-control": "no-store",
    "x-content-type-options": "nosniff"
  };
}

/* 默认只给白名单来源、且只给 GET/HEAD 加 CORS 头。
   opts.write = true 时额外放行 POST —— 仅壁纸统计接口（/api/wallpapers/stats）用：
   镜像域没有 Functions，页面上的「下载/收藏」要把计数写回主站，
   不让 POST 跨域的话镜像访客的这两个动作就白做了。
   榜单提交（/api/scores/*）不走 write，镜像仍然是只读。 */
export function corsHeaders(request, method, opts) {
  const headers = {};
  const origin = request.headers.get("Origin");
  if (!origin || READ_ORIGINS.indexOf(origin) === -1) return headers;
  const m = String(method || request.method || "GET").toUpperCase();
  const allowed = m === "GET" || m === "HEAD" ||
    (WRITE_METHODS.indexOf(m) !== -1 && writeAllowed(request, opts));
  if (!allowed) return headers;
  headers["access-control-allow-origin"] = origin;
  headers["vary"] = "Origin";
  return headers;
}

export function json(request, data, status, extraHeaders, opts) {
  const headers = baseHeaders();
  const cors = corsHeaders(request, null, opts);
  Object.keys(cors).forEach(function (k) { headers[k] = cors[k]; });
  if (extraHeaders) Object.keys(extraHeaders).forEach(function (k) { headers[k] = extraHeaders[k]; });
  return new Response(JSON.stringify(data), { status: status || 200, headers });
}

/* 统一的失败体：{ error, message }
   error 是给前端判分支的稳定码，message 是给人看的说明。 */
export function fail(request, status, error, message, extraHeaders, opts) {
  const body = { error: error };
  if (message) body.message = message;
  return json(request, body, status, extraHeaders, opts);
}

/* 预检：镜像域的读请求；WRITE_PATHS 上的 POST / PATCH 一并放行 */
export function preflight(request, opts) {
  const origin = request.headers.get("Origin");
  const allowed = !!origin && READ_ORIGINS.indexOf(origin) !== -1;
  const headers = {
    "cache-control": "no-store",
    "x-content-type-options": "nosniff"
  };
  if (allowed) {
    headers["access-control-allow-origin"] = origin;
    headers["access-control-allow-methods"] = writeAllowed(request, opts)
      ? "GET, HEAD, POST, PATCH"
      : "GET, HEAD";
    headers["access-control-allow-headers"] = "content-type";
    headers["access-control-max-age"] = "86400";
    headers["vary"] = "Origin";
  }
  return new Response(null, { status: allowed ? 204 : 403, headers });
}
