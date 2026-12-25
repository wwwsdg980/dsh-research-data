"""Read-only, case-oriented review of local NIfTI and DICOM deliveries.

The candidate matching policy builds on Research Agent imaging_structure.py,
lines 150–232. A case ID is derived from the supplied layout, not a verified
patient identity. No source file is copied, renamed or updated.
"""
from __future__ import annotations

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from functools import partial
from pathlib import Path, PurePosixPath
from collections import Counter, defaultdict
import stat
from time import monotonic
import warnings
import numpy as np

from clinical_tables import CLINICAL_NAMES, SITE_LABELS, patient_reference
from ra_core import (NIFTI_SUFFIX, TIMEPOINT, VirtualRoot, VolumeLimitError, apple_double, check_grid, check_root,
                     check_unlinked_stat, crop_offset,
                     describe, ensure_unlinked, folder_series_identity, labels_of, load_volume, member,
                     series_scope)
from review_pool import review_cases
from dicom_stack import CompanionFile, ViewError, digest, header as _dicom, make_stack
from dicom_overlay import bind_mask
from preflight import (assess_pixels, binary_fingerprint, candidate_name, check_large_candidate,
                       inspect_large_mask, label_intent, tag_phase)
from layout import Layout, series_case
from annotation_names import annotate
from numbered_layers import check_numbered_layer, finish_numbered_layers


def _paths(root, counts, manifest=None, digest=None, empty=None, sidecars=None, tables=None, notify=None):
    stack = [root]
    last = monotonic()
    while stack:
        folder = stack.pop()
        try:
            ensure_unlinked(folder)
            with os.scandir(folder) as files:
                entries = sorted((Path(e.path), e) for e in files)
        except (OSError, ValueError):
            counts["blocked"] += 1
            continue
        for path, entry in entries:
            if notify and monotonic() - last >= 1:
                notify(0, 0, phase='inventory', files=counts['DICOM'] + counts['NIfTI'],
                       emptyFiles=len(empty or ()))
                last = monotonic()
            if manifest and path == root / manifest:
                continue
            try:
                # Windows already returned size, mtime and reparse attributes
                # with the directory page. No per-slice lstat during discovery.
                # Actual opens still re-resolve all components through member().
                meta = check_unlinked_stat(entry.stat(follow_symlinks=False))
            except (ValueError, OSError):
                counts["blocked"] += 1
                continue
            if stat.S_ISDIR(meta.st_mode):
                stack.append(path)
            elif stat.S_ISREG(meta.st_mode):
                name = path.name.lower()
                if (tables is not None and name.endswith((".csv", ".xlsx"))
                        and not name.startswith((".", "~$")) and meta.st_size <= 5 * 1024**2):
                    rel = path.relative_to(root).as_posix()
                    if "/" not in rel or (rel.count("/") <= 10 and path.stem.casefold() in SITE_LABELS | CLINICAL_NAMES):
                        tables.append(rel)
                fmt = ""
                if name.endswith(NIFTI_SUFFIX):
                    fmt = "NIfTI"
                elif name.endswith((".dcm", ".dicom", ".ima")):
                    fmt = "DICOM"
                elif not path.suffix and meta.st_size >= 132:
                    try:
                        with member(root, path.relative_to(root).as_posix()).open("rb") as f:
                            f.seek(128)
                            if f.read(4) == b"DICM":
                                fmt = "DICOM"
                    except (OSError, ValueError):
                        counts["blocked"] += 1
                if fmt or name.startswith("._"):
                    rel = path.relative_to(root).as_posix()
                    # A normal DICOM instance (128-byte preamble + DICM)
                    # gets its companion check at the first full header read.
                    # Placeholders stay in the inventory without being opened.
                    companion = False
                    if meta.st_size >= 4 and (fmt != "DICOM" or meta.st_size < 132 or name.startswith("._")):
                        try:
                            with member(root, rel).open('rb') as stream:
                                companion = apple_double(path.name, meta.st_size, stream.read(26))
                        except (OSError, ValueError):
                            counts["blocked"] += 1
                            continue
                    if companion:
                        if name.startswith("._"):
                            counts["sidecars"] += 1
                            continue
                        if sidecars is not None:
                            sidecars[rel] = fmt
                        if digest is not None:
                            digest.update(f'aux:{meta.st_size}:{meta.st_mtime_ns}:{rel}\0'.encode('utf-8', 'surrogatepass'))
                        continue
                if fmt:
                    counts[fmt] += 1
                    if empty is not None and meta.st_size == 0:
                        empty.add(rel)
                    if digest is not None:
                        digest.update(f'{fmt}:{meta.st_size}:{meta.st_mtime_ns}:{rel}\0'.encode('utf-8', 'surrogatepass'))
                    yield rel, fmt
                else:
                    counts["ignored"] += 1


def _inventory(root, manifest=None, *, fingerprint=False, empty=None, sidecars=None, tables=None, notify=None):
    if isinstance(root, VirtualRoot):
        from source_index import inventory
        return inventory(root, empty, sidecars)
    counts = Counter()
    digest = hashlib.sha256() if fingerprint else None
    files = list(_paths(root, counts, manifest, digest, empty, sidecars, tables, notify))
    if digest is not None:
        digest.update(f'blocked:{counts["blocked"]}'.encode())
    return files, counts, digest.hexdigest() if digest is not None else None


def _companions(sidecars, counts):
    by_type = Counter(sidecars.values())
    dirs = {p.split('/')[0] for p in sidecars if '/' in p}
    return {"sidecars": {"nifti": by_type["NIfTI"], "dicom": by_type["DICOM"],
                         "folders": len(dirs), "other": counts["sidecars"]}}


def _probe_rows(files, empty, compact):
    """Instance numbers cannot identify cases. Weight repeated DICOM folders
    only on the private worker-to-host leg. The inventory hash still includes
    every actual filename, size and nanosecond timestamp in order.
    """
    bins = {}
    for rel, fmt in files:
        zero = rel in empty
        row = {'path': rel, 'format': fmt}
        if zero:
            row['zeroByte'] = True
        if compact and fmt == 'DICOM':
            slot = rel.rpartition('/')[0], zero
            if slot in bins:
                bins[slot]['instances'] += 1
                continue
            row['instances'] = 1
            bins[slot] = row
        yield row


def probe_layout(root, table_hints=False, *, compact=False, notify=None):
    empty, sidecars = set(), {}
    tables = []
    files, counts, fingerprint = _inventory(check_root(root), fingerprint=True, empty=empty, sidecars=sidecars,
                                              tables=tables, notify=notify)
    rows = list(_probe_rows(files, empty, compact and counts['DICOM'] >= 4096))
    rows.extend({'path': rel, 'format': fmt, 'sidecar': True} for rel, fmt in sidecars.items())
    return {'files': rows,
            **(_companions(sidecars, counts) if sidecars else {}),
            **({'tables': table_counts(tables)} if tables and table_hints else {}),
            'blocked': counts['blocked'], 'layoutHash': fingerprint}


def table_counts(tables):
    return {'csv': sum(f.lower().endswith('.csv') for f in tables),
            'xlsx': sum(f.lower().endswith('.xlsx') for f in tables),
            'nested': sum('/' in f for f in tables)}


def _series_rows(root, paths, problems, case, local_identity, rules, empty_folders=None):
    """Read each nonempty header, bound pending I/O, and aggregate errors per case."""
    def read(rel):
        try:
            return _dicom(member(root, rel))
        except CompanionFile:
            return CompanionFile
        except ImportError as exc:
            raise ValueError("缺少 DICOM 依赖 pydicom，请先安装 requirements.txt。") from exc
        except Exception:
            return None

    series, stacks = {}, {}
    frames = defaultdict(list)
    observations = defaultdict(set)
    phases = defaultdict(set)
    study_dates = defaultdict(set)
    conflicts = set()
    incomplete = Counter(empty_folders or {})
    with warnings.catch_warnings(), ThreadPoolExecutor(max_workers=6) as pool:
        warnings.simplefilter("ignore")
        for start in range(0, len(paths), 256):
            batch = paths[start:start+256]
            results = pool.map(read, batch) if len(batch) >= 8 else map(read, batch)
            for rel, result in zip(batch, results):
                if result is CompanionFile:
                    case.setdefault("_companions", []).append(rel)
                    continue
                if result is None:
                    problems["invalidDicom"] += 1
                    incomplete[rel.rpartition('/')[0]] += 1
                    continue
                uid, mod, number, description, identity, plane = result
                observations[uid].add(identity)
                if identity[2] and not isinstance(plane, str) and plane.study_date:
                    study_dates[identity[2]].add(plane.study_date)
                phase = rules.phase(rel, description)
                if phase:
                    phases[uid].add(phase)
                frames[uid].append((rel, plane))
                row = series.setdefault(uid, {"path": rel, "format": "DICOM", "modality": mod,
                                              "seriesNumber": number, "seriesDescription": description,
                                              "shape": [], "spacing": [], "fileCount": 0})
                row["fileCount"] += 1
                if (row["seriesNumber"] != number or
                        row["seriesDescription"].casefold() != description.casefold()):
                    row["seriesConflict"] = True
                parent = series_scope(rel)
                if (parent and parent.name != uid) or row["modality"] != mod:
                    conflicts.add(uid)
    people = {(patient, issuer) for ids in observations.values()
              for patient, issuer, _ in ids if patient}
    if (len(people) > 1 or any(len(ids) > 1 for ids in observations.values())):
        case["identityConflict"] = True
        # Conflicting observations can veto another apparently unique match.
        # They can never provide a value, a pairing or a display identity.
        if local_identity:
            case['conflictPatientKeys'] = sorted({patient_reference(root, pid) for pid, _ in people})
        _issue(case, "identity_conflict", "同一目录含不同患者编号、来源或序列归属冲突，不自动合并检查。")
    elif len(people) == 1:
        patient, issuer = next(iter(people))
        case["patientKey"] = digest(str(root), issuer, patient)
        if rules.split:
            case["patientFolderKey"] = digest(str(root), 'folder', patient.casefold())
        case["issuerKnown"] = bool(issuer)
        if local_identity:
            case["patientId"] = patient
    for uid, row in series.items():
        tag_phase(row, 'conflict' if len(phases[uid]) > 1 else next(iter(phases[uid]), ''))
        conflict_reason = "同一序列内的序列编号或描述不一致，请核对。"
        # Raw UIDs never leave this worker. Duplicate evidence does not depend
        # on an available/consistent PatientID and does not grant an overlay.
        row["seriesKey"] = digest(str(root), 'series', uid)
        studies = {study for _, _, study in observations[uid] if study}
        if len(studies) == 1:
            row["studyUidKey"] = digest(str(root), 'study', next(iter(studies)))
        if len(observations[uid]) != 1:
            conflicts.add(uid)
        else:
            patient, issuer, study = next(iter(observations[uid]))
            if len(study_dates[study]) > 1:
                row["studyDateConflict"] = True
                conflict_reason = "同一检查的日期不一致，请核对来源。可逐套查看，不作为同次检查配对。"
            elif study and not case.get("identityConflict"):
                row["studyKey"] = digest(str(root), issuer, patient, study)
        if row.get("phaseConflict"):
            _issue(case, "phase_conflict", "DICOM 目录或各切片的期相描述冲突，请核对。", row["path"])
        elif row.get("seriesConflict") or row.get("studyDateConflict"):
            _issue(case, "invalid_dicom", conflict_reason, row["path"])
        row["previewable"] = False
        try:
            if uid in conflicts:
                raise ViewError("目录或模态与序列信息冲突，请复核。")
            if not row["modality"]:
                raise ViewError("DICOM 影像模态未知，暂不能作为实验底图。")
            if row["modality"] in ("SEG", "RTSTRUCT"):
                raise ViewError("暂不支持 DICOM SEG 或 RTSTRUCT。")
            stack = make_stack(root, uid, frames[uid])
            stacks[row["path"]] = stack
            if isinstance(root, VirtualRoot):
                row["slices"] = [rel for rel, _ in stack.frames]
            row.update(previewable=True, stackKey=stack.key, shape=list(stack.shape),
                       spacing=list(stack.spacing), previewIssue=stack.issue, unavailableCount=len(stack.unavailable))
            if stack.issue:
                row["irregularSpacing"] = True
        except ViewError as exc:
            row["previewIssue"] = str(exc)
        except Exception:
            row["previewIssue"] = "无法验证序列几何信息。"
        # A missing end slice can leave a perfectly regular grid. Only
        # associate a placeholder with a series if the UID folder agrees.
        directory = series_scope(row['path']) if incomplete else None
        if directory and directory.name == uid and incomplete[directory.as_posix()]:
            row['unreadableMembers'] = incomplete[directory.as_posix()]
            row['previewIssue'] = row.get('previewIssue') or '序列目录含零字节或不可读的切片，仅预览其余切片。'
        intact = bool(row["previewable"] and not row["previewIssue"] and not row.get("unavailableCount")
                      and not row.get("phaseConflict") and not row.get("seriesConflict")
                      and not case.get("identityConflict"))
        row["usable"] = intact and not row.get("studyDateConflict")
        if intact and row.get("studyDateConflict"):
            row["isolatedPreview"] = True
        # A readable stack may have known holes. This flag permits a stricter
        # per-plane check, never a study link or an experiment image.
        if (row["previewable"] and not row.get("unreadableMembers") and
                not row.get("phaseConflict") and not row.get("seriesConflict") and
                not case.get("identityConflict") and (row.get("unavailableCount") or row.get("irregularSpacing"))):
            row["partialPreview"] = True
        if uid not in conflicts and (row["previewIssue"] or row.get("unavailableCount")):
            _issue(case, "invalid_dicom", row["previewIssue"] or "部分切片像素不完整，仅预览其余切片。", row["path"])
    # Keep the header identity local even when localIdentity is off. An explicit
    # ID on a mask must not silently contradict that of a readable DICOM stack.
    patient = next(iter(people))[0] if len(people) == 1 else ''
    return list(series.values()), {series[uid]["path"] for uid in conflicts}, stacks, patient


def _new_case(cid, absent=False):
    return {"id": cid, "images": [], "masks": [], "issues": [], "absent": absent}


def _issue(case, code, message, file=None):
    issue = {"code": code, "message": message}
    if file:
        issue["file"] = file
    case["issues"].append(issue)


def _new_mask(rel):
    return {"path": rel, "image": "", "state": "unmatched", "shape": [], "labels": []}


def _dicom_overlay(root, row, cid, rules, local_series):
    """Authorize one local overlay. A candidate preview never establishes a study or a pair."""
    rel = row["path"]
    source = local_series.get(PurePosixPath(rel).parent)
    if not source or cid == "未分组" or row.get("phaseConflict"):
        return False
    image, stack, patient = source
    if (row.get("phase") and image.get("phase") and row["phase"] != image["phase"]):
        return False
    if (image.get('studyDateConflict') or rules.role(rel) == 'roi_code' or
            not rules.dicom_compatible(rel, cid, stack.frames[0][1].study_date if stack else '',
                                       patient if stack else '')):
        check_numbered_layer(root, row, image, stack, patient, rules, cid)
        return False
    row["dicomFolderHint"] = image["path"]
    if not stack or image.get('unreadableMembers'):
        row["dicomReason"] = image.get("previewIssue")
    elif row["modality"] and row["modality"] != image["modality"]:
        row["dicomReason"] = "标注与影像模态冲突。"
    elif row.get("state") in ("invalid", "empty"):
        row["dicomReason"] = "标注读取失败或无前景。"
    elif row.get("maskCandidate") and not image["usable"]:
        row["dicomReason"] = image.get("previewIssue") or "序列存在不完整切片，暂不试叠加。"
    else:
        bind_mask(root, stack, image["path"], row)
        if row.get("dicomImage"):
            if not row.get("maskCandidate"):
                if image["usable"] and image.get("studyKey"):
                    row["studyKey"] = image["studyKey"]
                if row["state"] != "limit":
                    row["state"] = "dicom"
            return True
    return False


def _case_digest(root, entries):
    """Bind a review to the files and containing directories of one scanned group."""
    digest = hashlib.sha256()
    parents = set()
    for rel, fmt in sorted(entries):
        path = member(root, rel)
        info = ensure_unlinked(path)
        parents.add(path.parent)
        digest.update(repr((rel, fmt, info.st_size, info.st_mtime_ns, info.st_ino)).encode('utf8', 'surrogatepass'))
    for parent in sorted(parents):
        info = ensure_unlinked(parent)
        digest.update(repr((info.st_mtime_ns, info.st_ino)).encode())
    return digest.hexdigest()


def _validate_digest(root, entries, expected):
    try:
        current = _case_digest(root, entries)
    except (OSError, ValueError):
        raise ValueError("该组文件或目录不可用，请重新盘点。") from None
    if current != expected:
        raise ValueError("该组文件或目录已变化，请重新盘点后再确认。")


@contextmanager
def checked_review(root, arg, choices):
    """Both temporary overlays and saved decisions use the host's original grants."""
    snapshot = arg.get('snapshot')
    if not isinstance(snapshot, dict) or not snapshot.get('candidates'):
        raise ValueError("没有可复核的候选，请重新盘点。")
    entries = snapshot['entries']
    nifti = {p for p, fmt in entries if fmt == 'NIfTI'}
    for mask, image in choices.items():
        if (mask not in nifti or not isinstance(image, str) or image not in nifti
                or image not in snapshot['candidates'].get(mask, ())):
            raise ValueError("人工对应项无效，请选择当前分组内的待复核候选。")
    _validate_digest(root, entries, snapshot['digest'])
    yield set(arg['required']) | ({arg['maskFor']} if arg['maskFor'] else set())
    _validate_digest(root, entries, snapshot['digest'])


def review_group(root, arg):
    """Recheck just the original group, using the host's private scan snapshot."""
    choices, used = arg['choices'], set()
    with checked_review(root, arg, choices) as extra:
        snapshot = arg['snapshot']
        entries, cid = snapshot['entries'], snapshot['id']
        rules = Layout(arg['layout']) if arg.get('layout') is not None else None
        descriptors = {p: rules.describe(p, extra)[0] for p, fmt in entries if fmt == 'NIfTI'} if rules else {}
        case = _review(root, cid, entries, arg['required'], arg['maskFor'], choices, used, extra,
                       descriptors=descriptors, empty=set(snapshot['empty']), rules=rules,
                       local_identity=arg.get('localIdentity') is True)
    finish_numbered_layers([case], snapshot.get('dicomTrials', {}))
    case.pop('_companions', None)
    if choices.keys() != used or any(m.get("manual") and m["image"] not in m["eligible"]
                                     for m in case["masks"]):
        raise ValueError("人工配对的标注或影像不可用，请重新盘点。")
    return case


def _review(root, cid, entries, required, mask_for, choices, used, extra, *, descriptors=None, empty=None,
            rules=None, local_identity=False):
    case = _new_case(cid)
    if cid == "未分组":
        _issue(case, "unclassified", "无法从目录或文件名识别研究编号，请先确认归属。")
    pairing = rules or Layout({})
    if pairing.split and cid != "未分组":
        # A visit is not a person. Retain each original group and expose only
        # a local comparison key for the actual subject directory.
        parts = cid.split('/')
        if 0 < pairing.case <= len(parts):
            subject = parts[pairing.case - 1]
        else:
            subject = next((name for name in reversed(parts[pairing.split:])
                            if not TIMEPOINT.fullmatch(name)), '')
        if subject:
            case["subjectKey"] = digest(str(root), 'folder', subject.casefold())
    names, volumes, dicom_paths, scopes = {}, {}, [], {}
    binary = {}
    problems = {"emptyDicom": 0, "emptyNifti": 0, "invalidDicom": 0}
    empty_folders = Counter()
    for rel, fmt in sorted(entries):
        if empty and rel in empty:
            if fmt == "DICOM":
                empty_folders[rel.rpartition('/')[0]] += 1
            problems["emptyDicom" if fmt == "DICOM" else "emptyNifti"] += 1
            continue
        if fmt == "DICOM":
            dicom_paths.append(rel)
            continue
        _, mod, is_mask, key = descriptors[rel] if descriptors and rel in descriptors else describe(rel, extra)
        names[rel] = (mod, key)
        scopes[rel] = pairing.pair_scope(rel, cid)
        if is_mask:
            row = _new_mask(rel)
            row["modality"] = mod
            case["masks"].append(row)
        else:
            row = {"path": rel, "format": fmt, "modality": mod, "shape": [], "spacing": []}
            case["images"].append(row)
        role = pairing.role(rel)
        if role == 'roi_code':
            row["roiCode"] = PurePosixPath(rel).name.split('_', 1)[0]
        elif role:
            row["roleConfirmed"] = True
        if not is_mask:
            candidate_name(row)
        tag_phase(row, pairing.phase(rel))
        if row.get("phaseConflict"):
            _issue(case, "phase_conflict", "目录和文件名期相证据冲突，请核对。", rel)
        try:
            vol, pixels = load_volume(member(root, rel))
            try:
                row["headerReadable"] = True
                row.update(vol.metadata())
                if not is_mask and label_intent(vol):
                    row.update(maskCandidate=True, candidateBasis="header")
                if not row.get('roleConfirmed') or is_mask:
                    fingerprint = binary_fingerprint(pixels)
                    if fingerprint:
                        binary[rel] = fingerprint
                if is_mask:
                    row["labels"] = labels_of(pixels)
                    row["nonzero"] = int(np.count_nonzero(pixels))
                    annotate(row, vol)
                    if not row["labels"]:
                        row["state"] = "empty"
                        _issue(case, "empty_mask", f"{rel}：标注无前景，请确认是否为预期阴性。", rel)
                else:
                    assess_pixels(row, pixels)
                    if vol.names and not row.get('roleConfirmed'):
                        # A valid table can describe a multi-class candidate.
                        # Require all actual foreground values to be named.
                        try:
                            values = labels_of(pixels)
                        except ValueError:
                            values = []
                        if values and set(values) <= vol.names.keys():
                            row.update(maskCandidate=True, candidateBasis="header",
                                       candidateLabels=values, candidateNonzero=int(np.count_nonzero(pixels)))
                    if row.get('maskCandidate'):
                        annotate(row, vol)
                    if not row.get("maskCandidate") and not np.any(pixels):
                        row["emptyImage"] = True
                        _issue(case, "invalid_image", f"{rel}：影像像素全零，未作为底图配对。", rel)
                volumes[rel] = vol
            finally:
                del pixels
        except VolumeLimitError as exc:
            row["headerReadable"] = True
            if is_mask and row.get("roiCode"):
                try:
                    vol, labels, count = inspect_large_mask(member(root, rel))
                    row.update(vol.metadata(), labels=labels, nonzero=count, streamChecked=True)
                    annotate(row, vol)
                    if not labels:
                        row["state"] = "empty"
                        _issue(case, "empty_mask", "标注没有非零值，需核对。", rel)
                    # Only the series-local numbered-layer check may use this
                    # bounded result. Do not add a full NIfTI review grant.
                    continue
                except VolumeLimitError:
                    pass
                except (ValueError, OSError):
                    row["state"] = "invalid"
                    _issue(case, "invalid_mask", "分块读取标注失败，请核对像素、标签值或来源。", rel)
                    continue
            row["overLimit"] = True
            if is_mask:
                row["state"] = "limit"
            else:
                try:
                    check_large_candidate(row, member(root, rel))
                except ValueError:
                    row["candidateCheckIncomplete"] = True
            _issue(case, "volume_limit", f"{rel}：{exc}", rel)
        except ValueError as exc:
            if is_mask:
                row["state"] = "invalid"
            _issue(case, "invalid_mask" if is_mask else "invalid_image",
                   f"{rel}：{'标注' if is_mask else '影像'}读取或校验失败。{exc}", rel)
    for layer in [*case['masks'], *(i for i in case['images'] if i.get('maskCandidate'))]:
        if 'annotationName' not in layer:
            annotate(layer)
    # A named sequence can itself be a renamed copy of a binary annotation.
    # Compare foreground and verified geometry within the same pairing scope.
    label_copies = defaultdict(list)
    for mask in case["masks"]:
        rel = mask["path"]
        if rel in binary and rel in volumes:
            label_copies[scopes[rel], binary[rel]].append(rel)
    for image in case["images"]:
        rel = image["path"]
        if rel not in binary or rel not in volumes or image.get("maskCandidate"):
            continue
        for mask in label_copies.get((scopes[rel], binary[rel]), ()):
            try:
                check_grid(volumes[rel], volumes[mask])
            except ValueError:
                continue
            image.update(maskCandidate=True, candidateBasis="copy")
            break
    local_series = {}
    if dicom_paths:
        series, conflicts, stacks, patient = _series_rows(root, dicom_paths, problems, case, local_identity, pairing, empty_folders)
        case["images"].extend(series)
        if conflicts:
            _issue(case, "invalid_dicom", f"{len(conflicts)} 套序列的 UID 与目录名或模态信息不一致，请复核。")
        # Multiple series in one directory cannot establish which one owns a mask.
        by_folder = defaultdict(list)
        for item in series:
            by_folder[PurePosixPath(item["path"]).parent].append(item)
        for folder, items in by_folder.items():
            if len(items) == 1:
                item = items[0]
                if (item["path"] not in conflicts and not item.get("phaseConflict") and not item.get("seriesConflict")
                        and not case.get("identityConflict")):
                    local_series[folder] = item, stacks.get(item["path"]), patient
    if any(problems.values()):
        case["fileProblems"] = problems
        if problems["emptyDicom"] or problems["emptyNifti"]:
            _issue(case, "zero_byte", f"0 字节文件已排除。DICOM {problems['emptyDicom']} 份，NIfTI {problems['emptyNifti']} 份。")
        if problems["invalidDicom"]:
            _issue(case, "invalid_dicom", f"{problems['invalidDicom']} 份非空 DICOM 序列头无法读取。")
    images = []
    for row in case["images"]:
        if row["format"] != "NIfTI":
            continue
        known = not any(row.get(k) for k in ("maskCandidate", "roleUnknown", "phaseConflict", "emptyImage"))
        row["usable"] = known and row["path"] in volumes and not case.get("identityConflict")
        if known:
            # Retain a known but unreadable source to report a limit or read
            # error on a matching mask. It never grants a manual candidate.
            images.append(row)
    uncertain = sum(bool(r.get('maskCandidate')) for r in case["images"])
    if uncertain:
        _issue(case, "mask_candidate", f"{uncertain} 份 NIfTI 疑似标注，请确认用途。未自动作为底图或标注配对。")
        # Name hints alone do not authorize a preview. The candidate scan has
        # to reach the end of the data and find background plus one label.
        # Another potential base may be in the same folder or in an "images"
        # subfolder of the same acquisition. Don't choose between them.
        other_bases = [im["path"] for im in case["images"]
                       if im["format"] == "NIfTI" and not im.get("maskCandidate")]
        base_folders = {PurePosixPath(path).parent for path in other_bases}
        base_scopes = {scopes[path] for path in other_bases}
        for proposal in case["images"]:
            if (proposal.get("maskCandidate") and proposal.get("candidateNonzero")
                    and not proposal.get("candidateCheckIncomplete")
                    and scopes[proposal["path"]] not in base_scopes
                    and PurePosixPath(proposal["path"]).parent not in base_folders):
                _dicom_overlay(root, proposal, cid, pairing, local_series)
    by_mod = defaultdict(list)
    for row in images:
        by_mod[row["modality"]].append(row["path"])
    for req in required:
        if not by_mod.get(req):
            _issue(case, "missing_modality", f"未检出 {req} 的 NIfTI 影像，请核实命名或补交。")
    unknown = sum(bool(r.get("roleUnknown")) and not r.get("maskCandidate") for r in case["images"])
    if unknown:
        _issue(case, "unknown_modality", f"{unknown} 份文件用途待确认，未作为底图配对。")
    elif by_mod.get(""):
        _issue(case, "unknown_modality", f"另有 {len(by_mod[''])} 份影像模态未识别，请核实命名。")
    selected = defaultdict(set)
    linked = defaultdict(list)
    target_present = False
    ambiguous_mod = set()
    for mask in case["masks"]:
        rel = mask["path"]
        mod, key = names[rel]
        eligible = [im for im in images if cid != "未分组" and not case.get("identityConflict")
                    and scopes[im["path"]] == scopes[rel]
                    and (not mod or not im["modality"] or im["modality"] == mod)]
        mask["eligible"] = [i["path"] for i in eligible if i["path"] in volumes] if mask.get("nonzero") else []
        # A manual selection is authoritative only for the relation, never for QC.
        if rel in choices:
            chosen = choices[rel]
            if chosen not in [im["path"] for im in eligible] or cid == "未分组":
                raise ValueError("人工对应项无效，请选择同一分组内模态不冲突的 NIfTI 影像。")
            candidates = [chosen]
            mask["manual"] = True
            used.add(rel)
            selected[names[chosen][0]].add(chosen)
        else:
            candidates = [im["path"] for im in eligible if key and names[im["path"]][1] == key]
            if not candidates and mod:
                candidates = [im["path"] for im in eligible if im["modality"] == mod]
            # A generic mask name has no evidence beyond a unique base in its group.
            if not candidates and not mod and (not key or key.casefold() == cid.casefold() or mask.get("roleConfirmed")):
                candidates = [im["path"] for im in eligible]
            if cid == "未分组":
                candidates = []
        if mod == mask_for or any(names[path][0] == mask_for for path in candidates):
            target_present = True
        if len(candidates) != 1:
            is_ambiguous = len(candidates) > 1
            if not candidates and _dicom_overlay(root, mask, cid, pairing, local_series):
                continue
            if mask["state"] not in {"empty", "invalid", "limit"}:
                mask["state"] = "ambiguous" if is_ambiguous else "unmatched"
            if is_ambiguous:
                ambiguous_mod.update(names[p][0] for p in candidates)
                action = "需人工选择" if mask["eligible"] else "请先核实影像与标注文件"
                _issue(case, "ambiguous_mask", f"{rel}：存在 {len(candidates)} 套候选影像，{action}。", rel)
            else:
                reason = ("影像与标注的编号、访视、日期或采集范围不一致，需复核。"
                          if images and not eligible else "没有可对应的影像，需复核。")
                _issue(case, "unmatched_mask", f"{rel}：{reason}", rel)
            continue
        image = candidates[0]
        mask["image"] = image
        linked[image].append(rel)
        if rel not in volumes or image not in volumes:
            mask["state"] = "limit" if mask.get("overLimit") or any(i["path"] == image and i.get("overLimit") for i in images) else "invalid"
            continue
        try:
            check_grid(volumes[image], volumes[rel])
        except ValueError as exc:
            mask["state"] = "grid"
            if not mask.get("manual"):
                mask["eligible"] = []
            mask["gridReason"] = "shape" if volumes[image].shape != volumes[rel].shape else "coordinates"
            offset = crop_offset(volumes[image], volumes[rel]) if mask["labels"] else None
            if offset is not None:
                mask["cropOffset"] = offset
                _issue(case, "grid_mismatch", f"{rel} 尺寸不同，疑似裁剪。可按头文件坐标预览，需复核位置。", rel)
            else:
                _issue(case, "grid_mismatch", f"{rel} 与 {image} 无法直接叠加。{exc}", rel)
        else:
            mask["aligned"] = True
            if mask["state"] != "empty":
                mask["state"] = "ok"
    for mod, paths in sorted(by_mod.items()):
        if len({scopes[p] for p in paths}) == len(paths):
            continue  # A distinct phase/visit does not represent a second version.
        # Resolving one mask does not resolve a second version used by another mask.
        resolved = len(selected[mod]) == 1 and all(p not in linked or p in selected[mod] for p in paths)
        if mod and len(paths) > 1 and mod not in ambiguous_mod and not resolved:
            _issue(case, "multiple_images", f"{mod} 有 {len(paths)} 套候选影像，请核对版本。")
    for image, masks in linked.items():
        if len(masks) > 1:
            _issue(case, "multiple_masks", f"{image} 对应 {len(masks)} 份标注，请核实用途和版本。", image)
    if mask_for and not target_present:
        _issue(case, "missing_mask", f"未检出对应 {mask_for} 的标注，请核实命名或补交。")
    return case


def scan(root: Path, required: list[str], mask_for: str, expected: list[str] | None = None,
         choices: dict | None = None, manifest=None, layout=None, expected_layout_hash=None, progress=None,
         reviewable=False, local_identity=False, case_cache=None, replay_layout=False, record_evidence=False, tables=None, notify=None):
    root = check_root(root)
    required = list(dict.fromkeys(s.strip().upper() for s in required if s.strip()))
    mask_for = mask_for.strip().upper()
    extra = set(required)
    if mask_for:
        extra.add(mask_for)
    choices = {} if choices is None else choices
    if not isinstance(choices, dict) or any(not isinstance(k, str) or not isinstance(v, str)
                                            for k, v in choices.items()):
        raise ValueError("人工对应项应为标注相对路径与影像相对路径的映射。")
    rules = Layout(layout) if layout is not None else None
    groups, used, descriptors = defaultdict(list), set(), {}
    empty, sidecars = set(), {}
    files, counts, fingerprint = _inventory(root, manifest, tables=tables,
                                             fingerprint=record_evidence or expected_layout_hash is not None,
                                             empty=empty, sidecars=sidecars, notify=notify)
    if expected_layout_hash is not None and expected_layout_hash != fingerprint:
        raise ValueError("影像目录已变化，请重新探查后再整理。")
    # A stored scope can temporarily have no members after a withdrawal.
    # New rules still need a concrete match before the host accepts them.
    if rules and not (replay_layout and isinstance(root, VirtualRoot)):
        rules.validate_matches(files, empty)
    # Only infer a second numbering system if every volume in this directory
    # carries the same long numeric prefix. Never combine separate directories.
    evidence = defaultdict(list)
    for rel, fmt in files:
        if fmt == "NIfTI" and not (rules and rules.case) and rel not in empty:
            evidence[PurePosixPath(rel).parent.as_posix()].append(folder_series_identity(rel))
    inferred = {parent: pairs[0][1] for parent, pairs in evidence.items()
                if len(pairs) >= 2 and pairs[0] and len(set(pairs)) == 1}
    secondary, dicom_groups, excluded = {}, {}, defaultdict(Counter)
    for rel, fmt in [*files, *sidecars.items()]:
        # DICOM instance filenames commonly contain slice numbers, never use
        # those as case IDs. Series grouping uses the header within the folder.
        parent = rel.rpartition('/')[0]
        if fmt == "DICOM":
            if parent not in dicom_groups:
                uid_folder = series_scope(rel)
                name = PurePosixPath(rel).with_name("image.dcm").as_posix()
                folders = PurePosixPath(rel).parent.parts
                if uid_folder:
                    dicom_groups[parent] = series_case(uid_folder, rules)
                elif rules and 0 < rules.case <= len(folders):
                    visits = [d for d in folders[rules.case:] if TIMEPOINT.fullmatch(d)]
                    dicom_groups[parent] = '/'.join([*folders[:rules.case], *visits])
                else:
                    dicom_groups[parent] = describe(name, extra)[0]
            cid = dicom_groups[parent]
        elif series_scope(rel):
            cid = series_case(series_scope(rel), rules)
            if rules:
                descriptors[rel] = rules.describe(rel, extra)[0]
        elif rules:
            descriptor, source = rules.describe(rel, extra)
            descriptors[rel] = descriptor
            cid = parent if parent in inferred else descriptor[0]
            if rel not in sidecars and rules.case > 0 and secondary.setdefault(cid, source) != source:
                raise ValueError("同一病例层下存在不同文件编号，请重新核对分组。")
        else:
            cid = parent if parent in inferred else describe(rel, extra)[0]
        if rel in sidecars:
            excluded[cid][fmt] += 1
            groups.setdefault(cid, [])
        else:
            groups[cid].append((rel, fmt))
    inferred.update({cid: code for cid, code in secondary.items() if code})
    frequencies = Counter(inferred.values())
    ids = set(groups)
    if expected is not None:
        for value in expected:
            v = value.strip()
            if not v or v.startswith(("/", "\\")) or ":" in v or ".." in v.split("/"):
                raise ValueError("应收编号无效，请使用相对研究编号。")
            ids.add(v)
    if notify:
        zero_groups = partial_groups = 0
        if empty:
            for entries in groups.values():
                zeros = sum(p in empty for p, _ in entries)
                zero_groups += bool(zeros and zeros == len(entries))
                partial_groups += bool(zeros and zeros < len(entries))
        notify(0, len(ids), phase='checking', files=len(files), emptyFiles=len(empty),
               zeroOnlyGroups=zero_groups, partialZeroGroups=partial_groups)
    # A digest taken only after pixel reads could authorize a replacement file.
    # Only groups with both NIfTI roles can yield manual candidates.
    before = {}
    if reviewable:
        for cid, entries in groups.items():
            if cid == "未分组" or len(entries) < 2:
                continue
            roles = {(descriptors.get(p) or describe(p, extra))[2]
                     for p, fmt in entries if fmt == "NIfTI" and p not in empty}
            if len(roles) == 2:
                before[cid] = _case_digest(root, entries)
    reviewer = partial(_review, descriptors=descriptors, empty=empty, rules=rules, local_identity=local_identity)
    if case_cache is not None:
        from dataset_scan import cached_reviewer
        reviewer = cached_reviewer(reviewer, root, groups, case_cache, layout, required, mask_for)
    cases = review_cases(root, ids, groups, required, mask_for, choices, used, extra,
                         reviewer, _new_case, _issue, progress)
    finish_numbered_layers(cases)
    for item in cases:
        cid = item["id"]
        for rel in item.pop("_companions", ()):
            sidecars[rel] = 'DICOM'
            excluded[cid]['DICOM'] += 1
            counts['DICOM'] -= 1
        if cid in excluded:
            count = sum(excluded[cid].values())
            item.update(sidecarCount=count, sidecarNifti=excluded[cid]["NIfTI"],
                        sidecarDicom=excluded[cid]["DICOM"])
            _issue(item, "sidecar", f"{count} 个文件的文件头符合 AppleDouble 格式，已排除。")
        if item["absent"] or cid == "未分组":
            continue
        candidates = {m["path"]: list(m["eligible"]) for m in item["masks"]
                      if reviewable and m.get("eligible") and m["state"] in ("ambiguous", "unmatched")}
        if candidates:
            entries = groups[cid]
            _validate_digest(root, entries, before[cid])
            item["reviewSource"] = {"id": cid, "entries": entries, "digest": before[cid],
                                    "candidates": candidates,
                                    "empty": [p for p, _ in entries if p in empty]}
            trials = {m['path']: m['dicomKey'] for m in item['masks'] if m.get('dicomTrial') or
                      (m.get('roiCode') and m.get('dicomImage'))}
            if trials:
                item["reviewSource"]["dicomTrials"] = trials
        group = PurePosixPath(cid).parent.name.upper()
        if group in ("HGG", "LGG"):
            item["folderGroup"] = group
        if cid in inferred:
            item["grouping"] = "folder"
            if frequencies[inferred[cid]] > 1:
                _issue(item, "duplicate_source_id", "文件编号还出现在其他目录中，已分开保留，请核实是否重复。")
    if choices.keys() - used:
        raise ValueError("人工对应的标注已不存在或未识别，请刷新清单。")
    notes = []
    if inferred:
        notes.append(f"{len(inferred)} 组按病例目录归档，目录编号与文件编号不同，尚未核实唯一患者数。")
    repeated = sum(n > 1 for n in frequencies.values())
    if repeated:
        notes.append(f"有 {repeated} 个文件编号跨目录重复，涉及 {sum(n for n in frequencies.values() if n > 1)} 组，未合并。")
    if counts["sidecars"]:
        notes.append(f"已排除 {counts['sidecars']} 个 macOS 元数据文件。")
    if sidecars:
        notes.append(f"另有 {len(sidecars)} 个文件扩展名像影像但文件头为 AppleDouble，已排除。")
    if counts["blocked"]:
        notes.append(f"已跳过 {counts['blocked']} 个链接、重解析点或不可读取的目录项，清点可能不完整。")
    if counts["ignored"]:
        notes.append(f"有 {counts['ignored']} 个其他格式文件未计入影像，病例表另行核对。")
    if counts["DICOM"]:
        notes.append("DICOM 按序列头清点，打开序列时读取像素。课题必需模态仍按 NIfTI 核对。")
    if not groups:
        notes.append("未发现支持的影像文件，请检查目录和文件格式。")
    return {**({"inventoryHash": fingerprint} if record_evidence else {}),
            "cases": cases, "fileCount": counts["NIfTI"] + counts["DICOM"], "warnings": notes,
            **_companions(sidecars, counts)}
