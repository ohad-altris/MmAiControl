import { FitAddon } from '@xterm/addon-fit';
import { Terminal } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { getToken } from './api';

type Phase = 'connecting' | 'open' | 'exited' | 'lost';

/** A terminal attached to one running session of the Core. */
export function Term({ id, onExit }: { id: string; onExit?: (code: number | null) => void }): JSX.Element {
  const box = useRef<HTMLDivElement>(null);
  const [phase, setPhase] = useState<Phase>('connecting');
  const [code, setCode] = useState<number | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [why, setWhy] = useState<'lost' | 'gone' | 'full' | 'login'>('lost');
  const exitRef = useRef(onExit);
  exitRef.current = onExit;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setPhase('connecting');
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace', fontSize: 14, fontWeight: '500', fontWeightBold: '700', lineHeight: 1.2, cursorBlink: true, scrollback: 8000,
      // The lines of the terminal are also given to a screen reader.
      screenReaderMode: true,
      theme: { background: '#05070b', foreground: '#e8ecf4', cursor: '#38bdf8', selectionBackground: 'rgba(56,189,248,.3)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
    // The terminal takes every key, Tab included, because the program in it needs them. F6 is the way out for a
    // keyboard: it puts the focus on the first control of the bar above (or the first page link).
    term.attachCustomKeyEventHandler((ev) => {
      if (ev.key !== 'F6' || ev.type !== 'keydown') return true;
      ev.preventDefault(); term.blur();
      (document.querySelector<HTMLElement>('.wb .bar2 button:not(:disabled), .wb .bar2 select') ?? document.querySelector<HTMLElement>('.rail a'))?.focus();
      return false;
    });
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/term`);
    ws.binaryType = 'arraybuffer';
    let done = false;
    const send = (o: unknown): void => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(o)); };
    const size = (): void => {
      if (el.clientWidth < 40 || el.clientHeight < 40) return;
      try { fit.fit(); } catch { return; }
      send({ t: 'r', c: term.cols, r: term.rows });
    };
    ws.onopen = () => { send({ t: 'auth', token: getToken(), id }); };
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') { term.write(new Uint8Array(ev.data as ArrayBuffer)); return; }
      let m: { t?: string; code?: number | null };
      try { m = JSON.parse(ev.data) as { t?: string; code?: number | null }; } catch { return; }
      if (m.t === 'ready') { setPhase('open'); size(); term.focus(); }
      else if (m.t === 'exit') { done = true; setCode(m.code ?? null); setPhase('exited'); exitRef.current?.(m.code ?? null); }
    };
    // 4404: the Core has no such session. 1013: every terminal channel is in use. 4401: the login ended. Trying again helps in none of them.
    ws.onclose = (ev) => { if (!done) { setWhy(ev.code === 4404 ? 'gone' : ev.code === 1013 ? 'full' : ev.code === 4401 ? 'login' : 'lost'); setPhase('lost'); } };
    const typed = term.onData((d) => { send({ t: 'i', d }); });
    const ro = new ResizeObserver(() => { size(); });
    ro.observe(el);
    return () => { done = true; ro.disconnect(); typed.dispose(); ws.close(); term.dispose(); };
  }, [id, attempt]);

  return (
    <div className="termwrap">
      <div className="term" ref={box} role="group" aria-label="Terminal. It takes every key; press F6 to leave it with the keyboard." title="F6 leaves the terminal with the keyboard" />
      {phase === 'connecting' && <div className="termmsg" role="status">Connecting to the session…</div>}
      {phase === 'exited' && <div className="termmsg" role="status"><div>The program ended{code !== null ? ` (exit code ${code})` : ''}.</div></div>}
      {phase === 'lost' && (
        <div className="termmsg" role="alert"><div>
          {why === 'gone' ? <p>The Core has no such session any more: it ended, or the Core was started again.</p>
            : why === 'full' ? <p>Every terminal channel of the Core is in use. Close a terminal in another window or tab, then try again.</p>
            : why === 'login' ? <p>The login ended. Log in again; the session itself keeps running in the Core.</p>
            : <p>The terminal channel closed. The session itself keeps running in the Core.</p>}
          {why === 'lost' || why === 'full' ? <button className="tbtn pri" onClick={() => { setAttempt((n) => n + 1); }}>{why === 'full' ? 'Try again' : 'Reconnect'}</button> : null}</div></div>
      )}
    </div>
  );
}
