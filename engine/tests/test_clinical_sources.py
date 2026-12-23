"""Local source evidence for multi-site studies. No real patients or model calls."""
from pathlib import Path
import sys
from uuid import uuid4

import openpyxl
import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import run


def row(root, key):
    folder = root / key
    folder.mkdir(parents=True, exist_ok=True)
    (folder / 'T2.nii').touch()


def collect(root, saved=False, **layout):
    params = dict(op='scan', root=str(root), localIdentity=True, recordEvidence=True,
                  reviewable=True, discover=True, layout={'caseLevel': 2, 'labelLevel': 0, **layout})
    if saved:
        sources = [dict(root=str(root), id=str(uuid4()), kind='base')]
        inventory = run(dict(op='sourceIndex', sources=sources))
        for f in inventory['files']:
            f.update(logical=f['path'], status='table' if f['format'] == 'table' else 'active')
        params['sourceIndex'] = {**inventory, 'sources': sources}
    d = run(params)
    return d, {c['id']: c for c in d['cases']}


@pytest.mark.parametrize('saved', [False, True])
def test_center_and_visit_are_part_of_join_key(tmp_path, saved):
    for key in ['中心甲/P001/visit1', '中心甲/P001/visit2', '中心乙/P001/visit1', '中心乙/P001/visit2']:
        row(tmp_path, key)
    (tmp_path / 'labels.csv').write_text(
        'site,case_id,visit,label,patient_name\n中心甲,P001,visit1,0,private\n中心乙,P001,visit1,1,private\n'
        '中心甲,P001,visit2,,private\n中心乙,P0001,visit2,1,private\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved)
    assert d['labelCount'] == 3 and d['unmatchedTableRows'] == 1
    assert cases['中心甲/P001/visit1']['tableValues'] == ['0']
    assert cases['中心甲/P001/visit2']['tableValues'] == [None]
    assert cases['中心乙/P001/visit1']['tableValues'] == ['1']
    assert 'tableValues' not in cases['中心乙/P001/visit2']
    assert 'private' not in str(cases)


@pytest.mark.parametrize('saved', [False, True])
def test_center_sheet_scope_and_conflict_provenance(tmp_path, saved):
    for site in ['西区医院', '东区医院']:
        row(tmp_path, site+'/P001')
    (tmp_path / 'labels.csv').write_text('中心,病例编号,label\n西区医院,P001,1\n东区医院,P001,0\n', encoding='utf-8')
    book = openpyxl.Workbook()
    sheet = book.active
    sheet.title = '研究标签'
    sheet.append(['case_id', 'label'])
    sheet.append(['P001', 0])
    book.save(tmp_path / '西区医院' / '病例表.xlsx')
    d, cases = collect(tmp_path, saved)
    assert d['tableCount'] == 2
    west, east = cases['西区医院/P001'], cases['东区医院/P001']
    assert west['labelConflicts'] == ['label'] and west['tableValues'] == [None]
    assert east['tableValues'] == ['0'] and east['center'] == '东区医院'
    assert [r['values'] for r in west['cellEvidence']] == [['1'], ['0']]
    assert west['tableSources'][1]['row'] == 2 and west['tableSources'][1]['sheet'] == '研究标签'
    assert len(east['tableSources']) == 1


def test_no_suffix_matching_or_implicit_center_from_mysterious_directories(tmp_path):
    for site in ('AX', 'BX'):
        row(tmp_path, site+'/P001')
    (tmp_path / 'labels.csv').write_text('case_id,label\nP001,0\n')
    (tmp_path / 'AX' / 'labels.csv').write_text('case_id,label\nP001,1\n')
    d, cases = collect(tmp_path)
    assert d['labelCount'] == 0 and all('center' not in c for c in cases.values())
    d, cases = collect(tmp_path, centerLevel=1)
    assert d['labelCount'] == 1 and cases['AX/P001']['center'] == 'AX'
    assert cases['AX/P001']['tableValues'] == ['1'] and 'tableValues' not in cases['BX/P001']
    assert collect(tmp_path, centerLevel=0)[0]['labelCount'] == 0
    with pytest.raises(ValueError, match="中心"):
        collect(tmp_path, centerLevel=1, labelLevel=1)


def test_nested_table_cannot_escape_scope_or_override_foreign_center(tmp_path):
    for site in ('中心甲', '中心乙'):
        row(tmp_path, site+'/P001')
    (tmp_path / '中心甲' / 'labels.csv').write_text(
        'site,case_id,label\n中心乙,P001,1\n', encoding='utf-8')
    (tmp_path / '中心乙' / 'labels.csv').write_text('case_id,label\n../P001,0\n')
    d, _ = collect(tmp_path)
    assert d['labelCount'] == 0
    assert len([s for s in d['warnings'] if '中心病例表' in s]) == 2


@pytest.mark.parametrize('saved', [False, True])
def test_centers_can_be_declared_on_flat_records_without_merging_collisions(tmp_path, saved):
    for key in ('P007', 'P008', 'P009'):
        row(tmp_path, key)
    (tmp_path / '临床资料.csv').write_text(
        'center,case_id,group\nA,P007,1\nB,P008,0\nA,P009,1\nB,P009,0\nB,P07,0\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved, caseLevel=1)
    assert d['labelCount'] == 2 and d['unmatchedTableRows'] == 3
    assert cases['P007']['center'] == 'A' and cases['P007']['tableValues'] == ['1']
    assert cases['P008']['center'] == 'B' and cases['P008']['tableValues'] == ['0']
    assert 'center' not in cases['P009'] and 'tableValues' not in cases['P009']
    assert cases['P007']['tableSources'][0]['basis'] == 'table_center'
    cleared = collect(tmp_path, saved, caseLevel=1, centerLevel=0)[1]
    assert 'center' not in cleared['P007']


def test_collection_prefix_needs_a_unique_site_and_full_key(tmp_path):
    for key in ('train/中心一/P001', 'test/中心二/P001', 'train/中心二/P001', 'test/中心一/P002'):
        row(tmp_path, key)
    (tmp_path / 'annotations.csv').write_text(
        'site,case_id,label\n中心一,P001,0\n中心二,P001,1\n中心一,P002,1\n', encoding='utf-8')
    d, cases = collect(tmp_path, caseLevel=3, centerLevel=2, splitLevel=1)
    assert d['labelCount'] == 2 and d['unmatchedTableRows'] == 1
    assert cases['train/中心一/P001']['tableValues'] == ['0']
    assert cases['test/中心一/P002']['tableValues'] == ['1']
    assert all('tableLabels' not in c for key, c in cases.items() if '中心二' in key)


@pytest.mark.parametrize('saved', [False, True])
def test_explicit_patientid_needs_a_unique_tag_and_site(tmp_path, saved, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / 'tests'))
    from dsh_dicom_fixture import write_series

    for n, folder in enumerate(('中心甲/CT072', '中心乙/CT033'), 1):
        write_series(tmp_path / folder / ('1.2.34.' + str(n)), str(n), 'CT', shifted=False)
    (tmp_path / 'labels.csv').write_text('PatientID,label\nLOCAL_PATIENT_ONLY,1\n')
    d, cases = collect(tmp_path, saved)
    assert d['labelCount'] == 0 and d['unmatchedTableRows'] == 1
    (tmp_path / 'labels.csv').write_text(
        '中心,PatientID,label\n中心甲,LOCAL_PATIENT_ONLY,0\n中心乙,LOCAL_PATIENT_ONLY,1\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved)
    assert d['labelCount'] == 2
    assert cases['中心甲/CT072']['tableValues'] == ['0']
    assert cases['中心乙/CT033']['tableValues'] == ['1']
    assert cases['中心甲/CT072']['tableSources'][0]['basis'] == 'dicom'
    (tmp_path / 'labels.csv').write_text('patient_id,label\nLOCAL_PATIENT_ONLY,1\n')
    assert collect(tmp_path, saved)[0]['labelCount'] == 0


def test_patientid_is_never_a_study_or_a_name(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / 'tests'))
    from dsh_dicom_fixture import write_series
    for n in (1, 2):
        write_series(tmp_path / 'CT123' / f'visit{n}' / f'1.2.34.{n}', str(n), 'CT', shifted=False)
    (tmp_path / 'clinical.csv').write_text('PatientID,label\nLOCAL_PATIENT_ONLY,1\n')
    assert collect(tmp_path)[0]['labelCount'] == 0
    (tmp_path / 'clinical.csv').write_text(
        'PatientID,visit,label\nLOCAL_PATIENT_ONLY,visit1,0\nCT123,visit2,1\n')
    d, cases = collect(tmp_path)
    assert d['labelCount'] == 1 and d['unmatchedTableRows'] == 1
    assert cases['CT123/visit1']['tableValues'] == ['0']
    assert 'tableLabels' not in cases['CT123/visit2']


@pytest.mark.parametrize('saved', [False, True])
@pytest.mark.parametrize('name', ['临床资料.csv', 'analysis_2024.csv'])
def test_unfamiliar_site_names_supported_by_delivered_keys_in_every_folder(tmp_path, saved, name):
    for site in ('青原', '西岭'):
        for group in ['A01', 'A02', 'A03']:
            row(tmp_path, site+'/'+group)
    (tmp_path / name).write_text('site,case_id,label\n青原,A01,0\n西岭,A01,1\n青原,A02,1\n', encoding='utf-8')
    (tmp_path / '西岭' / 'labels.csv').write_text('case_id,label\nA02,0\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved)
    assert d['centerLevel'] == 1 and d['centerEvidenceGroups'] == 3
    assert d['tableCount'] == 2
    assert cases['西岭/A01']['tableValues'] == ['1']
    assert cases['青原/A01']['tableValues'] == ['0']
    assert cases['西岭/A02']['tableValues'] == ['0']
    assert cases['西岭/A03']['center'] == '西岭'
    assert 'tableValues' not in cases['西岭/A03']
    for override in ({'centerLevel': 0}, {'labelLevel': 1}, {'splitLevel': 1}):
        d, cases = collect(tmp_path, saved, **override)
        assert d['tableCount'] == 1 and not d.get('centerEvidenceGroups')
        assert not cases['西岭/A03'].get('center')


def test_unknown_site_requires_direct_evidence_for_each_folder(tmp_path):
    for key in ('一部/P01', '一部/P02', '二部/P01', '二部/P02'):
        row(tmp_path, key)
    # The second site is listed on a missing row only.
    (tmp_path/'expected.csv').write_text('center,case_id,label\n一部,P01,1\n一部,P02,0\n二部,P001,1\n', encoding='utf-8')
    (tmp_path/'二部'/'labels.csv').write_text('case_id,label\nP02,1\n', encoding='utf-8')
    d, cases = collect(tmp_path)
    assert not d.get('centerLevel') and d['tableCount'] == 1
    assert 'center' not in cases['二部/P02'] and 'tableValues' not in cases['二部/P02']


@pytest.mark.parametrize('saved', [False, True])
def test_conflicting_patient_ids_cannot_make_another_match_look_unique(tmp_path, saved, monkeypatch):
    monkeypatch.syspath_prepend(str(Path(__file__).resolve().parents[2] / 'tests'))
    import pydicom
    from dsh_dicom_fixture import write_series

    for n, folder in enumerate(('中心甲/P01', '中心乙/P02', '中心甲/P03'), 1):
        stack = tmp_path / folder / ('1.2.34.' + str(n))
        write_series(stack, str(n), 'CT', shifted=False)
        changed = [stack / 'slice1.dcm'] if n == 1 else list(stack.glob('*.dcm')) if n == 3 else []
        for path in changed:
            ds = pydicom.dcmread(path)
            ds.PatientID = 'MIXED' if n == 1 else 'OTHER'
            ds.save_as(path)
    table = tmp_path / 'labels.csv'
    table.write_text('PatientID,label\nLOCAL_PATIENT_ONLY,1\nOTHER,0\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved)
    assert cases['中心甲/P01']['identityConflict']
    assert 'tableValues' not in cases['中心乙/P02']
    assert cases['中心甲/P03']['tableValues'] == ['0']
    assert d['unmatchedTableRows'] == 1
    assert 'MIXED' not in str(cases)
    table.write_text('center,PatientID,label\n中心乙,LOCAL_PATIENT_ONLY,1\n', encoding='utf-8')
    d, cases = collect(tmp_path, saved)
    assert cases['中心乙/P02']['tableValues'] == ['1']
    assert d['unmatchedTableRows'] == 0
