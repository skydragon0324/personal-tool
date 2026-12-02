"""Live editing of pages over WebSockets.

Each page that is open somewhere has a room with one shared (Yjs) document. Rooms and their documents
are only used on the event loop's thread. Database work runs on other threads, which get and return
bytes (see `doc_state.py`).

Messages are binary. The first byte is the type.

From the browser:
  0 hello     the browser's state vector, which says what it already has
  1 edit      a number (4 bytes, big-endian) that goes up with each edit, then a Yjs update
  2 presence  JSON: where the cursor is, or null

From the server:
  0 sync      the length of the server's state vector (4 bytes), that state vector, then a Yjs
              update with what the browser is missing. The browser answers with what the server is
              missing, as an edit.
  1 edit      a Yjs update from someone else
  2 presence  JSON: the people here. The server adds who they are, so nobody can use another name.
  3 status    JSON: `access` (what you can do), `saved` (the number of your last edit that is in the
              database) or `save_failed` (the server keeps trying)

Several server processes can have the same page open. Each one saves by merging with what is in the
database, and regularly looks for changes made by the others.

Access is checked when a session opens, then every ACCESS_CHECK_SECONDS for everyone in the room,
and before an edit if the last check is older than EDIT_ACCESS_MAX_AGE. Sessions that can only read
or comment can never change the document: their edits are dropped here.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
import uuid
from collections.abc import Callable
from contextlib import AbstractContextManager, contextmanager
from dataclasses import dataclass, field
from itertools import count
from typing import Any, TypeVar

from fastapi import WebSocket, WebSocketDisconnect
from pycrdt import Doc as YDoc
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.db.session import get_db
from app.services.doc_content import FORMAT_VERSION
from app.services.doc_state import open_doc
from app.services.session_service import find_session

logger = logging.getLogger(__name__)

HELLO, EDIT, PRESENCE, STATUS = 0, 1, 2, 3
SYNC = 0

# Why the server closed the connection. The browser shows something different for each.
CLOSE_BAD_MESSAGE = 4400
CLOSE_SIGNED_OUT = 4401
CLOSE_BAD_ORIGIN = 4403
CLOSE_NO_ACCESS = 4404
CLOSE_TOO_LARGE = 4413
CLOSE_RELOAD_APP = 4426
CLOSE_TOO_SLOW = 4429
CLOSE_RESTARTING = 1012

SAVE_DELAY_SECONDS = 0.7
SAVE_RETRY_SECONDS = 3.0
ACCESS_CHECK_SECONDS = 2.0
EDIT_ACCESS_MAX_AGE = 1.0
MAX_EDIT_BYTES = 4_000_000
MAX_STATE_BYTES = 16_000_000
MAX_PRESENCE_BYTES = 4_000
MAX_QUEUED_MESSAGES = 1_000

T = TypeVar("T")


@contextmanager
def _default_session():
    sessions = get_db()
    db = next(sessions)
    try:
        yield db
    except BaseException:
        db.rollback()
        raise
    finally:
        sessions.close()


# Tests replace this, so live sessions use the test's database connection.
open_session: Callable[[], AbstractContextManager[Session]] = _default_session


async def _with_db(work: Callable[[Session], T]) -> T:
    def run() -> T:
        with open_session() as db:
            return work(db)

    return await asyncio.to_thread(run)


@dataclass(frozen=True)
class Access:
    user_id: uuid.UUID
    name: str
    role: str
    can_edit: bool


def check_access(db: Session, cookie: str | None, page_id: uuid.UUID) -> Access | int:
    """What this session can do with the page, or the code to close the connection with."""
    from app.services.doc_access import can_edit_page, find_page_access

    found = find_session(db, cookie)
    if found is None:
        db.rollback()
        return CLOSE_SIGNED_OUT
    user, _session = found
    access = find_page_access(db, user.id, page_id)
    if access is None:
        db.rollback()
        return CLOSE_NO_ACCESS
    page, doc, role = access
    result = Access(user.id, user.display_name, role, can_edit_page(doc, page, role))
    db.rollback()
    return result


_connection_ids = count(1)


@dataclass(eq=False)
class Connection:
    socket: WebSocket
    cookie: str | None
    access: Access
    checked_at: float
    id: int = field(default_factory=lambda: next(_connection_ids))
    cursor: Any = None
    # The last edit applied to the room's document, and the last one that is in the database.
    last_edit: int = 0
    saved_edit: int = 0
    synced: bool = False
    close_code: int | None = None
    queue: asyncio.Queue[bytes | None] = field(
        default_factory=lambda: asyncio.Queue(MAX_QUEUED_MESSAGES)
    )

    def send(self, message: bytes) -> None:
        if self.close_code is not None:
            return
        try:
            self.queue.put_nowait(message)
        except asyncio.QueueFull:
            # It can reconnect and sync. Waiting for it would hold up everyone else.
            self.close(CLOSE_TOO_SLOW)

    def send_status(self, kind: str, **values: Any) -> None:
        self.send(bytes([STATUS]) + json.dumps({"type": kind, **values}).encode())

    def send_access(self) -> None:
        self.send_status("access", role=self.access.role, can_edit=self.access.can_edit)

    def close(self, code: int) -> None:
        if self.close_code is not None:
            return
        self.close_code = code
        # Stop sending page content straight away. The sender then closes the socket.
        while not self.queue.empty():
            self.queue.get_nowait()
        self.queue.put_nowait(None)

    async def run_sender(self) -> None:
        while (message := await self.queue.get()) is not None:
            await self.socket.send_bytes(message)
        await self.socket.close(self.close_code or CLOSE_BAD_MESSAGE)


class Room:
    def __init__(self, page_id: uuid.UUID, state: bytes, revision: int) -> None:
        self.page_id = page_id
        self.doc: YDoc = open_doc(state)
        self.revision = revision
        self.size = len(state)
        # What the last change really added, or None if it had no effect.
        self.effect: bytes | None = None
        self.subscription = self.doc.observe(self._record_effect)
        self.connections: set[Connection] = set()
        # People with edits that are not saved yet, oldest first.
        self.editors: dict[uuid.UUID, None] = {}
        self.unsaved = False
        self.gone = False
        self.saving = asyncio.Lock()
        self.save_wanted = asyncio.Event()
        self.check_wanted = asyncio.Event()
        self.tasks = [
            asyncio.create_task(self._save_loop()),
            asyncio.create_task(self._check_loop()),
        ]

    def _record_effect(self, event: Any) -> None:
        self.effect = event.update

    # Messages

    def broadcast(self, message: bytes, *, besides: Connection | None = None) -> None:
        for connection in list(self.connections):
            if connection is not besides and connection.synced:
                connection.send(message)

    def send_people(self) -> None:
        people = [
            {
                "id": connection.id,
                "user_id": str(connection.access.user_id),
                "name": connection.access.name,
                "can_edit": connection.access.can_edit,
                "cursor": connection.cursor,
            }
            for connection in self.connections
            if connection.synced and connection.close_code is None
        ]
        for connection in list(self.connections):
            payload = json.dumps({"you": connection.id, "people": people}).encode()
            if connection.synced:
                connection.send(bytes([PRESENCE]) + payload)

    async def receive(self, connection: Connection, message: bytes) -> None:
        kind, body = message[0] if message else -1, message[1:]
        if kind == HELLO:
            self._sync(connection, body)
        elif kind == EDIT and len(body) >= 4:
            await self._edit(connection, int.from_bytes(body[:4], "big"), body[4:])
        elif kind == PRESENCE:
            self._move_cursor(connection, body)
        else:
            connection.close(CLOSE_BAD_MESSAGE)

    def _sync(self, connection: Connection, state_vector: bytes) -> None:
        try:
            missing = self.doc.get_update(state_vector or None)
        except Exception:
            connection.close(CLOSE_BAD_MESSAGE)
            return
        ours = self.doc.get_state()
        connection.synced = True
        connection.send_access()
        connection.send(bytes([SYNC]) + len(ours).to_bytes(4, "big") + ours + missing)
        self.send_people()

    async def _edit(self, connection: Connection, number: int, update: bytes) -> None:
        if not connection.synced:
            connection.close(CLOSE_BAD_MESSAGE)
            return
        if time.monotonic() - connection.checked_at > EDIT_ACCESS_MAX_AGE:
            await self.check(connection)
        if connection.close_code is not None or self.gone:
            return
        if not connection.access.can_edit:
            # Say so again: the browser must not show these edits as saved.
            connection.send_access()
            return
        if len(update) > MAX_EDIT_BYTES or self.size + len(update) > MAX_STATE_BYTES:
            connection.close(CLOSE_TOO_LARGE)
            return
        self.effect = None
        try:
            self.doc.apply_update(update)
        except Exception:
            connection.close(CLOSE_BAD_MESSAGE)
            return
        self.size += len(update)
        connection.last_edit = max(connection.last_edit, number)
        # A browser that reconnects can repeat old edits, which are not this person's work.
        if self.effect is not None:
            self.broadcast(bytes([EDIT]) + self.effect, besides=connection)
            self.editors.pop(connection.access.user_id, None)
            self.editors[connection.access.user_id] = None
            self.unsaved = True
        self.save_wanted.set()

    def _move_cursor(self, connection: Connection, body: bytes) -> None:
        if len(body) > MAX_PRESENCE_BYTES:
            connection.close(CLOSE_BAD_MESSAGE)
            return
        try:
            cursor = json.loads(body)
        except ValueError:
            connection.close(CLOSE_BAD_MESSAGE)
            return
        if cursor is not None and not (
            isinstance(cursor, dict) and set(cursor) <= {"anchor", "head"}
        ):
            connection.close(CLOSE_BAD_MESSAGE)
            return
        connection.cursor = cursor
        if connection.synced:
            self.send_people()

    # Access

    async def check(self, connection: Connection) -> None:
        cookie = connection.cookie
        result = await _with_db(lambda db: check_access(db, cookie, self.page_id))
        if isinstance(result, int):
            connection.close(result)
            return
        connection.checked_at = time.monotonic()
        changed = result != connection.access
        connection.access = result
        if changed:
            connection.send_access()
            self.send_people()

    async def _check_loop(self) -> None:
        while True:
            try:
                await asyncio.wait_for(self.check_wanted.wait(), ACCESS_CHECK_SECONDS)
            except TimeoutError:
                pass
            self.check_wanted.clear()
            try:
                for connection in list(self.connections):
                    await self.check(connection)
                await self._load_changes()
            except asyncio.CancelledError:
                raise
            except Exception:
                logger.exception("Could not check live page %s", self.page_id)
                # Access can't be confirmed, so do not keep sending content for long.
                limit = time.monotonic() - ACCESS_CHECK_SECONDS * 5
                for connection in list(self.connections):
                    if connection.checked_at < limit:
                        connection.close(CLOSE_RESTARTING)

    async def _load_changes(self) -> None:
        """Get edits saved by something else: a normal request, or another server process."""
        from app.services.doc_page_service import newer_state

        async with self.saving:
            revision = self.revision
            newer = await _with_db(lambda db: newer_state(db, self.page_id, revision))
            if newer is not None:
                self._merge(newer.state, newer.revision, share=True)

    def _merge(self, state: bytes, revision: int, *, share: bool) -> None:
        if share:
            self.doc.apply_update(state)
            # Everything is sent, not only what is new, because that could leave out deletions.
            # Applying an edit twice has no effect.
            self.broadcast(bytes([EDIT]) + state)
        self.revision = revision
        self.size = len(state)

    # Saving

    async def _save_loop(self) -> None:
        while True:
            await self.save_wanted.wait()
            await asyncio.sleep(SAVE_DELAY_SECONDS)
            self.save_wanted.clear()
            if not await self.save():
                await asyncio.sleep(SAVE_RETRY_SECONDS)
                self.save_wanted.set()

    async def save(self) -> bool:
        """Save the document and tell everyone which of their edits are safe. False if it failed."""
        from app.services.doc_page_service import save_live_page

        async with self.saving:
            if self.gone:
                return True
            edits = {connection: connection.last_edit for connection in self.connections}
            if self.unsaved:
                editors = list(self.editors)
                state = self.doc.get_update()
                revision = self.revision
                self.unsaved = False
                self.editors = {}
                try:
                    saved = await _with_db(
                        lambda db: save_live_page(db, self.page_id, state, revision, editors)
                    )
                except Exception:
                    logger.exception("Could not save live page %s", self.page_id)
                    # Keep everyone in order: these people, then anyone who edited meanwhile.
                    newer = self.editors
                    self.editors = {
                        **{editor: None for editor in editors if editor not in newer},
                        **newer,
                    }
                    self.unsaved = True
                    for connection in self.connections:
                        connection.send_status("save_failed")
                    return False
                if saved is None:
                    self.close_all(CLOSE_NO_ACCESS)
                    return True
                self._merge(saved.state, saved.revision, share=saved.has_other_edits)
            for connection, number in edits.items():
                if number > connection.saved_edit:
                    connection.saved_edit = number
                    connection.send_status("saved", edit=number)
            return True

    def close_all(self, code: int) -> None:
        self.gone = code == CLOSE_NO_ACCESS
        for connection in list(self.connections):
            connection.close(code)

    async def stop(self) -> None:
        for task in self.tasks:
            task.cancel()
        await asyncio.gather(*self.tasks, return_exceptions=True)


class Hub:
    def __init__(self) -> None:
        self.rooms: dict[uuid.UUID, Room] = {}
        self.opening: dict[uuid.UUID, asyncio.Lock] = {}
        self.loop: asyncio.AbstractEventLoop | None = None

    async def join(self, page_id: uuid.UUID, connection: Connection) -> Room | None:
        from app.services.doc_page_service import load_live_state

        self.loop = asyncio.get_running_loop()
        # One at a time for each page, so a page never gets two rooms.
        async with self.opening.setdefault(page_id, asyncio.Lock()):
            room = self.rooms.get(page_id)
            if room is None or room.gone:
                saved = await _with_db(lambda db: load_live_state(db, page_id))
                if saved is None:
                    return None
                room = Room(page_id, saved.state, saved.revision)
                self.rooms[page_id] = room
            room.connections.add(connection)
            return room

    async def leave(self, room: Room, connection: Connection) -> None:
        room.connections.discard(connection)
        room.send_people()
        if room.connections:
            return
        async with self.opening.setdefault(room.page_id, asyncio.Lock()):
            # Keep the room while it has unsaved edits. Its save loop keeps trying.
            while not room.connections and not await room.save():
                await asyncio.sleep(SAVE_RETRY_SECONDS)
            if room.connections or room.unsaved:
                return
            if self.rooms.get(room.page_id) is room:
                del self.rooms[room.page_id]
                self.opening.pop(room.page_id, None)
        await room.stop()

    async def shut_down(self) -> None:
        """Save everything before the server stops. Browsers reconnect when it is back."""
        for room in list(self.rooms.values()):
            room.close_all(CLOSE_RESTARTING)
            await room.save()
            await room.stop()
        self.rooms.clear()


hub = Hub()


def page_changed(page_id: uuid.UUID) -> None:
    """Check a page's live session now: its content, or who can edit it, was just changed.

    Safe to call from any thread. Sessions in other processes find out at their next check.
    """
    loop = hub.loop
    if loop is None or loop.is_closed():
        return

    def wake() -> None:
        room = hub.rooms.get(page_id)
        if room is not None:
            room.check_wanted.set()

    try:
        loop.call_soon_threadsafe(wake)
    except RuntimeError:
        # The server is stopping.
        pass


async def serve(socket: WebSocket, page_id: uuid.UUID, format_version: int) -> None:
    """Run one live session, from opening to closing."""
    settings = get_settings()
    await socket.accept()
    # Browsers send cookies with WebSockets from any site, and CORS does not apply to them.
    if socket.headers.get("origin") not in settings.cors_origin_list:
        await socket.close(CLOSE_BAD_ORIGIN)
        return
    if format_version != FORMAT_VERSION:
        await socket.close(CLOSE_RELOAD_APP)
        return
    cookie = socket.cookies.get(settings.session_cookie_name)
    access = await _with_db(lambda db: check_access(db, cookie, page_id))
    if isinstance(access, int):
        await socket.close(access)
        return
    connection = Connection(socket, cookie, access, time.monotonic())
    room = await hub.join(page_id, connection)
    if room is None:
        await socket.close(CLOSE_NO_ACCESS)
        return

    async def receive() -> None:
        while connection.close_code is None:
            await room.receive(connection, await socket.receive_bytes())

    sender = asyncio.create_task(connection.run_sender())
    receiver = asyncio.create_task(receive())
    try:
        # Whichever ends first: the browser left, or the server closed the connection.
        await asyncio.wait({sender, receiver}, return_when=asyncio.FIRST_COMPLETED)
        if connection.close_code is not None and not sender.done():
            await asyncio.wait({sender}, timeout=5)
    finally:
        for task in (sender, receiver):
            task.cancel()
        results = await asyncio.gather(sender, receiver, return_exceptions=True)
        for result in results:
            if isinstance(result, Exception) and not isinstance(
                result, (WebSocketDisconnect, RuntimeError)
            ):
                logger.error("Live session failed", exc_info=result)
        # Also runs if the server is cancelling this session, so its edits are still saved.
        await asyncio.shield(hub.leave(room, connection))
