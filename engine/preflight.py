"""Bounded local checks for uncertain NIfTI roles and study attribution."""
import math
from pathlib import PurePosixPath

import numpy as np

from ra_core import acquisition, open_volume, tokens


_CANDIDATE_WORDS = {"瘤体", "病灶", "肿瘤", "瘤周", "tumor", "tumour", "lesion",
                    "contour", "轮廓", "靶区"}


def tag_phase(row):
    phase = acquisition(row["path"], row.get("seriesDescription", ""))
    if phase == "conflict":
        row["phaseConflict"] = True
    elif phase:
        row["phase"] = phase


def candidate_name(row):
    """Only flag a role for review. Never use it to auto-grant an overlay."""
    if _CANDIDATE_WORDS.intersection(tokens(PurePosixPath(row["path"]).name)):
        row.update(maskCandidate=True, candidateBasis="name")


def candidate_check(row):
    if row.get("maskCandidate"):
        return True
    image_terms = {"image", "img", "原图", "图像", "影像", "volume"}
    return (row.get("phase") and not row.get("modality")
            and not image_terms.intersection(tokens(PurePosixPath(row["path"]).name)))


def _binary_count(pixels):
    if (pixels.dtype.kind not in "iu" or pixels.min() < 0 or pixels.max() > 1):
        return None
    return int(np.count_nonzero(pixels))


def _add_evidence(row, count):
    if count is not None and (count or row.get("maskCandidate")):
        row.update(maskCandidate=True, candidateBasis="both" if row.get("maskCandidate") else "binary",
                   candidateLabels=[1] if count else [], candidateNonzero=count)


def assess_pixels(row, pixels):
    if candidate_check(row):
        _add_evidence(row, _binary_count(pixels))


def check_large_candidate(row, path):
    """Only classify integer 0/1 candidates. Never lift the full-volume preview limit."""
    if not candidate_check(row):
        return
    with open_volume(path, 512 * 1024**2, 2 * 1024**3) as (vol, stream, offset):
        dtype = vol.header.get_data_dtype()
        if dtype.kind not in 'iu' or vol.header.get_slope_inter() not in ((None, None), (1, 0)):
            return
        stream.seek(offset)
        buffer = np.empty(2 * 1024**2 // dtype.itemsize, dtype=dtype)
        remaining = math.prod(vol.shape)
        count = 0
        while remaining:
            part = buffer[:remaining]
            if stream.readinto(part) != part.nbytes:
                raise ValueError("候选标注像素数据不完整。")
            foreground = _binary_count(part)
            if foreground is None:
                return
            count += foreground
            remaining -= part.size
        stream.read(1)
        _add_evidence(row, count)


def assign_studies(case, by_folder):
    """Only propagate study evidence within an unambiguous source folder."""
    for row in case["images"] + case["masks"]:
        if row.get("format") == "DICOM":
            continue
        series = by_folder.get(PurePosixPath(row["path"]).parent, ())
        keys = {item.get("studyKey") for item in series}
        if len(keys) == 1 and None not in keys and not case.get("identityConflict"):
            row["studyKey"] = next(iter(keys))
