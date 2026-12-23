"""Input specification, lifecycle, and integration tests using small integer identities."""

import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import Mock

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT), str(ROOT / 'src')]

from cirverify.input_spec import parse_r1cs_spec, parse_source_spec
from cirverify.r1cs import R1CSFile
from web_ui import app as web
from web_ui.r1cs_inputs import check_expected_inputs
from picus_fixtures import r1cs


META = dict(public_outputs=1, public_inputs=1, private_inputs=1, prime='17')
EXAMPLE = {'w2': 5, 'w3': '7'}


def toy():
    # y = x and x = 5, with w1 the output and w2 the only input.
    return r1cs([({2: 1}, {0: 1}, {1: 1}), ({2: 1}, {0: 1}, {0: 5})],
                wires=3, outputs=1, public=1, prime=17)


class SpecTests(unittest.TestCase):
    def test_cli_json_only_changes_when_opted_in(self):
        with tempfile.TemporaryDirectory() as job:
            path = Path(job)
            source, spec, out = path / 'range.circom', path / 'inputs.json', path / 'result.json'
            source.write_text('template T(){ signal input age; signal output y; assert(age > 18);'
                              ' y <== age; } component main = T();', encoding='utf-8')
            spec.write_text('{"ranges":{"age":[18,100]}}', encoding='utf-8')
            cmd = [sys.executable, '-X', 'utf8', '-c', 'from cirverify.cli import main; main()',
                   str(source), '--json', str(out)]
            env = dict(os.environ, PYTHONPATH=str(ROOT / 'src'))
            subprocess.run(cmd, check=True, capture_output=True, env=env, cwd=ROOT, timeout=30)
            legacy = json.loads(out.read_text(encoding='utf-8'))
            subprocess.run(cmd + ['--input-spec', str(spec)], check=True, capture_output=True,
                           env=env, cwd=ROOT, timeout=30)
            report = json.loads(out.read_text(encoding='utf-8'))
            self.assertEqual(report['templates'], legacy)
            self.assertEqual(report['overconstraint_status'], 'warning')

    def test_empty_and_malformed(self):
        self.assertEqual(parse_r1cs_spec({}, META), {})
        self.assertEqual(parse_source_spec({'ranges': {'x': ['-1', 17]}}), {'x': (-1, 17)})
        for bad in [None, [], {'type': 0}, {'ranges': []}, {'ranges': {'x': [2, 1]}},
                    {'ranges': {'a[0]': [0, 1]}}, {'ranges': {'x': [2]}}]:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                parse_source_spec(bad)
        for val in [True, None, 2.0, ' 5', '2.5', '1e3', '1' * 79, 2**53, [], {}]:
            with self.subTest(val=val), self.assertRaises(ValueError):
                parse_source_spec({'ranges': {'x': [0, val]}})

    def test_input_mapping_and_exact_large_numbers(self):
        v = 2**60 + 1
        spec = {'valid_inputs': [{'w3': str(v), 'w2': 0}]}
        result = parse_r1cs_spec(spec, dict(META, prime=str(2**61 - 1)))
        self.assertEqual(result['valid_inputs'][0]['values'], [0, v])
        self.assertEqual(result['boundary_inputs'], [])

    def test_invalid_wires_incomplete_cases_and_out_of_range(self):
        for bad in [{'valid_inputs': [{'w2': 1}]}, {'boundary_inputs': [{'w1': 2, 'w2': 1}]},
                    {'ranges': {'w2': [0, 1]}}, {'ranges': {'w1': [0, 1]}},
                    {'valid_inputs': [dict(EXAMPLE, w3=17)]}, {'valid_inputs': [dict(EXAMPLE, w2=-1)]},
                    {'valid_inputs': [EXAMPLE], 'ranges': {'w3': [8, 10]}},
                    {'valid_inputs': [EXAMPLE] * 17}, {'boundary_inputs': {}},
                    {'boundary_inputs': [EXAMPLE], 'ranges': {'w2': [0, 17]}}]:
            with self.subTest(spec=bad), self.assertRaises(ValueError):
                parse_r1cs_spec(bad, META)
        with self.assertRaises(ValueError):
            parse_r1cs_spec({'ranges': {f'w{i}': [0, 1] for i in range(2, 11)}}, dict(META, private_inputs=8))

    def test_boundaries_use_first_example_or_all_minima(self):
        ranges = {'w3': [7, 7], 'w2': [3, 10]}
        a = parse_r1cs_spec({'ranges': ranges}, META)
        self.assertEqual([r['values'] for r in a['boundary_inputs']], [[3, 7], [10, 7], [3, 7]])
        b = parse_r1cs_spec({'ranges': {'w3': [1, 7]}, 'valid_inputs': [EXAMPLE]}, META)
        self.assertEqual([r['values'] for r in b['boundary_inputs']], [[5, 1], [5, 7]])
        c = parse_r1cs_spec({'ranges': ranges, 'boundary_inputs': [EXAMPLE]}, META)
        self.assertEqual([r['values'] for r in c['boundary_inputs']], [[5, 7]])

    def run_checks(self, solve, **kwargs):
        with tempfile.TemporaryDirectory() as job:
            binary = Path(job) / 'toy.r1cs'
            binary.write_bytes(toy())
            reader = R1CSFile(binary)
            cases = parse_r1cs_spec({'valid_inputs': [{'w2': 5}], 'ranges': {'w2': [4, 5]}}, reader.metadata)
            args = dict(checkpoint=lambda: None, deadline=time.monotonic() + 10)
            args.update(kwargs)
            return check_expected_inputs(reader, cases, Path(job) / 'case.smt2', solve, **args)

    def test_fixed_inputs_replace_previous_vector_and_reuse_duplicates(self):
        queries = []
        def solve(path, deadline, label):
            queries.append(path.read_text(encoding='ascii'))
            return {'status': 'pass' if len(queries) == 1 else 'fail'}
        valid, boundary = self.run_checks(solve)
        self.assertEqual(len(queries), 2)
        for value, query in zip([5, 4], queries):
            self.assertEqual(query.count('(assert '), 3)
            self.assertTrue(query.endswith(f'(assert (= w2 #f{value}m17))\n(check-sat)\n'))
        self.assertEqual(valid['status'], 'pass')
        self.assertEqual(boundary['status'], 'warning')
        self.assertEqual([x['status'] for x in boundary['cases']], ['warning', 'pass'])
        self.assertNotIn('"values"', json.dumps(boundary))

    def test_no_pass_on_inconclusive_or_cancelled_calls(self):
        solve = Mock()
        for options, status in [({'deadline': 0}, 'unknown'),
                                ({'checkpoint': Mock(side_effect=InterruptedError('cancelled'))}, 'cancelled'),
                                ({'unsatisfiable': True}, 'warning')]:
            self.assertEqual([r['status'] for r in self.run_checks(solve, **options)], [status, status])
        solve.assert_not_called()
        for status in ('unknown', 'cancelled', 'error'):
            checks = self.run_checks(Mock(return_value={'status': status}))
            self.assertEqual([r['status'] for r in checks], [status, status])


class InputWebTests(unittest.TestCase):
    def setUp(self):
        self.client = web.app.test_client()

    def upload(self):
        response = self.client.post('/upload', data={'file': (io.BytesIO(toy()), 'toy.r1cs')})
        route = '/r1cs/' + response.json['id']
        self.addCleanup(self.client.delete, route)
        return route + '/analyze'

    def result(self, route, payload):
        response = self.client.post(route, json=payload)
        self.assertEqual(response.status_code, 200, response.json)
        stream = self.client.get('/progress/' + response.json['session_id'], buffered=True)
        events = [json.loads(line[6:]) for line in stream.get_data(as_text=True).splitlines()
                  if line.startswith('data: ')]
        event = next(e for e in events if e['type'] == 'complete')
        return event['report' if route == '/analyze' else 'result']

    def test_validation_precedes_job_and_releases_upload(self):
        route = self.upload()
        for _ in range(2):
            response = self.client.post(route, json={'input_spec': {'valid_inputs': [{'w1': 1}]}})
            self.assertEqual(response.status_code, 400)
            self.assertFalse(web.r1cs_analysis_lock.locked())
        response = self.client.post('/analyze', json={'code': 'x', 'input_spec': {'ranges': {'x': [2, 1]}}})
        self.assertEqual(response.status_code, 400)

    def test_source_worker_and_stream(self):
        code = ('template A(){signal input x; signal output y;\n'
                'assert(x >= 18);\ny <== x;}\ncomponent main=A();')
        for spec, expected in [({}, 'skipped'), ({'ranges': {'x': [17, 30]}}, 'warning'),
                               ({'ranges': {'x': [18, 30]}}, 'pass')]:
            report = self.result('/analyze', {'code': code, 'input_spec': spec})
            self.assertEqual(len(report['checks']), 5)
            self.assertEqual([r['status'] for r in report['overconstraint_checks']], ['pass', expected])
        conflict = self.result('/analyze', {'code': code.replace('assert(x >= 18);', 'x === 3;\nx === 4;')})
        self.assertEqual(conflict['overconstraint_status'], 'warning')
        self.assertEqual(conflict['overconstraint_checks'][0]['findings'][0]['lines'], [2, 3])
        self.assertEqual(conflict['overconstraint_checks'][0]['findings'][0]['signal'], 'x')

    @unittest.skipUnless(os.getenv('CIRVERIFY_TEST_PICUS') == '1', 'requires installed native runtime')
    def test_native_solver_in_web_session(self):
        route = self.upload()
        report = self.result(route, {'input_spec': {'valid_inputs': [{'w2': 5}, {'w2': 4}],
                                                    'ranges': {'w2': [4, 5]}}})
        self.assertEqual(report['checks'][0]['status'], 'pass', report)
        self.assertEqual(report['overconstraint_status'], 'warning')
        valid, boundary = report['overconstraint_checks']
        self.assertEqual([c['status'] for c in valid['cases']], ['pass', 'warning'])
        self.assertEqual([c['status'] for c in boundary['cases']], ['warning', 'pass'])
        self.assertEqual([r['status'] for r in self.result(route, {})['overconstraint_checks']],
                         ['skipped', 'skipped'])


if __name__ == '__main__':
    unittest.main()
