import hashlib
import unittest
from datetime import datetime, timezone
from pathlib import Path
import sys
import json
import math
import sqlite3
from contextlib import closing
import subprocess
import tempfile
from unittest.mock import call, patch
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from account_links import AccountLinks, api_keys, digest_of
from collector import CATCH_UP, RETRY, SPACING, Pace, ask, collect, cycle, main, shown, wait
from cpa_client import SIGNED_OUT, CpaClient, client_names
from private_text import memo, memo_issue
from quota_rules import DUE, IDLE, PERIOD, SETTLE, windows, iso, plan_of, last_used, next_retry, wait_for
from recent_activity import activity_worker, read_activity

NOW = 1800000000
CLAUDE = dict(id='hidden@example.com', provider='claude', disabled=False, auth_index='private', account_type='oauth')
CODEX = dict(CLAUDE, id='x',provider='codex')
W = dict(kind='weekly', used_percent=35, observed_at=iso(NOW), resets_at=iso(NOW+86400))
F = dict(W, kind='five_hour')


def write_history(db, rows):
    with closing(sqlite3.connect(db)) as writer:
        writer.execute('CREATE TABLE usage_events(auth_index TEXT, timestamp_ms INTEGER, latency_ms INTEGER,'
                       ' model TEXT, user_agent TEXT)')
        writer.executemany('INSERT INTO usage_events VALUES(?,?,?,?,?)', rows)
        writer.commit()


def busy_history(db):
    keys = {str(i): f'{i + 1:064x}' for i in range(8)}
    # 200분에 걸쳐 240ms마다 한 건씩 끝난다. 마지막 60초에는 250건이다.
    write_history(db, ((str(i % 8), NOW * 1000 - i * 240, None, 'prefix/model', 'codex_cli_rs/1.0.0 (Windows 11; x86_64) unknown')
                       for i in range(50_000)))
    return keys


class Check(unittest.TestCase):
    def run_collect(self, files, prev=None, code=200, found=(W,F)):
        self.count = 0
        def lookup(a):
            self.count += 1
            return (list(found) if code == 200 else []),code
        rows, due = collect(files, prev or [], b'x'*32, NOW)
        for account, row in due:
            if row.get('limitedUntil', 0) <= NOW:
                ask(account, row, rows, NOW, lookup)
        return rows

    def known(self, account, rows):
        return [dict(digest=digest_of(account,b'x'*32),provider=account['provider'],windows=rows,answeredAt=NOW)]

    def test_first_and_next_cycle(self):
        rows=self.run_collect([CLAUDE,CODEX])
        self.assertEqual(self.count,2)
        self.assertEqual(len(rows[0]['windows']),2)
        self.assertNotIn('hidden',json.dumps(rows))
        self.assertNotIn('private',json.dumps(rows))
        self.run_collect([CLAUDE,CODEX],prev=rows)
        self.assertEqual(self.count,0)

    def test_skip_disabled_and_fresh(self):
        self.run_collect([CLAUDE,dict(CODEX,disabled=True)], self.known(CLAUDE,[W,F]))
        self.assertEqual(self.count,0)
        self.run_collect([CLAUDE], self.known(CLAUDE,[W,dict(F,resets_at=iso(NOW-1))]))
        self.assertEqual(self.count,1)

    def test_cooldown_of_the_whole_account(self):
        def until(*rows): return self.run_collect([dict(CLAUDE,cooldowns=list(rows))])[0]['cooldownUntil']
        block=lambda s,scope='credential': dict(scope=scope,reason='quota',retry_at=datetime.fromtimestamp(NOW+s,timezone.utc).strftime('%Y-%m-%dT%H:%M:%S.123456789Z'))
        self.assertEqual(until(block(60),block(600)),iso(NOW+600.123))
        self.assertIsNone(until(block(600,'model')))
        self.assertIsNone(until(block(-60)))
        for broken in (None,{},['x'],[{'scope':'credential'}],[dict(scope='credential',retry_at='soon')]):
            self.assertIsNone(self.run_collect([dict(CLAUDE,cooldowns=broken)])[0]['cooldownUntil'])
        self.assertIsNone(self.run_collect([CLAUDE])[0]['cooldownUntil'])

    def test_rate_limit(self):
        rows=self.run_collect([CLAUDE,dict(CLAUDE,id='y')], code=429)
        self.assertEqual(self.count,1)
        self.run_collect([CLAUDE],prev=rows)
        self.assertEqual(self.count,0)

    def test_plan(self):
        c=lambda org,limit: plan_of(dict(provider='claude',organization_type=org,rate_limit_tier=limit))
        self.assertEqual(c('claude_max','default_claude_max_20x'),'max_20x')
        self.assertEqual(c('claude_max','default_claude_max_5x'),'max_5x')
        self.assertEqual(c('claude_max',None),'max')
        self.assertEqual(c('claude_ultra',None),'ultra')
        self.assertEqual(c('claude_pro','default_claude_ai'),'pro')
        self.assertEqual(c('claude_team','default_claude_max_5x'),'team')
        self.assertIsNone(c('','default_claude_ai'))
        self.assertIsNone(c('someone@example.com','x'))
        # A plan without a name here is still what the provider said.
        self.assertEqual(c('claude_studio',None),'studio')
        x=dict(provider='codex',id_token={'plan_type':'team'})
        self.assertEqual(plan_of(x),'team')
        self.assertEqual(plan_of(dict(x,quota={'signals':{'X-Codex-Plan-Type':'pro'}})),'pro')
        for plan in ('prolite','promax','self_serve_business_usage_based'):
            self.assertEqual(plan_of(dict(provider='codex',id_token={'plan_type':plan})),plan)
        self.assertIsNone(plan_of(dict(provider='codex',id_token={'plan_type':'a@example.com'})))
        self.assertEqual(self.run_collect([dict(CLAUDE,organization_type='claude_pro')])[0]['plan'],'pro')

    def test_priority_use_and_note(self):
        import time
        start=NOW//600*600
        label=lambda t: '-'.join(time.strftime('%H:%M',time.localtime(x)) for x in (t,t+600))
        make=lambda *counts: dict(recent_requests=[dict(time=label(start-600*(len(counts)-1-i)),success=n,failed=0) for i,n in enumerate(counts)])
        self.assertEqual(last_used(make(0,5,3),NOW),iso(min(NOW,start+600)))
        self.assertEqual(last_used(make(4,0,0),NOW),iso(start-600))
        self.assertIsNone(last_used(make(0,0,0),NOW))
        # Without a date, buckets from another moment must not become a guess.
        self.assertIsNone(last_used(make(0,5,3),NOW+3600))
        for broken in ({},dict(recent_requests=[]),dict(recent_requests=['x']),dict(recent_requests=None)):
            self.assertIsNone(last_used(broken,NOW))
        self.assertEqual(memo(' team '),'team')
        self.assertEqual(memo('line \r\n break'),'line break')
        for unsafe,why in (('x'*41,'long'),('sk-abcdefghijkl','private'),('sk-'+'a'*50,'private'),(5,None),(None,None),('',None)):
            self.assertEqual((memo(unsafe),memo_issue(unsafe)),(None,why))
        row=self.run_collect([dict(CLAUDE,priority=7,note='me@example.com')])[0]
        self.assertEqual((row['priority'],row['note'],row['usedAt']),(7,'me@example.com',None))
        self.assertEqual(self.run_collect([dict(CLAUDE,priority=True)])[0]['priority'],0)

    def test_private_text_examples_for_cpa_notes(self):
        cases = json.loads(Path(__file__).with_name('private-text.json').read_text('utf8'))
        for case in cases:
            with self.subTest(text=case['text']):
                text = case['text']
                allowed = text and not case['private']
                self.assertEqual(memo(text), text if allowed else None)
        self.assertEqual(memo('첫 줄\n둘째 줄'), '첫 줄 둘째 줄')

    def test_inventory_is_published_as_one_snapshot(self):
        links = AccountLinks()
        key = b'x'*32
        initial = links.snapshot()
        links.replace([CLAUDE], key)
        first = links.snapshot()
        other = dict(CODEX, auth_index='b')
        links.replace([other], key)
        self.assertIsNone(initial)
        self.assertEqual(first, {CLAUDE['auth_index']: digest_of(CLAUDE, key)})
        self.assertEqual(links.snapshot(), {'b': digest_of(other, key)})
        with self.assertRaises(TypeError):
            first['b'] = 'new'

    @patch('recent_activity.time.time_ns', lambda: NOW * 1_000_000_000)
    def test_activity_preserves_file_until_inventory_even_if_empty(self):
        links = AccountLinks()
        key = b'x'*32
        with tempfile.TemporaryDirectory() as tmp, patch('recent_activity.read_activity', return_value=({}, [], None)) as read_db, \
                patch('recent_activity.time.sleep') as sleep:
            home = Path(tmp)
            target = home/'collector/activity.json'
            target.parent.mkdir()
            saved = json.dumps({'at': iso(NOW - 5), 'accounts': {digest_of(CLAUDE, key): iso(NOW)}}).encode()
            target.write_bytes(saved)
            snapshots = []
            def tick(_):
                snapshots.append(target.read_bytes())
                if len(snapshots) == 3:
                    read_db.side_effect = OSError
                    links.replace([], key)
                if len(snapshots) == 4:
                    raise StopIteration
            sleep.side_effect = tick
            with self.assertRaises(StopIteration):
                activity_worker(home, home/'unused-cpa', links)
            self.assertEqual(snapshots[:3], [saved] * 3)
            self.assertEqual(json.loads(snapshots[3]), {'at': iso(NOW), 'accounts': {}, 'routes': [], 'clients': None})
            read_db.assert_not_called()

    @patch('recent_activity.time.time_ns', lambda: NOW * 1_000_000_000)
    def test_activity_counts_db_failures_only_after_inventory(self):
        links = AccountLinks()
        with tempfile.TemporaryDirectory() as tmp, patch('recent_activity.read_activity', side_effect=OSError) as read_db, \
                patch('recent_activity.publish') as write, patch('recent_activity.time.sleep') as sleep:
            home = Path(tmp)
            counts = []
            def tick(_):
                counts.append(write.call_count)
                if len(counts) == 3:
                    links.replace([CLAUDE], b'x'*32)
                if len(counts) == 6:
                    raise StopIteration
            sleep.side_effect = tick
            with self.assertRaises(StopIteration):
                activity_worker(home, home/'unused-cpa', links)
            self.assertEqual(counts, [0, 0, 0, 0, 0, 1])
            self.assertEqual(read_db.call_count, 3)
            write.assert_called_once_with(home/'collector/activity.json', {'at': iso(NOW), 'accounts': None, 'routes': None, 'clients': None})

    def test_activity_thread_keeps_last_result_through_two_failures(self):
        links = AccountLinks()
        key = b'x'*32
        links.replace([CLAUDE], key)
        accounts = {digest_of(CLAUDE, key): iso(NOW)}
        routes = [dict(runtime='pi', model=None, digest=digest_of(CLAUDE, key), client=None, completed=1, lastAt=iso(NOW))]
        used = (accounts, routes, None)
        reads = [used, OSError(), OSError(), OSError(), OSError(), used]
        with tempfile.TemporaryDirectory() as tmp, patch('recent_activity.read_activity', side_effect=reads), \
                patch('recent_activity.publish') as write, patch('recent_activity.time.sleep') as sleep, \
                patch('recent_activity.time.time_ns', lambda: (NOW + 15 * sleep.call_count) * 1_000_000_000), \
                patch('recent_activity.time.monotonic', lambda: 15 * sleep.call_count):
            home = Path(tmp)
            target = home/'collector/activity.json'
            sleep.side_effect = [None] * (len(reads) - 1) + [StopIteration]
            with self.assertRaises(StopIteration):
                activity_worker(home, home/'unused-cpa', links)
            self.assertEqual(write.call_args_list, [
                call(target, {'at': iso(NOW), 'accounts': accounts, 'routes': routes, 'clients': None}),
                call(target, {'at': iso(NOW + 45), 'accounts': None, 'routes': None, 'clients': None}),
                call(target, {'at': iso(NOW + 75), 'accounts': accounts, 'routes': routes, 'clients': None}),
            ])
            self.assertEqual(sleep.call_args_list, [call(5)] * len(reads))

    def test_activity_renews_unchanged_only_after_a_successful_read(self):
        links = AccountLinks()
        key = b'x'*32
        links.replace([CLAUDE], key)
        accounts = {digest_of(CLAUDE, key): iso(NOW)}
        routes = [dict(runtime='pi', model=None, digest=digest_of(CLAUDE, key), client=None, completed=1, lastAt=iso(NOW))]
        used = (accounts, routes, None)
        offsets = [0, 5, 14, 15, 29, 30, 35, 49, 50]
        reads = [OSError() if t == 30 else used for t in offsets]
        with tempfile.TemporaryDirectory() as tmp, patch('recent_activity.read_activity', side_effect=reads), \
                patch('recent_activity.publish') as write, patch('recent_activity.time.sleep') as sleep, \
                patch('recent_activity.time.time_ns', lambda: (NOW + offsets[sleep.call_count]) * 1_000_000_000), \
                patch('recent_activity.time.monotonic', lambda: offsets[sleep.call_count]):
            home = Path(tmp)
            sleep.side_effect = [None] * (len(reads) - 1) + [StopIteration]
            with self.assertRaises(StopIteration):
                activity_worker(home, home/'unused-cpa', links)
            self.assertEqual(write.call_args_list, [
                call(home/'collector/activity.json', {'at': iso(NOW + t), 'accounts': accounts, 'routes': routes, 'clients': None})
                for t in (0, 15, 35, 50)
            ])

    def test_management_key_is_read_for_each_request(self):
        with tempfile.TemporaryDirectory() as tmp, patch('cpa_client.owner_ok', return_value=True) as owner, \
                patch('cpa_client.http.client.HTTPConnection') as http:
            folder = Path(tmp)
            config = folder / 'config.toml'
            con = http.return_value
            con.getresponse.return_value.status = 200
            con.getresponse.return_value.read.return_value = b'{}'
            client = CpaClient(folder)
            for value in ('sample-one', 'sample-two'):
                config.write_text(f'management-secret-key = "{value}"\n', 'utf8')
                self.assertEqual(client.request(), {})
                owner.assert_called_with(folder)
                self.assertEqual(con.request.call_args.args[3]['Authorization'], 'Bearer ' + value)
            self.assertEqual(owner.call_count, 2)
            owner.return_value = False
            config.unlink()
            with self.assertRaisesRegex(RuntimeError, 'wrong listener'):
                client.request()
            self.assertEqual(con.request.call_count, 2)

    def test_local_failures_are_retried_soon_but_lookups_are_not_repeated(self):
        with tempfile.TemporaryDirectory() as tmp, patch('collector.Thread'), patch('collector.CpaClient') as client, \
                patch('collector.collect', side_effect=ValueError), \
                patch('collector.time.sleep', side_effect=[None, None, StopIteration]) as sleep:
            home = Path(tmp)
            cpa = client.return_value
            (home/'install.json').write_text(json.dumps({'cpaPath': str(home/'unused-cpa')}), 'utf8')
            (home/'data').mkdir()
            (home/'data/aliases.json').write_text('{"key":"00"}', 'utf8')
            # 두 번째 회차는 목록을 받은 뒤 실패한다. 세 번째는 CPA가 다시 응답하지 않는다.
            cpa.request.side_effect = [OSError(), {'files': []}, {}, OSError()]
            with patch.object(sys, 'argv', ['collector', '--home', tmp]), self.assertRaises(StopIteration):
                main()
            self.assertEqual(sleep.call_args_list, [call(RETRY), call(PERIOD), call(RETRY)])

    def test_changed_setting_ends_the_wait(self):
        key, api = b'x'*32, {'codex': [{'keys': [{'api-key': 'sk-test'}]}]}
        def waits(*later):
            """How often it slept until each later (files, api keys) answer had been seen or the time was up."""
            clock, answers = [0], iter(later)
            def sleep(s):
                clock[0] += s
            class Cpa:
                def remarks(self):
                    return {}
                def request(self, route='credentials'):
                    if route == 'credentials':
                        self.now = next(answers, ([CLAUDE], api))
                        if self.now is None:
                            raise OSError
                        return {'files': self.now[0]}
                    return self.now[1]
            with patch('collector.time.monotonic', lambda: clock[0]), patch('collector.time.sleep', side_effect=sleep):
                wait(Cpa(), key, shown([CLAUDE], api_keys(api, key)), 12)
            return clock[0]
        same = ([CLAUDE], api)
        self.assertEqual(waits(), 12)
        busy = dict(CLAUDE, recent_requests=[{'success': 3}], success=9, updated_at='later', quota={'signals': {'a': '1'}})
        self.assertEqual(waits(([busy], api)), 12, 'a request alone changes nothing on the screen')
        # A limit CPA saw in a response header is shown within seconds, not at the next five-minute cycle.
        header = lambda used: dict(CLAUDE, quota=dict(observed_at=iso(NOW), signals={'Anthropic-Ratelimit-Unified-5h-Utilization': used}))
        self.assertEqual(waits(([header('0.2')], api)), 5)
        self.assertEqual(waits(([dict(CLAUDE, disabled=True)], api)), 5)
        for change in (dict(priority=2), dict(note='n'), dict(last_refresh='2026-12-28T05:15:31Z'), dict(requires_sign_in=True),
                       dict(cooldowns=[dict(scope='credential', retry_at=iso(NOW+60))])):
            self.assertEqual(waits(same, ([dict(CLAUDE, **change)], api)), 10, change)
        self.assertEqual(waits(([CLAUDE, CODEX], api)), 5)
        self.assertEqual(waits(([CLAUDE], {})), 5)
        # CPA가 잠시 응답하지 않는 것은 설정이 바뀐 것이 아니다.
        self.assertEqual(waits(None, None), 12)
        self.assertEqual(waits(([CLAUDE], None)), 12)

    def test_changed_settings_are_published_before_lookups(self):
        key = b'x'*32
        with tempfile.TemporaryDirectory() as tmp, patch('collector.time.time', lambda: NOW), patch('collector.time.sleep'):
            target = Path(tmp)/'collector/quota.json'
            target.parent.mkdir()
            seen = []
            def lookup(a):
                seen.append(json.loads(target.read_text('utf8'))['accounts'])
                return [W, F], 200
            first = [CLAUDE, dict(CODEX, disabled=True)]
            links = AccountLinks()
            cycle(Path(tmp), (first, [], {}), key, links, lookup, Pace())
            cycle(Path(tmp), ([dict(CLAUDE, priority=7), CODEX, dict(CLAUDE, id='g', provider='gemini')], None, None), key, links, lookup, Pace())
            self.assertEqual(len(seen), 2)
            self.assertEqual([(a['disabled'], a['priority'], len(a['windows'])) for a in seen[1]], [(False, 7, 2), (False, 0, 0)])
            saved = json.loads(target.read_text('utf8'))
            self.assertEqual([len(a['windows']) for a in saved['accounts']], [2, 2])
            # The manager says what its lists leave out.
            self.assertEqual((saved['unsupported'], saved['apiKeysRead']), (1, False))

    def test_lookups_are_spread_out(self):
        key, clock, asked = b'x'*32, [NOW], []
        def lookup(a):
            asked.append((clock[0], a['id']))
            return [dict(W, observed_at=iso(clock[0])), dict(F, observed_at=iso(clock[0]))], 200
        accounts = [dict(CLAUDE, id=str(i), auth_index=str(i)) for i in range(6)]
        # Due together, but none of them for long. This is what an ordinary day looks like.
        old = [dict(self.known(a, [dict(W, observed_at=iso(NOW-DUE-20*i))])[0]) for i, a in enumerate(accounts)]
        with tempfile.TemporaryDirectory() as tmp, patch('collector.time.time', lambda: clock[0]):
            target = Path(tmp)/'collector/quota.json'
            target.parent.mkdir()
            target.write_text(json.dumps({'accounts': old, 'apiKeys': []}), 'utf8')
            links, pace = AccountLinks(), Pace()
            while clock[0] < NOW + 2*DUE:
                delay = cycle(Path(tmp), (accounts, [], {}), key, links, lookup, pace)
                self.assertGreaterEqual(delay, 1)
                clock[0] += min(delay, 5)  # A changed setting may start a cycle early. It must not start a lookup early.
        self.assertEqual([i for _, i in asked[:6]], ['5', '4', '3', '2', '1', '0'])
        gaps = [b[0] - a[0] for a, b in zip(asked, asked[1:])]
        self.assertGreaterEqual(min(gaps), SPACING[0])
        self.assertLessEqual(max(gaps[:5]), SPACING[1] + 5)
        # Spread once, they stay spread, and nobody is asked twice within one period.
        self.assertEqual(len(asked), 12)

    def test_catching_up_after_the_pc_was_off(self):
        key = b'x'*32
        accounts = [dict(CLAUDE, id=str(i), auth_index=str(i)) for i in range(12)]
        def run(online_after, length):
            """Seconds after the start at which each lookup was sent, with the account."""
            clock, asked = [NOW], []
            def lookup(a):
                asked.append((clock[0] - NOW, a['id']))
                clock[0] += 1
                if clock[0] < NOW + online_after:
                    raise OSError
                return [dict(w, observed_at=iso(clock[0]), resets_at=iso(NOW+86400)) for w in (W, F)], 200
            # The first account has never been seen. The rest were current when the PC was turned off.
            old = [self.known(a, [dict(W, observed_at=iso(NOW-8*3600-i))])[0] for i, a in enumerate(accounts[1:])]
            with tempfile.TemporaryDirectory() as tmp, patch('collector.time.time', lambda: clock[0]):
                target = Path(tmp)/'collector/quota.json'
                target.parent.mkdir()
                target.write_text(json.dumps({'accounts': old, 'apiKeys': []}), 'utf8')
                links, pace = AccountLinks(), Pace()
                while clock[0] < NOW + length:
                    clock[0] += min(cycle(Path(tmp), (accounts, [], {}), key, links, lookup, pace), 5)
            return asked
        asked = run(0, 3*DUE)
        first = asked[:12]
        self.assertEqual((first[0][1], len({i for _, i in first})), ('0', 12))
        self.assertLess(first[-1][0], 12*(CATCH_UP[1]+1))
        # The burst does not come back: from the next round on they are apart again, and nobody is asked early.
        gaps = [b[0] - a[0] for a, b in zip(asked[12:], asked[13:])]
        self.assertGreaterEqual(min(gaps), SPACING[0])
        self.assertLessEqual(len(asked), 36)
        # Without a connection it keeps the usual distance, then recovers in minutes instead of an hour.
        asked = run(90, 900)
        self.assertGreaterEqual(min(b[0] - a[0] for a, b in zip(asked, asked[1:]) if a[0] < 85), SPACING[0])
        done = {i: t for t, i in asked if t >= 89}
        self.assertEqual(len(done), 12)
        self.assertLess(max(done.values()), 420)

    def test_unused_account_is_asked_every_two_hours(self):
        import time
        def counts(*n, at=NOW):
            start=at//600*600
            label=lambda t: '-'.join(time.strftime('%H:%M',time.localtime(x)) for x in (t,t+600))
            return dict(CODEX,recent_requests=[dict(time=label(start-600*(len(n)-1-i)),success=c,failed=0) for i,c in enumerate(n)])
        def asks(account,age,**old):
            rows=[dict(w,observed_at=iso(NOW-age)) for w in (W,F)]
            self.row=self.run_collect([account],[dict(self.known(account,rows)[0],**old)])[0]
            return self.count
        unused=counts(*[0]*20)
        self.assertEqual([asks(unused,age) for age in (DUE,IDLE-1,IDLE)],[0,0,1])
        asks(unused,DUE); self.assertTrue(self.row['idle'])
        # A request since the value was observed brings the short interval back. A request before it does not.
        self.assertEqual((asks(counts(0,0,1),DUE),asks(counts(*[1]+[0]*19),DUE)),(1,0))
        # CPA forgets its counts when it restarts. The use seen before still counts.
        self.assertEqual(asks(unused,DUE,lastUse=NOW-60),1)
        # Counts that are missing or from another moment prove nothing.
        self.assertEqual((asks(CODEX,DUE),asks(counts(0,0,at=NOW+3600),DUE)),(1,1))
        # A reset is still followed at once.
        self.run_collect([unused],self.known(unused,[W,dict(F,resets_at=iso(NOW-1))]))
        self.assertEqual(self.count,1)
        week=dict(W,observed_at=iso(NOW-IDLE+40),resets_at=None)
        self.assertEqual((wait_for([week],NOW,True),wait_for([week],NOW)),(40,PERIOD))

    def test_busy_account_is_still_asked_once_a_day(self):
        known = lambda s: [dict(self.known(CLAUDE, [W, F])[0], answeredAt=NOW-s)]
        for age, times in ((86399, 0), (86400, 1)):
            self.run_collect([CLAUDE], known(age))
            self.assertEqual(self.count, times)

    def test_revoked_login_until_it_changes_or_works(self):
        key = b'x'*32
        def run(account, prev, answer):
            asked = []
            def lookup(a):
                asked.append(a)
                return answer
            rows, due = collect([account], prev, key, NOW)
            for account, row in due:
                ask(account, row, rows, NOW, lookup)
            return rows[0], len(asked)
        login = dict(CODEX, last_refresh='2026-12-28T05:15:31Z')
        ended, _ = run(login, [], ([], SIGNED_OUT))
        self.assertTrue(ended['signIn'])
        self.assertEqual([run(login, [ended], ([W], 200))[0]['signIn'], run(login, [ended], ([W], 200))[1]], [True, 0])
        # A new login is asked about at once.
        again, asked = run(dict(login, last_refresh='2026-12-30T05:15:31Z'), [ended], ([W], 200))
        self.assertEqual((again['signIn'], asked), (False, 1))
        # A request that worked after the failure also proves the login.
        used = dict(login, quota={'observed_at': iso(NOW+1), 'signals': {'x-codex-primary-window-minutes': '10080', 'x-codex-primary-used-percent': '5'}})
        self.assertFalse(run(used, [ended], ([], 0))[0]['signIn'])
        # Any other failure says nothing about the login.
        for code in (0, 401, 500):
            self.assertFalse(run(login, [], ([], code))[0]['signIn'])

    def test_which_answers_mean_a_revoked_login(self):
        with patch.object(CpaClient, 'request') as request:
            account = dict(CODEX, id_token={'chatgpt_account_id': 'a'})
            def code(status, body):
                request.return_value = {'status_code': status, 'body': body}
                return CpaClient(Path('unused')).query(account)
            revoked = {'error': {'code': 'token_revoked', 'message': 'x'}, 'status': 401}
            self.assertEqual(code(401, json.dumps(revoked)), ([], SIGNED_OUT))
            self.assertEqual(code(401, revoked), ([], SIGNED_OUT))
            for body in ('', None, 'html', '[]', '{"error":"x"}', '{"error":{"code":"token_expired"}}', '{"error":null}'):
                self.assertEqual(code(401, body), ([], 401))
            self.assertEqual(code(403, json.dumps(revoked)), ([], 403))

    def test_once_success_starts_no_threads_and_does_not_wait(self):
        with tempfile.TemporaryDirectory() as tmp, patch('collector.Thread') as thread, \
                patch('collector.inventory', return_value=([], [], {})), \
                patch('collector.cycle', return_value=PERIOD) as run, patch('collector.time.sleep') as sleep:
            home = Path(tmp)
            (home/'data').mkdir()
            (home/'data/aliases.json').write_text('{"key":"00"}', 'utf8')
            (home/'install.json').write_text(json.dumps({'cpaPath': str(home/'unused-cpa')}), 'utf8')
            with patch.object(sys, 'argv', ['collector', '--home', tmp, '--once']):
                self.assertEqual(main(), 0)
            run.assert_called_once()
            thread.assert_not_called()
            sleep.assert_not_called()

    def test_isolated_collector_entry(self):
        script = Path(__file__).resolve().parents[1] / 'src/collector.py'
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            args = [sys.executable, '-I', '-B', str(script), '--home', str(home), '--once']
            def invoke():
                result = subprocess.run(args, cwd=home, capture_output=True, text=True, timeout=10)
                self.assertEqual(result.stderr, '')
                return result.returncode, result.stdout.rstrip('\r\n')
            self.assertEqual(invoke(), (2, 'cpaPath is not set. Run scripts\\install.ps1 -CpaPath <EasyCLIProxyAPI folder>'))
            (home/'install.json').write_text(json.dumps({'cpaPath': str(home/'unused-cpa')}), 'utf8')
            (home/'collector').mkdir()
            target = home/'collector/quota.json'
            target.write_bytes(b'{"accounts": []}')
            # 별칭 장부가 없어 네트워크 요청 전에 실패한다.
            self.assertEqual(invoke(), (1, 'CPA snapshot unavailable'))
            self.assertEqual(target.read_bytes(), b'{"accounts": []}')

    def test_recent_use_reads_history_without_touching_it(self):
        keys = {k: c * 64 for k, c in zip(('a', 'b', 'c', 'd', 'old'), 'abcde')}
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            with self.assertRaises(sqlite3.Error):
                read_activity(db, NOW, keys)
            self.assertEqual(list(Path(tmp).iterdir()), [])
            with closing(sqlite3.connect(db)) as owner:
                owner.execute('PRAGMA journal_mode=WAL')
                owner.execute('CREATE TABLE usage_events(auth_index TEXT, timestamp_ms INTEGER, latency_ms INTEGER)')
                owner.executemany('INSERT INTO usage_events VALUES(?,?,?)', [
                    ('a', (NOW-90)*1000, 30000), ('a', (NOW-300)*1000, 1000), ('b', (NOW-5)*1000, 60000),
                    ('c', (NOW-20)*1000, None), ('old', (NOW-13000)*1000, 1), ('', NOW*1000, 0),
                    ('b', (NOW-60)*1000, 60000),
                ])
                owner.commit()
                self.assertEqual(read_activity(db, NOW, keys),
                                 ({keys['a']: iso(NOW-60), keys['b']: iso(NOW), keys['c']: iso(NOW-20)}, None, None))
                owner.execute('INSERT INTO usage_events VALUES(?,?,?)', ('d', NOW*1000, 0))
                owner.commit()
                self.assertEqual(owner.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0], 0)
                self.assertEqual(read_activity(db, NOW, keys)[0][keys['d']], iso(NOW))

    def test_recent_use_ignores_future_ends_before_selecting_latest(self):
        keys = {k: c * 64 for k, c in zip(('mixed', 'future', 'latency', 'edge'), 'abcd')}
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            ms = NOW * 1000
            with closing(sqlite3.connect(db)) as writer:
                writer.execute('CREATE TABLE usage_events(auth_index TEXT, timestamp_ms INTEGER, latency_ms INTEGER)')
                writer.executemany('INSERT INTO usage_events VALUES(?,?,?)', [
                    ('mixed', ms - 3000, 1000), ('mixed', ms + 1000, None),
                    ('future', ms + 1, None), ('latency', ms - 1, 2),
                    ('edge', ms + 10, None), ('edge', ms + 20, 8),
                ])
                writer.commit()
            self.assertEqual(read_activity(db, NOW, keys), ({keys['mixed']: iso(NOW - 2)}, None, None))
            # 종료 직전의 시각도 밀리초로 곱하면 같은 값으로 반올림될 수 있다.
            end = (ms + 28) / 1000
            before = math.nextafter(end, -math.inf)
            self.assertEqual(read_activity(db, before, keys)[0][keys['edge']], iso((ms + 10) / 1000))
            self.assertEqual(read_activity(db, end, keys)[0][keys['edge']], iso(end))

    def test_routes_count_completions_and_ignore_row_order(self):
        ms = NOW * 1000
        a, b = 'a' * 64, 'b' * 64
        keys = {'a': a, 'z': a, 'b': b}
        rows = [
            ('a', ms-60_001, None, 'model', 'codex_exec/1.0.0 (Windows 11; x86_64) unknown'), ('a', ms-60_000, 0, 'model', 'codex_exec/1.0.0 (Windows 11; x86_64) unknown'),
            ('a', ms-59_999, None, 'openai-api/model', 'codex_exec/1.0.0 (Windows 11; x86_64) unknown'),
            ('z', ms-11_999_999, 11_999_994, 'ibtest/model', 'codex-tui/1.0.0 (Windows 11; x86_64) unknown'),
            # 200분보다 먼저 시작한 요청은 계정 시각과 경로 모두에서 읽지 않는다.
            ('z', ms-12_000_000, 12_000_000, 'model', 'codex-tui/1.0.0 (Windows 11; x86_64) unknown'),
            ('a', ms-300_000, 300_000, 'model', 'Codex Desktop/1.0.0 (Windows 11; x86_64) unknown'),
            ('z', ms-5, 6, 'model', 'codex_exec/1.0.0 (Windows 11; x86_64) unknown'), ('a', ms+1, None, 'model', 'codex_exec/1.0.0 (Windows 11; x86_64) unknown'),
            ('b', ms-3, 1, 'other/model', 'codex_cli_rs/1.0.0 (Windows 11; x86_64) unknown'), ('a', ms-2000, None, 'Bad Model', 'pi/1'),
            ('a', ms-4000, 1000, 'prefix/', 'pi (test)'), ('z', ms-500, None, 'model', 'pipeline/1'),
            ('unmapped', ms, None, 'other-model', 'image-bridge/1'),
        ]
        expected = [
            dict(runtime=None, model='model', digest=a, client=None, completed=1, lastAt=iso(NOW-.5)),
            dict(runtime='codex', model='model', digest=a, client=None, completed=3, lastAt=iso(NOW)),
            dict(runtime='codex', model='model', digest=b, client=None, completed=1, lastAt=iso(NOW-.002)),
            dict(runtime='pi', model=None, digest=a, client=None, completed=2, lastAt=iso(NOW-2)),
        ]
        with tempfile.TemporaryDirectory() as tmp:
            for i, events in enumerate((rows, reversed(rows))):
                db = Path(tmp) / f'{i}.db'
                write_history(db, events)
                # 실패와 취소도 이미 끝난 요청이다.
                with closing(sqlite3.connect(db)) as writer:
                    writer.execute('ALTER TABLE usage_events ADD COLUMN status TEXT')
                    writer.execute("UPDATE usage_events SET status='failed' WHERE latency_ms IS NULL")
                    writer.execute("UPDATE usage_events SET status='cancelled' WHERE latency_ms IS NOT NULL")
                    writer.commit()
                self.assertEqual(read_activity(db, NOW, keys), ({a: iso(NOW), b: iso(NOW-.002)}, expected, None))
                before = math.nextafter(float(NOW), -math.inf)
                self.assertEqual(read_activity(db, before, keys)[1][1]['lastAt'], iso(NOW-.005))
                self.assertEqual(read_activity(db, NOW+61, keys)[1], [])

    def test_saved_at_matches_both_edges_just_before_a_millisecond(self):
        links = AccountLinks()
        links.replace([CLAUDE], b'x' * 32)
        index = CLAUDE['auth_index']
        digest = links.snapshot()[index]
        ms = NOW * 1000 + 28
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            db = home / 'usage-records' / 'usage.db'
            db.parent.mkdir()
            (home / 'collector').mkdir()
            write_history(db, ((index, end, 0, 'model', 'pi/1') for end in (ms-60_001, ms-60_000, ms)))
            # 다음 밀리초 1ns 전: 파일에 적힌 at 기준으로도 양 끝의 포함 여부가 같아야 한다.
            with patch('recent_activity.time.time_ns', return_value=ms * 1_000_000 - 1), \
                    patch('recent_activity.time.sleep', side_effect=StopIteration), self.assertRaises(StopIteration):
                activity_worker(home, home, links)
            snapshot = json.loads((home / 'collector' / 'activity.json').read_text('utf8'))
            last = iso((ms-60_000) / 1000)
            self.assertEqual(snapshot, {'at': iso((ms-1) / 1000), 'accounts': {digest: last}, 'routes': [
                dict(runtime='pi', model='model', digest=digest, client=None, completed=1, lastAt=last)], 'clients': None})

    def test_route_lower_bound_uses_integer_milliseconds(self):
        # 두 시각의 부동소수점 간격이 다를 때도 정확히 60초 전인 행은 빠진다.
        ms = (2**31) * 1000 + 2
        digest = 'a' * 64
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            write_history(db, (('a', ms + delta, None, 'model', 'pi/1') for delta in (-60_000, -59_999, 0, 1)))
            _, routes, _ = read_activity(db, ms / 1000, {'a': digest})
            self.assertEqual(routes, [dict(runtime='pi', model='model', digest=digest, client=None, completed=2, lastAt=iso(ms / 1000))])

    def test_route_expiry_writes_even_when_last_use_does_not_change(self):
        links = AccountLinks()
        links.replace([CLAUDE], b'x' * 32)
        index = CLAUDE['auth_index']
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            db = home / 'usage-records' / 'usage.db'
            db.parent.mkdir()
            target = home / 'collector' / 'activity.json'
            target.parent.mkdir()
            write_history(db, [(index, (NOW-seconds)*1000, 0, 'model', 'pi/1') for seconds in (55, 0)])
            snapshots = []
            with patch('recent_activity.time.sleep') as sleep, \
                    patch('recent_activity.time.time_ns', lambda: (NOW + 5 * sleep.call_count) * 1_000_000_000), \
                    patch('recent_activity.time.monotonic', lambda: 5 * sleep.call_count):
                def tick(_):
                    snapshots.append(json.loads(target.read_text('utf8')))
                    if len(snapshots) == 3:
                        raise StopIteration
                sleep.side_effect = tick
                with self.assertRaises(StopIteration):
                    activity_worker(home, home, links)
            self.assertEqual([s['routes'][0]['completed'] for s in snapshots], [2, 1, 1])
            self.assertEqual(snapshots[0]['accounts'], snapshots[1]['accounts'])
            self.assertEqual([s['at'] for s in snapshots], [iso(NOW), iso(NOW+5), iso(NOW+5)])

    def test_route_runtime_and_no_raw_user_agent_in_file(self):
        shape = '/0.180.0 (Windows 10.0.26300; x86_64) unknown'
        google = 'google-genai-sdk/1.85.0 gl-go/go1.28-20261220-RC00'
        cases = [
            # 띄운 프로그램이 아니라 실제로 모델을 쓴 도구다.
            ('claude-cli/2.1.0 (external, t3-code, agent-sdk/1) fixture-comment', 'claude-code'),
            ('claude-cli/2.1.0 (external, cli)', 'claude-code'), ('xclaude-cli/1 (external)', None),
            (f'T3 Code{shape} (T3 Code; 0.0.45)', 'codex'), (f'T3 Code{shape} (codex_exec; 0.180.0)', 'codex'),
            (f'madang{shape} (madang; 1.2.3)', 'codex'), (f'codex_cli_rs{shape}', 'codex'),
            ('codex_cli_rs/0.180.0 (Mac OS 15.1.0; arm64) unknown', 'codex'),
            ('codex-tui/0.180.0-alpha.1 (Windows 10.0.26300; x86_64) kitty (codex-tui; 0.180.0-alpha.1)', 'codex'),
            ('T3 Code/0.0.45', None), (f'T3 Code{shape} (T3 Code; 1) fixture-comment', None), (f'a/b{shape}', None),
            (f'{google} cl/1049412699 +0066243b49 X:boringcrypto', 'antigravity'), (f'{google} cl/1049412699', 'antigravity'),
            (google, None), ('google-genai-sdk/1.85.0 gl-node/24', None), (f'{google} cl/x', None),
            ('pi/1', 'pi'), ('pi (test)', 'pi'), ('pipeline/1', None),
            ('deepseek-harness/1 (+https://example.test) dsh-profile/desktop', 'deepseek-harness'),
            ('image-bridge/1', 'image-bridge'), ('Image-Bridge/1', None),
            ('Python-urllib/3', None), ('Mozilla/5.0 (fixture-comment)', None), ('', None), (None, None),
        ]
        links = AccountLinks()
        links.replace([CLAUDE], b'x' * 32)
        index = CLAUDE['auth_index']
        digest = links.snapshot()[index]
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            db = home / 'usage-records' / 'usage.db'
            db.parent.mkdir()
            (home / 'collector').mkdir()
            write_history(db, ((index, NOW*1000, None, f'case-{i}', agent) for i, (agent, _) in enumerate(cases)))
            with closing(sqlite3.connect(db)) as writer:
                writer.execute('INSERT INTO usage_events VALUES(?,?,?, ?,CAST(? AS TEXT))',
                               (index, NOW*1000, 0, 'broken-text', b'fixture-comment-\xff'))
                writer.commit()
            with patch('recent_activity.time.sleep', side_effect=StopIteration), \
                    patch('recent_activity.time.time_ns', side_effect=[NOW * 1_000_000_000]) as clock, self.assertRaises(StopIteration):
                activity_worker(home, home, links)
            clock.assert_called_once_with()
            raw = (home / 'collector' / 'activity.json').read_text('utf8')
            for agent, _ in cases:
                if agent:
                    self.assertNotIn(agent, raw)
            self.assertNotIn('fixture-comment', raw)
            saved = json.loads(raw)
            self.assertEqual((saved['at'], saved['accounts']), (iso(NOW), {digest: iso(NOW)}))
            self.assertEqual({r['model']: r['runtime'] for r in saved['routes']},
                             {**{f'case-{i}': runtime for i, (_, runtime) in enumerate(cases)}, 'broken-text': None})

    def test_route_models_use_only_the_valid_suffix(self):
        cases = [('openai-api/ibtest/gpt-6.2-astra', 'gpt-6.2-astra'), ('0', '0'), ('a'*64, 'a'*64),
                 ('a'*65, None), ('Bad', 'Bad'), (' prefix', None), ('a_b', 'a_b'), ('gpt-6(high)', 'gpt-6(high)'), ('me@example.com', None), ('sk-abcdefghijkl', None), ('x/a\n', None),
                 ('x/', None), ('.model', None), ('-model', None), ('모델', None), (None, None)]
        keys = {str(i): f'{i + 1:064x}' for i in range(len(cases))}
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            write_history(db, ((str(i), NOW*1000, 0, model, None) for i, (model, _) in enumerate(cases)))
            _, routes, _ = read_activity(db, NOW, keys)
            self.assertEqual({r['digest']: r['model'] for r in routes},
                             {keys[str(i)]: result for i, (_, result) in enumerate(cases)})

    def test_routes_and_last_use_share_one_database_snapshot(self):
        ms, digest = NOW * 1000, 'a' * 64
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            write_history(db, [])
            connect = sqlite3.connect
            with closing(connect(db)) as writer:
                writer.execute('PRAGMA journal_mode=WAL')
                writer.execute('INSERT INTO usage_events VALUES(?,?,?,?,?)', ('a', ms-1000, 0, 'model', 'pi/1'))
                writer.commit()
                changed = []

                class Reader(sqlite3.Connection):
                    def execute(self, sql, *args):
                        cursor = super().execute(sql, *args)
                        if not changed and sql.lstrip().startswith('SELECT'):
                            writer.execute('INSERT INTO usage_events VALUES(?,?,?,?,?)', ('a', ms, 0, 'model', 'pi/2'))
                            writer.commit()
                            changed.append(True)
                        return cursor

                with patch('recent_activity.sqlite3.connect',
                           side_effect=lambda *a, **kw: connect(*a, factory=Reader, **kw)) as opened:
                    accounts, routes, _ = read_activity(db, NOW, {'a': digest})
                opened.assert_called_once_with(db.as_uri() + '?mode=ro&readonly_shm=1', uri=True, timeout=1)
                self.assertTrue(changed)
                self.assertEqual((accounts[digest], routes[0]['lastAt'], routes[0]['completed']),
                                 (iso(NOW-1), iso(NOW-1), 1))
                accounts, routes, _ = read_activity(db, NOW, {'a': digest})
                self.assertEqual((accounts[digest], routes[0]['lastAt'], routes[0]['completed']),
                                 (iso(NOW), iso(NOW), 2))
                self.assertEqual(writer.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0], 0)

    def test_missing_route_column_is_not_a_locked_database(self):
        keys = {'a': 'a' * 64}
        with tempfile.TemporaryDirectory() as tmp:
            for col in ('model', 'user_agent'):
                db = Path(tmp) / f'{col}.db'
                with closing(sqlite3.connect(db)) as writer:
                    writer.execute(f'CREATE TABLE usage_events(auth_index, timestamp_ms, latency_ms, {col})')
                    writer.execute("INSERT INTO usage_events VALUES('a', ?, NULL, NULL)", (NOW*1000,))
                    writer.commit()
                    self.assertEqual(read_activity(db, NOW, keys), ({keys['a']: iso(NOW)}, None, None))
                    if col == 'model':
                        writer.execute('BEGIN EXCLUSIVE')
                        with self.assertRaises(sqlite3.OperationalError):
                            read_activity(db, NOW, keys)
                        writer.rollback()
                        self.assertEqual(read_activity(db, NOW, keys), ({keys['a']: iso(NOW)}, None, None))

    def test_generated_route_columns_are_readable(self):
        digest = 'a' * 64
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            with closing(sqlite3.connect(db)) as writer:
                writer.execute('CREATE TABLE usage_events(auth_index, timestamp_ms, latency_ms, m, u,'
                               ' model TEXT AS (m) STORED, user_agent TEXT AS (u) VIRTUAL)')
                writer.execute('INSERT INTO usage_events(auth_index, timestamp_ms, latency_ms, m, u)'
                               " VALUES('a', ?, NULL, 'prefix/model', 'pi/1')", (NOW * 1000,))
                writer.commit()
            self.assertEqual(read_activity(db, NOW, {'a': digest}), ({digest: iso(NOW)}, [
                dict(runtime='pi', model='model', digest=digest, client=None, completed=1, lastAt=iso(NOW))], None))

    def test_routes_in_50000_events_over_200_minutes(self):
        with tempfile.TemporaryDirectory() as tmp:
            db = Path(tmp) / 'usage.db'
            keys = busy_history(db)
            accounts, routes, _ = read_activity(db, NOW, keys)
            self.assertEqual(len(accounts), 8)
            self.assertEqual({r['digest']: r['completed'] for r in routes},
                             {keys[str(i)]: (32 if i < 2 else 31) for i in range(8)})

    def test_client_keys_are_told_apart_by_the_name_typed_in_ecpa(self):
        used = lambda key: hashlib.sha256(key.encode()).hexdigest()
        a, b = 'a' * 64, 'b' * 64
        with tempfile.TemporaryDirectory() as tmp:
            home, ms = Path(tmp), NOW * 1000
            config = home / 'config.toml'
            config.write_text('api-keys = [' + ', '.join(f'{{key = "{k}", remark = "{r}"}}' for k, r in (
                ('fixture-one', 'Desk'), ('fixture-two', ' DESK '), ('fixture-idle', 'Unused'), ('fixture-none', ''),
                ('fixture-private', 'sk-abcdefghijkl'))) + ']', 'utf8')
            names = client_names(home)
            self.assertEqual(names, {used('fixture-one'): 'Desk', used('fixture-two'): 'Desk', used('fixture-idle'): 'Unused'})
            db = home / 'usage-records' / 'usage.db'
            db.parent.mkdir()
            (home / 'collector').mkdir()
            with closing(sqlite3.connect(db)) as writer:
                writer.execute('CREATE TABLE usage_events(auth_index, timestamp_ms, latency_ms, model, user_agent, api_key_hash)')
                writer.executemany('INSERT INTO usage_events VALUES(?,?,0,?,?,?)', [
                    ('a', ms-5000, 'model', 'pi/1', used('fixture-one')), ('a', ms-3000, 'model', 'pi/1', used('fixture-two')),
                    ('b', ms-90_000, 'model', 'pi/1', used('fixture-one')), ('a', ms-1000, 'model', 'pi/1', used('fixture-none')),
                    ('a', ms-2000, 'model', 'pi/1', used('fixture-deleted')), ('unmapped', ms, 'model', 'pi/1', used('fixture-one'))])
                writer.commit()
            route = dict(runtime='pi', model='model', digest=a, completed=2)
            expected = ({a: iso(NOW-1), b: iso(NOW-90)},
                        [dict(route, client=None, lastAt=iso(NOW-1)), dict(route, client='Desk', lastAt=iso(NOW-3))],
                        [dict(name='Desk', accounts={a: iso(NOW-3), b: iso(NOW-90)}), dict(name='Unused', accounts={})])
            self.assertEqual(read_activity(db, NOW, {'a': a, 'b': b}, names), expected)
            # 이름을 읽지 못하면 빈 목록이 아니라 모른다고 적는다.
            accounts, routes, clients = read_activity(db, NOW, {'a': a, 'b': b})
            self.assertEqual((accounts, [r['client'] for r in routes], clients), (expected[0], [None], None))
            # 설정 파일이 잠시 깨져도 두 번까지는 이전 이름을 쓰고, 키는 파일에 남기지 않는다.
            links, seen = AccountLinks(), []
            links.replace([], b'x' * 32, {'a': a, 'b': b})
            target = home / 'collector' / 'activity.json'
            def tick(_):
                raw = target.read_text('utf8')
                self.assertNotRegex(raw, 'fixture-|' + used('fixture-one'))
                clients = json.loads(raw)['clients']
                seen.append(clients and [c['name'] for c in clients])
                config.write_text('broken = [', 'utf8')
                if len(seen) == 4:
                    raise StopIteration
            with patch('recent_activity.time.time_ns', lambda: NOW * 1_000_000_000), \
                    patch('recent_activity.time.sleep', side_effect=tick), self.assertRaises(StopIteration):
                activity_worker(home, home, links)
            self.assertEqual(seen, [['Desk', 'Unused']] * 3 + [None])

    def test_reset_is_read_again_immediately(self):
        five=lambda reset: dict(kind='five_hour',used_percent=1,observed_at=iso(NOW),resets_at=iso(reset))
        week=dict(kind='weekly',used_percent=1,observed_at=iso(NOW),resets_at=iso(NOW+90000))
        run=lambda extra: self.run_collect([CLAUDE],found=extra)[0]['retryAt']
        self.assertEqual(run([five(NOW+600),week]),NOW+600+SETTLE)
        self.assertEqual(run([five(NOW+7200),week]),NOW+DUE)
        # The provider still reports the old window: wait a cycle, never a tight loop.
        self.assertEqual(run([five(NOW-1),week]),NOW+PERIOD)
        self.assertEqual(run([]),NOW+3600)
        self.assertEqual([next_retry([],NOW,n)-NOW for n in (1,2,3,7,40)],[60,120,240,3600,3600])
        self.assertEqual(wait_for([five(NOW+60),week],NOW),60+SETTLE)
        self.assertEqual(wait_for([five(NOW-SETTLE),dict(week,resets_at=None)],NOW),PERIOD)
        # Wake when a value comes due, and never spin on one that is already overdue.
        self.assertEqual(wait_for([dict(week,observed_at=iso(NOW-DUE+40))],NOW),40)
        self.assertEqual(wait_for([dict(week,observed_at=iso(NOW-DUE))],NOW),PERIOD)

    def test_each_window_is_judged_on_its_own(self):
        ago=lambda w,s: dict(w,observed_at=iso(NOW-s))
        fable=dict(W,kind='model_weekly',family='fable')
        def asks(account,rows):
            self.run_collect([account],self.known(account,rows))
            return self.count
        # Headers keep the shared windows fresh but never carry the model window.
        self.assertEqual(asks(CLAUDE,[W,F,ago(fable,DUE-5)]),0)
        self.assertEqual(asks(CLAUDE,[W,F,ago(fable,DUE)]),1)
        # Codex can have a five-hour window too. Without one, weekly alone is enough.
        self.assertEqual(asks(CODEX,[W,dict(F,resets_at=iso(NOW-1))]),1)
        self.assertEqual(asks(CODEX,[W]),0)
        self.assertEqual(asks(CLAUDE,[W]),0)
        self.assertEqual(asks(CLAUDE,[W,ago(dict(F,resets_at=iso(NOW-1)),3600)]),0)
        self.assertEqual(asks(CLAUDE,[F]),1)
        # A model the provider stopped reporting is dropped with the next full answer.
        first=self.run_collect([CLAUDE],found=[W,F,fable])
        later=[dict(first[0],retryAt=0,windows=[ago(w,DUE) for w in first[0]['windows']])]
        self.assertEqual({w['kind'] for w in self.run_collect([CLAUDE],prev=later)[0]['windows']},{'weekly','five_hour'})

    def test_block_survives_account_changes(self):
        other=dict(CLAUDE,id='y')
        rows=self.run_collect([CLAUDE,other],code=429)
        self.assertEqual(self.count,1)
        # The account that hit the limit is gone or disabled. The provider stays blocked for the rest.
        for files in ([other],[dict(CLAUDE,disabled=True),other]):
            rows=self.run_collect(files,prev=rows)
            self.assertEqual(self.count,0)
            self.assertTrue(all(r['limitedUntil']==NOW+3600 for r in rows))
        self.run_collect([CODEX],prev=rows)
        self.assertEqual(self.count,1)

    def test_api_keys(self):
        import hashlib, hmac
        K=b'x'*32
        raw='codex:apikey\0sk-test\0https://example.com/v1\0\0\0'
        name='codex:apikey:'+hashlib.sha256(raw.encode()).hexdigest()[:12]
        digest=lambda n: hmac.new(K,('codex\0'+n).encode(),hashlib.sha256).hexdigest()
        g=lambda **k: {'codex':[{'base-url':'https://example.com/v1','keys':[dict({'api-key':'sk-test'},**k)]}]}
        self.assertEqual(api_keys(g(),K),([dict(provider='codex',digest=digest(name),disabled=False,kind='openai-compatible',note=None,noteIssue=None)]))
        self.assertTrue(api_keys(g(**{'excluded-models':['*']}),K)[0]['disabled'])
        self.assertFalse(api_keys(g(**{'excluded-models':['gpt-*']}),K)[0]['disabled'])
        # Settings that do not take part in the name must not drop the connection.
        self.assertEqual(api_keys(g(headers={'a':'b'}),K),api_keys(g(),K))
        twice=g(); twice['codex']*=2
        self.assertEqual(api_keys(twice,K)[1]['digest'],digest(name+'-1'))
        self.assertNotIn('sk-test',json.dumps(api_keys(g(),K)))

    def test_unreadable_remarks_do_not_hide_connections(self):
        from collector import inventory
        with patch.object(CpaClient,'remarks',side_effect=ValueError), \
                patch.object(CpaClient,'request',side_effect=[{'files':[]},{'codex':[{'keys':[{'api-key':'sk-test'}]}]}]):
            self.assertEqual([k['note'] for k in inventory(CpaClient(Path('unused')),b'x'*32)[1]],[None])

    def test_remarks(self):
        with tempfile.TemporaryDirectory() as tmp:
            file=Path(tmp)/'config.toml'
            file.write_text("management-secret-key='x'\n",'utf-8-sig')
            self.assertEqual(CpaClient(Path(tmp)).remarks(),{})
            row='[[api-access-remarks]]\nprovider-section="codex-api-key"\napi-key-hash="%s"\nrecord-hash="%s"\nremark="%s"\n'
            file.write_text(row%('a','1','메인')+row%('b','2','하나')+row%('b','3','둘')+row%('c','4','같음')+row%('c','5','같음'),'utf-8')
            # Two different remarks on one key: which connection each belongs to is unknown.
            self.assertEqual(CpaClient(Path(tmp)).remarks(),{('codex-api-key','a'):'메인',('codex-api-key','c'):'같음'})

    def test_api_kinds(self):
        def entry(n,**k): return dict({'api-key':'sk-%s'%n,'auth_index':'i%s'%n},**k)
        config={'claude':[{'keys':[entry(1)]},{'name':'claude-proxy','base-url':'https://example.com','keys':[entry(2)]}],
                'codex':[{'name':'codex-1','base-url':'https://api.openai.com/v1','keys':[entry(3)]}],
                'gemini':[{'keys':[entry(4)]}],'interactions':[{'keys':[entry(5)]}],
                'vertex':[{'keys':[entry(6,headers={'a':'b'}),entry(7,**{'excluded-models':['*']})]}],
                'xai':[{'keys':[entry(8)]}],'meta':[{'keys':[entry(9)]}],
                'openai-compatibility':[{'name':' coralbricks ','base-url':'https://example.com/v1','keys':[entry(10)]},
                    {'name':'me@example.com','disabled':True,'base-url':'https://example.org','keys':[entry(11)]}],
                'ampcode':[{'keys':[entry(12)]}]}
        by_index={}
        rows=api_keys(config,b'x'*32,by_index=by_index)
        self.assertEqual([r['kind'] for r in rows],['claude','claude-compatible','openai','gemini','gemini','vertex','vertex','xai','meta',
                                                   'openai-compatible','openai-compatible'])
        # CPA names every connection itself. Only the name of an OpenAI compatible provider was typed by the user.
        self.assertEqual({i:r['note'] for i,r in enumerate(rows,1) if r['note']},{10:'coralbricks',11:'me@example.com'})
        # Everything else has a remark in ECPA, found by section and key.
        import hashlib
        remark=lambda n,section,text: ((section+'-api-key',hashlib.sha256(b'sk-%d'%n).hexdigest()),text)
        remarks=dict([remark(1,'claude',' 회사 '),remark(3,'codex','me@example.com'),remark(4,'codex','다른 구역'),remark(6,'vertex',''),
                      remark(7,'vertex','여분'),remark(8,'xai',5),remark(9,'meta','sk-proj-aaaaaaaaaaaa'),remark(10,'openai-compatibility','쓰지 않음')])
        rows=api_keys(config,b'x'*32,remarks=remarks)
        self.assertEqual({i:r['note'] for i,r in enumerate(rows,1) if r['note']},{1:'회사',3:'me@example.com',7:'여분',10:'coralbricks',11:'me@example.com'})
        self.assertEqual([i for i,r in enumerate(rows,1) if r['disabled']],[7,11])
        self.assertEqual(by_index,{'i%d'%i:r['digest'] for i,r in enumerate(rows,1)})
        self.assertEqual(len({r['digest'] for r in rows}),11)

    def test_api_links_survive_failure(self):
        links=AccountLinks()
        links.replace([CLAUDE],b'x'*32,{'api':'d'*64})
        self.assertEqual(links.snapshot()['api'],'d'*64)
        links.replace([],b'x'*32)  # the key list could not be read this time
        self.assertEqual(dict(links.snapshot()),{'api':'d'*64})
        links.replace([],b'x'*32,{})
        self.assertEqual(dict(links.snapshot()),{})

    def test_percent_and_durations(self):
        a=windows('claude',{'Anthropic-Ratelimit-Unified-5h-Utilization':'0.42'},NOW,True)
        self.assertEqual(a[0]['used_percent'],42)
        b=windows('codex',{'rate_limit':{'primary_window':{'limit_window_seconds':604800,'used_percent':0}}},NOW)
        self.assertEqual(b[0]['kind'],'weekly')
        self.assertEqual(b[0]['used_percent'],0)
        self.assertEqual(windows('codex',{'rate_limit':{'primary_window':{'used_percent':3}}},NOW),[])
        reset=lambda used,left: windows('codex',{'rate_limit':{'primary_window':{'limit_window_seconds':18000,'used_percent':used,'reset_after_seconds':left,'reset_at':NOW+left}}},NOW)[0].get('resets_at')
        # An unused window has not started, so it has no reset time yet.
        self.assertEqual([reset(0,18000),reset(0,17999),reset(1,18000)],[None,iso(NOW+17999),iso(NOW+18000)])
        kinds=lambda *lengths: [w['kind'] for w in windows('codex',{'rate_limit':{s+'_window':{'limit_window_seconds':n,'used_percent':1} for s,n in zip(('primary','secondary'),lengths)}},NOW)]
        self.assertEqual(kinds(30*86400,86400),['monthly','other'])
        passive=windows('codex',{'X-Codex-Primary-Window-Minutes':'43200','X-Codex-Primary-Used-Percent':'5','X-Codex-Secondary-Window-Minutes':'0','X-Codex-Secondary-Used-Percent':'0'},NOW,True)
        self.assertEqual([w['kind'] for w in passive],['monthly'])

    def test_limits_of_one_model(self):
        scoped=lambda name,**k: dict(dict(kind='weekly_scoped',percent=12,percent_precise=12.5,resets_at=iso(NOW+60),scope={'model':{'id':None,'display_name':name},'surface':None}),**k)
        rows=windows('claude',{'seven_day_fable':None,'seven_day_opus':{'utilization':3},'limits':[dict(kind='session',percent=1,scope=None),scoped('Fable'),
            scoped('Opus',percent_precise=None),scoped(None),dict(scoped('x'),scope={'model':None,'surface':'y'}),'x']},NOW)
        self.assertEqual([(w['kind'],w['family'],w['used_percent']) for w in rows],[('model_weekly','fable',12.5),('model_weekly','opus',12)])
        self.assertEqual(windows('claude',{'limits':{'a':1}},NOW),[])
        window=lambda s: {'limit_window_seconds':s,'used_percent':4}
        rows=windows('codex',{'additional_rate_limits':[{'limit_name':'GPT-Spark','rate_limit':{'primary_window':window(18000),'secondary_window':window(604800)}},{'limit_name':'x','rate_limit':None}]},NOW)
        self.assertEqual([(w['kind'],w['family']) for w in rows],[('model_five_hour','gpt-spark'),('model_weekly','gpt-spark')])
        self.assertEqual(windows('claude',{'five_hour':{'utilization':None}},NOW),[])

if __name__=='__main__':
    unittest.main()
