"""OpenAI 관리 API 전용 수집기. 키와 공급자 식별자는 프로세스 안에서만 사용한다."""
from datetime import datetime, timezone
from decimal import Decimal
import http.client
import json
import math
from pathlib import Path
import re
import sys
import time
from types import MappingProxyType
from urllib.parse import urlencode, quote

if __name__ == '__main__':
    sys.path.insert(0, str(Path(__file__).resolve().parent))
from account_links import api_keys
from cpa_client import CpaClient
from credential_store import Vault
from private_text import contains_private_text
from snapshot_files import load_json, publish, read

SLOTS = range(1, 9)
INTERVAL = 1800  # OpenAI 비용은 하루 단위이고 오늘 값은 늦게 나온다. 더 자주 물어도 새 값이 없다.
RETRY = 60  # 연결되지 않았거나 CPA가 아직 켜지지 않았을 때
ROUTES = MappingProxyType({'images': 'usage/images', 'cost': 'costs'})


class Problem(Exception):
    pass


def check(ok, code='format'):
    if not ok:
        raise Problem(code)


class OpenAI:
    def __init__(self, secret):
        self.secret = secret
        self.deadline = time.monotonic() + 65

    def fetch(self, route, params, kind):
        left = self.deadline - time.monotonic()
        check(left > 0, 'network')
        con = http.client.HTTPSConnection('api.openai.com', timeout=min(left, 15))
        try:
            con.request('GET', '/v1/organization/' + route + '?' + urlencode(params),
                        headers={'Authorization': 'Bearer ' + self.secret})
            res = con.getresponse()
            check(res.status != 401, 'auth')
            check(res.status != 403, kind)
            check(res.status != 429, 'limited')
            check(res.status == 200, 'network' if res.status >= 500 else 'request')
            raw = res.read(8*1024*1024+1)
            check(len(raw) <= 8*1024*1024)
            return json.loads(raw, parse_float=Decimal)
        except (OSError, http.client.HTTPException):
            raise Problem('network') from None
        finally:
            con.close()

    def pages(self, route, params, kind, listing=False):
        cursor, seen = None, set()
        for _ in range(100):
            query = dict(params)
            if cursor:
                query['after' if listing else 'page'] = cursor
            page = self.fetch(route, query, kind)
            check(isinstance(page, dict) and isinstance(page.get('data'), list))
            yield from page['data']
            if page.get('has_more') is False or ('has_more' not in page and not page.get('next_page')):
                return
            cursor = page.get('last_id' if listing else 'next_page')
            check(isinstance(cursor, str) and cursor and cursor not in seen)
            seen.add(cursor)
        raise Problem('format')

    def keys(self):
        for project in self.pages('projects', {'limit': 100}, 'projects', True):
            project_id = project['id']
            check(isinstance(project_id, str) and re.fullmatch(r'[\w-]+', project_id))
            route = 'projects/' + quote(project_id, safe='') + '/api_keys'
            for item in self.pages(route, {'limit': 100}, 'keys', True):
                check(isinstance(item.get('id'), str) and item['id'])
                yield item['id'], item.get('redacted_value', '')


def match_keys(local, remote):
    """앞뒤가 일치하며 양방향으로 유일한 대응만 허용한다. 순서로 추측하지 않는다."""
    matches = {}
    for kid, masked in remote:
        if not isinstance(masked, str):
            continue
        parts = re.split(r'\.{3,}|…+|\*{3,}|•{3,}', masked)
        if len(parts) != 2:
            continue
        prefix, suffix = (s.strip() for s in parts)
        if not prefix.startswith('sk-') or len(suffix) < 3:
            continue
        candidates = [digest for digest, raw in local.items()
                      if raw.startswith(prefix) and raw.endswith(suffix) and len(raw) > len(prefix)+len(suffix)]
        for digest in candidates:
            matches.setdefault(digest, set()).add(kid if len(candidates) == 1 else None)
    return {next(iter(ids)): d for d, ids in matches.items() if len(ids) == 1 and None not in ids}


def aggregate(client, kind, selected, start, today, end):
    # UTC 일별 버킷. 키에 귀속되지 않는 금액이나 사용량을 나누어 배정하지 않는다.
    fields = ('images', 'num_model_requests') if kind == 'images' else ('usd',)
    totals = {k: {period: dict.fromkeys(fields, 0) for period in ('today', 'month')} for k in selected}
    params = dict(start_time=start, end_time=end, bucket_width='1d', limit=31, group_by='api_key_id')
    seen, unassigned, attributed = set(), set(), set()
    for bucket in client.pages(ROUTES[kind], params, kind):
        stamp = bucket['start_time']
        check(type(stamp) is int and start <= stamp < end and stamp % 86400 == 0 and stamp not in seen)
        seen.add(stamp)
        check(isinstance(bucket.get('results'), list))
        periods = ['month', 'today'] if stamp >= today else ['month']
        for item in bucket['results']:
            kid = item.get('api_key_id')
            if not kid:
                unassigned.update(periods)
                continue
            if kid not in totals:
                continue
            if kind == 'images':
                values = {field:item[field] for field in fields}
                check(all(type(v) is int and v >= 0 for v in values.values()))
            else:
                amount = item['amount']
                check(amount['currency'].lower() == 'usd')
                check(type(amount['value']) in (Decimal, int, float) and math.isfinite(amount['value']))
                values = {'usd': Decimal(str(amount['value']))}
            for period in periods:
                attributed.add((kid, period))
                for field, value in values.items():
                    totals[kid][period][field] += value
    # 버킷 누락과 명시적인 빈 버킷을 구별한다.
    result = {}
    for kid, periods in totals.items():
        result[kid] = {}
        for period, values in periods.items():
            first = today if period == 'today' else start
            complete = (all(day in seen for day in range(first, end, 86400))
                        and (period not in unassigned or (kid, period) in attributed))
            result[kid][period] = {k: (float(v) if k == 'usd' else v) if complete else None
                                   for k, v in values.items()}
            result[kid][period]['partial'] = period in unassigned or not complete
            # 비용 API에서 오늘 버킷이 아직 없을 때만 전일까지의 연속된 합계를 따로 제공한다.
            if (kind == 'cost' and period == 'month' and today > start
                    and seen == set(range(start, today, 86400))
                    and (period not in unassigned or (kid, period) in attributed)):
                result[kid][period]['reportedUsd'] = float(values['usd'])
                result[kid][period]['costThrough'] = datetime.fromtimestamp(today-1, timezone.utc).date().isoformat()
    return result


def report(client, local, now):
    selected = match_keys(local, client.keys())
    today = now - now % 86400
    start = int(datetime.fromtimestamp(today, timezone.utc).replace(day=1).timestamp())
    check(now > today, 'network')
    check(selected, 'unmatched')
    images = aggregate(client, 'images', selected, start, today, now)
    costs = aggregate(client, 'cost', selected, start, today, now)
    rows = {}
    for kid, digest in selected.items():
        row = {}
        for period in ('today', 'month'):
            i, c = images[kid][period], costs[kid][period]
            row[period] = dict(images=i['images'], requests=i['num_model_requests'], usd=c['usd'],
                               partial=i['partial'] or c['partial'])
            if 'reportedUsd' in c:
                row[period].update(reportedUsd=c['reportedUsd'], costThrough=c['costThrough'])
        rows[digest] = row
    return dict(at=now, rows=rows)


def local_keys(home):
    cpa = CpaClient(Path(read(home/'install.json', {})['cpaPath']))
    salt = bytes.fromhex(read(home/'data/aliases.json', {})['key'])
    local = {}
    api_keys(cpa.request(route='config/api-keys'), salt, local)
    check(local, 'no_keys')
    return local


def load_cache(home):
    file = home/'collector/usage.json'
    return load_json(file) if file.exists() else {}


def write_cache(home, data):
    publish(home/'collector/usage.json', data)


def annotation(note):
    check(isinstance(note, str), 'annotation')
    note = note.replace('\r\n', '\n').strip()
    check(not contains_private_text(note), 'private_text')
    check(len(note.encode('utf-16-le')) <= 320, 'annotation')
    return note


def recorded_balance(command, previous, now):
    # 수동 확인값이다. 지연 집계된 비용을 임의로 빼거나 메모 편집 때 확인 시각을 바꾸지 않는다.
    if 'balance' not in command:
        return previous
    value = command['balance']
    if value == '':
        return None
    check(isinstance(value, str) and re.fullmatch(r'-?\d{1,10}(?:\.\d{1,6})?', value), 'balance')
    return dict(usd=float(value), recordedAt=now)


def summary(cache, vault):
    rows = []
    for n in SLOTS:
        info = vault.describe(n)
        if info is None:
            continue
        try:
            note = annotation(info[0])
        except Problem:
            note = ''
        state = cache.get(str(n), {})
        rows.append(dict(slot=n, note=note, balance=state.get('balance'), modified=info[1], at=state.get('at'),
                         checked=state.get('checked'), error=state.get('error'), matched=len(state.get('rows', {}))))
    return rows


def is_due(state, now):
    checked = state.get('checked', 0)
    wait = RETRY if state.get('error') in ('network', 'no_keys') else INTERVAL
    return not 0 <= now-checked < wait or checked//86400 != now//86400


def perform(home, vault, command, fetch_local=local_keys, client=OpenAI, clock=time.time):
    """호출자는 수집/저장/삭제를 한 번에 하나만 실행한다."""
    action = command['action']
    if action == 'list':
        return {'slots':summary(load_cache(home), vault)}
    now = int(clock())
    slot = command.get('slot')
    if action in ('save', 'annotate', 'remove'):
        check(type(slot) is int and slot in SLOTS, 'input')
        info = vault.describe(slot)
        check((info is not None) == (command.get('replace') is True), 'changed')
        if 'modified' in command:
            check(info and command['modified'] == info[1], 'changed')
        if action != 'remove':
            note = annotation(command.get('note', info[0] if info else ''))
        if action == 'annotate':
            check(info and 'modified' in command, 'changed')
            cache = load_cache(home)
            record = cache.setdefault(str(slot), {})
            balance = recorded_balance(command, record.get('balance'), now)
            vault.annotate(slot, note)
            record['balance'] = balance
            write_cache(home, cache)
            return {'ok':True}
    secrets = {n:v for n in SLOTS if (v := vault.read(n))}
    if action == 'purge':
        for n in secrets:
            vault.delete(n)
        return {}
    cache = load_cache(home)
    old = dict(cache)
    cache = {str(n):cache[str(n)] for n in secrets if str(n) in cache}
    if action == 'auto':
        targets = [n for n in secrets if is_due(cache.get(str(n), {}), now)]
    else:
        check(action in ('save','remove','refresh') and type(slot) is int and slot in SLOTS, 'input')
        name = str(slot)
        check((slot in secrets) == (command.get('replace') is True), 'changed')
        if action == 'remove':
            check(slot in secrets, 'changed')
            cache.pop(name, None)
            write_cache(home, cache)
            vault.delete(slot)
            return {'ok':True}
        if action == 'save':
            balance = recorded_balance(command, None, now)
            value = command.get('secret')
            check(isinstance(value, str) and re.fullmatch(r'sk-admin-[A-Za-z0-9_-]{12,1100}', value), 'input')
            check(all(n == slot or v != value for n, v in secrets.items()), 'duplicate')
            secrets[slot] = value
        check(slot in secrets, 'changed')
        targets = [slot]
    if not targets:
        if cache != old:
            write_cache(home, cache)
        return {'ok':True}
    try:
        local = fetch_local(home)
    except Exception as e:
        if action == 'save':
            raise Problem('no_keys') from e
        local = {}
    for n in targets:
        name = str(n)
        try:
            check(local, 'no_keys')
            result = report(client(secrets[n]), local, now)
            check(not any(set(result['rows']).intersection(entry.get('rows', {}))
                          for other,entry in cache.items() if other != name), 'duplicate')
            result['checked'] = now
        except Exception as exc:
            code = str(exc) if isinstance(exc, Problem) else 'format'
            if action == 'save':
                raise Problem(code) from None
            # 사용자가 적은 잔액은 조회 결과가 아니다. 어느 연결의 것인지 남겨 조회에 실패해도 사라지지 않게 한다.
            before = cache.get(name, {})
            result = {'error':code, 'checked':now, 'linked':sorted(before.get('rows') or before.get('linked') or [])}
        if action == 'save':
            # 교체 전 검증에 실패하면 이전 키와 수집 결과를 유지한다.
            cache.pop(name, None)
            write_cache(home, cache)
            vault.write(n, secrets[n], note)
        else:
            balance = cache.get(name, {}).get('balance')
        # 메모는 관리 화면에만 보인다. 조회 서버가 읽는 이 파일에는 적지 않는다.
        result['balance'] = balance
        cache[name] = result
        write_cache(home, cache)
    return {'ok':True}


def execute(home, command):
    import msvcrt
    vault = Vault(home)
    if command['action'] == 'list':
        return perform(home, vault, command)
    with (home/'collector/usage.lock').open('a+b') as lock:
        lock.seek(0)
        try:
            # 자동 조회와 겹쳤을 때 사용자가 누른 명령은 끝나기를 기다린다. LK_LOCK은 1초 간격으로 10번 시도한다.
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK if command['action'] == 'auto' else msvcrt.LK_LOCK, 1)
        except OSError:
            raise Problem('busy') from None
        return perform(home, vault, command)


if __name__ == '__main__':
    try:
        result = execute(Path(sys.argv[1]).resolve(), json.loads(sys.stdin.buffer.read(8192)))
    except Problem as e:
        result = {'error': str(e)}
    except Exception:
        result = {'error': 'local'}
    print(json.dumps(result, allow_nan=False))
