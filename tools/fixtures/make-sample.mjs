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
// The day of the sample. The file in the repository is of a fixed day, so that the tests (which bring their own clock) do
// not change. The end-to-end run reads the real clock, so it writes its own copy: SAMPLE_NOW (milliseconds) dates the
// sample to the day that ended at least 22 hours before then, with one unhedged lot opened two hours before then, and
// SAMPLE_OUT says where to write it.
const NOW = process.env.SAMPLE_NOW ? Number(process.env.SAMPLE_NOW) : null;
if (NOW !== null && !Number.isFinite(NOW)) throw new Error('SAMPLE_NOW is not a time');
const DAY = NOW === null ? '2026-12-14' : new Date(NOW - 22 * 3_600_000).toISOString().slice(0, 10);
const LOT_AT = NOW === null ? `${DAY}T10:00:00Z` : new Date(NOW - 2 * 3_600_000).toISOString();
const SHA = '0123456789abcdef0123456789abcdef01234567';
const http = []; const box = []; const db = [];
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
  put(p(80), '/api/v1/unhedged-lots', [{ id: 1, opened_at: LOT_AT, session_date: `${DAY}T00:00:00Z`, traded_instrument_id: inst[0].id, traded_fill_correlation_id: 1, quoter_id: inst[0].symbol, cover_mode: 'REFERENCE', attempted_cover_instrument_id: inst[1].id, qty: 2, price: 512.5, reason_code: 3, reason_text: 'cover rejected', status: 'OPEN' }], 200, 6);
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
    ...(alias === 'aur' ? ['apex_last_price{inst="276"} 71.23', 'apex_md_tick_age_seconds{inst="276"} 71.23',
      // The relay of New York books, as the engine at AUR reports it: three summary lines and one line per relay-fed instrument.
      'apex_relay_src_lag_p99_ms 14', 'apex_relay_transport_lag_p99_ms 6', 'apex_relay_clock_locked 1', ...inst.slice(0, 5).map((x, i) => `apex_relay_src_lag_ms{inst="${x.id}"} ${9 + i}`)] : [])];
  put(p(94), '/metrics', `${engine.join('\n')}\n`, 200, 8);
  put(p(88), '/metrics', `sentinel_active_quoters ${rows.length}\nsentinel_pending_pushes 0\nactive_quoters ${rows.length}\n`, 200, 15);
  // ---- the routes that need the read-only login (iteration 4). Replay stands in for the login itself.
  // Every market or reference price planted here is PRICE (987.65): the tests look for it in every view and must not find it.
  const PRICE = 987.65;
  const T = `${DAY}T17:59:00Z`;
  const fut = inst.filter((x) => x.type === 'FUTURE');
  put(p(81), '/api/v1/trader/state', { enabled: true, groups: Object.fromEntries(['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'].map((g) => [g, { enabled: g !== 'ROLL', updated_by: 'op.one', updated_at: `${DAY}T07:25:00Z` }])) }, 200, 4);
  put(p(81), '/api/v1/blackout/seat-states', { server_time_utc: T, lock_lead_sec: 15, seat_states: ['MM', 'SP_SECTORS', 'CREDIT_FUTURES', 'ROLL', 'CRYPTO_CFE'].map((g, i) => ({ seat_group: g, enabled: g !== 'CREDIT_FUTURES', updated_by: 'op.two', seat: g, updated_at: `${DAY}T07:20:00Z`, rev: i + 1 })), seat_rev: 5, seat_boot: 'boot-1', locked: false }, 200, 5);
  const card = (x, i) => ({
    quoter_id: x.symbol, version_id: 100 + i, latest_version_id: i === 2 ? 101 + i : 100 + i, apex_running_version_id: 100 + i, latest_push_status: i === 2 ? 'PENDING' : 'ACKNOWLEDGED', trading_instrument_id: x.id,
    enabled: i % 4 !== 3, method: i % 3, quote_side: 0, quote_reference: 0, bid_distance: 2 + (i % 3), ask_distance: 2 + (i % 3), qty: 1 + (i % 3), bid_qty: 1 + (i % 3), ask_qty: 1 + (i % 3), sensitivity: 0.5,
    auto_center_enabled: i % 2 === 0, etf_instrument_id: inst[inst.length - 1].id, nav: PRICE, base_index: PRICE, roll_fv_price: PRICE, dvd: 1.5, interest_rate: 0.04, days_to_expiry: 5, multiplier: 50, tick_size: 0.25,
    risk_guards: { max_single_order: 5, max_outstanding: 20, diff_from_last: 3, max_position_long: 50, max_position_short: 50, guards_enabled: true },
    weighted: { lambda_nav: 0.5, lambda_es: 0.5, spx_base: PRICE, es_instrument_id: 0 },
    cover_order: { etf_spread_threshold_e2: 5, mid_type: 0, cover_mode: i % 2, etf_qty: 300, max_order_qty: 1000, max_slices: 4 },
    hunter: { hunter_armed: i % 3 === 0, buy_steps: 3, sell_steps: 3.5, stack: 4, sell_stack: 4, order_amount: 2, base_future: PRICE, nav: PRICE, etf_qty: 300 },
    ...(i === 1 ? { volbot: { active: true, size_per_iteration: 2, max_volume: 40, max_net_position: 10, session_max_volume: 200, manual_fv_set: true, manual_fv_price: PRICE } } : {}),
    bid_lines: [{ id: 'b1', enabled: true, side: 'BID', qty: 1, price: PRICE }],
    max_spread: { enabled: true, value: PRICE, ticks: PRICE },
  });
  const configs = fut.map(card);
  if (alias === 'aur') configs.push({ ...card({ symbol: 'CLF7', id: 276 }, 0), nav: 71.23, base_index: 71.23 });
  put(p(81), '/api/v1/quoters/configs', { configs, count: configs.length }, 200, 6);
  put(p(81), '/api/v1/instruments', [...inst.map((x) => ({ instrument_id: x.id, symbol: x.symbol, description: `sample ${x.symbol}`, instrument_type: x.type, instrument_role: x.type === 'ETF' ? 'COVER' : 'QUOTED', exchange: x.type === 'ETF' ? 'NYSE' : 'CME', colo_site: name, multiplier: 50, tick_size: 0.25, active: true, is_spread: false, reference_only: false, seat_group: x.seat, clearing_account: 'ACC-SAMPLE', expiry_date: '2026-12-18', base_index: PRICE })),
    ...(alias === 'aur' ? [{ instrument_id: 276, symbol: 'CLF7', instrument_type: 'FUTURE', exchange: 'NYMEX', active: true, reference_only: true, base_index: 71.23, tick_size: 0.01 }] : [])], 200, 12);
  put(p(81), '/api/v1/seat-groups', { version: 1797270000, groups: Object.fromEntries([...inst.map((x) => [String(x.id), x.seat]), ...(alias === 'aur' ? [['276', 'MM']] : [])]), symbols: Object.fromEntries([...inst.map((x) => [x.symbol, x.seat]), ...(alias === 'aur' ? [['CLF7', 'MM']] : [])]), shared: [], reference_dependencies: {}, trading_dependencies: {} }, 200, 6);
  put(p(81), '/api/v1/blackout/calendar?from=*&to=*', {
    seat_states: [], seat_rev: 5, seat_boot: 'boot-1', server_time_utc: T,
    settings: { master_enabled: true, lead_sec: 60, resume_sec: 120, relevance_threshold: 70, country_whitelist: ['US'], updated_by: 'op.two', updated_at: `${DAY}T06:00:00Z` },
    events: [{ event_id: 1, event_time_utc: `${DAY}T19:00:00Z`, country: 'US', ticker: 'SAMPLE1 Index', event_name: 'Sample Rate Decision', relevance: 98, survey_median: 4.5, actual: null, prior: 4.75, source: 'feed', enabled_override: null },
      { event_id: 2, event_time_utc: '2026-12-15T13:30:00Z', country: 'US', ticker: 'SAMPLE2 Index', event_name: 'Sample Jobless Claims', relevance: 80, survey_median: 215, actual: null, prior: 220, source: 'feed', enabled_override: false }],
    last_import: { finished_at: `${DAY}T07:30:20Z`, status: 'ok', changed: false, tz_sanity_ok: true, row_count: 900 },
  }, 200, 9);
  const check = (x, i) => ({ instrument_id: String(x.id), symbol: x.symbol, session_day: DAY, yesterday_day: '2026-12-11', overall: i === 1 ? 'FAIL' : 'PASS', failed: i === 1 ? ['dividends'] : [], tick_size: 0.25, checked_at: `${DAY}T07:31:00Z`, checked_by: 'pulse', blocked: i === 1, block_enforced: true, released: false, nav: { verdict: 'PASS', today: PRICE, yesterday: PRICE, nav_raw: PRICE } });
  put(p(81), '/api/v1/carry', fut.slice(0, 6).map((x, i) => ({ instrument_id: String(x.id), index: `IDX${i}`, etf: `ETF${i}`, base: PRICE, nav: PRICE, pure_nav: PRICE, nav_raw: PRICE, spx_base: PRICE, dvd: PRICE, ex_dvd: PRICE, cash: PRICE, int: PRICE, calc_int: PRICE, ma_int: PRICE, r: PRICE, pnl_eod: PRICE, etf_qty: 300, days_to_exp: 4, date: DAY, nav_date: DAY, base_date: i === 3 ? '2026-12-11' : DAY, date_mismatch: i === 3, updated_at: `${DAY}T07:30:10Z`, dte_settle_suspect: false, checks: check(x, i) })), 200, 8);
  put(p(81), '/api/v1/carry/checks', { enabled: true, announce: true, block_enforced: true, recorded: true, session_day: DAY, prev_session_day: '2026-12-11', checks: fut.slice(0, 6).map(check) }, 200, 7);
  put(p(81), '/api/v1/carry/daily', { enabled: true, recorded: true, session_day: DAY, kind: '', count: 6, rows: fut.slice(0, 6).map((x) => ({ site: name, session_day: DAY, instrument_id: String(x.id), kind: 'FIRST_PULL', symbol: x.symbol, base: PRICE, nav: PRICE, days_to_exp: 4, written_by: 'pulse', written_at: `${DAY}T07:30:12Z` })) }, 200, 7);
  put(p(81), '/api/v1/hunters/auto-state', { enabled: true, engine_run_id: 7, colo_site: name, study_date: '2026-12-11', rows: fut.slice(0, 5).map((x, i) => ({ quoter_id: x.symbol, colo_site: name, engine_run_id: 7, study_date: '2026-12-11', buy_source: i % 2 ? 'auto' : 'saved', sell_source: 'auto', buy_written: 3, sell_written: 3.5, t_opt_buy: PRICE, t_opt_sell: PRICE, pair_p: PRICE, entry_edge_avg: PRICE, sessions: 20, position_lots: i, band_lo: PRICE, band_hi: PRICE, flags: i === 4 ? ['few_sessions'] : [], version_id: 100 + i, written_at: `${DAY}T07:21:00Z`, rule: 't_opt' })) }, 200, 6);
  const pair = { definition: { pair_id: 'SAMPLE-Z6H7', index_ticker: 'SMPL', roll_instrument_id: fut[0].id, near_instrument_id: fut[1].id, far_instrument_id: fut[2].id, etf_instrument_id: inst[inst.length - 1].id, near_settlement: '2026-12-18', far_settlement: '2027-03-19', display_order: 1 }, version: 12, etf_per_future: 310.5, updated_by: 'op.three', updated_at: `${DAY}T08:00:00Z`, applied_version: 11, applied_by: 'op.three', applied_at: '2026-12-11T08:00:00Z', inputs: { base_index: PRICE, nav: PRICE, spot: PRICE, btic_near_mid: PRICE, btic_far_mid: PRICE, near_days: 4, far_days: 95 }, calculation: { carry_fv: PRICE, roll_days: 91, sheet: { fv: PRICE, nav_adj: PRICE } } };
  put(p(81), '/api/v1/roll/pairs', { pairs: seats.includes('ROLL') ? [pair] : [] }, 200, 6);
  put(p(81), '/api/v1/roll/checks', { session_day: DAY, enabled: true, block_enforced: false, etf_from_far: false, checks: seats.includes('ROLL') ? { 'SAMPLE-Z6H7': { pair_id: 'SAMPLE-Z6H7', roll_instrument_id: fut[0].id, symbol: fut[0].symbol, session_day: DAY, overall: 'PASS', failed: [], checked_at: `${DAY}T07:32:00Z`, blocked: false, released: false } } : {}, etf: {} }, 200, 6);
  put(p(81), '/api/v1/ma-int/state', { server_time: T, server_date_et: DAY, schema_ok: true, settings: { days: 5, days_set_date: DAY, window_min: 30 }, saved: Object.fromEntries(fut.slice(0, 4).map((x) => [String(x.id), { instrument_id: String(x.id), trade_date: '2026-12-11', ma_int: PRICE, valid_samples: 28 }])), saved_today: Object.fromEntries(fut.slice(0, 2).map((x) => [String(x.id), { instrument_id: String(x.id), trade_date: DAY, ma_int: PRICE, valid_samples: 29, saved_at: `${DAY}T16:00:00Z`, saved_by: 'job' }])), job: { enabled: true, fire_at_et: '15:45', save_before_close_min: 15, last_fired_date: DAY }, reporting_seats: { MM: T } }, 200, 6);
  put(p(81), '/api/v1/guards/stock', { stock_notional_single_order_cap: 250000, stock_notional_outstanding_cap: 2000000, nyse_diff_from_mid_pct: 1.5, nyse_max_single_order: 5000, updated_by: 'op.one', updated_at: '2026-12-01T09:00:00Z' }, 200, 3);
  // Meridian
  const ns = `${Date.parse(T)}000000`;
  const hstate = Object.fromEntries(fut.map((x, i) => [String(x.id), { instrument_id: String(x.id), ord_am: 2, stack_max: 4, sell_stack_max: 4, armed: i % 3 === 0, engine_armed: i % 3 === 0, base_future: PRICE, nav: PRICE, buy_profit_ticks: PRICE, sell_profit_ticks: PRICE, profit_valid: true, stack_used_buy: i % 2, stack_used_sell: 0, stack_avail_buy: 4 - (i % 2), stack_avail_sell: 4, uncovered_now: i === 3 ? 1 : 0, uncovered_total: i === 3 ? 2 : 0, misses: i === 6 ? 3 : 0, halted: i === 6, halt_reason: i === 6 ? 2 : 0, status_seq: 10 + i, engine_ts_ns: Number(ns) }]));
  if (alias === 'aur') hstate['276'] = { instrument_id: '276', armed: true, buy_profit_ticks: 71.23 };
  put(p(80), '/api/v1/hunter/state', { instruments: hstate }, 200, 2);
  put(p(80), '/api/v1/hunter/hedge-auto/state', { available: true, known: true, age_ms: 800, seq: 44, groups: { MM: true, SP_SECTORS: false, CREDIT_FUTURES: false, CRYPTO_CFE: false } }, 200, 2);
  put(p(80), '/api/v1/quoter/auto-center/state', { instruments: Object.fromEntries(fut.filter((_, i) => i % 2 === 0).map((x, i) => [x.symbol, { instrument_id: String(x.id), symbol: x.symbol, applied_ticks: i % 3, drift_ticks: PRICE, state: i === 2 ? 'saturated' : 'active', auto_on: true, quoting: true, saturated: i === 2, warn: false, frozen: false, sample_age_ms: 300, effective_cap_ticks: 4, timestamp_ns: Number(ns) }])) }, 200, 2);
  put(p(80), '/api/v1/volbot/state', { instruments: { [fut[1].symbol]: { instrument_id: String(fut[1].id), symbol: fut[1].symbol, state: 'monitoring', active: true, event_price: PRICE, net_position: 2, total_volume: 14, iterations: 3, timeout_count: 1, resting_side: 'BUY', resting_price: PRICE, resting_qty: 2, kill_switch: false, session_limit_reached: false, has_orphan: false, degraded_tape: false, last_abort_reason: 'timeout', participation_count: 3, session_volume: 14, timestamp_ns: Number(ns), applied: { manual_fv_price: PRICE } } } }, 200, 2);
  put(p(80), '/api/v1/roll-hunter/state', { instruments: seats.includes('ROLL') ? { [fut[0].symbol]: { instrument_id: String(fut[0].id), symbol: fut[0].symbol, state: 'armed', rates_valid: true, two_sided: true, stale: false, r_bid: PRICE, r_ask: PRICE, spot: PRICE, manual_rate: PRICE, buy_avail: 3, sell_avail: 4, buy_cap: 4, sell_cap: 4, applied_version: 11 } } : {} }, 200, 2);
  put(p(80), '/api/v1/roll-hedge/state', { as_of_ms: Date.parse(T), hold_ms: 900000, band_min: 0, band_max: 0.1, pairs: seats.includes('ROLL') ? [{ pair_id: 'SAMPLE-Z6H7', display_order: 1, roll_instrument_id: fut[0].id, etf_instrument_id: inst[inst.length - 1].id, etf_symbol: inst[inst.length - 1].symbol, etf_per_future: 310.5, roll_bid: PRICE, roll_ask: PRICE, roll_mid: PRICE, base: PRICE, roll_delta: PRICE, rd_state: 'live', state: 'live', age_ms: 500, flag: '', saved_version: 12 }] : [] }, 200, 5);
  put(p(80), '/api/v1/regulation/state', { enabled: true, available: true, reason: '', sample_age_ms: 400, dwell_seconds: 60, server_time: T, cards: fut.slice(0, 5).map((x, i) => ({ id: x.symbol, instrument_id: x.id, symbol: x.symbol, seat: x.seat, state: i === 4 ? 'alarming' : i === 3 ? 'armed' : 'compliant', enabled: true, in_session: true, compliant_now: i < 3, spd_state: i === 4 ? 'fail' : 'ok', amt_state: i === 3 ? 'fail' : 'ok', out_since_ns: 0, out_seconds: i === 4 ? 95 : i === 3 ? 20 : 0, bid: PRICE, ask: PRICE, bid_qty: 1, ask_qty: 1, resting_known: true, spread: PRICE, limits: { max_spread: 2, max_bid_distance: 3, max_ask_distance: 3, min_quantity: 1 }, blocked_reason: 0, blocked_reason_name: '' })), recent_events: [{ alert_type: 'regulation', event: 'REG_OUT', severity: 'WARNING', message: `spread ${PRICE} over limit`, card: { id: fut[4].symbol, symbol: fut[4].symbol, seat: fut[4].seat }, timestamp_ns: Number(ns) }] }, 200, 3);
  put(p(80), '/api/v1/guardian/sessions', { server_timestamp_ms: Date.parse(T), site: name, gate_freshness_ms: 15000, dead_man_timeout_ms: 60000, gate: { ok: true, reason: '', hb_age_ms: 900, enforced: true }, sessions: seats.map((g, i) => ({ guardian_id: `guardian-${g.toLowerCase()}`, state: g === 'ROLL' ? 'killed' : 'armed', seat: g, kill_only: false, controller_name: `seat-${i + 1}`, client_version: '2.4.0', session_id: `s-${i}`, last_heartbeat_ms: Date.parse(T) - 900, heartbeat_age_ms: g === 'ROLL' ? 400000 : 900, heartbeat_fresh: g !== 'ROLL', last_presence: g === 'ROLL' ? 'absent' : 'present', quote_stop_fired: g === 'ROLL', last_kill_request_ms: g === 'ROLL' ? Date.parse(T) - 300000 : 0, last_kill_reason: g === 'ROLL' ? 'dead-man: heartbeat lost' : '', rearm_allowed: true })) }, 200, 2);
  put(p(80), '/api/v1/positions/breakdown', inst.slice(0, 10).map((x, i) => ({ instrument_id: x.id, symbol: x.symbol, physical: { net_futures: i % 4, net_etf: 0, net_revcon: 0 }, books: { [x.seat]: { net_futures: i === 5 ? 0 : i % 4, net_etf: 0, net_revcon: 0 } }, drift: i === 5 })), 200, 8);
  put(p(80), '/api/v1/credit-line', { enabled: true, available: true, reason: '', writer: 'ledger@sample-ledger-host', age_seconds: 30, max_age_seconds: 900, result: { state: 'ok', reason: '', computed_at: T, firm: { long: 1200000, short: 800000, total: 2000000 }, limit_usd: 10000000, util_pct: 20, level: 'ok', groups: [{ name: 'futures', long: 1000000, short: 700000, total: 1700000, limit_usd: 8000000, util_pct: 21.25, level: 'ok', symbols: 12 }], file_business_date: DAY, file_stale: false, symbols: 14 } }, 200, 4);
  put(p(80), '/api/v1/position-check/latest', { enabled: true, available: true, reason: '', ok: false, age_seconds: 3600, max_age_seconds: 93600, run: { run_id: 31, pressed_at: `${DAY}T12:00:00Z`, pressed_by: 'op.ledger', business_date: '2026-12-11', expected_date: '2026-12-11', stale: false, result: 'BREAKS', failure_reason: '', accounts_used: ['ACC-SAMPLE-1'], abn_file_name: 'sample.csv' }, rows: [{ seq: 1, instrument: inst[2].symbol, instrument_type: 'FUTURE', account: 'ACC-SAMPLE-1', abn_net: 5, ours_net: 4, diff: 1, status: 'BREAK', explanation: 'late allocation' }], rows_total: 40, rows_not_match: 1 }, 200, 9);
  put(p(80), '/api/v1/forward?book=physical', { site: name, seat_group: 'physical', gate_mode: 'gateway', forwards: [{ instrument_id: inst[0].id, symbol: inst[0].symbol, forward_lots: 3, open_entries: 1, entries: [{ entry_id: 9, instrument_id: inst[0].id, symbol: inst[0].symbol, colo_site: name, seat_group: inst[0].seat, type: 'REVERSAL', strike: 4100, expiry: '2026-12-18', lots: 3, status: 'OPEN', booked_by: 'op.one', booked_at: `${DAY}T09:15:00Z` }] }] }, 200, 9);
  put(p(80), '/api/v1/deals/otc?session=current&book=physical', [{ booking_id: 77, instrument_id: fut[0].symbol, etf_price: 412.5, etf_qty: -300, futures_price: 4120.25, futures_qty: 1, strategy_tag: 'MANUAL', kind: 'BOOKING', booked_by: 'op.one', booked_at: `${DAY}T11:05:00Z`, nav: PRICE, base_future: PRICE, base_future_source: 'hunter_base_future', multiplier: 50, etf_realised_pnl: (PRICE - 412.5) * -300, fut_realised_pnl: (PRICE - 4120.25) * 1 * 50, engine_ack: 'acked', seat_group: fut[0].seat, session_date: DAY, voided: false, counts_in_pnl: true }], 200, 12);
  const msg = (n, type, severity, source, instrument, message, hh) => ({ id: `${String(base).padStart(8, '0')}-aaaa-4000-8000-${String(n).padStart(12, '0')}`, timestamp: `${DAY}T${hh}Z`, severity, source, type, ...(instrument ? { instrument } : {}), message });
  const messages = [
    msg(1, 'gateway_open', 'INFO', 'MERIDIAN', '', 'Gateway opened by op.one (seat MM)', '07:26:00'),
    msg(2, 'TRADER_GROUP_STATE_SET', 'INFO', 'SENTINEL', '', 'TRADER off for ROLL by op.three (seat ROLL)', '07:27:10'),
    msg(3, 'hunter_arm_request', 'INFO', 'MERIDIAN', fut[0].symbol, `Hunter armed on ${fut[0].symbol} at ${PRICE} (seat ${fut[0].seat})`, '08:02:00'),
    msg(4, 'unhedged_lot_opened', 'WARNING', 'APEX', inst[0].symbol, `Unhedged lot on ${inst[0].symbol}: cover rejected`, '10:00:00'),
    msg(5, 'GUARDIAN_KILL_DEADMAN', 'CRITICAL', 'MERIDIAN', '', 'Guardian dead-man fired for seat ROLL (seat ROLL)', '17:54:00'),
    ...(alias === 'aur' ? [msg(6, 'WARDEN_ROW_TRIP', 'WARNING', 'APEX', 'CLF7', 'Warden trip on CLF7 at 71.23', '12:00:00')] : []),
  ];
  put(p(80), '/api/v1/audit/messages?since=*&limit=500', { messages }, 200, 6);
  // ---- each seat's own book
  for (const g of seats) {
    const own = positions.filter((x) => x.seat_group === g && x.instrument_id !== 276).map((x) => ({ ...x, last_price: PRICE }));
    const sum = (k) => round(own.reduce((a, x) => a + x[k], 0));
    put(p(80), `/api/v1/pnl/summary?book=${g}`, { credit_utilisation: 0, positions: own, total_realised_pnl: sum('realised_pnl'), total_unrealised_pnl: sum('unrealised_pnl'), total_basis_pnl: 0, total_pnl: sum('total_pnl'), timestamp: `${DAY}T18:00:00Z`, seat_group: g }, 200, 4);
  }
  // ---- the two named database reads
  db.push({ site: alias, name: 'huntEvents', columns: ['hunt_ts_ns', 'instrument_id', 'quoter_id', 'seat_group', 'side', 'lots', 'etf_qty', 'received_at'], rows: [
    ...fut.slice(0, 3).map((x, i) => [`${Date.parse(`${DAY}T1${i}:10:00Z`)}000000`, String(x.id), x.symbol, x.seat, String(i % 2), String(1 + i), '300', `${DAY} 1${i}:10:00+00`]),
    ...(alias === 'aur' ? [[`${Date.parse(`${DAY}T13:00:00Z`)}000000`, '276', 'CLF7', 'MM', '0', '7123', '0', `${DAY} 13:00:00+00`]] : []),
  ] });
  db.push({ site: alias, name: 'configVersions', columns: ['version_id', 'quoter_id', 'created_at', 'user_id', 'change_comment', 'is_rollback', 'push_status'], rows: fut.slice(0, 4).map((x, i) => [String(100 + i), x.symbol, `${DAY} 0${7 + i}:40:00+00`, 'op.two', i === 3 ? 'rollback after bad push' : 'wider distance', i === 3 ? 't' : 'f', i === 2 ? 'PUSH_FAILED' : 'ACKNOWLEDGED']) });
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

const out = process.env.SAMPLE_OUT ?? join(ROOT, 'fixtures', 'live-sample.json');
writeFileSync(out, `${JSON.stringify({ version: 1, recordedAt: `${DAY}T18:00:00.000Z`, note: 'made up by tools/fixtures/make-sample.mjs; nothing here was read from the estate', login: true, http, box, db }, null, 1)}\n`);
console.log(`${out}: ${http.length} answers, ${box.length} box reads, ${db.length} database reads`);
