#!/usr/bin/env python3
# Regression test for main/head beat tracking graceful degradation (#1647).
# Run: `python3 scripts/analyzer_beat_test.py` (exit 0 = pass), and via
# scripts/analyzer-python.test.ts as part of `npm test`.
#
# NumPy is the only dependency. The worker's remaining audio/model boundaries
# are deterministic fakes so this drives real analyze() orchestration without
# librosa, torch, model weights, audio files, or network access.

import math
import os
import sys
import tempfile

try:
    import numpy as np
except ImportError:
    print("FAIL: numpy is required for this suite (pip install numpy)")
    sys.exit(1)

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyze_worker as aw  # noqa: E402

failures = 0


def test(name, fn):
    global failures
    try:
        fn()
        print(f"  ✓ {name}")
    except Exception as err:  # noqa: BLE001 — a failed assert is a reported case
        failures += 1
        print(f"  ✗ {name}\n      {err}")


class _FailingBeat:
    @staticmethod
    def beat_track(*_args, **_kwargs):
        raise ZeroDivisionError("float division by zero")


class _SuccessfulBeat:
    @staticmethod
    def beat_track(*_args, **_kwargs):
        return np.array([123.456]), np.array([0, 1, 2, 3, 4])


class _Feature:
    @staticmethod
    def chroma_cqt(*_args, **_kwargs):
        return np.zeros((12, 4), dtype=np.float32)


class _FakeLibrosa:
    feature = _Feature()

    def __init__(self, beat):
        self.beat = beat

    @staticmethod
    def get_duration(**_kwargs):
        return 30.0

    @staticmethod
    def to_mono(y):
        return y

    @staticmethod
    def frames_to_time(frames, **_kwargs):
        return np.asarray(frames, dtype=np.float64) * 0.5


def _analyze(beat):
    y = np.ones(4096, dtype=np.float32)
    logs = []
    originals = {
        "ensure_fast_decode": aw.ensure_fast_decode,
        "load_audio": aw.load_audio,
        "estimate_key": aw.estimate_key,
        "estimate_key_ranges": aw.estimate_key_ranges,
        "estimate_intro_ms": aw.estimate_intro_ms,
        "silence_edges_ms": aw.silence_edges_ms,
        "estimate_sections": aw.estimate_sections,
        "estimate_pace": aw.estimate_pace,
        "measure_loudness": aw.measure_loudness,
        "log": aw.log,
    }
    try:
        def fake_decode(path, complete=None):
            assert complete is False, complete
            return path, None

        aw.ensure_fast_decode = fake_decode
        aw.load_audio = lambda *_args, **_kwargs: (y, aw.ANALYZE_SR)
        aw.estimate_key = lambda _chroma: ("8A", 0.6)
        aw.estimate_key_ranges = lambda *_args, **_kwargs: []
        aw.estimate_intro_ms = lambda *_args, **_kwargs: 4321.0
        aw.silence_edges_ms = lambda *_args, **_kwargs: (0.0, 0.0, 0.0)
        aw.estimate_sections = lambda *_args, **_kwargs: [{"startMs": 0, "label": "intro"}]
        aw.estimate_pace = lambda *_args, **_kwargs: [{"atMs": 0, "value": 0.4}]
        aw.measure_loudness = lambda *_args, **_kwargs: (-9.5, -0.1)
        aw.log = logs.append

        result = aw.analyze(
            _FakeLibrosa(beat), path="clipped-live-recording.wav", embed=False,
            vocal=False, complete=False,
        )
        return result, logs
    finally:
        for name, value in originals.items():
            setattr(aw, name, value)


def t_main_beat_failure_keeps_independent_analysis():
    result, logs = _analyze(_FailingBeat())

    assert result["bpm"] is None, result
    assert "beats" not in result, result
    assert "bars" not in result, result
    assert result["key"] == "8A", result
    assert result["intro_ms"] == 4321, result
    assert result["sections"] == [{"startMs": 0, "label": "intro"}], result
    assert result["pace_curve"] == [{"atMs": 0, "value": 0.4}], result
    assert result["loudness_lufs"] == -9.5, result
    assert math.isfinite(result["confidence"]), result
    assert result["confidence"] == 0.3, "unknown BPM must not receive the tempo confidence bonus"
    assert "outro" not in result and "tail_silence_ms" not in result, result
    assert any("float division by zero" in line for line in logs), logs


def t_main_beat_success_keeps_numeric_bpm_and_grid():
    result, logs = _analyze(_SuccessfulBeat())

    assert result["bpm"] == 123.5, result
    assert result["beats"] == [0, 500, 1000, 1500, 2000], result
    assert result["bars"] == [0, 2000], result
    assert result["confidence"] == 0.8, result
    assert not logs, logs


def t_baseline_failure_removes_recovered_wav_but_not_caller_input():
    source_fd, source = tempfile.mkstemp(suffix=".audio")
    decoded_fd, decoded = tempfile.mkstemp(suffix=".wav")
    os.close(source_fd)
    os.close(decoded_fd)
    originals = {
        "ensure_fast_decode": aw.ensure_fast_decode,
        "get_embedder": aw.get_embedder,
        "load_audio": aw.load_audio,
    }
    seen = []
    try:
        def predecode(path, complete=None):
            assert path == source, path
            assert complete is False, complete
            return decoded, decoded

        aw.ensure_fast_decode = predecode
        aw.get_embedder = lambda force=False: None

        def fail_baseline(_librosa, path, **_kwargs):
            seen.append(path)
            raise RuntimeError("baseline decode failed")

        aw.load_audio = fail_baseline
        try:
            aw.analyze(
                _FakeLibrosa(_SuccessfulBeat()), path=source, embed=False,
                vocal=False, complete=False,
            )
            raise AssertionError("baseline failure was swallowed")
        except RuntimeError as err:
            assert str(err) == "baseline decode failed", err
    finally:
        for name, value in originals.items():
            setattr(aw, name, value)

    assert seen == [decoded], seen
    assert os.path.exists(source), source
    assert not os.path.exists(decoded), decoded
    os.remove(source)


def t_supporting_tempo():
    # Ten beats cannot establish a standalone BPM.
    short = np.arange(10) * 25
    for frames, reason in [(short, "too-few-beats"),
                           (np.cumsum([10, 40] * 10), "irregular-intervals"),
                           (np.cumsum([25] * 10 + [45] + [25] * 10), "unstable-spans"),
                           (np.arange(20) * 30, "pulse-fit-mismatch")]:
        evidence = {}
        assert aw.librosa_local_candidate(120, frames, 25600, diagnostics=evidence) is None
        assert evidence["rejection"] == reason
    assert aw.supporting_edge_tempo(120, short, 25600) == 120
    assert aw.supporting_edge_tempo(120, short[:9], 25600) is None
    assert aw.supporting_edge_tempo(60, short, 25600) is None
    assert aw.supporting_edge_tempo(120, np.cumsum([10, 40] * 10), 25600) is None
    partial = aw.librosa_track_candidate(np.arange(0, 60, .5), 120)
    assert partial["bpm"] is None and partial["supporting"] == 120
    single = aw.librosa_track_candidate(np.arange(0, 30, .5), 60)
    assert single["bpm"] is None and single["supporting"] is None


def t_span_tempo():
    beats = np.arange(0, 120, .5)
    assert aw._span_tempo(beats[:11]) is None
    assert aw._span_tempo([0] * 20) is None
    assert aw._span_tempo(np.delete(beats, 20)) == 120
    assert aw._span_tempo(np.r_[beats, np.arange(120, 240, .75)]) is None
    track = aw.librosa_track_candidate(beats, 120)
    edge = {"candidate": 80, "supporting": None}
    assert aw.contextual_edge(edge, beats, 100, 120, track)["candidate"] == 120
    assert aw.contextual_edge(edge, beats, 100, 120, dict(track, support=.6)) == edge
    assert aw.contextual_edge(edge, beats[:210], 100, 120, track) == edge
    changed = np.r_[beats[:200], np.arange(100, 120, .75)]
    assert aw.contextual_edge(edge, changed, 100, 120, track) == edge
    assert aw._span_tempo(changed[changed >= 120 - aw.OUTRO_SECONDS]) == 80


def t_stale_tail_keeps_head_and_track():
    from unittest.mock import patch, MagicMock
    import tempfile
    from contextlib import ExitStack

    with tempfile.NamedTemporaryFile() as audio, ExitStack() as stack:
        source = MagicMock(complete=True, duration_s=100, src_path=audio.name)
        source.load.return_value = (np.zeros(10000), 100)
        stack.enter_context(patch.object(aw.FileSource, "from_request", return_value=source))
        stack.enter_context(patch.object(aw, "pulse_track", return_value=(120, np.arange(200), 0)))
        stack.enter_context(patch.object(aw, "librosa_local_candidate", return_value=120))
        stack.enter_context(patch.object(aw, "librosa_track_candidate", return_value={
            "bpm": 120, "support": 1, "sections": []}))
        librosa = MagicMock()
        librosa.frames_to_time.return_value = np.arange(200) * .5
        result = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": True,
            "tail_window": {"duration_ms": 90000, "end_ms": 89000}})["librosa_tempos"]
        assert result["stale_tail_window"]
        assert result["head"]["candidate"] == 120
        assert result["track"]["bpm"] == 120
        assert result["tail"] is None
        assert result["windows"]["tailEnd"] == 0
        source.close.assert_called_once()
        # A complete response with a misleading header still yields BPM.
        source.duration_s = 90
        result = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": True})["librosa_tempos"]
        assert result["duration_reconciled"]
        assert result["track"]["bpm"] == 120
        from unittest.mock import patch
        with patch.object(aw, "librosa_track_candidate", return_value={"bpm": None, "support": 0, "sections": []}):
            librosa.beat.beat_track.return_value = (np.array([112.0]), np.array([0, 1]))
            legacy = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": True,
                "include_legacy_fallback": True})["librosa_tempos"]
            assert legacy["legacy_head"] == 112
            without = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": True})["librosa_tempos"]
            assert "legacy_head" not in without
        qualified = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": True,
            "include_legacy_fallback": True})["librosa_tempos"]
        assert "legacy_head" not in qualified
        source.complete = False
        result = aw.compare_librosa_tempos(librosa, {"path": audio.name, "complete": False})["librosa_tempos"]
        assert result["reason"] == "source-not-complete"


test("stale tail placement preserves head and track", t_stale_tail_keeps_head_and_track)
test("elapsed beat spans and contextual edges preserve real changes", t_span_tempo)
test("supporting evidence stays separate from qualified tempos", t_supporting_tempo)
print("main beat tracking")
test("a beat tracker exception keeps the rest of analysis", t_main_beat_failure_keeps_independent_analysis)
test("a successful beat tracker keeps numeric BPM and grids", t_main_beat_success_keeps_numeric_bpm_and_grid)
test("baseline errors clean recovered WAVs but preserve caller inputs", t_baseline_failure_removes_recovered_wav_but_not_caller_input)

if failures:
    print(f"✗ analyzer_beat_test.py: {failures} failure(s)")
    sys.exit(1)
print("✓ analyzer_beat_test.py passed")
