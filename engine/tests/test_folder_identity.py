"""Synthetic study folders and acquisition codes. No project data is used."""
from pathlib import Path
import sys

import nibabel as nib
import numpy as np
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from preview import preview
from ra_core import folder_series_identity
from scan import review_group, scan


def put(root, rel, shift=0):
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    pixels = np.zeros((4, 5, 3), dtype=np.uint8)
    pixels[1:3, 2, 1] = 2
    affine = np.eye(4)
    affine[0, 3] = shift
    img = nib.Nifti1Image(pixels, affine)
    img.header.set_xyzt_units('mm')
    nib.save(img, path)
    return rel


def issues(case):
    return {i['code'] for i in case['issues']}


def test_identity_preserves_parent_and_leading_zeroes_only_for_a_study_code():
    assert folder_series_identity(r'SiteA\HGG\ZX042_样例\000123-T2F_label.nii.gz') == (
        'SiteA/HGG/ZX042_样例', '000123')
    assert folder_series_identity('Q08/000005678_T2.nii') == ('Q08', '000005678')
    for rel in [
        'Q08/12345_T2.nii', 'Q08/000123.dcm', 'Q08/000123_T2.dcm', 'Q08/000123.nii.gz',
        'Q08/000123_2.nii.gz', 'Q08/000123T2.nii', 'Q08/000123_T2.nii.bak',
        'images/000123_T2.nii', 'visit12/000123_T2.nii', 'ses42/000123_T2.nii',
        'Q123456/000123_T2.nii', 'Q08/T2/000123_T2.nii', '000123_T2.nii',
    ]:
        assert folder_series_identity(rel) is None, rel


def test_consistent_codes_enable_read_only_overlay_in_a_study_folder(tmp_path):
    folder = 'SiteA/HGG/ZX042_样例'
    image = put(tmp_path, folder + '/000123_T2F.nii.gz')
    mask = put(tmp_path, folder + '/000123_T2F_label.nii')
    put(tmp_path, folder + '/000123_T1C.nii')
    sidecar = tmp_path / folder / '._000123_T2F.nii.gz'
    sidecar.write_bytes(b'\x00\x05\x16\x07' + bytes(24))
    batch = scan(tmp_path, ['T1C', 'T2F'], 'T2F')
    case, = batch['cases']
    assert case['id'] == folder
    assert case['grouping'] == 'folder' and case['folderGroup'] == 'HGG'
    assert not issues(case)
    assert batch['fileCount'] == 3
    assert any('macOS' in warning for warning in batch['warnings'])
    assert any('未核实' in warning for warning in batch['warnings'])
    roi, = case['masks']
    assert roi['image'] == image and roi['state'] == 'ok'
    assert roi['labels'] == [2] and roi['nonzero'] == 2
    view = preview(tmp_path, image, mask)
    assert view['index'] == 1 and view['overlay'] and view['depth'] == 3
    assert sidecar.is_file()


def test_repeated_acquisition_code_across_folders_warns_without_merging(tmp_path):
    folders = ['SiteA/HGG/ZX042', 'SiteB/LGG/ZX042']
    images, masks = [], []
    for folder in folders:
        images.append(put(tmp_path, folder + '/000123_T2.nii'))
        masks.append(put(tmp_path, folder + '/000123_T2_label.nii.gz'))
    batch = scan(tmp_path, ['T2'], 'T2')
    assert [c['id'] for c in batch['cases']] == folders
    assert any('跨目录重复' in warning for warning in batch['warnings'])
    for i, case in enumerate(batch['cases']):
        assert 'duplicate_source_id' in issues(case)
        assert case['masks'][0]['image'] == images[i]
        assert case['masks'][0]['eligible'] == [images[i]]
        assert preview(tmp_path, images[i], masks[i])['overlay']
        with pytest.raises(ValueError, match='分组'):
            preview(tmp_path, images[i], masks[1-i])
        with pytest.raises(ValueError, match='人工对应'):
            scan(tmp_path, ['T2'], 'T2', choices={masks[1-i]: images[i]})


def test_a_single_match_or_incomplete_evidence_does_not_override_the_study_code(tmp_path):
    image = put(tmp_path, 'ZX042/000123_T2.nii')
    assert all(c.get('grouping') != 'folder' for c in scan(tmp_path, [], '')['cases'])
    mask = put(tmp_path, 'ZX042/T2_mask.nii')
    put(tmp_path, 'ZX042/000123_T1.nii')
    cases = scan(tmp_path, [], '')['cases']
    assert all(c.get('grouping') != 'folder' for c in cases)
    assert all(not m['image'] for c in cases for m in c['masks'])
    with pytest.raises(ValueError, match='分组'):
        preview(tmp_path, image, mask)


@pytest.mark.parametrize('folder', ['ZX042', 'ZX042_样例'])
def test_conflicting_prefixes_never_become_a_paired_case(tmp_path, folder):
    image = put(tmp_path, folder + '/000123_T2.nii')
    mask = put(tmp_path, folder + '/000456_T2_label.nii')
    batch = scan(tmp_path, ['T2'], 'T2')
    assert batch['fileCount'] == 2
    for case in batch['cases']:
        assert case.get('grouping') != 'folder'
        assert not (case['images'] and case['masks']) or 'unclassified' in issues(case)
        assert all(not m['image'] and m['state'] != 'ok' for m in case['masks'])
    with pytest.raises(ValueError, match='分组'):
        preview(tmp_path, image, mask)
    with pytest.raises(ValueError, match='人工对应'):
        scan(tmp_path, ['T2'], 'T2', choices={mask: image})


def test_appledouble_filter_requires_both_name_and_magic(tmp_path):
    real = put(tmp_path, 'ZX042/._T1.nii.gz')
    junk = tmp_path / 'ZX042/._T2.nii'
    junk.write_bytes(b'\x00\x05\x16\x07' + bytes(24))
    # A corrupt regular file still needs to be reported, even with that magic.
    bad = tmp_path / 'ZX042/ADC.nii'
    bad.write_bytes(junk.read_bytes())
    batch = scan(tmp_path, [], '')
    case, = batch['cases']
    assert batch['fileCount'] == 2
    images = {i['path']: i for i in case['images']}
    assert set(images) == {real, 'ZX042/ADC.nii'}
    assert images[real]['shape'] == [4, 5, 3]
    assert 'invalid_image' in issues(case)
    assert any('macOS' in warning for warning in batch['warnings'])


def test_numbered_variant_does_not_satisfy_or_silently_pair_as_t2f(tmp_path):
    other = put(tmp_path, 'ZX042/000123_T2F1.nii')
    mask = put(tmp_path, 'ZX042/000123_T2F_label.nii')
    with pytest.raises(ValueError, match='模态'):
        preview(tmp_path, other, mask)
    with pytest.raises(ValueError, match='人工对应'):
        scan(tmp_path, [], '', choices={mask: other})
    case, = scan(tmp_path, ['T2F'], 'T2F')['cases']
    assert {'unknown_modality', 'missing_modality', 'unmatched_mask'} <= issues(case)
    assert not case['masks'][0]['image']
    exact = put(tmp_path, 'ZX042/000123_T2F.nii')
    case, = scan(tmp_path, ['T2F'], 'T2F')['cases']
    assert 'unknown_modality' in issues(case)
    assert case['masks'][0]['image'] == exact != other


def test_dual_ids_do_not_override_grid_or_sequence_conflicts(tmp_path):
    image = put(tmp_path, 'ZX042/000123_T2.nii')
    mask = put(tmp_path, 'ZX042/000123_T2_mask.nii', shift=1.25)
    other = put(tmp_path, 'ZX042/000123_T1.nii')
    case, = scan(tmp_path, ['T2'], 'T2')['cases']
    assert case['grouping'] == 'folder' and 'grid_mismatch' in issues(case)
    assert case['masks'][0]['state'] == 'grid'
    assert case['masks'][0]['gridReason'] == 'coordinates'
    with pytest.raises(ValueError, match='网格'):
        preview(tmp_path, image, mask)
    with pytest.raises(ValueError, match='模态'):
        preview(tmp_path, other, mask)


def review(root, case, mask, image, layout=None):
    return review_group(root, dict(snapshot=case['reviewSource'], choices={mask: image},
                                   required=['T2'], maskFor='T2', layout=layout))


@pytest.mark.parametrize(('group', 'first', 'second'), [
    ('HGG', '甲病例', '乙病例'), ('0', '甲病例', '乙病例'), ('P001', '初诊', '复诊')])
@pytest.mark.parametrize('layout', [None, {'caseLevel': 0}])
def test_unexplained_subfolders_never_authorize_cross_pairing(tmp_path, group, first, second, layout):
    wrong = put(tmp_path, f'{group}/{first}/T2_a.nii')
    mask = put(tmp_path, f'{group}/{second}/T2_mask.nii')
    case, = scan(tmp_path, ['T2'], 'T2', layout=layout, reviewable=True)['cases']
    roi, = case['masks']
    assert not roi['image'] and not roi['eligible'] and 'reviewSource' not in case
    with pytest.raises(ValueError, match='人工对应'):
        scan(tmp_path, ['T2'], 'T2', choices={mask: wrong}, layout=layout)
    with pytest.raises(ValueError, match='分组'):
        preview(tmp_path, wrong, mask, layout=layout)

    candidates = [put(tmp_path, f'{group}/{second}/T2_{version}.nii') for version in ('b', 'c')]
    case, = scan(tmp_path, ['T2'], 'T2', layout=layout, reviewable=True)['cases']
    assert case['masks'][0]['eligible'] == candidates
    with pytest.raises(ValueError, match='人工对应'):
        review(tmp_path, case, mask, wrong, layout)
    chosen = review(tmp_path, case, mask, candidates[0], layout)
    assert chosen['masks'][0]['state'] == 'ok'
    assert preview(tmp_path, candidates[0], mask, layout=layout)['overlay']


def test_alias_and_role_folders_are_not_subject_boundaries(tmp_path):
    rules = {'caseLevel': 0, 'aliases': {'dark': 'T2'}, 'maskTokens': ['轮廓']}
    image = put(tmp_path, 'HGG/甲病例/images/dark/volume.nii')
    mask = put(tmp_path, 'HGG/甲病例/轮廓/T2/volume.nii')
    case, = scan(tmp_path, ['T2'], 'T2', layout=rules)['cases']
    assert case['masks'][0]['image'] == image
    assert preview(tmp_path, image, mask, layout=rules)['overlay']


def test_mixed_dot_and_underscore_acquisition_codes_support_review_and_preview(tmp_path):
    images = [put(tmp_path, f'A001_样例/000123_T2_{v}.nii.gz') for v in ('a', 'b')]
    mask = put(tmp_path, 'A001_样例/000123.T2_mask.nii.gz')
    case, = scan(tmp_path, ['T2'], 'T2', reviewable=True)['cases']
    assert case['id'] == 'A001_样例' and case['masks'][0]['eligible'] == images
    for image in images:
        chosen = review(tmp_path, case, mask, image)
        assert not issues(chosen) and chosen['masks'][0]['state'] == 'ok'
        assert preview(tmp_path, image, mask)['overlay']


def test_review_of_one_mask_does_not_hide_another_linked_version(tmp_path):
    first, second = [put(tmp_path, f'P006/T2_{v}.nii') for v in ('a', 'b')]
    put(tmp_path, 'P006/T2_a_mask.nii')
    mask = put(tmp_path, 'P006/T2_mask.nii')
    case, = scan(tmp_path, ['T2'], 'T2', reviewable=True)['cases']
    different = review(tmp_path, case, mask, second)
    assert {m['image'] for m in different['masks']} == {first, second}
    assert issues(different) == {'multiple_images'}
    same = review(tmp_path, case, mask, first)
    assert issues(same) == {'multiple_masks'}


@pytest.mark.parametrize('when', ['during', 'after'])
def test_review_rejects_replaced_mask_even_before_scan_completes(tmp_path, when):
    image = put(tmp_path, 'P006/T2_a.nii')
    put(tmp_path, 'P006/T2_b.nii')
    mask = put(tmp_path, 'P006/T2_mask.nii')

    def replace(done, total):
        if done == total:
            (tmp_path / mask).write_bytes(b'replaced')

    if when == 'during':
        with pytest.raises(ValueError, match='已变化'):
            scan(tmp_path, ['T2'], 'T2', progress=replace, reviewable=True)
    else:
        case, = scan(tmp_path, ['T2'], 'T2', reviewable=True)['cases']
        replace(1, 1)
        with pytest.raises(ValueError, match='已变化'):
            review(tmp_path, case, mask, image)
