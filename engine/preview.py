"""Native-index slice previews adapted from Research Agent imaging_viewer.py
(lines 235–269 and 390–461). Reopen sources, never resample or persist pixels.
"""
from __future__ import annotations

import base64
from io import BytesIO
from pathlib import Path

import numpy as np
from PIL import Image

from ra_core import (check_grid, check_root, crop_offset, describe, labels_of, load_volume,
                     member, series_scope)
from layout import Layout, series_case
from preflight import binary_fingerprint, candidate_name, label_intent
from scan import checked_review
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
    return _nifti_preview(root, image, mask, index, review_offset, layout)


def review_preview(root, arg):
    """Inspect a single pending pair. Do not apply a choice or decode the other candidates."""
    image, mask = arg.get('image'), arg.get('mask')
    if (not isinstance(image, str) or not image or not isinstance(mask, str) or not mask
            or arg.get('reviewOffset') is not None or arg.get('reviewCrop') or arg.get('stackKey')
            or arg.get('dicomKey') or 'choices' in arg):
        raise ValueError("仅可预览指定的 NIfTI 候选影像和标注，不支持裁剪偏移。")
    with checked_review(root, arg, {mask: image}) as extra:
        return _nifti_preview(root, image, mask, arg.get('index'), None, arg.get('layout'),
                              extra=extra, candidate=True)


def _nifti_preview(root, image, mask, index, review_offset, layout, *, extra=(), candidate=False):
    base = member(root, image)
    rules = Layout(layout) if layout is not None else None
    (case, mod, is_mask, _), image_id = rules.describe(image, extra) if rules else (describe(image, extra), '')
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
    overlay, issue = "", ""
    if mask:
        other = member(root, mask)
        (mc, mm, flag, _), mask_id = rules.describe(mask, extra) if rules else (describe(mask, extra), '')
        if series_scope(mask):
            mc = series_case(series_scope(mask), rules)
        pairing = rules or Layout({})
        group = pairing.pair_scope(image, case)
        if (not flag or group is None or group != pairing.pair_scope(mask, mc)
                or image_id != mask_id or (mod and mm and mod != mm) or other == base):
            raise ValueError("底图与标注不属于同一候选分组或模态。")
        image_role = dict(path=image, modality=mod, roleConfirmed=pairing.role(image) == 'image')
        candidate_name(image_role)
        if label_intent(vol) or image_role.get('maskCandidate') or image_role.get('roleUnknown'):
            raise ValueError("底图用途尚未确认，不能作为配对影像叠加。")
        if not np.any(data):
            raise ValueError("底图像素全零，不能作为配对影像叠加。")
        before = _signature(other)
        mvol, labels = load_volume(other)
        if not image_role['roleConfirmed'] and (fingerprint := binary_fingerprint(data)) and fingerprint == binary_fingerprint(labels):
            raise ValueError("底图和标注的二值前景完全相同，请核实文件用途。")
        overlay, index, issue = _mask_slice(vol, mvol, labels, index, review_offset, candidate)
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
    result = {"png": png, "overlay": overlay, "index": index, "depth": depth}
    if issue:
        result["overlayIssue"] = issue
    return result


def _mask_slice(vol, mvol, labels, index, review_offset, candidate):
    x, y, z = 0, 0, 0
    if review_offset is None:
        try:
            check_grid(vol, mvol)
        except ValueError:
            if not candidate:
                raise
            reason = "尺寸不同" if vol.shape != mvol.shape else "空间坐标未通过一致性检查"
            return "", index, f"标注与底图{reason}，仅显示底图。"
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
    return _png(rgba), index, ""
