// Northstar Steady — live race runner for predicted.gg (Node 22+, stdlib only).
// MPPM(gamma=10) over two splits punishes split dispersion, not path volatility:
// the plan is controlled variance, minimal turnover, hard equity TP/SL per split,
// flat before the window closes. Every race order is tagged mf1.<commit8>.<n>.
// Secrets come from the environment only: CT_API_KEY, RACE_COMMIT8.
// Usage: node bot.mjs --config race.json [--dry-run] [--once]
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';

const args = process.argv.slice(2);
const cfgPath = args[args.indexOf('--config') + 1];
const DRY = args.includes('--dry-run');
const ONCE = args.includes('--once');
const cfg = JSON.parse(readFileSync(cfgPath, 'utf8'));
const BASE = process.env.PREDICTED_API_URL || 'https://api.predicted.gg';
const KEY = process.env.CT_API_KEY || '';
const COMMIT8 = process.env.RACE_COMMIT8 || '';
if (!DRY && (!KEY || !/^[0-9a-f]{8}$/.test(COMMIT8))) {
  console.error('need CT_API_KEY and RACE_COMMIT8 (8 hex of submitted commit)'); process.exit(2);
}
const statePath = cfg.state_path || 'runner-state.json';
const logPath = cfg.log_path || 'runner.log.jsonl';
let state = existsSync(statePath) ? JSON.parse(readFileSync(statePath, 'utf8'))
  : { n: 0, split_start_equity: null, stopped_split: null, fills_seen: 0 };
const save = () => writeFileSync(statePath, JSON.stringify(state, null, 2));
const log = (o) => { const line = JSON.stringify({ t: new Date().toISOString(), ...o }); console.log(line); appendFileSync(logPath, line + '\n'); };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method, headers: { 'content-type': 'application/json', authorization: `Bearer ${KEY}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  if (res.status === 429) { const w = Number(res.headers.get('retry-after') || 30); log({ ev: 'rate_limited', wait_s: w }); await sleep(w * 1000); return api(method, path, body); }
  return { status: res.status, json };
}

// External quotes (venue serves none). Crypto: Kraken public (same source the venue fills against).
async function krakenTrend() {
  const r = await fetch('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60');
  const j = await r.json();
  const rows = j.result.XXBTZUSD.slice(-8).map(x => Number(x[4])); // hourly closes
  const last = rows[rows.length - 1];
  const ma4 = rows.slice(-4).reduce((a, b) => a + b, 0) / 4;
  const mom1h = last / rows[rows.length - 2] - 1;
  const mom4h = last / rows[rows.length - 5] - 1;
  return { last, ma4, mom1h, mom4h, ok: last >= ma4 * 0.998 && mom1h > -0.004 };
}

async function account() { const { json } = await api('GET', '/v1/account'); return json; }
async function positions() { const { json } = await api('GET', '/v1/positions'); return json.positions || json.items || json || []; }

async function order(symbol, side, notionalUsd, priceHint, exactQty) {
  // qty-based (notional orders rejected more often under volume caps); clip capped.
  // Sells pass exactQty = held qty slice, so a stale price hint can never oversell.
  const qty = exactQty ?? notionalUsd / priceHint;
  const qtyStr = qty >= 1 ? qty.toFixed(4) : qty.toFixed(6);
  state.n += 1; save();
  const body = { client_order_id: `mf1.${COMMIT8 || 'dryrun00'}.${state.n}`, symbol,
    asset_class: cfg.asset_class, side, type: 'market', qty: qtyStr, time_in_force: 'gtc' };
  if (cfg.asset_class === 'stock') body.extended_hours = false;
  if (DRY) { log({ ev: 'dry_order', ...body, notional: notionalUsd }); return { status: 0, json: {} }; }
  let { status, json } = await api('POST', '/v1/orders', body);
  log({ ev: 'order', status, ...body, resp: JSON.stringify(json).slice(0, 300) });
  // volume_cap: retry same economic intent at half size with a fresh tag number.
  if (status >= 400 && JSON.stringify(json).includes('volume_cap') && notionalUsd > 400) {
    await sleep(5000); return order(symbol, side, notionalUsd / 2, priceHint, exactQty ? exactQty / 2 : undefined);
  }
  return { status, json };
}

function splitNow(now) { // returns active split object or null
  return cfg.splits.find(s => now >= Date.parse(s.trade_from) && now < Date.parse(s.flat_by)) || null;
}

async function tick() {
  const now = Date.now();
  const acct = DRY ? { equity: '100000' } : await account();
  const equity = Number(acct.equity);
  if (!Number.isFinite(equity) || equity <= 0) { log({ ev: 'bad_equity', raw: String(acct.equity).slice(0, 40) }); return; }
  const pos = DRY ? [] : await positions();
  const gross = pos.reduce((a, p) => a + Math.abs(Number(p.market_value ?? (Number(p.qty) * Number(p.mark_price || 0)))), 0);
  const split = splitNow(now);
  log({ ev: 'tick', equity, gross: Math.round(gross), split: split?.id ?? null, n: state.n });
  if (!split) { // outside trading window: ensure flat if past final flat_by
    if (now >= Date.parse(cfg.splits[cfg.splits.length - 1].flat_by) && gross > 50) await flatten(pos);
    return;
  }
  if (state.split_id !== split.id) { state.split_id = split.id; state.split_start_equity = equity; state.stopped = false; state.trimmed = false; save(); }
  const pnlBp = (equity / state.split_start_equity - 1) * 1e4;
  if (pnlBp <= cfg.sl_bp || pnlBp >= cfg.tp_bp) {
    if (gross > 50) { log({ ev: 'risk_exit', pnlBp }); await flatten(pos); }
    state.stopped = true; save(); return;
  }
  if (state.stopped) return;
  if (pnlBp >= cfg.tp_soft_bp && !state.trimmed && gross > equity * cfg.target_gross * 0.4) {
    state.trimmed = true; save(); await trim(pos, 0.66); return;
  }
  if (state.trimmed) return; // locked-in: hold the remainder, never re-buy into churn
  // entry / top-up toward target gross, in clips, trend-gated for crypto
  const target = equity * cfg.target_gross;
  if (gross < target * 0.85) {
    if (cfg.asset_class === 'crypto') {
      const tr = await krakenTrend().catch(e => ({ ok: false, err: String(e) }));
      log({ ev: 'trend', ...tr });
      // downtrend: cash beats median opponent; wait — but fills>=10 is a hard gate,
      // so inside the last 2h before flat_by enter anyway (small clips, SL still on).
      if (!tr.ok && Date.parse(split.flat_by) - now > 2 * 3600e3) return;
      if (!tr.ok) log({ ev: 'trend_fallback_entry', ms_to_flat: Date.parse(split.flat_by) - now });
    }
    for (const leg of cfg.legs) {
      const legTarget = target * leg.weight;
      const legPos = pos.find(p => p.symbol === leg.symbol);
      const legVal = legPos ? Math.abs(Number(legPos.market_value ?? 0)) : 0;
      let need = legTarget - legVal;
      while (need > 300) {
        const clip = Math.min(need, cfg.clip_usd);
        await order(leg.symbol, 'buy', clip, leg.price_hint);
        need -= clip; await sleep(4000);
        if (DRY) break;
      }
    }
  }
}

async function flatten(pos) {
  for (const p of pos) {
    const held = Number(p.qty);
    const val = Math.abs(Number(p.market_value ?? held * Number(p.mark_price || 0)));
    if (!(held > 0) || val < 30) continue;
    const chunks = Math.max(1, Math.ceil(val / cfg.clip_usd));
    let left = held;
    for (let i = 0; i < chunks && left > 0; i++) {
      const q = i === chunks - 1 ? left : held / chunks;
      await order(p.symbol, 'sell', val / chunks, Number(p.mark_price || 1), q);
      left -= q; await sleep(3000); if (DRY) break;
    }
  }
}
async function trim(pos, frac) {
  for (const p of pos) {
    const held = Number(p.qty);
    const val = Math.abs(Number(p.market_value ?? 0)) * frac;
    if (!(held > 0) || val < 100) continue;
    const chunks = Math.max(1, Math.ceil(val / cfg.clip_usd));
    for (let i = 0; i < chunks; i++) {
      await order(p.symbol, 'sell', val / chunks, Number(p.mark_price || 1), held * frac / chunks);
      await sleep(3000); if (DRY) break;
    }
  }
}

log({ ev: 'start', race: cfg.slug, dry: DRY, target_gross: cfg.target_gross });
do { try { await tick(); } catch (e) { log({ ev: 'error', err: String(e).slice(0, 300) }); } if (!ONCE) await sleep(cfg.poll_s * 1000); } while (!ONCE);
