"""Interpret subscription limits and decide when to ask again, without I/O."""
from datetime import datetime, timezone
import math
import re
import time

FRESH = 1800
PERIOD = 300
DUE = FRESH - 30  # ask again just before the dashboard would call a value old
IDLE = 7200  # the same for an account without a request since: only a request or a reset can change its values
LATE = 600  # a value this long overdue means nobody was asking: the PC was off or asleep, or the account is new
SETTLE = 2  # seconds after a reset before asking for the new window
DAY = 86400  # ask at least this often even when response headers keep every known window current


def timestamp(value):
    try:
        if not value:
            return 0
        if isinstance(value, str) and not value.isdigit():
            return datetime.fromisoformat(value).timestamp()
        return float(value)
    except (ValueError, TypeError, OSError, OverflowError):
        return 0


def iso(t):
    return datetime.fromtimestamp(t, timezone.utc).isoformat(timespec='milliseconds')


def valid(w, now, age=DUE):
    return (0 <= now - timestamp(w.get('observed_at')) < age
            and (not w.get('resets_at') or timestamp(w.get('resets_at')) > now)
            and isinstance(w.get('used_percent'), (int, float)) and 0 <= w['used_percent'] <= 100)


def records(rows):
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def codex_kind(seconds):
    """Window kind from its length. A length without a name of its own is still a limit, so it is kept as 'other'."""
    if not isinstance(seconds, (int, float)) or isinstance(seconds, bool) or seconds <= 0:
        return None
    return {18000: 'five_hour', 604800: 'weekly'}.get(seconds) or ('monthly' if 28 * DAY <= seconds <= 31 * DAY else 'other')


def codex_reset(window):
    """None while the window has not started. Codex then reports now plus the full length, a time that moves with every lookup."""
    length, left = window.get('limit_window_seconds'), window.get('reset_after_seconds')
    unused = window.get('used_percent') == 0 and isinstance(left, (int, float)) and isinstance(length, (int, float)) and left >= length
    return None if unused else window.get('reset_at')


def windows(provider, data, observed, passive=False):
    result = []

    def add(kind, used, reset, factor=1, family=None):
        if not kind or not observed or isinstance(used, bool):
            return
        try:
            pct = float(used) * factor
        except (ValueError, TypeError):
            return
        if not math.isfinite(pct) or not 0 <= pct <= 100:
            return
        w = dict(kind=kind, used_percent=round(pct, 4), observed_at=iso(observed))
        if reset is not None:
            at = timestamp(reset)
            if not 0 < at < 32503680000:
                return
            w['resets_at'] = iso(at)
        if family:
            w['family'] = family
        result.append(w)

    if passive:
        data = {k.lower(): v for k, v in data.items()}
    if provider == 'claude':
        for short, kind, field in [('5h', 'five_hour', 'five_hour'), ('7d', 'weekly', 'seven_day')]:
            if passive:
                prefix = 'anthropic-ratelimit-unified-' + short
                add(kind, data.get(prefix + '-utilization'), data.get(prefix + '-reset'), 100)
            else:
                v = data.get(field) or {}
                add(kind, v.get('utilization'), v.get('resets_at'))
        if not passive:
            # Anthropic lists the limits of single models here, by display name. The older per-model fields are now empty.
            for v in records(data.get('limits')):
                model = (v.get('scope') or {}).get('model') if v.get('kind') == 'weekly_scoped' else None
                name = model.get('display_name') if isinstance(model, dict) else None
                if isinstance(name, str) and name.strip():
                    used = v.get('percent_precise')
                    add('model_weekly', v.get('percent') if used is None else used, v.get('resets_at'), family=name.strip().lower())
            for family in ('opus', 'sonnet'):
                v = data.get('seven_day_' + family) or {}
                if not any(w.get('family') == family for w in result):
                    add('model_weekly', v.get('utilization'), v.get('resets_at'), family=family)
    elif provider == 'codex':
        for slot in ('primary', 'secondary'):
            if passive:
                p = 'x-codex-' + slot
                minutes = str(data.get(p + '-window-minutes'))
                kind = codex_kind(int(minutes) * 60 if minutes.isdecimal() else None)
                add(kind, data.get(p + '-used-percent'), data.get(p + '-reset-at'))
            else:
                v = (data.get('rate_limit') or {}).get(slot + '_window') or {}
                add(codex_kind(v.get('limit_window_seconds')), v.get('used_percent'), codex_reset(v))
                # Limits of a single model or feature, next to the ones every request shares.
                for extra in records(data.get('additional_rate_limits')):
                    name = extra.get('limit_name') or extra.get('metered_feature')
                    v = (extra.get('rate_limit') or {}).get(slot + '_window') or {}
                    kind = {'five_hour': 'model_five_hour', 'weekly': 'model_weekly'}.get(codex_kind(v.get('limit_window_seconds')), 'other')
                    if isinstance(name, str) and name.strip():
                        add(kind, v.get('used_percent'), codex_reset(v), family=name.strip().lower())
    return result


def plan_of(a):
    """Plan name only, from fields CPA already holds. None when the provider did not say."""
    if a.get('provider') == 'claude':
        plan = str(a.get('organization_type') or '').lower().removeprefix('claude_')
        plan = plan if re.fullmatch(r'[a-z][a-z0-9_-]{0,39}', plan) else None
        # The multiplier separates Max (5x) from Ultra (20x, sold as Max 20x before 2026-10-30). Team seats may carry a Max limit too; keep them Team.
        limit = re.fullmatch(r'default_claude_max_(\d{1,3})x', str(a.get('rate_limit_tier') or '').lower())
        return f'max_{limit[1]}x' if limit and plan in (None, 'max') else plan
    signals = {k.lower(): v for k, v in ((a.get('quota') or {}).get('signals') or {}).items()}
    # The response header is newer than the sign-in token after a plan change.
    for value in (signals.get('x-codex-plan-type'), (a.get('id_token') or {}).get('plan_type')):
        if isinstance(value, str) and re.fullmatch(r'[a-z][a-z0-9_-]{0,39}', value.lower()) and value.lower() != 'unknown':
            return value.lower()
    return None


def request_counts(a, now):
    """CPA's request counts per 10 minutes, newest last, or None when they cannot be placed in time."""
    buckets = a.get('recent_requests')
    start = int(now) // 600 * 600
    # The labels carry no date. Trust them only while the last one is the current bucket.
    if not isinstance(buckets, list) or not buckets or not isinstance(buckets[-1], dict):
        return None
    if buckets[-1].get('time') != '-'.join(time.strftime('%H:%M', time.localtime(t)) for t in (start, start + 600)):
        return None
    return buckets


def last_used(a, now):
    """End of the newest 10-minute bucket with a request, or None. CPA keeps about 200 minutes in local time."""
    start = int(now) // 600 * 600
    for i, b in enumerate(reversed(request_counts(a, now) or [])):
        counts = [b.get(k) for k in ('success', 'failed')] if isinstance(b, dict) else []
        if any(type(n) is int and n > 0 for n in counts):
            return iso(min(now, start - 600 * i + 600))
    return None


def cooldown_until(a, now):
    """When CPA will use the whole account again, or None. A block on one model does not stop the account."""
    rows = a.get('cooldowns')
    ends = [timestamp(r.get('retry_at')) for r in rows if isinstance(r, dict) and r.get('scope') == 'credential'] \
        if isinstance(rows, list) else []
    end = max(ends, default=0)
    return iso(end) if now < end < 32503680000 else None


def latest(rows):
    out = {}
    for w in rows:
        k = (w['kind'], w.get('family'))
        if k not in out or timestamp(w.get('observed_at')) > timestamp(out[k].get('observed_at')):
            out[k] = w
    return list(out.values())


def needed(rows):
    """The windows one account must keep current: weekly, plus every other window it is known to have.

    Response headers never carry model windows, so each window is judged on its own age.
    Five-hour and weekly arrive together. A five-hour window clearly older than the weekly one no longer exists.
    """
    weekly = next((w for w in rows if w['kind'] == 'weekly'), None)
    if not weekly:
        return None
    return [w for w in rows if w['kind'] != 'five_hour' or timestamp(w.get('observed_at')) > timestamp(weekly.get('observed_at')) - 60]


def is_idle(a, rows, last_use, now):
    """Whether no request went through CPA since the oldest value was observed. Unknown counts as used."""
    want = needed(rows)
    return (want is not None and request_counts(a, now) is not None
            and last_use <= min(timestamp(w.get('observed_at')) for w in want))


def should_query(known, now, *, auth_index, blocked, retry_at, answered_at, idle=False):
    want = needed(known)
    # Headers alone never reveal a limit that is new or belongs to one model, however busy the account is.
    enough = want is not None and all(valid(w, now, IDLE if idle else DUE) for w in want) and now - answered_at < DAY
    return not enough and bool(auth_index) and not blocked and now >= retry_at


def urgency(rows, now):
    """Sort key: accounts without a usable value first, then the ones not seen for longest."""
    want = needed(rows) or []
    usable = want and all(not w.get('resets_at') or timestamp(w['resets_at']) > now for w in want)
    return bool(usable), min((timestamp(w.get('observed_at')) for w in want), default=0)


def is_late(rows, now, idle=False):
    """Whether an account has gone without a current value for so long that it should not queue at the usual pace."""
    due = [timestamp(w.get('observed_at')) + (IDLE if idle else DUE) for w in needed(rows) or []]
    due += [timestamp(w['resets_at']) for w in needed(rows) or [] if w.get('resets_at')]
    return now - min(due, default=0) > LATE


def next_retry(extra, now, misses=0):
    if misses:
        # Nothing came back, as when the PC has just started and is not online yet: 1, 2, 4 minutes and so on.
        return now + min(3600, 60 * 2 ** (misses - 1))
    if not extra:
        return now + 3600
    # Ask again right after a reset instead of leaving the window empty for the rest of DUE.
    # A reset already in the past means the provider has not rolled over yet.
    resets = [timestamp(w['resets_at']) for w in extra if w.get('resets_at')]
    return min([now + DUE] + [t + SETTLE if t > now else now + PERIOD for t in resets])


def wait_for(rows, now, idle=False):
    """Seconds until the next cycle: PERIOD, or sooner when a window resets or comes due before that."""
    times = [timestamp(w.get('observed_at')) + (IDLE if idle else DUE) for w in rows]
    times += [timestamp(w['resets_at']) + SETTLE for w in rows if w.get('resets_at')]
    return min([PERIOD] + [max(1, t - now) for t in times if t > now])
