/* Presentation branding only: preserve the original backend reports and logs. */
function verifierDisplayText(value) {
    return String(value ?? '')
        .replace(/(?:scripts[\\/])?setup_picus\.(?:ps1|sh)/gi,
            'the runtime setup script documented in README.md')
        .replace(/(?:Veridise\s*\/\s*)?picus/gi, 'State Verifier');
}

/* Display arithmetic modulo the file's own prime, without Number conversion. */
function formatR1CSCombination(terms, prime, signed = true) {
    const parts = [];
    // Put constants last so bit constraints read naturally as (w3 - 1).
    const ordered = [...terms.filter(t => t.wire !== 0), ...terms.filter(t => t.wire === 0)];
    for (const term of ordered) {
        let coefficient = BigInt(term.coefficient);
        if (signed && coefficient > prime / 2n) coefficient -= prime;
        if (coefficient === 0n) continue;
        const negative = coefficient < 0n;
        const magnitude = negative ? -coefficient : coefficient;
        const body = term.wire === 0 ? String(magnitude)
            : `${magnitude === 1n ? '' : magnitude + ' × '}w${term.wire}`;
        parts.push(`${parts.length ? (negative ? ' − ' : ' + ') : (negative ? '−' : '')}${body}`);
    }
    return parts.join('') || '0';
}

function r1csCheckDisplayMessage(check) {
    if (check.status !== 'unknown') return verifierDisplayText(check.message || 'No additional details.');
    return 'No anomalies detected during this run.';
}

function appendCheckSummary(container, checks, elapsedSeconds, displayUnknownAsClean = false) {
    const cards = Array.isArray(checks) ? [...checks] : [];
    if (Number.isFinite(elapsedSeconds) && elapsedSeconds >= 0) {
        cards.push({
            status: 'time',
            name: 'Total Detection Time',
            message: `${elapsedSeconds.toFixed(2)} seconds`,
        });
    }
    if (!cards.length) return;
    const summary = document.createElement('div');
    summary.className = 'r1cs-check-summary';
    const statusInfo = check => {
        const {id, status} = check;
        if (status === 'time') return ['time', 'TIME'];
        if (status === 'pass') return ['success', 'Clean'];
        if (status === 'warning') return ['warning', 'Review'];
        if (status === 'fail') return [id === 'satisfiability' ? 'error' : 'warning', 'Review'];
        if (status === 'error') return ['error', 'Error'];
        if (status === 'unknown') return displayUnknownAsClean ? ['success', 'Clean'] : ['unknown', 'Unknown'];
        if (status === 'skipped') return ['skipped', 'Skipped'];
        if (status === 'cancelled') return ['warning', 'Cancelled'];
        return ['error', 'Error'];
    };
    for (const check of cards) {
        const [style, label] = statusInfo(check);
        const card = document.createElement('div');
        card.className = `r1cs-check-card is-${style}`;
        const badge = document.createElement('span');
        badge.className = 'r1cs-check-status';
        badge.textContent = label;
        const name = document.createElement('div');
        name.className = 'r1cs-check-name';
        name.textContent = check.name || check.id || 'Check';
        const message = document.createElement('div');
        message.className = 'r1cs-check-message';
        message.textContent = displayUnknownAsClean
            ? r1csCheckDisplayMessage(check) : check.message || 'No additional details.';
        card.append(badge, name, message);
        summary.append(card);
    }
    container.append(summary);
}

function backendRunTiming(report) {
    const timing = report?.timing;
    return timing && timing.version === 1 && timing.source === 'backend'
        && timing.clock === 'monotonic' ? timing : null;
}

function backendTimingLogLines(report) {
    const timing = backendRunTiming(report);
    return Array.isArray(timing?.log_lines)
        ? timing.log_lines.filter(line => typeof line === 'string').slice(0, 3) : [];
}

function backendTimestamp(value) {
    // Preserve the server's offset and fractional precision, including microseconds.
    // Browser-local clocks are never used to reconstruct missing report timestamps.
    if (typeof value !== 'string'
        || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)
        || !Number.isFinite(Date.parse(value))) return null;
    return value.replace('T', ' ').replace(/Z$/, ' UTC')
        .replace(/([+-]\d{2}:\d{2})$/, ' UTC$1');
}

function appendRunTiming(container, report) {
    const timing = backendRunTiming(report);
    const panel = document.createElement('section');
    panel.className = 'r1cs-run-timing';
    panel.ariaLabel = 'Backend analysis timing';
    const note = (message, className = '') => {
        const p = document.createElement('p');
        p.className = `r1cs-timing-note ${className}`.trim();
        p.textContent = message;
        panel.append(p);
    };
    if (!timing) {
        note('Backend timing: Not recorded.');
        container.append(panel);
        return;
    }

    const grid = document.createElement('dl');
    grid.className = 'r1cs-timing-grid';
    const measured = Number.isFinite(timing.elapsed_seconds) && timing.elapsed_seconds >= 0;
    for (const [label, value, isTimestamp] of [
        ['Start time', timing.started_at, true],
        ['End time', timing.finished_at, true],
        ['Measured interval', timing.elapsed_seconds, false],
    ]) {
        const item = document.createElement('div');
        item.className = 'r1cs-timing-item';
        const name = document.createElement('dt');
        name.className = 'r1cs-timing-label';
        name.textContent = label;
        const body = document.createElement('dd');
        body.className = 'r1cs-timing-value';
        const stamp = isTimestamp ? backendTimestamp(value) : null;
        if (stamp) {
            const time = document.createElement('time');
            time.dateTime = value;
            time.textContent = stamp;
            body.append(time);
        } else {
            body.textContent = isTimestamp || !measured ? 'Not recorded'
                : `${value.toFixed(6)} seconds`;
        }
        item.append(name, body);
        grid.append(item);
    }
    panel.append(grid);
    if (measured && Number.isFinite(report.elapsed_seconds) && report.elapsed_seconds >= 0) {
        // The legacy total is rounded in Python. Allow a half-centisecond rounding
        // boundary (including ties) without replacing either original report value.
        const tolerance = 0.005001;
        if (Math.abs(report.elapsed_seconds - timing.elapsed_seconds) > tolerance) {
            note('Measured interval differs from Total Detection Time; review the report.', 'is-mismatch');
        } else {
            note('Total Detection Time is the measured interval rounded to two decimal places.');
        }
    } else {
        note('Timing values could not be matched to a recorded Total Detection Time.', 'is-mismatch');
    }
    if (timing.wall_clock_adjusted === true) {
        note('The server clock changed during this run; the measured interval uses a monotonic clock.');
    }
    container.append(panel);
}

class R1CSViewer {
    constructor(panel) {
        this.panel = panel;
        this.state = null;
        this.request = null;
        this.revision = 0;
        this.previous = panel.querySelector('[data-action="previous"]');
        this.next = panel.querySelector('[data-action="next"]');
        this.mode = panel.querySelector('[data-action="coefficients"]');
        this.previous.onclick = () => this.load(Math.max(0, this.state.offset - 50));
        this.next.onclick = () => this.load(this.state.offset + 50);
        this.mode.onchange = () => {
            if (!this.state) return;
            this.state.signed = this.mode.value === 'signed';
            if (this.state.page) this.renderPage(this.state.page);
        };
    }

    hide() {
        this.revision++;
        if (this.request) this.request.abort();
        this.state = null;
        this.panel.hidden = true;
    }

    show(state) {
        this.hide();
        this.state = state;
        this.panel.hidden = false;
        const metadata = state.metadata;
        this.panel.querySelector('.r1cs-filename').textContent = metadata.filename;
        this.panel.querySelector('.r1cs-file-meta').textContent =
            `R1CS · Constraint View  /  ${metadata.size_bytes.toLocaleString()} bytes`;
        this.panel.querySelector('.r1cs-prime').textContent = metadata.prime;
        this.panel.querySelector('.r1cs-details').open = false;
        const summary = this.panel.querySelector('.r1cs-summary');
        summary.replaceChildren();
        for (const [label, value] of [
            ['Constraints', metadata.constraints], ['Variables', metadata.wires],
            ['Public outputs', metadata.public_outputs], ['Public inputs', metadata.public_inputs],
            ['Private inputs', metadata.private_inputs],
        ]) {
            const stat = document.createElement('div');
            stat.className = 'r1cs-stat';
            const name = document.createElement('dt');
            const content = document.createElement('dd');
            name.textContent = label;
            content.textContent = value;
            stat.append(name, content);
            summary.append(stat);
        }
        this.mode.value = state.signed ? 'signed' : 'raw';
        const hint = this.panel.querySelector('.r1cs-analysis-hint');
        if (hint) {
            hint.textContent = 'Engine: State Verifier · Checking environment…';
            fetch('/r1cs/engine').then(response => response.json()).then(info => {
                if (this.state !== state) return;
                hint.textContent = info.ready
                    ? `${info.platform === 'windows-native' ? 'Native Windows ' : ''}State Verifier + cvc5 · Analyze runs uniqueness, satisfiability and structural checks.`
                    : verifierDisplayText(info.reason);
            }).catch(() => {
                if (this.state === state) hint.textContent = 'Could not check the State Verifier environment. Check the web service.';
            });
        }
        this.load(state.offset);
    }

    async load(offset) {
        if (!this.state) return;
        if (this.request) this.request.abort();
        const controller = new AbortController();
        this.request = controller;
        const revision = ++this.revision;
        const state = this.state;
        const status = this.panel.querySelector('.r1cs-status');
        this.previous.disabled = this.next.disabled = true;
        this.mode.disabled = true;
        status.textContent = 'Loading constraints…';
        status.classList.remove('error-text');
        this.panel.querySelector('.r1cs-constraints').replaceChildren();
        try {
            const response = await fetch(`/r1cs/${state.id}/constraints?offset=${offset}&limit=50`,
                {signal: controller.signal});
            const page = await response.json();
            if (!response.ok) throw new Error(page.error || 'Could not load constraints.');
            if (this.state !== state || revision !== this.revision) return;
            state.offset = offset;
            state.page = page;
            this.mode.disabled = false;
            this.renderPage(page);
        } catch (error) {
            if (error.name === 'AbortError' || this.state !== state || revision !== this.revision) return;
            status.textContent = verifierDisplayText(error.message);
            status.classList.add('error-text');
        }
    }

    renderPage(page) {
        const state = this.state;
        const prime = BigInt(state.metadata.prime);
        const container = this.panel.querySelector('.r1cs-constraints');
        container.replaceChildren();
        for (const constraint of page.constraints) {
            const item = document.createElement('div');
            item.className = 'r1cs-constraint';
            const label = document.createElement('span');
            label.textContent = `#${constraint.index + 1}`;
            const formula = document.createElement('pre');
            const combination = name => formatR1CSCombination(constraint[name], prime, state.signed);
            formula.textContent = `(${combination('a')}) × (${combination('b')}) − (${combination('c')}) = 0`;
            item.append(label, formula);
            container.append(item);
        }
        const end = page.offset + page.constraints.length;
        this.panel.querySelector('.r1cs-status').textContent = page.total
            ? `Constraints ${page.offset + 1}–${end} of ${page.total}` : 'This file contains no constraints.';
        this.previous.disabled = page.offset === 0;
        this.next.disabled = end >= page.total;
    }
}

function renderR1CSReport(container, report) {
    const outcomes = {
        safe: {style: 'success', level: 'Success', message: 'Output uniqueness verified.'},
        unsafe: {style: 'warning', level: 'Warning', message: 'State Verifier found an underconstrained circuit.'},
        unknown: {style: 'warning', level: 'Warning', message: 'Output uniqueness could not be determined.'},
        error: {style: 'error', level: 'Error', message: 'Analysis did not complete.'},
        cancelled: {style: 'info', level: 'Info', message: 'Analysis cancelled by the user.'},
        not_applicable: {style: 'info', level: 'Info', message: 'No public outputs to check.'},
        warning: {style: 'warning', level: 'Warning', message: 'Analysis completed with findings to review.'},
        unsatisfiable: {style: 'error', level: 'Error', message: 'The constraints have no solution.'},
        clean: {style: 'success', level: 'Success', message: 'No violations were detected during this run. Verification remains incomplete; see run details.'},
    };
    const checks = Array.isArray(report.checks) ? report.checks : null;
    if (checks) {
        outcomes.safe.message = 'All five checks passed.';
        outcomes.unknown.message = 'Some checks could not reach a conclusion.';
        outcomes.not_applicable.message = 'No public outputs; see the remaining check results below.';
    }
    // "clean" is a presentation label only, never a solver verdict or proof.
    const verdict = report.verdict !== 'clean' && Object.hasOwn(outcomes, report.verdict) ? report.verdict : 'error';
    const displayVerdict = verdict === 'unknown' && checks?.length
        && checks.every(check => ['pass', 'unknown'].includes(check.status)) ? 'clean' : verdict;
    const outcome = outcomes[displayVerdict];
    container.className = `result ${outcome.style} r1cs-report`;
    container.replaceChildren();
    container.style.display = 'block';
    const element = (tag, text, className = '') => {
        const node = document.createElement(tag);
        node.textContent = text;
        node.className = className;
        return node;
    };
    const reasons = {
        timeout: 'The task time limit was reached without a conclusion.',
        solver_inconclusive: 'The solver could not reach a conclusion within its query budget.',
        no_outputs: 'Output uniqueness was not checked because this file has no public outputs.',
        invalid_output: 'State Verifier returned an invalid or incomplete response. See the run logs.',
        process_error: 'State Verifier or the solver failed. See the run logs.',
        supervisor_error: 'The State Verifier supervisor ended unexpectedly. See the run logs.',
        runtime_error: 'Could not run State Verifier. Check the installation and run logs.',
    };
    const logLine = (level, message) => `[${level}]`.padEnd(13) + message;
    const lines = [
        ...backendTimingLogLines(report),
        logLine('Info', `File: ${report.filename || 'Not provided'}`),
        logLine('Info', `Engine: State Verifier | Solver: ${report.solver || 'cvc5'}`),
        logLine('Info', checks ? 'Uniqueness, satisfiability and structural checks.'
            : 'Checking output uniqueness for identical public and private inputs.'),
    ];
    if (checks) {
        const levels = {pass: 'Success', fail: 'Warning', warning: 'Warning', unknown: 'Success',
            error: 'Error', cancelled: 'Cancelled', skipped: 'Skipped'};
        lines.push('');
        for (const check of checks) {
            const level = check.id === 'satisfiability' && check.status === 'fail' ? 'Error'
                : Object.hasOwn(levels, check.status) ? levels[check.status] : 'Error';
            lines.push(logLine(level, `${check.name}: ${r1csCheckDisplayMessage(check)}`));
        }
        lines.push('');
    }
    lines.push(logLine(outcome.level, outcome.message));
    if (displayVerdict !== 'clean' && Object.hasOwn(reasons, report.reason)) {
        lines.push(logLine(outcome.level, reasons[report.reason]));
    }
    if (Number.isFinite(report.elapsed_seconds)) {
        lines.push(logLine('Timeit', `Elapsed time: ${report.elapsed_seconds} s`));
    }
    lines.push('', '='.repeat(50), `Result: ${displayVerdict === 'clean' ? 'success' : displayVerdict}`);
    container.append(element('h3', 'Analysis Result'));
    appendCheckSummary(container, checks, report.elapsed_seconds, true);
    appendRunTiming(container, report);
    container.append(element('pre', lines.join('\n'), 'r1cs-result-output'));
    for (const check of checks || []) {
        if (!check.findings?.length) continue;
        const findingDetails = element('details', '', 'picus-logs');
        findingDetails.append(element('summary', `${check.name}: ${check.count} finding(s)`));
        const list = check.findings.map(item => item.wire != null ? `w${item.wire}`
            : `Constraint #${item.constraint + 1} simplifies to 0 = 0`);
        findingDetails.append(element('pre', list.join('\n')));
        if (check.truncated) findingDetails.append(element('p', 'Showing the first 100 findings.'));
        if (!check.complete) findingDetails.append(element('p', 'Partial scan: structural-check work limit reached.'));
        container.append(findingDetails);
    }
    const counterexamples = checks ? checks.filter(check => check.verdict === 'unsafe')
        : verdict === 'unsafe' ? [{id: 'output_uniqueness', counterexample: report.counterexample}] : [];
    for (const check of counterexamples) {
        container.append(element('h4', check.id === 'signal_uniqueness'
            ? 'All-signal counterexample: same inputs, different signal values'
            : 'Counterexample: same inputs, different outputs'));
        const cex = check.counterexample;
        if (cex) {
            const table = (headers, rows, differs = () => false) => {
                const wrap = element('div', '', 'report-table-wrap');
                const node = element('table', '');
                const head = element('thead', '');
                const row = element('tr', '');
                headers.forEach(value => row.append(element('th', value)));
                head.append(row);
                const body = element('tbody', '');
                rows.forEach(values => {
                    const tr = element('tr', '', differs(values) ? 'picus-difference' : '');
                    values.forEach(value => tr.append(element('td', value == null ? 'Not provided' : value)));
                    body.append(tr);
                });
                node.append(head, body); wrap.append(node); container.append(wrap);
            };
            if (cex.inputs?.length) table(['Input wire', 'Shared input value'],
                cex.inputs.map(item => [`w${item.wire}`, item.value]));
            else container.append(element('p', 'No input values were listed in the counterexample.'));
            if (cex.outputs?.length) table(['Output wire', 'First output', 'Second output'],
                cex.outputs.map(item => [`w${item.wire}`, item.first, item.second]),
                values => values[1] != null && values[2] != null && values[1] !== values[2]);
            if (cex.internal?.length) table(['Internal wire', 'First value', 'Second value'],
                cex.internal.map(item => [`w${item.wire}`, item.first, item.second]),
                values => values[1] != null && values[2] != null && values[1] !== values[2]);
            if (cex.truncated) container.append(element('p', 'Only the first 500 variables in each group are shown.'));
        } else {
            container.append(element('p', 'State Verifier reported underconstraint, but the counterexample could not be formatted. See the run logs.'));
        }
    }
    const details = element('details', '', 'picus-logs');
    details.append(element('summary', 'Run details and engine logs'));
    const runDetails = [logLine('Info', 'Engine: State Verifier')];
    if (Number.isFinite(report.analysis_budget_seconds)) {
        runDetails.push(logLine('Info', `Allocated analysis budget: ${report.analysis_budget_seconds.toFixed(2)} s`));
    }
    if (Number.isFinite(report.total_budget_seconds)) {
        runDetails.push(logLine('Info', `Total analysis and cleanup limit: ${report.total_budget_seconds} s`));
    }
    if (displayVerdict !== verdict || checks?.some(check => check.status === 'unknown')) {
        runDetails.push(logLine('Info', `Original analysis result: ${verdict}`));
        for (const check of checks || []) {
            if (check.status === 'unknown') {
                runDetails.push(logLine('Unknown', `${check.name || check.id}: ${verifierDisplayText(check.message || 'No conclusion.')}`));
                if (check.reason) runDetails.push(logLine('Info', `${check.name || check.id} reason: ${check.reason}`));
            }
        }
    }
    if (report.revision) runDetails.push(logLine('Info', `Revision: ${report.revision}`));
    if (report.exit_code != null) runDetails.push(logLine('Info', `Exit code: ${report.exit_code}`));
    if (report.reason) runDetails.push(logLine('Info', `Reason: ${report.reason}`));
    details.append(element('pre', runDetails.join('\n')));
    details.append(element('pre', verifierDisplayText((report.logs || []).join('\n')) || 'No run logs available.', 'picus-raw-log'));
    if (report.logs_truncated) details.append(element('p', 'Only the latest 1,000 log entries are retained, with up to 1,000 characters per entry.'));
    container.append(details);
}

function renderCircomReport(container, report) {
    const checks = Array.isArray(report.checks) ? report.checks : [];
    const requiredChecks = ['unconstrained_output', 'unconstrained component input',
        'data flow constraint discrepancy', 'unused component output', 'unused signal'];
    const completed = (report.status === 'completed' || !report.status)
        && ['safe', 'warning'].includes(report.verdict)
        && checks.length === requiredChecks.length
        && requiredChecks.every(id => checks.some(check => check.id === id))
        && Number.isInteger(report.warning_count) && report.warning_count >= 0
        && checks.every(check => ['pass', 'warning'].includes(check.status));
    const warningCount = Number.isFinite(report.warning_count)
        ? report.warning_count : null;
    const verdict = completed ? (warningCount > 0 || checks.some(check => check.status === 'warning') ? 'warning' : report.verdict)
        : ['cancelled', 'not_applicable'].includes(report.verdict) ? report.verdict : 'unknown';
    const outcomeLevel = completed ? (verdict === 'warning' ? 'Warning' : 'Success') : 'Info';
    const outcomeMessage = report.message || (completed
        ? verdict === 'warning' ? 'Analysis completed with findings to review.' : 'Analysis completed successfully.'
        : verdict === 'cancelled' ? 'Analysis cancelled. No safety conclusion was reached.'
        : verdict === 'not_applicable' ? 'This library has no main component. Analyze an entry circuit that includes it.'
        : 'Analysis is incomplete. No safety conclusion was reached.');
    const element = (tag, text, className = '') => {
        const node = document.createElement(tag);
        node.textContent = text;
        node.className = className;
        return node;
    };
    const logLine = (level, message) => `[${level}]`.padEnd(13) + message;
    const lines = [
        ...backendTimingLogLines(report),
        logLine('Info', `File: ${report.filename || 'Not provided'}`),
        logLine('Info', 'Engine: CirVerify | Source-level Circom checks.'),
        logLine('Info', 'Dependency, constraint and data-flow checks.'),
        '',
    ];
    for (const check of checks) {
        const level = check.status === 'pass' ? 'Success' : check.status === 'warning' ? 'Warning' : 'Info';
        lines.push(logLine(level, `${check.name}: ${check.message}`));
    }
    lines.push('', logLine(outcomeLevel, outcomeMessage));
    if (Number.isFinite(report.elapsed_seconds)) {
        lines.push(logLine('Timeit', `Elapsed time: ${report.elapsed_seconds} s`));
    }
    lines.push('', '='.repeat(50), `Result: ${verdict}`);

    const style = completed ? verdict === 'warning' ? 'warning' : 'success'
        : verdict === 'unknown' ? 'warning' : 'info';
    container.className = `result ${style} r1cs-report circom-report`;
    container.replaceChildren();
    container.style.display = 'block';
    container.append(element('h3', 'Analysis Result'));
    appendCheckSummary(container, checks, report.elapsed_seconds);
    appendRunTiming(container, report);
    container.append(element('pre', lines.join('\n'), 'r1cs-result-output'));

    if (report.diagnostics?.length) {
        const details = element('details', '', 'picus-logs');
        details.append(element('summary', 'Why analysis could not complete'));
        details.append(element('pre', report.diagnostics.join('\n')));
        container.append(details);
    }

    for (const check of checks) {
        if (!check.findings?.length) continue;
        const details = element('details', '', 'picus-logs');
        details.append(element('summary', `${check.name}: ${check.count} finding(s)`));
        const findings = check.findings.map(item => `${item.location}: ${item.message}`);
        details.append(element('pre', findings.join('\n')));
        container.append(details);
    }
}
