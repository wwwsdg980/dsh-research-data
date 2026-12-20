"""Recreate the 14 independent review inputs, excluding previous CSV outputs.

The MIT-licensed synthetic samples reuse 29 byte-identical demo volumes. The
remaining 111 files (including labels.csv) are in review-064.tar.xz. Check
the complete path/content digest against the original attachment before use.
"""
import hashlib
from pathlib import Path
import sys
import tarfile

HERE = Path(__file__).resolve().parent
DEMO = HERE.parents[1] / 'demo-data' / 'P001'
EXPECTED = '9aa0fe3e1dacfbdf19aff68dbc3b44c241a22c39adf5690b578ada2ff38cd592'


def materialize(root):
    root.mkdir()
    sources = {
        'T2.nii.gz': [
            '01/PT-001_T2.nii.gz', '02/P001/P001_preop_T2.nii.gz', '03/P001/preop/T2.nii.gz',
            '11/train/a01/preop/T2.nii.gz', '11/val/a01/postop/T2.nii.gz',
            '12/train/a01/visit1/T2.nii.gz', '12/val/a02/visit1/T2.nii.gz',
            '14/P001/P001_20250102_T2.nii.gz',
            *(f'10/{p}/T2.nii.gz' for p in ('P001', 'P002', 'P003')),
            *(f'08/{p}/{d}/CT.nii.gz' for p in ('P001', 'P002') for d in ('动脉期', '静脉期')),
            *(f'09/{p}/{d}/CT.nii.gz' for p in ('P001', 'P002') for d in 'ABC'),
        ],
        'T2_mask.nii.gz': [
            '01/PT-002_T2_mask.nii.gz', '02/P001/P001_postop_T2_mask.nii.gz',
            '03/P001/postop/T2_mask.nii.gz', '14/P001/P001_20241212_T2_mask.nii.gz',
            *(f'08/{p}/{d}/瘤体.nii.gz' for p in ('P001', 'P002') for d in ('动脉期', '静脉期')),
        ],
    }
    files = {p: (DEMO / src).read_bytes() for src, paths in sources.items() for p in paths}
    with tarfile.open(HERE / 'review-064.tar.xz', 'r:xz') as archive:
        for entry in archive:
            if not entry.isfile() or not (root / entry.name).resolve().is_relative_to(root):
                raise ValueError('Invalid review sample')
            files[entry.name] = archive.extractfile(entry).read()
    h = hashlib.sha256()
    for name, data in sorted(files.items()):
        h.update(name.encode() + b'\0' + hashlib.sha256(data).digest())
    if len(files) != 140 or h.hexdigest() != EXPECTED:
        raise ValueError('Independent review sample mismatch')
    for name, data in files.items():
        dest = root / name
        dest.parent.mkdir(exist_ok=True, parents=True)
        dest.write_bytes(data)


if __name__ == '__main__':
    materialize(Path(sys.argv[1]).resolve())
