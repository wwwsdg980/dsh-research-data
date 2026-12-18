"""Case-table completeness uses only synthetic records and never returns the values."""
import json
import shutil
import sys
from pathlib import Path

import pytest
from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import read_roster, run

DEMO = Path(__file__).resolve().parents[2] / 'demo-data'


def inspect(root, name, column=''):
    return run(dict(op='scan', root=str(root), required=[], maskFor='',
                    manifest=name, labelColumn=column))


def test_csv_presence_is_per_field_and_preserves_text_zero(tmp_path):
    table = tmp_path / '评分.csv'
    table.write_text(
        '研究编号, Group ,结局,备注\n'
        '0001,A,0,\n'
        '0002,B, N/A ,0\n'
        '0003,    ,secret-outcome,irrelevant\n'
        '0004,未填\n', encoding='utf-8-sig')
    ids, fields, labels = read_roster(tmp_path, table.name)
    assert ids == ['0001', '0002', '0003', '0004']
    assert fields == ['Group', '结局']
    assert labels == {'0001': [True, True], '0002': [True, False],
                      '0003': [False, True], '0004': [False, False]}
    assert all(type(flag) is bool for flags in labels.values() for flag in flags)
    assert read_roster(tmp_path, table.name, 'gRoUp')[1:] == (
        ['Group'], {k: [v[0]] for k, v in labels.items()})


def test_xlsx_numeric_zero_and_false_are_filled_but_blanks_are_missing(tmp_path):
    book = Workbook()
    table = tmp_path / '终点.xlsx'
    book.active.append(['ID', 'Responder', 'Class'])
    for i, value in enumerate([0, False, True, None, 'NULL', ' NaN ', '缺失', ' ']):
        book.active.append([f'{i:03}', value, 'unused'])
    book.save(table)
    book.close()
    report = inspect(tmp_path, table.name, 'Responder')
    assert report['labelFields'] == ['Responder']
    assert [r['tableLabels'] for r in report['cases']] == [[True]] * 3 + [[False]] * 5
    for i, row in enumerate(report['cases']):
        codes = {issue['code'] for issue in row['issues']}
        assert codes == ({'absent_case'} if i < 3 else {'absent_case', 'missing_label'})
    assert 'unused' not in json.dumps(report)


def test_named_labels_do_not_turn_an_unlisted_case_into_a_missing_label(tmp_path):
    for case in ['P001', 'P002']:
        shutil.copytree(DEMO / case, tmp_path / case)
    table = tmp_path / 'labels.csv'
    table.write_text('case_id,标签,随访终点\nP001,,private-example\nP009,A,\n', encoding='utf-8')
    report = inspect(tmp_path, table.name, '随访终点')
    rows = {case['id']: case for case in report['cases']}
    assert report['labelFields'] == ['随访终点']
    assert report['expectedCount'] == 2
    assert rows['P001']['tableLabels'] == [True] and not rows['P001']['issues']
    assert rows['P002']['outsideRoster'] and not rows['P002'].get('tableLabels')
    assert [i['code'] for i in rows['P002']['issues']] == ['extra_case']
    assert rows['P009']['absent'] and rows['P009']['tableLabels'] == [False]
    assert {i['code'] for i in rows['P009']['issues']} == {'absent_case', 'missing_label'}
    assert 'private-example' not in json.dumps(report)


def test_label_column_resolution_requires_an_unambiguous_non_id_field(tmp_path):
    table = tmp_path / 'spec.csv'
    table.write_text('case_id,Notes\nP001,ignore-me\n', encoding='utf-8')
    assert inspect(tmp_path, table.name)['labelFields'] == []
    for field in ['case_id', 'unknown']:
        with pytest.raises(ValueError, match='标签列'):
            read_roster(tmp_path, table.name, field)
    with pytest.raises(ValueError, match='名单'):
        read_roster(tmp_path, '', 'label')
    table.write_text('case_id,Label, LABEL \nP001,A,B\n', encoding='utf-8')
    for field in ['', 'label']:
        with pytest.raises(ValueError, match='重名'):
            read_roster(tmp_path, table.name, field)
