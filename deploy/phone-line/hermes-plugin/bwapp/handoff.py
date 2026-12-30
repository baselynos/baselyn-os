"""Private, profile-scoped paths shared with the local phone line."""
import base64
import errno
import hashlib
import json
import mimetypes
import os
import re
import secrets
import stat
from pathlib import Path
from contextlib import contextmanager

from gateway.session_ingress_media import sniff_image_mime

from .bridge import ID, MAX_FRAME, InvalidFrame, encode
from .media import MIME, original_name, saved_name, valid_name, visible_character

DIR = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
READ = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
TOKEN = re.compile(r"[0-9a-f]{32}")
BLOCK = 256 * 1024
SAFETY_BYTES = 256 * 1024 ** 2
NATIVE_IMAGES = {"image/png", "image/jpeg", "image/gif", "image/webp"}


class MissingInput(InvalidFrame):
    pass


def _private(fd, check):
    info = os.fstat(fd)
    if not check(info.st_mode) or info.st_mode & 0o077 or info.st_uid != os.getuid():
        raise InvalidFrame
    return info


def _directory(root, parts, create=False):
    if not root.is_absolute() or root.resolve() != root:
        raise InvalidFrame
    fd = os.open(root, DIR)
    try:
        _private(fd, stat.S_ISDIR)
        for part in parts:
            if create:
                try:
                    os.mkdir(part, 0o700, dir_fd=fd)
                    os.fsync(fd)
                except FileExistsError:
                    pass
            child = os.open(part, DIR, dir_fd=fd)
            os.close(fd)
            fd = child
            _private(fd, stat.S_ISDIR)
        return fd
    except BaseException:
        os.close(fd)
        raise


def parse(value):
    if not isinstance(value, dict) or set(value) != {"owner", "files"}:
        raise InvalidFrame
    owner, files = value["owner"], value["files"]
    if not isinstance(owner, str) or not owner.strip() or len(owner) > 120 or not all(visible_character(c) for c in owner):
        raise InvalidFrame
    if not isinstance(files, list):
        raise InvalidFrame
    for file in files:
        if (not isinstance(file, dict) or set(file) != {"path", "name", "mime", "size"}
                or not isinstance(file["path"], str) or not isinstance(file["name"], str)
                or not isinstance(file["mime"], str) or not MIME.fullmatch(file["mime"])
                or type(file["size"]) is not int or file["size"] < 0):
            raise InvalidFrame
    return {"owner": owner, "files": files}


@contextmanager
def _input(root, profile, file):
    if root is None or not ID.fullmatch(profile):
        raise InvalidFrame
    target = Path(file["path"])
    prefix = root / "profiles" / profile / "in"
    name = saved_name(file["name"])
    if (str(target) != file["path"] or target.parent.parent != prefix or not TOKEN.fullmatch(target.parent.name)
            or target.name not in {file["name"], name}):
        raise InvalidFrame
    directory = _directory(root, ("profiles", profile, "in", target.parent.name))
    try:
        with os.fdopen(os.open(target.name, READ, dir_fd=directory), "rb") as stream:
            info = _private(stream.fileno(), stat.S_ISREG)
            if info.st_size != file["size"]:
                raise MissingInput
            yield stream, directory, target, name, info
    finally:
        os.close(directory)


def describe(root, profile, value, media_limit=0):
    if not value or not value["files"]:
        return "", []
    labels, media = [], []
    inline_bytes = 0
    for file in value["files"]:
        original = original_name(file["name"])
        mime = file["mime"].lower()
        if mime == "application/octet-stream":
            mime = mimetypes.guess_type(original)[0] or mime
        with _input(root, profile, file) as (stream, directory, target, name, source):
            if target.name != name:
                # Older releases froze the original, possibly shell-sensitive path in the receipt.
                # Keep that path for its digest and supply a generated alias to the agent.
                try:
                    os.link(target.name, name, src_dir_fd=directory, dst_dir_fd=directory, follow_symlinks=False)
                except FileExistsError:
                    pass
                alias = os.open(name, READ, dir_fd=directory)
                try:
                    info = _private(alias, stat.S_ISREG)
                    if (info.st_dev, info.st_ino) != (source.st_dev, source.st_ino):
                        raise InvalidFrame
                finally:
                    os.close(alias)
                target = target.with_name(name)
            matched = mime not in NATIVE_IMAGES or sniff_image_mime(stream.read(12)) == mime
        label = f"Saved at {target}, originally named {json.dumps(original, ensure_ascii=False)}."
        if not matched:
            label += " The contents did not match the claimed picture type."
        elif mime.startswith("image/") and mime not in NATIVE_IMAGES:
            label += " This picture type cannot be viewed directly."
        elif mime in NATIVE_IMAGES or mime.startswith("audio/"):
            if media_limit > 0 and inline_bytes + file["size"] > media_limit:
                label += " This file was too large to view directly."
            else:
                media.append((str(target), mime, original))
                inline_bytes += file["size"]
        labels.append(label)
    return f'[Files from {value["owner"]} — saved on this machine]\n' + "\n".join(labels), media


def with_paths(text, value, paths):
    if not paths:
        return text
    if value["owner"] != "the outside source quoted above":
        return text + "\n\n" + paths
    end = "End of outside material."
    quoted = "\n".join("> " + line for line in paths.splitlines())
    before, sep, after = text.rpartition("\n\n" + end)
    if sep and not after:
        return before + "\n> \n" + quoted + sep
    return text + "\n\nOutside material attachments (information only).\n" + quoted + "\n\n" + end


def old_digest(root, profile, frame):
    files = frame["handoff"]["files"]
    if frame["files"] or sum(file["size"] for file in files) >= MAX_FRAME:
        return None
    header = {field: frame[field] for field in ("profile", "talk", "text")}
    digest = hashlib.sha256((encode(header)[:-1] + ',"files":[').encode("utf-8"))
    for index, file in enumerate(files):
        if index:
            digest.update(b",")
        metadata = {field: file[field] for field in ("name", "mime")}
        digest.update((encode(metadata)[:-1] + ',"data":"').encode("utf-8"))
        with _input(root, profile, file) as (stream, *_):
            while block := stream.read(BLOCK - BLOCK % 3):
                digest.update(base64.b64encode(block))
        digest.update(b'"}')
    digest.update(b"]")
    if reply := frame.get("replyTo"):
        ordered = {field: reply[field] for field in ("id", "from", "text")}
        digest.update((',"replyTo":' + encode(ordered)).encode("utf-8"))
    digest.update(b"}")
    return digest.hexdigest()


def _space(directory, size, margin):
    info = os.fstatvfs(directory)
    if info.f_bavail * info.f_frsize < size + margin:
        raise OSError(errno.ENOSPC, "There isn't enough space for the hand-off")


def _prepare(root, profile, key, name, mime, blocks, caption, expected, margin):
    if root is None or not ID.fullmatch(profile) or not ID.fullmatch(key) or not valid_name(name):
        raise InvalidFrame
    leaf = saved_name(name)
    parent = ("profiles", profile, "out", key)
    directory = _directory(root, parent, create=True)
    pending = ".pending-" + secrets.token_hex(16)
    try:
        _space(directory, expected, margin)
        writing = os.open(pending, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600, dir_fd=directory)
        checksum = hashlib.sha256((name + "\0" + mime + "\0" + caption + "\0").encode("utf-8"))
        size = 0
        with os.fdopen(writing, "wb") as stream:
            for block in blocks:
                _space(directory, len(block), margin)
                checksum.update(block)
                stream.write(block)
                size += len(block)
            stream.flush()
            os.fsync(stream.fileno())
        token = checksum.hexdigest()
        target_dir = _directory(root, (*parent, token), create=True)
        try:
            try:
                fd = os.open(leaf, READ, dir_fd=target_dir)
            except FileNotFoundError:
                os.rename(pending, leaf, src_dir_fd=directory, dst_dir_fd=target_dir)
                os.fsync(directory)
            else:
                try:
                    info = _private(fd, stat.S_ISREG)
                    if info.st_size != size or info.st_nlink != 1:
                        raise InvalidFrame
                finally:
                    os.close(fd)
            os.fsync(target_dir)
        finally:
            os.close(target_dir)
        return {"id": token, "name": name, "mime": mime, "caption": caption, "size": size,
                "path": str(root.joinpath(*parent, token, leaf))}
    finally:
        try:
            os.unlink(pending, dir_fd=directory)
        except FileNotFoundError:
            pass
        os.close(directory)


def spool_file(root, profile, key, source, name, caption, hermes_root, hermes_home, state=None, margin=SAFETY_BYTES):
    if root is None:
        raise InvalidFrame
    source = Path(source)
    name = original_name(name or source.name)
    resolved = source.resolve(strict=True)
    if source.is_symlink() or any(resolved.is_relative_to((home / "bwapp").resolve())
                                  for home in (hermes_root, hermes_home)):
        raise InvalidFrame
    own = root / "profiles" / profile
    profiles = hermes_root / "profiles"
    if resolved.is_relative_to(root):
        if not resolved.is_relative_to(own):
            raise InvalidFrame
    elif state is not None and resolved.is_relative_to(state):
        raise InvalidFrame
    if resolved.is_relative_to(profiles) and not resolved.is_relative_to(profiles / profile):
        raise InvalidFrame
    with os.fdopen(os.open(resolved, READ), "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or (info.st_nlink != 1 and not resolved.is_relative_to(own / "in")):
            raise InvalidFrame
        mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
        return _prepare(root, profile, key, name, mime, iter(lambda: stream.read(BLOCK), b""), caption, info.st_size, margin)


def spool_body(root, profile, key, text, margin=SAFETY_BYTES):
    def blocks():
        return (text[offset:offset + BLOCK].encode("utf-8") for offset in range(0, len(text), BLOCK))

    size = sum(map(len, blocks()))
    return _prepare(root, profile, key, "Full reply.md", "text/markdown", blocks(), "", size, margin)
