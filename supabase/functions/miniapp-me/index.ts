// miniapp-me: что мини-аппу знать о человеке — есть ли Pro и показывать ли рекламу.
// Подпись Telegram (initData) проверяется так же, как в miniapp-alerts / miniapp-digest.
// Pro = user_profile.pro_until в будущем (то же поле, что ставит бот после оплаты).
// Настройки рекламы лежат в app_config, ключ miniapp_ads (JSON), чтобы включать,
// выключать и менять ID блоков без выкладки мини-аппа:
//   {"on":true,"task":"task-123","int":"int-456","gap_min":15,"per_day":3,"delay_sec":90}
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info, x-init-data",
};
const TG_PUBLIC_KEY = "e7bf03a2fa4602af4580703d88dda5bb59f32ed8b02a56c187fe7d34caed242d";
const MAX_AGE_SEC = 48 * 3600;

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const sbHeaders = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}`, "Content-Type": "application/json" };
const sb = (path: string, init: RequestInit = {}) =>
  fetch(`${SB_URL}/rest/v1/${path}`, { ...init, headers: { ...sbHeaders, ...(init.headers || {}) }, signal: AbortSignal.timeout(8000) });
const json = (body: unknown, status = 200) => Response.json(body, { status, headers: CORS });

let botId: string | null = null;
async function getBotId(): Promise<string | null> {
  if (botId) return botId;
  const r = await sb("app_config?key=eq.bot_id&select=value");
  const rows = r.ok ? await r.json() : [];
  botId = rows[0]?.value || null;
  return botId;
}

let pubKey: CryptoKey | null = null;
const hex = (h: string) => new Uint8Array(h.match(/../g)!.map((b) => parseInt(b, 16)));
const b64url = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4)), (c) => c.charCodeAt(0));

async function verifyInitData(initData: string, bot: string, key: CryptoKey, now = Date.now() / 1000) {
  const p = new URLSearchParams(initData);
  const sig = p.get("signature");
  if (!sig) return null;
  const pairs: string[] = [];
  for (const [k, v] of p) if (k !== "hash" && k !== "signature") pairs.push(`${k}=${v}`);
  pairs.sort();
  const data = new TextEncoder().encode(`${bot}:WebAppData\n${pairs.join("\n")}`);
  let ok = false;
  try { ok = await crypto.subtle.verify("Ed25519", key, b64url(sig), data); } catch { ok = false; }
  if (!ok) return null;
  const authDate = Number(p.get("auth_date") || 0);
  if (!authDate || now - authDate > MAX_AGE_SEC) return null;
  try { const u = JSON.parse(p.get("user") || "null"); return u?.id ? u : null; } catch { return null; }
}


const num = (v: unknown, d: number, lo: number, hi: number) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n))) : d;
};
let adsCache: { t: number; v: unknown } | null = null;
async function getAds() {
  if (adsCache && Date.now() - adsCache.t < 60_000) return adsCache.v;
  let v: unknown = null;
  try {
    const r = await sb("app_config?key=eq.miniapp_ads&select=value");
    const raw = r.ok ? (await r.json())[0]?.value : null;
    const c = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : null;
    if (c && c.on) {
      const task = /^task-\d+$/.test(String(c.task || "")) ? String(c.task) : "";
      const int = /^int-\d+$/.test(String(c.int || "")) ? String(c.int) : "";
      if (task || int) v = {
        task, int,
        gap_min: num(c.gap_min, 15, 3, 1440),
        per_day: num(c.per_day, 3, 0, 20),
        delay_sec: num(c.delay_sec, 90, 0, 3600),
      };
    }
  } catch { v = null; }
  adsCache = { t: Date.now(), v };
  return v;
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: CORS });
  if (req.method !== "GET") return json({ error: "method" }, 405);
  const initData = req.headers.get("x-init-data") || "";
  const bot = await getBotId().catch(() => null);
  if (!bot) return json({ error: "not_ready" }, 503);
  pubKey ??= await crypto.subtle.importKey("raw", hex(TG_PUBLIC_KEY), { name: "Ed25519" }, false, ["verify"]);
  const user = initData ? await verifyInitData(initData, bot, pubKey) : null;
  if (!user) return json({ error: "unauthorized" }, 401);
  const uid = Number(user.id);

  const r = await sb(`user_profile?user_id=eq.${uid}&select=pro_until`).catch(() => null);
  if (!r?.ok) return json({ error: "db" }, 502);
  const until = (await r.json())[0]?.pro_until;
  const proUntil = until ? Date.parse(until) : 0;
  const pro = proUntil > Date.now();
  // Pro рекламу не видит вообще: настройки рекламы ему даже не отдаём
  return json({ pro, pro_until: pro ? new Date(proUntil).toISOString() : null, ads: pro ? null : await getAds() });
});
