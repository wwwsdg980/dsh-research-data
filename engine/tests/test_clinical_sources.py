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
