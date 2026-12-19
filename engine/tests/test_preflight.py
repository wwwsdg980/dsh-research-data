"""Synthetic study, role inference and inventory boundaries for the DSH worker."""
import json
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pydicom
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "tests"))
from cli import run
from dsh_dicom_fixture import write_series


def worker(root, op="scan", **options):
    return run(dict(op=op, root=str(root), **options))


def renamed_companion(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"\x00\x05\x16\x07\x00\x02\x00\x00" + bytes(16) + b"\x00\x01" + bytes(12))


def test_companions_keep_directory_evidence_but_no_pixels_or_grants(tmp_path):
    first = tmp_path / "A" / "动脉期"
    renamed_companion(first / "CT.nii")
    renamed_companion(first / "1.dcm")
    renamed_companion(first / "._CT.nii")
    renamed_companion(tmp_path / "B/静脉期/静脉期_瘤体.nii")
    layout = worker(tmp_path, "layout")
    assert len(layout["files"]) == 3
    assert all(f.get("sidecar") for f in layout["files"])
    data = worker(tmp_path, layout={"caseLevel": 1, "sequenceLevel": 2}, reviewable=True,
                  expectedLayoutHash=layout["layoutHash"])
    assert data["sidecars"] == layout["sidecars"] == {"nifti": 2, "dicom": 1, "folders": 2, "other": 1}
    assert [r["id"] for r in data["cases"]] == ["A", "B"]
    assert [(r["sidecarNifti"], r["sidecarDicom"]) for r in data["cases"]] == [(1, 1), (1, 0)]
    assert data["fileCount"] == 0
    assert all(not r["images"] and not r["masks"] and "reviewSource" not in r for r in data["cases"])
    (first / "1.dcm").write_bytes(b"changed")
    with pytest.raises(ValueError, match="变化"):
        worker(tmp_path, expectedLayoutHash=layout["layoutHash"])


def series(folder, uid, patient, study, issuer="SITE"):
    path = folder / uid
    write_series(path, "1", "CT", shifted=False)
    for f in path.glob("*.dcm"):
        ds = pydicom.dcmread(f)
        ds.PatientID, ds.IssuerOfPatientID, ds.StudyInstanceUID = patient, issuer, study
        ds.save_as(f)
    return path


@pytest.mark.parametrize("sequence", [0, 2])
def test_studies_scoped_to_one_identity_no_cross_phase_grants(tmp_path, sequence):
    for n, label in enumerate(("A", "B")):
        series(tmp_path / label / "动脉期", f"1.2.3.1.{n}", "LOCAL_" + label, "2.7.1")
        series(tmp_path / label / "静脉期", f"1.2.3.2.{n}", "LOCAL_" + label,
               "2.7.2" if label == "A" else "2.7.1")
    rules = {"caseLevel": 1, "sequenceLevel": sequence}
    hidden = json.dumps(worker(tmp_path, layout=rules))
    assert "LOCAL_" not in hidden and "SITE" not in hidden and "2.7.1" not in hidden
    a, b = worker(tmp_path, layout=rules, localIdentity=True)["cases"]
    assert a["patientId"] == "LOCAL_A" and b["patientId"] == "LOCAL_B"
    assert a["patientKey"] != b["patientKey"]
    assert len({i["studyKey"] for i in a["images"]}) == 2
    assert len({i["studyKey"] for i in b["images"]}) == 1
    assert len({i["studyKey"] for c in (a, b) for i in c["images"]}) == 3
    for row in (a, b):
        photos = {i["path"]: i for i in row["images"]}
        assert {m["phase"] for m in row["masks"]} == {"arterial", "venous"}
        for mask in row["masks"]:
            image = photos[mask["dicomImage"]]
            assert image["studyKey"] == mask["studyKey"]
            assert image["phase"] == mask["phase"]


def test_conflicting_issuer_blocks_identity_and_auto_overlay(tmp_path):
    series(tmp_path / "A/动脉期", "1.2.3.5", "100", "2.7.1", "SITE1")
    series(tmp_path / "A/静脉期", "1.2.3.6", "100", "2.7.1", "SITE2")
    row, = worker(tmp_path, localIdentity=True)["cases"]
    assert row["identityConflict"] and "patientId" not in row and "patientKey" not in row
    assert all("studyKey" not in im for im in row["images"])
    assert all("dicomImage" not in m for m in row["masks"])


@pytest.mark.parametrize("uid_folder", [False, True])
def test_mixed_binary_proposals_then_confirm_only_tumour(tmp_path, uid_folder):
    for n, visit in enumerate(("术前", "术后")):
        phase = tmp_path / "A" / visit / "动脉期"
        folder = series(phase, f"1.2.3.4.{n}", "P", f"2.7.{n}")
        if not uid_folder:
            for f in folder.iterdir():
                f.rename(phase / f.name)
            folder = phase
        tumour = folder / "动脉期_瘤体.nii.gz"
        (folder / "aligned_mask.nii.gz").rename(tumour)
        (folder / "动脉期_其他.nii.gz").write_bytes(tumour.read_bytes())
    base = dict(caseLevel=1, sequenceLevel=3)
    cases = worker(tmp_path, layout=base)["cases"]
    assert len(cases) == 2
    for row in cases:
        proposals = [i for i in row["images"] if i.get("maskCandidate")]
        assert not row["masks"] and len(proposals) == 2
        assert {p["candidateBasis"] for p in proposals} == {"binary", "both"}
        assert all(p["candidateNonzero"] and p["candidateLabels"] == [1] for p in proposals)
    confirmed = worker(tmp_path, layout=dict(base, maskTokens=["瘤体"]))["cases"]
    for row in confirmed:
        mask, = row["masks"]
        assert mask["state"] == "dicom" and mask["dicomImage"] and not mask["eligible"]
        assert len([i for i in row["images"] if i.get("maskCandidate")]) == 1


def test_low_cardinality_evidence_is_bounded_and_does_not_hide_named_images(tmp_path, monkeypatch):
    import ra_core
    folder = tmp_path / "A" / "静脉期"
    folder.mkdir(parents=True)
    values = np.ones((3, 4, 5), np.uint8)
    values[1, 2, 3] = 0
    for name in ("静脉期_未知", "image", "T2"):
        nib.save(nib.Nifti1Image(values, np.eye(4)), folder / (name + ".nii"))
    monkeypatch.setattr(ra_core, "MAX_VOXELS", 10)
    case, = worker(tmp_path, layout={"caseLevel": 1})["cases"]
    assert all(i["overLimit"] and i["headerReadable"] for i in case["images"])
    candidate, = [i for i in case["images"] if i.get("maskCandidate")]
    assert candidate["candidateNonzero"] == 59 and candidate["candidateBasis"] == "binary"
    assert not case["masks"]


def test_phase_is_a_boundary_even_with_explicit_case_grouping(tmp_path):
    for phase, name in (("动脉期", "CT.nii"), ("静脉期", "CT_mask.nii")):
        folder = tmp_path / "A" / phase
        folder.mkdir(parents=True)
        nib.save(nib.Nifti1Image(np.ones((3, 4, 5), np.uint8), np.eye(4)), folder / name)
    rules = dict(caseLevel=1, sequenceLevel=2)
    case, = worker(tmp_path, layout=rules, reviewable=True)["cases"]
    assert not case["masks"][0]["eligible"] and "reviewSource" not in case
    with pytest.raises(ValueError, match="分组"):
        worker(tmp_path, "preview", layout=rules, image=case["images"][0]["path"], mask=case["masks"][0]["path"])
