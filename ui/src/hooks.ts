import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, getReplay, onReplay, type ChatItem, type ChatSummary } from './api';

/** How long a value read for another moment may stay on the page while the answer for the moment now shown is awaited. */
const HOLD_MS = 1200;
/** A change of moment is asked for after this pause, so that a drag of the scrubber is one question and not fifty. */
const SETTLE_MS = 150;

/**
 * Calls `load` now and every `ms` while the page is visible. Returns the latest value and a reload.
 * `key` names what is being loaded: when it changes, the old value is dropped and the load runs at once.
 * `follows` says the load depends on the moment the scrubber shows (every estate view does); a load that is
 * always about now (accounts, the top bar) passes false and is not asked again when the moment moves.
 */
export function usePoll<T>(load: () => Promise<T>, ms: number, enabled = true, key = '', follows = true): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fn = useRef(load);
  fn.current = load;
  // The moment the scrubber shows is part of what is asked: an answer for another moment is dropped like one for another key.
  const moment = useReplay();
  const replay = follows ? moment : null;
  const full = `${key}@${replay ?? 'now'}`;
  const current = useRef(full);
  current.current = full;
  const shown = useRef(key);
  /** The key and the moment the value on the page was read for. */
  const loaded = useRef<string | null>(null);
  /** Since when the value on the page is for another moment than the one shown; null while they agree. */
  const apart = useRef<number | null>(null);
  const hold = useRef<ReturnType<typeof setTimeout> | null>(null);
  const run = useCallback(() => {
    const asked = current.current;
    // An answer for an earlier key is dropped: it would show one site's numbers under another's name.
    fn.current().then((d) => { if (asked === current.current) { loaded.current = asked; apart.current = null; setData(d); setError(null); } }, (e: unknown) => {
      if (asked !== current.current) return;
      // What is on the page was read for another moment: it must not stay under the name of this one.
      if (loaded.current !== asked) { loaded.current = null; setData(null); }
      setError(e instanceof Error ? e.message : 'failed');
    });
  }, []);
  useEffect(() => {
    // A load that is switched off shows nothing: switched on again, it must not begin with what it showed before.
    if (!enabled) { loaded.current = null; apart.current = null; setData(null); setError(null); return; }
    // Another key is another thing: the old value goes. Another moment of the same thing keeps the value for a
    // moment, so that dragging the scrubber does not blank the page, and no longer: a value must not sit under
    // the name of a moment it was not read for.
    let wait: ReturnType<typeof setTimeout> | null = null;
    if (shown.current !== key) { shown.current = key; loaded.current = null; apart.current = null; setData(null); run(); }
    else if (loaded.current !== null && loaded.current !== current.current) {
      apart.current ??= Date.now();
      const check = (): void => {
        hold.current = null;
        if (apart.current === null || loaded.current === current.current) return;
        const left = HOLD_MS - (Date.now() - apart.current);
        if (left <= 0) { loaded.current = null; apart.current = null; setData(null); } else hold.current = setTimeout(check, left);
      };
      hold.current ??= setTimeout(check, HOLD_MS);
      wait = setTimeout(run, SETTLE_MS);
    } else run();
    const t = setInterval(() => { if (!document.hidden) run(); }, ms);
    const vis = (): void => { if (!document.hidden) run(); };
    document.addEventListener('visibilitychange', vis);
    return () => { if (wait) clearTimeout(wait); clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [enabled, ms, run, key, replay]);
  useEffect(() => () => { if (hold.current) clearTimeout(hold.current); }, []);
  return { data, error, reload: run };
}

/** The moment the scrubber shows, or null for now. */
export function useReplay(): number | null {
  const [at, setAt] = useState(getReplay());
  useEffect(() => onReplay(() => { setAt(getReplay()); }), []);
  return at;
}

/** The time on the wall, whatever the scrubber shows: for clocks, accounts and chats, which are always about now. */
export function useRealNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => { setNow(Date.now()); }, ms); return () => { clearInterval(t); }; }, [ms]);
  return now;
}

/** The time ages are counted from on an estate page: now, or the moment the scrubber shows, so that "read 3 s ago" is true of that moment. */
export function useNow(ms = 1000): number {
  const real = useRealNow(ms);
  return useReplay() ?? real;
}

export function useHash(): string {
  const [hash, setHash] = useState(location.hash.replace(/^#\/?/, ''));
  useEffect(() => {
    const on = (): void => { setHash(location.hash.replace(/^#\/?/, '')); };
    addEventListener('hashchange', on);
    return () => { removeEventListener('hashchange', on); };
  }, []);
  return hash;
}


/**
 * One chat, kept up to date. The page asks the Core for what changed since the version it holds; the
 * Core answers when something has, so text appears as it is written without the page asking again
 * and again. Asking is not activity: it does not keep the login alive.
 */
export function useChat(id: string | null): { chat: ChatSummary | null; items: ChatItem[]; error: string | null } {
  const [state, setState] = useState<{ chat: ChatSummary | null; items: ChatItem[]; error: string | null }>({ chat: null, items: [], error: null });
  useEffect(() => {
    setState({ chat: null, items: [], error: null });
    if (!id) return;
    const stop = new AbortController();
    let v = 0;
    let items: ChatItem[] = [];
    const sleep = (ms: number): Promise<void> => new Promise((r) => { setTimeout(r, ms); });
    void (async () => {
      while (!stop.signal.aborted) {
        if (document.hidden) { await sleep(500); continue; }
        try {
          const r = await api.chatPoll(id, v, stop.signal);
          if (stop.signal.aborted) return;
          if (r.reset) items = [];
          if (r.items.length) {
            const at = new Map(items.map((it, i) => [it.id, i]));
            const next = [...items];
            for (const it of r.items) { const i = at.get(it.id); if (i === undefined) next.push(it); else next[i] = it; }
            items = next;
          }
          v = r.v;
          setState({ chat: r.chat, items, error: null });
        } catch (e) {
          if (stop.signal.aborted) return;
          if (e instanceof ApiError && (e.status === 404 || e.status === 401)) { setState((s) => ({ ...s, error: e.status === 404 ? 'This chat no longer exists.' : null })); return; }
          setState((s) => ({ ...s, error: 'The Core does not answer. Trying again…' }));
          await sleep(1500);
        }
      }
    })();
    return () => { stop.abort(); };
  }, [id]);
  return state;
}

/**
 * The width of a box in whole pixels, followed as it changes. A chart is drawn at this width, one unit for one pixel,
 * so that its text is the size it says and its edges fall on pixels: a drawing stretched to fit is soft.
 */
export function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
  // The box is kept as state, so the watch is made once per box (also one that appears later), not at every drawing.
  const [el, setEl] = useState<T | null>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!el) return;
    const fit = (): void => { const n = Math.floor(el.clientWidth); setW((was) => (was === n ? was : n)); };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => { ro.disconnect(); };
  }, [el]);
  return [setEl, w];
}

const STORED = 'mmctl.ui.';
const STORED_EVENT = 'mmctl-ui';
/** What was chosen on this page, for a browser whose store is closed or full: the choice then holds until the page is loaded again. */
const chosen = new Map<string, unknown>();
/**
 * A choice of how the page is laid out or filtered (a drawer open, a site, a filter), remembered in the browser of this
 * PC and shared by every part of the page that reads the same key. It holds no value of the estate: only what a person chose.
 */
export function useStored(key: string, initial: boolean): [boolean, (v: boolean) => void];
export function useStored(key: string, initial: number): [number, (v: number) => void];
export function useStored<T extends string = string>(key: string, initial: T): [T, (v: T) => void];
export function useStored<T extends string | number | boolean>(key: string, initial: T): [T, (v: T) => void] {
  const read = useCallback((): T => {
    const kept = chosen.get(key);
    if (kept !== undefined && typeof kept === typeof initial) return kept as T;
    try { const raw = localStorage.getItem(STORED + key); if (raw === null) return initial; const v: unknown = JSON.parse(raw); return typeof v === typeof initial ? (v as T) : initial; } catch { return initial; }
  }, [key, initial]);
  const [v, setV] = useState<T>(read);
  useEffect(() => {
    setV(read());
    const on = (e: Event): void => { if ((e as CustomEvent<string>).detail === key) setV(read()); };
    addEventListener(STORED_EVENT, on);
    return () => { removeEventListener(STORED_EVENT, on); };
  }, [key, read]);
  const set = useCallback((next: T): void => {
    try { localStorage.setItem(STORED + key, JSON.stringify(next)); chosen.delete(key); } catch { chosen.set(key, next); }
    setV(next);
    dispatchEvent(new CustomEvent(STORED_EVENT, { detail: key }));
  }, [key]);
  return [v, set];
}

/** Whether a key press was typed into a field: a page key (one without Alt) is then left to the field. */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
