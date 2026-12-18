"""Bounded, ordered scheduling around the existing single-case reviewer."""
from collections import deque
from concurrent.futures import ThreadPoolExecutor
import gzip
import math
import os

import nibabel as nib

from ra_core import member


# Reserve space for the raw array, float64 scaling and mask validation scratch.
# Each case releases its pixel array before loading its next volume.
_PIXEL_BUDGET = 384 * 1024**2
_BYTES_PER_VOXEL = 32
_MIN_CASES = 12
_MAX_WORKERS = 3


def _peak_cost(root, entries):
    """Scheduling hint only. Unknown, large and mixed groups run alone.

    Read bounded headers, never infer expanded size from compressed file sizes.
    The reviewer still opens and validates every payload using the normal limits.
    """
    if any(fmt != 'NIfTI' for _, fmt in entries):
        return None
    peak = 0
    for rel, _ in entries:
        try:
            path = member(root, rel)
            opener = gzip.open if rel.lower().endswith('.gz') else open
            with opener(path, 'rb') as src:
                prefix = src.read(4)
                length = next((int.from_bytes(prefix, order) for order in ('little', 'big')
                               if int.from_bytes(prefix, order) in (348, 540)), None)
                if length is None:
                    return None
                cls = nib.Nifti1Header if length == 348 else nib.Nifti2Header
                header = cls(prefix + src.read(length - 4), check=False)
            shape = tuple(map(int, header.get_data_shape()))
            if len(shape) != 3 or min(shape) <= 0:
                return None
            peak = max(peak, math.prod(shape) * _BYTES_PER_VOXEL)
            if peak > _PIXEL_BUDGET // 2:
                return None
        except Exception:
            # A scheduling failure must not bypass the reviewer's own error
            # handling, even when a codec raises an unexpected exception.
            return None
    return peak


def review_cases(root, ids, groups, required, mask_for, choices, used, extra,
                 review, new_case, issue, progress=None):
    """Review at most three groups concurrently, committing results in ID order."""
    order = sorted(ids, key=lambda cid: (cid.casefold(), cid))
    workers = min(_MAX_WORKERS, os.cpu_count() or 1)
    threaded = workers > 1 and len(groups) >= _MIN_CASES
    pool = ThreadPoolExecutor(max_workers=workers) if threaded else None
    pending = deque()
    cost = 0
    rows = {}

    def report():
        if progress is not None:
            progress(len(rows), len(order))

    def run(cid):
        selected = set()
        item = review(root, cid, groups[cid], required, mask_for, choices, selected, extra)
        return item, selected

    def collect():
        nonlocal cost
        cid, weight, future = pending.popleft()
        rows[cid], selected = future.result()
        report()
        used.update(selected)
        cost -= weight

    try:
        report()
        for cid in order:
            if cid not in groups:
                item = new_case(cid, True)
                issue(item, 'absent_case', '应收名单中有此编号，目录内未找到对应影像或标注。')
                rows[cid] = item
                report()
                continue
            weight = _peak_cost(root, groups[cid]) if pool else None
            if weight is None:
                while pending:
                    collect()
                rows[cid], selected = run(cid)
                report()
                used.update(selected)
                continue
            while pending and (len(pending) >= workers or cost + weight > _PIXEL_BUDGET):
                collect()
            pending.append((cid, weight, pool.submit(run, cid)))
            cost += weight
        while pending:
            collect()
    finally:
        if pool:
            pool.shutdown(wait=True, cancel_futures=True)
    return [rows[cid] for cid in order]
