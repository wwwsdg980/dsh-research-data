"""Local, read-only adaptations of Research Agent imaging_structure.py
(lines 20–28, 93–148) and imaging_viewer.py (85–105, 294–324, 390–411).
Folder and filename matches are candidates only. No project services required.
"""
from __future__ import annotations

import gzip
import math
import os
import re
import stat
from contextlib import contextmanager
from dataclasses import dataclass
from itertools import product
from pathlib import Path, PurePosixPath, PureWindowsPath

import nibabel as nib
import numpy as np

GRID_TOLERANCE_MM = 0.01
MAX_VOXELS = 64 * 1024**2
MAX_DATA_BYTES = 256 * 1024**2
MASK_TOKENS = {"mask", "masks", "seg", "segmentation", "segmentations", "label",
               "labels", "roi", "rois", "dseg", "labelstr", "annotation", "annotations",
               "勾画", "标注", "分割", "掩膜"}
CANDIDATE_WORDS = {"瘤体", "病灶", "肿瘤", "瘤周", "tumor", "tumour", "lesion",
                   "contour", "轮廓", "靶区"}
COLLECTION = MASK_TOKENS | {"image", "images", "img", "imgs", "imagestr", "imagests",
                            "scans", "dicom", "nifti", "影像", "图像", "原图"}
MODALITIES = {"T1", "T1C", "T1CE", "T2", "T2F", "FLAIR", "DWI", "ADC", "CT",
              "PET", "SWI", "PD", "T2STAR", "MRA", "DCE", "MR", "MRI"}
ALIASES = {"T1W": "T1", "T2W": "T2", "T1WCE": "T1CE"}
PHASES = {word: phase for phase, terms in {
    "arterial": ("动脉", "动脉期", "arterial"),
    "venous": ("静脉", "静脉期", "venous"),
    "portal": ("门脉", "门脉期", "门静脉期", "portal"),
    "plain": ("平扫", "平扫期", "plain", "noncontrast"),
    "delayed": ("延迟", "延迟期", "delayed"),
}.items() for word in terms}
_CASE = r"(?:(?:case|subject|patient|sub)[-_]?[a-z0-9]+|(?:[a-z]{1,12}[-_.]?)?\d+)"
CASE_PATTERN = re.compile(rf"^{_CASE}$", re.I)
CASE_PREFIX = re.compile(rf"^({_CASE})(?=[-_. ]|$)", re.I)
_ID_IN_FILENAME = re.compile(rf"(?:^|[-_. ])({_CASE})(?=[-_. ]|$)", re.I)
CENTER_PATTERN = re.compile(r"^(?:(?:center|centre|site|hospital|institution)[-_ ]?.*|(?:中心|医院|院区).*)$", re.I)
_CN_DATE = r"((?:19|20)\d{2})年(0?[1-9]|1[0-2])月(0?[1-9]|[12]\d|3[01])日"
_VISIT = (r"(?:(?:session|ses|visit|tp|timepoint)[-_]?[a-z0-9]+|术前|术后|"
          rf"(?:pre|post)[-_]?op(?:erative)?|{_CN_DATE}|" r"(?:19|20)\d{2}[-_.]?(?:0[1-9]|1[0-2])[-_.]?(?:0[1-9]|[12]\d|3[01]))")
TIMEPOINT = re.compile(rf"^{_VISIT}$", re.I)
_VISIT_IN_FILENAME = re.compile(rf"(?:^|[-_. ])({_VISIT})(?=[-_. ]|$)", re.I)
NIFTI_SUFFIX = (".nii", ".nii.gz")
UID_FOLDER = re.compile(r"[012](?:\.[0-9]+){3,}")


def series_scope(rel):
    """A UID-shaped leaf is a folder boundary, not evidence of patient identity."""
    parent = PurePosixPath(rel.replace("\\", "/")).parent
    if len(parent.name) <= 64 and UID_FOLDER.fullmatch(parent.name):
        return parent
    return None


def ensure_unlinked(p: Path):
    return check_unlinked_stat(p.lstat())


def check_unlinked_stat(info):
    if stat.S_ISLNK(info.st_mode) or (getattr(info, "st_file_attributes", 0) &
                                       stat.FILE_ATTRIBUTE_REPARSE_POINT):
        raise ValueError("不允许符号链接、目录联接或重解析点。")
    return info


def apple_double(name, length, data):
    """Check directory bounds as well as the magic for renamed companions."""
    if data[:4] != b"\x00\x05\x16\x07":
        return False
    return (name.startswith("._") or
            (len(data) >= 26 and int.from_bytes(data[4:8], 'big') in (65536, 131072)
             and 0 < int.from_bytes(data[24:26], 'big') <= (length - 26) // 12))


def file_stamp(path):
    info = ensure_unlinked(path)
    # Decimal strings avoid rounding nanoseconds and large inodes in JavaScript.
    return [str(info.st_size), str(info.st_mtime_ns), str(info.st_ino)]


class VirtualRoot:
    """One logical namespace over previously authorized, non-overlapping roots."""
    def __init__(self, sources, files, tree_hash):
        self.sources = sources
        self.tree_hash = tree_hash
        self.members = {}
        for item in files:
            if item.get('status') not in ('active', 'result') or item['format'] == 'table':
                continue
            key = item['logical']
            if key in self.members or item['source'] not in sources:
                raise ValueError('逻辑索引存在重复引用或未知来源。')
            self.members[key] = item

    def __str__(self):
        return str(next(iter(self.sources.values())))

    def resolve_member(self, rel):
        item = self.members.get(rel)
        if not item:
            raise ValueError('文件不在当前数据集索引内。')
        file = member(self.sources[item['source']], item['path'])
        if file_stamp(file) != item['stamp']:
            raise ValueError('数据集文件已变化，请先比较更新。')
        return file


def check_root(root: Path) -> Path:
    if isinstance(root, VirtualRoot):
        return root
    try:
        path = Path(root)
        if ".." in path.parts:
            raise ValueError("根目录不接受上级路径。")
        path = path.absolute()
        if str(path).startswith(("//", "\\\\")):
            raise ValueError("请选择本机目录。")
        for part in reversed(path.parents):
            ensure_unlinked(part)
        if not stat.S_ISDIR(ensure_unlinked(path).st_mode):
            raise ValueError("请选择可读的数据目录。")
        return path
    except OSError:
        raise ValueError("数据目录不存在或无法访问。") from None


def member(root: Path, rel: str) -> Path:
    """Resolve a relative regular file without following links in its path."""
    if not isinstance(rel, str) or not rel or "\x00" in rel or ":" in rel:
        raise ValueError("文件路径无效。")
    rel = rel.replace("\\", "/")
    if PureWindowsPath(rel).anchor or any(
        part in ("", ".", "..") or (os.name == "nt" and part.endswith((".", " ")))
        for part in rel.split("/")
    ):
        raise ValueError("仅支持数据目录内的相对路径。")
    try:
        if isinstance(root, VirtualRoot):
            return root.resolve_member(rel)
        path = root
        for part in rel.split("/"):
            path /= part
            info = ensure_unlinked(path)
        if not stat.S_ISREG(info.st_mode):
            raise ValueError("需要常规文件。")
        return path
    except OSError:
        raise ValueError("文件不存在或无法访问。") from None


def tokens(stem: str) -> list[str]:
    return [t for t in re.split(r"[_\-. ]+", stem.casefold()) if t]


def role_word(term):
    """Only a complete distance-qualified ROI token can match the general term."""
    return "瘤周" if re.fullmatch(r"瘤周[0-9]+(?:mm|毫米)", term) else term


def role_words(stem):
    words = set(tokens(stem))
    return words | {role_word(word) for word in words}


def file_visits(stem):
    """Separate study dates and visits even when recorded only in a filename."""
    return tuple(visit_key(m[1]) for m in _VISIT_IN_FILENAME.finditer(stem))


def visit_key(value):
    chinese = re.fullmatch(_CN_DATE, value)
    if chinese:
        return chinese[1] + chinese[2].zfill(2) + chinese[3].zfill(2)
    return re.sub(r'[-_.]', '', value.casefold())


def file_subjects(stem, aliases=ALIASES, mask_tokens=MASK_TOKENS):
    """Compare whole ID spans on either side of a series, not just the first digits."""
    # Visits have their own normalized comparison. Split only at recognized
    # semantic boundaries so ABC-001-A and ABC-001-B remain different.
    text = _VISIT_IN_FILENAME.sub(' | ', stem.casefold())
    result = set()
    start = None
    for part in re.finditer(r'[^-_. ]+', text + ' |'):
        word = part[0]
        if (word == '|' or word in COLLECTION or role_word(word) in mask_tokens
                or role_word(word) in CANDIDATE_WORDS or word in PHASES
                or word in {'volume', 'original', 'raw', 'restored', 'scan'}
                or modality(word, aliases=aliases)):
            if start is not None:
                candidate = text[start:part.start()].rstrip('-_. ')
                if (_ID_IN_FILENAME.search(candidate) and
                        (not candidate.isdigit() or len(candidate) >= 4 or modality(stem, aliases=aliases))):
                    result.add(candidate)
                start = None
        elif start is None:
            start = part.start()
    return result


def filename_id(stem, aliases=ALIASES, mask_tokens=MASK_TOKENS, extra=()):
    """Retain the entire identifier up to a known file role, sequence or visit."""
    boundary = _VISIT_IN_FILENAME.search(stem)
    prefix = stem[:boundary.start()] if boundary else stem
    for part in re.finditer(r"[^-_. ]+", prefix):
        term = part[0].casefold()
        if (term in COLLECTION or term in mask_tokens or role_word(term) in mask_tokens or term in PHASES or
                (part.start() and part.end() == len(prefix) and role_word(term) in CANDIDATE_WORDS) or
                term in {"volume", "original", "raw", "restored", "scan"} or
                modality(term, extra, aliases)):
            prefix = prefix[:part.start()].rstrip("-_. ")
            break
    return prefix


def acquisition(rel, series_description="", *, mapped=()):
    """Resolve a named phase, without treating it as a modality or a patient ID."""
    path = PurePosixPath(rel)
    words = [p.casefold() for p in path.parent.parts]
    if path.name.lower().endswith(NIFTI_SUFFIX):
        words.extend(tokens(path.name))
    if series_description:
        description = re.sub(r"portal[ _-]+venous", "portal", series_description, flags=re.I)
        words.extend(tokens(description))
    phases = {PHASES[w] for w in words if w in PHASES}.union(mapped)
    if len(phases) > 1:
        return "conflict"
    return next(iter(phases), "")


def modality(text: str, extra=(), aliases=ALIASES) -> str:
    hints = {aliases.get(x.upper(), x.upper()) for x in tokens(text)}
    known = MODALITIES.union(extra) & hints
    return next(iter(known)) if len(known) == 1 else ""


def folder_series_identity(rel: str):
    """Candidate study code directory plus a separate long numeric acquisition ID."""
    p = PurePosixPath(rel.replace("\\", "/"))
    folder = p.parent.name
    if not re.match(r"^[A-Za-z]{1,5}[0-9]{2,5}(?![0-9])", folder) or folder.upper() in MODALITIES or TIMEPOINT.fullmatch(folder):
        return None
    if not p.name.lower().endswith(NIFTI_SUFFIX):
        return None
    stem = re.sub(r"\.nii(?:\.gz)?$", "", p.name, flags=re.I)
    number = re.match(r"^([0-9]{6,})[_.-](?=[A-Za-z])", stem)
    if number:
        return p.parent.as_posix(), number[1]
    return None


def series_variant(rel: str):
    """Preserve unrecognised numbered versions, e.g. T2F1 versus T2F."""
    stem = re.sub(r"\.nii(?:\.gz)?$", "", PurePosixPath(rel).name, flags=re.I)
    for token in tokens(stem):
        name = token.upper()
        if name not in MODALITIES and any(name.startswith(m) and name[len(m):].isdigit() for m in MODALITIES):
            return name
    return ""


def describe(rel: str, extra=(), *, aliases=ALIASES, mask_tokens=MASK_TOKENS):
    """Keep site + case + visit separate. Never use a collection folder as a case."""
    parts = PurePosixPath(rel.replace("\\", "/")).parts
    stem = re.sub(r"\.(nii(?:\.gz)?|dcm|dicom)$", "", parts[-1], flags=re.I)
    names = tokens(stem)
    folders = parts[:-1]
    mask_words = {t for t in names if t in mask_tokens or role_word(t) in mask_tokens}
    is_mask = bool(mask_words) or any(
        d.casefold() in mask_tokens for d in folders)
    key = "_".join(t for t in names if t not in mask_words | {"restored"})
    mod = modality(stem, extra, aliases)
    if not mod:
        mod = next((m for d in reversed(folders) if (m := modality(d, extra, aliases))), "")
    path = [d for d in folders if d.casefold() not in COLLECTION and d.casefold() not in mask_tokens
            and d.casefold() not in PHASES
            and d.upper() not in MODALITIES.union(extra) and d.upper() not in aliases]
    # Keep an explicit site or enclosing cohort to avoid merging repeated IDs.
    # A leading one-digit class can itself look like a case. Only extend it
    # through an explicit case child, never through a visit or a series folder.
    class_child = (len(path) > 1 and re.fullmatch(r"[0-9]", path[0])
                   and CASE_PATTERN.fullmatch(path[1]) and not TIMEPOINT.fullmatch(path[1]))
    visits = [d for d in path if TIMEPOINT.fullmatch(d)]
    path = [d for d in path if d not in visits]
    idx = 1 if class_child else next((i for i, d in enumerate(path)
                                     if CASE_PATTERN.fullmatch(d) and not CENTER_PATTERN.fullmatch(d)), None)
    first = filename_id(stem, aliases, mask_tokens, extra)
    case_hint = first if CASE_PATTERN.fullmatch(first) and not modality(first, extra, aliases) else ""
    if idx is not None:
        group = path[:idx + 1]
        if case_hint and case_hint.casefold() != group[-1].casefold():
            # A contradictory ID can never be rescued by a shared grid or modality.
            group = []
    else:
        if case_hint:
            group = path + [case_hint]
        elif path:
            group = path[:2] if CENTER_PATTERN.fullmatch(path[0]) else path[:1]
        else:
            # Flat collections can still be matched by an explicit non-modality stem.
            group = [first] if (first and first.casefold() not in COLLECTION
                                and first.casefold() not in mask_tokens and not modality(first, extra, aliases)) else []
    return "/".join(group + visits) if group else "未分组", mod, is_mask, key


@dataclass
class Volume:
    shape: tuple
    spacing: tuple
    header: object
    affine: np.ndarray
    names: dict | None = None

    def metadata(self):
        try:
            unit = self.header.get_xyzt_units()[0]
        except Exception:
            unit = "unknown"
        return {"shape": list(self.shape), "spacing": list(self.spacing), "unit": unit}


class _VolumeError(ValueError):
    """Only expose locally authored messages, never codec errors or paths."""


class VolumeLimitError(_VolumeError):
    """The local pixel budget was exceeded. File integrity remains unknown."""


@contextmanager
def open_volume(path, max_voxels, max_bytes):
    """Validate bounded single-file NIfTI metadata, then let the caller stream pixels."""
    if not path.name.lower().endswith(NIFTI_SUFFIX):
        raise ValueError("仅支持单文件 NIfTI。")
    try:
        opener = gzip.open if path.name.lower().endswith(".gz") else open
        with opener(path, "rb") as source:
            prefix = source.read(4)
            n = next((int.from_bytes(prefix, order) for order in ("little", "big")
                      if int.from_bytes(prefix, order) in (348, 540)), None)
            if n is None:
                raise _VolumeError("无法识别 NIfTI 文件头。")
            header_cls = nib.Nifti1Header if n == 348 else nib.Nifti2Header
            header = header_cls(prefix + source.read(n - 4), check=False)
            if bytes(header["magic"])[:3] != (b"n+1" if n == 348 else b"n+2"):
                raise _VolumeError("仅支持单文件 NIfTI。")
            shape = tuple(map(int, header.get_data_shape()))
            dtype = header.get_data_dtype()
            size = math.prod(shape)
            if len(shape) != 3 or min(shape) <= 0 or dtype.kind not in "iuf":
                raise _VolumeError("仅支持三维标量影像。")
            offset = float(header["vox_offset"])
            if not n + 4 <= offset <= 8 * 1024**2 or not offset.is_integer():
                raise _VolumeError("像素数据偏移异常。")
            spacing = tuple(map(float, header.get_zooms()))
            if any(not math.isfinite(v) or v <= 0 for v in spacing):
                raise _VolumeError("体素间距无效。")
            affine = np.asarray(header.get_best_affine(), dtype=float)
            if not np.isfinite(affine).all() or abs(np.linalg.det(affine[:3, :3])) < 1e-12:
                raise _VolumeError("空间变换矩阵无效。")
            if size > max_voxels or size * dtype.itemsize > max_bytes:
                raise VolumeLimitError("超过单体积读取上限，未核验像素，请单独复核。")
            from annotation_names import embedded_names
            names = embedded_names(source, header, int(offset))
            yield Volume(shape, spacing, header, affine, names), source, int(offset)
    except _VolumeError:
        raise
    except Exception:
        raise ValueError("NIfTI 文件损坏或无法读取。") from None


def load_volume(path: Path):
    """Only scalar, single-file 3D NIfTI. Check the payload, not just the header."""
    with open_volume(path, MAX_VOXELS, MAX_DATA_BYTES) as (volume, source, offset):
        shape, header = volume.shape, volume.header
        size, dtype = math.prod(shape), header.get_data_dtype()
        source.seek(offset)
        raw = np.empty(size, dtype=dtype)
        step = 4 * 1024**2
        buffer = raw.view(np.uint8)
        for start in range(0, raw.nbytes, step):
            block = buffer[start:start + step]
            if source.readinto(block) != len(block):
                raise _VolumeError("像素数据不完整。")
        source.read(1)  # Also check the gzip trailer at the expected payload end.
        slope, intercept = header.get_slope_inter()
        data = raw.reshape(shape, order="F")
        if slope is not None and (slope != 1 or intercept != 0):
            data = data.astype(np.float64)
            data *= slope
            data += intercept
        if dtype.kind == "f" or data.dtype.kind == "f":
            if not np.isfinite(data).all():
                raise _VolumeError("像素含非有限值。")
        return volume, data


def labels_of(data):
    """Exact integer label IDs only; background zero is omitted."""
    if np.min(data) < 0 or np.max(data) > 65535:
        raise ValueError("标注值需为 0 至 65535 的整数。")
    found = set()
    for chunk in np.array_split(data, max(1, data.size // 500000), axis=2):
        if chunk.size == 0:
            continue
        if chunk.dtype.kind == "f" and np.any(chunk != np.floor(chunk)):
            raise ValueError("标注含非整数，需确认是否为概率图。")
        found.update(int(x) for x in np.unique(chunk) if x != 0)
    return sorted(found)


def _grid(vol):
    """RA physical corner check. Unknown coordinates must not enable overlays."""
    try:
        unit = vol.header.get_xyzt_units()[0]
        scale = {"mm": 1.0, "meter": 1000.0, "micron": .001}.get(unit)
        q, qc = vol.header.get_qform(coded=True)
        s, sc = vol.header.get_sform(coded=True)
    except Exception:
        raise ValueError("空间坐标信息无法解析。") from None
    if not scale or not (qc or sc):
        raise ValueError("空间单位或坐标编码缺失，不能验证网格。")
    corners = np.array([(*p, 1.) for p in product(*[(0, max(1, v - 1)) for v in vol.shape])]).T
    if qc and sc:
        delta = np.linalg.norm(((q - s) @ corners)[:3] * scale, axis=0)
        if not np.isfinite(delta).all() or delta.max() > GRID_TOLERANCE_MM:
            raise ValueError("文件内部 qform 与 sform 不一致。")
    return unit, scale, corners


def crop_offset(image, mask):
    """Return a conservative integer translation for a *review-only* crop.

    Check both transforms independently, then all eight physical corners.
    No clipping, rotation, resampling, or guessing unknown units.
    """
    if image.shape == mask.shape or any(a < b for a, b in zip(image.shape, mask.shape)):
        return None
    try:
        unit, scale, _ = _grid(image)
        other_unit, _, corners = _grid(mask)
        if unit != other_unit or not np.allclose(image.spacing, mask.spacing, atol=1e-5, rtol=1e-5):
            return None
        transform = np.linalg.solve(image.affine, mask.affine)
        if not np.isfinite(transform).all() or not np.allclose(transform[:3, :3], np.eye(3), atol=1e-5, rtol=1e-5):
            return None
        offset = np.rint(transform[:3, 3])
        if np.any(offset < 0) or np.any(offset + mask.shape > image.shape):
            return None
        placement = np.eye(4)
        placement[:3, 3] = offset
        delta = np.linalg.norm(((image.affine @ placement - mask.affine) @ corners)[:3] * scale, axis=0)
        if np.isfinite(delta).all() and delta.max() <= GRID_TOLERANCE_MM:
            return [int(v) for v in offset]
    except (ValueError, np.linalg.LinAlgError, FloatingPointError):
        pass
    return None


def check_grid(image, mask):
    if image.shape != mask.shape:
        raise ValueError(f"尺寸不同，影像 {image.shape}，标注 {mask.shape}。")
    unit, scale, corners = _grid(image)
    mask_unit, _, _ = _grid(mask)
    if unit != mask_unit:
        raise ValueError("影像和标注空间单位不同。")
    delta = np.linalg.norm(((image.affine - mask.affine) @ corners)[:3] * scale, axis=0).max()
    if delta > GRID_TOLERANCE_MM:
        raise ValueError(f"物理网格最大角点差 {delta:.4g} mm，超过 {GRID_TOLERANCE_MM} mm。")
    if not np.allclose(image.spacing, mask.spacing, atol=1e-5, rtol=1e-5):
        raise ValueError("影像与标注体素间距不同。")
