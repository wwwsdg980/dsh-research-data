"""Verify NIfTI masks in scanner coordinates and stream one bounded plane at a time."""
from __future__ import annotations

from functools import lru_cache
from pathlib import PurePosixPath

import numpy as np

from dicom_stack import ViewError, digest, signature
from ra_core import GRID_TOLERANCE_MM, _grid, member, open_volume, VolumeLimitError

# Two masks at most, 64 MiB each when packed. Never materialize a whole float volume.
_MASK_LIMITS = (512 * 1024**2, 2 * 1024**3)
_CHANGED = "标注已变化，请重新整理后再预览。"


def placement(stack, volume):
    """Return only exact in-plane permutations/flips and possible reversed slice order."""
    if stack.affine is None:
        raise ViewError(stack.issue)
    if volume.shape[2] != stack.shape[2]:
        raise ViewError("标注层数与序列不一致，请核对缺层或裁剪。")
    _, scale, corners = _grid(volume)
    ras = volume.affine.copy()
    ras[:3] *= scale
    if not np.allclose(np.linalg.norm(volume.affine[:3, :3], axis=0), volume.spacing,
                       atol=1e-5, rtol=1e-5):
        raise ViewError("标注间距与空间变换不一致。")
    # mask index -> DICOM (column,row,slice). No resampling, inferred offsets or clipping.
    discrete = np.rint(np.linalg.solve(stack.affine, ras))
    axes = discrete[:3, :3]
    if (not np.all(np.abs(axes).sum(axis=0) == 1) or not np.all(np.abs(axes).sum(axis=1) == 1)
            or abs(axes[2, 2]) != 1):
        raise ViewError("标注方向或间距与当前序列不符。")
    permutation = np.argmax(np.abs(axes), axis=1)
    signs = axes.sum(axis=1).astype(int)
    if (tuple(volume.shape[i] for i in permutation) != stack.shape
            or not np.array_equal(discrete[:3, 3], np.where(signs < 0, np.array(stack.shape) - 1, 0))):
        raise ViewError("标注尺寸或物理原点与当前序列不一致。")
    delta = np.linalg.norm(((stack.affine @ discrete - ras) @ corners)[:3], axis=0)
    if not np.isfinite(delta).all() or delta.max() > GRID_TOLERANCE_MM:
        raise ViewError("标注与序列的空间网格不一致。")
    return bool(permutation[0]), tuple(map(int, signs))


def _identity(stack, rel, stamp, volume):
    return digest(stack.key, rel, stamp, volume.header.binaryblock)


def bind_mask(root, stack, image, row):
    rel = row['path']
    try:
        path = member(root, rel)
        stamp = signature(path)
        with open_volume(path, *_MASK_LIMITS) as (volume, _, _):
            row.update(volume.metadata())
        placement(stack, volume)
        row.update(dicomImage=image, dicomKey=_identity(stack, rel, stamp, volume))
    except VolumeLimitError:
        row['dicomReason'] = "标注超过分层读取上限。"
    except ValueError as exc:
        row['dicomReason'] = str(exc)
    except Exception:
        row['dicomReason'] = "无法核实标注坐标。"


@lru_cache(maxsize=2)
def _stream(root, rel, stamp, key, transform, unavailable):
    """Index all foreground layers once, retaining only bit-packed binary foreground."""
    swap, (sx, sy, sz) = transform
    with open_volume(member(root, rel), *_MASK_LIMITS) as (volume, src, offset):
        nx, ny, depth = volume.shape
        src.seek(offset)
        slope, intercept = volume.header.get_slope_inter()
        plane = np.empty((ny, nx), dtype=volume.header.get_data_dtype())
        layers = {}
        counts = np.zeros(depth, dtype=np.int64)
        for k in range(depth):
            if src.readinto(plane) != plane.nbytes:
                raise ValueError()
            data = plane
            if slope is not None and (slope != 1 or intercept != 0):
                data = plane.astype(np.float64) * slope + intercept
            if (data.min() < 0 or data.max() > 65535 or (data.dtype.kind == "f" and
                    (not np.isfinite(data).all() or np.any(data != np.floor(data))))):
                raise ValueError()
            mask = data != 0
            z = k if sz == 1 else depth - k - 1
            counts[z] = np.count_nonzero(mask)
            if counts[z] and z not in unavailable:
                layers[z] = np.packbits((mask.T if swap else mask)[::sy, ::sx])
        src.read(1)  # Check gzip trailer for an exact-size volume.
    any_labels = counts.any()
    counts[list(unavailable)] = -1
    best = np.flatnonzero(counts == counts.max())
    return layers, int(best[len(best) // 2]), any_labels


def overlay(root, stack, image, rel, key, index):
    if not key or PurePosixPath(rel).parent != PurePosixPath(image).parent or rel == image:
        raise ViewError("标注不属于当前序列。")
    path = member(root, rel)
    stamp = signature(path)
    with open_volume(path, *_MASK_LIMITS) as (volume, _, _):
        pass
    if _identity(stack, rel, stamp, volume) != key:
        raise ViewError(_CHANGED)
    transform = placement(stack, volume)
    layers, best, any_labels = _stream(root, rel, stamp, key, transform, stack.unavailable)
    if signature(member(root, rel)) != stamp:
        raise ViewError(_CHANGED)
    if index is None:
        index = best
    if not layers:
        issue = "标注仅位于像素不完整的层。" if any_labels else "所选标注无前景。"
        return index, None, [], issue
    if index not in layers:
        return index, None, sorted(layers), ""
    width, height, _ = stack.shape
    mask = np.unpackbits(layers[index], count=width * height).reshape(height, width)
    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    rgba[mask != 0] = [34, 197, 173, 255]
    return index, rgba, sorted(layers), ""
