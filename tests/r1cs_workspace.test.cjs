// State integration tests with a small DOM/CodeMirror double, no browser or npm packages.
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class Element {
    constructor(tag = 'div') {
        this.tag = tag; this.children = []; this.style = {}; this.dataset = {};
        this.className = ''; this.value = ''; this.hidden = false; this.listeners = {};
        this.classList = {
            add: name => { this.className += ' ' + name; },
            remove: name => { this.className = this.className.split(' ').filter(n => n !== name).join(' '); },
        };
    }
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
    appendChild(node) { this.append(node); return node; }
    replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); }
    set innerHTML(value) { this.children = []; this.html = value; }
    get innerHTML() { return this.html || this.textContent || ''; }
    addEventListener(name, handler) { this.listeners[name] = handler; }
    scrollIntoView() { this.scrolledIntoView = true; }
    querySelectorAll(selector) {
        return this.children.flatMap(child => [child, ...child.querySelectorAll('*')]).filter(child => {
            if (selector === '*') return true;
            if (selector.startsWith('.')) return child.className.split(' ').includes(selector.slice(1));
            const action = selector.match(/^\[data-action="(.+)"\]$/);
            return action ? child.dataset.action === action[1] : child.tag === selector;
        });
    }
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

function harness() {
    const root = new Element();
    const ids = new Map();
    const document = {
        createElement: tag => new Element(tag),
        getElementById: id => {
            if (!ids.has(id)) { const node = new Element(); root.append(node); ids.set(id, node); }
            return ids.get(id);
        },
        querySelectorAll: selector => root.querySelectorAll(selector),
    };
    const panel = document.getElementById('r1csPanel');
    for (const name of ['r1cs-summary', 'r1cs-status', 'r1cs-constraints', 'r1cs-filename',
                        'r1cs-file-meta', 'r1cs-prime', 'r1cs-details']) {
        const node = new Element(); node.className = name; panel.append(node);
    }
    for (const name of ['previous', 'next', 'coefficients']) {
        const node = new Element(); node.dataset.action = name; panel.append(node);
    }
    let code = '';
    const wrapper = new Element();
    const handlers = {};
    const editor = {
        on: (name, fn) => { handlers[name] = fn; },
        setValue: text => { code = text; if (handlers.change) handlers.change(); },
        getValue: () => code, getWrapperElement: () => wrapper,
        refresh() {}, setOption() {},
    };
    const requests = [];
    const streams = [];
    const context = vm.createContext({document, CodeMirror: {fromTextArea: () => editor},
        File: class File {}, AbortController, console,
        setInterval: () => 1, clearInterval() {},
        EventSource: class {
            constructor(url) { this.url = url; streams.push(this); }
            close() { this.closed = true; }
            emit(message) { this.onmessage({data: JSON.stringify(message)}); }
        },
        fetch: (url, options = {}) => {
            if (options.method === 'DELETE') { requests.push({url, deleted: true}); return Promise.resolve({ok: true}); }
            return new Promise(resolve => requests.push({url, options, resolve}));
        },
    });
    context.window = context;
    const js = fs.readFileSync(path.join(__dirname, '../web_ui/static/r1cs.js'), 'utf8');
    const html = fs.readFileSync(path.join(__dirname, '../web_ui/templates/index.html'), 'utf8');
    const inline = html.match(/<script>([\s\S]*?)<\/script>/)[1].replace('{{ examples | tojson }}', '{}');
    vm.runInContext(js + '\n' + inline, context);
    const run = code => vm.runInContext(code, context);
    const r1cs = (id = 'file-a', count = 60) => ({kind: 'r1cs', id,
        metadata: {filename: 'demo.r1cs', size_bytes: 100, constraints: count, wires: 2,
            public_outputs: 1, public_inputs: 0, private_inputs: 0, prime: '17'}});
    const open = async (name, file, replace = false) => {
        context.fixture = file;
        await run(`openFile(${JSON.stringify(name)}, fixture, ${replace})`);
    };
    const respond = async (request, offset = 0, total = 60) => {
        request.resolve({ok: true, json: async () => ({offset, total, limit: 50,
            constraints: [{index: offset, a: [{wire: 0, coefficient: '16'}, {wire: 1, coefficient: '1'}],
                b: [{wire: 1, coefficient: '1'}], c: []}]})});
        await new Promise(resolve => setImmediate(resolve));
    };
    return {run, context, editor, panel, document, requests, streams, open, r1cs, respond};
}

test('source edits survive R1CS switching, same-name replacement and clear release uploads', async () => {
    const h = harness();
    await h.open('source.circom', {kind: 'circom', content: 'original'});
    h.editor.setValue('edited source');
    await h.open('demo.r1cs', h.r1cs());
    assert.equal(h.document.getElementById('analyzeBtn').hidden, false);
    await h.respond(h.requests.at(-1));
    assert.match(h.panel.querySelector('.r1cs-constraints').children[0].children[1].textContent, /w1 − 1/);
    h.run("switchToFile('source.circom')");
    assert.equal(h.editor.getValue(), 'edited source');
    assert.equal(h.panel.hidden, true);
    await h.open('demo.r1cs', h.r1cs('file-b'), true);
    assert.ok(h.requests.some(r => r.deleted && r.url === '/r1cs/file-a'));
    assert.equal(h.run("openFiles['demo.r1cs'].id"), 'file-b');
    assert.equal(h.document.getElementById('editorTabs').children.length, 2);
    h.run('clearAll()');
    assert.ok(h.requests.some(r => r.deleted && r.url === '/r1cs/file-b'));
    assert.equal(h.document.getElementById('editorTabs').children.length, 0);
    assert.equal(h.editor.getValue(), '');
    assert.equal(h.document.getElementById('analyzeBtn').hidden, false);
});

test('late page responses do not replace the active file, and paging/mode persist', async () => {
    const h = harness();
    await h.open('a.r1cs', h.r1cs('a'));
    const old = h.requests.at(-1);
    await h.open('b.r1cs', h.r1cs('b'));
    await h.respond(h.requests.at(-1));
    await h.respond(old, 50);
    assert.equal(h.panel.querySelector('.r1cs-status').textContent, 'Constraints 1–1 of 60');
    h.panel.querySelector('[data-action="next"]').onclick();
    assert.match(h.requests.at(-1).url, /offset=50/);
    await h.respond(h.requests.at(-1), 50);
    const mode = h.panel.querySelector('[data-action="coefficients"]');
    mode.value = 'raw'; mode.onchange();
    assert.match(h.panel.querySelector('.r1cs-constraints').children[0].children[1].textContent, /w1 \+ 16/);
    h.run("switchToFile('a.r1cs'); switchToFile('b.r1cs')");
    assert.match(h.requests.at(-1).url, /offset=50/);
    assert.equal(mode.value, 'raw');
    const pending = h.requests.at(-1);
    h.run('clearAll()');
    await h.respond(pending, 50);
    assert.equal(h.panel.hidden, true);
});

test('expiry messages remain visible and leave paging disabled', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    h.requests.at(-1).resolve({ok: false, json: async () => ({error: 'File expired. Please upload it again.'})});
    await new Promise(resolve => setImmediate(resolve));
    assert.match(h.panel.querySelector('.r1cs-status').textContent, /expired/);
    assert.equal(h.panel.querySelector('[data-action="next"]').disabled, true);
});

function reportFixture() {
    return {kind: 'r1cs', engine: 'picus', verdict: 'safe', reason: 'completed',
        elapsed_seconds: 0.01, revision: '138b151', logs: ['The circuit is properly constrained'],
        counterexample: null, checks: [
            {id: 'satisfiability', name: 'Constraint Satisfiability', status: 'pass', message: 'At least one assignment satisfies all constraints.'},
            {id: 'output_uniqueness', name: 'Output Uniqueness', status: 'pass', message: 'Output uniqueness verified.'},
            {id: 'signal_uniqueness', name: 'All-Signal Uniqueness', status: 'pass', message: 'All signals are uniquely determined by the inputs.'},
            ...['Unused Wires', 'Trivial Constraints'].map((name, index) =>
                ({id: ['unused_wires', 'trivial_constraints'][index], name, status: 'pass', message: 'No findings.'}))
        ]};
}

async function startAnalysis(h) {
    const pending = h.run('analyze()');
    const request = h.requests.at(-1);
    request.resolve({ok: true, json: async () => ({session_id: 'analysis-1'})});
    await pending;
    return request;
}

test('R1CS Analyze dispatches by id and preserves reports across tab switches without false passes', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    const request = await startAnalysis(h);
    assert.equal(request.url, '/r1cs/file-a/analyze');
    assert.deepEqual(JSON.parse(request.options.body), {});
    const stream = h.streams.at(-1);
    stream.emit({type: 'progress', data: {message: 'Solving', elapsed_seconds: 3}});
    assert.equal(h.document.getElementById('progressBar').textContent, 'State Verifier');
    assert.match(h.document.getElementById('progressText').textContent, /Solving.*3s/);
    await h.open('source.circom', {kind: 'circom', content: 'edited source'});
    stream.emit({type: 'complete', result: reportFixture()});
    assert.equal(h.document.getElementById('result').style.display, 'none');
    assert.equal(h.run("openFiles['demo.r1cs'].result.type"), 'r1cs');
    h.run("switchToFile('demo.r1cs')");
    const result = h.document.getElementById('result');
    assert.equal(result.className, 'result success r1cs-report');
    assert.equal(result.querySelectorAll('.coverage-unavailable').length, 0);
    assert.equal(result.querySelector('h3').textContent, 'Analysis Result');
    const checkCards = result.querySelectorAll('.r1cs-check-card');
    assert.equal(checkCards.filter(card => !card.className.includes('is-time')).length, 5);
    assert.equal(checkCards.filter(card => card.className.includes('is-time')).length, 1);
    assert.ok(checkCards.some(card => card.className.includes('is-success')));
    assert.equal(checkCards[0].querySelector('.r1cs-check-status').textContent, 'Clean');
    assert.match(result.querySelector('.r1cs-result-output').textContent, /\[Success\]\s+Output Uniqueness: Output uniqueness verified/);
    assert.match(result.querySelector('.r1cs-result-output').textContent, /All five checks passed/);
    assert.ok(stream.closed);
    assert.equal(h.run('analysisBusy'), false);
    assert.equal(h.editor.getValue(), 'edited source');
});

test('replacement and Clear cannot receive stale R1CS analysis results', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    await startAnalysis(h);
    const first = h.streams.at(-1);
    await h.open('demo.r1cs', h.r1cs('replacement'), true);
    first.emit({type: 'complete', result: reportFixture()});
    assert.equal(h.run("openFiles['demo.r1cs'].result"), null);
    assert.equal(h.document.getElementById('result').style.display, 'none');
    await startAnalysis(h);
    const second = h.streams.at(-1);
    h.run('clearAll()');
    second.emit({type: 'complete', result: reportFixture()});
    assert.equal(h.document.getElementById('result').style.display, 'none');
    assert.equal(h.run('analysisBusy'), false);
    assert.ok(second.closed);
    assert.ok(h.requests.some(r => r.url === '/stop/analysis-1'));
});

test('expired R1CS analysis requests show the error and re-enable Analyze', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    const pending = h.run('analyze()');
    h.requests.at(-1).resolve({ok: false, json: async () => ({error: 'File expired. Please upload it again.'})});
    await pending;
    assert.equal(h.run('analysisBusy'), false);
    assert.equal(h.document.getElementById('analyzeBtn').disabled, false);
    assert.match(h.document.getElementById('result').innerHTML, /File expired/);
});

test('Circom Analyze still sends edited source and displays its text report', async () => {
    const h = harness();
    await h.open('source.circom', {kind: 'circom', content: 'original'});
    h.editor.setValue('edited');
    const request = await startAnalysis(h);
    assert.equal(request.url, '/analyze');
    assert.deepEqual(JSON.parse(request.options.body), {code: 'edited', filename: 'source.circom'});
    h.streams.at(-1).emit({type: 'complete', result: 'Total warnings: 2'});
    assert.match(h.document.getElementById('result').innerHTML, /Total warnings: 2/);
});

test('Circom reports list successful and warning checks with expandable findings', () => {
    const h = harness();
    h.run(`renderCircomReport(document.getElementById('result'), ${JSON.stringify({
        kind: 'circom', filename: 'demo.circom', verdict: 'warning', warning_count: 1,
        checks: [
            {id: 'unused signal', name: 'Unused Signal', status: 'pass', count: 0, message: 'No findings.', findings: []},
            {id: 'data flow constraint discrepancy', name: 'Data Flow / Constraint Discrepancy', status: 'warning', count: 1, message: 'Found 1 finding(s).',
                findings: [{location: 'demo.circom:5:4', message: 'Constraint does not match dataflow.'}]},
            ...['unconstrained_output', 'unconstrained component input', 'unused component output'].map(
                id => ({id, name: id, status: 'pass', count: 0, message: 'No findings.', findings: []})),
        ],
    })})`);
    const result = h.document.getElementById('result');
    assert.match(result.className, /warning/);
    assert.match(result.querySelector('.r1cs-result-output').textContent, /\[Success\].*Unused Signal/);
    assert.match(result.querySelector('.r1cs-result-output').textContent, /\[Warning\].*Data Flow \/ Constraint Discrepancy/);
    const checkCards = result.querySelectorAll('.r1cs-check-card');
    assert.equal(checkCards.filter(card => card.className.includes('is-warning')).length, 1);
    assert.equal(checkCards[1].querySelector('.r1cs-check-status').textContent, 'Review');
    assert.match(result.querySelector('summary').textContent, /Data Flow \/ Constraint Discrepancy: 1 finding/);
});

test('incomplete source reports never render success or zero findings', () => {
    const h = harness();
    h.context.incomplete = {kind: 'circom', status: 'incomplete', verdict: 'unknown',
        warning_count: null, filename: 'broken.circom', reason: 'include_not_found',
        message: 'A required include file is missing.', diagnostics: ['<script>missing.circom</script>'],
        checks: [{name: 'Unused Signal', status: 'unknown', count: null, message: 'Not completed.'}]};
    h.run("renderCircomReport(document.getElementById('result'), incomplete)");
    const result = h.document.getElementById('result');
    assert.match(result.className, /warning/);
    assert.doesNotMatch(result.querySelector('.r1cs-result-output').textContent, /\[Success\]|Total warnings: 0/);
    assert.match(result.querySelector('.r1cs-result-output').textContent, /Result: unknown/);
    assert.equal(result.querySelector('.r1cs-check-status').textContent, 'Unknown');
    assert.equal(result.querySelectorAll('script').length, 0);
    assert.match(result.querySelector('details').querySelector('pre').textContent, /missing.circom/);
    h.run("renderCircomReport(document.getElementById('result'), {checks: []})");
    assert.doesNotMatch(result.className, /success/);
});

test('source cancellation stores an explicit inconclusive result', async () => {
    const h = harness();
    await h.open('source.circom', {kind: 'circom', content: 'original'});
    const pending = h.run('analyze()');
    h.run('stopAnalysis()');
    const result = h.run("openFiles['source.circom'].result");
    assert.equal(result.type, 'circom');
    assert.equal(result.message.verdict, 'cancelled');
    assert.equal(result.message.warning_count, null);
    h.requests[0].resolve({ok: true, json: async () => ({session_id: 'late'})});
    await pending;
});

test('folder dependencies accompany the selected source and preserve edits', async () => {
    const h = harness();
    await h.open('project/main.circom', {kind: 'circom', content: 'old'});
    h.editor.setValue('edited');
    h.run(`sourceFolderFiles = [
        {name: 'main.circom', webkitRelativePath: 'project/main.circom', text: async () => 'old'},
        {name: 'lib.circom', webkitRelativePath: 'project/lib.circom', text: async () => 'dependency'}
    ]`);
    const pending = h.run('analyze()');
    await new Promise(resolve => setImmediate(resolve));
    const request = h.requests.at(-1);
    const body = JSON.parse(request.options.body);
    assert.equal(body.code, 'edited');
    assert.deepEqual(body.files, [
        {path: 'project/main.circom', code: 'edited'},
        {path: 'project/lib.circom', code: 'dependency'},
    ]);
    request.resolve({ok: true, json: async () => ({session_id: 'folder'})});
    await pending;
});

test('Picus counterexamples preserve decimal strings, highlight differences and never fill missing values', async () => {
    const h = harness();
    const big = '21888242871839275222246405745257275088548364400416034343698204186575808495616';
    h.context.picusFixture = {...reportFixture(), checks: null, verdict: 'unsafe', logs: ['<script>bad()</script>'],
        counterexample: {inputs: [{wire: 3, value: big}],
            outputs: [{wire: 1, first: '1', second: big}, {wire: 2, first: '2', second: null}]}};
    h.run("renderR1CSReport(document.getElementById('result'), picusFixture)");
    const result = h.document.getElementById('result');
    const values = result.querySelectorAll('td').map(node => node.textContent);
    assert.ok(values.includes(big));
    assert.ok(values.includes('Not provided'));
    assert.equal(result.className, 'result warning r1cs-report');
    assert.match(result.querySelector('.r1cs-result-output').textContent, /\[Warning\]\s+State Verifier found an underconstrained circuit/);
    assert.equal(result.querySelectorAll('.picus-difference').length, 1);
    assert.equal(result.querySelector('.picus-raw-log').textContent, '<script>bad()</script>');
    assert.equal(result.querySelectorAll('script').length, 0);
});

test('closing an R1CS tab before the start response cancels its late session', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    const pending = h.run('analyze()');
    const request = h.requests.at(-1);
    h.run('clearAll()');
    request.resolve({ok: true, json: async () => ({session_id: 'late-session'})});
    await pending;
    assert.ok(h.requests.some(r => r.url === '/stop/late-session'));
    assert.equal(h.streams.length, 0);
    assert.equal(h.run('analysisBusy'), false);
});

test('five-check report shows internal counterexamples and structural findings without an unsafe headline', () => {
    const h = harness();
    const report = reportFixture();
    report.verdict = 'warning';
    Object.assign(report.checks[2], {status: 'warning', verdict: 'unsafe', message: 'Internal values are not unique.',
        counterexample: {inputs: [], outputs: [{wire: 1, first: '1', second: '1'}],
            internal: [{wire: 2, first: '1', second: '16'}]}});
    Object.assign(report.checks[4], {status: 'warning', message: 'Found 1 trivial constraint.', count: 1, complete: true,
        findings: [{constraint: 2}]});
    h.context.fixture = report;
    h.run("renderR1CSReport(document.getElementById('result'), fixture)");
    const result = h.document.getElementById('result');
    const text = result.querySelector('.r1cs-result-output').textContent;
    assert.equal(result.className, 'result warning r1cs-report');
    assert.match(text, /Output Uniqueness: Output uniqueness verified/);
    assert.match(text, /\[Warning\]\s+All-Signal Uniqueness/);
    assert.doesNotMatch(text, /All five checks passed/);
    assert.ok(result.querySelectorAll('th').some(node => node.textContent === 'Internal wire'));
    assert.equal(result.querySelectorAll('.picus-difference').length, 1);
    assert.ok(result.querySelectorAll('pre').some(node => node.textContent.includes('Constraint #3 simplifies to 0 = 0')));
});

test('unknown and unsatisfiable reports keep each check status and never show a success summary', () => {
    const h = harness();
    for (const verdict of ['unknown', 'unsatisfiable']) {
        const report = reportFixture();
        report.verdict = verdict;
        Object.assign(report.checks[0], {status: verdict === 'unknown' ? 'unknown' : 'fail', message: 'No conclusion or no solution.'});
        for (const check of report.checks.slice(1, 3)) {
            Object.assign(check, {status: 'skipped', message: 'Check did not run.'});
        }
        h.context.fixture = report;
        h.run("renderR1CSReport(document.getElementById('result'), fixture)");
        const text = h.document.getElementById('result').querySelector('.r1cs-result-output').textContent;
        assert.match(text, /\[Skipped\]\s+Output Uniqueness/);
        assert.doesNotMatch(text, /All five checks passed/);
        assert.match(text, verdict === 'unknown' ? /\[Unknown\]/ : /The constraints have no solution/);
    }
});

function timedReportFixture(kind = 'r1cs') {
    const report = kind === 'r1cs' ? reportFixture() : {
        kind: 'circom', filename: 'demo.circom', status: 'completed', verdict: 'safe',
        warning_count: 0, checks: ['unconstrained_output', 'unconstrained component input',
            'data flow constraint discrepancy', 'unused component output', 'unused signal']
            .map(id => ({id, name: id, status: 'pass', count: 0, message: 'No findings.', findings: []})),
    };
    return {...report, elapsed_seconds: 0.01, timing: {
        version: 1, source: 'backend', analysis_id: 'backend-analysis-1',
        started_at: '2026-12-01T16:20:30.123456+08:00',
        finished_at: '2026-12-01T16:20:30.135801+08:00',
        elapsed_seconds: 0.012345, wall_elapsed_seconds: 0.012345,
        wall_clock_adjusted: false, clock: 'monotonic', scope: 'complete analysis',
        log_lines: [
            '[Started] 2026-12-01T16:20:30.123456+08:00',
            '[Finished] 2026-12-01T16:20:30.135801+08:00',
            '[Measured] 0.012345 seconds (monotonic)',
        ],
    }};
}

function renderTimedFixture(h, report) {
    h.context.timedFixture = report;
    h.run(`${report.kind === 'circom' ? 'renderCircomReport' : 'renderR1CSReport'}(document.getElementById('result'), timedFixture)`);
    return h.document.getElementById('result');
}

test('backend timing uses server timestamps and keeps the legacy rounded card for both report paths', () => {
    for (const kind of ['r1cs', 'circom']) {
        const h = harness();
        const report = timedReportFixture(kind);
        const result = renderTimedFixture(h, report);
        assert.equal(result.children[1].className, 'r1cs-check-summary');
        assert.equal(result.children[2].className, 'r1cs-run-timing');
        assert.equal(result.children[3].className, 'r1cs-result-output');
        assert.deepEqual(result.querySelectorAll('.r1cs-timing-label').map(n => n.textContent),
            ['Start time', 'End time', 'Measured interval']);
        const stamps = result.querySelectorAll('time');
        assert.equal(stamps[0].dateTime, report.timing.started_at);
        assert.equal(stamps[1].dateTime, report.timing.finished_at);
        assert.equal(stamps[0].textContent, '2026-12-01 16:20:30.123456 UTC+08:00');
        assert.equal(stamps[1].textContent, '2026-12-01 16:20:30.135801 UTC+08:00');
        assert.equal(result.querySelectorAll('.r1cs-timing-value')[2].textContent, '0.012345 seconds');
        const total = result.querySelectorAll('.r1cs-check-card').find(n => n.className.includes('is-time'));
        assert.equal(total.querySelector('.r1cs-check-message').textContent, '0.01 seconds');
        const log = result.querySelector('.r1cs-result-output').textContent;
        assert.ok(log.startsWith(report.timing.log_lines.join('\n') + '\n'));
        assert.match(log, /Elapsed time: 0\.01 s/);
        assert.match(result.querySelector('.r1cs-timing-note').textContent, /rounded to two decimal places/);
        assert.equal(report.timing.started_at, '2026-12-01T16:20:30.123456+08:00');
    }
});

test('backend timing missing from old reports is not reconstructed from the browser clock', () => {
    for (const kind of ['r1cs', 'circom']) {
        const h = harness();
        const report = timedReportFixture(kind);
        delete report.timing;
        h.context.Date = {now() { throw new Error('No browser clock fallback'); },
            parse() { throw new Error('No timestamp to parse'); }};
        const result = renderTimedFixture(h, report);
        assert.equal(result.querySelector('.r1cs-timing-note').textContent, 'Backend timing: Not recorded.');
        assert.equal(result.querySelectorAll('time').length, 0);
        const total = result.querySelectorAll('.r1cs-check-card').find(n => n.className.includes('is-time'));
        assert.equal(total.querySelector('.r1cs-check-message').textContent, '0.01 seconds');
        assert.doesNotMatch(result.querySelector('.r1cs-result-output').textContent, /\[Started\]|\[Finished\]/);
    }
});

test('backend timing mismatches remain visible without rewriting either reported elapsed value', () => {
    const h = harness();
    const report = timedReportFixture();
    report.elapsed_seconds = 9.99;
    const result = renderTimedFixture(h, report);
    assert.match(result.querySelector('.is-mismatch').textContent, /differs from Total Detection Time/);
    assert.equal(result.querySelectorAll('.r1cs-timing-value')[2].textContent, '0.012345 seconds');
    const total = result.querySelectorAll('.r1cs-check-card').find(n => n.className.includes('is-time'));
    assert.equal(total.querySelector('.r1cs-check-message').textContent, '9.99 seconds');
    assert.equal(report.elapsed_seconds, 9.99);
    assert.equal(report.timing.elapsed_seconds, 0.012345);
    // Python's rounded total may choose the other side of an exact half-centisecond tie.
    report.timing.elapsed_seconds = 1.125;
    report.elapsed_seconds = 1.12;
    assert.equal(renderTimedFixture(h, report).querySelectorAll('.is-mismatch').length, 0);
});

test('backend timing does not trust incompatible provenance and renders unsafe log text as text only', () => {
    for (const change of [{version: 2}, {source: 'browser'}, {clock: 'wall'}]) {
        const h = harness();
        const report = timedReportFixture();
        Object.assign(report.timing, change);
        const result = renderTimedFixture(h, report);
        assert.equal(result.querySelector('.r1cs-timing-note').textContent, 'Backend timing: Not recorded.');
        assert.equal(result.querySelectorAll('time').length, 0);
        assert.doesNotMatch(result.querySelector('.r1cs-result-output').textContent, /\[Started\]/);
    }
    for (const kind of ['r1cs', 'circom']) {
        const h = harness();
        const report = timedReportFixture(kind);
        const unsafe = '<script>bad()</script><img src=x onerror=bad()>';
        report.timing.started_at = unsafe;
        report.timing.finished_at = '2026-12-01T16:20:30.135801'; // No timezone recorded.
        report.timing.log_lines = [unsafe, unsafe, unsafe];
        const result = renderTimedFixture(h, report);
        const values = result.querySelectorAll('.r1cs-timing-value');
        assert.equal(values[0].textContent, 'Not recorded');
        assert.equal(values[1].textContent, 'Not recorded');
        assert.equal(result.querySelectorAll('time').length, 0);
        assert.equal(result.querySelectorAll('script').length, 0);
        assert.equal(result.querySelectorAll('img').length, 0);
        assert.ok(result.querySelector('.r1cs-result-output').textContent.startsWith(unsafe));
    }
});

test('backend timing preserves real timestamps when the wall clock moves backwards', () => {
    const h = harness();
    const report = timedReportFixture();
    report.timing.finished_at = '2026-12-01T16:19:30.135801+08:00';
    report.timing.wall_elapsed_seconds = -59.987655;
    report.timing.wall_clock_adjusted = true;
    const result = renderTimedFixture(h, report);
    assert.equal(result.querySelectorAll('time')[1].dateTime, report.timing.finished_at);
    assert.equal(result.querySelectorAll('.r1cs-timing-value')[2].textContent, '0.012345 seconds');
    assert.ok(result.querySelectorAll('.r1cs-timing-note').some(n => /server clock changed.*monotonic/.test(n.textContent)));
});

test('backend timing cannot turn invalid measured intervals into a valid total', () => {
    for (const elapsed of [-1, NaN, Infinity, '0.01']) {
        const h = harness();
        const report = timedReportFixture();
        report.timing.elapsed_seconds = elapsed;
        const result = renderTimedFixture(h, report);
        assert.equal(result.querySelectorAll('.r1cs-timing-value')[2].textContent, 'Not recorded');
        assert.match(result.querySelector('.is-mismatch').textContent, /could not be matched/);
    }
});

test('local R1CS cancellation has no browser-derived total or backend timestamp evidence', async () => {
    const h = harness();
    await h.open('demo.r1cs', h.r1cs());
    await startAnalysis(h);
    const cancelled = h.run('stopAnalysis()');
    const stored = h.run("openFiles['demo.r1cs'].result.message");
    assert.equal(stored.verdict, 'cancelled');
    assert.equal(Object.hasOwn(stored, 'elapsed_seconds'), false);
    assert.equal(Object.hasOwn(stored, 'timing'), false);
    const result = h.document.getElementById('result');
    assert.equal(result.querySelectorAll('.r1cs-check-card').length, 0);
    assert.equal(result.querySelector('.r1cs-timing-note').textContent, 'Backend timing: Not recorded.');
    h.requests.at(-1).resolve({ok: true});
    await cancelled;
});
