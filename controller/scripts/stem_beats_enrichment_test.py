"""Synthetic parity and routing tests for the outgoing-only analyzer facet."""
import importlib.util
import json
import subprocess
import unittest
from types import SimpleNamespace
from unittest.mock import patch

import numpy as np
import analyze_worker as worker
import stem_beats_cues as cues
import stem_beats_evidence as ev
from stem_beats_evidence_test import fixture, ending

HAVE_LEVELS = all(importlib.util.find_spec(m) for m in ("scipy", "pyloudnorm"))


def synthetic_result(origin="natural", independent=False, targeted=True):
    grid, source, audio = fixture()
    ordinary = dict(sourceSeconds=22., bpm=120., strength=.9, reason="ending",
                    timingSource="fitted-grid", phraseEndSeconds=36.)
    natural = ending(22)
    opening = dict(sourceSeconds=1., bpm=120., strength=1., reason="opening", timingSource="fitted-grid")
    fitted = dict(incoming=[] if independent else [opening], outgoing=[ordinary] if origin == "ordinary" else [],
                  grid=dict(bpm=120), ending=None)

    def terminal(*args, evidence_sink=None):
        rows = [dict(natural, sourceSeconds=at) for at in (22., 26., 30.)]
        if evidence_sink:
            for q, endpoint in zip(rows, (37.5, 38.5, 39.)):
                evidence_sink(q, endpoint)
        return rows, {}

    with patch.object(cues, "fitted_passages", return_value=fitted), \
         patch.object(cues, "natural_finish_grid_cues", side_effect=terminal), \
         patch.object(cues, "independent_rhythm_incoming", return_value=[opening]) as incoming:
        if targeted:
            incoming.side_effect = AssertionError("independent incoming must not run")
            result = cues.outgoing_cue_enrichment(grid, source, audio, ev.SR)
        else:
            result = cues.cues_from_whole_grid(grid, source, audio, ev.SR, with_evidence=True)
    return result


@unittest.skipUnless(HAVE_LEVELS, "needs analyzer K-weighting dependencies")
class EnrichmentTests(unittest.TestCase):
    def test_exact_parity_and_one_level_pass(self):
        for origin in ("ordinary", "natural"):
            for independent in (False, True):
                with self.subTest(origin=origin, independent=independent):
                    full = synthetic_result(origin, independent, False)
                    with patch.object(ev, "level_curve", wraps=ev.level_curve) as levels:
                        targeted = synthetic_result(origin, independent)
                    self.assertEqual(levels.call_count, 1)
                    self.assertEqual(targeted["operation"], "stem-beats-outgoing-v1")
                    self.assertEqual(targeted["outgoing"], full["outgoing"])
                    self.assertEqual(targeted["outgoingEvidence"], full["outgoingEvidence"])
                    entry = targeted["outgoingEvidence"]["entries"][0]
                    self.assertEqual(entry["origin"], origin)
                    self.assertEqual(entry["levels"]["E"]["reason"], "usable")
                    self.assertEqual(entry["F"], 37.5 if origin == "natural" else None)

    def test_invalid_empty_and_level_failure(self):
        grid, source, audio = fixture()
        with self.assertRaises(ValueError):
            cues.outgoing_cue_enrichment(grid, dict(source, bytes=124), audio, ev.SR)
        with patch.object(ev, "level_curve", side_effect=ImportError):
            result = synthetic_result()
        entry = result["outgoingEvidence"]["entries"][0]
        self.assertEqual(entry["F"], 37.5)
        self.assertEqual(entry["levels"]["E"]["reason"], "unavailable")
        with patch.object(cues, "fitted_passages", return_value=dict(incoming=[], outgoing=[], grid={}, ending=None)), \
             patch.object(cues, "natural_finish_grid_cues", return_value=([], {})), \
             patch.object(cues, "independent_rhythm_incoming", side_effect=AssertionError):
            self.assertEqual(cues.outgoing_cue_enrichment(grid, source, audio, ev.SR)["outgoing"], [])

    def test_worker_dispatch_opt_in_decode_and_source_change(self):
        grid, source, audio = fixture()
        req = dict(facets=["stem_beats_cue_enrichment"], path="/synthetic", complete=True,
                   whole_beat_grid_opt_in=True, stem_beats_grid=grid)
        self.assertEqual(worker.analyze_facet_request(None, dict(req, whole_beat_grid_opt_in=False))
                         ["facets"]["stem_beats_cue_enrichment"]["status"], "unavailable")
        with patch.object(worker, "source_fingerprint", side_effect=[source, source]) as fingerprint, \
             patch.object(worker.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=audio.tobytes())) as decode, \
             patch.object(worker, "probe_audio_format", return_value=SimpleNamespace(duration_ms=40000)), \
             patch.object(cues, "outgoing_cue_enrichment", return_value={"operation": "sentinel"}) as target:
            result = worker.analyze_facet_request(None, req)
        self.assertEqual(result["facets"]["stem_beats_cue_enrichment"]["data"]["stem_beats_cues"],
                         {"operation": "sentinel"})
        self.assertEqual((decode.call_count, fingerprint.call_count, target.call_count), (1, 2, 1))
        with patch.object(worker, "source_fingerprint", side_effect=[source, dict(source, bytes=124)]), \
             patch.object(worker.subprocess, "run", return_value=SimpleNamespace(returncode=0, stdout=audio.tobytes())), \
             patch.object(worker, "probe_audio_format", return_value=SimpleNamespace(duration_ms=40000)), \
             patch.object(cues, "outgoing_cue_enrichment", return_value={}):
            self.assertEqual(worker.analyze_facet_request(None, req)["facets"]["stem_beats_cue_enrichment"]["status"], "failed")

    def test_shared_decoder_recovers_trailing_tag_without_changing_timing(self):
        grid, source, audio = fixture()
        req = dict(facets=["stem_beats_cue_enrichment"], path="/synthetic", complete=True,
                   whole_beat_grid_opt_in=True, stem_beats_grid=grid)
        strict = SimpleNamespace(returncode=1, stdout=audio[:int(len(audio) * .99)].tobytes(),
                                 stderr=b"trailing tag")
        accepted = SimpleNamespace(returncode=0, stdout=audio.tobytes(), stderr=b"")
        expected = {"outgoing": [{"sourceSeconds": 22.0}], "outgoingEvidence": {"version": 1}}
        with patch.object(worker, "source_fingerprint", return_value=source), \
             patch.object(worker.subprocess, "run", side_effect=[strict, accepted]) as decode, \
             patch.object(worker, "probe_audio_format", return_value=SimpleNamespace(duration_ms=40000)), \
             patch.object(cues, "outgoing_cue_enrichment", return_value=expected) as fit:
            cell = worker.analyze_facet_request(None, req)["facets"]["stem_beats_cue_enrichment"]
        self.assertEqual(cell["data"]["stem_beats_cues"], expected)
        self.assertEqual(decode.call_count, 2)
        self.assertIn("-xerror", decode.call_args_list[0].args[0])
        self.assertNotIn("-xerror", decode.call_args_list[1].args[0])
        import numpy as np
        np.testing.assert_array_equal(fit.call_args.args[2], audio)
        self.assertEqual(fit.call_args.args[0], grid)

    def test_unavailable_decoder_and_non_enrichment_errors_remain_distinct(self):
        grid, source, audio = fixture()
        req = dict(facets=["stem_beats_cue_enrichment"], path="/synthetic", complete=True,
                   whole_beat_grid_opt_in=True, stem_beats_grid=grid)
        with patch.object(worker, "source_fingerprint", return_value=source), \
             patch.object(worker, "decode_for_grid", side_effect=FileNotFoundError("private")), \
             patch.object(cues, "outgoing_cue_enrichment") as fit:
            cell = worker.analyze_facet_request(None, req)["facets"]["stem_beats_cue_enrichment"]
            self.assertEqual(cell["status"], "unavailable")
            fit.assert_not_called()
        with patch.object(worker, "source_fingerprint", return_value=source), \
             patch.object(worker, "decode_for_grid", side_effect=RuntimeError("decode rejected")), \
             patch.object(worker, "_cue_decode_failed") as mapped:
            cell = worker.analyze_facet_request(None, dict(req, facets=["stem_beats_cues"]))["facets"]["stem_beats_cues"]
            self.assertEqual(cell["status"], "failed")
            mapped.assert_not_called()

    def test_completed_decode_failures_are_private_and_never_fit(self):
        grid, source, audio = fixture()
        private = "/private/secret https://user:token@example.invalid/audio"
        req = dict(facets=["stem_beats_cue_enrichment"], url=private,
                   whole_beat_grid_opt_in=True, stem_beats_grid=grid)
        cases = [
            (RuntimeError("rejected recording"), None),
            (subprocess.TimeoutExpired(private, 1), None),
            (subprocess.CalledProcessError(183, private, output=audio[:100].tobytes(), stderr=private), 183),
            (subprocess.CalledProcessError(7, private, output=b"partial", stderr=private), 7),
            (SimpleNamespace(returncode=0, stdout=b""), None),
            (SimpleNamespace(returncode=0, stdout=np.array([np.nan], dtype="<f4").tobytes()), None),
            (SimpleNamespace(returncode=0, stdout=audio[:100].tobytes()), None),
        ]
        for outcome, code in cases:
            with self.subTest(code=code, outcome=type(outcome).__name__), \
                 patch.object(worker, "fetch_audio", return_value=(private, None)), \
                 patch.object(worker, "source_fingerprint", return_value=source) as fingerprint, \
                 patch.object(worker, "_remove_owned_download") as cleanup, \
                 patch.object(worker, "probe_audio_format", return_value=SimpleNamespace(duration_ms=40000)), \
                 patch.object(worker.subprocess, "run") as decode, \
                 patch.object(cues, "outgoing_cue_enrichment", side_effect=AssertionError) as fit, \
                 patch.object(ev, "level_curve", side_effect=AssertionError) as levels, \
                 patch.object(worker, "get_downbeat_tracker", side_effect=AssertionError) as inference:
                if isinstance(outcome, Exception):
                    decode.side_effect = outcome
                else:
                    decode.return_value = outcome
                cell = worker.analyze_facet_request(None, req)["facets"]["stem_beats_cue_enrichment"]
                self.assertEqual((cell["status"], cell["code"], cell["stage"]),
                                 ("failed", "recording_decode_failed", "decode"))
                self.assertEqual(cell.get("exitCode"), code)
                self.assertNotIn("secret", json.dumps(cell))
                self.assertNotIn("token", json.dumps(cell))
                self.assertEqual(decode.call_count, 1)
                self.assertEqual(fingerprint.call_count, 1)
                cleanup.assert_called_once_with(True, private)
                fit.assert_not_called()
                levels.assert_not_called()
                inference.assert_not_called()


if __name__ == "__main__":
    unittest.main()
