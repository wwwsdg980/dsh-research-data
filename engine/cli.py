"""Single-user, read-only JSON-lines worker. Receives its root only from the DSH host."""
import sys
import csv
import json
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from scan import scan
from preview import preview
from ra_core import check_root

def roster(root, name):
    if not name:
        return None
    if (Path(name).name != name or any(c in name for c in r'/\:')
            or Path(name).suffix.lower() not in ('.csv', '.xlsx')):
        raise ValueError("请输入数据目录下的 .csv 或 .xlsx 文件名。")
    source = root / name
    if source.is_symlink() or not source.is_file() or source.resolve().parent != root:
        raise ValueError("未找到名单。请将名单放在所选目录的第一层，并核对文件名。")
    if source.stat().st_size > 5 * 1024 * 1024:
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
            rows = csv.reader(text.splitlines())
        header = [str(cell or '').strip().lower() for cell in next(rows, [])]
        col = next((header.index(c) for c in ('case_id', '研究编号', '病例编号', 'id') if c in header), None)
        if col is None:
            raise ValueError("名单首行需含 case_id、研究编号、病例编号或 ID 列。")
        seen, ids = set(), []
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
        if not ids:
            raise ValueError("名单没有可用的编号。")
        return ids
    except ImportError as exc:
        raise ValueError("缺少 XLSX 依赖 openpyxl，请先安装 requirements.txt。") from exc
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError("读取名单失败，请检查编码、Excel 格式和列名。") from exc
    finally:
        if book is not None:
            book.close()

def run(arg):
    root = check_root(Path(arg['root']))
    if not root.is_dir() or root.parent == root:
        raise ValueError("请选择具体的数据文件夹。")
    if arg['op'] == 'preview':
        return preview(root, arg['image'], arg.get('mask') or '', arg.get('index'))
    ids = roster(root, arg.get('manifest'))
    data = scan(root, arg['required'], arg['maskFor'], ids, choices=arg.get('choices') or {}, manifest=arg.get('manifest'))
    data['expectedCount'] = len(ids) if ids is not None else None
    if ids:
        idset = set(ids)
        for row in data['cases']:
            row['outsideRoster'] = row['id'] not in idset
            if row['outsideRoster'] and not any('名单' in x['message'] for x in row['issues']):
                row['issues'].append({'code': 'extra_case', 'message': '应收名单外的资料，请确认编号。'})
    return data

if __name__ == '__main__':
    sys.stdin.reconfigure(encoding='utf-8')
    sys.stdout.reconfigure(encoding='utf-8')
    for line in sys.stdin:
        try:
            arg = json.loads(line)
            answer = run(arg)
            print(json.dumps({'value':answer}, ensure_ascii=False, allow_nan=False), flush=True)
        except Exception as e:
            msg = str(e) if isinstance(e, ValueError) else "读取失败，请检查所选目录或文件格式。"
            print(json.dumps({'error':msg[:220]}, ensure_ascii=False), flush=True)
