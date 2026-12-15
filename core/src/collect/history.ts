/**
 * The history behind the time scrubber: what a view said, kept as changes.
 *
 * A view of the live estate is made small (`compact`), compared with what it said the time before (`diff`),
 * and only the difference is kept. To see a moment again, the last whole copy before it is taken and the
 * changes up to it are applied (`apply`), then it is made a view again (`expand`).
 *
 * Nothing here reaches anything: these are functions over plain values. What they are given are the
 * views of `collect/live.ts`, which hold no market price and no secret, so the history holds none either.
 */

export type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
/** One change: the place and its new value, or the place alone for a key that is gone. */
export type Op = readonly [path: readonly (string | number)[], value: Json] | readonly [path: readonly (string | number)[]];

/** A reading that was on time when the copy was made. Its exact second is not kept: it changes at every read. */
const FRESH = '~';
/** Keys whose value no copy keeps, wherever they are: clocks and countdowns, which differ at every look and say nothing about the estate. They are kept as null. */
const NEVER = new Set(['now', 'retryInS']);

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStamp = (v: Record<string, unknown>): boolean => {
  const k = Object.keys(v);
  return k.length === 2 && Object.hasOwn(v, 'at') && Object.hasOwn(v, 'stale') && typeof v['stale'] === 'boolean' && (v['at'] === null || typeof v['at'] === 'number');
};
const isMark = (v: unknown): boolean => isObj(v) && Object.keys(v).length === 1 && v[FRESH] === 1;
/** The time of a reading that was on time, where it stands as a plain number beside a `stale` flag (a service's health): kept as this mark, for the same reason. */
const isTimeMark = (v: unknown): boolean => isObj(v) && Object.keys(v).length === 1 && v[FRESH] === 2;
/** Names a change may not go through (`isOps`). A view never has such a key of its own; one that had would be left out of the copy. */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * A view as it is kept: without the keys in `drop` (charts and lists that are read from their own tables when a
 * moment is shown again) and with every on-time stamp replaced by a mark. A value JSON cannot hold becomes null.
 */
export function compact(view: unknown, drop: ReadonlySet<string> = new Set()): Json {
  const walk = (v: unknown, depth: number): Json => {
    if (v === null || typeof v === 'boolean' || typeof v === 'string') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : null;
    if (depth > 24) return null;
    if (Array.isArray(v)) return v.map((x) => walk(x, depth + 1));
    if (isObj(v)) {
      if (isStamp(v)) return v['stale'] === false && v['at'] !== null ? { [FRESH]: 1 } : { at: v['at'] as number | null, stale: true };
      const out: { [k: string]: Json } = {};
      const onTime = v['stale'] === false && typeof v['at'] === 'number';
      for (const k of Object.keys(v)) {
        if (drop.has(k) || k === FRESH || FORBIDDEN.has(k) || v[k] === undefined) continue;
        out[k] = NEVER.has(k) ? null : k === 'at' && onTime ? { [FRESH]: 2 } : walk(v[k], depth + 1);
      }
      return out;
    }
    return null;
  };
  return walk(view, 0);
}

function same(a: Json, b: Json): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  return JSON.stringify(a) === JSON.stringify(b);
}

/** The changes that turn `a` into `b`. Lists of the same length are compared place by place; another length replaces the list. */
export function diff(a: Json, b: Json): Op[] {
  const ops: Op[] = [];
  const walk = (x: Json, y: Json, path: (string | number)[]): void => {
    if (x === y) return;
    if (Array.isArray(x) && Array.isArray(y) && x.length === y.length) {
      for (let i = 0; i < x.length; i++) walk(x[i] as Json, y[i] as Json, [...path, i]);
      return;
    }
    if (isObj(x) && isObj(y) && !Array.isArray(x) && !Array.isArray(y)) {
      for (const k of Object.keys(y)) {
        if (!Object.hasOwn(x, k)) ops.push([[...path, k], y[k] as Json]);
        else walk(x[k] as Json, y[k] as Json, [...path, k]);
      }
      for (const k of Object.keys(x)) if (!Object.hasOwn(y, k)) ops.push([[...path, k]]);
      return;
    }
    if (!same(x, y)) ops.push([path, y]);
  };
  walk(a, b, []);
  return ops;
}

/** Whether a value read back from the database has the shape of a list of changes. */
export function isOps(v: unknown): v is Op[] {
  return Array.isArray(v) && v.every((op) => Array.isArray(op) && (op.length === 1 || op.length === 2) && Array.isArray(op[0])
    && (op[0] as unknown[]).every((k) => (typeof k === 'string' && !FORBIDDEN.has(k)) || (typeof k === 'number' && Number.isInteger(k) && k >= 0)));
}

/** `base` after the changes. `base` itself is not touched. A change that does not fit the value it meets throws. */
export function apply(base: Json, ops: readonly Op[]): Json {
  return applyTo(structuredClone(base), ops);
}

/**
 * The same, on a value the caller owns: `root` is changed in place and must not be used when this throws.
 * Rebuilding a moment applies hundreds of rows to one copy; copying the whole view for each would cost the
 * Core's one thread a tenth of a second a view.
 */
export function applyTo(base: Json, ops: readonly Op[]): Json {
  let root: Json = base;
  for (const op of ops) {
    const path = op[0];
    if (path.length === 0) { if (op.length === 2) root = structuredClone(op[1]); continue; }
    let at: Json = root;
    for (let i = 0; i < path.length - 1; i++) {
      const k = path[i] as string | number;
      const next: Json | undefined = Array.isArray(at) && typeof k === 'number' ? at[k] : isObj(at) && typeof k === 'string' && Object.hasOwn(at, k) ? (at)[k] : undefined;
      if (next === undefined || next === null || typeof next !== 'object') throw new Error('a change does not fit the copy it is applied to');
      at = next;
    }
    const last = path[path.length - 1] as string | number;
    if (Array.isArray(at) && typeof last === 'number' && last < at.length && op.length === 2) at[last] = structuredClone(op[1]);
    else if (isObj(at) && typeof last === 'string' && !FORBIDDEN.has(last)) {
      if (op.length === 2) (at)[last] = structuredClone(op[1]);
      else delete (at)[last];
    } else throw new Error('a change does not fit the copy it is applied to');
  }
  return root;
}

/**
 * A kept copy as a view again. `beat` is the last time the application looked before the moment asked for.
 * A reading that was on time then is given that time. When the application was not running at that moment
 * (`covered` false), nothing was on time: every reading is marked old, with the time of the last look before.
 */
export function expand(kept: Json, beat: number, covered: boolean): Json {
  const walk = (v: Json): Json => {
    if (v === null || typeof v !== 'object') return v;
    if (Array.isArray(v)) return v.map(walk);
    if (isMark(v)) return { at: beat, stale: !covered };
    if (isTimeMark(v)) return beat;
    const out: { [k: string]: Json } = {};
    for (const k of Object.keys(v)) out[k] = walk(v[k] as Json);
    if (!covered && isTimeMark(v['at']) && out['stale'] === false) out['stale'] = true;
    return out;
  };
  return walk(kept);
}
