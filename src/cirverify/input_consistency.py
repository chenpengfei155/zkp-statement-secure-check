"""Conservative source checks for contradictory conditions and rejected inputs.

Use the project's parser, without loading includes or running the program.
Only direct, unconditional scalar conditions in the instantiated main template
are considered. A source assert can reject an input at witness-generation time
and is not itself a compiled R1CS equation.
"""
import operator
from collections import defaultdict

from antlr4 import CommonTokenStream, InputStream
from antlr4.error.ErrorListener import ErrorListener

from .target.CircomLexer import CircomLexer
from .target.CircomParser import CircomParser as Parser


# Source alone doesn't specify the target field. Stay within ordinary small
# signed integers rather than assuming a modulus or doing field arithmetic.
_MAX_INTEGER = (1 << 62) - 1
_MAX_FINDINGS = 50
_COMPARE = {'==': operator.eq, '!=': operator.ne, '>': operator.gt,
            '<': operator.lt, '>=': operator.ge, '<=': operator.le}
_REVERSE = {'==': '==', '!=': '!=', '>': '<', '<': '>', '>=': '<=', '<=': '>='}


class _Unsupported(ValueError):
    pass


class _SyntaxErrors(ErrorListener):
    def syntaxError(self, recognizer, offendingSymbol, line, column, msg, e):
        raise _Unsupported(f'Source syntax error on line {line}.')


class _Lexer(CircomLexer):
    # The generated action imports an unqualified module from the legacy CLI.
    def UnclosedComment_action(self, localctx, actionIndex):
        raise _Unsupported(f'Unclosed comment on line {self.line}.')


def _inner(expr):
    """Peel single-child precedence rules and grouping parentheses."""
    while True:
        if expr.getChildCount() == 1:
            expr = expr.getChild(0)
        elif isinstance(expr, Parser.Expression14Context) and expr.LP():
            expr = expr.expression()
        else:
            return expr


def _atom(expr, symbols):
    node = _inner(expr)
    if isinstance(node, Parser.VariableContext):
        if not node.var_access_list().getChildCount():
            return symbols.get(node.IDENTIFIER().getText())
    elif isinstance(node, Parser.Expression12Context) and node.prefixOpcode().getText() == '-':
        value = _atom(node.expression12(), symbols)
        if isinstance(value, int):
            return -value
    elif node.getChildCount() == 0 and node.symbol.type in (Parser.NUMBER, Parser.HEXNUMBER):
        raw = node.getText()
        if len(raw) <= 21 and raw != '0x':
            value = int(raw, 16 if raw.startswith('0x') else 10)
            if value <= _MAX_INTEGER:
                return value
    return None


def _entry(source):
    if len(source) > 256_000:
        raise _Unsupported('Entry source exceeds the 256,000-character static scan limit.')
    lexer = _Lexer(InputStream(source.lstrip('\ufeff')))
    parser = Parser(CommonTokenStream(lexer))
    for recognizer in (lexer, parser):
        recognizer.removeErrorListeners()
        recognizer.addErrorListener(_SyntaxErrors())
    program = parser.program()
    main = program.main_option().main_component()
    call = _inner(main.expression()) if main else None
    if not isinstance(call, Parser.Expression13Context) or not call.IDENTIFIER() or call.listableAnon():
        raise _Unsupported('A direct main template instance is required.')
    name = call.IDENTIFIER().getText()
    matches = [d.template_definition() for d in program.definition_list().definition_block()
               if d.template_definition() and d.template_definition().IDENTIFIER().getText() == name]
    if len(matches) != 1:
        raise _Unsupported('The main template must be defined once in the entry file.')
    template = matches[0]
    params = template.identifier_list_option().identifier_list()
    names = [t.getText() for t in params.IDENTIFIER()] if params else []
    args = call.listable().listable_prime()
    values = [_atom(expr, {}) for expr in args.expression()] if args else []
    if len(values) != len(names) or len(set(names)) != len(names):
        raise _Unsupported('Invalid main template arguments.')
    return template.block().statement_list().statement(), dict(zip(names, values))


def _guards(expr, symbols):
    """Conjunctions are mandatory; never flatten alternatives or negations."""
    node = _inner(expr)
    if isinstance(node, Parser.Expression3Context) and node.AND():
        yield from _guards(node.expression3(), symbols)
        yield from _guards(node.expression4(), symbols)
    elif isinstance(node, Parser.Expression4Context) and node.compareOpcode():
        yield (_atom(node.expression4(), symbols), node.compareOpcode().getText(),
               _atom(node.expression5(), symbols), node.start.line)
    else:
        yield _atom(expr, symbols), '!=', 0, expr.start.line


def _collect(source):
    statements, symbols = _entry(source)
    parameters = set(symbols)
    inputs, facts = set(), []
    partial = False
    for statement in statements:
        decl = statement.declaration_statement()
        if decl:
            signal = decl.declaration().signal_decl()
            if not signal or not signal.signal_symbol_list():
                partial = True
                continue
            kind = signal.signal_header().SIGNAL_TYPE()
            for item in signal.signal_symbol_list().signal_symbol():
                sym = item.simple_symbol() or item
                name = sym.IDENTIFIER().getText()
                if len(name) > 128 or name in symbols:
                    raise _Unsupported('Unsupported or duplicate scalar name in main.')
                if sym.array_access_list().getChildCount():
                    partial = True
                    continue
                symbols[name] = name
                if kind and kind.getText() == 'input':
                    inputs.add(name)
                if item.LEFT_CONSTRAINT():
                    facts.append((name, '==', _atom(item.expression(), symbols), item.start.line))
            continue
        stmt = statement.regular_statement()
        if stmt and stmt.assert_statement():
            facts.extend(_guards(stmt.assert_statement().expression(), symbols))
            continue
        if stmt and stmt.equal_constraint_statement():
            eq = stmt.equal_constraint_statement()
            facts.append((_atom(eq.expression(0), symbols), '==',
                          _atom(eq.expression(1), symbols), eq.start.line))
            continue
        if stmt and stmt.substitutions_statement():
            sub = stmt.substitutions_statement().substitutions()
            opcode = sub.assign_opcode()
            if sub.RIGHT_CONSTRAINT() or (opcode and opcode.LEFT_CONSTRAINT()):
                facts.append((_atom(sub.expression(0), symbols), '==',
                              _atom(sub.expression(1), symbols), sub.start.line))
                continue
            # <-- and --> only assign values. Do not treat either as equality.
            if sub.RIGHT_ASSIGNMENT() or (opcode and opcode.LEFT_ASSIGNMENT()):
                continue
        if stmt and stmt.log_statement():
            continue
        # A reassignment or nested block can invalidate template arguments.
        partial = True
        for name in parameters:
            symbols[name] = None
        parameters.clear()
    return inputs, facts, partial


def _group(facts):
    """Collapse scalar aliases before comparing literals, independent of order."""
    parent = {}

    def root(name):
        while name in parent:
            if parent[name] in parent:
                parent[name] = parent[parent[name]]
            name = parent[name]
        return name

    for a, op, b, _ in facts:
        if op == '==' and isinstance(a, str) and isinstance(b, str) and root(a) != root(b):
            parent[root(b)] = root(a)

    bounds, conflicts = defaultdict(list), []
    partial = False
    for a, op, b, line in facts:
        if a is None or b is None:
            partial = True
        elif isinstance(a, str) != isinstance(b, str):
            if isinstance(b, str):
                a, op, b = b, _REVERSE[op], a
            bounds[root(a)].append((op, b, line))
        elif isinstance(a, str) and root(a) != root(b):
            partial = True  # Non-equality between different signals.
        elif not _COMPARE[op](root(a), root(b)):
            conflicts.append(dict(line=line, message=f'Contradictory condition: {a} {op} {b}.'))
    return bounds, root, conflicts, partial


def _conflict(name, rules):
    lower, upper, forbidden = None, None, {}
    for op, value, line in rules:
        if op in ('==', '>', '>='):
            v = value + (op == '>')
            if lower is None or v > lower[0]:
                lower = (v, line)
        if op in ('==', '<', '<='):
            v = value - (op == '<')
            if upper is None or v < upper[0]:
                upper = (v, line)
        if op == '!=':
            forbidden[value] = line
    if lower is None or upper is None:
        return None
    lo, hi = lower[0], upper[0]
    excluded = [line for value, line in forbidden.items() if lo <= value <= hi]
    if hi - lo + 1 <= len(excluded):
        lines = sorted({lower[1], upper[1], *excluded})
        return dict(line=lines[-1], signal=name, lines=lines[:20],
                    message=f'No common integer value for {name} (lines '
                            + ', '.join(map(str, lines[:20])) + ').')


def _excluded(name, interval, rules):
    lo, hi = interval
    for op, value, line in rules:
        for x in (lo, hi, value):
            if lo <= x <= hi and not _COMPARE[op](x, value):
                return dict(line=line, signal=name, rejected_value=str(x),
                            message=f'Line {line} excludes {name} = {x} (requires {op} {value}).')


def _report(identifier, title, findings, limit, success, filename):
    for finding in findings[:_MAX_FINDINGS]:
        if filename:
            finding['file'] = str(filename)
    if findings:
        state = 'warning'
        label = 'issue' if len(findings) == 1 else 'issues'
        message = f'{len(findings)} {label} in direct source conditions. ' + findings[0]['message']
    else:
        state = 'unknown' if limit else 'pass'
        message = success if not limit else ''
    if limit:
        message = (message + ' ' + limit).strip()
    return dict(id=identifier, name=title, status=state, message=message,
                findings=findings[:_MAX_FINDINGS], count=len(findings))


def check_source_inputs(source, ranges, *, filename=None):
    """Compare unconditional main conditions with inclusive design intervals."""
    conflicts, rejected = [], []
    range_limit = ''
    try:
        inputs, facts, partial = _collect(source)
        bounds, root, conflicts, some_unknown = _group(facts)
        # Report the input name for aliases such as "out <== age", regardless of
        # which side of the assignment became the internal group representative.
        display = {root(name): name for name in sorted(inputs, reverse=True)}
        for name, rules in bounds.items():
            issue = _conflict(display.get(name, name), rules)
            if issue:
                conflicts.append(issue)
        input_groups = defaultdict(int)
        for name in inputs:
            input_groups[root(name)] += 1
        for name, interval in ranges.items():
            if name not in inputs:
                range_limit = f'No matching scalar main input: {name}.'
                continue
            if any(type(x) is not int or abs(x) > _MAX_INTEGER for x in interval):
                range_limit = 'Expected input range exceeds the supported signed integer size.'
                continue
            group = root(name)
            if input_groups[group] > 1:
                range_limit = 'Equality between main inputs requires joint input specifications.'
            issue = _excluded(name, interval, bounds[group])
            if issue:
                rejected.append(issue)
        if conflicts and not rejected and not range_limit:
            range_limit = 'Resolve contradictory source conditions before assessing input ranges.'
        limit = ('Partial scan: only direct scalar equalities and simple assert guards '
                 'in main are supported (integer magnitudes below 2^62).'
                 if partial or some_unknown else '')
    except _Unsupported as exc:
        limit = str(exc)
    except RecursionError:
        limit = 'Source nesting exceeds the static scan depth.'
    first = _report('constraint_conflicts', 'Constraint Conflicts', conflicts, limit,
                    'No conflict in direct main equalities and source assert guards.', filename)
    second = _report('input_ranges', 'Input Range Restrictions', rejected, range_limit or limit,
                     'Direct source conditions exclude no expected input values.', filename)
    if not ranges:
        second.update(status='skipped', message='Provide the expected inclusive ranges of main inputs.')
    return [first, second]
