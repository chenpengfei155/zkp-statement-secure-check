"""Acceptance tests for developer-supplied input vectors. No input values in reports."""

import subprocess
import time

from .r1cs_checks import write_satisfiability_query


_GROUPS = (
    ('valid_inputs', 'valid_input_satisfiability', 'Valid Input Satisfiability',
     'Provide complete examples of inputs that should be accepted.'),
    ('boundary_inputs', 'boundary_inputs', 'Boundary Inputs',
     'Provide inclusive ranges or complete boundary examples.'),
)


def _summarize(group, results):
    _, key, name, missing = group
    findings = [dict(label=r['label'], message=f"{r['label']} is excluded by the constraints.")
                for r in results if r['status'] == 'warning']
    passed = sum(r['status'] == 'pass' for r in results)
    pending = len(results) - len(findings) - passed
    if not results:
        status, message = 'skipped', missing
    else:
        status = next(s for s in ('warning', 'error', 'cancelled', 'unknown', 'pass')
                      if any(row['status'] == s for row in results))
        message = f'{passed}/{len(results)} expected input cases accepted.'
        if findings:
            message += ' Excluded: ' + ', '.join(f['label'] for f in findings) + '.'
        if pending:
            message += f' {pending} inconclusive.'
    return dict(id=key, name=name, status=status, message=message, cases=results,
                findings=findings, count=len(findings))


def untested_inputs(cases, status='unknown'):
    return [_summarize(group, [dict(label=row['label'], status=status, reason='not_run')
                               for row in cases.get(group[0], [])]) for group in _GROUPS]


def check_expected_inputs(reader, cases, query_path, solve, checkpoint, deadline, *, unsatisfiable=False):
    """Reuse the full original constraints, fixing only the specified input wires.

    Each query closes before the solver opens it. The shared prefix is never
    changed, and the previous case is truncated before the next one is written.
    """
    prefix_size = None
    cache = {}

    def check_time():
        checkpoint()
        if time.monotonic() >= deadline:
            raise TimeoutError('Input test budget exhausted.')

    def check_one(values, label):
        nonlocal prefix_size
        if unsatisfiable:
            return 'warning', 'unsatisfiable'
        check_time()
        if prefix_size is None:
            write_satisfiability_query(reader, query_path, check_time, finish=False)
            prefix_size = query_path.stat().st_size
        meta = reader.metadata
        if len(values) != meta['public_inputs'] + meta['private_inputs']:
            raise ValueError('Incomplete input case.')
        with query_path.open('r+b') as out:
            out.seek(prefix_size)
            out.truncate()
            for wire, value in enumerate(values, 1 + meta['public_outputs']):
                if type(value) is not int or not 0 <= value < reader.prime:
                    raise ValueError('Invalid input value.')
                out.write(f'(assert (= w{wire} #f{value}m{reader.prime}))\n'.encode('ascii'))
            out.write(b'(check-sat)\n')
        check_time()
        result = solve(query_path, deadline, label)
        status = result['status']
        if status == 'fail':
            return 'warning', 'unsatisfiable'
        return status, result.get('reason', 'completed')

    checks = []
    for group in _GROUPS:
        results = []
        for case in cases.get(group[0], []):
            label, vector = case['label'], tuple(case['values'])
            if vector not in cache:
                try:
                    cache[vector] = check_one(vector, label)
                except (TimeoutError, MemoryError):
                    cache[vector] = ('unknown', 'resource_limit')
                except InterruptedError as exc:
                    cache[vector] = ('cancelled', 'cancelled') if str(exc) == 'cancelled' else ('unknown', 'timeout')
                except (OSError, ValueError, subprocess.SubprocessError):
                    cache[vector] = ('error', 'runtime_error')
            status, reason = cache[vector]
            results.append(dict(label=label, status=status, reason=reason))
        checks.append(_summarize(group, results))
    return checks
