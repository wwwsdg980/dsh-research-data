"""Read-only, case-oriented review of local NIfTI and DICOM deliveries.

The candidate matching policy builds on Research Agent imaging_structure.py,
lines 150–232. A case ID is derived from the supplied layout, not a verified
patient identity. No source file is copied, renamed or updated.
"""
from __future__ import annotations

import os
from pathlib import Path, PurePosixPath
from collections import Counter, defaultdict
import stat
import warnings

from ra_core import (NIFTI_SUFFIX, check_grid, check_root, describe, ensure_unlinked,
                     labels_of, load_volume, member)


def _paths(root, counts, manifest=None):
    stack = [root]
    while stack:
        folder = stack.pop()
        try:
            ensure_unlinked(folder)
            with os.scandir(folder) as files:
                paths = sorted(Path(entry.path) for entry in files)
        except (OSError, ValueError):
            counts["blocked"] += 1
            continue
        for path in paths:
            if manifest and path == root / manifest:
                continue
            try:
                meta = ensure_unlinked(path)
            except (ValueError, OSError):
                counts["blocked"] += 1
                continue
            if stat.S_ISDIR(meta.st_mode):
                stack.append(path)
            elif stat.S_ISREG(meta.st_mode):
                name = path.name.lower()
                fmt = ""
                if name.endswith(NIFTI_SUFFIX):
                    fmt = "NIfTI"
                elif name.endswith((".dcm", ".dicom", ".ima")):
                    fmt = "DICOM"
                elif not path.suffix and meta.st_size >= 132:
                    try:
                        with path.open("rb") as f:
                            f.seek(128)
                            if f.read(4) == b"DICM":
                                fmt = "DICOM"
                    except OSError:
                        counts["blocked"] += 1
                if fmt:
                    counts[fmt] += 1
                    yield path.relative_to(root).as_posix(), fmt
                else:
                    counts["ignored"] += 1


def _dicom(path: Path):
    """Allowlist two header fields. Do not fetch names, IDs, descriptions or pixels."""
    import pydicom
    with warnings.catch_warnings():
        warnings.simplefilter("ignore")
        ds = pydicom.dcmread(path, stop_before_pixels=True,
                             specific_tags=["Modality", "SeriesInstanceUID"])
        uid = str(ds.get("SeriesInstanceUID", ""))
        mod = str(ds.get("Modality", "")).upper()
    if not uid:
        raise ValueError("缺少序列标识。")
    return uid, mod if mod in {"CT", "MR", "PT", "US", "CR", "DX", "MG", "NM", "RTSTRUCT", "SEG"} else ""


def _new_case(cid, absent=False):
    return {"id": cid, "images": [], "masks": [], "issues": [], "absent": absent}


def _issue(case, code, message):
    case["issues"].append({"code": code, "message": message})


def _new_mask(rel):
    return {"path": rel, "image": "", "state": "unmatched", "shape": [], "labels": []}


def _review(root, cid, entries, required, mask_for, choices, used, extra):
    case = _new_case(cid)
    if cid == "未分组":
        _issue(case, "unclassified", "无法从目录或文件名识别研究编号，请先确认归属。")
    names, volumes, series = {}, {}, {}
    for rel, fmt in sorted(entries):
        _, mod, is_mask, key = describe(rel, extra)
        names[rel] = (mod, key)
        if fmt == "DICOM":
            try:
                uid, dmod = _dicom(member(root, rel))
            except ImportError as exc:
                raise ValueError("缺少 DICOM 依赖 pydicom，请先安装 requirements.txt。") from exc
            except Exception:
                _issue(case, "invalid_dicom", f"{rel}：DICOM 序列头无法读取，需复核原件。")
                continue
            # The representative path stays relative; UID never enters the result.
            row = series.setdefault(uid, {"path": rel, "format": fmt, "modality": dmod,
                                          "shape": [], "spacing": [], "fileCount": 0})
            row["fileCount"] += 1
            continue
        if is_mask:
            row = _new_mask(rel)
            case["masks"].append(row)
        else:
            row = {"path": rel, "format": fmt, "modality": mod, "shape": [], "spacing": []}
            case["images"].append(row)
        try:
            vol, pixels = load_volume(member(root, rel))
            try:
                row.update(vol.metadata())
                if is_mask:
                    row["labels"] = labels_of(pixels)
                    if not row["labels"]:
                        row["state"] = "empty"
                        _issue(case, "empty_mask", f"{rel}：标注无前景，请确认是否为预期阴性。")
                volumes[rel] = vol
            finally:
                del pixels
        except ValueError as exc:
            if is_mask:
                row["state"] = "invalid"
            _issue(case, "invalid_mask" if is_mask else "invalid_image",
                   f"{rel}：{'标注' if is_mask else '影像'}读取或校验失败。{exc}")
    case["images"].extend(series.values())
    if series:
        _issue(case, "dicom_inventory", f"DICOM 仅清点 {len(series)} 个序列头，未检查像素，不能在此叠加标注。")
    images = [r for r in case["images"] if r["format"] == "NIfTI"]
    by_mod = defaultdict(list)
    for row in images:
        by_mod[row["modality"]].append(row["path"])
    for req in required:
        if not by_mod.get(req):
            _issue(case, "missing_modality", f"未检出 {req} 的 NIfTI 影像，请核实命名或补交。")
    if by_mod.get("") and required:
        _issue(case, "unknown_modality", f"另有 {len(by_mod[''])} 份影像模态未识别，请核实命名。")
    selected = defaultdict(set)
    linked = defaultdict(list)
    target_present = False
    ambiguous_mod = set()
    for mask in case["masks"]:
        rel = mask["path"]
        mod, key = names[rel]
        eligible = [im for im in images if not mod or not im["modality"] or im["modality"] == mod]
        mask["eligible"] = [i["path"] for i in eligible if i["path"] in volumes]
        # A manual selection is authoritative only for the relation, never for QC.
        if rel in choices:
            chosen = choices[rel]
            if chosen not in [im["path"] for im in eligible] or cid == "未分组":
                raise ValueError("人工对应项无效，请选择同一分组内模态不冲突的 NIfTI 影像。")
            candidates = [chosen]
            used.add(rel)
            selected[names[chosen][0]].add(chosen)
        else:
            candidates = [im["path"] for im in eligible if key and names[im["path"]][1] == key]
            if not candidates and mod:
                candidates = list(by_mod.get(mod, []))
            # A generic mask name has no evidence beyond a unique base in its group.
            if not candidates and not mod and (not key or key.casefold() == cid.casefold()):
                candidates = [im["path"] for im in images]
            if cid == "未分组":
                candidates = []
        if mod == mask_for or any(names[path][0] == mask_for for path in candidates):
            target_present = True
        if len(candidates) != 1:
            is_ambiguous = len(candidates) > 1
            if mask["state"] not in {"empty", "invalid"}:
                mask["state"] = "ambiguous" if is_ambiguous else "unmatched"
            if is_ambiguous:
                ambiguous_mod.update(names[p][0] for p in candidates)
                _issue(case, "ambiguous_mask", f"{rel}：存在 {len(candidates)} 套候选影像，需人工选择。")
            else:
                _issue(case, "unmatched_mask", f"{rel}：没有可对应的 NIfTI 影像，需复核。")
            continue
        image = candidates[0]
        mask["image"] = image
        linked[image].append(rel)
        if rel not in volumes or image not in volumes:
            mask["state"] = "invalid"
            continue
        try:
            check_grid(volumes[image], volumes[rel])
        except ValueError as exc:
            mask["state"] = "grid"
            _issue(case, "grid_mismatch", f"{rel} 与 {image} 无法直接叠加。{exc}")
        else:
            if mask["state"] != "empty":
                mask["state"] = "ok"
    for mod, paths in sorted(by_mod.items()):
        if mod and len(paths) > 1 and mod not in ambiguous_mod and len(selected[mod]) != 1:
            _issue(case, "multiple_images", f"{mod} 有 {len(paths)} 套候选影像，请核对版本。")
    for image, masks in linked.items():
        if len(masks) > 1:
            _issue(case, "multiple_masks", f"{image} 对应 {len(masks)} 份标注，请核实用途和版本。")
    if mask_for and not target_present:
        _issue(case, "missing_mask", f"未检出对应 {mask_for} 的标注，请核实命名或补交。")
    return case


def scan(root: Path, required: list[str], mask_for: str, expected: list[str] | None = None,
         choices: dict | None = None, manifest=None):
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
    groups, counts, used = defaultdict(list), Counter(), set()
    for rel, fmt in _paths(root, counts, manifest):
        # DICOM instance filenames commonly contain slice numbers, never use
        # those as case IDs. Series grouping uses the header within the folder.
        grouping_name = rel if fmt == "NIfTI" else PurePosixPath(rel).with_name("image.dcm").as_posix()
        cid = describe(grouping_name, extra)[0]
        groups[cid].append((rel, fmt))
    ids = set(groups)
    if expected is not None:
        for value in expected:
            v = value.strip()
            if not v or v.startswith(("/", "\\")) or ":" in v or ".." in v.split("/"):
                raise ValueError("应收编号无效，请使用相对研究编号。")
            ids.add(v)
    cases = []
    for cid in sorted(ids, key=lambda c: (c.casefold(), c)):
        if cid not in groups:
            item = _new_case(cid, True)
            _issue(item, "absent_case", "应收名单中有此编号，目录内未找到对应影像或标注。")
        else:
            item = _review(root, cid, groups[cid], required, mask_for, choices, used, extra)
        cases.append(item)
    if choices.keys() - used:
        raise ValueError("人工对应的标注已不存在或未识别，请刷新清单。")
    notes = []
    if counts["blocked"]:
        notes.append(f"已跳过 {counts['blocked']} 个链接、重解析点或不可读取的目录项，清点可能不完整。")
    if counts["ignored"]:
        notes.append(f"有 {counts['ignored']} 个其他格式文件未检查。")
    if counts["DICOM"]:
        notes.append("DICOM 仅按序列头清点。课题模态匹配、配对与预览仅支持 NIfTI。")
    if not groups:
        notes.append("未发现支持的影像文件，请检查目录和文件格式。")
    return {"cases": cases, "fileCount": counts["NIfTI"] + counts["DICOM"], "warnings": notes}
