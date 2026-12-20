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


def test_unfamiliar_csv_uses_patient_id_and_only_exposes_binary_labels_locally(batch):
    (batch / 'a.csv').write_text('patient_name,label\nP002,1\nP001,0\n', encoding='utf-8')
    (batch / 'b.csv').write_text(
        'Patient_ID,group,Label,outcome,notes\n'
        'P001,control,0,secret-outcome,private\nP002,case,1,,data\nP009,A,1,unknown,\n',
        encoding='utf-8-sig')
    for local in (False, True):
        data = inspect(batch, localIdentity=local)
        assert data['manifestName'] == 'b.csv' and data['labelFields'] == ['group', 'Label', 'outcome']
        assert not data['isRoster'] and data['expectedCount'] is None and data['labelCount'] == 2
        assert [c['id'] for c in data['cases']] == ['P001', 'P002']
        first, second = data['cases']
        assert first['tableLabels'] == [True, True, True]
        assert second['tableLabels'] == [True, True, False] and issues(second) == {'missing_label'}
        if local:
            assert first['tableValues'] == [None, '0', None]
            assert second['tableValues'] == [None, '1', None]
        else:
            assert all('tableValues' not in c for c in data['cases'])
        public = json.dumps(data)
        assert not any(word in public for word in ['P009', 'secret-outcome', 'control', 'private', 'a.csv'])


@pytest.mark.parametrize('other_key', ['patient_id', 'patient_name'])
def test_disagreement_on_exact_ids_vetoes_a_match_but_never_joins_by_name(batch, other_key):
    (batch / 'one.csv').write_text('patient_id,label\nP001,0\nP002,1\n')
    (batch / 'two.csv').write_text(f'{other_key},标签\nP002,1\nP001,1\n', encoding='utf-8')
    data = inspect(batch, localIdentity=True)
    assert data['labelCount'] == 0 and data['manifestName'] == '' and data['labelFields'] == []
    assert any('冲突' in w or '不一致' in w for w in data['warnings'])
    assert all('tableLabels' not in c and 'tableValues' not in c for c in data['cases'])
    assert not data['isRoster'] and len(data['cases']) == 2


def test_never_fills_a_blank_or_assigns_a_case_from_patient_name(batch):
    (batch / 'names.csv').write_text('patient_name,label\nP001,1\nP002,1\n')
    assert inspect(batch)['labelCount'] == 0
    (batch / 'keys.csv').write_text('patient_id,label\nP001,\np002,0\n002,0\nP002/visit1,1\n')
    data = inspect(batch, localIdentity=True)
    assert data['labelCount'] == 1
    first, second = data['cases']
    assert first['tableLabels'] == [False] and first['tableValues'] == [None]
    assert 'tableLabels' not in second and 'tableValues' not in second


def test_whole_column_must_be_binary_even_outside_the_matched_ids(batch):
    (batch / 'results.csv').write_text('patient_id,label,outcome\nP001,0,1\nP002,1,0\nP003,private,0\n')
    data = inspect(batch, localIdentity=True)
    assert data['labelCount'] == 2
    assert all('tableValues' not in c for c in data['cases'])
    assert 'private' not in json.dumps(data)


def test_standard_and_explicit_tables_still_take_precedence_over_csv_inference(batch):
    source = batch / 'subject-data.csv'
    source.write_text('patient_id,标签\nP001,0\nP002,1\n', encoding='gb18030')
    assert inspect(batch, discover=False)['labelCount'] == 0
    (batch / 'labels.csv').write_text('case_id,label\nP001,1\n')
    named = inspect(batch, localIdentity=True)
    assert named['manifestName'] == 'labels.csv' and named['labelCount'] == 1
    assert named['cases'][0]['tableValues'] == ['1']
    (batch / 'labels.csv').write_text('bad_header,label\nP002,0\n')
    assert inspect(batch)['labelCount'] == 0
    explicit = inspect(batch, manifest=source.name, localIdentity=True)
    assert explicit['isRoster'] and explicit['expectedCount'] == 2
    assert [c['tableValues'] for c in explicit['cases']] == [['0'], ['1']]


def test_group_labels_never_override_conflicting_dicom_identities_or_join_by_header(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(DEMO.parent / 'tests'))
    import pydicom
    from dsh_dicom_fixture import write_series

    folder = tmp_path / 'P001' / '1.2.34.6'
    write_series(folder, '1', 'CT', shifted=False)
    write_series(tmp_path / 'P002' / '1.2.34.7', '2', 'CT', shifted=False)
    changed = folder / 'slice1.dcm'
    ds = pydicom.dcmread(changed)
    ds.PatientID = 'ANOTHER_PATIENT'
    ds.save_as(changed)
    (tmp_path / 'targets.csv').write_text('patient_id,label\nP001,0\nLOCAL_PATIENT_ONLY,1\n')
    data = inspect(tmp_path, localIdentity=True, layout={'caseLevel': 1})
    first, second = data['cases']
    assert first['id'] == 'P001' and first['tableValues'] == ['0']
    assert first['identityConflict'] and 'identity_conflict' in issues(first)
    assert not any(image['usable'] for image in first['images'])
    assert not any(mask.get('dicomImage') for mask in first['masks'])
    assert any('患者身份仍有冲突' in note for note in data['warnings'])
    assert second['patientId'] == 'LOCAL_PATIENT_ONLY' and 'tableLabels' not in second
    assert data['labelCount'] == 1


def test_named_case_id_is_not_shadowed_by_a_supplementary_patient_id(batch):
    (batch / 'labels.csv').write_text('case_id,patient_id,label\nP001,P002,1\n')
    first, second = inspect(batch, localIdentity=True)['cases']
    assert first['tableValues'] == ['1'] and 'tableValues' not in second


@pytest.mark.parametrize('content', [
    'patient_id,label\nP001,1\nP001,0\n',
    'patient_id,case_id,label\nP001,P002,1\n',
    'patient_id,label\nP001,1\n../secret,0\n',
    'patient_id,label\nP001,"unfinished\n',
    'patient_id,custom\nP001,1\n',
    'patient_id,label\nP001,0,1\n',
])
def test_nonstandard_csv_discovery_rejects_unreliable_sources(batch, content):
    (batch / 'unfamiliar.csv').write_text(content)
    data = inspect(batch)
    assert data['labelCount'] == 0 and data['manifestName'] == ''
    assert len(data['cases']) == 2 and 'unfamiliar' not in json.dumps(data)


def test_nonstandard_csv_is_bounded_to_unlinked_small_files_in_the_root(batch, monkeypatch):
    linked = batch / 'copy.csv'
    original = cli.ensure_unlinked

    def guard(path):
        if path == linked:
            raise ValueError('reparse point')
        return original(path)

    def forbidden(*args, **kwargs):
        pytest.fail('CSV should not be opened')

    monkeypatch.setattr(cli, 'ensure_unlinked', guard)
    monkeypatch.setattr(cli, 'read_roster', forbidden)
    for path in [linked, batch / 'P001' / 'data.csv', batch / '.hidden.csv', batch / '~$temp.csv']:
        path.write_text('patient_id,label\nP001,1\n')
    (batch / 'huge.csv').write_bytes(b'x' * (cli.MAX_EXTRA_BYTES + 1))
    assert inspect(batch)['labelCount'] == 0
    for i in range(cli.MAX_EXTRA_CSV + 1):
        (batch / f'candidate-{i}.csv').write_text('patient_id,label\nP001,1\n')
    assert any('超出' in note for note in inspect(batch)['warnings'])
