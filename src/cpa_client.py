"""Local CPA management requests. The management key is read only after verifying the listener."""
import ctypes as ct
import hashlib
import http.client
import json
from pathlib import Path
import re
import socket
import struct
import time
import tomllib
from types import MappingProxyType

from private_text import memo
from quota_rules import windows

ENDPOINTS = MappingProxyType({'claude': 'https://api.anthropic.com/api/oauth/usage',
                              'codex': 'https://chatgpt.com/backend-api/wham/usage'})


SIGNED_OUT = 'signed_out'


def signed_out(body):
    """Whether the provider says this login was ended. Any other 401 may be a token about to be renewed."""
    try:
        error = (json.loads(body) if isinstance(body, str) else body)['error']
        return error['code'] in ('token_revoked', 'token_invalidated')
    except (ValueError, KeyError, TypeError):
        return False


def owner_ok(folder):
    # Verify the local listener before sending the local management credential.
    size = ct.c_ulong()
    get = ct.windll.iphlpapi.GetExtendedTcpTable
    get(None, ct.byref(size), False, socket.AF_INET, 3, 0)  # TCP_TABLE_OWNER_PID_LISTENER
    buf = ct.create_string_buffer(size.value)
    if get(buf, ct.byref(size), False, socket.AF_INET, 3, 0):
        return False
    for i in range(struct.unpack_from('<I', buf)[0]):
        _, ip, port, _, _, pid = struct.unpack_from('<6I', buf, 4 + 24*i)
        if ip != 0x0100007f or socket.ntohs(port & 65535) != 8317:
            continue
        k = ct.windll.kernel32
        k.OpenProcess.restype = ct.c_void_p
        handle = ct.c_void_p(k.OpenProcess(0x1000, False, pid))
        if not handle:
            return False
        try:
            name = ct.create_unicode_buffer(32768)
            n = ct.c_ulong(len(name))
            return bool(k.QueryFullProcessImageNameW(handle, 0, name, ct.byref(n))) and (
                Path(name.value) == folder / 'cpa-core/cli-proxy-api.exe')
        finally:
            k.CloseHandle(handle)
    return False


def client_names(folder):
    """Names typed in ECPA for the keys that devices use to reach CPA, by key hash. The keys themselves go no further.

    Quota View matches these names with its own tokens, so names that differ only in case are the same one.
    """
    with (folder / 'config.toml').open(encoding='utf-8-sig') as f:
        rows = tomllib.loads(f.read()).get('api-keys') or []
    found, spelling = {}, {}
    for r in rows:
        name, key = memo(r.get('remark')), r.get('key')
        if name and isinstance(key, str) and key:
            found[hashlib.sha256(key.encode()).hexdigest()] = spelling.setdefault(name.casefold(), name)
    return found


class CpaClient:
    def __init__(self, folder):
        # install.json selects the CPA folder; the web server cannot write that file.
        self.folder = folder

    def request(self, body=None, route='credentials'):
        # Fixed loopback only. http.client does not follow redirects or environment proxies.
        con = http.client.HTTPConnection('127.0.0.1', 8317, timeout=15)
        try:
            con.connect()
            if not owner_ok(self.folder):
                raise RuntimeError('wrong listener')
            with (self.folder / 'config.toml').open(encoding='utf-8-sig') as f:
                key = tomllib.loads(f.read())['management-secret-key']
            if not key:
                raise RuntimeError('unconfigured')
            route = route if body is None else 'requests/api-call'
            con.request('GET' if body is None else 'POST', '/v8/management/' + route,
                        None if body is None else json.dumps(body),
                        {'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json'})
            resp = con.getresponse()
            if resp.status != 200:
                raise RuntimeError('management unavailable')
            return json.loads(resp.read(8 * 1024 * 1024))
        finally:
            con.close()

    def remarks(self):
        """Remarks typed for API key connections, by section and key hash. ECPA keeps them; CPA does not know them."""
        with (self.folder / 'config.toml').open(encoding='utf-8-sig') as f:
            rows = tomllib.loads(f.read()).get('api-access-remarks') or []
        found = {}
        for r in rows:
            found.setdefault((r.get('provider-section'), r.get('api-key-hash')), set()).add(r.get('remark'))
        # One key can be registered twice in a section. Different remarks cannot be told apart by the key.
        return {k: texts.pop() for k, texts in found.items() if len(texts) == 1}

    def query(self, a):
        p = a['provider']
        headers = {'Authorization': 'Bearer $TOKEN$', 'Accept': 'application/json'}
        if p == 'claude':
            headers['anthropic-beta'] = 'oauth-2025-04-20'
        else:
            account = (a.get('id_token') or {}).get('chatgpt_account_id')
            if not isinstance(account, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{1,128}', account):
                return [], 0
            headers['Chatgpt-Account-Id'] = account
        r = self.request(dict(authIndex=a['auth_index'], method='GET', url=ENDPOINTS[p], header=headers))
        code, body = r.get('status_code'), r.get('body')
        if code == 401 and signed_out(body):
            return [], SIGNED_OUT
        if code != 200:
            return [], code
        return windows(p, json.loads(body) if isinstance(body, str) else body, time.time()), code
