"""Synthetic counterexamples at the scan, choice and preview boundaries."""
import shutil

import numpy as np
import pytest

from test_inventory_reliability import blocked, modify, put, request, write_series


@pytest.mark.parametrize('layout', [None, {'caseLevel': 1}])
@pytest.mark.parametrize('first,second', [
    ('T2_PT-123-01', 'T2_PT-123-02'),
    ('T2_patient-11_A', 'T2_patient-11_B'),
    ('T2_siteA-010-234', 'T2_siteA-010-235'),
    ('T2_2025年5月1日', 'T2_2025年5月2日'),
    ('T2_2024年12月01日', 'T2_2025年01月01日'),
    ('T2_000101', 'T2_000102'), ('T2_031', 'T2_032'),
])
def test_compound_subject_and_local_dates(tmp_path, layout, first, second):
    image = put(tmp_path, f'P010/{first}.nii')
    mask = put(tmp_path, f'P010/{second}_mask.nii')
    blocked(tmp_path, image, mask, layout)
    good = put(tmp_path, f'P010/{first}_mask.nii')
    assert request(tmp_path, 'preview', image=image, mask=good, layout=layout)['overlay']
    rows = request(tmp_path, layout=layout)['cases']
    assert any(m['state'] == 'ok' and m['path'] == good for row in rows for m in row['masks'])


@pytest.mark.parametrize('name,allowed', [
    ('P012_2024年1月2日', True), ('P012_2024年01月03日', False),
    ('P012_2024年1月3日', False), ('P012-02_2024年1月2日', False),
])
def test_chinese_date_and_subject_checked_before_dicom_grant(tmp_path, name, allowed):
    folder = tmp_path / 'P012' / '1.2.840.124'
    write_series(folder, '1', 'CT', shifted=False)
    for path in folder.glob('*.dcm'):
        modify(path, PatientID='P012', StudyDate='20240102')
    (folder / 'aligned_mask.nii.gz').rename(folder / f'{name}_mask.nii.gz')
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert bool(row['masks'][0].get('dicomImage')) is allowed


@pytest.mark.parametrize('changes', [
    {'PixelRepresentation': None}, {'BitsStored': None}, {'HighBit': 17},
    {'BitsStored': 17}, {'PixelRepresentation': 7}, {'RescaleSlope': 0},
    {'Modality': 'SEG'}, {'Modality': 'OT'},
])
def test_known_unusable_stack_cannot_qualify(tmp_path, changes):
    folder = tmp_path / 'P004' / '1.2.3.42'
    write_series(folder, '1', 'arterial CT', shifted=False)
    for path in folder.glob('*.dcm'):
        modify(path, **changes)
    row, = request(tmp_path, layout={'caseLevel': 1})['cases']
    assert not row['images'][0]['usable']
    assert row['issues']


@pytest.mark.parametrize('stem', ['T2_mask(1)', 'T2_mask副本', 'T2_分割（2）', 'T2_ROIcopy'])
def test_copy_of_named_mask_never_supplies_its_own_base(tmp_path, stem):
    data = np.arange(60, dtype=np.uint8).reshape(5, 4, 3) % 2
    mask = put(tmp_path, 'P012/T2_mask.nii', data)
    copy = f'P012/{stem}.nii'
    shutil.copyfile(tmp_path / mask, tmp_path / copy)
    row, = request(tmp_path)['cases']
    assert not any(i.get('usable') for i in row['images'])
    assert all(not m.get('eligible') and m['state'] != 'ok' for m in row['masks'])
    with pytest.raises(ValueError):
        request(tmp_path, 'preview', image=copy, mask=mask)



@pytest.mark.parametrize('different', [True, False])
def test_renamed_binary_annotation_and_real_binary_control(tmp_path, different):
    data = np.arange(60, dtype=np.uint8).reshape(5, 4, 3) % 2
    mask = put(tmp_path, 'P023/CT_mask.nii', data)
    image = put(tmp_path, 'P023/CT.nii.gz', (data ^ different) * 255)
    row, = request(tmp_path)['cases']
    assert row['images'][0]['usable'] is different
    if different:
        assert row['masks'][0]['state'] == 'ok'
        assert request(tmp_path, 'preview', image=image, mask=mask)['overlay']
    else:
        blocked(tmp_path, image, mask, None)
