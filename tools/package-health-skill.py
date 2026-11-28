"""Build the private BEacon ZIP using the same origin and token as the bridge."""

import argparse
import json
import os
from pathlib import Path
import re
from urllib.parse import urlsplit
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    'manifest.json', 'icon.png', 'banner.png', 'README.md',
    'health-overview/package.json', 'health-overview/index.html',
    'health-overview/index.js', 'health-overview/overview.js',
    'health-overview/client.js', 'health-overview/ui.js',
    'health-overview/touch-lifecycle.js',
)


def configuration():
    origin = os.environ.get('HEALTH_PUBLIC_ORIGIN', '')
    token = os.environ.get('HEALTH_READ_TOKEN', '')
    try:
        url = urlsplit(origin)
        valid = (url.scheme == 'https' and url.hostname and url.username is None
                 and url.password is None and url.path in ('', '/') and not url.query
                 and not url.fragment and url.port != 0 and len(origin) <= 180)
    except ValueError:
        valid = False
    if not valid:
        raise ValueError('Set HEALTH_PUBLIC_ORIGIN to the bridge HTTPS origin.')
    if not re.fullmatch(r'[0-9a-f]{64}', token):
        raise ValueError('Set HEALTH_READ_TOKEN to the bridge’s existing robot token.')
    return {'url': origin.rstrip('/'), 'token': token}


def package(output, config):
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    fd = os.open(output, flags, 0o600)
    try:
        with os.fdopen(fd, 'wb') as target, ZipFile(target, 'w', compression=ZIP_DEFLATED) as archive:
            for relative in FILES:
                archive.write(ROOT / relative, relative)
            archive.writestr('health-overview/config.json', json.dumps(config) + '\n')
    except (OSError, RuntimeError, ValueError):
        output.unlink()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New private ZIP file to upload through BEacon')
    args = parser.parse_args()
    try:
        package(args.output, configuration())
    except FileExistsError:
        parser.error('The output ZIP already exists. Choose a new output path.')
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(f'Wrote private skill package to {args.output}')


if __name__ == '__main__':
    main()
