"""Native-index slice previews adapted from Research Agent imaging_viewer.py
(lines 235–269 and 390–461). Reopen sources, never resample or persist pixels.
"""
from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

from ra_core import check_grid, check_root, describe, labels_of, load_volume, member


def _png(array):
    buf = BytesIO()
    Image.fromarray(array).save(buf, "PNG")
    return base64.b64encode(buf.getvalue()).decode("ascii")


def _signature(path):
    try:
        info = path.stat(follow_symlinks=False)
        return info.st_size, info.st_mtime_ns, info.st_ino
    except OSError:
        raise ValueError("文件已变化，请重新扫描。") from None


def preview(root: Path, image: str, mask: str = "", index: int | None = None):
    """Index is the zero-based native third voxel axis, not anatomical orientation."""
    root = check_root(root)
    base = member(root, image)
    case, mod, is_mask, _ = describe(image)
    if is_mask:
        raise ValueError("底图应为影像，不能使用标注。")
    signature = _signature(base)
    vol, data = load_volume(base)
    if vol.shape[0] * vol.shape[1] > 2048**2 or max(vol.shape[:2]) > 8192:
        raise ValueError("单层过大，无法预览。")
    depth = vol.shape[2]
    if index is not None and (type(index) is not int or not 0 <= index < depth):
        raise ValueError("切片序号超出范围。")
    overlay = ""
    if mask:
        other = member(root, mask)
        mc, mm, flag, _ = describe(mask)
        if not flag or case == "未分组" or case != mc or (mod and mm and mod != mm) or other == base:
            raise ValueError("底图与标注不属于同一候选分组或模态。")
        before = _signature(other)
        mvol, labels = load_volume(other)
        check_grid(vol, mvol)
        if not labels_of(labels):
            raise ValueError("标注无前景，无法叠加。")
        if index is None:
            counts = np.count_nonzero(labels, axis=(0, 1))
            best = np.flatnonzero(counts == counts.max())
            index = int(best[len(best) // 2])
        foreground = labels[:, :, index].T > 0
        rgba = np.zeros((*foreground.shape, 4), dtype=np.uint8)
        rgba[foreground] = [34, 197, 173, 255]
        overlay = _png(rgba)
        if _signature(member(root, mask)) != before:
            raise ValueError("标注已变化，请重新扫描。")
    if index is None:
        index = depth // 2
    plane = np.asarray(data[:, :, index].T, dtype=np.float64)
    low, high = plane.min(), plane.max()
    gray = np.rint(np.clip((plane - low) / max(high - low, 1e-12), 0, 1) * 255)
    png = _png(gray.astype(np.uint8))
    if _signature(member(root, image)) != signature:
        raise ValueError("影像已变化，请重新扫描。")
    return {"png": png, "overlay": overlay, "index": index, "depth": depth}
