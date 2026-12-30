#!/usr/bin/env python3
"""Build-time check that a CUDA image's Beat This loader makes every library
onnxruntime's CUDA provider needs available. Needs no GPU.

`ort.get_available_providers()` lists what the wheel was compiled with, so a
build passed while cu124's provider failed at runtime on `libcudnn_adv.so.9`
(#2705). The file was in the venv all along: nothing had loaded it, and the
provider has no path to it. So a library being present proves nothing. This
runs the loader's own preload (`beat_this_grid.preload_cuda_libs`), then asks
the dynamic linker whether each library the provider cannot find by itself is
loaded in this process.

Two orders matter. torch is imported before onnxruntime, because cu128's
onnxruntime module needs torch's `libcudart.so.12` as soon as it is imported.
And the provider itself is never loaded: without a driver, 1.20.2's segfaults
once its libraries resolve.

`libcuda.so.1` is exempt: it comes from the host NVIDIA driver, never bundled.
"""

import ctypes
import os
import re
import subprocess
import sys
from pathlib import Path

# Not shipped in the image; the driver provides it on a GPU host.
DRIVER_LIBS = ("libcuda.so.1",)


def provider_library(ort):
    capi = Path(ort.__file__).resolve().parent / "capi"
    libraries = sorted(capi.glob("libonnxruntime_providers_cuda*.so"))
    return str(libraries[0]) if libraries else None


def unresolved_libraries(ldd_output, allowed=DRIVER_LIBS):
    """Library names `ldd` reported as not found, except the driver's."""
    names = re.findall(r"^\s*(\S+)\s*=>\s*not found\s*$", ldd_output, re.MULTILINE)
    return [name for name in dict.fromkeys(names) if name not in allowed]


def is_loaded(name):
    """Whether this process already holds the library, by the name the provider
    asks for. RTLD_NOLOAD never loads anything."""
    try:
        ctypes.CDLL(name, mode=os.RTLD_NOLOAD | os.RTLD_LAZY)
    except OSError:
        return False
    return True


def main():
    import torch

    torch.cuda.is_available()
    import onnxruntime as ort

    import beat_this_grid

    provider = provider_library(ort)
    if provider is None:
        print("no onnxruntime CUDA provider library in the wheel", file=sys.stderr)
        return 1
    # On its own the provider finds none of the venv's CUDA libraries, so what
    # ldd cannot resolve is what the loader has to have loaded.
    result = subprocess.run(["ldd", provider], capture_output=True, text=True)
    if result.returncode != 0:
        print(f"ldd failed on {provider}: {result.stderr.strip()}", file=sys.stderr)
        return 1
    needed = unresolved_libraries(result.stdout)
    beat_this_grid.preload_cuda_libs(ort)
    missing = [name for name in needed if not is_loaded(name)]
    if missing:
        print(
            f"onnxruntime's CUDA provider would not load: {', '.join(missing)} "
            "not loaded by torch or beat_this_grid.preload_cuda_libs",
            file=sys.stderr,
        )
        return 1
    print(f"onnxruntime's CUDA provider: {len(needed)} libraries loaded for it")
    return 0


if __name__ == "__main__":
    sys.exit(main())
