import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ScrubError, lineIsNonDisplay, scrubBody, scrubJson, scrubText } from '../src/guard/redact.js';

const ids = new Set([276, 277]);
const j = (v: unknown): unknown => scrubJson(v, ids).value;

test('text: lines naming a listed id or crude are dropped', () => {
  const drop = [
    '[WARDEN][TRIP] FLEET src=276 level=H1 px=71.25', 'tick inst=277 bid=70.1', 'x hedge_inst=276 y', 'apex_md_tick_age_seconds{inst="276"} 0.2',
    'instrument_id=277 last=70', 'id=276 px=1', 'source="276"', 'last CLF7 71.20', 'MCLG7 traded', 'sym=QMH7', 'BZJ27 70.5', 'instrument = 276',
    'inst: 276 px=71.2', 'inst 276 px=71.2', '"inst":276,"px":71.2', 'instrument 276 bid 71.2', 'x{iid="276"} 71.2', 'x{instrumentId="276"} 71.2',
    'x{INST="276"} 71.2', "x{inst='276'} 71.2", 'x{inst="+276"} 71.2', 'x{instrument_ids="276"}', 'x{inst_no="276"}', 'inst==276', 'inst=[276]',
    'inst=(276)', 'x{sec_id="276"} 1', 'clz6 71.2', 'CLZ2026 71.2', 'CL=F 71', 'CLZ6C7000 1.2', 'WTI settles at 71', 'crude feed stale', '"instrument_id": 276,',
  ];
  for (const l of drop) assert.equal(lineIsNonDisplay(l, ids), true, l);
});

test('text: ordinary lines are kept', () => {
  const keep = [
    '[WARDEN][TRIP] FLEET src=1 level=H1', 'tick inst=2760 bid=1', 'inst=27 x', 'paid=276', 'grid=276', 'ESZ6 6912.25', 'CLOSE 12', 'XCLF7Y', 'CLF', 'uuid=276abc',
    'apex_md_tick_age_seconds{inst="158"} 0.2', 'rows=276', 'order_id=277 filled ESZ6', 'quoter_id=276 state=on', 'conduit_sessions{seat_id="276"} 1',
    'group_id = 277', 'instance=276', 'install=276', 'pid=276', 'total 276', 'crudely put', 'offset_ns 276',
  ];
  for (const l of keep) assert.equal(lineIsNonDisplay(l, ids), false, l);
  const r = scrubText(['a', 'tick inst=276 px=1', 'b'].join('\r\n'), ids);
  assert.deepEqual(r, { value: 'a\nb', dropped: 1 });
  assert.equal(lineIsNonDisplay('inst=276 px=1', new Set()), false);
  assert.equal(lineIsNonDisplay('CLF7 71', new Set()), true);
});

test('json: rows that name crude are removed from their list', () => {
  assert.deepEqual(j({ quotes: [{ instrument_id: 158, bid: 1 }, { instrument_id: 276, bid: 71 }, { instrument_id: '277', bid: 70 }, { symbol: 'CLF7', last: 70 }] }),
    { quotes: [{ instrument_id: 158, bid: 1 }] });
  for (const key of ['InstrumentID', 'instrumentID', 'INSTRUMENT_ID', 'instId', 'iid', 'sec_id', 'security_id', 'leg_instrument_id', 'contract_id', 'underlying_id', 'src', 'source']) {
    assert.deepEqual(j([{ [key]: 276, bid: 71.2 }, { [key]: 158, bid: 1 }]), [{ [key]: 158, bid: 1 }], key);
  }
  for (const id of ['276', ' 276', '+276', '276.0', '0276', 276.0]) assert.deepEqual(j([{ instrument_id: id, bid: 71.2 }]), [], String(id));
  assert.deepEqual(j([{ id: 276, symbol: 'X', tick_size: 0.01 }, { id: 158, symbol: 'ESZ6' }]), [{ id: 158, symbol: 'ESZ6' }]);
  assert.deepEqual(j([{ root: 'CL', last: 1 }, { sym: 'clz6', bid: 2 }, { name: 'WTI front', px: 3 }]), []);
});

test('json: an id-keyed entry is removed whatever its value', () => {
  assert.deepEqual(j({ byId: { '158': { bid: 1 }, '276': { bid: 71 } } }), { byId: { '158': { bid: 1 } } });
  assert.deepEqual(j({ prices: { '158': 1, '276': 71.2 } }), { prices: { '158': 1 } });
  assert.deepEqual(j({ CLF7: { last: 1 }, ESZ6: { last: 2 } }), { ESZ6: { last: 2 } });
});

test('json: a price never outlives its label', () => {
  assert.deepEqual(j([{ instrument: { instrument_id: 276 }, bid: 71.2 }, { instrument: { instrument_id: 158 }, bid: 1 }]), [{ instrument: { instrument_id: 158 }, bid: 1 }]);
  assert.deepEqual(j([{ sym: 'CLZ6', bid: 71.2 }]), []);
  assert.deepEqual(j([['CLZ6', 71.2], ['ESZ6', 5000]]), [['ESZ6', 5000]]);
  assert.equal(j({ symbols: ['ESZ6', 'CLZ6'], bids: [5000, 71.2] }), null);
  assert.equal(j({ instrument_id: [158, 276], bid: [1, 71.2] }), null);
  assert.equal(j({ status: 'ok', last: { instrument_id: 276, px: 71.2 } }), null);
  assert.deepEqual(j([{ msg: 'rolled out of CLZ6', n: 1 }, { msg: 'fine', n: 2 }]), [{ msg: 'fine', n: 2 }]);
});

test('json: ordinary data is untouched and the input is never changed', () => {
  const plain = { fills: [{ id: 276, qty: 2, instrument_id: 158 }], total: 276, count: 277, seats: ['MM', 'ROLL'], ok: true, nil: null, levels: [[276, 71.2], [158, 1]] };
  const copy = structuredClone(plain);
  assert.deepEqual(scrubJson(plain, ids), { value: copy, dropped: 0 });
  assert.deepEqual(plain, copy);
  const root = { instrument_id: 276, bids: [[71.2, 3]] };
  assert.deepEqual(scrubJson(root, ids), { value: null, dropped: 1 });
  assert.deepEqual(root, { instrument_id: 276, bids: [[71.2, 3]] });
  const proto = scrubJson(JSON.parse('{"__proto__":{"bid":5},"a":1}'), ids).value as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.equal((proto as { bid?: number }).bid, undefined);
});

test('json: too deep to check is an error, not a pass', () => {
  const deep = JSON.parse(`${'['.repeat(200)}{"instrument_id":276,"bid":71.2}${']'.repeat(200)}`) as unknown;
  assert.throws(() => scrubJson(deep, ids), ScrubError);
});

test('body: a JSON route fails closed; a text route reads JSON when it is JSON', () => {
  const leak = '[{"instrument_id":158,"bid":1},{"instrument_id":276,"bid":71.2}]';
  assert.deepEqual(scrubBody(leak, 'json', ids).json, [{ instrument_id: 158, bid: 1 }]);
  assert.deepEqual(scrubBody(`﻿${leak}`, 'json', ids).json, [{ instrument_id: 158, bid: 1 }]);
  assert.deepEqual(scrubBody(`  \n${leak}\n`, 'text', ids).json, [{ instrument_id: 158, bid: 1 }]);
  for (const bad of [`${leak}\n}`, leak.slice(0, -9), '{"instrument_id":158}\n{"instrument_id":276,"bid":71.2}\n', '[{"instrument_id":276,"bid":71.2,"ask":NaN}]', 'ok', '']) {
    assert.throws(() => scrubBody(bad, 'json', ids), ScrubError, bad);
  }
  for (const bad of [`${leak}\n}`, leak.slice(0, -9), '{"instrument_id":158}\n{"instrument_id":276,"bid":71.2}\n', '{\n"locked":true,\n"inst":276,"px":71.2}x']) {
    const r = scrubBody(bad, 'text', ids);
    assert.ok(!r.text.includes('71.2'), `leaked through text: ${bad}`);
    assert.ok(r.dropped >= 1);
  }
  assert.deepEqual(scrubBody('ok', 'text', ids), { text: 'ok', json: undefined, isJson: false, dropped: 0 });
});

test('audit: the JSON scrub knows the keys and shapes the text scrub knows, and a bare root under a symbol-like key', () => {
  const gone = (v: unknown): void => { const r = scrubJson([v, { symbol: 'SX5', last: 1 }], ids); assert.deepEqual(r.value, [{ symbol: 'SX5', last: 1 }], JSON.stringify(v)); assert.equal(r.dropped, 1); };
  gone({ instr: 276, px: 71.2 });
  gone({ instrument_no: 276, px: 71.2 });
  gone({ instrument: { id: 276 }, bid: 71.2 });
  gone({ instrument: 'CL', last: 71.2 });
  gone({ symbol: 'CL.F27', last: 71.2 });
  gone({ symbol: 'NYMEX:CL', last: 71.2 });
  for (const line of ['symbol=CL last=71.2', 'x{symbol="CL"} 71.2', 'root: MCL 70']) assert.equal(lineIsNonDisplay(line, ids), true, line);
  // Ordinary rows and lines stay.
  assert.equal(scrubJson([{ instrument: { id: 275 }, bid: 1 }, { symbol: 'CLX', last: 2 }, { instrument: 'SPCL', last: 3 }], ids).dropped, 0);
  for (const line of ['symbol=CLX last=1', 'symbol=SX5 last=2', 'class=CL 3']) assert.equal(lineIsNonDisplay(line, ids), false, line);
});
