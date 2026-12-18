"""Input roster coverage. All samples are fictitious."""
import sys
from pathlib import Path

import pytest
from openpyxl import Workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from cli import roster, run


def test_xlsx_first_sheet_and_string_ids(tmp_path):
    f = tmp_path / '名单.xlsx'
    book = Workbook()
    book.active.append(['备注', '研究编号'])
    book.active.append(['样例', '0001'])
    book.active.append(['样例', '0002'])
    book.create_sheet('other').append(['ignored'])
    book.save(f)
    assert roster(tmp_path, f.name) == ['0001', '0002']
    batch = run(dict(op='scan', root=str(tmp_path), required=['CT'], maskFor='', manifest=f.name))
    assert batch['expectedCount'] == 2 and all(c['absent'] for c in batch['cases'])


@pytest.mark.parametrize('name,enc', [('研究编号', 'gb18030'), ('case_id', 'utf-8-sig')])
def test_roster_duplicates_and_encoding(tmp_path, name, enc):
    f = tmp_path / '应收.csv'
    f.write_text(name+'\nP001\nP002\n', encoding=enc)
    assert roster(tmp_path, f.name) == ['P001','P002']
    f.write_text(name+'\nP001\nP001\n', encoding=enc)
    with pytest.raises(ValueError, match='重复'):
        roster(tmp_path, f.name)


def test_roster_rejects_invalid_format(tmp_path):
    f = tmp_path / 'bad.csv'
    f.write_text('not-id\n123\n')
    for invalid in [f.name, '../evil.csv', 'invisible.xlsx', '/etc/passwd', 'x.xls']:
        with pytest.raises(ValueError):
            roster(tmp_path, invalid)
