#!/usr/bin/env python3
"""Build the optional native helpers without downloading dependencies."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]


def dependencies(component):
    required = ['g++'] if component == 'cdm' else ['gcc', 'pkg-config']
    missing = [name for name in required if not shutil.which(name)]
    flags = []
    if component == 'viewer' and not missing:
        check = subprocess.run(['pkg-config', '--cflags', '--libs', 'sdl2', 'glesv2'],
                               capture_output=True, text=True)
        if check.returncode:
            missing.append('SDL2 and OpenGL ES development packages')
        else:
            import shlex
            flags = shlex.split(check.stdout)
    return missing, flags


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    parser.add_argument('--output', type=Path, default=ROOT / 'build/native')
    parser.add_argument('--component', choices=['all', 'viewer', 'cdm'], default='all')
    args = parser.parse_args(argv)
    selected = ['viewer', 'cdm'] if args.component == 'all' else [args.component]
    report = {}
    for component in selected:
        missing, flags = dependencies(component)
        report[component] = {'ready': not missing, 'missing': missing}
    if args.check:
        print(json.dumps(report, indent=2))
        return 0 if all(value['ready'] for value in report.values()) else 2
    unavailable = [name for name in selected if not report[name]['ready']]
    if unavailable:
        print(json.dumps(report, indent=2), file=sys.stderr)
        return 2
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    for component in selected:
        if component == 'cdm':
            command = ['g++', '-std=c++17', '-O2', '-Wno-attributes', '-o',
                       str(output / 'cdmhost'), str(ROOT / 'src/native/cdmhost.cpp'),
                       '-ldl', '-pthread']
        else:
            _, flags = dependencies(component)
            command = ['gcc', '-O2', '-pthread', '-o', str(output / 'scene_viewer'),
                       str(ROOT / 'src/native/scene_viewer.c')] + flags + ['-lm']
        subprocess.run(command, check=True)
        print(f'Built {component}: {output}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
