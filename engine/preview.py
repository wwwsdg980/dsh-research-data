"""Native-index slice previews adapted from Research Agent imaging_viewer.py
(lines 235–269 and 390–461). Reopen sources, never resample or persist pixels.
"""
from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

from ra_core import (check_grid, check_root, crop_offset, describe, folder_series_identity,
                     labels_of, load_volume, member, series_variant)
from layout import Layout, series_case
from ra_core import series_scope
from dicom_stack import ViewError, recover_stack, read_slice
from dicom_overlay import overlay as dicom_overlay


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


def _dicom_preview(root, image, mask, index, stack_key, dicom_key):
    stack = recover_stack(root, image, stack_key)
    depth = stack.shape[2]
    if index is not None and (type(index) is not int or not 0 <= index < depth):
        raise ValueError("切片序号超出范围。")
    layer, marks, issue = None, [], ""
    if mask:
        try:
            index, layer, marks, issue = dicom_overlay(root, stack, image, mask, dicom_key, index)
        except ViewError:
            raise
        except Exception:
            issue = "标注像素不完整或含无效标签，仅显示原图。"
    if index is None:
        index = min((i for i, (_, plane) in enumerate(stack.frames) if not plane.truncated),
                    key=lambda i: abs(i - depth // 2))
    return {"png": _png(read_slice(root, stack, index)), "index": index, "depth": depth,
            "foreground": layer is not None, "overlay": _png(layer) if layer is not None else "",
            "markedIndices": marks, "overlayIssue": issue, "unavailableIndices": stack.unavailable}


def preview(root: Path, image: str, mask: str = "", index: int | None = None, review_offset=None,
            layout=None, stack_key="", dicom_key=""):
    """Index is the zero-based native third voxel axis, not anatomical orientation."""
    root = check_root(root)
    if stack_key:
        if review_offset is not None:
            raise ValueError("DICOM 预览不允许手动偏移。")
        return _dicom_preview(root, image, mask, index, stack_key, dicom_key)
    base = member(root, image)
    rules = Layout(layout) if layout is not None else None
    (case, mod, is_mask, _), image_id = rules.describe(image) if rules else (describe(image), '')
    scope = series_scope(image)
    if scope:
        case = series_case(scope, rules)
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
        (mc, mm, flag, _), mask_id = rules.describe(mask) if rules else (describe(mask), '')
        if series_scope(mask):
            mc = series_case(series_scope(mask), rules)
        same_group = case != "未分组" and case == mc and image_id == mask_id
        if not (rules and rules.case):
            a, b = folder_series_identity(image), folder_series_identity(mask)
            if a or b:
                same_group = a == b
        if (not flag or not same_group or series_scope(mask) != scope or (mod and mm and mod != mm)
                or series_variant(image) != series_variant(mask) or other == base):
            raise ValueError("底图与标注不属于同一候选分组或模态。")
        before = _signature(other)
        mvol, labels = load_volume(other)
        x, y, z = 0, 0, 0
        if review_offset is None:
            check_grid(vol, mvol)
        else:
            verified = crop_offset(vol, mvol)
            if verified is None or verified != review_offset:
                raise ValueError("无法验证标注的裁剪位置，请重新扫描。")
            x, y, z = verified
        if not labels_of(labels):
            raise ValueError("标注无前景，无法叠加。")
        if index is None:
            counts = np.count_nonzero(labels, axis=(0, 1))
            best = np.flatnonzero(counts == counts.max())
            index = int(best[len(best) // 2]) + z
        # Only materialize a single plane. Never create a restored label volume.
        rgba = np.zeros((vol.shape[1], vol.shape[0], 4), dtype=np.uint8)
        if z <= index < z + mvol.shape[2]:
            foreground = labels[:, :, index - z].T > 0
            patch = rgba[y:y + mvol.shape[1], x:x + mvol.shape[0]]
            patch[foreground] = [224, 149, 38, 255] if review_offset is not None else [34, 197, 173, 255]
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
