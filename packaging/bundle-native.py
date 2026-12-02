#!/usr/bin/env python3
"""Collect Ubuntu runtime dependencies and their exact corresponding sources."""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request

OUT = Path('/out')
LIB = OUT / 'usr/lib/x86_64-linux-gnu'
packages = set()
excluded = set()

# Keep the host's graphics client libraries together with its Mesa/vendor driver.
# An old same-SONAME Wayland client can prevent a newer libEGL_mesa from loading.
# AppImage's upstream exclusions document the same X11/XCB/Wayland boundary:
# https://github.com/AppImageCommunity/pkg2appimage/blob/master/excludelist
HOST_LIBRARY_RE = re.compile(
    r'^(?:ld-linux.*|'
    r'lib(?:c|m|mvec|thread_db|BrokenLocale|pthread|dl|rt|resolv|util|anl|nss_[^.]*)\.so.*|'
    r'lib(?:stdc\+\+|gcc_s|GL|GLX|EGL|GLESv[12]|GLdispatch|OpenGL|drm[^.]*|gbm|vulkan|cuda|nvidia[^.]*)\.so.*|'
    r'lib(?:wayland-(?:client|server|egl|cursor)|X11(?:-xcb)?|xcb(?:-[^.]*)?|xkbcommon(?:-x11)?)\.so(?:\.\d+)*)$'
)


def is_host_library(name):
    return bool(HOST_LIBRARY_RE.fullmatch(name))


def bundle_dependency(source):
    source = Path(source)
    if is_host_library(source.name):
        excluded.add(source.name)
        return
    target = LIB / source.name
    if target.exists() and target.read_bytes() != source.resolve().read_bytes():
        raise SystemExit('Conflicting library name: ' + source.name)
    if not target.exists():
        copy(source, target)


def run(*args, **kwargs):
    return subprocess.check_output(args, text=True, **kwargs).strip()


def owner(path):
    for candidate in [str(path), str(Path(path).resolve())]:
        result = subprocess.run(['dpkg-query', '-S', candidate], capture_output=True, text=True)
        if result.returncode == 0:
            for line in result.stdout.splitlines():
                packages.add(line.split(': ', 1)[0])
            return


def copy(source, destination):
    source, destination = Path(source), Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source.resolve(), destination)
    owner(source)


def bundle_runtime():
    LIB.mkdir(parents=True, exist_ok=True)
    for name in ['python3.10', 'ffmpeg', 'ffplay', 'fc-match', 'curl', 'openssl']:
        copy(shutil.which(name), OUT / 'usr/bin' / ('python3' if name == 'python3.10' else name))
    shutil.copytree('/usr/lib/python3.10', OUT / 'usr/lib/python3.10', ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    shutil.copytree('/usr/lib/python3/dist-packages/PIL', OUT / 'usr/lib/python3/dist-packages/PIL', ignore=shutil.ignore_patterns('__pycache__', '*.pyc'))
    for package in ['libpython3.10-stdlib', 'libpython3.10-minimal', 'python3-pil', 'fonts-noto-core', 'ca-certificates', 'fontconfig-config']:
        packages.add(package)
    for font in Path('/usr/share/fonts/truetype/noto').glob('*'):
        if font.suffix.lower() in {'.ttf', '.otf', '.ttc'}:
            copy(font, OUT / 'opt/netflix-tv/src/fonts' / font.name)
    copy('/etc/ssl/certs/ca-certificates.crt', OUT / 'etc/ssl/certs/ca-certificates.crt')
    (OUT / 'etc/fonts').mkdir(parents=True, exist_ok=True)
    (OUT / 'etc/fonts/fonts.conf').write_text('''<?xml version="1.0"?>
    <!DOCTYPE fontconfig SYSTEM "fonts.dtd">
    <fontconfig>
     <dir prefix="relative">../../opt/netflix-tv/src/fonts</dir>
     <dir>/usr/share/fonts</dir><dir>/usr/local/share/fonts</dir>
     <cachedir prefix="xdg">fontconfig/netflix-tv</cachedir>
     <alias><family>sans-serif</family><prefer><family>Noto Sans</family></prefer></alias>
    </fontconfig>
    ''')

    # Resolve userspace libraries from actual executables/extensions. GPU/GL and
    # glibc belong to the target system; copying a build machine's driver is unsafe.
    seeds = list((OUT / 'usr/bin').iterdir())
    seeds += list((OUT / 'usr/lib').rglob('*.so'))
    seeds += [Path('/usr/lib/x86_64-linux-gnu/libSDL2-2.0.so.0'), Path('/usr/lib/x86_64-linux-gnu/libstdc++.so.6'), Path('/usr/lib/x86_64-linux-gnu/libGLESv2.so.2'), Path('/usr/lib/x86_64-linux-gnu/libEGL.so.1')]
    for executable in seeds:
        if is_host_library(executable.name):
            excluded.add(executable.name)
        result = subprocess.run(['ldd', str(executable)], capture_output=True, text=True)
        if 'not found' in result.stdout:
            raise SystemExit('Unresolved build dependency: ' + executable.name)
        for dependency in re.findall(r'(?:=>\s+|^\s*)(/[^\s]+)', result.stdout, re.M):
            bundle_dependency(dependency)

    inventory, sources = [], {}
    for package in sorted(packages):
        fields = run('dpkg-query', '-W', '-f=${binary:Package}\t${Version}\t${source:Package}\t${source:Version}', package).split('\t')
        binary, version, source, source_version = fields
        inventory.append(dict(package=binary, version=version, source=source, sourceVersion=source_version))
        sources[source] = source_version
        copyright = Path('/usr/share/doc') / package.split(':')[0] / 'copyright'
        if copyright.exists():
            destination = OUT / 'usr/share/licenses/ubuntu' / package.replace(':', '_') / 'copyright'
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(copyright.resolve(), destination)

    metadata = OUT / 'opt/netflix-tv'
    (metadata / 'dependencies.json').write_text(json.dumps({'base': 'Ubuntu 22.04', 'packages': inventory, 'hostLibraries': sorted(excluded)}, indent=2) + '\n')


def sha256(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def dsc_files(path, source, version):
    text = path.read_text()
    if not re.search(r'^Source: ' + re.escape(source) + r'$', text, re.M) or not re.search(r'^Version: ' + re.escape(version) + r'$', text, re.M):
        raise ValueError('Source version mismatch.')
    match = re.search(r'^Checksums-Sha256:\n((?: [^\n]+\n)+)', text, re.M)
    if not match:
        raise ValueError('Source archive checksums missing.')
    result = []
    for line in match.group(1).splitlines():
        digest, size, name = line.split()
        if Path(name).name != name or not re.fullmatch('[a-f0-9]{64}', digest):
            raise ValueError('Invalid source archive name/checksum.')
        result.append((name, int(size), digest))
    return result


def verified_source(cache, source, version):
    dsc = cache / (source + '_' + version.split(':')[-1] + '.dsc')
    if not dsc.is_file():
        return None
    try:
        files = dsc_files(dsc, source, version)
        for name, size, digest in files:
            path = cache / name
            if not path.is_file() or path.stat().st_size != size or sha256(path) != digest:
                return None
        return [dsc.name] + [item[0] for item in files]
    except (ValueError, OSError):
        return None


def launchpad_source(cache, source, version):
    # Superseded security binaries can outlive their source-index entry. Ubuntu's
    # own publication history retains the exact corresponding source files.
    query = urllib.parse.urlencode({'ws.op':'getPublishedSources','source_name':source,'version':version,'exact_match':'true','ws.size':5})
    url = 'https://api.launchpad.net/1.0/ubuntu/+archive/primary?' + query
    entries = json.load(urllib.request.urlopen(url, timeout=30))['entries']
    if not entries:
        raise RuntimeError('Exact Ubuntu source publication unavailable: ' + source)
    publication = entries[0]['self_link']
    if not publication.startswith('https://api.launchpad.net/1.0/ubuntu/+archive/primary/+sourcepub/'):
        raise RuntimeError('Unexpected source publication origin.')
    urls = json.load(urllib.request.urlopen(publication + '?ws.op=sourceFileUrls', timeout=30))
    if len(urls) > 256:
        raise RuntimeError('Excessive source file count.')
    for url in urls:
        if not url.startswith('https://launchpad.net/ubuntu/+archive/primary/+sourcefiles/'):
            raise RuntimeError('Unexpected source file origin.')
        name = urllib.parse.unquote(url.rsplit('/',1)[-1])
        if Path(name).name != name:
            raise RuntimeError('Invalid source file name.')
        target = cache / name
        if target.exists() and name.endswith('.orig.tar.gz'):
            continue
        temporary = target.with_name(name + '.part')
        size = 0
        with urllib.request.urlopen(url, timeout=60) as response, temporary.open('wb') as stream:
            for chunk in iter(lambda: response.read(1024 * 1024), b''):
                size += len(chunk)
                if size > 1024 * 1024 * 1024:
                    raise RuntimeError('Source archive exceeds supported size.')
                stream.write(chunk)
        temporary.replace(target)


def collect_sources():
    metadata = OUT / 'opt/netflix-tv'
    inventory = json.loads((metadata / 'dependencies.json').read_text())['packages']
    sources = sorted({(item['source'], item['sourceVersion']) for item in inventory})
    cache = Path('/source-cache')
    cache.mkdir(parents=True, exist_ok=True)
    source_dir = Path('/source-archives/ubuntu')
    source_dir.mkdir(parents=True, exist_ok=True)
    selected, source_manifest, permissive_sources = set(), [], []
    for source, version in sources:
        # Noto's binary fonts are distributed under SIL OFL; retain the exact
        # package/version and bundled OFL notice without a 904 MB source payload.
        # All other dependency sources remain included conservatively.
        if source == 'fonts-noto':
            permissive_sources.append({
                'package': source, 'version': version, 'license': 'SIL-OFL-1.1',
                'sourceUrl': 'https://launchpad.net/ubuntu/+source/' + source + '/' + urllib.parse.quote(version, safe=''),
                'sourceArchiveIncluded': False,
                'notice': 'usr/share/licenses/ubuntu/fonts-noto-core/copyright',
            })
            continue
        files = verified_source(cache, source, version)
        if files is None:
            command = ['apt-get', '--download-only', '--only-source', 'source', source + '=' + version]
            result = subprocess.run(command, cwd=cache)
            if result.returncode:
                launchpad_source(cache, source, version)
            files = verified_source(cache, source, version)
            if files is None:
                raise RuntimeError('Exact corresponding source failed verification: ' + source)
        selected.update(files)
        source_manifest.append(dict(package=source, version=version))
        print('Corresponding source verified:', source, version, flush=True)
    files = []
    for name in sorted(selected):
        src = cache / name
        shutil.copy2(src, source_dir / name)
        files.append({'file': name, 'bytes': src.stat().st_size, 'sha256': sha256(src)})
    result = {'packages': source_manifest, 'files': files, 'permissiveSources': permissive_sources}
    Path('/source-archives/ubuntu-source-manifest.json').write_text(json.dumps(result, indent=2) + '\n')
    shutil.copy2('/source-archives/ubuntu-source-manifest.json', metadata / 'ubuntu-source-manifest.json')
    print('Collected', sum(p['bytes'] for p in files), 'source bytes', flush=True)


if __name__ == '__main__':
    if '--sources-only' in sys.argv:
        collect_sources()
    else:
        bundle_runtime()
