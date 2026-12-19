"""Single-user, read-only JSON-lines worker. Receives its root only from the DSH host."""
import sys
import csv
import io
import json
import stat
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scan import probe_layout, review_group, scan
from preview import preview, review_preview
from ra_core import check_root, ensure_unlinked

ID_COLUMNS = ('case_id', '研究编号', '病例编号', 'id')
KNOWN_LABELS = {'label', 'group', 'outcome', 'class', '标签', '分组', '组别', '结局', '分类', '分型'}
EMPTY_LABELS = {'', 'na', 'n/a', 'null', 'nan', 'none', '缺失', '未填'}
ROSTER_NAMES = {'expected', '应收名单'}
TABLE_NAMES = ROSTER_NAMES | {'label', 'labels', '病例表', '分组', '结局', '标签'}


def read_roster(root, name, label_column='', *, automatic=False):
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
            try:
                text = source.read_text(encoding='utf-8-sig')
            except UnicodeDecodeError:
                text = source.read_text(encoding='gb18030')
            rows = csv.reader(io.StringIO(text, newline=''), strict=automatic)
        fields = [str(cell or '').strip() for cell in next(rows, [])]
        header = [s.lower() for s in fields]
        col = next((header.index(c) for c in ID_COLUMNS if c in header), None)
        if col is None:
            raise ValueError("名单首行需含 case_id、研究编号、病例编号或 ID 列。")
        if automatic and sum(c in ID_COLUMNS for c in header) != 1:
            raise ValueError("无法确定唯一的研究编号列。")
        if header.count(header[col]) != 1:
            raise ValueError("名单包含重复的编号列。")
        wanted = {label_column.strip().lower()} if label_column else KNOWN_LABELS
        indices = [j for j, h in enumerate(header) if h in wanted and j != col and h]
        if label_column and not indices:
            raise ValueError("找不到指定的标签列，请核对名单表头。")
        if any(header.count(header[j]) != 1 for j in indices):
            raise ValueError("名单包含重名的标签列，请先核实表头。")
        seen, ids, present = set(), [], {}
        for i, row in enumerate(rows, 2):
            if i > 10001:
                raise ValueError("名单最多支持 10,000 行。")
            if not any(value is not None and str(value).strip() for value in row):
                continue
            v = row[col] if len(row) > col else None
            key = str(v).strip() if v is not None else ''
            if not key or len(key) > 128 or not key.isprintable():
                raise ValueError(f"名单第 {i} 行的编号为空或不规范。")
            if key in seen:
                raise ValueError(f"名单第 {i} 行有重复编号。请使用每次检查唯一的编号。")
            seen.add(key)
            ids.append(key)
            # A zero or False can be a valid outcome. Retain presence, never raw values.
            present[key] = [j < len(row) and row[j] is not None and
                            str(row[j]).strip().lower() not in EMPTY_LABELS for j in indices]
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


def discover_table(root, column, notes):
    """Only inspect first-level filenames until a single trusted table is known."""
    empty = ('', False, None, [], {})
    candidates = []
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
            if entry.stem.casefold() in TABLE_NAMES:
                candidates.append(entry)
                if len(candidates) > 1:
                    notes.append("发现多个候选病例表，未自动读取。请指定需要核对的名单文件名。")
                    return empty
            else:
                other = True
        if not candidates:
            if other:
                notes.append("目录第一层有其他表格，未自动读取。需要核对时请指定名单文件名。")
            return empty
        candidate = candidates[0]
        ids, fields, present = read_roster(root, candidate.name, column, automatic=True)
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


def run(arg, progress=None):
    root = check_root(Path(arg['root']))
    if not root.is_dir() or root.parent == root:
        raise ValueError("请选择具体的数据文件夹。")
    if arg['op'] == 'layout':
        return probe_layout(root)
    if arg['op'] == 'review':
        return review_group(root, arg)
    if arg['op'] == 'reviewPreview':
        return review_preview(root, arg)
    if arg['op'] == 'preview':
        return preview(root, arg['image'], arg.get('mask') or '', arg.get('index'),
                       arg.get('reviewOffset'), layout=arg.get('layout'),
                       stack_key=arg.get('stackKey'), dicom_key=arg.get('dicomKey'))
    name, column = arg.get('manifest') or '', arg.get('labelColumn', '')
    notes = []
    if arg.get('discover') is True and not name:
        name, is_roster, ids, fields, present = discover_table(root, column, notes)
    else:
        ids, fields, present = read_roster(root, name, column)
        is_roster = ids is not None
    data = scan(root, arg.get('required', []), arg.get('maskFor', ''), ids if is_roster else None,
                choices=arg.get('choices') or {}, manifest=name, layout=arg.get('layout'),
                expected_layout_hash=arg.get('expectedLayoutHash'), progress=progress,
                reviewable=arg.get('reviewable') is True, local_identity=arg.get('localIdentity') is True)
    data['manifestName'] = name
    data['isRoster'] = is_roster
    data['expectedCount'] = len(ids) if is_roster else None
    data['labelFields'] = fields
    data['labelCount'] = 0
    data['warnings'].extend(notes)
    if ids:
        for row in data['cases']:
            if is_roster:
                row['outsideRoster'] = row['id'] not in present
            if fields and row['id'] in present:
                data['labelCount'] += 1
                row['tableLabels'] = present[row['id']]
                missing = [f for f, ok in zip(fields, row['tableLabels']) if not ok]
                if missing:
                    row['issues'].append({'code': 'missing_label',
                                          'message': '病例表缺少填写值：' + '、'.join(missing)})
            if is_roster and row['outsideRoster'] and not any('名单' in x['message'] for x in row['issues']):
                row['issues'].append({'code': 'extra_case', 'message': '应收名单外的资料，请确认编号。'})
    return data

def report_progress(done, total):
    print(json.dumps({'progress': {'done': done, 'total': total}}), flush=True)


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
