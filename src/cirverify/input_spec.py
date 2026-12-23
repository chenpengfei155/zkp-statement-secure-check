"""Validation of user-declared valid inputs, separate from the five default checks."""

import re


MAX_CASES = 16
MAX_INPUTS = 256


def _integer(value):
    # JSON numbers can lose precision in the browser. Large values travel as strings.
    if type(value) is int and abs(value) <= 2**53 - 1:
        return value
    if isinstance(value, str) and re.fullmatch(r'[+-]?[0-9]{1,78}', value):
        return int(value)
    raise ValueError('Use decimal integers. Quote integers above 2^53-1 (up to 78 digits).')


def _ranges(spec, allowed):
    if not isinstance(spec, dict) or set(spec) - allowed:
        raise ValueError('Expected an input_spec object with fields from ' + ', '.join(sorted(allowed)) + '.')
    raw = spec.get('ranges', {})
    if not isinstance(raw, dict) or len(raw) > MAX_INPUTS:
        raise ValueError(f'Provide ranges as an object with at most {MAX_INPUTS} inputs.')
    ranges = {}
    for key, bounds in raw.items():
        if not isinstance(key, str) or not re.fullmatch(r'[a-zA-Z_][a-zA-Z0-9_]*', key):
            raise ValueError('Use a scalar input name or wire ID as the range key.')
        if not isinstance(bounds, list) or len(bounds) != 2:
            raise ValueError('Each range must be a [minimum, maximum] pair.')
        low, high = map(_integer, bounds)
        if low > high:
            raise ValueError('Each lower bound must be at most its upper bound.')
        ranges[key] = (low, high)
    return ranges


def parse_source_spec(spec):
    return _ranges(spec, {'ranges'})


def parse_r1cs_spec(spec, metadata):
    """Return full input vectors in wire order. Never guess unspecified inputs."""
    ranges = _ranges(spec, {'ranges', 'valid_inputs', 'boundary_inputs'})
    for group in ('valid_inputs', 'boundary_inputs'):
        rows = spec.get(group, [])
        if not isinstance(rows, list) or len(rows) > MAX_CASES:
            raise ValueError(f'Provide at most {MAX_CASES} complete examples in {group}.')
    if not (ranges or spec.get('valid_inputs') or spec.get('boundary_inputs')):
        return {}
    count = metadata['public_inputs'] + metadata['private_inputs']
    if not 1 <= count <= MAX_INPUTS:
        raise ValueError(f'Input tests require between 1 and {MAX_INPUTS} input wires.')
    first = 1 + metadata['public_outputs']
    wires = [f'w{n}' for n in range(first, first + count)]
    keys = set(wires)
    prime = int(metadata['prime'])
    if ranges.keys() - keys:
        raise ValueError('Provide ranges only for the input wires listed for this file.')
    if any(low < 0 or high >= prime for low, high in ranges.values()):
        raise ValueError('R1CS bounds must be nonnegative and below the field modulus.')

    def examples(group, name):
        cases = []
        for i, row in enumerate(spec.get(group, []), 1):
            label = f'{name} #{i}'
            if not isinstance(row, dict) or row.keys() != keys:
                raise ValueError(f'{label} must specify all and only the input wires.')
            values = [_integer(row[w]) for w in wires]
            for w, value in zip(wires, values):
                low, high = ranges.get(w, (0, prime - 1))
                if not low <= value <= high:
                    raise ValueError(f'{label} is outside the field or declared range for {w}.')
            cases.append({'label': label, 'values': values})
        return cases

    valid = examples('valid_inputs', 'Valid input')
    boundary = examples('boundary_inputs', 'Boundary input')
    if ranges and not boundary:
        if not valid and ranges.keys() != keys:
            raise ValueError('Provide ranges for all inputs or supply a complete valid example as a baseline.')
        base = valid[0]['values'] if valid else [ranges[w][0] for w in wires]
        for index, wire in enumerate(wires):
            if wire not in ranges:
                continue
            low, high = ranges[wire]
            bounds = [('lower', low), ('upper', high)] if low != high else [('only', low)]
            for side, value in bounds:
                if len(boundary) == MAX_CASES:
                    raise ValueError(f'Automatic ranges exceed {MAX_CASES} endpoints. Provide explicit boundary inputs.')
                vector = base.copy()
                vector[index] = value
                boundary.append({'label': f'{wire} {side} bound', 'values': vector})
    return {'valid_inputs': valid, 'boundary_inputs': boundary}


def untested_source_inputs(ranges, status='unknown'):
    return [
        dict(id='constraint_conflicts', name='Constraint Conflicts', status=status, findings=[],
             message='Source conflict checks could not complete.'),
        dict(id='input_ranges', name='Input Range Restrictions', findings=[],
             status=status if ranges else 'skipped',
             message='Source range checks could not complete.' if ranges else
                     'Provide the expected inclusive ranges of main inputs.'),
    ]


def attach_input_checks(report, checks):
    """Keep these results independent of the legacy five-check verdict."""
    report['overconstraint_checks'] = checks
    statuses = {check['status'] for check in checks}
    report['overconstraint_status'] = next(
        status for status in ('warning', 'error', 'cancelled', 'unknown', 'pass', 'skipped')
        if status in statuses
    )
    return report
