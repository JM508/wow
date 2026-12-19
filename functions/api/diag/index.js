/* ══════════════════════════════════════════════════════════════
   /api/diag —— 应用异常自动上报（Pages Functions + D1）
   ──────────────────────────────────────────────────────────────
   逻辑在 _lib/diag.js，这里只做入口转发。路径已在 static/_routes.json
   的 include（/api/*）里，无需再改路由配置。
   ══════════════════════════════════════════════════════════════ */

import { handleDiag } from "../../_lib/diag.js";

export async function onRequest(context) {
  return handleDiag(context);
}
