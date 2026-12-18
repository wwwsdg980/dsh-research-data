"""Deterministic concurrency checks using only synthetic NIfTIs, no timing thresholds."""
import gzip
from pathlib import Path
import sys
from threading import Barrier, Lock, current_thread

import nibabel as nib
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import review_pool as pool
from scan import _issue, _new_case, _review, scan


def volume(shape=(8, 6, 4), *, label=False, shift=0, version=1):
    pixels = np.zeros(shape, dtype=np.int16)
    pixels[0, 0, 1] = 2 if label else 47
    affine = np.eye(4)
    affine[0, 3] = shift
    image = (nib.Nifti1Image if version == 1 else nib.Nifti2Image)(pixels, affine)
    image.header.set_xyzt_units('mm')
    return image.to_bytes()


def run(root, groups, review, used, choices=None, extra_ids=()):
    return pool.review_cases(root, set(groups).union(extra_ids), groups, ['T2'], 'T2',
                             choices or {}, used, {'T2'}, review, _new_case, _issue)


def test_serial_and_threaded_reports_match_including_failed_qc_and_manual_choices(tmp_path, monkeypatch):
    monkeypatch.setattr(pool.os, 'cpu_count', lambda: 3)
    groups = {}
    for i in reversed(range(14)):
        cid = f'P{i:03d}'
        (tmp_path / cid).mkdir()
        entries = [(cid + '/T2.nii.gz', 'NIfTI'), (cid + '/T2_mask.nii', 'NIfTI')]
        (tmp_path / entries[0][0]).write_bytes(gzip.compress(volume(version=1+i%2)))
        (tmp_path / entries[1][0]).write_bytes(volume(label=True, shift=12 if i == 3 else 0))
        groups[cid] = entries
    (tmp_path / 'P007/T2.nii.gz').write_bytes(b'broken')
    choices = {f'P{i:03d}/T2_mask.nii': f'P{i:03d}/T2.nii.gz' for i in (1, 3, 8)}
    before = {p: p.read_bytes() for p in tmp_path.rglob('*') if p.is_file()}
    used = set()
    parallel = run(tmp_path, groups, _review, used, choices, ['P999'])
    assert used == set(choices)
    assert [c['id'] for c in parallel] == sorted(groups) + ['P999']
    assert parallel[-1]['absent']
    assert parallel[3]['masks'][0]['state'] == 'grid'
    assert 'invalid_image' in {i['code'] for i in parallel[7]['issues']}
    assert parallel == scan(tmp_path, ['T2'], 'T2', ['P999'], choices)['cases']
    with pytest.raises(ValueError, match='人工对应'):
        scan(tmp_path, ['T2'], 'T2', choices={'P000/T2_mask.nii': 'P001/T2.nii.gz'})
    monkeypatch.setattr(pool, '_MAX_WORKERS', 1)
    serial_used = set()
    assert run(tmp_path, groups, _review, serial_used, choices, ['P999']) == parallel
    assert serial_used == used
    assert before == {p: p.read_bytes() for p in tmp_path.rglob('*') if p.is_file()}


def test_bounded_parallelism_and_exclusive_cases(tmp_path, monkeypatch):
    monkeypatch.setattr(pool.os, 'cpu_count', lambda: 8)
    payload = volume()
    (tmp_path / 'normal.nii').write_bytes(payload)
    header = nib.Nifti2Header()
    header.set_data_shape((512, 512, 128))
    (tmp_path / 'large.nii.gz').write_bytes(gzip.compress(header.binaryblock))
    (tmp_path / 'corrupt.nii.gz').write_bytes(b'not a gzip stream')
    normal = [('normal.nii', 'NIfTI')]
    groups = {f'P{i:03d}': normal for i in range(14)}
    groups['P005'] = normal + [('large.nii.gz', 'NIfTI')]
    groups['P008'] = [('corrupt.nii.gz', 'NIfTI')]
    groups['P011'] = normal + [('anything.dcm', 'DICOM')]
    assert pool._peak_cost(tmp_path, normal) == 8 * 6 * 4 * pool._BYTES_PER_VOXEL
    for cid in ['P005', 'P008', 'P011']:
        assert pool._peak_cost(tmp_path, groups[cid]) is None
    # A barrier proves two live workers can enter before either returns.
    monkeypatch.setattr(pool, '_PIXEL_BUDGET', 2 * pool._peak_cost(tmp_path, normal))
    barrier = Barrier(2, timeout=5)
    lock, active, main = Lock(), set(), current_thread()

    def review(root, cid, entries, required, target, choices, used, extra):
        exclusive = cid in ('P005', 'P008', 'P011')
        assert (current_thread() == main) == exclusive
        with lock:
            if exclusive:
                assert not active
            else:
                assert len(active) < 2
            active.add(cid)
        if cid in ('P000', 'P001'):
            barrier.wait()
        assert not used
        used.add(cid)
        with lock:
            active.remove(cid)
        return cid

    claimed = set()
    assert run(tmp_path, groups, review, claimed) == sorted(groups)
    assert claimed == set(groups)


def test_failure_stops_submission_and_joins_in_flight_workers(tmp_path, monkeypatch):
    monkeypatch.setattr(pool.os, 'cpu_count', lambda: 8)
    (tmp_path / 'small.nii').write_bytes(volume())
    groups = {f'P{i:03d}': [('small.nii', 'NIfTI')] for i in range(20)}
    threads, started = [], []

    def fail(root, cid, *args):
        threads.append(current_thread())
        started.append(cid)
        raise ValueError(cid)

    with pytest.raises(ValueError, match='P000'):
        run(tmp_path, groups, fail, set())
    assert set(started).issubset({'P000', 'P001', 'P002'})
    assert all(not thread.is_alive() for thread in threads)
