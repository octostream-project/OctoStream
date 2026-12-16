#!/usr/bin/env bash
# Compila libaether.so (Aether, cliente WARP) para Android API 24 desde fuente.
#
# Uso:
#   scripts/build-libaether.sh <src-dir> [out-dir]
#
#   <src-dir>  árbol de Aether con aether/ y quiche/ dentro (p.ej. el
#              descomprimido del tarball de fuentes de CluvexStudio/Aether)
#   [out-dir]  destino de los .so — por defecto los jniLibs del plugin
#              capacitor-plugins/cloud-proxy
#
# Requisitos en la máquina:
#   - rustup + targets: aarch64-linux-android armv7-linux-androideabi x86_64-linux-android
#   - Android NDK r26d en ~/android-ndk/ndk (o $ANDROID_NDK_HOME)
#   - cmake, ninja, perl, clang, python3
#
# Notas del build (todas necesarias, costaron tiempo):
#   - El ELF queda "for Android 24" porque el linker es el wrapper del NDK
#     aarch64-linux-android24-clang (minSdk de OctoStream = 24). El prebuilt
#     de upstream va a API 29 y no sirve.
#   - boring-sys (cmake de boringssl) fallaba al cross-compilar: benchmark
#     hace try_run de std::regex (no se puede ejecutar el binario target en
#     el host). Se resuelve con bin/cmake wrapper que inyecta
#     -DBUILD_TESTING=OFF -DHAVE_STD_REGEX=1 ... en cada configure.
#   - boring-sys 5.3 tiene un bug: busca "ERR_LIB_SSL:" pero bindgen 0.72
#     emite "ERR_LIB_SSL :" (espacio) — el fallback _bindgen_ty_1 no existe
#     en armv7/x86_64 (ahí el enum es _bindgen_ty_2). Se parchea
#     ~/.cargo/registry/.../boring-sys-5.3.0/build/main.rs (cargo NO detecta
#     el cambio: hay que borrar target/release/build/boring-sys para forzar
#     recompilación del build script).
#   - libc++ estático: BORING_BSSL_RUST_CPPLIB=c++_static + RUSTFLAGS
#     -C link-args=-lc++abi — si no, el binario queda NEEDED libc++_shared.so
#     y un ejecutable lanzado por execve no la encuentra (upstream va estático).
#   - Sin feature "tor" (arti-client): la app solo usa masque/masque-h2/wg/gool/mim.
set -euo pipefail

SRC="${1:?uso: build-libaether.sh <src-dir con aether/ y quiche/> [out-dir]}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT="${2:-$ROOT/capacitor-plugins/cloud-proxy/android/src/main/jniLibs}"
NDK="${ANDROID_NDK_HOME:-$HOME/android-ndk/ndk}"
API=24

[ -d "$SRC/aether" ] && [ -d "$SRC/quiche" ] || { echo "no encuentro aether/ y quiche/ en $SRC"; exit 1; }
[ -d "$NDK" ] || { echo "NDK no encontrado en $NDK"; exit 1; }

export PATH="$HOME/.cargo/bin:$PATH"
export ANDROID_NDK_HOME="$NDK" ANDROID_NDK_ROOT="$NDK" ANDROID_NDK="$NDK"
export CMAKE_POLICY_VERSION_MINIMUM=3.5
export BORING_BSSL_RUST_CPPLIB=c++_static
# -z max-page-size=16384: compatibilidad Android 15+ con páginas de 16 KB
# (Pixel 8/9, GrapheneOS) — sin el flag los PT_LOAD quedan a 4 KB y el
# sistema avisa "no compatible con 16 KB" al instalar.
export RUSTFLAGS="-C link-args=-lc++abi -C link-args=-Wl,-z,max-page-size=16384"

NB="$NDK/toolchains/llvm/prebuilt/linux-x86_64/bin"
for pair in aarch64-linux-android:aarch64-linux-android armv7-linux-androideabi:armv7a-linux-androideabi x86_64-linux-android:x86_64-linux-android; do
  triple=${pair%%:*}; clangbase=${pair##*:}
  export CC_${triple//-/_}="$NB/${clangbase}${API}-clang"
  export CXX_${triple//-/_}="$NB/${clangbase}${API}-clang++"
  export AR_${triple//-/_}="$NB/llvm-ar"
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp -a "$SRC/aether" "$SRC/quiche" "$WORK/"
rm -rf "$WORK/aether/target"
cd "$WORK/aether"

# Wrapper cmake: inyecta defines de boringssl en cada configure.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/cmake" <<'EOF'
#!/bin/bash
for a in "$@"; do
  case "$a" in
    --build|--install|-E|--version|--help|--fresh|--open)
      exec /usr/bin/cmake "$@";;
  esac
done
exec /usr/bin/cmake "$@" \
  -DBUILD_TESTING=OFF -DHAVE_STD_REGEX=1 -DHAVE_POSIX_REGEX=1 \
  -DHAVE_GNU_POSIX_REGEX=1 -DHAVE_STEADY_CLOCK=1 -DHAVE_PTHREAD_AFFINITY=0
EOF
chmod +x "$WORK/bin/cmake"
export PATH="$WORK/bin:$PATH"

# Toolchain files cmake por ABI (BUILD_TESTING=OFF dentro por si acaso).
for pair in "aarch64-linux-android:arm64-v8a" "armv7-linux-androideabi:armeabi-v7a" "x86_64-linux-android:x86_64"; do
  triple=${pair%%:*}; abi=${pair##*:}
  cat > "$WORK/android${API}-$abi.toolchain.cmake" <<EOF
set(ANDROID_ABI $abi)
set(ANDROID_PLATFORM android-$API)
set(ANDROID_STL c++_shared)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
include("$NDK/build/cmake/android.toolchain.cmake")
EOF
done

cat >> .cargo/config.toml <<EOF

[target.aarch64-linux-android]
linker = "$NB/aarch64-linux-android${API}-clang"
ar = "$NB/llvm-ar"
[target.armv7-linux-androideabi]
linker = "$NB/armv7a-linux-androideabi${API}-clang"
ar = "$NB/llvm-ar"
[target.x86_64-linux-android]
linker = "$NB/x86_64-linux-android${API}-clang"
ar = "$NB/llvm-ar"
EOF

# Parche boring-sys: bindgen 0.72 emite "ERR_LIB_SSL :" con espacio.
BS=$(echo ~/.cargo/registry/src/index.crates.io-*/boring-sys-5.3.0/build/main.rs)
if [ -f "$BS" ] && ! grep -q trim_start_matches "$BS"; then
  python3 - "$BS" <<'EOF'
import sys
path = sys.argv[1]
src = open(path).read()
old = '''        .split_once("ERR_LIB_SSL:")
        .and_then(|(_, def)| Some(def.split_once('=')?.0))
        .unwrap_or("_bindgen_ty_1");'''
new = '''        .split_once("ERR_LIB_SSL")
        .and_then(|(_, def)| Some(def.split_once('=')?.0))
        .map(|s| s.trim().trim_start_matches(':').trim())
        .filter(|s| !s.is_empty() && s.chars().all(|c| c.is_alphanumeric() || c == '_'))
        .unwrap_or("_bindgen_ty_1");'''
assert old in src, "patrón no encontrado — ¿boring-sys ya parcheado o versión distinta?"
open(path, 'w').write(src.replace(old, new))
print("boring-sys parcheado")
EOF
fi

for pair in "aarch64-linux-android:arm64-v8a" "armv7-linux-androideabi:armeabi-v7a" "x86_64-linux-android:x86_64"; do
  triple=${pair%%:*}; abi=${pair##*:}
  export CMAKE_TOOLCHAIN_FILE="$WORK/android${API}-$abi.toolchain.cmake"
  echo "== build $triple (ABI $abi)"
  cargo build --release --locked --target "$triple"
  install -m755 "target/$triple/release/aether" "$OUT/$abi/libaether.so"
  echo "   → $OUT/$abi/libaether.so"
done
echo "OK — libaether.so API $API instalado en $OUT"
