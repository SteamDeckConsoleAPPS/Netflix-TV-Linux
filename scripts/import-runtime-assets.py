#!/usr/bin/env python3
"""Import an owned TV runtime asset set into private application storage."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile


def import_assets(source, output, identity, ca_file=None, cdm_file=None):
    if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.-]{0,80}', identity):
        raise ValueError('Invalid asset-set identity')
    source = source.resolve(strict=True)
    output.mkdir(parents=True, mode=0o700, exist_ok=True)
    mode = output.lstat()
    if output.is_symlink() or mode.st_uid != os.getuid():
        raise ValueError('Asset parent must be an owned directory')
    output.chmod(0o700)
    target = output / identity
    if target.exists() or target.is_symlink():
        raise ValueError('Asset set already exists; left unchanged')
    mappings = [(source / 'tvui', 'tvui'),
                (source / 'port2/cache/fonts', 'fonts'),
                (source / 'port2/splash', 'splash'),
                (source / 'port2/data/upgrade_policy.json', 'boot/upgrade_policy.json'),
                (source / 'port2/data/nonmember_policy.txt', 'boot/nonmember_policy.txt')]
    library = cdm_file or source / 'port2/cdmhost/libwidevinecdm.so'
    if library.is_file():
        mappings.append((library, 'cdm/libwidevinecdm.so'))
    if ca_file:
        data = ca_file.read_bytes()
        if b'PRIVATE KEY' in data or b'BEGIN CERTIFICATE' not in data:
            raise ValueError('CA file must contain public certificates only')
        mappings.append((ca_file, 'trust/ca.pem'))
    temporary = Path(tempfile.mkdtemp(prefix='.assets-', dir=output))
    files = {}; total = 0
    try:
        for origin, relative in mappings:
            if not origin.exists():
                raise ValueError('Required runtime asset is missing')
            candidates = list(origin.rglob('*')) if origin.is_dir() else [origin]
            for item in candidates:
                info = item.lstat()
                if item.is_symlink() or not (stat.S_ISDIR(info.st_mode) or stat.S_ISREG(info.st_mode)):
                    raise ValueError('Asset tree contains unsupported entries')
                if not item.is_file():
                    continue
                suffix = item.relative_to(origin) if origin.is_dir() else Path()
                destination = temporary / relative / suffix
                size = info.st_size
                total += size
                if size > 32 * 1024 * 1024 or total > 512 * 1024 * 1024:
                    raise ValueError('Asset set exceeds its import limits')
                destination.parent.mkdir(parents=True, mode=0o700, exist_ok=True)
                with item.open('rb') as inp, destination.open('xb') as out:
                    shutil.copyfileobj(inp, out, length=65536)
                destination.chmod(0o600)
                files[str(destination.relative_to(temporary))] = {
                    'bytes': size, 'sha256': hashlib.sha256(destination.read_bytes()).hexdigest()}
        manifest = temporary / 'files.json'
        manifest.write_text(json.dumps({'id': identity, 'files': files}, indent=2) + '\n')
        manifest.chmod(0o600)
        temporary.rename(target)
        return {'assetsDir': str(target), 'fileCount': len(files), 'bytes': total}
    except BaseException:
        shutil.rmtree(temporary)
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', type=Path, required=True)
    parser.add_argument('--id', required=True)
    parser.add_argument('--output', type=Path,
                        default=Path(os.environ.get('XDG_DATA_HOME', str(Path.home() / '.local/share'))) / 'netflix-tv/assets')
    parser.add_argument('--ca-file', type=Path)
    parser.add_argument('--cdm-file', type=Path)
    args = parser.parse_args()
    try:
        result = import_assets(args.source, args.output, args.id, args.ca_file, args.cdm_file)
        print(json.dumps(result, indent=2))
    except (OSError, ValueError):
        parser.exit(2, 'Asset import failed; existing asset sets were left unchanged.\n')


if __name__ == '__main__':
    main()
