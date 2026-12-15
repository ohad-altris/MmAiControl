#!/usr/bin/env node
// Writes fixtures/live-sample.json: a made-up estate in the real answer shapes, for the tests, the
// end-to-end run and `npm run serve -- --replay fixtures/live-sample.json`.
//
// Every number, symbol and id in it is invented here. Nothing is copied from a recording: a real
// recording holds the desk's positions and fills and stays under var/, which git ignores.
// The shapes were checked against a live recording on 2026-12-14 (MarketMaking 704fc7978).
//
// It also plants three things the Guard must remove before anything else sees them: a position, a
// quote and a metric line for a non-display instrument (id 276), each with a price that is easy to
// search for (71.23). The tests look for that price everywhere and must never find it.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
let seed = 20261214;
const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
const pick = (a) => a[Math.floor(rnd() * a.length)];
const round = (v, d = 2) => Number(v.toFixed(d));
const DAY = '2026-12-14';
const SHA = '0123456789abcdef0123456789abcdef01234567';
const http = []; const box = [];
const put = (port, path, body, status = 200, ms = 5) => { http.push({ url: `http://127.0.0.1:${port}${path}`, status, contentType: typeof body === 'string' ? 'text/plain' : 'application/json', body: status >= 200 && status < 300 ? (typeof body === 'string' ? body : JSON.stringify(body)) : '', ms }); };
const cmd = (alias, command, stdout, code = 0) => { box.push({ alias, command, code, stdout, ms: 300 }); };
const COMMANDS = { host: 'hostname; uptime', procs: "pgrep -a '^apex'", clock: 'cat /run/apex/clock_status.json', session: 'ls -1 /opt/trading/logs/sessions | tail -n 1' };

function site({ base, alias, host, name, seats, instruments, fills, dealerwebUp, builtAt, windows }) {
  const p = (offset) => base + offset;
  const inst = Array.from({ length: instruments }, (_, i) => ({ id: base - 46000 + i + 1, symbol: `SX${String(i + 1).padStart(2, '0')}Z6`, seat: seats[i % seats.length], type: i % 5 === 4 ? 'ETF' : 'FUTURE' }));
  // ---- health and build identity
  put(p(80), '/health', { aeron: 'ok', analytics: 'ok', db: 'ok', nats: 'ok', redis: 'ok', replay: 'ok' }, 200, 12);
  put(p(81), '/health', { checks: { aeron: 'ok', db: 'ok', meridian: 'ok', nats: 'ok', redis: 'ok' }, seats_independent: true, service: 'sentinel', status: 'ok' }, 200, 20);
  put(p(82), '/health', { last_dividend_poll_ok: true, service: 'pulse', session: 'connected', status: 'ok' }, 200, 6);
  put(p(83), '/health', { db: 'ok', mcp: 'ok', status: 'ok' }, 200, 18);
  put(p(90), '/health', { status: 'ok', db: 'ok', pms_grpc: 'ok' }, 200, 18);
  put(p(91), '/health', { checks: { gui_loss_deadman: { enabled: true, meridian_url: 'http://localhost:8080', disable_all_armed: true, grace_window_sec: 60, guardian_down_sent: 0, disable_all_sent: 0, seat_aware: true }, nats: 'ok', redis: 'ok', websocket_sessions: windows }, service: 'conduit', status: 'ok' }, 200, 7);
  for (const [off, service] of [[80, 'meridian'], [81, 'sentinel'], [82, 'pulse']]) put(p(off), '/api/v1/build-info', { build_time: builtAt, git_dirty: false, git_sha: SHA, service });
  // ---- gateway
  put(p(80), '/api/v1/gateway', { open: true }, 200, 2);
  for (const g of ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE']) put(p(80), `/api/v1/gateway/group/${g}`, { group: g, open: seats.includes(g) && g !== 'ROLL', site_disabled: false }, 200, 3);
  // ---- positions and P&L
  const positions = inst.map((x, i) => {
    const net = i % 3 === 0 ? 0 : Math.round((rnd() - 0.5) * 60);
    const realised = round((rnd() - 0.4) * 9000); const unrealised = net === 0 ? 0 : round((rnd() - 0.5) * 4000);
    return { instrument_id: x.id, instrument_type: x.type, net_futures: x.type === 'FUTURE' ? net : 0, net_etf: x.type === 'ETF' ? net * 100 : 0, net_revcon: 0, net_revcon_stock: 0, avg_entry_price: net === 0 ? 0 : round(100 + rnd() * 900), realised_pnl: realised, unrealised_pnl: unrealised, basis_pnl: 0, total_pnl: round(realised + unrealised), credit_utilisation: 0, last_price: round(100 + rnd() * 900), notional: round(Math.abs(net) * 50000), multiplier: 50, timestamp: `${DAY}T18:00:00Z`, trigger_fill_id: '00000000-0000-4000-8000-000000000000', seat_group: x.seat };
  });
  // Planted: a non-display instrument with a price. The Guard removes the row.
  if (alias === 'aur') positions.push({ instrument_id: 276, instrument_type: 'FUTURE', net_futures: 3, net_etf: 0, net_revcon: 0, net_revcon_stock: 0, avg_entry_price: 71.23, realised_pnl: 71.23, unrealised_pnl: 71.23, basis_pnl: 0, total_pnl: 142.46, last_price: 71.23, notional: 71230, multiplier: 1000, timestamp: `${DAY}T18:00:00Z`, seat_group: 'MM' });
  put(p(80), '/api/v1/positions?book=physical', positions, 200, 3);
  const tot = (k) => round(positions.filter((x) => x.instrument_id !== 276).reduce((a, x) => a + x[k], 0));
  put(p(80), '/api/v1/pnl/summary?book=physical', { credit_utilisation: 0, positions, total_realised_pnl: tot('realised_pnl'), total_unrealised_pnl: tot('unrealised_pnl'), total_basis_pnl: 0, total_pnl: tot('total_pnl'), timestamp: `${DAY}T18:00:00Z`, seat_group: 'physical' }, 200, 9);
  // ---- market quotes (prices are present in the answer; the model keeps none of them)
  const quotes = inst.map((x, i) => ({ instrument_id: x.id, symbol: x.symbol, asset_type: x.type, bid: round(500 + i), ask: round(500.5 + i), mid: round(500.25 + i), is_stale: i === 7, has_quote: true, seen_age_ms: 400, real_tick_age_ms: i === 7 ? 95000 : 600, has_position: true, net_etf: 0, net_futures: 0, mark: round(500.25 + i) }));
  if (alias === 'aur') quotes.push({ instrument_id: 300, symbol: 'CLF7', asset_type: 'FUTURE', bid: 71.23, ask: 71.23, mid: 71.23, is_stale: false, has_quote: true, seen_age_ms: 1, real_tick_age_ms: 1, has_position: false, net_etf: 0, net_futures: 0, mark: 71.23 });
  put(p(80), '/api/v1/market/quotes', { generated_at: `${DAY}T18:00:00Z`, quotes }, 200, 4);
  // ---- our orders
  const rows = inst.filter((_, i) => i % 4 !== 3).map((x, i) => ({ instrument_id: x.id, bid_price: round(400 + i), bid_qty: 1 + (i % 3), ask_price: i % 9 === 8 ? null : round(400.6 + i), ask_qty: i % 9 === 8 ? null : 1 + (i % 3), orders: i % 9 === 8 ? 1 : 2, age_ms: 300 + i }));
  put(p(80), '/api/v1/orders/working-top', { generated_at: `${DAY}T18:00:00Z`, feed_alive: true, snapshot_fresh: true, snapshot_age_ms: 120, rows }, 200, 2);
  put(p(80), '/api/v1/orders/outstanding-count', { by_instrument: Object.fromEntries(inst.slice(0, 6).map((x) => [x.symbol, 2])), count: rows.reduce((a, r) => a + r.orders, 0), snapshot_age_ms: 120, snapshot_fresh: true }, 200, 2);
  // ---- fills: the session so far, then one new fill, then nothing new
  const fill = (n) => { const x = pick(inst); const m = Math.floor(rnd() * 600); return { fill_id: `${String(base).padStart(8, '0')}-0000-4000-8000-${String(n).padStart(12, '0')}`, instrument_id: x.id, side: rnd() < 0.5 ? 'BUY' : 'SELL', qty: 1 + Math.floor(rnd() * 5), price: round(100 + rnd() * 900), timestamp: `${DAY}T${String(8 + Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}:${String(n % 60).padStart(2, '0')}.000000Z`, timestamp_ns: 0, strategy_tag: pick(['cover', 'hunter', 'quoter', 'roll_leg', 'volbot', 'manual']), venue: x.type === 'ETF' ? 'NYSE' : 'CME', session_date: DAY, ingest_seq: 1000 + n, seat_group: x.seat }; };
  const first = Array.from({ length: fills }, (_, i) => fill(i + 1));
  const cursor = 1000 + fills;
  put(p(80), '/api/v1/fills/today?since=0&book=physical', { session_date: DAY, cursor, snapshot: true, total: fills, fills: first, seat_book: 'physical' }, 200, 30);
  const late = { ...fill(fills + 1), timestamp: `${DAY}T18:00:30.000000Z` };
  put(p(80), `/api/v1/fills/today?since=${cursor}&book=physical`, { session_date: DAY, cursor: cursor + 1, snapshot: false, total: fills + 1, fills: [late], seat_book: 'physical' }, 200, 4);
  put(p(80), `/api/v1/fills/today?since=${cursor + 1}&book=physical`, { session_date: DAY, cursor: cursor + 1, snapshot: false, total: fills + 1, fills: [], seat_book: 'physical' }, 200, 4);
  // ---- slow reads
  put(p(80), '/api/v1/unhedged-lots', [{ id: 1, opened_at: `${DAY}T10:00:00Z`, session_date: `${DAY}T00:00:00Z`, traded_instrument_id: inst[0].id, traded_fill_correlation_id: 1, quoter_id: inst[0].symbol, cover_mode: 'REFERENCE', attempted_cover_instrument_id: inst[1].id, qty: 2, price: 512.5, reason_code: 3, reason_text: 'cover rejected', status: 'OPEN' }], 200, 6);
  put(p(80), '/api/v1/risk/last-prices', Object.fromEntries(inst.slice(0, 4).map((x, i) => [x.symbol, 500 + i])), 200, 3);
  put(p(80), '/api/v1/positions/allocations', [], 200, 3);
  if (dealerwebUp) put(p(82), '/health.dealerweb', { feature: 'dealerweb', health: { enabled: true, site: name, state: 'UP', md_logged_on: true, si_logged_on: true, since: `${DAY}T13:00:00Z` }, service: 'pulse' }, 200, 6);
  else put(p(82), '/health.dealerweb', '', 503, 6);
  put(p(82), '/api/v1/eco/status', { running: false, started_at: `${DAY}T07:30:00Z`, finished_at: `${DAY}T07:30:20Z`, outcome: 'unchanged', row_count: 900, changed: false, tz_sanity_ok: true }, 200, 12);
  // ---- metrics
  const bySeat = seats.map((s, i) => `conduit_ws_sessions_by_seat{seat="${s}"} ${i === 0 ? windows - (seats.length - 1) * 2 : 2}`).join('\n');
  put(p(91), '/metrics', `# HELP conduit_ws_sessions_active Active sessions\n# TYPE conduit_ws_sessions_active gauge\nconduit_ws_sessions_active ${windows}\n${bySeat}\nconduit_ws_sessions_by_panel{panel="trading"} ${windows}\nconduit_sessionwatchdog_enabled 1\nconduit_sessionwatchdog_fires_total{action="guardian_down",outcome="ok"} 0\n`, 200, 20);
  const engine = ['apex_gateway_open 1', 'apex_trader_enabled 1', 'apex_quoter_enabled 1', 'apex_order_submit_ready 1', 'apex_cover_halt_local_instruments 0', 'apex_tps_held_now 0',
    ...inst.map((x, i) => `apex_outstanding_qty{inst="${x.id}"} ${i % 4 === 3 ? 0 : 2}`), ...inst.map((x, i) => `apex_md_tick_age_seconds{inst="${x.id}"} ${i === 7 ? 95.2 : 0.2}`),
    ...(alias === 'aur' ? ['apex_last_price{inst="276"} 71.23', 'apex_md_tick_age_seconds{inst="276"} 71.23'] : [])];
  put(p(94), '/metrics', `${engine.join('\n')}\n`, 200, 8);
  put(p(88), '/metrics', `sentinel_active_quoters ${rows.length}\nsentinel_pending_pushes 0\nactive_quoters ${rows.length}\n`, 200, 15);
  // ---- the box itself
  cmd(alias, COMMANDS.host, `${host}\n 18:00:00 up 12 days,  3:10,  4 users,  load average: 1.10, 1.20, 1.25\n`);
  cmd(alias, COMMANDS.procs, '4101 apex\n4102 apex_md_distributor\n');
  cmd(alias, COMMANDS.clock, JSON.stringify({ locked: true, offset_ns: 12 }));
  cmd(alias, COMMANDS.session, '20261214_072000\n');
}

site({ base: 46100, alias: 'aur', host: 'sample-aur', name: 'AUR', seats: ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL'], instruments: 24, fills: 60, dealerwebUp: true, builtAt: '2026-12-14T07:17:19Z', windows: 12 });
site({ base: 46200, alias: 'ny51', host: 'sample-ny51', name: 'NY51', seats: ['MM', 'CRYPTO_CFE'], instruments: 8, fills: 9, dealerwebUp: false, builtAt: '2026-12-13T22:47:30Z', windows: 5 });
// The standby box: it answers over ssh, and no service runs on it.
cmd('ny5', COMMANDS.host, 'sample-ny5\n 18:00:00 up 4 days,  3:38,  1 user,  load average: 0.05, 0.02, 0.01\n');
cmd('ny5', COMMANDS.procs, '', 1);
cmd('ny5', COMMANDS.clock, JSON.stringify({ locked: true, offset_ns: 25 }));
cmd('ny5', COMMANDS.session, '20260904_050843\n');

const out = join(ROOT, 'fixtures', 'live-sample.json');
writeFileSync(out, `${JSON.stringify({ version: 1, recordedAt: `${DAY}T18:00:00.000Z`, note: 'made up by tools/fixtures/make-sample.mjs; nothing here was read from the estate', http, box }, null, 1)}\n`);
console.log(`${out}: ${http.length} answers, ${box.length} box reads`);
