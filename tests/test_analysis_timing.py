"""The displayed timestamps are actual clock reads, not reconstructed endpoints."""
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from web_ui.analysis_timing import AnalysisTiming


class AnalysisTimingTests(unittest.TestCase):
    def timer(self, wall_delta, elapsed=.564321):
        start = datetime(2026, 12, 1, 16, 30, 20, 123456,
                         tzinfo=timezone(timedelta(hours=8)))
        monotonic = iter([100., 100. + elapsed])
        wall = iter([start, start + timedelta(seconds=wall_delta)])
        return AnalysisTiming('test_boundary', monotonic=lambda: next(monotonic),
                              wall_clock=lambda: next(wall)), start

    def test_real_wall_reads_and_monotonic_duration_share_the_record(self):
        timer, start = self.timer(.564300)
        report = timer.attach({'elapsed_seconds': 999, 'timing': {'source': 'worker'}})
        timing = report['timing']
        self.assertEqual(report['elapsed_seconds'], .56)
        self.assertEqual(timing['source'], 'backend')
        self.assertEqual(timing['started_at'], start.isoformat(timespec='microseconds'))
        self.assertEqual(timing['finished_at'], (start + timedelta(seconds=.5643)).isoformat(timespec='microseconds'))
        self.assertAlmostEqual(timing['elapsed_seconds'], .564321)
        self.assertAlmostEqual(timing['monotonic_finished_seconds'] - timing['monotonic_started_seconds'], timing['elapsed_seconds'])
        self.assertFalse(timing['wall_clock_adjusted'])
        self.assertIn(timing['started_at'], timing['log_lines'][0])
        self.assertIn(timing['finished_at'], timing['log_lines'][1])

    def test_wall_clock_jumps_are_preserved_and_do_not_change_elapsed(self):
        for delta in [-60., 60.]:
            with self.subTest(delta=delta):
                timer, start = self.timer(delta)
                report = timer.attach({})
                self.assertEqual(report['elapsed_seconds'], .56)
                self.assertEqual(report['timing']['wall_elapsed_seconds'], delta)
                self.assertEqual(report['timing']['finished_at'], (start + timedelta(seconds=delta)).isoformat(timespec='microseconds'))
                self.assertTrue(report['timing']['wall_clock_adjusted'])

    def test_delayed_publication_keeps_the_captured_boundary(self):
        timer, _ = self.timer(.5643)
        sample = timer.sample()
        timer._monotonic = lambda: 200.
        report = timer.attach({}, sample=sample, scope='captured_before_cleanup')
        self.assertEqual(report['elapsed_seconds'], .56)
        self.assertEqual(report['timing']['scope'], 'captured_before_cleanup')
        with self.assertRaises(RuntimeError):
            timer.attach(report)

    def test_system_logging_contains_both_correlated_real_events(self):
        with self.assertLogs('web_ui.analysis_timing', level='INFO') as captured:
            timer, _ = self.timer(.5643)
            report = timer.attach({})
        self.assertEqual(len(captured.records), 2)
        self.assertEqual([r.timing_event for r in captured.records], ['analysis_started', 'analysis_finished'])
        self.assertEqual({r.analysis_id for r in captured.records}, {report['timing']['analysis_id']})
        self.assertEqual(captured.records[-1].recorded_at, report['timing']['finished_at'])

    def test_high_resolution_duration_does_not_change_the_existing_budget_clock(self):
        budget = iter([100., 100.265])
        counter = iter([1000., 1000.276671])
        start = datetime(2026, 12, 1, tzinfo=timezone.utc)
        wall = iter([start, start + timedelta(seconds=.276671)])
        timer = AnalysisTiming('same_boundary', monotonic=lambda: next(budget),
                               performance_counter=lambda: next(counter),
                               wall_clock=lambda: next(wall))
        self.assertEqual(timer.started_monotonic, 100.)
        report = timer.attach({})
        self.assertEqual(report['elapsed_seconds'], .28)
        self.assertAlmostEqual(report['timing']['elapsed_seconds'], .276671)
        self.assertFalse(report['timing']['wall_clock_adjusted'])


if __name__ == '__main__':
    unittest.main()
