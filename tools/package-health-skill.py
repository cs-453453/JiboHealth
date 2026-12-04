"""Build a BEacon ZIP with the same files as the GitHub skill archive."""

import argparse
import os
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile

ROOT = Path(__file__).resolve().parents[1]
FILES = (
    'manifest.json', 'icon.png', 'banner.png', 'README.md',
    'package.json', 'health-overview/index.html',
    'health-overview/index.js', 'health-overview/overview.js',
    'health-overview/blood-pressure.js', 'health-overview/read-cuff.py',
    'health-overview/receiver.js', 'health-overview/ui.js',
    'health-overview/today.js', 'health-overview/emoji.js', 'health-overview/screen-art.js',
    'health-overview/apple-transfer.js', 'health-overview/profiles.js',
    'health-overview/touch-lifecycle.js', 'health-overview/vendor/qrcode.js',
    'health-overview/vendor/LICENSE-qrcode.txt',
    'health-overview/vendor/forge.min.js', 'health-overview/vendor/LICENSE-forge.txt',
)
# Rendered by tools/render-art.mjs; every PNG there ships.
ART = tuple(sorted(str(path.relative_to(ROOT)) for path in (ROOT / 'health-overview' / 'art').glob('*.png')))


def package(output):
    fd = os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o644)
    try:
        with os.fdopen(fd, 'wb') as target, ZipFile(target, 'w', compression=ZIP_DEFLATED) as archive:
            for relative in FILES + ART:
                archive.write(ROOT / relative, relative)
    except (OSError, RuntimeError, ValueError):
        output.unlink()
        raise


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('output', type=Path, help='New ZIP file to upload through BEacon')
    args = parser.parse_args()
    try:
        package(args.output)
    except FileExistsError:
        parser.error('The output ZIP already exists. Choose a new output path.')
    except (OSError, ValueError) as error:
        parser.error(str(error))
    print(f'Wrote skill package to {args.output}')


if __name__ == '__main__':
    main()
