"""Synthetic cue evidence tests. No source recordings or model inference."""
import json
import math
import sys
import unittest
from unittest.mock import patch

import numpy as np
import stem_beats_cues as cues
import stem_beats_evidence as ev
from beat_this_grid import SMALL0_SHA256


def fixture():
    sr = ev.SR
    t = np.arange(40 * sr) / sr
    audio = (0.08 * np.sin(2 * np.pi * 440 * t)).astype('float32')
    source = dict(sha256='a' * 64, bytes=123, complete=True)
    grid = dict(version=1, backend='beat-this-onnx', model='small0', modelSha256=SMALL0_SHA256,
                preprocessingVersion=1, source=source, durationMs=40000,
                beatsMs=list(range(0, 40000, 500)), downbeatsMs=list(range(0, 40000, 2000)))
    return grid, source, audio


def ending(start, end=40):
    return dict(sourceSeconds=start, bpm=120., strength=.9, reason='ending',
                timingSource='fitted-grid', timingValidated=True, phraseEndSeconds=end)


def synthetic_payload():
    grid, source, audio = fixture()
    raw = [ending(5), ending(22), ending(22.5), ending(26), ending(30)]
    def natural(*args, evidence_sink=None):
        if evidence_sink:
            for q, f in zip(raw, (37., 37.5, 38., 38.5, 39.)):
                evidence_sink(q, f)
        return raw, {}
    fitted = dict(incoming=[dict(sourceSeconds=1., bpm=120., strength=1., reason='opening', timingSource='fitted-grid')],
                  outgoing=[], grid=dict(bpm=120), ending=None)
    with patch.object(cues, 'fitted_passages', return_value=fitted) as fit, \
         patch.object(cues, 'natural_finish_grid_cues', side_effect=natural):
        plain = cues.cues_from_whole_grid(grid, source, audio, ev.SR)
        result = cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True)
        assert fit.call_count == 2
    assert result['outgoing'] == plain['outgoing']
    return grid, result


@unittest.skipUnless(all(__import__('importlib').util.find_spec(m) for m in ('scipy', 'pyloudnorm')),
                     'needs the analyzer level stack')
class EvidenceTests(unittest.TestCase):
    def test_positive_and_association(self):
        grid, result = synthetic_payload()
        evidence = result['outgoingEvidence']
        self.assertEqual([e['timing'] for e in evidence['entries']], result['outgoing'])
        self.assertEqual([e['F'] for e in evidence['entries']], [37.5, 38.5, 39.])
        self.assertTrue(all(e['levels']['E']['reason'] == 'usable' for e in evidence['entries']))
        self.assertEqual(evidence['entries'][0]['L'], 39.5)
        self.assertEqual(evidence['method'], 'mono-k-3s-v1')
        self.assertEqual(evidence['source'], grid['source'])

    def test_ordinary_and_failure_preserve_timing_and_endpoint(self):
        grid, source, audio = fixture()
        q = dict(sourceSeconds=22., bpm=120., strength=.9, reason='ending',
                 timingSource='fitted-grid', phraseBars=8, phraseEndSeconds=36.)
        fitted = dict(incoming=[], outgoing=[q], grid=dict(bpm=120), ending=None)
        with patch.object(cues, 'fitted_passages', return_value=fitted), \
             patch.object(cues, 'independent_rhythm_incoming', return_value=[]), \
             patch.object(ev, 'level_curve', side_effect=ImportError):
            result = cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True)
        e = result['outgoingEvidence']['entries'][0]
        self.assertEqual((e['origin'], e['F'], e['levels']['E']['reason']), ('ordinary', None, 'unavailable'))
        self.assertEqual(result['outgoing'], [q])
        with patch.object(ev, 'level_curve', side_effect=ImportError):
            grid, source, audio = fixture()
            e = ev.outgoing_evidence(grid, source, audio, ev.SR,
                [dict(index=0, timing=ending(22), origin='natural', F=37.5)])['entries'][0]
            self.assertEqual(e['F'], 37.5)

    def test_clock_and_direct_integration(self):
        import pyloudnorm as pyln
        sr = ev.SR
        t = np.arange(15 * sr) / sr
        y = (np.sin(2 * np.pi * 440 * t) * np.where(t < 6, .1, np.where(t < 10, .025, .07))).astype('float32')
        original = y.copy()
        values = ev.level_curve(y, sr)
        weighted = y.astype('float64')
        for stage in pyln.Meter(sr)._filters.values():
            weighted = stage.apply_filter(weighted)
        for i, value in enumerate(values):
            end = ev.FIRST + i * ev.STEP
            mean = np.mean(weighted[end - ev.FIRST:end] ** 2)
            self.assertLessEqual(abs(value - round(10 * (-.691 + 10 * math.log10(mean)))), 1)
        np.testing.assert_array_equal(y, original)
        self.assertEqual(set(ev.level_curve(np.zeros(5 * sr), sr)), {-1000})
        self.assertGreater(ev.drawdown([0, 10, -20, 5]), 20)
        self.assertEqual(ev.probe(values, 7., len(y))['reason'], 'usable')
        self.assertEqual(ev.probe(values, 6.999, len(y))['reason'], 'short_history')
        self.assertEqual(ev.probe(values, 15.002, len(y), rounded_end=True)['reason'], 'bounds')
        self.assertEqual(ev.reduce_levels(values, 12., 11., 11.5, len(y))['tail']['reason'], 'short_interval')
        self.assertEqual(ev.reduce_levels(values, 12., 11., None, len(y))['tail']['reason'], 'missing_anchor')
        with self.assertRaises(ValueError):
            ev.level_curve(np.array([float('nan')]), sr)

    def test_real_natural_candidates_bind_before_stripping(self):
        sr = ev.SR
        audio = (0.05 * np.sin(2 * np.pi * 110 * np.arange(160 * sr) / sr)).astype('float32')
        beats = np.arange(0, 160, .5)
        bars = beats[::4]
        captured = {}
        result, diagnostics = cues.natural_finish_grid_cues(
            audio, sr, beats, bars, dict(bpm=120),
            evidence_sink=lambda q, f: captured.__setitem__(id(q), f))
        self.assertGreaterEqual(len(result), 2)
        self.assertEqual(len(captured), len(result))
        for q, d in zip(result, diagnostics['candidates']):
            self.assertEqual(captured[id(q)], d['endpoint'])
            self.assertNotIn('_fit', q)
            self.assertEqual(q['phraseEndSeconds'], 160.)

    def test_truncation_and_empty_do_not_measure_unselected_cues(self):
        grid, source, audio = fixture()
        raw = [ending(21 + i * 1.5) for i in range(12)]
        fitted = dict(incoming=[dict(sourceSeconds=1)], outgoing=[], grid=dict(bpm=120), ending=None)
        def natural(*args, evidence_sink=None):
            if evidence_sink:
                for q in raw:
                    evidence_sink(q, 39.)
            return raw, {}
        with patch.object(cues, 'fitted_passages', return_value=fitted), \
             patch.object(cues, 'natural_finish_grid_cues', side_effect=natural):
            result = cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True)
        self.assertEqual(len(result['outgoing']), 8)
        self.assertEqual([v['timing'] for v in result['outgoingEvidence']['entries']], result['outgoing'])
        with patch.object(cues, 'fitted_passages', return_value=fitted), \
             patch.object(cues, 'natural_finish_grid_cues', return_value=([], {})), \
             patch.object(ev, 'level_curve', side_effect=AssertionError('unexpected measurement')):
            result = cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True)
        self.assertNotIn('outgoingEvidence', result)

    def test_empty_and_invalid_grid(self):
        grid, source, audio = fixture()
        grid['beatsMs'], grid['downbeatsMs'] = [0], [0]
        self.assertEqual(cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True),
                         dict(incoming=[], outgoing=[]))
        with self.assertRaises(ValueError):
            cues.cues_from_whole_grid(grid, dict(source, sha256='b' * 64), audio, ev.SR, with_evidence=True)


if __name__ == '__main__':
    if '--fixture' in sys.argv:
        import analyze_worker
        _, payload = synthetic_payload()
        print(json.dumps(analyze_worker._ok({'stem_beats_cues': payload}), allow_nan=False, separators=(',', ':')))
    else:
        unittest.main()
