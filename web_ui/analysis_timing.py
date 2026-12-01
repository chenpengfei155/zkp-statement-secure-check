"""Server timing records sampled independently from the wall and monotonic clocks."""

from datetime import datetime, timezone
import logging
import math
import time
import uuid


LOGGER = logging.getLogger(__name__)


def _wall_now():
    return datetime.now(timezone.utc).astimezone()


def _timestamp(value):
    if not isinstance(value, datetime) or value.utcoffset() is None:
        raise ValueError('Analysis timestamps must include the server time zone.')
    return value.isoformat(timespec='microseconds')


class AnalysisTiming:
    """One parent-process interval, with the existing duration boundary preserved.

    A source worker may finish before its parent cleans up. ``sample`` lets that
    parent retain its actual result-validation endpoint without deriving a wall
    timestamp from a duration or extending the interval while publishing it.
    """

    def __init__(self, scope, *, monotonic=None, wall_clock=None, performance_counter=None):
        self.scope = scope
        self.analysis_id = uuid.uuid4().hex
        self._monotonic = monotonic or time.monotonic
        # Python 3.11's Windows monotonic budget clock can have a 15.6 ms
        # resolution. Keep it for existing deadlines, but measure the displayed
        # interval with the high-resolution monotonic performance counter.
        self._counter = performance_counter or (monotonic if monotonic is not None else time.perf_counter)
        self._wall_clock = wall_clock or _wall_now
        self.started_monotonic = self._monotonic()
        self._started_counter = self.started_monotonic if self._counter is self._monotonic else self._counter()
        self.started_at = self._wall_clock()
        self._attached = False
        LOGGER.info('Analysis started at %s; analysis_id=%s; scope=%s',
                    _timestamp(self.started_at), self.analysis_id, scope,
                    extra={'analysis_id': self.analysis_id,
                           'timing_event': 'analysis_started',
                           'recorded_at': _timestamp(self.started_at)})

    def sample(self):
        monotonic = self._monotonic()
        counter = monotonic if self._counter is self._monotonic else self._counter()
        return monotonic, self._wall_clock(), counter

    def attach(self, report, sample=None, scope=None):
        if self._attached:
            raise RuntimeError('The analysis timing record has already been finalized.')
        finished_sample = self.sample() if sample is None else sample
        _, finished_at, finished_counter = finished_sample
        elapsed = finished_counter - self._started_counter
        if not math.isfinite(elapsed) or elapsed < 0:
            raise ValueError('The monotonic analysis duration must be finite and nonnegative.')
        started = _timestamp(self.started_at)
        finished = _timestamp(finished_at)
        wall_elapsed = (finished_at - self.started_at).total_seconds()
        scope = scope or self.scope
        log_lines = [
            '[System]     Analysis started: ' + started,
            '[System]     Analysis finished: ' + finished,
            f'[Timeit]     Measured interval: {elapsed:.6f} s (monotonic)',
        ]
        report['elapsed_seconds'] = round(elapsed, 2)
        # Always replace any child-supplied or previously assembled timing data.
        report['timing'] = {
            'version': 1, 'source': 'backend', 'analysis_id': self.analysis_id,
            'started_at': started, 'finished_at': finished,
            'elapsed_seconds': elapsed, 'clock': 'monotonic', 'scope': scope,
            'clock_source': 'time.perf_counter',
            'monotonic_started_seconds': self._started_counter,
            'monotonic_finished_seconds': finished_counter,
            'wall_elapsed_seconds': wall_elapsed,
            'wall_clock_adjusted': abs(wall_elapsed - elapsed) > 0.05,
            'log_lines': log_lines,
        }
        LOGGER.info('Analysis finished at %s; analysis_id=%s; elapsed_seconds=%.9f; scope=%s',
                    finished, self.analysis_id, elapsed, scope,
                    extra={'analysis_id': self.analysis_id,
                           'timing_event': 'analysis_finished',
                           'recorded_at': finished,
                           'elapsed_seconds': elapsed})
        self._attached = True
        return report
