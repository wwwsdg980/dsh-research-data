"""Mixed series layouts, empty placeholders and privacy on synthetic folders."""
import json
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
from pydicom.dataset import FileDataset, FileMetaDataset
from pydicom.uid import ExplicitVRLittleEndian
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import run
from preview import preview
from scan import scan

UID_A = '1.2.840.100.2.1'
UID_B = '1.2.840.100.2.2'


def dicom(folder, filename, uid):
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / filename
    meta = FileMetaDataset()
    meta.TransferSyntaxUID = ExplicitVRLittleEndian
    ds = FileDataset(str(target), {}, file_meta=meta, preamble=bytes(128))
    ds.PatientName = "NotForDisplay"
    ds.PatientID = "NoPatientID"
    ds.SeriesInstanceUID = uid
    ds.Modality = 'CT'
    ds.SeriesNumber = 3
    ds.SeriesDescription = "Arterial"
    ds.save_as(target)
    return target


def nifti(folder, name):
    folder.mkdir(parents=True, exist_ok=True)
    pixels = np.ones((5, 4, 3), dtype=np.uint8)
    volume = nib.Nifti1Image(pixels, np.eye(4))
    volume.header.set_xyzt_units('mm')
    nib.save(volume, folder / name)


@pytest.mark.parametrize('sequence', [0, 2])
def test_mixed_study_scan_and_progress(tmp_path, sequence):
    a, b = tmp_path/'P001'/UID_A, tmp_path/'P001'/UID_B
    for i in range(10):
        dicom(a, f"{i}.dcm", UID_A)
    dicom(b, '1.dcm', UID_B)
    (a/'failed.dcm').write_bytes(b'broken header')
    (a/'placeholder.dcm').touch()
    nifti(a, 'P001_mask.nii.gz')
    nifti(b, 'P001.nii.gz')
    other = tmp_path/'P002'/UID_A
    other.mkdir(parents=True)
    for index in range(100):
        (other/f'{index}.dcm').touch()
    (other/'mask.nii').touch()
    digest = run({'root': str(tmp_path), 'op': 'layout'})
    assert sum(row.get('zeroByte', False) for row in digest['files']) == 102
    updates = []
    data = run({'root': str(tmp_path), 'op': 'scan',
                'layout': {'caseLevel': 1, 'sequenceLevel': sequence},
                'expectedLayoutHash': digest['layoutHash']}, lambda *args: updates.append(args))
    assert updates == [(0, 2), (1, 2), (2, 2)]
    assert data['fileCount'] == 116
    one, two = data['cases']
    assert [one['id'], two['id']] == ['P001', 'P002']
    assert one['fileProblems'] == {'emptyNifti': 0, 'emptyDicom': 1, 'invalidDicom': 1}
    assert two['fileProblems'] == {'emptyNifti': 1, 'emptyDicom': 100, 'invalidDicom': 0}
    assert not two['masks'] and not two['images']
    assert [e['code'] for e in two['issues']] == ['zero_byte']
    series = [im for im in one['images'] if im['format'] == 'DICOM']
    assert [im['fileCount'] for im in series] == [10, 1]
    assert series[0]['modality'] == 'CT' and series[0]['seriesDescription'] == 'Arterial'
    assert series[0]['seriesNumber'] == '3'
    mask, = one['masks']
    assert mask['dicomFolderHint'] == series[0]['path']
    assert not mask['image'] and not mask['eligible']
    assert 'NotForDisplay' not in json.dumps(data) and 'NoPatientID' not in json.dumps(data)
    with pytest.raises(ValueError, match='同一候选'):
        preview(tmp_path, f'P001/{UID_B}/P001.nii.gz', mask['path'])


def test_uid_directories_keep_nifti_matching_local(tmp_path):
    for uid in [UID_A, UID_B]:
        folder = tmp_path/'甲组'/'P001'/uid
        nifti(folder, 'CT.nii.gz')
        nifti(folder, 'CT_mask.nii.gz')
    layout = {'caseLevel': 2, 'sequenceLevel': 3, 'labelLevel': 1}
    row, = scan(tmp_path, [], '', layout=layout)['cases']
    assert row['id'] == '甲组/P001'
    for mask in row['masks']:
        assert mask['state'] == 'ok' and len(mask['eligible']) == 1
        assert Path(mask['image']).parent == Path(mask['path']).parent
        assert preview(tmp_path, mask['image'], mask['path'], layout=layout)['png']
    with pytest.raises(ValueError, match='UID'):
        scan(tmp_path, [], '', layout={'caseLevel': 3})


def test_conflicting_header_never_hints_at_an_overlay(tmp_path):
    folder = tmp_path/'P001'/UID_A
    dicom(folder, 'test.dcm', UID_B)
    nifti(folder, 'mask.nii')
    row, = scan(tmp_path, [], '')['cases']
    assert any(i['code']=='invalid_dicom' for i in row['issues'])
    assert 'dicomFolderHint' not in row['masks'][0]
    assert not row['masks'][0]['image']


def test_oversize_volumes_are_not_diagnosed_as_broken(tmp_path, monkeypatch):
    import ra_core
    folder = tmp_path/'P001'/UID_A
    nifti(folder, 'CT.nii')
    nifti(folder, 'CT_mask.nii')
    monkeypatch.setattr(ra_core, 'MAX_VOXELS', 12)
    row, = scan(tmp_path, [], '')['cases']
    assert row['images'][0]['overLimit']
    assert row['masks'][0]['overLimit'] and row['masks'][0]['state']=='limit'
    assert [e['code'] for e in row['issues']] == ['volume_limit','volume_limit']
