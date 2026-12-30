"""Turn attachments as bounded bytes. Only Hermes supplies outbound paths."""

import base64
import binascii
import os
import re
import unicodedata

from gateway.platforms.base import cache_media_bytes_async

from .bridge import InvalidFrame

MIME = re.compile(r"[a-zA-Z0-9!#$&^_.+-]+/[a-zA-Z0-9!#$&^_.+-]+")


def visible_character(character):
    category = unicodedata.category(character)
    return not category.startswith("C") and category not in {"Zl", "Zp"}


def original_name(value):
    name = "".join(c for c in value if visible_character(c) and c not in "/\\").strip()
    encoded = name.encode("utf-8")
    if len(encoded) > 240:
        extension = suffix(name)
        name = encoded[:240 - len(extension)].decode("utf-8", errors="ignore") + extension
    return name if valid_name(name) else "attachment"


def suffix(name):
    match = re.search(r"\.[a-zA-Z0-9]{1,12}\Z", name)
    return match.group() if match else ""


def saved_name(name):
    return "attachment" + suffix(name).lower()


def valid_name(name):
    return (
        isinstance(name, str) and 0 < len(name.encode("utf-8")) <= 255 and name not in {".", ".."}
        and "/" not in name and "\\" not in name and all(visible_character(c) for c in name)
    )


def decode_attachments(files):
    if not isinstance(files, list):
        raise InvalidFrame
    attachments = []
    for file in files:
        if not isinstance(file, dict) or set(file) != {"name", "mime", "data"}:
            raise InvalidFrame
        name, mime, encoded = file["name"], file["mime"], file["data"]
        if not isinstance(name, str) or not isinstance(mime, str) or not MIME.fullmatch(mime):
            raise InvalidFrame
        if not isinstance(encoded, str):
            raise InvalidFrame
        try:
            data = base64.b64decode(encoded, validate=True)
        except (ValueError, binascii.Error):
            raise InvalidFrame from None
        attachments.append((original_name(name), mime, data))

    return attachments


async def cache_attachments(attachments):
    cached = []
    for name, mime, data in attachments:
        try:
            media = await cache_media_bytes_async(data, filename=name, mime_type=mime)
            if media is None:
                raise InvalidFrame
            cached.append((media, name))
        except (OSError, ValueError):
            for previous, _ in cached:
                try:
                    os.unlink(previous.path)
                except OSError:
                    pass
            raise InvalidFrame from None
    return cached
