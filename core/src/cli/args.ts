/** Argument parsing for the status command. A flag that needs a value and has none is an error. */
import { SITES, isSite, type Site } from '../sites.js';

export interface StatusArgs {
  readonly replay?: string;
  readonly record?: string;
  readonly json: boolean;
  readonly sites: readonly Site[];
}

export function parseStatusArgs(argv: readonly string[]): StatusArgs | { readonly error: string } {
  let replay: string | undefined;
  let record: string | undefined;
  let json = false;
  let sites: Site[] = [...SITES];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === '--json') { json = true; continue; }
    if (a === '--replay' || a === '--record' || a === '--sites') {
      const v = argv[++i];
      if (v === undefined || v === '' || v.startsWith('--')) return { error: `${a} needs a value` };
      if (a === '--replay') replay = v;
      else if (a === '--record') record = v;
      else {
        const parts = v.split(',');
        if (!parts.every(isSite)) return { error: `--sites takes ${SITES.join(',')}` };
        sites = [...new Set(parts as Site[])];
      }
      continue;
    }
    return { error: `unknown argument ${a}` };
  }
  if (replay && record) return { error: 'use --replay or --record, not both' };
  return { ...(replay ? { replay } : {}), ...(record ? { record } : {}), json, sites };
}
