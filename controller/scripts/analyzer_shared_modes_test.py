#!/usr/bin/env python3
"""The stem windows the analyzer extracts are open to the other services.

The analyzer image runs as an unprivileged user with the default umask 022, so
a plain open leaves its files at 644, and on a share where the controller is
not that user (a remote analyzer, or NFS squashing root to nobody) it cannot
rewrite them. So shared files are 666, whatever the process umask. A refused
chmod never stops the write (the entrypoint's rule too), and a failed write
leaves no partial .tmp behind.
"""

import atexit
import contextlib
import io
import os
import shutil
import stat
import sys
import tempfile
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import analyze_worker as aw  # noqa: E402

failures = 0


def test(name, fn):
    global failures
    try:
        fn()
        print(f"  ✓ {name}")
    except Exception as err:  # noqa: BLE001 - a failed assert is a reported case
        failures += 1
        print(f"  ✗ {name}\n      {err}")


root = tempfile.mkdtemp(prefix="subwave-shared-modes-")
atexit.register(shutil.rmtree, root, ignore_errors=True)
os.umask(0o022)  # the analyzer image's default


def mode(path):
    return stat.S_IMODE(os.stat(path).st_mode)


def folder(name, m=0o777):
    # The controller makes these (music/stem-beats-extraction.ts).
    d = os.path.join(root, name)
    os.makedirs(d)
    os.chmod(d, m)
    return d


def write(d, name, data=b"fLaC"):
    path = os.path.join(d, name)
    with aw.shared_output(path) as tmp, open(tmp, "wb") as f:
        f.write(data)
    return path


def warnings_in(text):
    return [ln for ln in text.splitlines() if "could not set mode" in ln]


def t_shared_file():
    d = folder("track-1")
    p = write(d, "tail-drums.flac")
    assert mode(p) == 0o666, oct(mode(p))
    assert os.listdir(d) == ["tail-drums.flac"], os.listdir(d)


def t_file_chmod_refused():
    # A share that refuses SETATTR on a file the analyzer just created (ACL-only
    # NFS, some NAS exports, FUSE: EPERM / ENOTSUP / ENOSYS) still gets the
    # file, at the mount's mode, with no .tmp left and one log line.
    d = folder("track-5")

    def refuse(path, m, *a, **k):
        raise OSError(95, "Operation not supported", path)

    err = io.StringIO()
    with patch.object(aw, "_shared_chmod_logged", False), patch("os.chmod", refuse), \
            contextlib.redirect_stderr(err):
        paths = [write(d, "tail-drums.flac"), write(d, "tail-bass.flac")]
    for p in paths:
        assert mode(p) == 0o644, f"{p} {oct(mode(p))}: not the mount's mode"
    assert not [f for f in os.listdir(d) if f.endswith(".tmp")]
    lines = warnings_in(err.getvalue())
    assert len(lines) == 1, err.getvalue()
    # The name an operator can look up, not a temp file already renamed away.
    assert "track-5/tail-drums.flac " in lines[0] and ".tmp" not in lines[0], lines[0]


def t_writable_refusal_is_silent():
    # A mount that already gives every file 666 and refuses the chmod works
    # fine: no warning, and it must not spend the one line a real refusal needs.
    d = folder("track-7")

    def refuse(path, m, *a, **k):
        raise PermissionError(1, "Operation not permitted", path)

    err = io.StringIO()
    with patch.object(aw, "_shared_chmod_logged", False), patch("os.chmod", refuse), \
            contextlib.redirect_stderr(err):
        os.umask(0)
        try:
            write(d, "tail-drums.flac")
        finally:
            os.umask(0o022)
        assert warnings_in(err.getvalue()) == [], err.getvalue()
        write(d, "tail-bass.flac")
    assert len(warnings_in(err.getvalue())) == 1, err.getvalue()


def t_failed_write_leaves_no_tmp():
    # A write that dies part-way (disk full, a decode error) removes its
    # partial file; the error still reaches the caller, which degrades.
    d = folder("track-6")
    try:
        with aw.shared_output(os.path.join(d, "tail-drums.flac")) as tmp:
            with open(tmp, "wb") as f:
                f.write(b"fLa")
            raise OSError(28, "No space left on device", tmp)
    except OSError as err:
        assert err.errno == 28, err
    else:
        raise AssertionError("the failed write was swallowed")
    assert os.listdir(d) == [], os.listdir(d)


def t_planted_tmp_not_followed():
    # The folder is 777, so anyone on the share can plant a link at a predictable
    # temp name. The write never goes through it and never chmods its target.
    d = folder("track-8")
    target = os.path.join(root, "planted-target")
    with open(target, "w") as f:
        f.write("keep")
    os.chmod(target, 0o600)
    os.symlink(target, os.path.join(d, "tail-drums.flac.tmp"))
    p = write(d, "tail-drums.flac")
    with open(target) as f:
        assert f.read() == "keep", "written through the link"
    assert mode(target) == 0o600, oct(mode(target))
    assert not os.path.islink(p)
    assert mode(p) == 0o666


print("analyzer_shared_modes_test.py")
test("a shared file is 666 under umask 022", t_shared_file)
test("a file it cannot chmod is still published, logged once", t_file_chmod_refused)
test("a refused chmod on a writable file is silent, a stuck one still logs", t_writable_refusal_is_silent)
test("a failed write leaves no partial .tmp", t_failed_write_leaves_no_tmp)
test("a link planted at the temp name is not followed", t_planted_tmp_not_followed)
sys.exit(1 if failures else 0)
