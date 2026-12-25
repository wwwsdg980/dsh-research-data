"""Verify NIfTI masks in scanner coordinates and stream one bounded plane at a time."""
from __future__ import annotations

from functools import lru_cache
from pathlib import PurePosixPath

import numpy as np

from dicom_stack import ViewError, digest, signature
from ra_core import GRID_TOLERANCE_MM, _grid, member, open_volume, VolumeLimitError

# Two masks at most, 64 MiB each when packed. Never materialize a whole float volume.
MASK_LIMITS = (512 * 1024**2, 2 * 1024**3)
_CHANGED = "标注已变化，请重新整理后再预览。"


def _grid_mm(volume):
    _, scale, corners = _grid(volume)
    ras = volume.affine.copy()
    ras[:3] *= scale
    if not np.allclose(np.linalg.norm(volume.affine[:3, :3], axis=0), volume.spacing,
                       atol=1e-5, rtol=1e-5):
        raise ViewError("标注间距与空间变换不一致。")
    return ras, corners


def placement(stack, volume):
    """Return only exact in-plane permutations/flips and possible reversed slice order."""
    if stack.affine is None:
        raise ViewError(stack.issue)
    if volume.shape[2] != stack.shape[2]:
        raise ViewError("标注层数与序列不一致，请核对缺层或裁剪。")
    ras, corners = _grid_mm(volume)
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
        with open_volume(path, *MASK_LIMITS) as (volume, _, _):
            row.update(volume.metadata())
        placement(stack, volume)
        row.update(dicomImage=image, dicomKey=_identity(stack, rel, stamp, volume))
    except VolumeLimitError:
        row['dicomReason'] = "标注超过分层读取上限。"
    except ValueError as exc:
        row['dicomReason'] = str(exc)
    except Exception:
        row['dicomReason'] = "无法核实标注坐标。"


def _sparse_axes(stack, volume, ras, origins, xy):
    """Map acquired planes to their own integer z in a larger mask grid."""
    nx, ny, nz = stack.shape
    depth = volume.shape[2]
    if (not stack.frames[0][1].context[0] or nz < 3 or not nz < depth <= 16384
            or len(stack.unavailable) > nz - 2):
        raise ViewError("原序列缺层或间距异常，现有信息不足以核实层位。")
    inverse = np.linalg.inv(ras[:3, :3])
    basis = np.rint(xy[0] @ inverse.T)
    if (np.any(basis[:, 2]) or not np.all(np.abs(basis).sum(axis=1) == 1)
            or not np.all(np.abs(basis[:, :2]).sum(axis=0) == 1)):
        raise ViewError("标注方向或间距与当前序列不符。")
    swap = bool(basis[0, 1])
    if volume.shape[:2] != ((ny, nx) if swap else (nx, ny)):
        raise ViewError("标注尺寸与当前序列不符。")
    sx, sy = map(int, basis.sum(axis=1))
    z = np.rint((origins - ras[:3, 3]) @ inverse[2])
    if not np.isfinite(z).all() or z.min() < 0 or z.max() >= depth:
        raise ViewError("原层超出标注覆盖范围，暂不叠加。")
    z = z.astype(int)
    sz = 1 if z[-1] > z[0] else -1
    steps = np.diff(z) * sz
    # No clipping or fitting to the shortest stack. Require an actual gap,
    # adjacent planes and at least one shared boundary as independent evidence.
    if steps.min() != 1 or steps.max() < 2 or (z.min() != 0 and z.max() != depth - 1):
        raise ViewError("切片层位不唯一或缺少核对边界，暂不叠加。")
    intervals = [p.interval for _, p in stack.frames if p.interval]
    normal = np.cross(*xy[0])
    pitch = abs(ras[:3, 2] @ normal) / np.linalg.norm(normal)
    if (pitch <= 2 * GRID_TOLERANCE_MM or (intervals and
            not np.allclose(intervals, pitch, rtol=1e-5, atol=GRID_TOLERANCE_MM))):
        raise ViewError("标注层距与序列记录不符，暂不叠加。")
    return swap, (sx, sy, sz), z


def _original_planes(stack, volume):
    """Check all four measured corners of *every* received CT plane in RAS mm."""
    ras, _ = _grid_mm(volume)
    frames = [g for _, g in stack.frames]
    origins = np.array([g.position for g in frames]) * (-1, -1, 1)
    xy = np.array([g.orientation for g in frames]).reshape(-1, 2, 3) * (-1, -1, 1)
    xy *= np.array([g.spacing for g in frames])[:, :, None]
    nx, ny, nz = stack.shape
    if stack.affine is None:
        swap, signs, z = _sparse_axes(stack, volume, ras, origins, xy)
    else:
        swap, signs = placement(stack, volume)
        z = np.arange(nz) if signs[2] == 1 else np.arange(nz - 1, -1, -1)
    sx, sy, _ = signs
    for x, y in ((0, 0), (nx - 1, 0), (0, ny - 1), (nx - 1, ny - 1)):
        a, b = x if sx > 0 else nx - 1 - x, y if sy > 0 else ny - 1 - y
        if swap:
            a, b = b, a
        measured = origins + x * xy[:, 0] + y * xy[:, 1]
        predicted = ras[:3] @ [a, b, 0, 1] + z[:, None] * ras[:3, 2]
        errors = np.linalg.norm(measured - predicted, axis=1)
        if not np.isfinite(errors).all() or errors.max() > GRID_TOLERANCE_MM:
            raise ViewError("存在与标注物理坐标不符的切片，暂不叠加。")
    return (swap, signs), tuple(map(int, z))


def bind_partial(root, stack, row):
    """Grant only visible foreground on a verified, incomplete source series."""
    rel = row['path']
    try:
        stamp = signature(member(root, rel))
        with open_volume(member(root, rel), *MASK_LIMITS) as (volume, _, _):
            row.update(volume.metadata())
        transform, planes = _original_planes(stack, volume)
        key = digest('original-planes-v1', _identity(stack, rel, stamp, volume))
        layers, _, total = _stream(root, rel, stamp, key, transform, stack.unavailable, planes)
        if signature(member(root, rel)) != stamp:
            raise ViewError(_CHANGED)
        if not layers:
            raise ViewError("所有标注前景都在无法查看的切片上。" if total else "标注没有前景。")
        row.update(dicomKey=key, partialReview=dict(visible=len(layers), total=total))
    except VolumeLimitError:
        row['dicomReason'] = "标注超过分层读取上限。"
    except ViewError as exc:
        row['dicomReason'] = str(exc)
    except Exception:
        row['dicomReason'] = "无法核实标注坐标或前景。"


@lru_cache(maxsize=2)
def _stream(root, rel, stamp, key, transform, unavailable, planes=None, label_value=None):
    """Index all foreground layers once, retaining only bit-packed binary foreground."""
    swap, (sx, sy, sz) = transform
    with open_volume(member(root, rel), *MASK_LIMITS) as (volume, src, offset):
        nx, ny, depth = volume.shape
        src.seek(offset)
        slope, intercept = volume.header.get_slope_inter()
        plane = np.empty((ny, nx), dtype=volume.header.get_data_dtype())
        layers = {}
        # Keys are original mask indices. Values are ordinals in the received
        # stack. Missing indices have no corresponding viewer frame.
        received = {k: i for i, k in enumerate(planes)} if planes is not None else None
        counts = np.zeros(len(planes) if planes is not None else depth, dtype=np.int64)
        marked = 0
        for k in range(depth):
            if src.readinto(plane) != plane.nbytes:
                raise ValueError()
            data = plane
            if slope is not None and (slope != 1 or intercept != 0):
                data = plane.astype(np.float64) * slope + intercept
            if (data.min() < 0 or data.max() > 65535 or (data.dtype.kind == "f" and
                    (not np.isfinite(data).all() or np.any(data != np.floor(data))))):
                raise ValueError()
            mask = data != 0 if label_value is None else data == label_value
            n = np.count_nonzero(mask)
            if n:
                marked += 1
            z = received.get(k) if received is not None else (k if sz == 1 else depth - k - 1)
            if z is None:
                continue
            counts[z] = n
            if counts[z] and z not in unavailable:
                layers[z] = np.packbits((mask.T if swap else mask)[::sy, ::sx])
        src.read(1)  # Check gzip trailer for an exact-size volume.
    counts[list(unavailable)] = -1
    best = np.flatnonzero(counts == counts.max())
    return layers, int(best[len(best) // 2]), marked


def overlay(root, stack, image, rel, key, index, label_value=None):
    if not key or PurePosixPath(rel).parent != PurePosixPath(image).parent or rel == image:
        raise ViewError("标注不属于当前序列。")
    path = member(root, rel)
    stamp = signature(path)
    with open_volume(path, *MASK_LIMITS) as (volume, _, _):
        pass
    planes = None
    identity = _identity(stack, rel, stamp, volume)
    if key == identity:
        transform = placement(stack, volume)
    elif key == digest('original-planes-v1', identity):
        transform, planes = _original_planes(stack, volume)
    else:
        raise ViewError(_CHANGED)
    layers, best, marked = _stream(root, rel, stamp, key, transform, stack.unavailable, planes, label_value)
    if signature(member(root, rel)) != stamp:
        raise ViewError(_CHANGED)
    if index is None:
        index = best
    original = {'maskIndex': planes[index], 'maskDepth': volume.shape[2]} if planes is not None else {}
    if label_value is not None:
        original['markedTotal'] = marked
    if not layers:
        issue = "标注仅位于像素不完整的层。" if marked else "所选标注无前景。"
        if label_value is not None:
            issue = "所选标签的前景仅在缺失或像素不完整的层上。" if marked else "所选标签无前景，请重新盘点。"
        return index, None, [], issue, original
    if index not in layers:
        return index, None, sorted(layers), "", original
    width, height, _ = stack.shape
    mask = np.unpackbits(layers[index], count=width * height).reshape(height, width)
    rgba = np.zeros((height, width, 4), dtype=np.uint8)
    rgba[mask != 0] = [34, 197, 173, 255]
    return index, rgba, sorted(layers), "", original
