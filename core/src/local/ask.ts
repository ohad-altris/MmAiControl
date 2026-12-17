/**
 * Which account a question on the Ask page runs under. The rule is fixed and nobody is moved by it:
 * the account the Accounts page would recommend, unless a session is using it, then the next best.
 * A question never shares an account with a running session, and it takes a place under the cap.
 */
import { WEEKLY_STOP, effective, type AccountId, type AccountManager } from './accounts.js';
import type { SessionHost } from './sessions.js';

export function askAccount(accounts: AccountManager, host: SessionHost, chatsOn: (id: AccountId) => number = () => 0): { account: string; label: string } | { error: string } {
  const all = accounts.list();
  if (!all.some((a) => a.connected)) return { error: 'No Claude account is connected. Connect one on the Accounts page; a question needs it.' };
  // An account whose login Claude Code calls ended would only answer "log in": it is not asked.
  const fit = all.filter((a) => a.connected && a.login.state !== 'ended' && effective(a.usage.sevenDay) < WEEKLY_STOP && effective(a.usage.fiveHour) < 100);
  if (fit.length === 0) return { error: 'Every connected account is at its limit.' };
  fit.sort((a, b) => effective(a.usage.sevenDay) - effective(b.usage.sevenDay) || effective(a.usage.fiveHour) - effective(b.usage.fiveHour) || a.id.localeCompare(b.id));
  const free = fit.find((a) => host.inUse(a.id) === 0 && chatsOn(a.id) === 0);
  if (!free) return { error: 'Every usable account is running a session. Stop one, or connect another account.' };
  if (host.used() >= host.cap) return { error: `${host.cap} sessions are running, which is the most allowed on this PC. Stop one to ask a question.` };
  return { account: free.id, label: free.label };
}
