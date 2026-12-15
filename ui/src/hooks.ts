import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api, type ChatItem, type ChatSummary } from './api';

/** Calls `load` now and every `ms` while the page is visible. Returns the latest value and a reload. */
/** `key` names what is being loaded: when it changes, the old value is dropped and the load runs at once. */
export function usePoll<T>(load: () => Promise<T>, ms: number, enabled = true, key = ''): { data: T | null; error: string | null; reload: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fn = useRef(load);
  fn.current = load;
  const current = useRef(key);
  current.current = key;
  const run = useCallback(() => {
    const asked = current.current;
    // An answer for an earlier key is dropped: it would show one site's numbers under another's name.
    fn.current().then((d) => { if (asked === current.current) { setData(d); setError(null); } }, (e: unknown) => { if (asked === current.current) setError(e instanceof Error ? e.message : 'failed'); });
  }, []);
  useEffect(() => {
    if (!enabled) return;
    setData(null);
    run();
    const t = setInterval(() => { if (!document.hidden) run(); }, ms);
    const vis = (): void => { if (!document.hidden) run(); };
    document.addEventListener('visibilitychange', vis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [enabled, ms, run, key]);
  return { data, error, reload: run };
}

export function useNow(ms = 1000): number {
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => { setNow(Date.now()); }, ms); return () => { clearInterval(t); }; }, [ms]);
  return now;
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
