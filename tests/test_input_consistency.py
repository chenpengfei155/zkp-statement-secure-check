"""Source consistency tests with simple scalar input specifications."""
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'src'))

from cirverify.input_consistency import check_source_inputs


def check(statements, ranges=None):
    text = ('pragma circom 2.0.0;\n'
            'template Example() {\n'
            '  signal input x;\n'
            f'  {statements}\n'
            '}\ncomponent main = Example();\n')
    return check_source_inputs(text, ranges or {}, filename='entry.circom')


class InputConsistencyTests(unittest.TestCase):
    def test_incompatible_literals_report_both_lines_even_without_spec(self):
        conflict, limits = check('x === 3;\n4 === x;')
        self.assertEqual([conflict['id'], limits['id']], ['constraint_conflicts', 'input_ranges'])
        self.assertEqual((conflict['status'], limits['status']), ('warning', 'skipped'))
        finding, = conflict['findings']
        self.assertEqual(finding['file'], 'entry.circom')
        self.assertEqual(finding['line'], 5)
        self.assertEqual(finding['lines'], [4, 5])

    def test_repeated_or_equivalent_conditions_do_not_conflict(self):
        checks = check('x === 18; x === 0x12; assert(18 <= x && x < 19);', {'x': (18, 18)})
        self.assertEqual([c['status'] for c in checks], ['pass', 'pass'])

    def test_expected_minimum_and_maximum_are_inclusive(self):
        for cond, rejected in [('18 < x', '18'), ('100 > x', '100'),
                               ('x != 52', '52'), ('x == 18', '100')]:
            with self.subTest(cond=cond):
                ok, limits = check(f'assert({cond});', {'x': (18, 100)})
                self.assertEqual(ok['status'], 'pass')
                self.assertEqual(limits['status'], 'warning')
                self.assertEqual(limits['findings'][0]['rejected_value'], rejected)
        _, passed = check('assert((18 <= x) && (x <= 100));', {'x': (18, 100)})
        self.assertEqual(passed['status'], 'pass')

    def test_main_parameters_and_negative_values(self):
        source = ('template Policy(min, max) { signal input x; assert(x >= min && x <= max); }'
                  'component main { public [x] } = Policy(-10, 0x64);')
        ok, limits = check_source_inputs(source, {'x': (-11, 100)})
        self.assertEqual(ok['status'], 'pass')
        self.assertEqual(limits['findings'][0]['rejected_value'], '-11')

    def test_potential_parameter_reassignment(self):
        source = ('template Policy(min) { signal input x; min = 5; assert(x >= min); }'
                  'component main = Policy(18);')
        _, limits = check_source_inputs(source, {'x': (6, 8)})
        self.assertEqual(limits['status'], 'unknown')

    def test_integer_bounds_and_exclusions(self):
        for body in ('assert(x > 0 && x < 1);',
                     'assert(x >= 0 && x <= 1); assert(x != 0); assert(x != 1);',
                     'assert(x < 18); x === 18;',
                     'assert(x); x === 0;',
                     'assert(x != x);',
                     'assert(0);', '1 === 0;'):
            with self.subTest(body=body):
                self.assertEqual(check(body)[0]['status'], 'warning')
        self.assertEqual(check('assert(x > 0 && x < 3); assert(x != 1);')[0]['status'], 'pass')

    def test_direct_and_transitive_aliases(self):
        for clause in ('signal output y <== x;', 'signal output y; x ==> y;',
                       'signal output y; y <== x;', 'signal output y; y === x;',
                       'signal output y; signal z; x === z; z === y; y === x;'):
            with self.subTest(clause=clause):
                _, limits = check(clause + ' assert(y >= 18);', {'x': (17, 100)})
                self.assertEqual(limits['findings'][0]['signal'], 'x')
                self.assertEqual(limits['findings'][0]['rejected_value'], '17')

    def test_only_direct_constraints_and_assertions(self):
        for clause in ('signal y <-- 3;', 'signal y; y <-- 3;', 'signal y; 3 --> y;'):
            with self.subTest(clause=clause):
                conflict, _ = check(clause + ' y === 4;')
                self.assertEqual(conflict['status'], 'pass')
        source = ('template Unused(){signal input x; x === 2; x === 3;}\n'
                  'template Live(){signal input x; /* x === 1; */ x === 2;\n'
                  '// assert(x == 3);\nlog("x === 4;");}\n'
                  'component main = Live();')
        self.assertEqual(check_source_inputs(source, {'x': (2, 2)})[0]['status'], 'pass')

    def test_dynamic_or_unsupported_conditions_are_not_treated_as_facts(self):
        for condition in ('if (x > 0) {x === 1;} else {x === 2;}',
                          'assert(x == 1 || x == 2);', 'assert(!(x < 18));',
                          'signal t[2]; t[0] === 1; t[1] === 2;',
                          'x * x === 4;', 'x === ' + '9' * 78 + ';'):
            with self.subTest(condition=condition):
                checks = check(condition, {'x': (1, 2)})
                self.assertEqual([c['status'] for c in checks], ['unknown', 'unknown'])

    def test_known_rejection_survives_partial_scan(self):
        conflict, limits = check('assert(x <= 99); signal y <== x*x;', {'x': (0, 100)})
        self.assertEqual(conflict['status'], 'unknown')
        self.assertEqual(limits['status'], 'warning')
        self.assertIn('Partial', limits['message'])
        self.assertEqual(limits['findings'][0]['rejected_value'], '100')

    def test_conflicts_and_joint_conditions_cannot_validate_independent_inputs(self):
        conflict, limits = check('assert(0);', {'x': (1, 2)})
        self.assertEqual([conflict['status'], limits['status']], ['warning', 'unknown'])
        conflict, limits = check('signal input y; x === y;', {'x': (1, 2), 'y': (3, 5)})
        self.assertEqual([conflict['status'], limits['status']], ['pass', 'unknown'])

    def test_spec_must_name_a_scalar_input_and_use_supported_integers(self):
        for spec in ({'y': (0, 2)}, {'x': (0, 10**77)}):
            _, limits = check('signal output y <== x;', spec)
            self.assertEqual(limits['status'], 'unknown')

    def test_no_main_parse_failures_and_size_limit(self):
        for source in ('template A() {}', 'include "other.circom"; component main = A();',
                       '/*', '@', 'template Invalid(){', ' ' * 256001):
            with self.subTest(source=source[:24]):
                results = check_source_inputs(source, {'x': (0, 100)})
                self.assertEqual([r['status'] for r in results], ['unknown', 'unknown'])

    def test_bounded_findings(self):
        result, _ = check('assert(0);\n' * 60)
        self.assertEqual(result['count'], 60)
        self.assertEqual(len(result['findings']), 50)


if __name__ == '__main__':
    unittest.main()
