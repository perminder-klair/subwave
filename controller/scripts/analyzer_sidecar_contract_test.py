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

    # The analysis pass no longer saves stems (#2661). An older controller that
    # still asks for them is served without them, never refused.
    worker_calls.clear()
    with tempfile.NamedTemporaryFile() as audio:
        await server.analyze(server.AnalyzeRequest(
            path=audio.name, stems_dir="/stems/t1", stems_require_marker=True, stems_windows=["tail"], source_size=5,
        ))
    assert worker_calls == [{"id": "1", "path": audio.name}], worker_calls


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

    worker_calls.clear()
    grid = {"source": {"sha256": "a" * 64}}
    with tempfile.NamedTemporaryFile() as audio:
        result = await server.analyze(server.AnalyzeRequest(
            path=audio.name, facets=["stem_beats_cue_enrichment"],
            stem_beats_grid=grid, whole_beat_grid_opt_in=True,
        ))
    assert worker_calls == [{
        "id": "1", "path": audio.name, "facets": ["stem_beats_cue_enrichment"],
        "stem_beats_grid": grid, "whole_beat_grid_opt_in": True,
    }], worker_calls
    original_answer = facet_answer
    facet_answer = {"ok": True, "facets": {"stem_beats_cue_enrichment": {
        "status": "failed", "code": "recording_decode_failed", "stage": "decode", "exitCode": 183,
    }}}
    with tempfile.NamedTemporaryFile() as audio:
        result = await server.analyze(server.AnalyzeRequest(
            path=audio.name, facets=["stem_beats_cue_enrichment"], stem_beats_grid=grid,
            whole_beat_grid_opt_in=True,
        ))
    assert result["facets"]["stem_beats_cue_enrichment"] == facet_answer["facets"]["stem_beats_cue_enrichment"]
    facet_answer = original_answer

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

    # Model bookkeeping follows the facets named, not the env defaults.
    assert server.StdioWorker._wants_models({"facets": ["head", "tail"]}) is False
    assert server.StdioWorker._wants_models({"facets": ["clap"]}) is True
    assert server.StdioWorker._used_models({"facets": {"clap": {"status": "ok"}}}) is True
    assert server.StdioWorker._used_models({"facets": {"clap": {"status": "unavailable"}}}) is False
    # A failed separation still used Demucs. Model loading failures answer
    # unavailable and must not be mistaken for resident models.
    assert server.StdioWorker._used_models({"facets": {"vocal": {"status": "failed", "reason": "x"}}}) is True
    assert server.StdioWorker._used_models({"facets": {"vocal": {"status": "unavailable"}}}) is False


async def test_pool_size_contract():
    """/health reports the pool size the controller's blend render takes the
    smaller of (#2253)."""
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


async def test_tracked_cue_settlement():
    original = server.analyzer_pool
    entered, release = asyncio.Event(), asyncio.Event()

    class Pool:
        async def request(self, _payload):
            entered.set()
            await release.wait()
            return {"ok": True, "facets": {"beat_grid_source": {"status": "failed"}}}

    server.analyzer_pool = Pool()
    session = server.cue_boot()
    request = "1" * 32
    req = server.AnalyzeRequest(cue_session=session, cue_request=request,
                                facets=["beat_grid_source"], whole_beat_grid_opt_in=True)
    status = server.CueStatusRequest(session=session, request=request)
    try:
        wrong = server.AnalyzeRequest(cue_session="0" * 32, cue_request=request,
                                      facets=["beat_grid_source"], whole_beat_grid_opt_in=True)
        assert (await server.tracked_cue_request(wrong, {}))["cue_receipt"]["state"] == "not-dispatched"
        assert (await server.cue_status(status))["state"] == "unknown"
        caller = asyncio.create_task(server.tracked_cue_request(req, {}))
        await entered.wait()
        assert (await server.cue_status(status))["state"] == "running"
        assert not (await server.tracked_cue_request(req, {}))["ok"]
        caller.cancel()
        try:
            await caller
        except asyncio.CancelledError:
            pass
        assert (await server.cue_status(status))["state"] == "running"
        other = server.CueStatusRequest(session="0" * 32, request=request)
        assert (await server.cue_status(other))["state"] == "unknown"
        release.set()
        await asyncio.sleep(0)
        await asyncio.sleep(0)
        assert (await server.cue_status(status))["state"] == "completed"
        req.cue_request = "2" * 32
        result = await server.tracked_cue_request(req, {})
        assert result["cue_receipt"]["state"] == "completed"
        assert result["facets"]["beat_grid_source"]["status"] == "failed"

        class BrokenPool:
            async def request(self, _payload):
                raise RuntimeError("fixture")

        server.analyzer_pool = BrokenPool()
        req.cue_request = "3" * 32
        assert not (await server.tracked_cue_request(req, {}))["ok"]
        status.request = req.cue_request
        assert (await server.cue_status(status))["state"] == "unknown"
    finally:
        release.set()
        server.analyzer_pool = original
        server._cue_requests.clear()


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
    await test_pool_size_contract()
    await test_tracked_cue_settlement()


asyncio.run(main())
print("analyzer sidecar pool + path contract: ok")
