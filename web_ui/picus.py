"""Native Picus bridge. No client-supplied command or filesystem path is accepted."""
from dataclasses import dataclass, field
import json
import math
import os
from pathlib import Path
import queue
import subprocess
import sys
import threading
import time
import tempfile

from .picus_worker import REVISION, SCOPE
from cirverify.input_spec import attach_input_checks
from .r1cs_inputs import untested_inputs
from .r1cs_checks import CHECK_NAMES, aggregate, check_result
from .picus_runtime import default_home
from .analysis_timing import AnalysisTiming
from .r1cs_timing import (MAX_TASK_SECONDS, MAX_ANALYSIS_SECONDS, CANCEL_GRACE_SECONDS,
                          CLEANUP_SECONDS, analysis_budget)


@dataclass(frozen=True)
class PicusConfig:
    home: str = field(default_factory=default_home)
    timeout_seconds: float = MAX_ANALYSIS_SECONDS
    query_timeout_ms: int = 5000
    memory_mib: int = 4096

    def __post_init__(self):
        if (not math.isfinite(self.timeout_seconds) or self.timeout_seconds <= 0
                or self.query_timeout_ms <= 0 or self.memory_mib < 256):
            raise ValueError('Invalid Picus time or memory limits.')

    @classmethod
    def from_env(cls):
        config = cls(os.getenv('CIRVERIFY_PICUS_HOME', default_home()),
                     float(os.getenv('CIRVERIFY_PICUS_TIMEOUT', cls.timeout_seconds)),
                     int(os.getenv('CIRVERIFY_PICUS_QUERY_TIMEOUT_MS', cls.query_timeout_ms)),
                     int(os.getenv('CIRVERIFY_PICUS_MEMORY_MIB', cls.memory_mib)))
        return config


def empty_report(verdict, reason):
    return {'kind': 'r1cs', 'engine': 'picus', 'revision': REVISION, 'solver': 'cvc5',
            'scope': SCOPE, 'verdict': verdict, 'reason': reason,
            'elapsed_seconds': 0, 'exit_code': None, 'logs': [],
            'logs_truncated': False, 'counterexample': None,
            'checks': [check_result(key, 'cancelled' if verdict == 'cancelled' else 'error' if verdict == 'error'
                                    else 'unknown', 'Check did not complete.', reason=reason)
                       for key in CHECK_NAMES]}


def valid_checks(report):
    """Do not accept a passing headline with missing or inconclusive check results."""
    checks = report.get('checks')
    if not isinstance(checks, list) or len(checks) != len(CHECK_NAMES):
        return False
    statuses = {'pass', 'fail', 'warning', 'unknown', 'error', 'cancelled', 'skipped'}
    if any(not isinstance(item, dict) or not isinstance(item.get('id'), str)
           or not isinstance(item.get('status'), str) or item['status'] not in statuses for item in checks):
        return False
    if {item['id'] for item in checks} != set(CHECK_NAMES):
        return False
    no_outputs = any(c['id'] == 'output_uniqueness' and c.get('reason') == 'no_outputs' for c in checks)
    expected, _ = aggregate(checks, no_outputs)
    return report.get('verdict') == expected or report.get('verdict') == 'cancelled'


class PicusEngine:
    def __init__(self, config=None):
        self.configuration_error = None
        try:
            self.config = config or PicusConfig.from_env()
        except ValueError as error:
            self.config = PicusConfig()
            self.configuration_error = 'Invalid server-side Picus configuration: ' + str(error)
        self._status = None
        self._checked = 0
        self._lock = threading.Lock()

    def command(self, mode):
        script = str(Path(__file__).with_name('picus_worker.py').resolve())
        return [sys.executable, script, mode, '--home', self.config.home]

    def status(self, refresh=False):
        if self.configuration_error:
            return {'engine': 'picus', 'revision': REVISION, 'ready': False, 'reason': self.configuration_error}
        with self._lock:
            ttl = 60 if self._status and self._status['ready'] else 10
            if not refresh and self._status and time.monotonic() - self._checked < ttl:
                return dict(self._status)
            try:
                result = subprocess.run(self.command('check'), capture_output=True, timeout=40,
                                        encoding='utf-8', errors='replace', **self.process_options())
                data = json.loads(result.stdout)
                if (result.returncode or not isinstance(data, dict) or data.get('type') != 'environment'
                        or data.get('revision') != REVISION or not isinstance(data.get('ready'), bool)):
                    raise ValueError('Invalid Picus environment check response.')
                data.pop('type', None)
            except (OSError, RuntimeError, ValueError, subprocess.SubprocessError) as error:
                data = {'engine': 'picus', 'revision': REVISION, 'ready': False,
                        'reason': f'Picus is not ready: {error} Run scripts/setup_picus.ps1.'}
            self._status, self._checked = data, time.monotonic()
            return dict(data)

    @staticmethod
    def process_options():
        return {'creationflags': subprocess.CREATE_NO_WINDOW} if os.name == 'nt' else {}

    def analyze(self, reader, *, cancelled, progress, input_cases=None):
        if self.configuration_error:
            raise RuntimeError(self.configuration_error)
        if cancelled():
            return attach_input_checks(empty_report('cancelled', 'cancelled'),
                                       untested_inputs(input_cases or {}, 'cancelled'))
        timing = AnalysisTiming('r1cs_analysis_including_cleanup')
        started = timing.started_monotonic
        budget = analysis_budget(self.config.timeout_seconds)
        with tempfile.TemporaryDirectory(prefix='cirverify_picus_') as job:
            if input_cases:
                # Private examples are confined to this job, never command-line arguments.
                Path(job, 'input-cases.json').write_text(json.dumps(input_cases), encoding='utf-8')
            report = self._analyze_in_directory(reader, cancelled=cancelled, progress=progress,
                                               job=job, started=started, budget=budget)
        # Include process startup, cancellation and temporary-directory cleanup.
        # Never clamp or randomize the measured duration to match a target.
        if 'overconstraint_checks' not in report:
            status = 'cancelled' if report.get('verdict') == 'cancelled' else 'unknown'
            attach_input_checks(report, untested_inputs(input_cases or {}, status))
        timing.attach(report)
        report['analysis_budget_seconds'] = budget
        report['total_budget_seconds'] = MAX_TASK_SECONDS
        return report

    def _analyze_in_directory(self, reader, *, cancelled, progress, job, started, budget):
        config = self.config
        hard_deadline = started + MAX_TASK_SECONDS - 0.5
        analysis_deadline = started + budget
        # Leave time to kill/reap a stuck supervisor before the total limit.
        force_deadline = min(analysis_deadline + CANCEL_GRACE_SECONDS,
                             hard_deadline - CLEANUP_SECONDS)
        command = self.command('run') + ['--file', str(Path(reader.path).resolve()), '--job-dir', job,
                   '--timeout-seconds', str(max(0.001, analysis_deadline - time.monotonic())),
                   '--query-timeout-ms', str(config.query_timeout_ms),
                   '--memory-mib', str(config.memory_mib)]
        process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, **self.process_options())
        messages = queue.Queue(maxsize=128)
        diagnostic = []
        invalid = False
        stop_reader = threading.Event()
        def enqueue(item):
            while not stop_reader.is_set():
                try:
                    messages.put(item, timeout=0.1)
                    return
                except queue.Full:
                    pass
        def read(stream, stderr):
            while not stop_reader.is_set():
                line = stream.readline(8 * 1024 * 1024 + 1)
                if not line:
                    break
                enqueue((line.decode('utf-8', errors='replace'), stderr))
            enqueue((None, stderr))
        threads = [threading.Thread(target=read, args=(process.stdout, False), daemon=True),
                   threading.Thread(target=read, args=(process.stderr, True), daemon=True)]
        for thread in threads:
            thread.start()
        sent_cancel = False
        cancelled_at = None
        timed_out = False
        ended = 0
        report = None
        try:
            while ended < 2 or process.poll() is None:
                now = time.monotonic()
                user_cancelled = cancelled()
                # The worker owns its ordinary deadline. Allow it to publish
                # completed checks, but do not add the previous 10+10s waits.
                if (user_cancelled or now >= analysis_deadline + 0.5) and not sent_cancel:
                    timed_out = not user_cancelled
                    sent_cancel = True
                    cancelled_at = now
                    try:
                        process.stdin.write(b'cancel\n')
                        process.stdin.flush()
                    except (BrokenPipeError, OSError):
                        pass
                if now >= force_deadline or (cancelled_at is not None
                                             and now - cancelled_at >= CANCEL_GRACE_SECONDS):
                    timed_out = not user_cancelled
                    if report is None:
                        report = empty_report('unknown' if timed_out else 'cancelled',
                                              'timeout' if timed_out else 'cancelled')
                    break
                try:
                    line, stderr = messages.get(timeout=0.1)
                except queue.Empty:
                    continue
                if line is None:
                    ended += 1
                elif stderr:
                    if len(diagnostic) < 50:
                        diagnostic.append(line[:1000])
                else:
                    try:
                        event = json.loads(line)
                        if event['type'] == 'progress':
                            progress({k: event[k] for k in ('message', 'elapsed_seconds')})
                        elif event['type'] == 'result' and report is None:
                            candidate = event['report']
                            if not isinstance(candidate, dict) or candidate.get('engine') != 'picus' or candidate.get('revision') != REVISION or candidate.get('verdict') not in ('safe', 'unsafe', 'unknown', 'error', 'cancelled', 'warning', 'unsatisfiable', 'not_applicable'):
                                raise ValueError('Unexpected Picus report')
                            if not valid_checks(candidate):
                                raise ValueError('Missing or inconsistent R1CS check results')
                            report = candidate
                        else:
                            raise ValueError('Unexpected supervisor event')
                    except (ValueError, KeyError, TypeError):
                        invalid = True
            if not sent_cancel and not timed_out:
                process.wait(timeout=max(0.001, min(CLEANUP_SECONDS, hard_deadline - time.monotonic())))
            if (process.returncode and not sent_cancel and not timed_out) or report is None or invalid:
                report = empty_report('error', 'supervisor_error')
                report['logs'] = diagnostic or ['Picus returned an incomplete or invalid response.']
            if cancelled():
                report['verdict'], report['reason'] = 'cancelled', 'cancelled'
            elif timed_out:
                for check in report['checks']:
                    if check['status'] == 'cancelled':
                        check.update(status='unknown', reason='timeout', message='Task time limit reached.')
                no_outputs = any(c.get('reason') == 'no_outputs' for c in report['checks'])
                report['verdict'], report['reason'] = aggregate(report['checks'], no_outputs)
                if report['verdict'] == 'unknown':
                    report['reason'] = 'timeout'
            return report
        finally:
            # EOF requests graceful cleanup. If the worker must be killed,
            # Windows closes its Job Object handles and kills solver descendants.
            try:
                process.stdin.close()
            except OSError:
                pass
            cleanup_deadline = min(hard_deadline, time.monotonic() + CLEANUP_SECONDS)
            if process.poll() is None:
                process.kill()
            process.wait(timeout=max(0.001, cleanup_deadline - time.monotonic()))
            stop_reader.set()
            for thread in threads:
                thread.join(timeout=max(0, cleanup_deadline - time.monotonic()))
            process.stdout.close()
            process.stderr.close()
