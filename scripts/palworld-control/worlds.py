"""Print the co-op world catalogue using a local checkout of Palworld Tools."""

import argparse
import json
import re
import sys
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('tools', type=Path, help='path to the Palworld Tools checkout')
    args = parser.parse_args()
    sys.path.insert(0, str(args.tools.resolve(strict=True)))

    from palworld.schema import field
    from save_reader.locate_save import HOST, discover_worlds
    from save_reader.parse_save import parse_bytes

    worlds = {}
    for path in discover_worlds():
        if not re.fullmatch(r'[0-9a-fA-F]{32}', path.name):
            continue
        if not (path / 'Players' / f'{HOST}.sav').is_file():
            continue
        try:
            name = field(parse_bytes((path / 'LevelMeta.sav').read_bytes()), 'SaveData', 'WorldName')
        except (OSError, ValueError):
            continue
        if isinstance(name, str) and 0 < len(name.strip()) <= 120:
            worlds.setdefault(path.name.upper(), name.strip())

    print(json.dumps([{'id': world_id, 'name': name} for world_id, name in worlds.items()]))


if __name__ == '__main__':
    main()
