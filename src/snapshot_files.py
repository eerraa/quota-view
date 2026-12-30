"""Read local JSON and publish snapshots by atomic replacement."""
import json


def load_json(path, encoding='utf8'):
    return json.loads(path.read_text(encoding))


def read(path, default):
    try:
        return load_json(path, 'utf-8-sig')
    except (OSError, ValueError):
        return default


def publish(target, value):
    tmp = target.with_suffix('.tmp')
    tmp.write_text(json.dumps(value, allow_nan=False), 'utf8')
    tmp.replace(target)
