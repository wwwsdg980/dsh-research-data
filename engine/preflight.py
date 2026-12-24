"""Bounded local checks for uncertain NIfTI roles."""
import hashlib
import math
import re
from pathlib import PurePosixPath

import numpy as np

from ra_core import CANDIDATE_WORDS, MASK_TOKENS, open_volume, role_words, series_variant


def tag_phase(row, phase):
    if phase == "conflict":
        row["phaseConflict"] = True
    elif phase:
        row["phase"] = phase


def candidate_name(row):
    """Only flag a role for review. Never use it to auto-grant an overlay."""
    if row.get('roleConfirmed'):
        return
    words = role_words(PurePosixPath(row["path"]).name)
    image_terms = {"image", "img", "原图", "图像", "影像", "volume", "raw", "original"}
    # File managers commonly append a copy suffix directly to a role word.
    # Preserve that evidence as a proposal rather than granting a new image.
    copies = {re.sub(r'(?:\(\d+\)|（\d+）|副本\d*|copy\d*)+$', '', w) for w in words}
    if CANDIDATE_WORDS.intersection(words) or copies.intersection(MASK_TOKENS | CANDIDATE_WORDS):
        row.update(maskCandidate=True, candidateBasis="name")
    elif ((not row.get("modality") and not image_terms.intersection(words))
          or {"aux", "auxiliary", "辅助", "辅助卷"}.intersection(words)):
        row["roleUnknown"] = True


def candidate_check(row):
    return row.get("maskCandidate") or (row.get("roleUnknown") and not series_variant(row["path"]))


def label_intent(vol):
    return int(vol.header['intent_code']) == 1002  # NIFTI_INTENT_LABEL


def binary_fingerprint(data):
    """Match exact Boolean foreground copies, never classify on cardinality alone."""
    high = float(data.max())
    if high not in (1, 255) or data.min() != 0:
        return None
    digest = hashlib.sha256()
    pixels = data.ravel(order='K')
    for i in range(0, pixels.size, 500000):
        chunk = pixels[i:i+500000]
        if np.any((chunk != 0) & (chunk != high)):
            return None
        digest.update(np.packbits(chunk != 0))
    return data.shape, digest.digest()


def _binary_evidence(row, chunks):
    """Detect zero plus at most one label across the volume, independent of storage dtype."""
    label, count, total = 0, 0, 0
    for part in chunks:
        total += part.size
        high = float(part.max())
        if (not high.is_integer() or high > 65535 or part.min() < 0
                or (label and high and label != high)):
            return
        if high:
            if np.any((part != 0) & (part != high)):
                return
            label = int(high)
            count += int(np.count_nonzero(part))
    if count == total:
        return  # A constant nonzero volume has no distinct background.
    basis = "both" if row.get("maskCandidate") else "binary"
    row.update(maskCandidate=True, candidateBasis="header" if row.get("candidateBasis") == "header" else basis,
               candidateLabels=[label] if count else [], candidateNonzero=count)


def _chunks(vol, stream, offset):
    dtype = vol.header.get_data_dtype()
    slope, intercept = vol.header.get_slope_inter()
    stream.seek(offset)
    buffer = np.empty(2 * 1024**2 // dtype.itemsize, dtype=dtype)
    remaining = math.prod(vol.shape)
    while remaining:
        part = buffer[:remaining]
        if stream.readinto(part) != part.nbytes:
            raise ValueError("候选标注像素数据不完整。")
        if slope is not None and (slope != 1 or intercept != 0):
            part = part.astype(np.float64) * slope + intercept
        yield part
        remaining -= part.size
    stream.read(1)


def assess_pixels(row, pixels):
    if candidate_check(row):
        flat = pixels.ravel(order='K')
        _binary_evidence(row, (flat[i:i+500000] for i in range(0, flat.size, 500000)))


def check_large_candidate(row, path):
    """Collect hints without lifting the full-volume preview limit."""
    if not candidate_check(row):
        return
    with open_volume(path, 512 * 1024**2, 2 * 1024**3) as (vol, stream, offset):
        _binary_evidence(row, _chunks(vol, stream, offset))

def inspect_large_mask(path):
    """Read an explicit ROI one bounded block at a time, including the gzip trailer."""
    from dicom_overlay import MASK_LIMITS
    from ra_core import file_stamp
    before = file_stamp(path)
    count, labels = 0, set()
    with open_volume(path, *MASK_LIMITS) as (vol, stream, offset):
        for block in _chunks(vol, stream, offset):
            if (block.dtype.kind == 'f' and not np.isfinite(block).all()) or block.min() < 0 or block.max() > 65535:
                raise ValueError("标注值不在有效范围内。")
            nonzero = int(np.count_nonzero(block))
            if not nonzero:
                continue
            values = block[block != 0]
            if values.dtype.kind == 'f' and np.any(values != np.floor(values)):
                raise ValueError("标注含非整数，需确认是否为概率图。")
            count += nonzero
            labels.update(int(x) for x in np.unique(values))
    if before != file_stamp(path):
        raise ValueError("检查期间文件发生变化。")
    return vol, sorted(labels), count
