"""Prepare or publish one version of a handset image through the ZrLog media API."""
import argparse
import hashlib
import json
import re
import subprocess
import tempfile
import time
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

SITE = 'https://soft.pxmux.com'
DIRECTORY = 'retro-firmware/v1'
LIMIT = 64 * 1024 * 1024


def digest(data):
    return hashlib.sha256(data).hexdigest()


def upload(path):
    result = subprocess.run([
        'zrlogctl', '--site', SITE, '--output', 'json', '--timeout', '180',
        'api', 'call', 'uploadAttachment', '--query', 'dir=' + DIRECTORY,
        '--query', 'name=' + path.name, '--file', 'imgFile=' + str(path.resolve()),
    ], check=True, capture_output=True, text=True)
    reply = json.loads(result.stdout)
    if reply.get('error') != 0 or not reply.get('data', {}).get('url'):
        raise RuntimeError(reply.get('message', 'Upload failed'))
    url = f'{SITE}/attached/{DIRECTORY}/{path.name}'
    with tempfile.NamedTemporaryFile() as downloaded:
        subprocess.run(['curl', '-fsS', '--retry', '2', '--max-time', '180',
                        '-o', downloaded.name, url + '?verify=' + str(time.time_ns())], check=True)
        if digest(Path(downloaded.name).read_bytes()) != digest(path.read_bytes()):
            raise ValueError('Public attachment differs from ' + path.name)
    print('Verified', url, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model')
    parser.add_argument('version')
    parser.add_argument('files', nargs='+', type=Path)
    parser.add_argument('--out', required=True, type=Path)
    parser.add_argument('--publish', action='store_true')
    args = parser.parse_args()
    if not re.fullmatch('[a-z0-9-]{1,40}', args.model) or not 0 < len(args.version) <= 80:
        parser.error('Invalid model or version')
    files = sorted(args.files, key=lambda file: file.name)
    if not 0 < len(files) <= 8 or len({f.name for f in files}) != len(files):
        parser.error('Expected one to eight uniquely named firmware parts')
    if sum(f.stat().st_size for f in files) > LIMIT:
        parser.error('Firmware parts exceed 64 MiB')
    args.out.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=args.out) as tmp:
        archive = Path(tmp, 'firmware.zip')
        with ZipFile(archive, 'w') as output:
            for f in files:
                if not re.fullmatch(r'[A-Za-z0-9_(). -]{1,160}', f.name) or not f.stat().st_size:
                    parser.error('Invalid or empty firmware file: ' + f.name)
                output.writestr(ZipInfo(f.name), f.read_bytes(), compress_type=ZIP_DEFLATED)
        sha = digest(archive.read_bytes())
        package = args.out / (sha + '.zip')
        archive.replace(package)
        if package.stat().st_size > LIMIT:
            parser.error('Compressed package exceeds 64 MiB')
        manifest = Path(tmp, args.model + '.json')
        manifest.write_text(json.dumps(dict(format=1, model=args.model, version=args.version, bytes=package.stat().st_size,
                                            sha256=sha, files=[f.name for f in files]), indent=2) + '\n')
        if args.publish:
            upload(package)
            upload(manifest)
        manifest.replace(args.out / manifest.name)
        print(args.model, args.version, package, package.stat().st_size)


if __name__ == '__main__':
    main()
