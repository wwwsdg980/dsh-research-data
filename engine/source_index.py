"""Physical source evidence for a virtual, read-only collection."""
from __future__ import annotations

from collections import Counter
import hashlib
import json
from pathlib import Path
import stat

from ra_core import check_root, ensure_unlinked, file_stamp, member, VirtualRoot
from scan import _inventory


def _file_digest(file, before):
    h = hashlib.sha256()
    with file.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            h.update(chunk)
    if file_stamp(file) != before:
        raise ValueError('生成文件指纹期间数据发生变化，请重新比较。')
    return h.hexdigest()


def _roots(sources):
    roots = {}
    for source in sources:
        directory = check_root(Path(source['root']))
        if directory.parent == directory or not source.get('id') or source['id'] in roots:
            raise ValueError('请指定独立的本机数据目录。')
        if any(other == directory or other in directory.parents or directory in other.parents for other in roots.values()):
            raise ValueError('来源目录已登记或互相包含，请避免重叠导入。')
        roots[source['id']] = directory
    if not roots:
        raise ValueError('数据集缺少来源目录。')
    return roots


def source_index(arg, progress=None):
    """Strong content IDs on import. A cheap repeat pass can reuse unchanged metadata."""
    sources = arg['sources']
    roots = _roots(sources)
    previous = {(r['source'], r['path']): r for r in arg.get('prior', [])} if not arg.get('strong') else {}
    inventory, evidence = [], []
    for s in sources:
        source = s['id']
        root = roots[source]
        sides = {}
        items, counts, fingerprint = _inventory(root, fingerprint=True, sidecars=sides)
        evidence.append(dict(source=source, layoutHash=fingerprint, blocked=counts['blocked'],
                             sidecars=counts['sidecars'], ignored=counts['ignored']))
        if s['kind'] == 'result':
            items = [(p, f) for p, f in items if f == 'NIfTI']
        else:
            items.extend(sides.items())
            for table in sorted(root.iterdir()):
                if table.suffix.casefold() not in ('.csv', '.xlsx') or table.name.startswith(('.', '~$')):
                    continue
                try:
                    info = ensure_unlinked(table)
                except (ValueError, OSError):
                    continue
                if stat.S_ISREG(info.st_mode) and info.st_size <= 5 * 1024**2:
                    items.append((table.name, 'table'))
        for rel, fmt in sorted(items):
            inventory.append((source, rel, fmt, rel in sides))
    records = []
    for n, (sid, rel, fmt, side) in enumerate(inventory):
        path = member(roots[sid], rel)
        stamp = file_stamp(path)
        old = previous.get((sid, rel))
        sha = old['sha256'] if old and old['stamp'] == stamp else _file_digest(path, stamp)
        records.append(dict(source=sid, path=rel, format=fmt, stamp=stamp, sha256=sha,
                            **({'sidecar': True} if side else {})))
        if progress and (n % 64 == 0 or n+1 == len(inventory)):
            progress(n+1, len(inventory))
    # Ignore unrelated files (including notes/exports). The original layout
    # fingerprint is used only at initial save, not as a dataset version.
    stamp = hashlib.sha256(json.dumps(records, separators=(',', ':')).encode()).hexdigest()
    return dict(files=records, treeHash=stamp, evidence=evidence)


def verify_members(arg):
    """Compare a fixed manifest with its own sources, independent of newer records."""
    roots = {s['id']: s['root'] for s in arg['sources']}
    result = Counter()
    for item in arg['files']:
        try:
            path = member(check_root(Path(roots[item['source']])), item['path'])
            digest = _file_digest(path, file_stamp(path))
            result['unchanged' if digest == item['sha256'] else 'modified'] += 1
        except (KeyError, OSError, ValueError):
            result['unavailable'] += 1
    return {key: result[key] for key in ('unchanged', 'modified', 'unavailable')}


def virtual_root(index):
    return VirtualRoot(_roots(index['sources']), index['files'], index['treeHash'])


def inventory(root, empty, sidecars):
    counts, files = Counter(), []
    for rel, item in root.members.items():
        fmt = item['format']
        if item.get('sidecar'):
            if sidecars is not None:
                sidecars[rel] = fmt
        elif fmt in ('NIfTI', 'DICOM') and item.get('status') == 'active':
            files.append((rel, fmt))
            counts[fmt] += 1
            if empty is not None and item['stamp'][0] == '0':
                empty.add(rel)
    return files, counts, root.tree_hash
