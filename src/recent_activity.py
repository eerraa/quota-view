"""Recent requests from ECPA's history, refreshed independently of the quota cycle."""
import re
import sqlite3
import time
from contextlib import closing

from cpa_client import client_names
from private_text import contains_private_text
from quota_rules import iso
from snapshot_files import publish

ACTIVITY_PERIOD = 5
# Refresh unchanged activity several times within the server's 60-second freshness window.
ACTIVITY_HEARTBEAT = 15
ACTIVITY_SPAN = 12000  # same 200 minutes CPA itself remembers
ROUTE_WINDOW = 60
END_MS = 'timestamp_ms + COALESCE(latency_ms, 0)'
# Aliases typed in CPA may use capitals, underscores or a suffix such as "(high)". The name still comes from the request.
MODEL_NAME = re.compile(r'[A-Za-z0-9][A-Za-z0-9._:+()\[\]-]{0,63}')
RUNTIMES = [(name, re.compile(pattern)) for name, pattern in (
    ('claude-code', r'claude-cli/'),
    # Codex puts the launcher's name first, so only the rest is its own: "T3 Code/1.2.3 (Windows 11; x86_64) unknown (T3 Code; 1)".
    ('codex', r'[^/()]{1,64}/\d+\.\d+\.\d+[\w.+-]* \([^();]+; (?:x86_64|arm64|aarch64)\) \S+(?: \([^();]+; [^();]+\))?\Z'),
    # Antigravity names only Google's SDK. "cl/<number>" is printed by Google's internal Go builds, not by public SDK users.
    ('antigravity', r'google-genai-sdk/\S+ gl-go/\S+ cl/\d+(?:\s|\Z)'),
    ('pi', r'pi(?:/| \()'),
    ('deepseek-harness', r'deepseek-harness/'),
    ('image-bridge', r'image-bridge/'),
)]


def route_runtime(agent):
    """The program that ran the model, never the tool that launched it: T3 Code, Madang and others only start these."""
    if isinstance(agent, str):
        for name, pattern in RUNTIMES:
            if pattern.match(agent):
                return name
    return None


def route_model(model):
    if isinstance(model, str):
        name = model.rsplit('/', 1)[-1]
        if MODEL_NAME.fullmatch(name) and not contains_private_text(name):
            return name
    return None


def group_routes(rows, by_index, names):
    groups = {}
    for index, client, model, agent, end in rows:
        digest = by_index.get(index)
        if digest is None:
            continue
        # Empty strings only make the keys sortable; the file gets null.
        key = (route_runtime(agent) or '', route_model(model) or '', digest, names.get(client) or '')
        count, latest = groups.get(key, (0, end))
        groups[key] = (count + 1, max(latest, end))
    return [dict(runtime=runtime or None, model=model or None, digest=digest, client=client or None,
                 completed=count, lastAt=iso(end / 1000))
            for (runtime, model, digest, client), (count, end) in sorted(groups.items())]


def last_use(rows):
    """Latest end per account, as ISO times."""
    latest = {}
    for digest, end in rows:
        latest[digest] = max(latest.get(digest, end), end)
    return {digest: iso(end / 1000) for digest, end in latest.items()}


def per_client(names, rows=()):
    """Last use per account for every named key, unused ones included: a missing name means there is no such key."""
    return [dict(name=name, accounts=last_use((digest, end) for digest, client, end in rows if names.get(client) == name))
            for name in sorted(set(names.values()))]


def read_activity(db, now, by_index, names=None):
    """Last use per account, the routes of the last minute, and last use per client key, from the history
    EasyCLIProxyAPI stores as each request ends. names maps key hashes to names, or is None if unreadable.
    Do not read CPA's usage queue instead: reading removes records that EasyCLIProxyAPI still needs."""
    # Never round up into a millisecond that has not come yet.
    at_ms = round(now * 1000)
    if at_ms / 1000 > now:
        at_ms -= 1
    # Both queries start here so the timestamp index keeps them off the rest of a large history.
    since = at_ms - ACTIVITY_SPAN * 1000
    # Read-only including the shared-memory file, and closed at once, so EasyCLIProxyAPI never waits for us.
    with closing(sqlite3.connect(db.as_uri() + '?mode=ro&readonly_shm=1', uri=True, timeout=1)) as con:
        # Broken UTF-8 stays distinct, and no decoding error can carry the original User-Agent.
        con.text_factory = lambda raw: raw.decode('utf-8', errors='surrogateescape')
        con.execute('BEGIN')
        columns = {row[1].lower() for row in con.execute('PRAGMA table_xinfo(usage_events)')}
        client = 'api_key_hash' if 'api_key_hash' in columns else 'NULL'
        if client == 'NULL':
            names = None  # Requests cannot be told apart. Never show them as someone's own.
        latest = con.execute(f'''
            SELECT auth_index, client, MAX(ended) FROM (
                SELECT auth_index, {client} AS client, {END_MS} AS ended FROM usage_events WHERE timestamp_ms > ?
            ) WHERE ended <= ? GROUP BY auth_index, client''', (since, at_ms)).fetchall()
        rows = None
        if {'model', 'user_agent'} <= columns:
            rows = con.execute(f'''
                SELECT auth_index, client, model, user_agent, ended FROM (
                    SELECT auth_index, {client} AS client, model, user_agent, {END_MS} AS ended
                    FROM usage_events WHERE timestamp_ms > ?
                ) WHERE ended > ? AND ended <= ?''', (since, at_ms - ROUTE_WINDOW * 1000, at_ms)).fetchall()

    used = [(by_index[index], client, end) for index, client, end in latest if index in by_index]
    return (last_use((digest, end) for digest, _, end in used),
            None if rows is None else group_routes(rows, by_index, names or {}),
            None if names is None else per_client(names, used))


def activity_worker(home, cpa_folder, links):
    db = cpa_folder / 'usage-records' / 'usage.db'
    target = home / 'collector' / 'activity.json'
    written, failures = None, 0
    names, unnamed = None, 0
    last_write = 0.0
    while True:
        by_index = links.snapshot()
        if by_index is None:
            time.sleep(ACTIVITY_PERIOD)
            continue
        try:
            names, unnamed = client_names(cpa_folder), 0
        except Exception:
            # ECPA may be saving its settings. After that, an old name could belong to someone else.
            unnamed += 1
            names = None if unnamed >= 3 else names
        try:
            # The history and the file's 'at' are in milliseconds. Do not round up to the next one.
            now = (time.time_ns() // 1_000_000) / 1000
            try:
                state = (read_activity(db, now, by_index, names) if by_index
                         else ({}, [], None if names is None else per_client(names)))
                failures = 0
            except Exception:
                # One busy moment is not an outage. After that, null sends the dashboard back to CPA's own counts.
                failures += 1
                state = (None, None, None) if failures >= 3 else written
            heartbeat_due = (bool(by_index) and failures == 0
                             and time.monotonic() - last_write >= ACTIVITY_HEARTBEAT)
            if state != written or heartbeat_due:
                accounts, routes, clients = state
                publish(target, {'at': iso(now), 'accounts': accounts, 'routes': routes, 'clients': clients})
                written, last_write = state, time.monotonic()
        except Exception:
            pass
        time.sleep(ACTIVITY_PERIOD)
