#!/bin/sh
# Compiles FAAD2 (GPL-2.0-or-later) to WebAssembly. Needs clang and wasm-ld.
cd "$(dirname "$0")"
clang --target=wasm32 -O3 -nostdlib -ffreestanding -fno-builtin -Iinclude -Ilibfaad -DPACKAGE_VERSION='"2.11"' -DSTDC_HEADERS -DHAVE_STDLIB_H -DHAVE_STRING_H \
  -w -Wl,--no-entry -Wl,--stack-first -Wl,-z,stack-size=1048576 -Wl,--export=aac_input -Wl,--export=aac_open -Wl,--export=aac_decode -Wl,--export=aac_pcm -Wl,--export=aac_rate -Wl,--export=aac_channels \
  -Wl,--export=memory -Wl,--allow-undefined -o faad.wasm glue.c libfaad/*.c
