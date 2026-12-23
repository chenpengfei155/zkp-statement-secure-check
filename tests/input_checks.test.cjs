const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

class NodeStub {
    children = [];
    style = {};
    dataset = {};
    classList = {add() {}, remove() {}};
    addEventListener(event, fn) { this['on' + event] = fn; }
    append(...items) { this.children.push(...items); }
    appendChild(item) { this.append(item); }
    replaceChildren() { this.children = []; }
    querySelector() { return new NodeStub(); }
    scrollIntoView() {}
    text() { return [this.textContent, ...this.children.map(n => n.text())].join(' '); }
}

// Execute the page's actual click handlers and request/stream path without a live server.
function workspace() {
    const ids = new Map(), requests = [], streams = [];
    const el = key => {
        if (!ids.has(key)) ids.set(key, new NodeStub());
        return ids.get(key);
    };
    const editor = {
        value: '', on(event, fn) { this[event] = fn; },
        setValue(value) { this.value = value; this.change(); },
        getValue() { return this.value; },
        getWrapperElement() { return el('editor'); }, refresh() {}, setOption() {},
    };
    const context = vm.createContext({
        CodeMirror: {fromTextArea: () => editor}, File: class {}, AbortController,
        document: {getElementById: el, createElement: () => new NodeStub(), querySelectorAll: () => []},
        fetch: async (url, opts = {}) => {
            if (opts.method === 'POST' && url.endsWith('/analyze')) {
                requests.push({url, body: JSON.parse(opts.body)});
            }
            return {ok: true, json: async () => ({session_id: 'a', offset: 0, total: 0, constraints: []})};
        },
        EventSource: class {
            constructor() { streams.push(this); }
            close() {}
            complete(payload) { this.onmessage({data: JSON.stringify({type: 'complete', ...payload})}); }
        },
        setInterval() {}, clearInterval() {},
    });
    context.window = context;
    const run = text => vm.runInContext(text, context);
    const ui = file => fs.readFileSync(path.join(__dirname, '../web_ui', file), 'utf8');
    run(ui('static/r1cs.js'));
    run(ui('templates/index.html').match(/<script>([\s\S]*?)<\/script>/)[1].replace('{{ examples | tojson }}', '{}'));
    const edit = text => {
        el('inputSpec').value = text;
        el('inputSpec').oninput();
    };
    const open = name => {
        const file = name.endsWith('.r1cs')
            ? {kind: 'r1cs', id: 'demo', metadata: {filename: name, public_outputs: 2, public_inputs: 1,
                private_inputs: 2, size_bytes: 20, prime: '17', wires: 6, constraints: 0}}
            : {kind: 'circom', content: 'source'};
        return run(`openFile(${JSON.stringify(name)}, ${JSON.stringify(file)}, true)`);
    };
    return {el, edit, open, run, streams, requests, editor};
}

test('input specifications follow individual files, preserve precision and reset on replacement', async () => {
    const h = workspace();
    const raw = '{"ranges":{"age":[0,"9007199254740993"]}}';
    await h.open('main.circom');
    h.edit(raw);
    await h.run('analyze()');
    assert.deepEqual(h.requests[0].body.input_spec, JSON.parse(raw));
    h.streams[0].complete({result: 'done'});
    await h.open('other.r1cs');
    assert.equal(h.el('inputSpec').value, '');
    assert.equal(h.el('inputWireNames').textContent, 'Public inputs: w3 · Private inputs: w4–w5');
    await h.run('analyze()');
    assert.deepEqual(h.requests[1].body, {});
    h.streams[1].complete({result: {verdict: 'cancelled'}});
    h.run("switchToFile('main.circom')");
    assert.equal(h.el('inputSpec').value, raw);
    await h.open('main.circom');
    assert.equal(h.el('inputSpec').value, '');
    h.edit(raw);
    h.run('clearAll()');
    assert.equal(h.el('inputSpec').value, '');
});

test('examples require explicit review and cover the actual public and private input wires', async () => {
    const h = workspace();
    await h.open('demo.r1cs');
    h.el('inputSpecExample').onclick();
    await h.run('analyze()');
    assert.equal(h.requests.length, 0);
    assert.match(h.el('inputSpecError').textContent, /confirm/);
    h.el('inputExampleConfirmed').checked = true;
    h.el('inputExampleConfirmed').onchange();
    await h.run('analyze()');
    assert.equal(h.requests[0].url, '/r1cs/demo/analyze');
    assert.deepEqual(h.requests[0].body.input_spec, {
        valid_inputs: [{w3: '0', w4: '0', w5: '0'}],
        ranges: {w3: ['0', '1']},
        boundary_inputs: [{w3: '1', w4: '0', w5: '0'}],
    });
    h.el('clearInputSpec').onclick();
    h.streams[0].complete({result: {verdict: 'safe'}});
    assert.equal(h.run("openFiles['demo.r1cs'].result"), null);
    assert.equal(h.el('result').style.display, 'none');
});

test('invalid input JSON and unquoted unsafe integers never reach the server', async () => {
    const h = workspace();
    h.editor.setValue('source');
    for (const raw of ['{', '[]', '{"ranges":{"age":[0,9007199254740993]}}']) {
        h.edit(raw);
        await h.run('analyze()');
        assert.equal(h.el('inputChecks').open, true);
        assert.ok(h.el('inputSpecError').textContent);
    }
    assert.equal(h.requests.length, 0);
    h.edit('{}');
    await h.run('analyze()');
    assert.deepEqual(h.requests[0].body, {code: 'source'});
    h.editor.setValue('changed');
    h.streams[0].complete({result: 'done'});
    assert.equal(h.el('result').style.display, 'none');
});

test('a configured run without supplemental results is inconclusive, and editing hides the old report', async () => {
    const h = workspace();
    await h.open('demo.r1cs');
    h.edit('{"valid_inputs":[{"w3":0,"w4":0,"w5":1}]}');
    await h.run('analyze()');
    h.streams[0].complete({result: {verdict: 'safe'}});
    assert.match(h.el('result').text(), /Result: unknown/);
    h.edit('');
    assert.equal(h.el('result').style.display, 'none');
    assert.equal(h.run("openFiles['demo.r1cs'].result"), null);
});

test('separate findings and case details cannot turn partial or warning reports into successes', () => {
    const h = workspace();
    for (const kind of ['circom', 'r1cs']) {
        const ids = kind === 'circom'
            ? ['unconstrained_output', 'unconstrained component input', 'data flow constraint discrepancy',
               'unused component output', 'unused signal']
            : ['satisfiability', 'output_uniqueness', 'signal_uniqueness', 'unused_wires', 'trivial_constraints'];
        const [first, second] = kind === 'circom' ? ['constraint_conflicts', 'input_ranges']
            : ['valid_input_satisfiability', 'boundary_inputs'];
        for (const status of ['pass', 'warning', 'unknown', 'error', 'cancelled', 'skipped']) {
            const report = {kind, verdict: 'safe', status: 'completed', warning_count: 0,
                checks: ids.map(id => ({id, status: 'pass'})),
                overconstraint_checks: [{id: first, status: 'pass'}, {id: second, status,
                    findings: [{line: 7, message: 'detail'}],
                    ...(kind === 'r1cs' && {cases: [{label: 'w3 upper bound', status, reason: 'timeout'}]})}]};
            h.run(`showResult('${kind}', ${JSON.stringify(report)})`);
            const result = h.el('result');
            const detail = result.children.find(node => node.className === 'input-check-results');
            assert.match(detail.text(), kind === 'circom' ? /Line 7 · detail/ : /w3 upper bound.*timeout/);
            if (['pass', 'skipped'].includes(status)) {
                assert.match(result.className, /success/);
            } else {
                assert.doesNotMatch(result.className, /success/);
                assert.doesNotMatch(result.text(), /Result: safe|All five checks passed|completed successfully/);
                assert.match(result.text(), new RegExp('Result: ' + status));
            }
        }
    }
});
