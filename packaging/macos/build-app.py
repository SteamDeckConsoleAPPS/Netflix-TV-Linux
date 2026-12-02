#!/usr/bin/env python3
"""Build a local ARM64 .app with relocatable tools. No proprietary assets/profile included."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
PREFIX = Path('/opt/homebrew')

def run(*args):
    return subprocess.check_output([str(x) for x in args], text=True).strip()

def apple(tool, *args):
    return run('/usr/bin/arch', '-arm64', '/usr/bin/' + tool, *args)

def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('--output', type=Path, default=ROOT/'build/macos-staging/Netflix TV.app')
    args = ap.parse_args()
    app = args.output.resolve()
    if app.exists():
        raise SystemExit('Output exists; select a new --output path to preserve the previous build.')
    res = app/'Contents/Resources'
    bins, libs = res/'bin', app/'Contents/Frameworks'
    for directory in [bins, libs, app/'Contents/MacOS', res/'app/build/native', res/'licenses']:
        directory.mkdir(parents=True, exist_ok=True)
    for name in ['src', 'packaging', 'docs']:
        shutil.copytree(ROOT/name, res/'app'/name, ignore=shutil.ignore_patterns('__pycache__','*.pyc'))
    for name in ['LICENSE', 'README.md', 'package.json']:
        shutil.copy2(ROOT/name, res/'app'/name)
    python = PREFIX/'opt/python@3.13/Frameworks/Python.framework/Versions/3.13'
    shutil.copytree(python/'lib/python3.13', res/'python/lib/python3.13',
                    ignore=shutil.ignore_patterns('__pycache__','test','tests','site-packages','ensurepip','idlelib','tkinter'))
    site = res/'python/lib/python3.13/site-packages'
    site.mkdir()
    for entry in (ROOT/'.venv/lib/python3.13/site-packages').iterdir():
        if entry.name == 'PIL' or entry.name.startswith('pillow'):
            if entry.is_dir(): shutil.copytree(entry, site/entry.name, ignore=shutil.ignore_patterns('__pycache__'))
    sources = {}
    destinations = {}
    def library_destination(source):
        return destinations.get(source) or libs/hashlib.sha256(str(source).encode()).hexdigest()[:12]/source.name
    queue = []
    license_roots = set()
    def add(source, destination):
        source = Path(source).resolve()
        if destination in sources:
            if sources[destination] != source: raise RuntimeError('Dependency basename collision: '+str(source))
            return
        destination.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(source, destination)
        destination.chmod(0o755)
        sources[destination] = source
        destinations[source] = destination
        queue.append(destination)
        parts = source.parts
        if 'Cellar' in parts:
            i = parts.index('Cellar')
            license_roots.add(Path(*parts[:i+3]))
    add(PREFIX/'opt/node@24/bin/node', bins/'node')
    add(python/'Resources/Python.app/Contents/MacOS/Python', bins/'python3')
    for name in ['ffmpeg', 'ffplay']:
        add(PREFIX/'bin'/name, bins/name)
    for name in ['scene_viewer','cdmhost']:
        add(ROOT/'build/native'/name, res/'app/build/native'/name)
    add(PREFIX/'opt/sdl3/lib/libSDL3.0.dylib', libs/'libSDL3.0.dylib')
    # Python extension modules and Pillow's bundled libraries also need relocation/signing.
    for entry in list((res/'python').rglob('*')):
        if entry.is_file() and entry.suffix in ['.so','.dylib']:
            relative = entry.relative_to(res/'python/lib/python3.13')
            source = (ROOT/'.venv/lib/python3.13'/relative) if relative.parts[0] == 'site-packages' else python/'lib/python3.13'/relative
            sources[entry] = source.resolve()
            queue.append(entry)
    index = 0
    while index < len(queue):
        target = queue[index]; index += 1
        source = sources[target]
        if 'arm64' not in apple('lipo', '-archs', target): raise RuntimeError('Not ARM64: '+str(source))
        deps = [line.strip().split(' (compatibility')[0] for line in apple('otool','-L',target).splitlines()[1:] if 'compatibility' in line]
        for dep_index, dep in enumerate(deps):
            if dep_index == 0 and (source.suffix == '.dylib' or (source.name == 'Python' and source.parent.name == '3.13')): continue
            if dep.startswith(('/usr/lib/','/System/Library/')): continue
            if dep.startswith('/opt/homebrew/'):
                resolved = Path(dep).resolve()
                if resolved == source: continue  # dylib's own install name
                dest = library_destination(resolved)
                add(resolved, dest)
            elif dep.startswith('@rpath/'):
                load_lines = apple('otool','-l',source).splitlines()
                rpaths = []
                for j,line in enumerate(load_lines):
                    if line.strip() == 'cmd LC_RPATH':
                        value = load_lines[j+2].strip().split('path ',1)[1].split(' (offset')[0]
                        value = value.replace('@loader_path', str(source.parent)).replace('@executable_path',str(source.parent))
                        rpaths.append(Path(value))
                matches = [r/dep[len('@rpath/'):] for r in rpaths if (r/dep[len('@rpath/'):]).exists()]
                if not matches: raise RuntimeError('Unresolved rpath: '+dep)
                resolved = matches[0].resolve()
                if resolved == source: continue
                dest = library_destination(resolved)
                add(resolved,dest)
            elif dep.startswith('@loader_path/'):
                resolved = (source.parent/dep[len('@loader_path/'):]).resolve()
                if not resolved.exists(): raise RuntimeError('Missing loader dependency: '+dep)
                dest = library_destination(resolved)
                add(resolved,dest)
            else:
                raise RuntimeError('Unresolved dependency: '+dep+' in '+str(source))
            replacement = '@loader_path/' + os.path.relpath(dest,target.parent)
            apple('install_name_tool','-change',dep,replacement,target)
        if target.suffix == '.dylib' or target.name == 'Python':
            apple('install_name_tool','-id','@loader_path/'+target.name,target)
        # Remove build-machine rpaths, even when no dependency currently uses them.
        lines = apple('otool','-l',target).splitlines()
        for j,line in enumerate(lines):
            if line.strip() == 'cmd LC_RPATH':
                value = lines[j+2].strip().split('path ',1)[1].split(' (offset')[0]
                if value.startswith('/opt/homebrew/'):
                    apple('install_name_tool','-delete_rpath',value,target)
        apple('codesign','--force','--sign','-',target)
    # SDL2-compat dlopens libSDL3.dylib beside itself on macOS.
    # It does not support a SDL2COMPAT_SDL3_PATH environment override.
    for target in sources:
        if target.name.startswith('libSDL2'):
            (target.parent/'libSDL3.dylib').symlink_to(os.path.relpath(libs/'libSDL3.0.dylib', target.parent))
    for root in sorted(license_roots):
        dest = res/'licenses'/root.parent.name
        dest.mkdir(exist_ok=True)
        for entry in root.iterdir():
            if entry.is_file() and any(word in entry.name.upper() for word in ['LICENSE','COPYING','NOTICE','COPYRIGHT']):
                shutil.copy2(entry,dest/entry.name)
        if (root/'.brew').exists(): shutil.copytree(root/'.brew',dest/'homebrew-formula',dirs_exist_ok=True)
    deployment = run('/usr/bin/sw_vers','-productVersion')
    info = dict(CFBundleName='Netflix TV', CFBundleDisplayName='Netflix TV', CFBundleIdentifier='gr.slaveit.netflix-tv.macos-preview',
                CFBundleExecutable='NetflixTV', CFBundlePackageType='APPL',CFBundleVersion='1',CFBundleShortVersionString='0.1.0',
                LSMinimumSystemVersion=deployment, NSHighResolutionCapable=True, LSArchitecturePriority=['arm64'])
    (app/'Contents/Info.plist').write_bytes(plistlib.dumps(info))
    launcher = app/'Contents/MacOS/NetflixTV'
    launcher.write_text('''#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../Resources" && pwd)
umask 077
export NETFLIX_TV_MACOS_RESOURCES="$ROOT"
export PATH="$ROOT/bin:/usr/bin:/bin"
export PYTHONHOME="$ROOT/python"
export PYTHONDONTWRITEBYTECODE=1
export PYTHONPATH="$ROOT/python/lib/python3.13/site-packages"
unset NODE_OPTIONS NODE_PATH DYLD_LIBRARY_PATH DYLD_INSERT_LIBRARIES LD_LIBRARY_PATH
LOGDIR="${XDG_STATE_HOME:-$HOME/Library/Logs}/netflix-tv"
mkdir -p "$LOGDIR"
chmod 700 "$LOGDIR"
exec "$ROOT/bin/node" "$ROOT/app/packaging/macos/launch.cjs" "$@" >> "$LOGDIR/macos-launch.log" 2>&1
''')
    launcher.chmod(0o755)
    (res/'build-info.json').write_text(json.dumps({'baseTag':'v0.1.0-preview.1','sourceRevision':run('git','-C',ROOT,'rev-parse','HEAD'),
        'workingTreeBuild':True,'architecture':'arm64','minimumMacOS':deployment,'protectedPlaybackVerified':False,
        'dependencies':[str(x) for x in sorted(license_roots)],'signing':'local ad-hoc; not notarized'},indent=2)+'\n')
    # Strip copied Finder metadata only; do not strip security/quarantine attributes.
    for attribute in ['com.apple.FinderInfo', 'com.apple.ResourceFork']:
        subprocess.run(['/usr/bin/xattr','-r','-d',attribute,str(app)],capture_output=True)
    apple('codesign','--force','--sign','-',app)
    apple('codesign','--verify','--deep','--strict',app)
    print(app)

if __name__ == '__main__': main()
