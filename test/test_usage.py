import json
import os
import subprocess
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from datetime import datetime, timezone

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))
from openai_usage import OpenAI, Problem, annotation, match_keys, perform, report, is_due, Vault, execute
from account_links import api_keys

NOW = int(datetime(2026, 12, 2, 12, tzinfo=timezone.utc).timestamp())
DAY = NOW - 43200
LOCAL = {'a'*64:'sk-'+'sample'*6+'abc', 'b'*64:'sk-'+'sample'*6+'xyz'}


class Demo(OpenAI):
    def __init__(self, secret):
        super().__init__(secret)
        self.calls = []

    def fetch(self, route, params, kind):
        self.calls.append((route, params))
        if kind == 'projects':
            if 'after' not in params:
                return dict(data=[],has_more=True,last_id='next')
            return dict(data=[dict(id='demo')],has_more=False)
        if kind == 'keys':
            return dict(data=[dict(id='one',redacted_value='sk-s...abc'),
                              dict(id='two',redacted_value='sk-s…xyz')],has_more=False)
        if kind == 'cost' and self.secret.endswith('fail'):
            raise Problem('cost')
        def sample(kid,n):
            row = dict(api_key_id=kid)
            if kind == 'images':
                row.update(images=n, num_model_requests=1)
            else:
                row.update(amount=dict(currency='usd',value=n/10))
            return row
        if 'page' not in params:
            return dict(data=[dict(start_time=DAY-86400,results=[sample('one',3)])],
                        has_more=True,next_page='later')
        return dict(data=[dict(start_time=DAY,results=[sample('one',2),sample('two',7),sample('other',999)])],
                    has_more=False)


class Memory:
    def __init__(self):
        self.entries = {}
        self.descriptions = {}

    def read(self, n):
        return self.entries.get(n)

    def describe(self, n):
        return self.descriptions.get(n)

    def annotate(self, n, note):
        stamp = self.descriptions.get(n, ('','0'))[1]
        self.descriptions[n] = (note, str(int(stamp)+1))

    def write(self, n, value, note=''):
        self.entries[n] = value
        self.annotate(n, note)

    def delete(self, n):
        self.entries.pop(n,None)
        self.descriptions.pop(n,None)


class Usage(unittest.TestCase):
    def test_private_text_examples_for_annotations(self):
        cases = json.loads(Path(__file__).with_name('private-text.json').read_text('utf8'))
        for case in cases:
            value = case['text']
            with self.subTest(value=value):
                if case['private']:
                    with self.assertRaisesRegex(Problem, '^private_text$'):
                        annotation(value)
                else:
                    self.assertEqual(annotation(value), value)
        self.assertEqual(annotation(' 첫 줄\r\n둘째 줄\n'), '첫 줄\n둘째 줄')

    def test_isolated_usage_entry(self):
        script = Path(__file__).resolve().parents[1] / 'src/openai_usage.py'
        with tempfile.TemporaryDirectory() as tmp:
            def invoke(command):
                result = subprocess.run([sys.executable, '-I', '-B', str(script), tmp], cwd=tmp,
                                        input=command, capture_output=True, text=True, timeout=10)
                self.assertEqual((result.returncode, result.stderr), (0, ''))
                return json.loads(result.stdout)
            self.assertEqual(invoke('{'), {'error': 'local'})
            if os.name == 'nt':
                self.assertEqual(invoke('{"action":"list"}'), {'slots': []})

    def test_filter(self):
        rows = [dict(**{'api-key':v,'base-url':'https://api.openai.com/v1'}) for v in LOCAL.values()]
        others = [{'api-key':'sk-x','base-url':'https://api.openai.com.invalid'},
                  {'api-key':'sk-y','base-url':'https://api.openai.com','excluded-models':['*']}]
        local = {}
        keys = api_keys({'codex':[{'keys':rows+others}]},b'x'*32,local)
        self.assertEqual(list(local),[k['digest'] for k in keys[:2]])
        self.assertFalse(any(v in json.dumps(keys) for v in LOCAL.values()))

    def test_ambiguous(self):
        self.assertFalse(match_keys(LOCAL, [('one','sk-s...abc'),('two','sk-s...abc')]))
        self.assertFalse(match_keys({**LOCAL,'more':'sk-sampleabc'}, [('one','sk-s...abc')]))
        self.assertFalse(match_keys(LOCAL,[('one','...abc'),('two','sk-s...c')]))

    def test_periods(self):
        client = Demo('demo')
        data = report(client,LOCAL,NOW)
        self.assertEqual(data['rows']['a'*64]['today'],dict(images=2,requests=1,usd=.2,partial=False))
        self.assertEqual(data['rows']['a'*64]['month'],dict(images=5,requests=2,usd=.5,partial=False))
        self.assertEqual(data['rows']['b'*64]['month']['images'],7)
        self.assertEqual(len(client.calls),7)
        self.assertEqual(client.calls[-1][1]['group_by'],'api_key_id')
        self.assertEqual(client.calls[-1][1]['start_time'],DAY-86400)
        self.assertNotIn('other',json.dumps(data))

    def test_cost_delay(self):
        client = Demo('demo')
        pages = client.pages
        def delayed(route, params, kind, listing=False):
            for bucket in pages(route, params, kind, listing):
                if kind != 'cost' or bucket['start_time'] < DAY:
                    yield bucket
        client.pages = delayed
        row = report(client, LOCAL, NOW)['rows']['a'*64]
        self.assertIsNone(row['today']['usd'])
        self.assertIsNone(row['month']['usd'])
        self.assertEqual(row['month']['reportedUsd'], .3)
        self.assertEqual(row['month']['costThrough'], '2026-12-01')
        self.assertEqual(row['month']['images'], 5)
        self.assertTrue(row['month']['partial'])

    def test_missing_and_unassigned(self):
        client = Demo('demo')
        def pages(*args):
            yield dict(start_time=DAY, results=[dict(api_key_id=None)])
        client.pages = pages
        client.keys = lambda: [('one','sk-s...abc')]
        row = report(client,LOCAL,NOW)['rows']['a'*64]
        self.assertTrue(row['today']['partial'])
        self.assertIsNone(row['today']['usd'])
        self.assertIsNone(row['month']['usd'])
        self.assertIsNone(row['month']['images'])

    def test_no_redirect_or_error_body(self):
        with patch('openai_usage.http.client.HTTPSConnection') as https:
            con = https.return_value
            for status,err in [(301,'request'),(401,'auth'),(403,'images'),(429,'limited'),(500,'network')]:
                con.getresponse.return_value.status=status
                with self.assertRaisesRegex(Problem,err):
                    OpenAI('demo').fetch('usage/images',{},'images')
                con.getresponse.return_value.read.assert_not_called()
                self.assertEqual(https.call_args.args[0],'api.openai.com')
                self.assertEqual(con.request.call_args.args[0],'GET')

    def test_save_rotate_delete(self):
        with tempfile.TemporaryDirectory() as t:
            home = Path(t)
            (home/'collector').mkdir()
            vault = Memory()
            def run(action,slot=1,**args):
                return perform(home,vault,dict(action=action,slot=slot,**args),lambda h:LOCAL,Demo,lambda:NOW)
            value = 'sk-admin-'+('sample'*4)
            run('save',secret=value)
            self.assertEqual(run('list')['slots'][0]['matched'],2)
            previous=json.loads((home/'collector/usage.json').read_text())['1']['rows']
            with patch.object(vault,'read',side_effect=AssertionError):
                run('annotate',replace=True,modified='1',note='자료 제작',balance='10.28')
                stored=run('list')['slots'][0]
                self.assertEqual(stored['note'],'자료 제작')
            self.assertEqual(json.loads((home/'collector/usage.json').read_text())['1']['rows'],previous)
            run('refresh',replace=True)
            self.assertEqual(run('list')['slots'][0]['balance'],dict(usd=10.28,recordedAt=NOW))
            # 조회에 두 번 실패해도 어느 연결의 잔액인지는 남는다.
            for _ in range(2):
                perform(home,vault,dict(action='refresh',slot=1,replace=True),lambda h:{},Demo,lambda:NOW)
                failed=json.loads((home/'collector/usage.json').read_text())['1']
                self.assertEqual((failed['error'],failed['linked'],failed['balance']['usd'],'rows' in failed),('no_keys',sorted(previous),10.28,False))
            run('refresh',replace=True)
            self.assertEqual(json.loads((home/'collector/usage.json').read_text())['1']['rows'],previous)
            with self.assertRaisesRegex(Problem,'balance'):
                run('annotate',replace=True,modified='2',balance='NaN')
            with self.assertRaisesRegex(Problem,'changed'):
                run('annotate',replace=True,modified='1',note='이전 화면')
            for field, bad in [('note',value), ('note','가'*161)]:
                with self.assertRaisesRegex(Problem,'private_text' if bad is value else 'annotation'):
                    run('annotate',replace=True,modified='2',**{field:bad})
            for text in ['me@example.com','user-longname@example.com','task-force-team']:
                self.assertEqual(annotation(text),text)
            for bad in ['org-'+'a'*12,'메모 qv_'+'a'*20]:
                with self.assertRaisesRegex(Problem,'private_text'):
                    annotation(bad)
            with self.assertRaisesRegex(Problem,'duplicate'):
                run('save',2,secret=value)
            with self.assertRaisesRegex(Problem,'changed'):
                run('remove',replace=True,modified='1')
            with self.assertRaisesRegex(Problem,'cost'):
                run('save',secret=value+'fail',replace=True)
            self.assertEqual(vault.read(1),value)
            run('save',secret=value+'new',replace=True)
            self.assertIsNone(run('list')['slots'][0]['balance'])
            self.assertEqual(vault.read(1),value+'new')
            run('refresh',replace=True)
            self.assertEqual(run('list')['slots'][0]['note'],'자료 제작')
            content = (home/'collector/usage.json').read_text()
            for s in [value,'one','two','자료 제작',*LOCAL.values()]:
                self.assertNotIn(s,content)
            self.assertNotIn('자료 제작',str(json.loads(content)))
            run('remove',replace=True)
            self.assertFalse(vault.entries)
            self.assertFalse(run('list')['slots'])
            self.assertEqual((home/'collector/usage.json').read_text(),'{}')

    def test_interval(self):
        def waits(**state):
            return next(s for s in range(0,3600,30) if is_due(dict(state,checked=NOW),NOW+s))
        self.assertEqual([waits(),waits(error='network'),waits(error='no_keys'),waits(error='auth'),waits(error='limited')],[1800,60,60,1800,1800])
        self.assertTrue(is_due({},NOW))
        self.assertTrue(is_due(dict(checked=DAY-1),DAY+1),'날짜가 바뀌면 바로 조회한다')

    @unittest.skipUnless(os.name == 'nt', 'Windows 전용')
    def test_manual_command_waits_for_the_running_lookup(self):
        import msvcrt, threading, time
        with tempfile.TemporaryDirectory() as t:
            home = Path(t)
            (home/'collector').mkdir()
            lock = (home/'collector/usage.lock').open('a+b')
            lock.seek(0)
            msvcrt.locking(lock.fileno(), msvcrt.LK_NBLCK, 1)
            timer = threading.Timer(1, lock.close)
            timer.start()
            try:
                with self.assertRaisesRegex(Problem,'busy'):
                    execute(home,dict(action='auto'))
                began = time.monotonic()
                self.assertEqual(execute(home,dict(action='purge')),{})
                self.assertGreater(time.monotonic()-began,.5)
            finally:
                timer.join()

    @unittest.skipUnless(os.name == 'nt', 'Windows 전용')
    def test_temp_vault(self):
        with tempfile.TemporaryDirectory() as t:
            home = Path(t)
            (home/'collector').mkdir()
            vault = Vault(home)
            self.assertIsNone(vault.read(1))
            try:
                vault.write(1,'example')
                self.assertEqual(vault.read(1),'example')
                stamp=vault.describe(1)[1]
                execute(home,dict(action='annotate',slot=1,replace=True,modified=stamp,note='첫 줄\n둘째 줄'))
                self.assertEqual(vault.describe(1)[0],'첫 줄\n둘째 줄')
                self.assertEqual(vault.read(1),'example')
                self.assertNotIn('example',json.dumps(execute(home,dict(action='list'))))
                execute(home,dict(action='remove',slot=1,replace=True))
                self.assertIsNone(vault.read(1))
            finally:
                vault.delete(1)


if __name__ == '__main__':
    unittest.main()
