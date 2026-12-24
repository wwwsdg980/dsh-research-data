"""Local classic single-frame DICOM indexing and bounded grayscale decoding."""
from __future__ import annotations

from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import re
import warnings

import numpy as np

from ra_core import GRID_TOLERANCE_MM, VirtualRoot, apple_double, ensure_unlinked, member, series_scope
from pathlib import PurePosixPath

HEADER = ["Modality", "SeriesInstanceUID", "SeriesNumber", "SeriesDescription",
          "Rows", "Columns", "NumberOfFrames", "SamplesPerPixel", "PhotometricInterpretation",
          "BitsAllocated", "BitsStored", "PixelRepresentation", "HighBit", "RescaleSlope", "RescaleIntercept",
          "ImageOrientationPatient", "ImagePositionPatient", "PixelSpacing",
          "FrameOfReferenceUID", "StudyInstanceUID", "StudyDate", "SliceThickness", "SpacingBetweenSlices"]
PIXELS = HEADER + ["PixelData", "WindowWidth", "WindowCenter", "VOILUTFunction"]
CHANGED = "序列文件已变化，请重新整理后再预览。"
# Private to one serial worker. Never send a slice manifest, UID or pixel cache to the session.
_STACKS = OrderedDict()


class ViewError(ValueError):
    """Viewer messages must not expose decoder errors, metadata or local paths."""


class CompanionFile(ValueError):
    """A renamed AppleDouble file, excluded from the DICOM inventory."""


def signature(path):
    try:
        st = ensure_unlinked(path)
        return st.st_size, st.st_mtime_ns, st.st_ino
    except OSError:
        raise ViewError(CHANGED) from None


def digest(*parts):
    return hashlib.sha256(repr(parts).encode('utf-8', 'surrogatepass')).hexdigest()


@dataclass(frozen=True)
class Plane:
    size: tuple
    orientation: tuple
    position: tuple
    spacing: tuple
    context: tuple
    study_date: str
    thickness: float
    interval: float
    stamp: tuple
    truncated: bool


def _geometry(ds, stamp, pixel_tag=None):
    if (int(ds.get("NumberOfFrames", 1)) != 1 or int(ds.SamplesPerPixel) != 1
            or ds.PhotometricInterpretation not in ("MONOCHROME1", "MONOCHROME2")
            or int(ds.BitsAllocated) not in (8, 16, 32)):
        raise ViewError("仅支持单帧灰度切片。")
    stored, high, signed = int(ds.BitsStored), int(ds.HighBit), int(ds.PixelRepresentation)
    if not (1 <= stored <= int(ds.BitsAllocated) and high == stored - 1 and signed in (0, 1)):
        raise ViewError("切片灰度位数或符号信息无效。")
    slope, offset = float(ds.get("RescaleSlope", 1)), float(ds.get("RescaleIntercept", 0))
    if not slope or not np.isfinite([slope, offset]).all():
        raise ViewError("灰度转换无效。")
    size = int(ds.Columns), int(ds.Rows)
    if min(size) < 1 or max(size) > 8192 or size[0] * size[1] > 2048**2 or stamp[0] > 64 * 1024**2:
        raise ViewError("单层过大，无法预览。")
    # stop_before_pixels leaves the stream at the pixel element. No pixels are
    # read. Native payload bytes have a lower bound, encapsulated data do not.
    truncated = pixel_tag is not None and pixel_tag >= stamp[0]
    syntax = ds.file_meta.TransferSyntaxUID
    if syntax.is_compressed:
        from pydicom.pixels import get_decoder
        try:
            available = get_decoder(syntax).is_available
        except NotImplementedError:
            available = False
        if not available:
            raise ViewError("本机缺少该传输语法的像素解码器。")
    if pixel_tag is not None and not syntax.is_compressed and not syntax.is_deflated:
        offset = pixel_tag + (8 if syntax.is_implicit_VR else 12)
        truncated = offset + size[0] * size[1] * (int(ds.BitsAllocated) // 8) > stamp[0]
    return Plane(size, tuple(map(float, ds.ImageOrientationPatient)),
                 tuple(map(float, ds.ImagePositionPatient)), tuple(map(float, ds.PixelSpacing))[::-1],
                 (str(ds.get('FrameOfReferenceUID', '')), str(ds.get('StudyInstanceUID', '')),
                  str(ds.Modality), str(ds.PhotometricInterpretation), int(ds.BitsAllocated), stored, signed),
                 str(ds.get('StudyDate') or ''),
                 float(ds.get('SliceThickness') or 0), abs(float(ds.get('SpacingBetweenSlices') or 0)),
                 stamp, truncated)


def header(path):
    import pydicom
    stamp = signature(path)
    if not stamp[0]:
        raise ViewError("文件为零字节。")
    with path.open("rb") as stream:
        # Share the buffered read with DICOM parsing. Do not open every
        # instance once to probe for AppleDouble and again to read its header.
        if apple_double(path.name, stamp[0], stream.read(26)):
            raise CompanionFile()
        stream.seek(0)
        ds = pydicom.dcmread(stream, stop_before_pixels=True,
                            specific_tags=HEADER + ["PatientID", "IssuerOfPatientID"])
        pixel_tag = stream.tell()
    uid = str(ds.get("SeriesInstanceUID", "") or "")
    mod = str(ds.get("Modality", "")).upper()
    if not uid or not pydicom.uid.UID(uid).is_valid:
        raise ViewError("缺少序列标识。")
    if mod not in {"CT", "MR", "PT", "US", "CR", "DX", "MG", "NM", "RTSTRUCT", "SEG"}:
        mod = ""
    number = str(ds.get("SeriesNumber", ""))
    description = str(ds.get("SeriesDescription", "") or "")
    try:
        geometry = _geometry(ds, stamp, pixel_tag)
    except ViewError as exc:
        geometry = str(exc)
    except Exception:
        geometry = "缺少可用的切片方位、位置、间距或灰度信息。"
    def value(name):
        text = str(ds.get(name, "") or "").strip()
        return text if text.isprintable() and len(text) <= 64 else ""
    study = value("StudyInstanceUID")
    identity = (value("PatientID"), value("IssuerOfPatientID"),
                study if study and pydicom.uid.UID(study).is_valid else "")
    return (uid, mod, number if re.fullmatch(r'-?[0-9]{1,12}', number) else "",
            ''.join(ch for ch in description[:96] if ch.isprintable()).strip(), identity, geometry)


@dataclass
class Stack:
    key: str
    uid: str
    frames: list
    shape: tuple
    spacing: tuple
    affine: np.ndarray | None
    issue: str
    unavailable: tuple


def make_stack(root, uid, frames):
    """Order by the signed position along the slice normal (DICOM PS3.3 C.7.6.2)."""
    if not frames or len(frames) > 16384:
        raise ViewError("序列切片数量超出预览范围。")
    if len({rel.rpartition('/')[0] for rel, _ in frames}) != 1:
        raise ViewError("同一序列分散在多个目录，请先复核归属。")
    for rel, plane in frames:
        if isinstance(plane, str):
            raise ViewError(plane)
        if series_scope(rel) and series_scope(rel).name != uid:
            raise ViewError("目录与序列标识冲突，不能预览。")
    image, first = frames[0]
    if any(g.size != first.size or g.context != first.context or g.study_date != first.study_date for _, g in frames):
        raise ViewError("尺寸、检查或参考坐标系不一致，不能作为一套序列。")
    orientation = np.asarray([g.orientation for _, g in frames])
    positions = np.asarray([g.position for _, g in frames])
    spacing = np.asarray([g.spacing for _, g in frames])
    if (orientation.shape[1] != 6 or positions.shape[1] != 3 or spacing.shape[1] != 2
            or not all(np.isfinite(a).all() for a in (orientation, positions, spacing))
            or np.min(spacing) <= 0):
        raise ViewError("切片位置、方向或间距无效。")
    xy = orientation[0].reshape(2, 3)
    if (not np.allclose(xy @ xy.T, np.eye(2), atol=1e-4, rtol=0)
            or not np.allclose(orientation, orientation[0], atol=1e-6, rtol=0)
            or not np.allclose(spacing, spacing[0], atol=1e-6, rtol=0)):
        raise ViewError("切片方向或像素间距不一致，请复核。")
    normal = np.cross(*xy)
    normal /= np.linalg.norm(normal)
    locations = positions @ normal
    order = np.argsort(locations)
    points = positions[order]
    gaps = np.diff(locations[order])
    if np.any(gaps < 1e-4):
        raise ViewError("序列内存在重复层位，不能确定切片顺序。")
    dz = float(np.median(gaps)) if len(gaps) else first.interval or first.thickness
    if not np.isfinite(dz) or dz <= 0:
        dz = 0.
    # NIfTI maps (column, row, slice) to RAS mm. DICOM provides LPS, with
    # PixelSpacing in row, column order. Keep the original displayed row direction.
    affine = np.eye(4)
    affine[:3, :2] = xy.T * spacing[0]
    affine[:3, 2] = (points[-1] - points[0]) / len(gaps) if len(gaps) else normal * dz
    affine[:3, 3] = points[0]
    expected = points[0] + np.arange(len(frames))[:, None] * affine[:3, 2]
    residual = np.linalg.norm(points - expected, axis=1)
    issue = ""
    # Regular positions alone cannot detect every other slice missing. Compare
    # centre spacings where declared, never confuse them with slice thickness.
    intervals = [g.interval for _, g in frames if g.interval]
    if (not dz or residual.max() > GRID_TOLERANCE_MM
            or (intervals and not np.allclose(intervals, dz, atol=GRID_TOLERANCE_MM, rtol=1e-5))):
        issue = "层间距不规则、可能缺层或层厚未知，仅预览现有切片。"
        affine = None
    else:
        affine[:2] *= -1
    ordered = [frames[int(i)] for i in order]
    unavailable = tuple(i for i, (_, plane) in enumerate(ordered) if plane.truncated)
    if len(unavailable) == len(frames):
        raise ViewError("所有切片的像素数据缺失或不完整，仅显示序列头。")
    key = digest(str(root), uid, image, ordered)
    stack = Stack(key, uid, ordered, (*first.size, len(frames)), (*first.spacing, dz), affine, issue, unavailable)
    _STACKS[(str(root), image, key)] = stack
    while len(_STACKS) > 12:
        _STACKS.popitem(last=False)
    return stack


def recover_stack(root, image, key):
    """An idle worker can be restarted. Rebuild just this folder and verify the scan digest."""
    target = member(root, image)
    cache_key = str(root), image, key
    if cache_key in _STACKS:
        _STACKS.move_to_end(cache_key)
        return _STACKS[cache_key]
    try:
        uid = header(target)[0]
        frames = []
        if isinstance(root, VirtualRoot):
            parent = PurePosixPath(image).parent
            siblings = sorted(p for p, item in root.members.items()
                              if item['format'] == 'DICOM' and PurePosixPath(p).parent == parent)
        else:
            siblings = [path.relative_to(root).as_posix() for path in sorted(target.parent.iterdir())
                        if path.suffix.lower() in ("", ".dcm", ".dicom", ".ima")]
        # A cold preview after the worker idles must not reopen hundreds of
        # slices serially on a removable drive. Preserve scan order and digest.
        def read(rel):
            try:
                info = header(member(root, rel))
                if info[0] == uid:
                    return rel, info[-1]
            except Exception:
                pass
            return None

        with ThreadPoolExecutor(max_workers=6) as pool:
            for start in range(0, len(siblings), 256):
                batch = siblings[start:start+256]
                results = pool.map(read, batch) if len(batch) >= 8 else map(read, batch)
                frames.extend(item for item in results if item is not None)
        if frames and frames[0][0] == image:
            stack = make_stack(root, uid, frames)
            if stack.key == key:
                return stack
    except Exception:
        pass
    raise ViewError(CHANGED)


def _first(value):
    return float(value[0] if hasattr(value, '__iter__') and not isinstance(value, str) else value)


def grayscale(ds):
    """First linear VOI window after rescaling, otherwise automatic slice contrast."""
    values = ds.pixel_array.astype(np.float64)
    if values.shape != (int(ds.Rows), int(ds.Columns)):
        raise ViewError("切片解码后的尺寸异常。")
    values *= float(ds.get("RescaleSlope", 1))
    values += float(ds.get("RescaleIntercept", 0))
    if not np.isfinite(values).all():
        raise ViewError("灰度转换无效。")
    mode = ds.get('VOILUTFunction', 'LINEAR')
    if ('WindowCenter' in ds and 'WindowWidth' in ds and mode in ('LINEAR', 'LINEAR_EXACT')
            and (width := _first(ds.WindowWidth)) >= 1):
        center = _first(ds.WindowCenter)
        if not np.isfinite([center, width]).all():
            raise ViewError("窗宽窗位无效。")
        if mode == 'LINEAR':
            center -= .5
            width -= 1
        gray = (values > center) if not width else (values - center) / width + .5
    else:
        low, high = np.percentile(values, [.5, 99.5])
        if low >= high:
            low, high = values.min(), values.max()
        gray = (values - low) / max(high - low, 1e-12)
    pixels = np.rint(np.clip(gray, 0, 1) * 255).astype(np.uint8)
    return 255 - pixels if ds.PhotometricInterpretation == "MONOCHROME1" else pixels


def read_slice(root, stack, index):
    import pydicom
    rel, plane = stack.frames[index]
    if plane.truncated:
        raise ViewError("此层像素不完整，请滚动到其他层。")
    path = member(root, rel)
    if signature(path) != plane.stamp:
        raise ViewError(CHANGED)
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            ds = pydicom.dcmread(path, specific_tags=PIXELS)
            if (str(ds.SeriesInstanceUID) != stack.uid or _geometry(ds, plane.stamp) != plane
                    or signature(member(root, rel)) != plane.stamp):
                raise ViewError(CHANGED)
            return grayscale(ds)
    except ViewError:
        raise
    except Exception:
        raise ViewError("此层像素无法解码，请检查文件是否完整及本机压缩格式支持。") from None
