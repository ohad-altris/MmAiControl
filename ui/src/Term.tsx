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
  const exitRef = useRef(onExit);
  exitRef.current = onExit;

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    setPhase('connecting');
    const term = new Terminal({
      fontFamily: '"JetBrains Mono", ui-monospace, Consolas, monospace', fontSize: 13, lineHeight: 1.15, cursorBlink: true, scrollback: 8000,
      theme: { background: '#05070b', foreground: '#e8ecf4', cursor: '#38bdf8', selectionBackground: 'rgba(56,189,248,.3)' },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(el);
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
    ws.onclose = () => { if (!done) setPhase('lost'); };
    const typed = term.onData((d) => { send({ t: 'i', d }); });
    const ro = new ResizeObserver(() => { size(); });
    ro.observe(el);
    return () => { done = true; ro.disconnect(); typed.dispose(); ws.close(); term.dispose(); };
  }, [id, attempt]);

  return (
    <div className="termwrap">
      <div className="term" ref={box} aria-label="Terminal" />
      {phase === 'connecting' && <div className="termmsg">Connecting to the session…</div>}
      {phase === 'exited' && <div className="termmsg"><div>The program ended{code !== null ? ` (exit code ${code})` : ''}.</div></div>}
      {phase === 'lost' && (
        <div className="termmsg"><div><p>The terminal channel closed. The session itself keeps running in the Core.</p>
          <button className="tbtn pri" onClick={() => { setAttempt((n) => n + 1); }}>Reconnect</button></div></div>
      )}
    </div>
  );
}
