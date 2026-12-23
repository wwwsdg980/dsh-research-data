"""Read a trusted local DSH experiment snapshot without importing the plugin.

The returned records contain sensitive data. The command line prints totals
only. File hashes detect changed inputs, not the authenticity of the JSON.
"""
from hashlib import sha256
import json
from pathlib import Path
import sys


def checked_files(manifest):
    roots = {source['id']: Path(source['root']) for source in manifest['sources']}
    files = {}
    for item in manifest['files']:
        path = Path(item['absolutePath'])
        root = roots[item['source']]
        if (not root.is_absolute() or not path.is_absolute() or path.anchor.startswith('\\\\')
                or '..' in path.parts or path != root / item['path']
                or not path.is_relative_to(root) or path.resolve(strict=True) != path
                or not path.is_file() or item['id'] in files):
            raise ValueError('Unresolved or duplicate local reference')
        if path.stat().st_size != item['bytes']:
            raise ValueError('File size changed')
        digest = sha256()
        with path.open('rb') as stream:
            for chunk in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(chunk)
        if digest.hexdigest() != item['sha256']:
            raise ValueError('File content changed')
        files[item['id']] = path
    return files


def read_snapshot(source):
    """Return aggregate counts and one record per selected image or series."""
    m = json.loads(Path(source).read_text(encoding='utf-8-sig'))
    if m['schema'] != 'dsh-research-data/experiment-manifest/v1':
        raise ValueError('Unsupported schema')
    cases = m['cases']
    if len(cases) != m['caseCount'] or len({case['caseId'] for case in cases}) != len(cases):
        raise ValueError('Inconsistent case list')
    files = checked_files(m)
    records = []
    unresolved = skipped = 0
    for case in cases:
        for image in case['images']:
            if image['selected'] is not True:
                skipped += 1
                continue
            # For DICOM, preserve the stack's physical order from the plugin.
            stack = [files[key] for key in image['files']]
            if not stack or len(set(stack)) != len(stack):
                raise ValueError('Missing or duplicate input')
            masks = [mask for mask in image['masks'] if mask['selected'] is True]
            if len(masks) > 1:
                raise ValueError('Multiple selected annotations')
            if image['masks'] and not masks:
                unresolved += 1
            records.append(dict(case=case, image=image, stack=stack,
                                mask=files[masks[0]['file']] if masks else None))
    counts = dict(cases=len(cases), files_checked=len(files), selected_images=len(records),
                  paired_images=sum(r['mask'] is not None for r in records),
                  unselected_images=skipped, pending_roi=unresolved,
                  reviewed_cases=sum(bool(c.get('reviewedAt')) for c in cases))
    return counts, records


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit('Usage: python examples/read_snapshot.py manifest.json')
    try:
        summary, _ = read_snapshot(sys.argv[1])
    except (OSError, RuntimeError, TypeError, KeyError, ValueError):
        sys.exit('Snapshot or files could not be verified. Check the original JSON and sources in DSH.')
    print(json.dumps(summary))
