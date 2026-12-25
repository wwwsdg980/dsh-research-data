"""Host-only JSON-lines worker. Source files stay read-only, the local library is separate."""
import sys
import csv
import io
import json
import os
import stat
from dataclasses import dataclass, field
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scan import probe_layout, review_group, scan
from preview import preview, review_preview
from ra_core import check_root, ensure_unlinked, file_stamp, member
from clinical_tables import CLINICAL_NAMES, DICOM_KEYS, SITE_LABELS, scope_columns, scoped_key

ROSTER_ID_COLUMNS = ('case_id', '研究编号', '病例编号', 'id')
ID_COLUMNS = ROSTER_ID_COLUMNS + ('patient_id',)
KNOWN_LABELS = {'label', 'group', 'outcome', 'class', '标签', '分组', '组别', '结局', '分类', '分型'}
EMPTY_LABELS = {'', 'na', 'n/a', 'null', 'nan', 'none', '缺失', '未填'}
ROSTER_NAMES = {'expected', '应收名单'}
TABLE_NAMES = ROSTER_NAMES | SITE_LABELS
MAX_EXTRA_CSV = 8
MAX_EXTRA_BYTES = 1024 * 1024
MAX_TOTAL_BYTES = 4 * MAX_EXTRA_BYTES


@dataclass
class _TableEvidence:
    """Worker-local cells for checking conflicts and selecting binary columns."""
    id_column: str = ''
    stamp: list = field(default_factory=list)
    values: dict = field(default_factory=dict)
    scoped: bool = False
    prefix: str = ''
    sheet: str = ''
    lines: dict = field(default_factory=dict)
    scopes: dict = field(default_factory=dict)

    def binary_columns(self, fields):
        indices = []
        for j, name in enumerate(fields):
            if name.casefold() in ('label', '标签'):
                cells = {row[j] for row in self.values.values() if row[j] is not None}
                if cells and cells <= {'0', '1'}:
                    indices.append(j)
        return indices


def _csv_rows(source, info, *, strict, limit):
    with source.open('rb') as stream:
        if not os.path.samestat(info, os.fstat(stream.fileno())):
            raise ValueError("病例表已变化，请重新盘点。")
        content = stream.read(limit + 1)
        if len(content) != info.st_size or os.fstat(stream.fileno()).st_mtime_ns != info.st_mtime_ns:
            raise ValueError("病例表已变化，请重新盘点。")
    try:
        text = content.decode('utf-8-sig')
    except UnicodeDecodeError:
        text = content.decode('gb18030')
    return csv.reader(io.StringIO(text, newline=''), strict=strict)


def read_roster(root, name, label_column='', *, automatic=False, evidence=None, candidate=False):
    if not name:
        if label_column:
            raise ValueError("检查病例标签时请指定应收名单。")
        return None, [], {}
    if (Path(name).name != name or any(c in name for c in r'/\:')
            or Path(name).suffix.lower() not in ('.csv', '.xlsx')):
        raise ValueError("请输入数据目录下的 .csv 或 .xlsx 文件名。")
    source = root / name
    try:
        info = ensure_unlinked(source)
    except (OSError, ValueError):
        raise ValueError("未找到名单。请将名单放在所选目录的第一层，并核对文件名。") from None
    if not stat.S_ISREG(info.st_mode) or source.resolve().parent != root:
        raise ValueError("未找到名单。请将名单放在所选目录的第一层，并核对文件名。")
    if info.st_size > 5 * 1024 * 1024:
        raise ValueError("名单超过 5 MB，请仅保留研究编号列。")
    if candidate and (source.suffix.casefold() != '.csv' or info.st_size > MAX_EXTRA_BYTES):
        raise ValueError("仅核对小型 CSV。")
    if evidence is not None:
        evidence.stamp = file_stamp(source)
    book = None
    try:
        if source.suffix.lower() == '.xlsx':
            from openpyxl import load_workbook
            from zipfile import ZipFile
            with ZipFile(source) as z:
                if sum(m.file_size for m in z.infolist()) > 40 * 1024 * 1024:
                    raise ValueError("解压后名单过大，请导出 CSV。")
            book = load_workbook(source, read_only=True, data_only=True, keep_links=False)
            rows = iter(book.worksheets[0].values)
        else:
            rows = _csv_rows(source, info, strict=automatic,
                             limit=MAX_EXTRA_BYTES if candidate else 5 * 1024 * 1024)
        fields = [str(cell or '').strip() for cell in next(rows, [])]
        header = [s.lower() for s in fields]
        if candidate and len(header) > 128:
            raise ValueError("候选表列数过多。")
        scoped = evidence is not None and evidence.scoped
        allow_dicom = automatic and scoped and source.stem.casefold() not in ROSTER_NAMES
        keys = ID_COLUMNS + DICOM_KEYS if allow_dicom else ID_COLUMNS
        col = next((header.index(c) for c in keys if c in header), None)
        # Never treat a name column as a roster or an assignment key. This
        # second kind of table can only veto a conflicting ID-based match.
        if col is None and candidate and evidence is not None and 'patient_name' in header:
            col = header.index('patient_name')
        if col is None:
            raise ValueError("名单首行需含 case_id、patient_id、研究编号、病例编号或 ID 列。")
        # Named tables keep the original research-ID precedence if they also
        # carry patient_id. Unfamiliar CSVs must have one unambiguous key.
        if header[col] in DICOM_KEYS and sum(c in DICOM_KEYS for c in header) != 1:
            raise ValueError("病例表中的 DICOM PatientID 列不唯一。")
        unique_keys = keys if candidate else ROSTER_ID_COLUMNS
        if automatic and sum(c in unique_keys for c in header) > 1:
            raise ValueError("无法确定唯一的研究编号列。")
        if header.count(header[col]) != 1:
            raise ValueError("名单包含重复的编号列。")
        wanted = {label_column.strip().lower()} if label_column else KNOWN_LABELS
        indices = [j for j, h in enumerate(header) if h in wanted and j != col and h]
        if label_column and not indices:
            raise ValueError("找不到指定的标签列，请核对名单表头。")
        if any(header.count(header[j]) != 1 for j in indices):
            raise ValueError("名单包含重名的标签列，请先核实表头。")
        if candidate and not indices:
            raise ValueError("没有标准标签列。")
        if evidence is not None:
            evidence.id_column = header[col]
            evidence.sheet = book.worksheets[0].title if book is not None else ''
        columns = scope_columns(header) if scoped else (None, None)
        seen, ids, present = set(), [], {}
        for i, row in enumerate(rows, 2):
            if i > 10001:
                raise ValueError("名单最多支持 10,000 行。")
            if not any(value is not None and str(value).strip() for value in row):
                continue
            if candidate and len(row) > len(header):
                raise ValueError("候选表列数不一致。")
            v = row[col] if len(row) > col else None
            key = str(v).strip() if v is not None else ''
            if not key or len(key) > 128 or not key.isprintable():
                raise ValueError(f"名单第 {i} 行的编号为空或不规范。")
            if scoped:
                key, scope = scoped_key(key, row, columns, evidence.prefix)
                evidence.scopes[key] = scope
            if key in seen:
                raise ValueError(f"名单第 {i} 行有重复编号。请使用每次检查唯一的编号。")
            seen.add(key)
            ids.append(key)
            # Zero and False are valid outcomes. The public return value is
            # still presence only, even if the local worker needs to compare.
            cells = [str(row[j]).strip() if j < len(row) and row[j] is not None else '' for j in indices]
            cells = [value if value.lower() not in EMPTY_LABELS else None for value in cells]
            present[key] = [v is not None for v in cells]
            if evidence is not None:
                evidence.values[key] = cells
                evidence.lines[key] = i
        if not ids:
            raise ValueError("名单没有可用的编号。")
        return ids, [fields[j] for j in indices], present
    except ImportError as exc:
        raise ValueError("缺少 XLSX 依赖 openpyxl，请先安装 requirements.txt。") from exc
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("读取名单失败，请检查编码、Excel 格式和列名。") from exc
    finally:
        if book is not None:
            book.close()

def roster(root, name):
    return read_roster(root, name)[0]


def discover_table(root, column, notes, *, fallback=None, evidence=None):
    """Resolve named tables first. Defer unfamiliar CSVs until we know the case IDs."""
    empty = ('', False, None, [], {})
    candidates = []
    extra = []
    size = 0
    other = False
    try:
        for entry in root.iterdir():
            if entry.suffix.casefold() not in {'.csv', '.xlsx'}:
                continue
            try:
                info = ensure_unlinked(entry)
            except (OSError, ValueError):
                continue
            if not stat.S_ISREG(info.st_mode):
                continue
            if (entry.stem.casefold() in TABLE_NAMES or
                    (evidence and evidence.scoped and entry.stem.casefold() in CLINICAL_NAMES)):
                candidates.append(entry)
                if len(candidates) > 1:
                    notes.append("发现多个候选病例表，未自动读取。请指定需要核对的名单文件名。")
                    return empty
            else:
                other = True
                if (fallback is not None and not column and entry.suffix.casefold() == '.csv'
                        and not entry.name.startswith(('.', '~$')) and 0 < info.st_size <= MAX_EXTRA_BYTES
                        and len(extra) <= MAX_EXTRA_CSV):
                    extra.append(entry.name)
                    size += info.st_size
        if not candidates:
            if len(extra) > MAX_EXTRA_CSV or size > MAX_TOTAL_BYTES:
                notes.append("目录第一层 CSV 数量或大小超出自动核对范围，请指定需要的表格。")
            elif extra:
                fallback.extend(sorted(extra))
            elif other:
                notes.append("目录第一层有其他表格，未自动读取。需要核对时请指定名单文件名。")
            return empty
        candidate = candidates[0]
        ids, fields, present = read_roster(root, candidate.name, column, automatic=True, evidence=evidence)
        # Apply the scan's ID rules here so a bad automatic match never aborts inventory.
        if any(key.startswith(('/', '\\')) or ':' in key or '..' in key.split('/') for key in ids):
            raise ValueError("无效编号")
        is_roster = candidate.stem.casefold() in ROSTER_NAMES
        if not is_roster and not fields:
            notes.append("病例表中未识别出标签列。需要核对时请指定名单文件名和标签列名。")
        return candidate.name, is_roster, ids, fields, present
    except (OSError, ValueError):
        notes.append("候选病例表无法核对，已继续盘点影像。请检查表格格式并指定名单文件名。")
        return empty


def _match_csv(root, names, cases, notes, *, scoped=False, index=None):
    """A root CSV may annotate exact existing group IDs, never create expected groups."""
    empty = ('', [], {}, None)
    # This attaches to the inventory group, not a person inferred from a DICOM
    # header. An identity conflict remains a blocker for any image pairing.
    received = {row['id'] for row in cases if not row.get('absent') and row['id'] != '未分组'}
    if not received:
        return empty
    selected = None
    assigned = {}
    checks = []
    for name in names:
        evidence = _TableEvidence(scoped=scoped)
        try:
            ids, fields, present = read_roster(root, name, automatic=True, candidate=True, evidence=evidence)
        except (OSError, ValueError):
            continue
        if any(key.startswith('/') or '\\' in key or ':' in key or '..' in key.split('/') for key in ids):
            continue
        if index and evidence.id_column != 'patient_name':
            targets = {key: match[0] for key in ids if (match := index.resolve(evidence, key))
                       and match[0] in received}
        else:
            targets = {key: key for key in received.intersection(ids)}
        matched = targets.keys()
        if not matched:
            continue
        # A name-only table cannot supply values, fill in missing data or
        # confirm identity. Compare only literal keys already in the scan.
        columns = ['label' if f.casefold() == '标签' else f.casefold() for f in fields]
        if len(columns) != len(set(columns)):
            continue
        cells = {(targets[key], col): value for key in matched for col, value in zip(columns, evidence.values[key])}
        if evidence.id_column == 'patient_name':
            checks.append(cells)
            continue
        if selected is not None:
            if cells != assigned:
                notes.append("多份 CSV 的编号覆盖或标签值不一致，未自动关联。请核对后指定表格。")
                return empty
            continue
        selected = name, fields, {key: present[key] for key in matched}, evidence
        assigned = cells
    if selected is None:
        notes.append("目录第一层未找到可按编号精确匹配的 CSV 标签表。需要时请指定表格。")
        return empty
    for check in checks:
        if any(v is not None and assigned.get(k) is not None and assigned[k] != v for k, v in check.items()):
            notes.append("不同 CSV 在相同编号上的标签值冲突，未自动关联。请核对后指定表格。")
            return empty
    return selected


def run(arg, progress=None):
    if arg['op'] == 'library':
        from library import library
        return library(arg)
    if arg['op'] in ('sourceIndex', 'verifyMembers'):
        from source_index import source_index, verify_members
        return source_index(arg, progress) if arg['op'] == 'sourceIndex' else verify_members(arg)
    if arg.get('sourceIndex') is not None:
        from source_index import virtual_root
        root = virtual_root(arg['sourceIndex'])
        if arg['op'] == 'scan':
            from dataset_scan import dataset_scan
            return dataset_scan(root, arg, progress)
        if arg['op'] == 'results':
            from dataset_results import inspect_results
            return inspect_results(root, arg)
    else:
        root = check_root(Path(arg['root']))
    if isinstance(root, Path) and (not root.is_dir() or root.parent == root):
        raise ValueError("请选择具体的数据文件夹。")
    if arg['op'] == 'layout':
        return probe_layout(root, arg.get('tableHints') is True, compact=arg.get('compactDicom') is True,
                            notify=progress if arg.get('progress') else None)
    if arg['op'] == 'review':
        return review_group(root, arg)
    if arg['op'] == 'reviewPreview':
        return review_preview(root, arg)
    if arg['op'] == 'preview':
        return preview(root, arg['image'], arg.get('mask') or '', arg.get('index'),
                       arg.get('reviewOffset'), layout=arg.get('layout'),
                       stack_key=arg.get('stackKey'), dicom_key=arg.get('dicomKey'),
                       label_value=arg.get('labelValue'))
    if arg.get('recordEvidence') is True and arg.get('localIdentity') is True:
        from dataset_scan import local_scan
        return local_scan(root, arg, progress)
    name, column = arg.get('manifest') or '', arg.get('labelColumn', '')
    notes = []
    fallback = []
    local = arg.get('localIdentity') is True
    evidence = _TableEvidence() if local else None
    if arg.get('discover') is True and not name:
        name, is_roster, ids, fields, present = discover_table(root, column, notes,
                                                                fallback=fallback, evidence=evidence)
    else:
        ids, fields, present = read_roster(root, name, column, evidence=evidence)
        is_roster = ids is not None
    record = arg.get('recordEvidence') is True
    data = scan(root, arg.get('required', []), arg.get('maskFor', ''), ids if is_roster else None,
                choices=arg.get('choices') or {}, manifest=name, layout=arg.get('layout'),
                expected_layout_hash=arg.get('expectedLayoutHash'), progress=progress,
                reviewable=arg.get('reviewable') is True, local_identity=local, record_evidence=record)
    if fallback:
        name, fields, present, evidence = _match_csv(root, fallback, data['cases'], notes)
        ids = list(present)
    if record and name and evidence:
        if evidence.stamp != file_stamp(member(root, name)):
            raise ValueError('盘点时病例表发生变化，请重新盘点。')
        data['tableStamp'] = evidence.stamp
    binary = evidence.binary_columns(fields) if local and evidence and fields else []
    data['manifestName'] = name
    data['isRoster'] = is_roster
    data['expectedCount'] = len(ids) if is_roster else None
    data['labelFields'] = fields
    data['labelCount'] = 0
    data['warnings'].extend(notes)
    if ids:
        if fields and any(r.get('identityConflict') and r['id'] in present for r in data['cases']):
            data['warnings'].append("部分标签仅按清单编号匹配，组内患者身份仍有冲突，请勿据此认定患者归属。")
        for row in data['cases']:
            if is_roster:
                row['outsideRoster'] = row['id'] not in present
            if fields and row['id'] in present:
                data['labelCount'] += 1
                row['tableLabels'] = present[row['id']]
                if binary:
                    row['tableValues'] = [value if j in binary else None
                                          for j, value in enumerate(evidence.values[row['id']])]
                missing = [f for f, ok in zip(fields, row['tableLabels']) if not ok]
                if missing:
                    row['issues'].append({'code': 'missing_label',
                                          'message': '病例表缺少填写值：' + '、'.join(missing)})
            if is_roster and row['outsideRoster'] and not any('名单' in x['message'] for x in row['issues']):
                row['issues'].append({'code': 'extra_case', 'message': '应收名单外的资料，请确认编号。'})
    return data

def report_progress(done, total, **fields):
    print(json.dumps({'progress': {'done': done, 'total': total, **fields}}), flush=True)


if __name__ == '__main__':
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    for line in sys.stdin:
        try:
            arg = json.loads(line)
            answer = run(arg, progress=report_progress if arg.get('progress') else None)
            print(json.dumps({'value':answer}, ensure_ascii=False, allow_nan=False), flush=True)
        except Exception as e:
            msg = str(e) if isinstance(e, ValueError) else "读取失败，请检查所选目录或文件格式。"
            print(json.dumps({'error':msg[:220]}, ensure_ascii=False), flush=True)
