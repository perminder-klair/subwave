#!/usr/bin/env python3
"""Build-time check that the analyzer venv's onnxruntime CUDA provider loads.

Runs in a CUDA image with no GPU. `ort.get_available_providers()` lists what
the wheel was compiled with, so the build passed while cu124's provider failed
at runtime on `libcudnn_adv.so.9` (#2705). This checks every NEEDED shared
library of the provider against the venv's nvidia/*/lib and torch/lib
directories, the ones torch loads and `DownbeatTracker.load()` preloads its
cuDNN libraries from.

`libcuda.so.1` is exempt: it comes from the host NVIDIA driver, never bundled.
"""

import os
import re
import subprocess
import sys
from pathlib import Path

# Not shipped in the image; the driver provides it on a GPU host.
DRIVER_LIBS = ("libcuda.so.1",)


def provider_library(site_packages):
    capi = Path(site_packages) / "onnxruntime" / "capi"
    libraries = sorted(capi.glob("libonnxruntime_providers_cuda*.so"))
    return str(libraries[0]) if libraries else None


def venv_library_dirs(site_packages, provider=None):
    """The venv's nvidia/*/lib directories plus torch's own lib directory."""
    root = Path(site_packages)
    nvidia = root / "nvidia"
    dirs = [str(p) for p in sorted(nvidia.glob("*/lib")) if p.is_dir()]
    torch_lib = root / "torch" / "lib"
    if torch_lib.is_dir():
        dirs.append(str(torch_lib))
    if provider:
        dirs.append(str(Path(provider).parent))
    return dirs


def missing_libraries(ldd_output, allowed=DRIVER_LIBS):
    """Library names `ldd` reported as not found, except the driver's."""
    missing = []
    for match in re.finditer(r"^\s*(\S+)\s*=>\s*not found\s*$", ldd_output, re.MULTILINE):
        if match.group(1) not in allowed:
            missing.append(match.group(1))
    return missing


def main():
    import onnxruntime as ort

    site_packages = Path(ort.__file__).resolve().parent.parent
    provider = provider_library(site_packages)
    if provider is None:
        print(f"no onnxruntime CUDA provider library under {site_packages}", file=sys.stderr)
        return 1
    env = dict(os.environ)
    dirs = venv_library_dirs(site_packages, provider)
    current = env.get("LD_LIBRARY_PATH")
    env["LD_LIBRARY_PATH"] = os.pathsep.join(dirs + ([current] if current else []))
    result = subprocess.run(["ldd", provider], capture_output=True, text=True, env=env)
    if result.returncode != 0:
        print(f"ldd failed on {provider}: {result.stderr.strip()}", file=sys.stderr)
        return 1
    missing = missing_libraries(result.stdout)
    if missing:
        print(
            f"onnxruntime CUDA provider cannot load {provider}: missing {', '.join(missing)}",
            file=sys.stderr,
        )
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
