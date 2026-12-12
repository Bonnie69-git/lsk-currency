// go: переход по партнёрской кнопке бота или мини-аппа.
// GET /functions/v1/go?p=<партнёр>&s=<экран>&c=<bot|miniapp>&u=<user_id>
// 1) считает клик в public.events (event_type=partner_click, from_cur=партнёр,
//    to_cur=экран) — так клики видны в /stats, в том числе из бота;
// 2) отправляет человека (302) на ссылку партнёра.
// Ссылки задаёт владелец командой /partner в боте — они лежат в app_config
// (key=partner_links, JSON {"bybit": "https://..."}). Пока ссылки нет —
// обычный сайт сервиса из DEFAULTS. Произвольный URL сюда передать нельзя:
// только партнёр из списка, поэтому функцию не превратить в открытый редирект.
const DEFAULTS: Record<string, string> = {
  wise: "https://wise.com/",
  westernunion: "https://www.westernunion.com/",
  moneygram: "https://www.moneygram.com/",
  xoom: "https://www.xoom.com/",
  binance: "https://p2p.binance.com/",
  okx: "https://www.okx.com/p2p",
  bybit: "https://www.bybit.com/fiat/trade/otc",
  kraken: "https://www.kraken.com/",
  monobank: "https://www.monobank.ua/",
  privatbank: "https://privatbank.ua/",
  remitly: "https://www.remitly.com/",
  worldremit: "https://www.worldremit.com/",
  instarem: "https://www.instarem.com/",
  paypal: "https://www.paypal.com/",
  ofx: "https://www.ofx.com/",
  skrill: "https://www.skrill.com/",
  revolut: "https://www.revolut.com/",
  paysend: "https://paysend.com/",
  ria: "https://www.riamoneytransfer.com/",
  korona: "https://koronapay.com/",
};
const FALLBACK = "https://t.me/currency_lsk_bot";
const TAG = /^[a-z0-9_-]{1,24}$/;

const SB_URL = Deno.env.get("SUPABASE_URL")!;
const SB_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const H = { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` };

let cache = { t: 0, links: {} as Record<string, string> };
async function links(): Promise<Record<string, string>> {
  if (Date.now() - cache.t < 60_000) return cache.links;
  try {
    const r = await fetch(`${SB_URL}/rest/v1/app_config?key=eq.partner_links&select=value`, { headers: H });
    const rows = r.ok ? await r.json() : [];
    const v = rows?.[0]?.value ? JSON.parse(rows[0].value) : {};
    cache = { t: Date.now(), links: v && typeof v === "object" ? v : {} };
  } catch {
    cache.t = Date.now() - 50_000; // база не ответила — попробуем снова через 10 с
  }
  return cache.links;
}

// Не больше 20 засчитанных кликов в минуту с одного IP; переход работает всегда
const hits = new Map<string, { t: number; n: number }>();
function limited(ip: string): boolean {
  const now = Date.now();
  const h = hits.get(ip);
  if (!h || now - h.t > 60_000) {
    hits.set(ip, { t: now, n: 1 });
    if (hits.size > 5000) hits.clear();
    return false;
  }
  return ++h.n > 20;
}

Deno.serve(async (req) => {
  const q = new URL(req.url).searchParams;
  const p = (q.get("p") || "").toLowerCase();
  if (!TAG.test(p) || !(p in DEFAULTS)) return Response.redirect(FALLBACK, 302);
  const custom = (await links())[p];
  const dest = typeof custom === "string" && custom.startsWith("https://") ? custom : DEFAULTS[p];

  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "?";
  if (q.get("s") !== "check" && !limited(ip)) {
    const s = (q.get("s") || "").toLowerCase();
    const uid = Number(q.get("u"));
    const row = {
      user_id: Number.isSafeInteger(uid) && uid > 0 ? uid : 0,
      event_type: "partner_click",
      from_cur: p,
      to_cur: TAG.test(s) ? s : null,
      chat_type: q.get("c") === "miniapp" ? "miniapp" : "bot",
    };
    // Запись не задерживает переход дольше чем на 1,5 с
    await Promise.race([
      fetch(`${SB_URL}/rest/v1/events`, {
        method: "POST",
        headers: { ...H, "Content-Type": "application/json", Prefer: "return=minimal" },
        body: JSON.stringify(row),
      }).then((r) => { if (!r.ok) console.error("insert", r.status); }).catch(() => {}),
      new Promise((ok) => setTimeout(ok, 1500)),
    ]);
  }
  return new Response(null, { status: 302, headers: { Location: dest, "Cache-Control": "no-store" } });
});
