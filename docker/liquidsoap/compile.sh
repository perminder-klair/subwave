#!/bin/sh
set -eu

# Match the v2.4.6 release build, including its static FFmpeg libraries.
eval "$(opam env)"
export LIQUIDSOAP_BUILD_TARGET=posix
export PKG_CONFIG_PATH=/usr/local/lib/pkgconfig:/usr/share/pkgconfig/pkgconfig
export OPAMJOBS=2
opam install -y --no-depexts mm.0.8.6 re.1.13.2 tsdl-ttf.0.6

checkout() {
    git init -q "$1"
    cd "$1"
    git fetch -q --depth=1 "https://github.com/savonet/$1.git" "$2"
    git checkout -q --detach FETCH_HEAD
}

cd /tmp
checkout ocaml-xiph 821f319cb3966bbad3ff2b57e2c225ab32d587c2
dune build --profile=release -j 2 -p ogg,vorbis,opus,flac @install
export OCAMLPATH="$PWD/_build/install/default/lib"

cd /tmp
checkout liquidsoap f46fec438704476364db20e9fdff00553eb06e81
git apply /patch/cross.patch
dune build --profile=release -j 2 src/bin/liquidsoap.exe
cp _build/default/src/bin/liquidsoap.exe /tmp/liquidsoap-bin
