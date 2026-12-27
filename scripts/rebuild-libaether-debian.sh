#!/usr/bin/env bash
# ============================================================================
# rebuild-libaether-debian.sh — reconstruye libaether.so (cliente WARP) para
# los 3 ABIs de OctoStream en una Debian/Ubuntu limpia, CON el flag de
# alineamiento 16 KB (requisito Android 15+ / Google Play).
#
# Uso:
#   chmod +x rebuild-libaether-debian.sh
#   ./rebuild-libaether-debian.sh                # build v2.5.0 (la que shippea OctoStream)
#   AETHER_TAG=v2.5.0 ./rebuild-libaether-debian.sh   # otra versión de upstream
#
# Qué hace (idempotente — se puede relanzar y retoma donde quedó):
#   1. apt: dependencias de build (cmake, ninja, perl, clang, python3...)
#   2. rustup + targets android (aarch64 / armv7 / x86_64)
#   3. NDK r26d en ~/android-ndk/ndk  (~1 GB de descarga, solo la 1ª vez)
#   4. clone de CluvexStudio/Aether en ~/aether-src (tag $AETHER_TAG)
#   5. build con el flag -z max-page-size=16384 + parches boring-sys documentados
#   6. verifica: API 24, alineamiento 16K, libc++ estático
#
# Resultado:  ./out/<abi>/libaether.so  (en el directorio desde donde lo lances)
#   Luego hay que copiarlos a:
#     capacitor-plugins/cloud-proxy/android/src/main/jniLibs/<abi>/libaether.so
#   (arm64-v8a, armeabi-v7a, x86_64) y recompilar el APK.
#
# Requisitos de la máquina: Debian 11/12 o Ubuntu 20.04+, ~8 GB de disco
# libres, sudo. Tiempo típico: 30-60 min la primera vez (la mitad es boringssl).
# ============================================================================
set -euo pipefail

AETHER_TAG="${AETHER_TAG:-v2.5.0}"
NDK_VER="r26d"
NDK_DIR="$HOME/android-ndk/ndk"
SRC_DIR="$HOME/aether-src"
OUT_DIR="$(pwd)/out"
API=24

echo "=== rebuild-libaether-debian — tag $AETHER_TAG, API $API, salida $OUT_DIR ==="

# --- 1. dependencias apt -----------------------------------------------------
if ! command -v cmake >/dev/null || ! command -v ninja >/dev/null; then
  echo "[1/6] apt install dependencias..."
  sudo apt-get update -qq
  sudo apt-get install -y -qq curl git build-essential cmake ninja-build \
    perl clang python3 unzip file binutils
else
  echo "[1/6] dependencias apt ya presentes"
fi

# --- 2. rustup + targets -----------------------------------------------------
export PATH="$HOME/.cargo/bin:$PATH"
if ! command -v rustup >/dev/null; then
  echo "[2/6] instalando rustup..."
  curl -sSf https://sh.rustup.rs | sh -s -- -y --default-toolchain stable
else
  echo "[2/6] rustup ya instalado"
fi
for t in aarch64-linux-android armv7-linux-androideabi x86_64-linux-android; do
  rustup target list --installed | grep -q "^$t$" || { echo "   + target $t"; rustup target add "$t"; }
done

# --- 3. NDK r26d -------------------------------------------------------------
if [ ! -d "$NDK_DIR/toolchains" ]; then
  echo "[3/6] descargando NDK $NDK_VER (~1 GB)..."
  mkdir -p "$HOME/android-ndk"
  tmpzip="$HOME/android-ndk/ndk.zip"
  [ -f "$tmpzip" ] || curl -fSL -o "$tmpzip" "https://dl.google.com/android/repository/android-ndk-${NDK_VER}-linux.zip"
  unzip -q -o "$tmpzip" -d "$HOME/android-ndk"
  rm -rf "$NDK_DIR"
  mv "$HOME/android-ndk/android-ndk-${NDK_VER}" "$NDK_DIR"
  rm -f "$tmpzip"
else
  echo "[3/6] NDK ya presente en $NDK_DIR"
fi

# --- 4. fuentes de Aether ----------------------------------------------------
if [ ! -d "$SRC_DIR/aether" ]; then
  echo "[4/6] clonando Aether $AETHER_TAG..."
  rm -rf "$SRC_DIR"
  git clone --depth 1 --branch "$AETHER_TAG" https://github.com/CluvexStudio/Aether "$SRC_DIR"
else
  echo "[4/6] fuentes ya en $SRC_DIR (borra el directorio para re-clonar)"
fi

# --- 5. build ----------------------------------------------------------------
echo "[5/6] compilando..."
export ANDROID_NDK_HOME="$NDK_DIR" ANDROID_NDK_ROOT="$NDK_DIR" ANDROID_NDK="$NDK_DIR"
export CMAKE_POLICY_VERSION_MINIMUM=3.5
export BORING_BSSL_RUST_CPPLIB=c++_static
# -z max-page-size=16384: compatibilidad Android 15+ con páginas de 16 KB —
# sin el flag los PT_LOAD quedan a 4 KB y la lib no carga en kernels 16K.
export RUSTFLAGS="-C link-args=-lc++abi -C link-args=-Wl,-z,max-page-size=16384"

NB="$NDK_DIR/toolchains/llvm/prebuilt/linux-x86_64/bin"
for pair in aarch64-linux-android:aarch64-linux-android armv7-linux-androideabi:armv7a-linux-androideabi x86_64-linux-android:x86_64-linux-android; do
  triple=${pair%%:*}; clangbase=${pair##*:}
  export CC_${triple//-/_}="$NB/${clangbase}${API}-clang"
  export CXX_${triple//-/_}="$NB/${clangbase}${API}-clang++"
  export AR_${triple//-/_}="$NB/llvm-ar"
done

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT
cp -a "$SRC_DIR/aether" "$SRC_DIR/quiche" "$WORK/"
rm -rf "$WORK/aether/target"
cd "$WORK/aether"

# Wrapper cmake: inyecta defines de boringssl en cada configure — benchmark
# hace try_run de std::regex, imposible al cross-compilar.
mkdir -p "$WORK/bin"
cat > "$WORK/bin/cmake" <<'CMEOF'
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
CMEOF
chmod +x "$WORK/bin/cmake"
export PATH="$WORK/bin:$PATH"

# Toolchain files cmake por ABI.
for pair in "aarch64-linux-android:arm64-v8a" "armv7-linux-androideabi:armeabi-v7a" "x86_64-linux-android:x86_64"; do
  triple=${pair%%:*}; abi=${pair##*:}
  cat > "$WORK/android${API}-$abi.toolchain.cmake" <<EOF
set(ANDROID_ABI $abi)
set(ANDROID_PLATFORM android-$API)
set(ANDROID_STL c++_shared)
set(BUILD_TESTING OFF CACHE BOOL "" FORCE)
include("$NDK_DIR/build/cmake/android.toolchain.cmake")
EOF
done

mkdir -p .cargo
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

# Pre-descarga deps para que boring-sys-5.3.0 exista en el registry antes de parchearlo.
echo "   pre-fetch de dependencias cargo (paciencia)..."
cargo fetch --locked --target aarch64-linux-android 2>/dev/null || cargo fetch --locked

# Parche boring-sys: bindgen 0.72 emite "ERR_LIB_SSL :" con espacio y el
# fallback _bindgen_ty_1 no existe en armv7/x86_64 (ahí es _bindgen_ty_2).
BS=$(echo ~/.cargo/registry/src/index.crates.io-*/boring-sys-5.3.0/build/main.rs)
if [ -f "$BS" ] && ! grep -q trim_start_matches "$BS"; then
  python3 - "$BS" <<'PYEOF'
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
print("   boring-sys parcheado")
PYEOF
fi

mkdir -p "$OUT_DIR"
for pair in "aarch64-linux-android:arm64-v8a" "armv7-linux-androideabi:armeabi-v7a" "x86_64-linux-android:x86_64"; do
  triple=${pair%%:*}; abi=${pair##*:}
  export CMAKE_TOOLCHAIN_FILE="$WORK/android${API}-$abi.toolchain.cmake"
  echo "   == build $triple (ABI $abi)"
  cargo build --release --locked --target "$triple"
  mkdir -p "$OUT_DIR/$abi"
  install -m755 "target/$triple/release/aether" "$OUT_DIR/$abi/libaether.so"
done

# --- 6. verificación ---------------------------------------------------------
echo "[6/6] verificando binarios..."
fail=0
for abi in arm64-v8a armeabi-v7a x86_64; do
  so="$OUT_DIR/$abi/libaether.so"
  [ -f "$so" ] || { echo "   ✗ $abi: no existe"; fail=1; continue; }
  fdesc="$(file -b "$so")"
  aligns="$(readelf -lW "$so" | awk '/LOAD/ {print $NF}' | sort -u)"
  needed="$(readelf -d "$so" | grep NEEDED || true)"
  ok=1
  echo "$fdesc" | grep -q "Android 24" || { echo "   ✗ $abi: no es 'for Android 24' — $fdesc"; ok=0; }
  echo "$aligns" | grep -qE '^(0x)?4000' || { echo "   ✗ $abi: LOAD no alineado a 16K — aligns: $aligns"; ok=0; }
  echo "$needed" | grep -q 'libc++_shared' && { echo "   ✗ $abi: depende de libc++_shared.so (debe ser estático)"; ok=0; }
  [ "$ok" = 1 ] && echo "   ✓ $abi: API 24, align 16K, estático  ($(du -h "$so" | cut -f1))"
  [ "$ok" = 0 ] && fail=1
done

if [ "$fail" = 0 ]; then
  echo ""
  echo "OK — binarios en $OUT_DIR/"
  echo "Siguiente paso: copiar al repo OctoStream:"
  echo "  cp out/arm64-v8a/libaether.so   <repo>/capacitor-plugins/cloud-proxy/android/src/main/jniLibs/arm64-v8a/"
  echo "  cp out/armeabi-v7a/libaether.so <repo>/capacitor-plugins/cloud-proxy/android/src/main/jniLibs/armeabi-v7a/"
  echo "  cp out/x86_64/libaether.so      <repo>/capacitor-plugins/cloud-proxy/android/src/main/jniLibs/x86_64/"
else
  echo "ERROR: la verificación falló — revisa los mensajes de arriba" >&2
  exit 1
fi
