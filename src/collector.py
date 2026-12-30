"""Independent local CPA v8 reader. No HTTP listener and no inputs from viewers."""
import argparse
from pathlib import Path
import random
import sys
from threading import Thread
import time

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from account_links import AccountLinks, api_keys, digest_of, is_subscription
from cpa_client import SIGNED_OUT, CpaClient
from private_text import memo, memo_issue
from quota_rules import (PERIOD, cooldown_until, is_idle, is_late, iso, last_used, latest, needed, next_retry, plan_of, should_query,
                        timestamp, urgency, wait_for, windows)
from recent_activity import activity_worker
from snapshot_files import publish, read

WATCH = 5  # Seconds between checks for anything new in CPA. Both requests stay on this PC and take milliseconds.
RETRY = 5
SPACING = (20, 40)  # Seconds between two lookups, whichever accounts they are for.
USAGE_TICK = 30  # Seconds between checks whether an OpenAI admin key is due. Only a due one sends requests.
CATCH_UP = (2, 4)  # The same while accounts have long been without a current value.


class Pace:
    """Keeps lookups apart. Accounts asked together come due together, so without this they would stay a burst forever."""
    def __init__(self):
        self.next = 0

    def spent(self, now, spacing=SPACING):
        self.next = now + random.uniform(*spacing)


def collect(files, old, key, now):
    """One row per subscription from what CPA and the previous snapshot already know, without asking a provider.

    Also returns the (account, row) pairs that need a lookup, most urgent first.
    """
    previous = {a['digest']: a for a in old}
    results, due = [], []
    # Kept on every account of the provider, so removing the one that hit 429 does not lift the block.
    blocked = {}
    for x in old:
        if x.get('limitedUntil', 0) > now:
            blocked[x['provider']] = max(blocked.get(x['provider'], 0), x['limitedUntil'])
    for a in files:
        p = a.get('provider')
        if not is_subscription(a):
            continue
        digest = digest_of(a, key)
        entry = dict(digest=digest, provider=p, disabled=a.get('disabled') is not False or a.get('status') == 'disabled',
                     signIn=bool(a.get('requires_sign_in')), plan=plan_of(a), windows=[],
                     priority=a['priority'] if type(a.get('priority')) is int else 0,
                     usedAt=last_used(a, now), cooldownUntil=cooldown_until(a, now),
                     note=memo(a.get('note')), noteIssue=memo_issue(a.get('note')),
                     loginAt=timestamp(a.get('last_refresh')))
        if p in blocked:
            entry['limitedUntil'] = blocked[p]
        results.append(entry)
        if entry['disabled'] or entry['signIn']:
            continue
        prev = previous.get(digest, {})
        q = a.get('quota') or {}
        signal = windows(p, q.get('signals') or {}, timestamp(q.get('observed_at')), True)
        rows = latest(prev.get('windows', []) + signal)
        # A new login makes an earlier failure meaningless. So does a request that has worked since.
        same = prev.get('loginAt') == entry['loginAt']
        ended = prev.get('signedOutAt', 0) if same else 0
        if any(timestamp(w['observed_at']) > ended for w in signal):
            ended = 0
        # CPA forgets its counts when it restarts, so remember the newest use seen.
        last_use = max(prev.get('lastUse', 0), timestamp(entry['usedAt']))
        entry.update(windows=rows, lastUse=last_use, idle=is_idle(a, rows, last_use, now),
                     retryAt=prev.get('retryAt', 0) if same else 0, misses=prev.get('misses', 0) if same else 0,
                     answeredAt=prev.get('answeredAt', 0), signedOutAt=ended, signIn=ended > 0)
        if should_query(rows, now, auth_index=a.get('auth_index'), blocked=p in blocked,
                        retry_at=entry['retryAt'], answered_at=entry['answeredAt'], idle=entry['idle']):
            due.append((a, entry))
    due.sort(key=lambda pair: urgency(pair[1]['windows'], now))
    return results, due


def ask(account, entry, results, now, lookup):
    """Look one account up and put the answer into its row. Returns whether there was one."""
    try:
        extra, code = lookup(account)
    except Exception:
        extra, code = [], 0
    if code == 429:
        for other in results:
            if other['provider'] == entry['provider']:
                other['limitedUntil'] = now + 3600
    entry['misses'] = 0 if code else entry['misses'] + 1
    entry['retryAt'] = next_retry(extra, now, entry['misses'])
    if code == SIGNED_OUT:
        entry.update(signedOutAt=now, signIn=True)
    if extra:
        # One answer carries every window. One missing from it, such as a model's own, no longer exists.
        # The shared two stay: whether they are gone is decided by their age.
        kept = [w for w in entry['windows'] if w['kind'] in ('five_hour', 'weekly')]
        entry.update(windows=latest(kept + extra), answeredAt=now, signedOutAt=0, signIn=False)
    return bool(extra)


def inventory(cpa, key):
    """What CPA has right now: logins, API key connections (None if unreadable) and the links of the latter."""
    files = cpa.request()['files']
    if not isinstance(files, list):
        raise ValueError('inventory unavailable')
    by_index = {}
    try:
        remarks = cpa.remarks()
    except Exception:
        remarks = {}  # Only a label. The connections themselves must not depend on it.
    try:
        return files, api_keys(cpa.request(route='config/api-keys'), key, by_index=by_index, remarks=remarks), by_index
    except Exception:
        return files, None, None


def shown(files, keys):
    """The part of CPA's answer that ends up on a screen: settings, and the limits seen in response headers.

    Request counts and observation times are left out. They change with every request without changing a value.
    """
    fields = ('id', 'auth_index', 'disabled', 'status', 'requires_sign_in', 'priority', 'note', 'last_refresh')
    return [[a.get(k) for k in fields] + [plan_of(a), cooldown_until(a, 0),
                                          windows(a['provider'], (a.get('quota') or {}).get('signals') or {}, 1, True)]
            for a in files if is_subscription(a)], keys


def alias_key(home):
    return bytes.fromhex(read(home / 'data' / 'aliases.json', {})['key'])


def cycle(home, current, key, links, lookup, pace):
    files, keys, by_index = current
    target = home / 'collector' / 'quota.json'
    old = read(target, {})
    # Both are only for the manager, which says what is missing from its lists and why.
    about = dict(apiKeysRead=keys is not None, unsupported=sum(not is_subscription(a) for a in files))
    if keys is None:
        keys = old.get('apiKeys', [])
    links.replace(files, key, by_index)

    def save():
        publish(target, {'accounts': rows, 'apiKeys': keys, **about, 'at': iso(time.time())})
    now = time.time()
    rows, due = collect(files, old.get('accounts', []), key, now)
    # A lookup takes seconds. Show changed settings first.
    save()
    if due and now >= pace.next:
        answered = ask(*due.pop(0), rows, now, lookup)
        # Fill the screen quickly after the PC was off, but only while answers keep coming.
        behind = answered and any(is_late(entry['windows'], now, entry['idle']) for _, entry in due)
        pace.spent(time.time(), CATCH_UP if behind else SPACING)
        save()
    now = time.time()
    delay = min((wait_for(needed(r['windows']) or [], now, r.get('idle', False)) for r in rows), default=PERIOD)
    delay = min([delay] + [max(1, r['retryAt'] - now) for r in rows if r.get('retryAt', 0) > now])
    return min(delay, max(1, pace.next - now)) if due else delay


def wait(cpa, key, seen, delay):
    """Sleep until the next cycle is due or CPA has something new to show."""
    end = time.monotonic() + delay
    while (left := end - time.monotonic()) > 0:
        time.sleep(min(WATCH, left))
        try:
            files, keys, _ = inventory(cpa, key)
        except Exception:
            continue
        if keys is not None and shown(files, keys) != seen:
            return


def usage_worker(home):
    # A slow billing endpoint must never delay quota updates.
    from openai_usage import execute
    while True:
        try:
            execute(home, {'action':'auto'})
        except Exception:
            pass
        time.sleep(USAGE_TICK)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--home', type=Path, required=True)
    parser.add_argument('--once', action='store_true')
    args = parser.parse_args()
    home = args.home.resolve(strict=True)
    cpa = read(home / 'install.json', {}).get('cpaPath')
    if not cpa or not Path(cpa).is_absolute():
        print('cpaPath is not set. Run scripts\\install.ps1 -CpaPath <EasyCLIProxyAPI folder>')
        return 2
    cpa = CpaClient(Path(cpa))
    links, pace = AccountLinks(), Pace()
    if not args.once:
        Thread(target=usage_worker, args=(home,), daemon=True).start()
        Thread(target=activity_worker, args=(home, cpa.folder, links), daemon=True).start()
    while True:
        try:
            key = alias_key(home)
            current = inventory(cpa, key)
        except Exception:
            # Only local CPA is involved. Do not log credential-bearing error bodies.
            if args.once:
                print('CPA snapshot unavailable')
                return 1
            time.sleep(RETRY)
            continue
        try:
            delay = cycle(home, current, key, links, cpa.query, pace)
        except Exception:
            # Keep the last good snapshot. An early retry could repeat provider lookups.
            if args.once:
                print('CPA snapshot unavailable')
                return 1
            time.sleep(PERIOD)
            continue
        if args.once:
            return 0
        wait(cpa, key, shown(*current[:2]), delay)


if __name__ == '__main__':
    sys.exit(main())
