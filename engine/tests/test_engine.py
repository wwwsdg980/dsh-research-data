"""Offline regression checks using only synthetic arrays and fabricated IDs."""
import base64
import io
import json
import os
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pytest
from PIL import Image

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scan import scan
from preview import preview
from ra_core import check_root, ensure_unlinked


def put(root, name, values=None, *, shift=0, unit="mm", conflict=False, nifti2=False):
    target = root / name
    target.parent.mkdir(exist_ok=True, parents=True)
    if values is None:
        values = np.arange(60, dtype=np.int16).reshape(5, 4, 3)
    affine = np.diag([1., 2., 3., 1.])
    affine[0, 3] = shift
    cls = nib.Nifti2Image if nifti2 else nib.Nifti1Image
    img = cls(values, affine)
    img.header.set_xyzt_units(unit)
    if conflict:
        img.set_qform(np.eye(4), 1)
    nib.save(img, target)
    return name


def roi():
    x = np.zeros((5, 4, 3), dtype="uint16")
    x[1:4, 2, 2] = 3
    x[2, 2, 1] = 7
    return x


def codes(item):
    return [i["code"] for i in item["issues"]]


def test_delivery(tmp_path):
    for i in range(1, 9):
        name = f"P{i:03}/"
        if i != 3:
            put(tmp_path, name + "T1.nii.gz")
        if i == 6:
            put(tmp_path, name + "T2_a.nii.gz")
            put(tmp_path, name + "T2_b.nii.gz")
        else:
            put(tmp_path, name + "T2.nii.gz")
        if i != 7:
            put(tmp_path, name + "T2_mask.nii.gz", roi() * (i != 5), shift=11 if i == 4 else 0)
    expected = [f"P{i:03}" for i in range(1, 10)]
    result = scan(tmp_path, ["T1", "T2"], "T2", expected)
    assert result["fileCount"] == 23
    assert str(tmp_path) not in json.dumps(result, allow_nan=False)
    assert [r["id"] for r in result["cases"]] == expected
    assert [codes(r) for r in result["cases"]] == [
        [], [], ["missing_modality"], ["grid_mismatch"], ["empty_mask"],
        ["ambiguous_mask"], ["missing_mask"], [], ["absent_case"]]
    assert result["cases"][-1]["absent"]
    assert result["cases"][5]["masks"][0]["image"] == ""
    selected = {"P006/T2_mask.nii.gz": "P006/T2_b.nii.gz"}
    resolved = scan(tmp_path, ["T1", "T2"], "T2", choices=selected)
    assert not resolved["cases"][5]["issues"]
    assert resolved["cases"][5]["masks"][0]["image"] == selected["P006/T2_mask.nii.gz"]
    assert not codes(scan(tmp_path, ["T2"], "")["cases"][6])


def test_preview_overlay_and_input_unchanged(tmp_path):
    image = put(tmp_path, "images/P001_T2.nii", nifti2=True)
    mask = put(tmp_path, "masks/P001_T2.nii.gz", roi())
    before = {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    case, = scan(tmp_path, ["T2"], "T2")["cases"]
    assert case["id"] == "P001" and not case["issues"]
    assert case["masks"][0]["labels"] == [3, 7]
    p = preview(tmp_path, image, mask)
    assert (p["index"], p["depth"]) == (2, 3)
    gray, rgba = [Image.open(io.BytesIO(base64.b64decode(p[k]))) for k in ("png", "overlay")]
    assert gray.size == rgba.size == (5, 4)
    assert gray.mode == "L" and rgba.mode == "RGBA"
    assert rgba.getpixel((1, 2)) == (34, 197, 173, 255)
    assert rgba.getpixel((1, 1))[3] == 0
    assert preview(tmp_path, image, "", 0)["overlay"] == ""
    assert before == {p: p.read_bytes() for p in tmp_path.rglob("*") if p.is_file()}
    for idx in (3, -1, True, .5):
        with pytest.raises(ValueError):
            preview(tmp_path, image, mask, idx)


@pytest.mark.parametrize(("opts", "data", "state"), [
    ({"shift": .1}, roi(), "grid"),
    ({"unit": "unknown"}, roi(), "grid"),
    ({"conflict": True}, roi(), "grid"),
    ({}, roi()[:, :, :2], "grid"),
    ({}, roi() * 0, "empty"),
    ({}, roi().astype("float32") * .5, "invalid"),
    ({}, -roi().astype("int16"), "invalid"),
    ({}, np.full(roi().shape, np.nan, np.float32), "invalid")
])
def test_unsafe_pairs_rejected_even_if_chosen(tmp_path, opts, data, state):
    image = put(tmp_path, "P001/T2.nii")
    mask = put(tmp_path, "P001/T2_mask.nii", data, **opts)
    item, = scan(tmp_path, ["T2"], "T2", choices={mask: image})["cases"]
    assert item["masks"][0]["state"] == state and item["issues"]
    with pytest.raises(ValueError):
        preview(tmp_path, image, mask, None)


def test_broken_and_orphan(tmp_path):
    put(tmp_path, "中心甲/P001/T1.nii")
    put(tmp_path, "中心乙/P001/T2_mask.nii.gz", roi())
    damaged = tmp_path / put(tmp_path, "P002/T2.nii.gz")
    damaged.write_bytes(damaged.read_bytes()[:-8])
    broken = tmp_path / "P002/T2_mask.nii.gz"
    broken.write_bytes(b"broken")
    result = scan(tmp_path, [], "")
    cases = {c["id"]: c for c in result["cases"]}
    assert len(cases) == 3
    assert "unmatched_mask" in codes(cases["中心乙/P001"])
    assert set(codes(cases["P002"])) == {"invalid_mask", "invalid_image"}
    assert str(tmp_path) not in json.dumps(result)


def test_forbid_path_escape_and_bad_choices(tmp_path):
    first = put(tmp_path, "P001/T2.nii.gz")
    second = put(tmp_path, "P002/T2.nii.gz")
    third = put(tmp_path, "P001/T1.nii")
    mask = put(tmp_path, "P001/T2_mask.nii.gz", roi())
    for value in (str(tmp_path / first), "../" + first, r"..\P001\T2.nii.gz", r"D:\x.nii", "missing.nii", ""):
        with pytest.raises(ValueError):
            preview(tmp_path, value)
    for target in (second, third, "P001/T2_nonexistent.nii"):
        with pytest.raises(ValueError):
            scan(tmp_path, [], "", choices={mask: target})
        with pytest.raises(ValueError):
            preview(tmp_path, target, mask)
    with pytest.raises(ValueError):
        scan(tmp_path, [], "", choices={"nonexistent": first})


def test_links_excluded(tmp_path, monkeypatch):
    outside = tmp_path / "outside"
    put(outside, "P001/T2.nii")
    root = tmp_path / "root"
    root.mkdir()
    try:
        (root / "link").symlink_to(outside, target_is_directory=True)
    except OSError:
        # Windows may not grant symlink creation. Exercise the real reparse guard.
        class Reparse:
            st_mode = 0
            st_file_attributes = 0x400
        monkeypatch.setattr(Path, "lstat", lambda _p: Reparse())
        with pytest.raises(ValueError):
            ensure_unlinked(root)
        return
    assert scan(root, [], "")["fileCount"] == 0
    with pytest.raises(ValueError):
        preview(root, "link/P001/T2.nii")
    with pytest.raises(ValueError):
        check_root(root / "link")


def test_conflicting_id_in_same_folder(tmp_path):
    image = put(tmp_path, "P001/P001_T2.nii")
    mask = put(tmp_path, "P001/P002_T2_mask.nii", roi())
    cases = {r["id"]: r for r in scan(tmp_path, [], "T2")["cases"]}
    assert "missing_mask" in codes(cases["P001"])
    assert "unclassified" in codes(cases["未分组"])
    with pytest.raises(ValueError):
        preview(tmp_path, image, mask)


@pytest.mark.parametrize("folder", ["P001", ""])
def test_dicom_series_privacy(tmp_path, folder):
    from pydicom.dataset import FileDataset, FileMetaDataset
    from pydicom.uid import ExplicitVRLittleEndian
    for i in range(2):
        f = tmp_path / folder / (f"slice{i}.dcm" if i else "slice0")
        f.parent.mkdir(exist_ok=True)
        meta = FileMetaDataset()
        meta.TransferSyntaxUID = ExplicitVRLittleEndian
        ds = FileDataset(str(f), {}, file_meta=meta, preamble=bytes(128))
        ds.PatientName = "Synthetic^Private"
        ds.PatientID = "DO_NOT_RETURN"
        ds.SeriesInstanceUID = "1.2.3.4.5.6.7.987654321"
        ds.Modality = "MR"
        ds.save_as(f)
    result = scan(tmp_path, [], "")
    assert result["fileCount"] == 2
    image, = result["cases"][0]["images"]
    assert image["format"] == "DICOM" and image["fileCount"] == 2
    raw = json.dumps(result)
    assert all(v not in raw for v in [str(ds.SeriesInstanceUID), "Private", "DO_NOT_RETURN"])
