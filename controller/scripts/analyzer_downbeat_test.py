#!/usr/bin/env python3
# The bar grid's downbeat tracker (ANALYZE_DOWNBEATS=beat-this). Run:
# `python3 scripts/analyzer_downbeat_test.py` (exit 0 = pass), and via
# scripts/analyzer-python.test.ts as part of `npm test`.
#
# What this pins, in the order it matters:
#   - off is today's grid: unset, empty, "off" and an UNKNOWN value all mean
#     librosa's beats with every 4th as a bar, and an unknown one says so;
#   - a missing onnxruntime, a missing model or a failed inference falls back
#     to exactly that grid, logged once, never a failed analysis; a missing
#     runtime or model (every lean image) says the heavy image is needed, and
#     a model that is there but won't load says that instead;
#   - with the tracker on, beats and bars both come from it, bars are a
#     subset of beats, and the tail window's offset is applied;
#   - the chunking and peak picking match upstream's semantics on hand cases
#     (tools/beat-this/parity.py proves them against upstream itself);
#   - on cu124 (onnxruntime-gpu 1.20.2, no preload_dlls()) the GPU loader
#     preloads cuDNN only when torch.cuda.is_available(), and the images' build
#     check fails when that preload leaves a library the CUDA provider needs
#     unloaded (#2705);
#   - with onnxruntime, librosa and the model present (the heavy analyzer
#     image),
#     a synthetic 4/4 band track whose first downbeat is one beat in gets its
#     bars on the real downbeats.
#
# NumPy is the only hard dependency. The last case skips without the model
# runtime, like vocal_gate_test.py's torch case.

import importlib.util
import io
import os
import sys
import tempfile
import types
from contextlib import redirect_stderr, redirect_stdout
from unittest.mock import patch

try:
    import numpy as np
except ImportError:
    print("FAIL: numpy is required for this suite (pip install numpy)")
    sys.exit(1)

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
os.environ.pop("ANALYZE_DOWNBEATS", None)
import analyze_worker as aw  # noqa: E402
import beat_this_grid as grid  # noqa: E402
from synthetic_band import band_track  # noqa: E402

failures = 0


def test(name, fn):
    global failures
    try:
        fn()
        print(f"  ✓ {name}")
    except Exception as err:  # noqa: BLE001 — a failed assert is a reported case
        failures += 1
        print(f"  ✗ {name}\n      {err}")


class _FakeLibrosa:
    """frames_to_time only: frame k is k * 0.5 s, so a grid is easy to read."""

    @staticmethod
    def frames_to_time(frames, **_kwargs):
        return np.asarray(frames, dtype=np.float64) * 0.5


FRAMES = np.arange(10)  # beats at 0, 0.5, ... 4.5 s


def todays_grid(offset_s=0.0):
    beats = [int(round((offset_s + 0.5 * k) * 1000.0)) for k in range(10)]
    return beats, beats[::4]


def with_state(fn, mode, tracker=None, failed=False, model=None):
    """Run fn with the tracker's module state set, then restore it."""
    saved = {k: getattr(aw, k) for k in (
        "DOWNBEATS", "BEAT_THIS_MODEL", "_downbeat_tracker", "_downbeat_failed",
        "_downbeat_infer_logged", "_downbeat_release_started", "log",
    )}
    logs = []
    try:
        aw.DOWNBEATS = mode
        aw._downbeat_tracker = tracker
        aw._downbeat_failed = failed
        aw._downbeat_infer_logged = False
        aw._downbeat_release_started = True  # never start the release thread here
        if model is not None:
            aw.BEAT_THIS_MODEL = model
        aw.log = logs.append
        return fn(logs)
    finally:
        for k, v in saved.items():
            setattr(aw, k, v)


def mode_for(value):
    saved = os.environ.get("ANALYZE_DOWNBEATS")
    err = io.StringIO()
    try:
        if value is None:
            os.environ.pop("ANALYZE_DOWNBEATS", None)
        else:
            os.environ["ANALYZE_DOWNBEATS"] = value
        with redirect_stderr(err):
            return aw.downbeats_mode(), err.getvalue()
    finally:
        if saved is None:
            os.environ.pop("ANALYZE_DOWNBEATS", None)
        else:
            os.environ["ANALYZE_DOWNBEATS"] = saved


def t_flag_values():
    for value in (None, "", "   ", "off", "librosa", "0", "false"):
        mode, err = mode_for(value)
        assert mode is None, (value, mode)
        assert err == "", (value, err)
    for value in ("beat-this", " Beat-This "):
        mode, err = mode_for(value)
        assert mode == "beat-this", (value, mode)
        assert err == "", (value, err)


def t_unknown_value_is_off_and_says_so():
    for value in ("beatthis", "madmom", "1", "true"):
        mode, err = mode_for(value)
        assert mode is None, (value, mode)
        assert "not recognised" in err and "librosa's bar grid" in err, (value, err)


def t_off_is_todays_grid_and_loads_nothing():
    class Exploding:
        def __init__(self, *_a, **_k):
            raise AssertionError("tracker constructed with the flag off")

    saved = aw.DownbeatTracker
    try:
        aw.DownbeatTracker = Exploding

        def run(logs):
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES) == todays_grid()
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES, offset_s=91.25) == todays_grid(91.25)
            assert logs == [], logs

        with_state(run, None)
    finally:
        aw.DownbeatTracker = saved


def t_missing_model_falls_back_logged_once():
    # A stand-in onnxruntime, so the missing FILE is what fails here even on a
    # host without the runtime (the next case covers a missing runtime).
    saved = sys.modules.get("onnxruntime", "absent")
    sys.modules["onnxruntime"] = types.ModuleType("onnxruntime")
    try:
        def run(logs):
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES) == todays_grid()
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES, offset_s=3.0) == todays_grid(3.0)
            assert aw._downbeat_failed is True
            loads = [m for m in logs if "needs onnxruntime and the Beat This model" in m]
            assert len(loads) == 1 and len(logs) == 1, logs
            assert "no Beat This model at" in loads[0], loads
            assert "librosa's bar grid" in loads[0], loads

        with_state(run, "beat-this", model=os.path.join(HERE, "no-such-beat-this.onnx"))
    finally:
        if saved == "absent":
            sys.modules.pop("onnxruntime", None)
        else:
            sys.modules["onnxruntime"] = saved


def t_missing_onnxruntime_falls_back():
    saved = sys.modules.get("onnxruntime", "absent")
    sys.modules["onnxruntime"] = None  # makes `import onnxruntime` raise ImportError
    try:
        def run(logs):
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES) == todays_grid()
            assert aw._downbeat_failed is True
            assert any("needs onnxruntime and the Beat This model" in m for m in logs), logs

        with_state(run, "beat-this", model=__file__)
    finally:
        if saved == "absent":
            sys.modules.pop("onnxruntime", None)
        else:
            sys.modules["onnxruntime"] = saved


def t_unloadable_model_is_not_blamed_on_the_image():
    class Unloadable(aw.DownbeatTracker):
        def load(self):
            raise RuntimeError("INVALID_PROTOBUF")

    saved = aw.DownbeatTracker
    try:
        aw.DownbeatTracker = Unloadable

        def run(logs):
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES) == todays_grid()
            assert aw.get_downbeat_tracker() is None
            assert len(logs) == 1, logs
            assert "load failed (INVALID_PROTOBUF)" in logs[0], logs
            assert "heavy" not in logs[0], logs

        with_state(run, "beat-this", model=__file__)
    finally:
        aw.DownbeatTracker = saved


def t_gpu_load_preloads_cudnn_only_with_a_visible_card():
    """#2705: on cu124 (onnxruntime-gpu 1.20.2, no preload_dlls()) the GPU
    loader preloads nvidia/cudnn/lib/*.so.9 only when torch.cuda.is_available(),
    so a driverless host still falls back to the CPU instead of crashing."""
    saved_ort = sys.modules.get("onnxruntime", "absent")
    saved_torch = sys.modules.get("torch", "absent")
    import importlib.metadata as real_metadata
    created = []

    class Session:
        def get_providers(self):
            return ["CUDAExecutionProvider", "CPUExecutionProvider"]

        def disable_fallback(self):
            pass

        def get_inputs(self):
            return [types.SimpleNamespace(name="spect")]

    def fake_ort(with_preload):
        ort = types.ModuleType("onnxruntime")
        ort.SessionOptions = lambda: types.SimpleNamespace(
            intra_op_num_threads=0, inter_op_num_threads=0)
        ort.get_available_providers = lambda: ["CUDAExecutionProvider", "CPUExecutionProvider"]
        if with_preload:
            ort.preload_dlls = lambda: created.append("ort_preload")
        def inference_session(path, options, providers):
            created.append(tuple(providers))
            return Session()
        ort.InferenceSession = inference_session
        return ort

    def fake_torch(available):
        torch = types.ModuleType("torch")
        torch.cuda = types.SimpleNamespace(is_available=lambda: available)
        return torch

    def run(cuda_available, has_preload_dlls):
        created.clear()
        sys.modules["onnxruntime"] = fake_ort(with_preload=has_preload_dlls)
        sys.modules["torch"] = fake_torch(cuda_available)
        grid.preload_cudnn_libs = lambda: created.append("cudnn_preload")
        try:
            grid.DownbeatTracker(__file__, 1, device="gpu").load()
            return list(created)
        finally:
            grid.preload_cudnn_libs = preload_cudnn_libs

    preload_cudnn_libs = grid.preload_cudnn_libs
    real_version = real_metadata.version
    try:
        real_metadata.version = lambda name: "1.20.2" if name == "onnxruntime-gpu" else real_version(name)
        opened = ("CUDAExecutionProvider", "CPUExecutionProvider")
        for card, has_preload_dlls, expected in (
            (True, False, ["cudnn_preload", opened]),
            (False, False, [opened]),
            # cu128's own preload_dlls does the job, card or not, and the cuDNN
            # path stays out of its way.
            (True, True, ["ort_preload", opened]),
            (False, True, ["ort_preload", opened]),
        ):
            got = run(card, has_preload_dlls)
            assert got == expected, (card, has_preload_dlls, got)
    finally:
        real_metadata.version = real_version
        grid.preload_cudnn_libs = preload_cudnn_libs
        for name, saved in (("onnxruntime", saved_ort), ("torch", saved_torch)):
            if saved == "absent":
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = saved


def t_cuda_build_check_wants_libraries_loaded():
    """#2705: the build check fails on a library the CUDA provider needs that
    the loader's preload left unloaded, wherever its file sits, and it imports
    torch before onnxruntime (cu128's onnxruntime cannot be imported first)."""
    path = os.path.normpath(os.path.join(
        HERE, "..", "..", "docker", "analyzer", "check_cuda_provider.py"))
    spec = importlib.util.spec_from_file_location("check_cuda_provider", path)
    chk = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(chk)
    ldd = (
        "\tlibcudart.so.12 => not found\n"
        "\tlibcudnn_adv.so.9 => not found\n"
        "\tlibcuda.so.1 => not found\n"
        "\tlibc.so.6 => /lib/libc.so.6 (0x1)\n")
    assert chk.unresolved_libraries(ldd) == ["libcudart.so.12", "libcudnn_adv.so.9"]
    # The real linker: libc is loaded in this process, the other is nowhere.
    assert chk.is_loaded("libc.so.6")
    assert not chk.is_loaded("libsubwave_absent.so.9")

    with tempfile.TemporaryDirectory() as site:
        for name, source in (
            ("torch", "import types\ncuda = types.SimpleNamespace(is_available=lambda: False)\n"),
            ("onnxruntime", "import sys\nassert 'torch' in sys.modules, 'onnxruntime before torch'\n"),
        ):
            os.makedirs(os.path.join(site, name, "capi"))
            with open(os.path.join(site, name, "__init__.py"), "w") as module:
                module.write(source)
        provider = os.path.join(site, "onnxruntime", "capi", "libonnxruntime_providers_cuda.so")
        open(provider, "wb").close()

        def run(preloads):
            loaded = {"libcudart.so.12"}  # what importing torch brings
            out = io.StringIO()
            with patch.object(sys, "path", [site, *sys.path]), \
                    patch.dict(sys.modules), \
                    patch.object(chk, "is_loaded", lambda name: name in loaded), \
                    patch.object(chk.subprocess, "run", lambda *_a, **_k: types.SimpleNamespace(
                        returncode=0, stdout=ldd, stderr="")), \
                    patch.object(grid, "preload_cudnn_libs", lambda: loaded.update(preloads)), \
                    redirect_stderr(out), redirect_stdout(out):
                for name in ("torch", "onnxruntime"):
                    sys.modules.pop(name, None)
                return chk.main(), out.getvalue()

        code, said = run(["libcudnn_adv.so.9"])
        assert code == 0, said
        code, said = run([])
        assert code == 1 and "libcudnn_adv.so.9" in said and "libcudart" not in said, said
        os.remove(provider)
        assert run([])[0] == 1


def t_inference_failure_falls_back_logged_once():
    class Broken:
        def track(self, *_a):
            raise RuntimeError("bad chunk")

    def run(logs):
        for _ in range(3):
            assert aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES) == todays_grid()
        assert len([m for m in logs if "inference failed" in m]) == 1, logs
        assert aw._downbeat_tracker is not None  # one bad window keeps the model

    with_state(run, "beat-this", tracker=Broken())


def t_tracker_grid_with_offset():
    class Fixed:
        def track(self, *_a):
            return np.array([0.12, 0.62, 1.12, 1.62, 2.12]), np.array([0.62, 2.12])

    def run(_logs):
        beats, bars = aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES)
        assert beats == [120, 620, 1120, 1620, 2120], beats
        assert bars == [620, 2120], bars
        beats, bars = aw.bar_grid(None, 22050, _FakeLibrosa(), FRAMES, offset_s=200.0)
        assert bars == [200620, 202120], bars
        assert set(bars) <= set(beats), (beats, bars)

    with_state(run, "beat-this", tracker=Fixed())


def t_chunk_starts():
    # A 20 s tail (1001 frames) is one short chunk; a 30 s window (1501) is two
    # full chunks with the last pulled back; a 40 s head (2001) likewise.
    assert grid.bt_chunk_starts(1001) == [-6]
    assert grid.bt_chunk_starts(1488) == [-6]
    assert grid.bt_chunk_starts(1501) == [-6, 7]
    assert grid.bt_chunk_starts(2001) == [-6, 507]
    assert grid.bt_chunk_starts(3000) == [-6, 1482, 1506]
    assert len(grid.bt_chunk(np.zeros((1001, 128), np.float32), -6)) == 1013
    assert len(grid.bt_chunk(np.zeros((1501, 128), np.float32), 7)) == 1500


def t_frame_logits_cover_every_frame_once():
    # An identity "model" must reconstruct its input exactly: every frame is
    # written, from the earliest chunk that keeps it.
    rng = np.random.default_rng(7)
    for n in (40, 1001, 1501, 2001, 4321):
        spect = rng.standard_normal((n, 128)).astype(np.float32)
        beat, down = grid.bt_frame_logits(spect, lambda c: (c[:, 0].copy(), c[:, 1].copy()))
        assert np.array_equal(beat, spect[:, 0]) and np.array_equal(down, spect[:, 1]), n


def t_peaks_and_snapping():
    x = np.full(60, -5.0, np.float32)
    x[[10, 11, 12]] = 2.0   # a plateau: upstream's running mean gives 10.5, then 12
    x[30] = 1.0
    x[33] = 0.5             # within 3 frames of a bigger peak: not a peak
    x[50] = -0.1            # a local max below zero: not a beat
    assert list(grid.bt_peak_frames(x)) == [10.5, 12.0, 30.0], list(grid.bt_peak_frames(x))
    d = np.full(60, -5.0, np.float32)
    d[29] = 3.0             # snaps to the beat at frame 30
    d[13] = 3.0             # snaps to frame 12
    beats, downs = grid.bt_beats_downbeats(x, d)
    assert list(downs) == [12.0 / 50, 30.0 / 50], list(downs)
    assert set(downs) <= set(beats)


def t_no_beats_means_no_downbeats():
    # Speech or ambient audio: no beat peak, but the downbeat head still finds
    # a few. The grid is empty, which validates (the worker stores it as
    # sparse), instead of unsnapped downbeats that validate_grid refuses.
    x = np.full(60, -5.0, np.float32)
    d = np.full(60, -5.0, np.float32)
    d[[13, 41]] = 3.0
    beats, downs = grid.bt_beats_downbeats(x, d)
    assert len(beats) == 0 and len(downs) == 0, (list(beats), list(downs))
    grid.validate_grid(beats, downs, 60 / 50)


def t_real_model_finds_band_downbeats():
    model = os.environ.get("BEAT_THIS_MODEL", "").strip() or "/opt/analyzer/models/beat_this-small0.onnx"
    have = all(importlib.util.find_spec(m) is not None for m in ("onnxruntime", "librosa"))
    if not have or not os.path.isfile(model):
        print("      (skipped: needs onnxruntime, librosa and the Beat This model)")
        return
    import librosa

    y, truth = band_track()

    def run(logs):
        out = aw.facet_head(y, 22050, librosa)
        assert any("downbeat model loaded" in m for m in logs), logs
        bars = np.array(out.get("bars", [])) / 1000.0
        assert set(out.get("bars", [])) <= set(out.get("beats", [])), "bars must be a subset of beats"
        assert len(bars) >= 10, (logs, out.get("bars"))
        precision = np.mean([float(np.min(np.abs(truth - b))) <= 0.07 for b in bars])
        recall = np.mean([float(np.min(np.abs(bars - d))) <= 0.07 for d in truth])
        assert precision >= 0.9 and recall >= 0.9, (
            precision, recall, list(np.round(bars, 2)), list(np.round(truth, 2)))

    with_state(run, "beat-this", model=model)



def t_tail_grid_survives_librosa_failure():
    class TailLibrosa(_FakeLibrosa):
        to_mono = staticmethod(lambda y: y)
        feature = types.SimpleNamespace(rms=lambda **_kw: np.array([[0.5] * 40]))
        beat = types.SimpleNamespace(beat_track=lambda **_kw: (_ for _ in ()).throw(ZeroDivisionError("tempo failed")))

    class Fixed:
        model_sha256 = grid.SMALL0_SHA256

        def track(self, *_a):
            return np.array([0.12, 0.62, 1.12, 1.62]), np.array([0.62])

    def run(logs):
        with patch.object(aw, "measure_loudness", return_value=(None, None)):
            out = aw.facet_tail(np.ones(20000), 1000, 180.0, 200.0, TailLibrosa)
        assert out["beats"] == [180120, 180620, 181120, 181620], out
        assert out["bars"] == [180620], out
        assert "bpm" not in out, out
        provenance = out["gridProvenance"]
        assert provenance["windowStartMs"] == 180000
        assert provenance["windowEndMs"] == 200000
        assert provenance["evidence"]["librosaBeatSupport"] is None
        assert any("tempo tracking failed" in m for m in logs)

    with_state(run, "beat-this", tracker=Fixed())

    def legacy(_logs):
        with patch.object(aw, "measure_loudness", return_value=(None, None)):
            out = aw.facet_tail(np.ones(20000), 1000, 180.0, 200.0, TailLibrosa)
        assert "beats" not in out and "bars" not in out and "gridProvenance" not in out, out
        assert out["ending"] == "cold", out

    with_state(legacy, None)


def t_evidence_never_vetoes_and_fallback_is_unlabelled():
    class Fixed:
        model_sha256 = "a" * 64

        def track(self, *_a):
            return np.array([0.25, 0.75, 1.25, 1.75]), np.array([0.75])

    def run(_logs):
        beats, bars, provenance = aw.measure_bar_grid(np.ones(5000), 1000, _FakeLibrosa, FRAMES)
        assert beats == [250, 750, 1250, 1750] and bars == [750]
        assert provenance["model"] == "custom"
        assert provenance["evidence"]["librosaBeatSupport"] == 0
        assert provenance["evidence"]["intervalSupport"] == 1
        assert provenance["evidence"]["medianBpm"] == 120
        # An unavailable comparison still cannot replace the learned grid.
        with patch.object(_FakeLibrosa, "frames_to_time", side_effect=RuntimeError("reference failed")):
            beats2, bars2, provenance2 = aw.measure_bar_grid(np.ones(5000), 1000, _FakeLibrosa, FRAMES)
        assert (beats2, bars2) == (beats, bars)
        assert provenance2["evidence"]["librosaBeatSupport"] is None

    with_state(run, "beat-this", tracker=Fixed())

    def unlabelled(_logs):
        assert_unlabelled(aw.measure_bar_grid(None, 22050, _FakeLibrosa, FRAMES))
    with_state(unlabelled, None)
    with_state(unlabelled, "beat-this", failed=True)


def assert_unlabelled(result):
    assert result[:2] == todays_grid(), result
    assert result[2] is None, result


def t_invalid_output_and_missing_evidence():
    for beats, bars in (([0.1, float("nan")], []), ([0.2, 0.1], []),
                        ([-0.1], []), ([6.0], []), ([0.1], [0.2]), ([], [0.2])):
        try:
            grid.validate_grid(np.array(beats), np.array(bars), 5.0)
        except ValueError:
            continue
        raise AssertionError((beats, bars))
    grid.validate_grid(np.array([]), np.array([]), 5.0)
    assert grid.grid_evidence([], []) == {
        "medianBpm": None, "intervalSupport": None, "librosaBeatSupport": None}


def t_facet_provenance_binds_source_once():
    with tempfile.TemporaryDirectory() as directory:
        path = os.path.join(directory, "input.audio")
        with open(path, "wb") as audio:
            audio.write(b"staged source")
        for complete in (True, False, None):
            source = aw.FileSource(path, complete=complete)
            source.duration_s = 200
            y = np.ones(5000)
            source.load = lambda *_a, **_kw: (y, 1000)
            source.tail = lambda *_a: (y, 1000, 195)
            with patch.multiple(aw,
                    facet_head=lambda *_a: {"grid_provenance": {"backend": "beat-this-onnx"}},
                    facet_tail=lambda *_a: {"startMs": 195000, "ending": "cold", "gridProvenance": {"backend": "beat-this-onnx"}}), \
                    patch.object(aw, "source_fingerprint", wraps=aw.source_fingerprint) as fingerprint:
                out = aw.analyze_facets(types.SimpleNamespace(to_mono=lambda y: y), source, ["head", "tail"])
            assert fingerprint.call_count == 1
            head = out["head"]["data"]["grid_provenance"]
            tail = out["tail"]["data"]["outro"]["gridProvenance"]
            assert head["source"] == tail["source"] == aw.source_fingerprint(path, complete)
            assert head["source"]["complete"] is complete


def t_source_fingerprint_survives_owned_cleanup():
    y = np.ones(5000)
    with tempfile.TemporaryDirectory() as directory:
        path = os.path.join(directory, "source.audio")
        with open(path, "wb") as audio:
            audio.write(b"original encoded bytes")
        expected = aw.source_fingerprint(path, True)
        head = {"grid_provenance": {"backend": "beat-this-onnx"}}
        tail = {"startMs": 4000, "ending": "cold", "gridProvenance": {"backend": "beat-this-onnx"}}
        librosa = types.SimpleNamespace(get_duration=lambda **_kw: 10, to_mono=lambda data: data)

        def run(_logs):
            with patch.multiple(aw,
                    fetch_audio=lambda _url: (path, True),
                    ensure_fast_decode=lambda src, **_kw: (src, None),
                    get_embedder=lambda **_kw: None, get_vocal_detector=lambda **_kw: None,
                    load_audio=lambda *_a, **_kw: (y, 1000),
                    analyze_outro=lambda *_a: tail,
                    facet_head=lambda *_a: head, facet_loudness=lambda *_a: {}):
                result = aw.analyze(librosa, url="https://example.invalid/audio", embed=False, vocal=False)
            assert not os.path.exists(path), "owned input must be cleaned up"
            assert result["grid_provenance"]["source"] == expected
            assert result["outro"]["gridProvenance"]["source"] == expected
            assert expected["bytes"] == len(b"original encoded bytes")
            assert aw.source_fingerprint(None, True) is None

        with_state(run, "beat-this", tracker=object())

def t_flat_route_hashes_only_a_learned_grid():
    """analyze() takes the source fingerprint only once a learned grid exists
    (analyze_facets' rule): a librosa grid, a failed inference or a CLAP-only
    backfill reads none of the file, and an owned download is removed on every
    way out (no grid, embedding-only return, a raised error)."""
    y = np.ones(5000)
    librosa = types.SimpleNamespace(get_duration=lambda **_kw: 10, to_mono=lambda data: data)
    plain_tail = {"startMs": 4000, "ending": "cold"}

    def call(path, fingerprint, **kw):
        boom = kw.pop("boom", False)

        def head(*_a):
            if boom:
                raise RuntimeError("head failed")
            return {"bpm": 120.0}

        with patch.multiple(aw,
                fetch_audio=lambda _url: (path, True),
                ensure_fast_decode=lambda src, **_kw: (src, None),
                get_embedder=lambda **_kw: None, get_vocal_detector=lambda **_kw: None,
                load_audio=lambda *_a, **_kw: (y, 1000),
                analyze_outro=lambda *_a: dict(plain_tail),
                facet_head=head, facet_loudness=lambda *_a: {},
                source_fingerprint=fingerprint):
            return aw.analyze(librosa, url="https://example.invalid/audio", embed=False, vocal=False, **kw)

    def run(_logs):
        for kw in ({}, {"embedding_only": True}, {"boom": True}):
            with tempfile.TemporaryDirectory() as directory:
                path = os.path.join(directory, "source.audio")
                with open(path, "wb") as audio:
                    audio.write(b"encoded")
                calls = []
                try:
                    result = call(path, lambda *a: calls.append(a), **kw)
                except RuntimeError:
                    assert kw.get("boom"), kw
                    result = None
                assert calls == [], (kw, calls)
                assert not os.path.exists(path), ("owned input must be cleaned up", kw)
                if result is not None and not kw:
                    assert "grid_provenance" not in result, result
                    assert "gridProvenance" not in result["outro"], result

    # The tracker loaded but every window fell back: still nothing to hash.
    with_state(run, "beat-this", tracker=object())
    with_state(run, None)


def t_model_registry_accepts_both_pinned_exports():
    assert grid.model_name_for_sha256(grid.SMALL0_SHA256) == "small0"
    assert grid.model_name_for_sha256(grid.FINAL0_SHA256) == "final0"
    assert grid.model_name_for_sha256(grid.FINAL0_RELEASE_SHA256) == "final0"
    assert grid.model_name_for_sha256("0" * 64) is None
    for sha in (grid.SMALL0_SHA256, grid.FINAL0_SHA256, grid.FINAL0_RELEASE_SHA256):
        assert grid.model_may_measure(sha), sha
    assert not grid.model_may_measure("0" * 64)
    assert grid.PREPROCESSING_VERSION == 1


# A register as a release after an upgrade would ship it: small0 superseded,
# the first final0 export found faulty, the release export current.
_UPGRADED = (
    ("small0", grid.SMALL0_SHA256, "older"),
    ("final0", grid.FINAL0_SHA256, "revoked"),
    ("final0", grid.FINAL0_RELEASE_SHA256, "current"),
)


def t_register_states_split_measuring_from_reading():
    with patch.object(grid, "MODEL_REGISTER", _UPGRADED):
        assert grid.model_may_measure(grid.FINAL0_RELEASE_SHA256)
        assert not grid.model_may_measure(grid.SMALL0_SHA256), "older measured"
        assert not grid.model_may_measure(grid.FINAL0_SHA256), "revoked measured"
        assert not grid.model_may_measure("0" * 64), "unregistered measured"
        # An older file still names its grids; a revoked one names nothing.
        assert grid.model_name_for_sha256(grid.SMALL0_SHA256) == "small0"
        assert grid.model_name_for_sha256(grid.FINAL0_SHA256) is None
        assert grid.grid_model_readable("small0", grid.SMALL0_SHA256), "older grid dropped"
        assert not grid.grid_model_readable("final0", grid.FINAL0_SHA256), "revoked grid read"
        assert grid.grid_model_readable("final0", grid.FINAL0_RELEASE_SHA256)
        assert not grid.grid_model_readable("final0", grid.SMALL0_SHA256), "model name ignored"
        assert not grid.grid_model_readable("small0", "0" * 64)
    with patch.object(grid, "PREPROCESSING_REGISTER", ((1, "older"), (2, "current"), (3, "revoked"))):
        assert grid.preprocessing_readable(1), "older preprocessing dropped"
        assert grid.preprocessing_readable(2)
        assert not grid.preprocessing_readable(3), "revoked preprocessing read"
        assert not grid.preprocessing_readable(4)
        assert not grid.preprocessing_readable(True)
        assert not grid.preprocessing_readable("1")


def t_whole_grid_measure_gate_takes_only_a_current_model():
    """analyze_worker measures a whole-track grid only with a current file."""
    import struct
    import wave

    with tempfile.TemporaryDirectory() as folder:
        path = os.path.join(folder, "tone.wav")
        with wave.open(path, "wb") as handle:
            handle.setparams((1, 2, 22050, 2205, "NONE", "not compressed"))
            handle.writeframes(struct.pack("<2205h", *([1000] * 2205)))

        def facet(sha):
            tracker = types.SimpleNamespace(model_sha256=sha)
            request = {"path": path, "complete": True, "whole_beat_grid_opt_in": True}
            with patch.object(grid, "MODEL_REGISTER", _UPGRADED), \
                    patch.object(aw, "get_downbeat_tracker", return_value=tracker), \
                    patch.object(aw.subprocess, "run", side_effect=RuntimeError("past the gate")):
                return aw.whole_beat_grid_facet(_FakeLibrosa(), request, "beat_grid")

        assert facet(grid.FINAL0_RELEASE_SHA256) == {"status": "failed", "reason": "past the gate"}
        # An older file is named as one, so the operator knows to mount a
        # current file rather than look for a missing or broken one.
        older = facet(grid.SMALL0_SHA256)
        assert older["status"] == "unavailable", older
        assert older["reason"].startswith("The mounted Beat This model is an older small0 file"), older
        assert grid.SMALL0_SHA256[:12] in older["reason"], older
        for sha in (grid.FINAL0_SHA256, "0" * 64):
            got = facet(sha)
            assert got == {"status": "unavailable", "reason": "A supported Beat This model is unavailable"}, (sha, got)


test("flag values: unset/empty/off are off, beat-this is on, silently", t_flag_values)
test("an unknown ANALYZE_DOWNBEATS value is off and says so", t_unknown_value_is_off_and_says_so)
test("flag off: today's grid exactly, no tracker constructed", t_off_is_todays_grid_and_loads_nothing)
test("missing model: today's grid, dependency named once", t_missing_model_falls_back_logged_once)
test("missing onnxruntime: today's grid, dependency named", t_missing_onnxruntime_falls_back)
test("a model that won't load is reported as such, not as a lean image", t_unloadable_model_is_not_blamed_on_the_image)
test("CUDA build check: every library the provider needs is loaded, not just present", t_cuda_build_check_wants_libraries_loaded)
test("CUDA preload runs only with a visible card, and never beside preload_dlls", t_gpu_load_preloads_cudnn_only_with_a_visible_card)
test("failed inference: today's grid, logged once, model kept", t_inference_failure_falls_back_logged_once)
test("tracker on: beats and bars from it, bars ⊂ beats, offset applied", t_tracker_grid_with_offset)
test("chunk starts and padding follow upstream's split_piece", t_chunk_starts)
test("aggregation writes every frame from the earliest chunk", t_frame_logits_cover_every_frame_once)
test("peak picking, plateau dedup and downbeat snapping", t_peaks_and_snapping)
test("no beats means no downbeats: an empty grid, never a rejected one", t_no_beats_means_no_downbeats)
test("tail learned grid survives librosa tempo failure; legacy tail still degrades", t_tail_grid_survives_librosa_failure)
test("hybrid evidence never vetoes; legacy/fallback grids have no learned label", t_evidence_never_vetoes_and_fallback_is_unlabelled)
test("invalid timestamp output is rejected; absent evidence stays unknown", t_invalid_output_and_missing_evidence)
test("facet windows share one source fingerprint and preserve unknown/capped identity", t_facet_provenance_binds_source_once)
test("source fingerprint is captured before an owned download is deleted", t_source_fingerprint_survives_owned_cleanup)
test("the flat route hashes the source only for a learned grid, and still cleans up", t_flat_route_hashes_only_a_learned_grid)
test("pinned Beat This model hashes retain their model identity", t_model_registry_accepts_both_pinned_exports)
test("register states: only current measures, older still reads, revoked never", t_register_states_split_measuring_from_reading)
test("the whole-track measure gate takes only a current model", t_whole_grid_measure_gate_takes_only_a_current_model)
test("real model: bars land on a synthetic band's downbeats", t_real_model_finds_band_downbeats)

if failures:
    print(f"\n{failures} failure(s)")
    sys.exit(1)
print("\nall downbeat tests passed")
