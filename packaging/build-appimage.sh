#!/usr/bin/env bash
set -euo pipefail
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
CHANNEL=${1:-main}
VERSION=${2:-0.1.0-preview}
case "$CHANNEL" in main|hevc) ;; *) echo 'Channel must be main or hevc.' >&2; exit 64;; esac
[[ "$VERSION" =~ ^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,79}$ ]] || exit 64
REVISION=${SOURCE_REVISION:-$(git -C "$ROOT" rev-parse HEAD)}
[[ "$REVISION" =~ ^[a-f0-9]{40}$ ]] || exit 64
DIST=${DIST_DIR:-"$ROOT/dist"}
mkdir -p "$ROOT/build" "$DIST" "$ROOT/build/appimage-tools"
WORK=$(mktemp -d "$ROOT/build/appimage-${CHANNEL}-XXXXXXXX")
APPDIR="$WORK/NetflixTV.AppDir"
SOURCES="$WORK/corresponding-sources"
mkdir -p "$APPDIR" "$SOURCES"
CONTAINER=
trap 'if [[ -n "$CONTAINER" ]]; then docker rm -f "$CONTAINER" >/dev/null 2>&1 || true; fi' EXIT
for tool in docker curl python3 sha256sum tar xz; do command -v "$tool" >/dev/null; done

download() {
    local name=$1 digest=$2 api=$3 fallback=$4 target="$ROOT/build/appimage-tools/$1"
    if [[ -f "$target" ]] && echo "$digest  $target" | sha256sum -c --status; then printf '%s\n' "$target"; return; fi
    local temporary="$target.part.$$"
    if ! curl --fail --location --retry 3 --connect-timeout 20 --max-time 300 --proto '=https' \
        -H 'Accept: application/octet-stream' "$api" -o "$temporary" >&2 || \
        ! echo "$digest  $temporary" | sha256sum -c --status; then
        curl --fail --location --retry 3 --connect-timeout 20 --max-time 300 --proto '=https' "$fallback" -o "$temporary" >&2
    fi
    echo "$digest  $temporary" | sha256sum -c --status
    mv "$temporary" "$target"; chmod 755 "$target"; printf '%s\n' "$target"
}
TOOL_SHA=e8c1169c4af66c3184d7ee110713d4be04befe671fa358e2c1591ee840553b03
RUNTIME_SHA=617aa77314d57c8b8e4fae9c3f0b35af7b30d5529cb69e98f64f92510ed98a46
TOOL=$(download appimagetool-x86_64.AppImage "$TOOL_SHA" \
    https://api.github.com/repos/AppImage/appimagetool/releases/assets/715388534 \
    https://github.com/AppImage/appimagetool/releases/download/continuous/appimagetool-x86_64.AppImage)
RUNTIME=$(download runtime-x86_64 "$RUNTIME_SHA" \
    https://api.github.com/repos/AppImage/type2-runtime/releases/assets/657374641 \
    https://github.com/AppImage/type2-runtime/releases/download/continuous/runtime-x86_64)
IMAGE="netflix-tv-appimage-builder:jammy-${CHANNEL}"
TARGET=release
if [[ ${APPDIR_ONLY:-0} == 1 ]]; then TARGET=runtime; fi
docker build --target "$TARGET" --platform linux/amd64 --progress plain -t "$IMAGE" -f "$ROOT/packaging/Dockerfile" "$ROOT"
CONTAINER=$(docker create "$IMAGE")
docker cp "$CONTAINER:/out/." "$APPDIR/"
# Debian copyright notices refer to these complete GPL/LGPL/BSD texts.
mkdir -p "$APPDIR/usr/share"
docker cp "$CONTAINER:/usr/share/common-licenses" "$APPDIR/usr/share/common-licenses"
if [[ ${APPDIR_ONLY:-0} != 1 ]]; then docker cp "$CONTAINER:/source-archives/." "$SOURCES/"; fi
docker rm "$CONTAINER" >/dev/null; CONTAINER=
# Never let an older C++ runtime shadow a newer host Mesa/LLVM driver. This
# also handles an already cached builder image from before the exclusion.
python3 - "$APPDIR" <<'PYABI'
import json,pathlib,sys
root=pathlib.Path(sys.argv[1])
for name in ['libstdc++.so.6','libgcc_s.so.1']:
    (root/'usr/lib/x86_64-linux-gnu'/name).unlink(missing_ok=True)
p=root/'opt/netflix-tv/dependencies.json'
data=json.loads(p.read_text())
data['packages']=[item for item in data['packages'] if item['package'].split(':')[0] not in {'libstdc++6','libgcc-s1'}]
data['hostLibraries']=sorted(set(data['hostLibraries'])|{'libstdc++.so.6','libgcc_s.so.1'})
p.write_text(json.dumps(data,indent=2)+'\n')
PYABI
mkdir -p "$APPDIR/opt/netflix-tv" "$APPDIR/usr/share/applications"
for name in src config packaging; do cp -a "$ROOT/$name" "$APPDIR/opt/netflix-tv/"; done
python3 - "$APPDIR/opt/netflix-tv" <<'PYCACHE'
import pathlib,shutil,sys
root=pathlib.Path(sys.argv[1])
for directory in root.rglob('__pycache__'):
    if directory.is_dir(): shutil.rmtree(directory)
for pattern in ('*.pyc','*.pyo'):
    for file in root.rglob(pattern): file.unlink()
PYCACHE
mkdir -p "$APPDIR/opt/netflix-tv/assets"
cp -a "$ROOT/assets/probe" "$APPDIR/opt/netflix-tv/assets/"
for name in LICENSE package.json README.md README.el.md CHANGELOG.md; do cp "$ROOT/$name" "$APPDIR/opt/netflix-tv/"; done
cp "$ROOT/packaging/AppRun" "$APPDIR/AppRun"; chmod 755 "$APPDIR/AppRun"
cat > "$APPDIR/netflix-tv-linux.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=Netflix TV Linux
Exec=netflix-tv-linux
Icon=netflix-tv-linux
Categories=AudioVideo;Video;
Terminal=false
EOF
cp "$APPDIR/netflix-tv-linux.desktop" "$APPDIR/usr/share/applications/"
if [[ -f "$ROOT/packaging/netflix-tv-linux.svg" ]]; then
    cp "$ROOT/packaging/netflix-tv-linux.svg" "$APPDIR/netflix-tv-linux.svg"
else
    cat > "$APPDIR/netflix-tv-linux.svg" <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256"><rect width="256" height="256" rx="48" fill="#141414"/><rect x="39" y="60" width="178" height="120" rx="18" fill="none" stroke="#e50914" stroke-width="12"/><path d="M111 89v62l48-31z" fill="#e50914"/><path d="M93 204h70" stroke="#e50914" stroke-width="12" stroke-linecap="round"/></svg>
EOF
fi
ln -s netflix-tv-linux.svg "$APPDIR/.DirIcon"
python3 - "$APPDIR" "$VERSION" "$CHANNEL" "$REVISION" <<'PY'
import hashlib,json,pathlib,subprocess,sys
root,version,channel,revision=pathlib.Path(sys.argv[1]),*sys.argv[2:]
native={name:hashlib.sha256((root/'opt/netflix-tv/native'/name).read_bytes()).hexdigest() for name in ['cdmhost','scene_viewer']}
manifest={'version':version,'channel':channel,'sourceRevision':revision,'native':native}
(root/'opt/netflix-tv/package-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n')
for binary in [root/'usr/bin/node',root/'usr/bin/python3',root/'usr/bin/ffmpeg',*(root/'opt/netflix-tv/native').iterdir()]:
    text=subprocess.check_output(['readelf','--version-info',str(binary)],text=True)
    import re
    versions=[tuple(map(int,v.split('.'))) for v in re.findall(r'GLIBC_(\d+(?:\.\d+)+)',text)]
    if versions and max(versions)>(2,35): raise SystemExit('GLIBC baseline exceeded by '+binary.name)
PY

if [[ ${APPDIR_ONLY:-0} == 1 ]]; then printf 'AppDir: %s\n' "$APPDIR"; exit 0; fi

# Retain the exact source trees/patches for the AppImage runtime's static LGPL
# dependency, plus the builder source. All Ubuntu binary dependencies have their
# exact .dsc/original/debian source archives collected inside the container.
mkdir -p "$SOURCES/appimage" "$SOURCES/project-native"
curl --fail --location --retry 3 --proto '=https' https://codeload.github.com/AppImage/type2-runtime/tar.gz/fedfad51acc2860b2916a1eef32ba4a500ff31ef -o "$SOURCES/appimage/type2-runtime-fedfad51.tar.gz"
curl --fail --location --retry 3 --proto '=https' https://github.com/libfuse/libfuse/releases/download/fuse-3.15.0/fuse-3.15.0.tar.xz -o "$SOURCES/appimage/fuse-3.15.0.tar.xz"
echo "70589cfd5e1cff7ccd6ac91c86c01be340b227285c5e200baa284e401eea2ca0  $SOURCES/appimage/fuse-3.15.0.tar.xz" | sha256sum -c -
curl --fail --location --retry 3 --proto '=https' https://github.com/vasi/squashfuse/archive/0.5.2.tar.gz -o "$SOURCES/appimage/squashfuse-0.5.2.tar.gz"
echo "db0238c5981dabbd80ee09ae15387f390091668ca060a7bc38047912491443d3  $SOURCES/appimage/squashfuse-0.5.2.tar.gz" | sha256sum -c -
curl --fail --location --retry 3 --proto '=https' https://codeload.github.com/AppImage/appimagetool/tar.gz/11d54c9acc7f246df1398050a4b880314ac76862 -o "$SOURCES/appimage/appimagetool-11d54c9.tar.gz"
python3 - "$ROOT" "$SOURCES/project-native" <<'PYCOPY'
import pathlib,shutil,sys
root,dest=map(pathlib.Path,sys.argv[1:])
for source in (root/'src/native',root/'packaging'):
    shutil.copytree(source,dest/source.name,ignore=shutil.ignore_patterns('__pycache__','*.pyc','*.pyo'))
PYCOPY
cp "$ROOT/LICENSE" "$SOURCES/project-native/"
cat > "$SOURCES/REBUILD.txt" <<'EOF'
Ubuntu dependencies: ubuntu-source-manifest.json identifies exact source package
versions and SHA256 hashes. ubuntu/ contains .dsc, original upstream tarballs and
the Ubuntu/Debian packaging/patch tarballs. Use dpkg-source -x PACKAGE.dsc; build
with the included packaging/Dockerfile and bundle-native.py on Ubuntu 22.04.
The original AppImage runtime and all libfuse patches/build instructions are in
appimage/type2-runtime-fedfad51.tar.gz. Its pinned libfuse3.15.0 and squashfuse0.5.2
sources are adjacent. Upstream's included scripts document the remaining
permissively licensed Alpine 3.21 build dependencies and relinking the runtime.
Node v22.23.5 is unmodified: https://nodejs.org/dist/v22.23.5/node-v22.23.5.tar.xz
The Node license and bundled dependency notices are included in the AppImage.
No original Netflix scripts, CDM binaries, fonts, account data or media are here.
EOF
mkdir -p "$APPDIR/usr/share/licenses/appimage-runtime"
python3 - "$SOURCES/appimage" "$APPDIR/usr/share/licenses/appimage-runtime" <<'PY'
import pathlib,sys,tarfile
source,dest=map(pathlib.Path,sys.argv[1:])
for archive in source.iterdir():
    with tarfile.open(archive) as tar:
        for item in tar.getmembers():
            if item.isfile() and item.name.count('/')==1 and pathlib.PurePosixPath(item.name).name.lower().startswith(('license','copying','lgpl')):
                (dest/(archive.name+'-'+pathlib.PurePosixPath(item.name).name)).write_bytes(tar.extractfile(item).read())
PY
NAME="Netflix-TV-Linux-${VERSION}-${CHANNEL}-x86_64"
[[ ! -e "$DIST/$NAME.AppImage" && ! -e "$DIST/$NAME-sources.tar.xz" ]] || { echo 'Output already exists; choose a fresh version.' >&2; exit 73; }
tar -c -C "$SOURCES" . | xz -T2 -3 > "$DIST/$NAME-sources.tar.xz"
mkdir -p "$WORK/tool"; (cd "$WORK/tool" && "$TOOL" --appimage-extract >/dev/null)
ARCH=x86_64 VERSION="$VERSION" "$WORK/tool/squashfs-root/AppRun" --runtime-file "$RUNTIME" --comp zstd "$APPDIR" "$DIST/$NAME.AppImage"
chmod 755 "$DIST/$NAME.AppImage"
cp "$APPDIR/opt/netflix-tv/dependencies.json" "$DIST/$NAME-dependencies.json"
cp "$APPDIR/opt/netflix-tv/ubuntu-source-manifest.json" "$DIST/$NAME-source-manifest.json"
python3 - "$DIST" "$NAME" "$VERSION" "$CHANNEL" "$REVISION" "$APPDIR" "$TOOL_SHA" "$RUNTIME_SHA" <<'PY'
import json,pathlib,sys
directory,name,version,channel,revision,appdir,tool,runtime=sys.argv[1:]
data={'version':version,'channel':channel,'sourceRevision':revision,'architecture':'x86_64','baseline':'Ubuntu22.04/glibc2.35','nodeVersion':'22.23.5','appimagetoolSha256':tool,'runtimeSha256':runtime,'externalNetflixAssetsIncluded':False,'playbackTested':False}
dest=pathlib.Path(directory)
for leaf in ['build-info.json',name+'-build-info.json']: (dest/leaf).write_text(json.dumps(data,indent=2)+'\n')
PY
(cd "$DIST" && find . -maxdepth 1 -type f ! -name SHA256SUMS -printf '%f\0' | sort -z | xargs -0 sha256sum > SHA256SUMS)
printf 'AppDir: %s\nAppImage: %s\nSources: %s\n' "$APPDIR" "$DIST/$NAME.AppImage" "$DIST/$NAME-sources.tar.xz"
