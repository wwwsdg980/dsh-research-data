"""Optional table discovery. Only synthetic images and fictitious records are used."""
import json
from pathlib import Path
import shutil
import sys

import pytest
from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import cli

DEMO = Path(__file__).resolve().parents[2] / 'demo-data'


@pytest.fixture
def batch(tmp_path):
    for case in ('P001', 'P002'):
        folder = tmp_path / case
        folder.mkdir()
        shutil.copyfile(DEMO / case / 'T2.nii.gz', folder / 'T2.nii.gz')
    return tmp_path


def inspect(root, **params):
    args = dict(op='scan', root=str(root), required=[], maskFor='', discover=True)
    return cli.run({**args, **params})


def issues(case):
    return {item['code'] for item in case['issues']}


@pytest.mark.parametrize('stem', ['label', 'LABELS', '病例表', '分组', '结局', '标签'])
def test_discovered_label_tables_only_annotate_matched_groups(batch, stem):
    name = stem + '.CSV'
    (batch / name).write_text('case_id,group,标签\nP001,0,\nP009,private-value,1\n', encoding='utf-8')
    data = inspect(batch)
    assert data['manifestName'] == name and not data['isRoster']
    assert data['expectedCount'] is None and data['labelCount'] == 1
    assert data['labelFields'] == ['group', '标签']
    assert [c['id'] for c in data['cases']] == ['P001', 'P002']
    first, second = data['cases']
    assert first['tableLabels'] == [True, False]
    assert issues(first) == {'missing_label'}
    assert 'tableLabels' not in second and 'outsideRoster' not in second
    assert not issues(second)
    serialized = json.dumps(data)
    assert 'private-value' not in serialized and 'P009' not in serialized


@pytest.mark.parametrize('stem', ['Expected', '应收名单'])
def test_only_a_roster_creates_absent_and_extra_cases(batch, stem):
    name = stem + '.xlsx'
    book = Workbook()
    book.active.append(['研究编号', '结局'])
    book.active.append(['P001', 0])
    book.active.append(['P009', None])
    book.save(batch / name)
    book.close()
    data = inspect(batch)
    assert data['manifestName'] == name and data['isRoster']
    assert data['expectedCount'] == data['labelCount'] == 2
    first, second, absent = data['cases']
    assert first['tableLabels'] == [True]
    assert issues(second) == {'extra_case'} and 'tableLabels' not in second
    assert absent['absent'] and absent['tableLabels'] == [False]
    assert issues(absent) == {'absent_case', 'missing_label'}


def test_opt_in_and_explicit_roster_precedence(batch):
    (batch / 'labels.csv').write_text('id,custom\nP009,0\n', encoding='utf-8')
    (batch / 'expected.csv').write_text('id\nP008\n', encoding='utf-8')
    disabled = inspect(batch, discover=False)
    assert disabled['manifestName'] == '' and not disabled['isRoster']
    assert disabled['labelCount'] == 0 and disabled['expectedCount'] is None
    manual = inspect(batch, manifest='labels.csv', labelColumn='custom')
    assert manual['manifestName'] == 'labels.csv' and manual['isRoster']
    assert manual['expectedCount'] == manual['labelCount'] == 1
    assert manual['cases'][-1]['id'] == 'P009' and manual['cases'][-1]['absent']
    with pytest.raises(ValueError):
        inspect(batch, manifest='unknown.xlsx')


def test_ambiguous_or_unrelated_tables_are_never_opened(batch, monkeypatch):
    def forbidden(*args, **kwargs):
        pytest.fail('discovery opened a table outside the approved selection')

    monkeypatch.setattr(cli, 'read_roster', forbidden)
    (batch / 'P001' / 'expected.csv').write_text('id\nP003\n')
    nested = inspect(batch)
    assert nested['manifestName'] == '' and not any('指定' in w for w in nested['warnings'])
    other = 'private-labels-copy.xlsx'
    (batch / other).write_bytes(b'none')
    report = inspect(batch)
    assert report['manifestName'] == '' and any('指定' in w for w in report['warnings'])
    assert other not in json.dumps(report)
    for name in ('labels.csv', 'expected.xlsx'):
        (batch / name).write_bytes(b'not opened')
    report = inspect(batch)
    assert len(report['cases']) == 2 and report['manifestName'] == ''
    assert any('多个' in w and '指定' in w for w in report['warnings'])


def test_one_label_table_can_coexist_with_unrelated_files(batch):
    (batch / 'labels.csv').write_text('ID,group\nP002,0\n', encoding='utf-8')
    (batch / 'private.csv').write_text('case_id,group\nP001,A\n', encoding='utf-8')
    data = inspect(batch)
    assert data['manifestName'] == 'labels.csv' and data['labelCount'] == 1
    assert 'private.csv' not in json.dumps(data)
    assert 'tableLabels' not in data['cases'][0]
    assert data['cases'][1]['tableLabels'] == [True]


@pytest.mark.parametrize('name,content', [
    ('expected.csv', 'id\nP001\nP001\n'),
    ('expected.csv', 'id\n../outside\n'),
    ('expected.csv', 'case_id,id,group\nP001,P999,A\n'),
    ('expected.csv', 'id,group\nP009,"open quote\n'),
    ('labels.csv', 'not_an_id,group\nP009,z\n'),
    ('病例表.xlsx', 'not a workbook'),
])
def test_bad_candidate_never_stops_inventory(batch, name, content):
    (batch / name).write_text(content, encoding='utf-8')
    data = inspect(batch)
    assert data['manifestName'] == '' and not data['isRoster']
    assert data['labelCount'] == 0 and data['labelFields'] == []
    assert [c['id'] for c in data['cases']] == ['P001', 'P002']
    assert any('指定' in w for w in data['warnings'])


def test_roster_devoid_of_label_columns_has_no_label_denominator(batch):
    (batch / 'expected.csv').write_text('ID\nP001\nP002\nP003\n')
    data = inspect(batch)
    assert data['expectedCount'] == 3 and data['labelCount'] == 0
    assert data['labelFields'] == [] and data['isRoster']


def test_discovery_skips_linked_tables(batch, monkeypatch):
    # Reproduce a rejected Windows reparse point without requiring symlink privileges.
    candidate = batch / 'expected.csv'
    candidate.write_text('id\nP003\n')
    original = cli.ensure_unlinked

    def guard(p):
        if p == candidate:
            raise ValueError('reparse point')
        return original(p)

    monkeypatch.setattr(cli, 'ensure_unlinked', guard)
    monkeypatch.setattr(cli, 'read_roster', lambda *args: pytest.fail('read a link'))
    data = inspect(batch)
    assert data['manifestName'] == '' and len(data['cases']) == 2
