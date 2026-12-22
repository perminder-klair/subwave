"""Dependency-free tests for the analyzer sidecar pool and path contract."""

import asyncio
import importlib.util
import os
import sys
import tempfile
import types
from pathlib import Path


class HTTPException(Exception):
    def __init__(self, status_code, detail):
        super().__init__(str(detail))
        self.status_code = status_code
        self.detail = detail


class FastAPI:
    def __init__(self, **_kwargs):
        pass

    def get(self, _path):
        return lambda fn: fn

    def post(self, _path):
        return lambda fn: fn


class BaseModel:
    def __init__(self, **values):
        for key, value in values.items():
            setattr(self, key, value)


fastapi = types.ModuleType("fastapi")
fastapi.FastAPI = FastAPI
fastapi.HTTPException = HTTPException
pydantic = types.ModuleType("pydantic")
pydantic.BaseModel = BaseModel
pydantic.Field = lambda **_kwargs: None
sys.modules["fastapi"] = fastapi
sys.modules["pydantic"] = pydantic

server_path = Path(__file__).parents[2] / "docker" / "analyzer" / "server.py"
spec = importlib.util.spec_from_file_location("subwave_analyzer_server", server_path)
assert spec and spec.loader
server = importlib.util.module_from_spec(spec)
spec.loader.exec_module(server)


class FakeWorker:
    def __init__(self, name, ready=True):
        self.name = name
        self.ready = ready
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.calls = []
        self.ready_meta = {}
        self.capability_errors = {}
        self.capabilities = {}
        self.models_resident = False
        self.last_heavy = None
        self.recycles = 0
        self.state_listener = None
        self.unavailable_on_request = False
        self.reserved = False

    def set_state_listener(self, listener):
        self.state_listener = listener

    async def set_ready(self, ready):
        self.ready = ready
        if self.state_listener:
            await self.state_listener()

    @property
    def available(self):
        return self.ready

    @property
    def recycling(self):
        return False

    def reserve_if_available(self):
        if not self.available or self.reserved:
            return False
        self.reserved = True
        return True

    def release_reservation(self):
        self.reserved = False

    async def request(self, payload):
        if self.unavailable_on_request:
            self.ready = False
            if self.state_listener:
                await self.state_listener()
            raise server.WorkerUnavailableError(f"[{self.name}] worker not ready")
        self.calls.append(payload)
        self.entered.set()
        await self.release.wait()
        return {"ok": True, "bpm": 120, "key": "8A", "intro_ms": 500, "confidence": 0.9}

    def capability(self, meta_key, loss_key):
        # Mirrors StdioWorker.capability: an observed load failure wins over the
        # advertised flag, and a member that is down has no opinion at all.
        if not self.ready:
            return None
        if loss_key in self.capability_errors:
            return False
        return self.capabilities.get(meta_key)


class LifecycleWorker(server.StdioWorker):
    """StdioWorker state transitions with request I/O replaced by events."""

    def __init__(self, name):
        super().__init__(name, "python", "worker.py")
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.calls = []

    async def request(self, payload):
        self.calls.append(payload)
        self.entered.set()
        await self.release.wait()
        return {"ok": True}


async def test_pool_concurrency():
    first = FakeWorker("first")
    second = FakeWorker("second")
    pool = server.AnalyzerWorkerPool([first, second])
    one = asyncio.create_task(pool.request({"id": "1"}))
    two = asyncio.create_task(pool.request({"id": "2"}))
    await asyncio.wait_for(asyncio.gather(first.entered.wait(), second.entered.wait()), 1)
    assert first.calls == [{"id": "1"}], first.calls
    assert second.calls == [{"id": "2"}], second.calls
    first.release.set()
    second.release.set()
    await asyncio.gather(one, two)


async def test_waiter_uses_worker_that_becomes_ready():
    busy = FakeWorker("busy")
    booting = LifecycleWorker("booting")
    pool = server.AnalyzerWorkerPool([busy, booting])
    first = asyncio.create_task(pool.request({"id": "1"}))
    await asyncio.wait_for(busy.entered.wait(), 1)
    waiting = asyncio.create_task(pool.request({"id": "2"}))
    await asyncio.sleep(0)
    assert not waiting.done(), "second request should wait while the only ready worker is busy"

    # This is the same StdioWorker readiness transition start() performs after
    # its ready line, and must wake the pool's capacity waiter.
    await booting._set_ready(True)
    await asyncio.wait_for(booting.entered.wait(), 1)
    assert booting.calls == [{"id": "2"}], booting.calls
    assert busy.calls == [{"id": "1"}], busy.calls

    booting.release.set()
    await waiting
    busy.release.set()
    await first


async def test_unavailable_selection_retries_another_ready_worker():
    recycling = FakeWorker("recycling")
    recycling.unavailable_on_request = True
    healthy = FakeWorker("healthy")
    pool = server.AnalyzerWorkerPool([recycling, healthy])

    task = asyncio.create_task(pool.request({"id": "1"}))
    await asyncio.wait_for(healthy.entered.wait(), 1)
    assert recycling.calls == [], recycling.calls
    assert healthy.calls == [{"id": "1"}], healthy.calls
    healthy.release.set()
    await task


async def test_unavailable_worker_skipped():
    unavailable = FakeWorker("down", ready=False)
    healthy = FakeWorker("healthy")
    pool = server.AnalyzerWorkerPool([unavailable, healthy])
    task = asyncio.create_task(pool.request({"id": "1"}))
    await asyncio.wait_for(healthy.entered.wait(), 1)
    assert unavailable.calls == [], unavailable.calls
    healthy.release.set()
    await task


async def test_capability_aggregation_is_conservative():
    first = FakeWorker("first")
    second = FakeWorker("second")
    first.capabilities["audio_embedding_capable"] = True
    second.capabilities["audio_embedding_capable"] = False
    pool = server.AnalyzerWorkerPool([first, second])
    # Split verdict: some member can still serve it, so `True` would be a lie —
    # but `False` would switch the feature off station-wide over one member.
    assert pool.capability("audio_embedding_capable", "audio_embedding") is None
    # A member that is not selectable has no opinion; the pool reports what the
    # ones that CAN take work say, so one cycling member never drags the whole
    # pool to unknown (the controller's tail-vocal backfill needs === true).
    second.ready = False
    assert pool.capability("audio_embedding_capable", "audio_embedding") is True
    first.ready = False
    assert pool.capability("audio_embedding_capable", "audio_embedding") is None
    # Unanimous among selectable members is the lean-image case — they share one
    # build, and that is the only shape that earns a definitive False.
    first.capabilities["audio_embedding_capable"] = False
    first.ready = True
    second.ready = True
    assert pool.capability("audio_embedding_capable", "audio_embedding") is False


async def test_latched_capability_error_does_not_fan_out():
    healthy = FakeWorker("healthy")
    unlucky = FakeWorker("unlucky")
    healthy.capabilities["vocal_activity_capable"] = True
    unlucky.capabilities["vocal_activity_capable"] = True
    # capability_errors survives the member's own respawn by design (#1300), so
    # one worker's bad load hour must not switch Demucs off for the other three.
    unlucky.capability_errors["vocal_activity"] = "CUDA out of memory"
    pool = server.AnalyzerWorkerPool([healthy, unlucky])
    assert pool.capability("vocal_activity_capable", "vocal_activity") is None
    assert pool.capability_error("vocal_activity") == "CUDA out of memory"
    # …and once that member is out of the selectable set, its latch goes with it.
    unlucky.ready = False
    assert pool.capability("vocal_activity_capable", "vocal_activity") is True
    assert pool.capability_error("vocal_activity") is None


async def test_single_worker_recycle_queues_instead_of_failing():
    """The ANALYZE_CONCURRENCY=1 default must not 500 across a recycle.

    Drives the REAL StdioWorker recycle transitions (`_set_recycling` /
    `_set_ready`) rather than a stand-in, because the regression this guards is
    in that state machine: recycle claiming the only member used to leave the
    pool with nothing selectable, and _acquire_worker raised instead of waiting
    out the respawn the way the worker's request lock used to.
    """
    only = LifecycleWorker("analyze-1")
    pool = server.AnalyzerWorkerPool([only])
    await only._set_ready(True)

    # recycle_loop claims the worker, then terminates it and waits for run() to
    # respawn — up to 180s with nothing else in the pool to take the request.
    await only._set_recycling(True)
    await only._set_ready(False)

    task = asyncio.create_task(pool.request({"id": "1"}))
    await asyncio.sleep(0)
    assert not task.done(), "a request during the recycle window must queue, not fail"
    assert only.calls == [], only.calls

    # start() re-readies the fresh process; recycle_loop's finally clears the claim.
    await only._set_ready(True)
    await only._set_recycling(False)
    await asyncio.wait_for(only.entered.wait(), 1)
    assert only.calls == [{"id": "1"}], only.calls
    only.release.set()
    assert await asyncio.wait_for(task, 1) == {"ok": True}


async def test_lean_request_starts_the_recycle_clock():
    """A bpm/key pass loads no models but leaves its scratch resident, so it
    must arm the idle recycle; it must not read as model use on /health."""

    class Stdin:
        def write(self, data): pass
        async def drain(self): pass

    class Proc:
        returncode = None
        stdin = Stdin()

    worker = server.StdioWorker("analyze-1", "python", "worker.py")
    worker.proc = Proc()
    worker.ready = True

    async def reply():
        return {"ok": True, "bpm": 120}

    worker._await_message = reply
    assert worker.last_use is None
    await worker.request({"path": "/tmp/a.mp3"})
    assert worker.last_use is not None
    assert worker.last_heavy is None and not worker.models_resident
    # The loop's own question, asked the way recycle_loop asks it: used, then
    # left alone for the window.
    assert not worker._idle_expired(3600)
    worker.last_use -= 3601
    assert worker._idle_expired(3600), "a lean request never made the worker recyclable"
    await worker._reset()
    assert worker.last_use is None, "a fresh worker has nothing to reclaim"
    assert not worker._idle_expired(0), "a worker that served nothing was offered for recycling"


async def test_no_worker_ready_and_none_recycling_fails_fast():
    """Boot and crash still fail fast — blocking there would help no one."""
    down = LifecycleWorker("analyze-1")
    pool = server.AnalyzerWorkerPool([down])
    try:
        await asyncio.wait_for(pool.request({"id": "1"}), 1)
    except server.WorkerUnavailableError:
        pass
    else:
        raise AssertionError("a pool with nothing ready or recycling must fail fast")
    assert down.calls == [], down.calls


async def test_path_contract():
    worker_calls = []

    async def worker_request(payload):
        worker_calls.append(payload)
        return {"ok": True, "bpm": 120, "key": "8A", "intro_ms": 500, "confidence": 0.9}

    server.analyzer_pool.request = worker_request
    missing = "/definitely-not-mounted/subwave-track.audio"
    try:
        await server.analyze(server.AnalyzeRequest(path=missing))
    except HTTPException as err:
        assert err.status_code == 422, err.status_code
        assert err.detail == {
            "code": "path_unavailable",
            "message": f"analyzer cannot read controller path: {missing}",
        }, err.detail
    else:
        raise AssertionError("missing controller path reached the analyzer worker")
    assert worker_calls == [], worker_calls

    with tempfile.NamedTemporaryFile() as audio:
        result = await server.analyze(server.AnalyzeRequest(path=audio.name))
    assert result["ok"] is True, result
    assert worker_calls == [{"id": "1", "path": audio.name}], worker_calls

    # The stems marker flag reaches the worker with the stems dir it guards.
    worker_calls.clear()
    with tempfile.NamedTemporaryFile() as audio:
        await server.analyze(server.AnalyzeRequest(
            path=audio.name, stems_dir="/stems/t1", stems_require_marker=True,
        ))
    assert worker_calls == [{
        "id": "1", "path": audio.name, "stems_dir": "/stems/t1", "stems_require_marker": True,
    }], worker_calls


async def test_facet_contract():
    """A facets request is forwarded verbatim and answered in the facet shape;
    a request without facets keeps the flat shape (old controllers)."""
    worker_calls = []
    facet_answer = {
        "ok": True,
        "facets": {"tail": {"status": "unmeasurable", "reason": "capped-download"}},
        "source": {"kind": "path", "duration_s": 200.0, "complete": False, "predecoded": True},
    }

    async def worker_request(payload):
        worker_calls.append(payload)
        return facet_answer

    server.analyzer_pool.request = worker_request
    with tempfile.NamedTemporaryFile() as audio:
        result = await server.analyze(
            server.AnalyzeRequest(path=audio.name, complete=False, facets=["tail"])
        )
    assert worker_calls == [{"id": "1", "path": audio.name, "complete": False, "facets": ["tail"]}], worker_calls
    assert result == {"ok": True, "facets": facet_answer["facets"], "source": facet_answer["source"]}, result

    # Rendering already extracted windows has no original track to analyze.
    worker_calls.clear()
    render = {"outgoing": {"directory": "/stems/tail"}, "incoming": {"directory": "/stems/head"}}
    await server.analyze(server.AnalyzeRequest(facets=["stem_beats_audition"], stem_beats_audition=render))
    assert worker_calls == [{
        "id": "1", "facets": ["stem_beats_audition"], "stem_beats_audition": render,
    }], worker_calls
    for facets in (["stem_beats_audition"], ["stem_beats_window"], ["head"]):
        try:
            await server.analyze(server.AnalyzeRequest(facets=facets))
        except HTTPException as error:
            assert error.status_code == 400
        else:
            raise AssertionError(f"source-less {facets} request was accepted")

    # The whole-file facets stream the music server's URL: a path request
    # carries it as stream_url, and a URL-only request needs no path check.
    worker_calls.clear()
    with tempfile.NamedTemporaryFile() as audio:
        await server.analyze(server.AnalyzeRequest(
            path=audio.name, complete=False, facets=["head", "edges"], stream_url="http://navi/stream",
        ))
    assert worker_calls == [{
        "id": "1", "path": audio.name, "complete": False, "facets": ["head", "edges"],
        "stream_url": "http://navi/stream",
    }], worker_calls
    # Whole-file facets alone take their own lane: a one-shot worker process
    # under its own semaphore, never a pool worker holding CLAP/Demucs.
    worker_calls.clear()
    once_calls = []

    async def once(payload):
        once_calls.append(payload)
        return {"ok": True, "facets": {"edges": {"status": "ok", "data": {}}}, "source": {"kind": "whole-file"}}

    saved_once = server.run_whole_file_once
    server.run_whole_file_once = once
    try:
        result = await server.analyze(server.AnalyzeRequest(url="http://navi/stream", facets=["loudness", "edges"]))
    finally:
        server.run_whole_file_once = saved_once
    assert worker_calls == [], worker_calls
    assert once_calls == [{"id": "1", "url": "http://navi/stream", "facets": ["loudness", "edges"]}], once_calls
    assert result == {"ok": True, "facets": {"edges": {"status": "ok", "data": {}}}, "source": {"kind": "whole-file"}}, result
    assert server.WHOLE_FILE_CONCURRENCY >= 1
    # The URL is a facet-request field only: a flat request never forwards it.
    worker_calls.clear()
    with tempfile.NamedTemporaryFile() as audio:
        await server.analyze(server.AnalyzeRequest(path=audio.name, stream_url="http://navi/stream"))
    assert "stream_url" not in worker_calls[0], worker_calls
    assert not server.StdioWorker._wants_models({"facets": ["loudness", "edges"]})
    # A tail placed from the stored edges: the placement travels with the
    # facet request (and the stream URL the worker reads the window from).
    worker_calls.clear()
    with tempfile.NamedTemporaryFile() as audio:
        await server.analyze(server.AnalyzeRequest(
            path=audio.name, complete=False, facets=["tail"], stream_url="http://navi/stream",
            tail_window={"end_ms": 180000, "duration_ms": 200000},
        ))
    assert worker_calls == [{
        "id": "1", "path": audio.name, "complete": False, "facets": ["tail"],
        "stream_url": "http://navi/stream", "tail_window": {"end_ms": 180000, "duration_ms": 200000},
    }], worker_calls
    # A flat request (the regular analysis pass) carries the placement too,
    # and its answer passes the placed marker back.
    worker_calls.clear()

    async def flat_request(payload):
        worker_calls.append(payload)
        return {"ok": True, "bpm": 120.0, "key": "Am", "intro_ms": 0, "confidence": 1.0, "tail_window": "edges",
                "tail_start_ms": 180000, "tail_curve_unavailable": "meter-failed"}

    server.analyzer_pool.request = flat_request
    with tempfile.NamedTemporaryFile() as audio:
        flat = await server.analyze(server.AnalyzeRequest(
            path=audio.name, complete=False, stream_url="http://navi/stream",
            tail_window={"end_ms": 180000, "duration_ms": 200000},
        ))
    server.analyzer_pool.request = worker_request
    assert worker_calls[0].get("tail_window") == {"end_ms": 180000, "duration_ms": 200000}, worker_calls
    assert worker_calls[0].get("stream_url") == "http://navi/stream", worker_calls
    assert flat.get("tail_window") == "edges" and flat.get("tail_start_ms") == 180000, flat
    # A capable meter that failed says so, or the tail is re-read every pass.
    assert flat.get("tail_curve_unavailable") == "meter-failed", flat
    # The stem outcome passes through, tail_stems_landed included (#2238): the
    # controller's stems_at decision reads it.
    async def stems_request(payload):
        return {"ok": True, "bpm": 120.0, "key": "Am", "intro_ms": 0, "confidence": 1.0,
                "stems_cached": True, "tail_stems_landed": False}

    server.analyzer_pool.request = stems_request
    with tempfile.NamedTemporaryFile() as audio:
        flat = await server.analyze(server.AnalyzeRequest(path=audio.name, complete=True))
    server.analyzer_pool.request = worker_request
    assert flat.get("stems_cached") is True and flat.get("tail_stems_landed") is False, flat

    # Model bookkeeping follows the facets named, not the env defaults.
    assert server.StdioWorker._wants_models({"facets": ["head", "tail"]}) is False
    assert server.StdioWorker._wants_models({"facets": ["clap"]}) is True
    assert server.StdioWorker._used_models({"facets": {"clap": {"status": "ok"}}}) is True
    assert server.StdioWorker._used_models({"facets": {"clap": {"status": "unavailable"}}}) is False
    # A failed cache publication still used Demucs. Model loading failures
    # answer unavailable and must not be mistaken for resident models.
    assert server.StdioWorker._used_models({"facets": {"stems": {"status": "failed", "reason": "cache write failed"}}}) is True
    assert server.StdioWorker._used_models({"facets": {"stems": {"status": "unavailable"}}}) is False


async def test_stems_windows_and_pool_size_contract():
    """#2253: a facet request's stems_windows reaches the worker verbatim (an
    absent field is never invented), and /health reports the pool size the
    controller's blend render takes the smaller of."""
    worker_calls = []

    async def worker_request(payload):
        worker_calls.append(payload)
        return {"ok": True, "facets": {"stems": {"status": "ok", "data": {"tail_stems": True}}}, "source": {}}

    saved_request = server.analyzer_pool.request
    server.analyzer_pool.request = worker_request
    try:
        with tempfile.NamedTemporaryFile() as audio:
            await server.analyze(server.AnalyzeRequest(
                path=audio.name, complete=True, facets=["stems"], stems_dir="/s/x",
                stems_require_marker=True, stems_windows=["tail"],
            ))
            await server.analyze(server.AnalyzeRequest(path=audio.name, facets=["stems"], stems_dir="/s/x"))
            # A flat request has no stems facet to scope: never forwarded.
            await server.analyze(server.AnalyzeRequest(path=audio.name, stems_dir="/s/x", stems_windows=["tail"]))
            # A malformed value is the worker's to judge (it separates both),
            # never a 422 here.
            await server.analyze(server.AnalyzeRequest(
                path=audio.name, facets=["stems"], stems_dir="/s/x", stems_windows="tail",
            ))
    finally:
        server.analyzer_pool.request = saved_request
    assert worker_calls[0]["stems_windows"] == ["tail"], worker_calls
    assert "stems_windows" not in worker_calls[1], worker_calls
    assert "stems_windows" not in worker_calls[2], worker_calls
    assert worker_calls[3]["stems_windows"] == "tail", worker_calls

    saved_pool = server.analyzer_pool
    # Members still booting: /health answers without reading their clocks,
    # and the pool size is the setting, not how many are up right now.
    server.analyzer_pool = server.AnalyzerWorkerPool([FakeWorker("a", ready=False), FakeWorker("b", ready=False)])
    try:
        body = await server.health()
    finally:
        server.analyzer_pool = saved_pool
    assert body["analyze_concurrency"] == server.ANALYZE_CONCURRENCY, body
    assert isinstance(body["analyze_concurrency"], int) and body["analyze_concurrency"] >= 1, body


def test_concurrency_env_validation():
    old = os.environ.get("SUBWAVE_TEST_CONCURRENCY")
    try:
        for raw, expected in ((None, 1), ("", 1), ("4", 4), ("0", 1), ("9", 1), ("many", 1)):
            if raw is None:
                os.environ.pop("SUBWAVE_TEST_CONCURRENCY", None)
            else:
                os.environ["SUBWAVE_TEST_CONCURRENCY"] = raw
            assert server._bounded_int_env("SUBWAVE_TEST_CONCURRENCY", 1, 1, 8) == expected
    finally:
        if old is None:
            os.environ.pop("SUBWAVE_TEST_CONCURRENCY", None)
        else:
            os.environ["SUBWAVE_TEST_CONCURRENCY"] = old


def test_whole_file_timeout_env_matches_the_worker():
    # ANALYZE_WHOLE_FILE_TIMEOUT_S is read by the sidecar (which hands its
    # reading to each one-shot worker) and by the worker itself on the local
    # backend: one bound, one fall-back, never a clamp, on both sides.
    sys.path.insert(0, str(Path(__file__).parent))
    import analyze_worker as worker

    name = "SUBWAVE_TEST_WHOLE_FILE_TIMEOUT"
    old = os.environ.get(name)
    try:
        for raw, expected in ((None, 900.0), ("", 900.0), ("1800", 1800.0), ("45.5", 45.5), ("0", 900.0),
                              ("-5", 900.0), ("29", 900.0), ("7201", 900.0), ("nan", 900.0), ("inf", 900.0),
                              ("soon", 900.0)):
            if raw is None:
                os.environ.pop(name, None)
            else:
                os.environ[name] = raw
            assert server._bounded_float_env(name, 900.0, 30.0, 7200.0) == expected, (raw, "sidecar")
            assert worker._env_float(name, 900.0, minimum=30.0, maximum=7200.0) == expected, (raw, "worker")
    finally:
        if old is None:
            os.environ.pop(name, None)
        else:
            os.environ[name] = old


async def test_source_size_contract():
    """#2238: the library's file size reaches the worker with a stems_dir, on
    flat and facet requests, and never without one."""
    worker_calls = []

    async def worker_request(payload):
        worker_calls.append(payload)
        return {"ok": True, "facets": {}, "source": {}}

    saved_request = server.analyzer_pool.request
    server.analyzer_pool.request = worker_request
    try:
        with tempfile.NamedTemporaryFile() as audio:
            await server.analyze(server.AnalyzeRequest(path=audio.name, stems_dir="/s/x", source_size=5_000_000))
            await server.analyze(server.AnalyzeRequest(
                path=audio.name, facets=["stems"], stems_dir="/s/x", source_size=5_000_000))
            await server.analyze(server.AnalyzeRequest(path=audio.name, source_size=5_000_000))
    finally:
        server.analyzer_pool.request = saved_request
    assert worker_calls[0]["source_size"] == 5_000_000, worker_calls
    assert worker_calls[1]["source_size"] == 5_000_000, worker_calls
    assert "source_size" not in worker_calls[2], worker_calls


async def test_render_transition_qa_contract():
    """#2636 step 1: the clip verifier's `qa` passes through /render-transition
    as the worker wrote it, and is absent (never null) when the worker wrote
    none or something that is not an object (an older worker, a failed
    measurement)."""
    answers = [
        {"ok": True, "path": "/t/a.wav", "blend_start_sec": 1.0, "in_cue_sec": 2.0, "clip_sec": 3.0,
         "qa": {"peak_dbfs": -1.2, "kick_drift_ms": 4.0}},
        {"ok": True, "path": "/t/b.wav", "blend_start_sec": 1.0, "in_cue_sec": 2.0, "clip_sec": 3.0},
        {"ok": True, "path": "/t/c.wav", "blend_start_sec": 1.0, "in_cue_sec": 2.0, "clip_sec": 3.0, "qa": None},
        {"ok": True, "path": "/t/d.wav", "blend_start_sec": 1.0, "in_cue_sec": 2.0, "clip_sec": 3.0, "qa": "bad"},
    ]
    sent = []

    async def worker_request(payload):
        sent.append(payload)
        return answers[len(sent) - 1]

    saved_request = server.analyzer_pool.request
    server.analyzer_pool.request = worker_request
    try:
        bodies = []
        for index, _ in enumerate(answers):
            bodies.append(await server.render_transition(server.RenderTransitionRequest(
                out={"stems_dir": "/s/o"}, in_={"stems_dir": "/s/i", "beats_per_bar": 4},
                out_dir="/t", clip_name=None, target_lufs=None, stem_cache_gate=None,
                answer_within_ms=None if index else 9000,
            )))
    finally:
        server.analyzer_pool.request = saved_request
    assert bodies[0]["qa"] == {"peak_dbfs": -1.2, "kick_drift_ms": 4.0}, bodies[0]
    for body in bodies[1:]:
        assert "qa" not in body, body
        assert body["ok"] is True and body["clip_sec"] == 3.0, body
    # The metre and the deadline the controller sends for the verifier reach
    # the worker; an absent deadline is never invented.
    assert sent[0]["in"]["beats_per_bar"] == 4, sent[0]
    assert sent[0]["answer_within_ms"] == 9000, sent[0]
    assert "answer_within_ms" not in sent[1], sent[1]


async def test_stored_grid_request_contract():
    """The requests on a stored grid's line reach the worker whole: a field the
    model does not declare is dropped without a word, and the worker then
    refuses every one of them."""
    # The stub BaseModel above keeps any field, so the declarations are checked
    # by name.
    declared = server.AnalyzeRequest.__annotations__
    assert {"half_bar_drop_line", "half_bar_drop_kicks", "bar_structure_grid"} <= set(declared), declared
    sent = []

    async def worker_request(payload):
        sent.append(payload)
        return {"ok": True, "facets": {}}

    saved_request = server.analyzer_pool.request
    server.analyzer_pool.request = worker_request
    url, line, grid = "http://navi/stream", {"anchorS": 0.1, "periodS": 0.5, "lastK": 9}, {"beats_per_bar": 4, "segments": []}
    try:
        await server.analyze(server.AnalyzeRequest(
            url=url, facets=["half_bar_drop"], whole_beat_grid_opt_in=True, half_bar_drop_line=line, half_bar_drop_kicks=True))
        await server.analyze(server.AnalyzeRequest(
            url=url, facets=["bar_structure"], whole_beat_grid_opt_in=True, bar_structure_grid=grid))
    finally:
        server.analyzer_pool.request = saved_request
    base = {"id": "1", "url": url, "whole_beat_grid_opt_in": True}
    assert sent == [
        {**base, "facets": ["half_bar_drop"], "half_bar_drop_line": line, "half_bar_drop_kicks": True},
        {**base, "facets": ["bar_structure"], "bar_structure_grid": grid},
    ], sent


async def test_bar_structure_capability():
    worker = server.StdioWorker("t", "python3", "x.py")
    worker.ready = True
    saved_workers = server.analyzer_pool.workers
    server.analyzer_pool.workers = [worker]
    try:
        for meta, want in (({}, None), ({"bar_structure_capable": True}, True)):
            worker.ready_meta = meta
            assert (await server.health())["analyze_bar_structure_capable"] is want, meta
    finally:
        server.analyzer_pool.workers = saved_workers


async def main():
    test_concurrency_env_validation()
    test_whole_file_timeout_env_matches_the_worker()
    await test_pool_concurrency()
    await test_waiter_uses_worker_that_becomes_ready()
    await test_unavailable_selection_retries_another_ready_worker()
    await test_unavailable_worker_skipped()
    await test_single_worker_recycle_queues_instead_of_failing()
    await test_lean_request_starts_the_recycle_clock()
    await test_no_worker_ready_and_none_recycling_fails_fast()
    await test_capability_aggregation_is_conservative()
    await test_latched_capability_error_does_not_fan_out()
    await test_path_contract()
    await test_facet_contract()
    await test_stems_windows_and_pool_size_contract()
    await test_source_size_contract()
    await test_render_transition_qa_contract()
    await test_stored_grid_request_contract()
    await test_bar_structure_capability()


asyncio.run(main())
print("analyzer sidecar pool + path contract: ok")
