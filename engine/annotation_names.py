"""Local annotation names. Filenames are hints, label tables are file-specific."""
from pathlib import PurePosixPath
import re
from xml.etree import ElementTree


# TotalSegmentator emits a CaretExtension LabelTable (ecode 0). Never use a
# global organ index: even two abdomen models may assign different numbers.
def embedded_names(stream, header, offset):
    start = int(header['sizeof_hdr'])
    if offset < start + 12:
        return {}
    order = 'little' if header.endianness == '<' else 'big'
    try:
        stream.seek(start)
        if stream.read(4)[:1] != b'\x01':
            return {}
        at = start + 4
        for _ in range(12):
            if at + 8 > offset:
                break
            size = int.from_bytes(stream.read(4), order)
            code = int.from_bytes(stream.read(4), order)
            if size < 16 or size % 16 or at + size > offset or size > 256 * 1024:
                break
            at += size
            content = stream.read(size - 8)
            if code != 0 or b'<CaretExtension' not in content:
                continue
            doc = content.rstrip(b'\0').decode('utf-8')
            if '<!DOCTYPE' in doc or '<!ENTITY' in doc or '\0' in doc:
                return {}
            root = ElementTree.fromstring(doc)
            if root.tag != 'CaretExtension':
                return {}
            table, = root.findall('./VolumeInformation/LabelTable')
            result = {}
            for label in table.findall('Label'):
                raw = label.get('Key', '')
                name = (label.text or '').strip()
                if not re.fullmatch('[0-9]{1,5}', raw):
                    return {}
                value = int(raw)
                if not value:
                    continue
                if (value > 65535 or value in result or len(result) >= 1024 or not name
                        or len(name) > 96 or not name.isprintable() or re.search(r'[<>/\\]', name)):
                    return {}
                result[value] = name
            return result
    except (ValueError, OSError, ElementTree.ParseError, UnicodeError):
        # An unknown table cannot create an identity or invalidate a volume.
        return {}
    return {}


def annotate(row, volume=None):
    """Keep the original filename and report only values actually measured."""
    name = PurePosixPath(row.get('originalPath') or row['path']).name
    stem = re.sub(r'\.nii(?:\.gz)?$', '', name, flags=re.I)
    if stem and len(stem) <= 160 and stem.isprintable():
        if row.get('roiCode'):
            row['annotationName'] = stem.rsplit('_', 1)[0]
            row['nameSource'] = 'roi_code'
        elif not re.fullmatch(r'(?:masks?|seg|segmentations?|rois?|labels?)', stem, re.I):
            row['annotationName'] = stem
            row['nameSource'] = 'filename'
    if volume and volume.names:
        values = row.get('labels') or row.get('candidateLabels') or []
        matched = [{'value': v, 'name': volume.names[v]} for v in values if v in volume.names]
        if matched:
            row['labelNames'] = matched
