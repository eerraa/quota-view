"""Pseudonymous links for CPA subscriptions and API key connections."""
import hashlib
import hmac
from threading import Lock
from types import MappingProxyType
from urllib.parse import urlsplit

from private_text import memo, memo_issue


def is_subscription(a):
    return a.get('provider') in {'claude', 'codex'} and a.get('account_type') == 'oauth' and bool(a.get('id'))


def digest_of(a, key):
    return hmac.new(key, (a['provider'] + '\0' + a['id']).encode(), hashlib.sha256).hexdigest()


class AccountLinks:
    """Publish each whole inventory at once; readers can finish with their previous snapshot."""
    def __init__(self):
        self._lock = Lock()
        self._by_index = None
        self._api = {}

    def replace(self, files, key, api=None):
        """Pass api=None when the API key list could not be read, to keep the previous one."""
        by_index = {a['auth_index']: digest_of(a, key) for a in files
                    if is_subscription(a) and a.get('auth_index')}
        with self._lock:
            if api is not None:
                self._api = dict(api)
            self._by_index = MappingProxyType(self._api | by_index)

    def snapshot(self):
        with self._lock:
            return self._by_index


# Every section of CPA's api-keys setting. Other sections are not API connections.
SECTIONS = ('claude', 'codex', 'gemini', 'interactions', 'vertex', 'xai', 'meta', 'openai-compatibility')


def api_kind(section, base_url):
    """What the connection really talks to. The codex and claude sections also accept compatible servers."""
    host = urlsplit(base_url).hostname
    if section in ('codex', 'openai-compatibility'):
        return 'openai' if host == 'api.openai.com' else 'openai-compatible'
    if section == 'claude':
        return 'claude' if host in (None, 'api.anthropic.com') else 'claude-compatible'
    return 'gemini' if section == 'interactions' else section


def connection_note(section, group, api_key, remarks):
    """What the user typed for this connection in ECPA: the remark, or the name of an OpenAI compatible provider.

    CPA also has a name for every other connection, but it is made up and ECPA does not show it.
    """
    if section == 'openai-compatibility':
        return group.get('name')
    return remarks.get((section + '-api-key', hashlib.sha256(api_key.encode()).hexdigest()))


def api_keys(config, key, openai_keys=None, by_index=None, remarks=MappingProxyType({})):
    """API key connections as pseudonyms, disabled ones included. CPA disables a connection with a '*' exclusion.

    aliases.json and usage.json are keyed by these digests. Changing how they are made loses every alias, note and cost.
    """
    rows, seen = [], {}
    for p in SECTIONS:
        for group in config.get(p) or []:
            for entry in group.get('keys') or []:
                def field(name):
                    value = entry.get(name)
                    return group.get(name) if value is None else value
                source = p + ':apikey'
                parts = [str(field(n) or '').strip() for n in ('api-key', 'base-url', 'proxy-url', 'prefix')]
                short = hashlib.sha256('\0'.join([source, *parts, '']).encode()).hexdigest()[:12]
                n = seen[source, short] = seen.get((source, short), -1) + 1
                name = f'{source}:{short}' + (f'-{n}' if n else '')
                excluded = field('excluded-models') or []
                kind, note = api_kind(p, parts[1]), connection_note(p, group, parts[0], remarks)
                rows.append(dict(provider=p, digest=hmac.new(key, (p + '\0' + name).encode(), hashlib.sha256).hexdigest(),
                                 disabled=group.get('disabled') is True or any(str(m).strip() == '*' for m in excluded),
                                 kind=kind, note=memo(note), noteIssue=memo_issue(note)))
                if by_index is not None and entry.get('auth_index'):
                    by_index[entry['auth_index']] = rows[-1]['digest']
                # Only the separate reporting worker needs transient local key material.
                if openai_keys is not None and kind == 'openai' and not rows[-1]['disabled']:
                    base = urlsplit(parts[1])
                    if (base.scheme == 'https' and base.netloc.lower() in ('api.openai.com', 'api.openai.com:443')
                            and parts[0].startswith('sk-')):
                        openai_keys[rows[-1]['digest']] = parts[0]
    return rows
