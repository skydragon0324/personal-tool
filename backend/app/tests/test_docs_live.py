"""Live editing, over real WebSocket connections."""

from __future__ import annotations

import json
import threading
import uuid
from collections.abc import Iterator
from contextlib import contextmanager

import pytest
from anyio.from_thread import start_blocking_portal
from fastapi.testclient import TestClient
from pycrdt import Text, XmlElement, XmlFragment, XmlText
from sqlalchemy import select
from sqlalchemy.orm import Session
from starlette.websockets import WebSocketDisconnect

from app.core.config import get_settings
from app.db.session import get_db
from app.main import app
from app.models import DocPage, DocPageState
from app.services import doc_live, doc_page_service
from app.services.doc_content import FORMAT_VERSION
from app.services.doc_state import (
    change_state,
    merge_states,
    new_state,
    open_doc,
    read_state,
    same_content,
)
from app.tests.auth_helpers import bind_client
from app.tests.test_docs import API, People, _doc, _ok, _save, _share, _task, _text, _with_task

ORIGIN = get_settings().cors_origin_list[0]


@pytest.fixture()
def people(client: TestClient, db: Session, monkeypatch: pytest.MonkeyPatch) -> Iterator[People]:
    found = People(client, db)
    # Live sessions use the database from other threads, but tests share one connection. This lock
    # (which any thread can release) means a request and a live session never use it together.
    lock = threading.Lock()

    @contextmanager
    def open_session():
        with lock:
            yield db

    def locked_db():
        lock.acquire()
        try:
            yield db
        finally:
            lock.release()

    monkeypatch.setattr(doc_live, "open_session", open_session)
    monkeypatch.setattr(doc_live, "hub", doc_live.Hub())
    monkeypatch.setattr(doc_live, "SAVE_DELAY_SECONDS", 0.02)
    monkeypatch.setattr(doc_live, "SAVE_RETRY_SECONDS", 0.05)
    monkeypatch.setattr(doc_live, "ACCESS_CHECK_SECONDS", 0.1)
    app.dependency_overrides[get_db] = locked_db
    try:
        # Everyone uses one event loop, like a server process. Otherwise, each WebSocket would get
        # its own, and people in the same room could not reach each other.
        with start_blocking_portal() as portal:
            for person in (found.owner, found.member, found.outsider):
                person.portal = portal
            yield found
            portal.call(doc_live.hub.shut_down)
    finally:
        app.dependency_overrides.clear()


class Live:
    """A small stand-in for the browser's side."""

    def __init__(self, socket) -> None:
        self.socket = socket
        self.doc = open_doc()
        self.edits = 0
        self.saved = 0
        self.access: dict | None = None
        self.people: list[dict] = []
        self.you: int | None = None
        self.save_failed = False

    def hello(self) -> Live:
        self.socket.send_bytes(bytes([doc_live.HELLO]) + self.doc.get_state())
        self.wait(lambda: self.synced)
        return self

    synced = False

    def read(self) -> None:
        message = self.socket.receive_bytes()
        kind, body = message[0], message[1:]
        if kind == doc_live.SYNC:
            length = int.from_bytes(body[:4], "big")
            server_has = body[4 : 4 + length]
            self.doc.apply_update(body[4 + length :])
            self.synced = True
            self.missing = self.doc.get_update(server_has)
        elif kind == doc_live.EDIT:
            self.doc.apply_update(body)
        elif kind == doc_live.PRESENCE:
            presence = json.loads(body)
            self.people, self.you = presence["people"], presence["you"]
        else:
            status = json.loads(body)
            if status["type"] == "saved":
                self.saved = status["edit"]
            elif status["type"] == "access":
                self.access = status
            else:
                self.save_failed = True

    def wait(self, ready) -> None:
        for _ in range(300):
            if ready():
                return
            self.read()
        raise AssertionError("It never happened")

    def send(self, update: bytes) -> int:
        self.edits += 1
        self.socket.send_bytes(
            bytes([doc_live.EDIT]) + self.edits.to_bytes(4, "big") + update
        )
        return self.edits

    def change(self, action) -> int:
        before = self.doc.get_state()
        action(self.doc)
        return self.send(self.doc.get_update(before))

    def type(self, text: str) -> int:
        def add(doc) -> None:
            paragraph = doc.get("content", type=XmlFragment).children.append(
                XmlElement("paragraph")
            )
            paragraph.children.append(XmlText(text))

        return self.change(add)

    def text(self) -> str:
        return json.dumps(read_state(self.doc.get_update()).content, ensure_ascii=False)

    def closed(self) -> int:
        """Read until the server closes the connection, and return why."""
        with pytest.raises(WebSocketDisconnect) as closed:
            for _ in range(300):
                self.read()
        return closed.value.code


@contextmanager
def _live(
    client: TestClient,
    page_id: str,
    *,
    origin: str | None = ORIGIN,
    version: int = FORMAT_VERSION,
):
    headers = {"origin": origin} if origin else {}
    path = f"{API}/live/doc-pages/{page_id}?format={version}"
    with client.websocket_connect(path, headers=headers) as socket:
        yield Live(socket)


def _page(people: People) -> str:
    return _doc(people.owner, people.board_id)["pages"][0]["id"]


def _read_page(client: TestClient, page_id: str) -> dict:
    return _ok(client.get(f"{API}/doc-pages/{page_id}"))


# Converting pages


RICH = {
    "type": "doc",
    "content": [
        {
            "type": "heading",
            "attrs": {"level": 4, "collapsed": True},
            "content": [{"type": "text", "text": "你好 😀"}],
        },
        {
            "type": "columnLayout",
            "attrs": {"align": "center"},
            "content": [
                {
                    "type": "column",
                    "attrs": {"width": 2.5, "background": "#eef4f2"},
                    "content": [
                        {
                            "type": "paragraph",
                            "content": [
                                {"type": "text", "text": "a "},
                                {
                                    "type": "text",
                                    "text": "b",
                                    "marks": [
                                        {"type": "bold"},
                                        {"type": "link", "attrs": {"href": "https://example.com"}},
                                    ],
                                },
                                {"type": "taskReference", "attrs": {"taskId": str(uuid.uuid4())}},
                                {"type": "text", "text": " c"},
                            ],
                        }
                    ],
                },
                {"type": "column", "content": [{"type": "paragraph"}]},
            ],
        },
        {
            "type": "table",
            "content": [
                {
                    "type": "tableRow",
                    "content": [
                        {
                            "type": "tableCell",
                            "attrs": {"colspan": 2, "rowspan": 1, "colwidth": [120, 80]},
                            "content": [{"type": "paragraph"}],
                        }
                    ],
                }
            ],
        },
    ],
}


def test_pages_convert_to_shared_documents_and_back_unchanged() -> None:
    state = read_state(new_state("Title 😀", "Subtitle", RICH))
    assert (state.title, state.subtitle) == ("Title 😀", "Subtitle")
    assert same_content(state.content, RICH)
    # Whole numbers stay whole numbers, which heading levels and table sizes depend on.
    level = state.content["content"][0]["attrs"]["level"]
    assert (level, type(level)) == (4, int)
    assert "[120, 80]" in json.dumps(state.content)
    assert same_content(read_state(new_state("T", "", None)).content, None)


def test_a_server_change_keeps_what_people_are_typing_in_other_blocks() -> None:
    start = new_state("T", "", _text("one", "two", "three"))
    typing = open_doc(start)
    typing.get("content", type=XmlFragment).children[0].children[0].insert(0, "live ")
    changed = change_state(start, title="T", subtitle="", content=_text("one", "new", "three"))
    for merged in (
        merge_states(typing.get_update(), changed),
        merge_states(changed, typing.get_update()),
    ):
        assert same_content(read_state(merged).content, _text("live one", "new", "three"))


# Sessions


def test_people_edit_together_and_saved_means_in_the_database(people: People, db: Session) -> None:
    page_id = _page(people)
    _ok(_save(people.owner, page_id, 1, content=_text("From before")))
    with _live(people.owner, page_id) as one, _live(people.member, page_id) as two:
        one.hello()
        two.hello()
        assert "From before" in one.text() and one.text() == two.text()

        first = one.type("From the owner")
        second = two.type("From the member")
        one.wait(lambda: one.saved >= first and "From the member" in one.text())
        two.wait(lambda: two.saved >= second and "From the owner" in two.text())
        assert one.text() == two.text()

        # Each of them is only told about their own edits, once those are in the page.
        page = _read_page(people.owner, page_id)
        for text in ("From before", "From the owner", "From the member"):
            assert text in json.dumps(page["content"])
        assert {person["display_name"] for person in page["contributors"]} == {
            "Test Owner",
            "Mate",
        }
        assert page["version"] > 2
    # The search, history and other features use the same content.
    found = _ok(people.owner.get(f"{API}/docs", params={"query": "from the member"}))
    assert found[0]["match"]["page_id"] == page_id
    history = _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions"))
    assert set(history[0]["contributor_names"]) == {"Test Owner", "Mate"}


def test_work_done_offline_is_merged_after_reconnecting(people: People) -> None:
    page_id = _page(people)
    with _live(people.owner, page_id) as first:
        first.hello()
        number = first.type("Before")
        first.wait(lambda: first.saved >= number)
        offline = first.doc
    # Offline, they add one block and delete another. Meanwhile, someone else edits too.
    offline.get("content", type=XmlFragment).children.append(
        XmlElement("paragraph")
    ).children.append(XmlText("Offline"))
    del offline.get("content", type=XmlFragment).children[0]
    with _live(people.member, page_id) as other:
        other.hello()
        number = other.type("Online")
        other.wait(lambda: other.saved >= number)

    with _live(people.owner, page_id) as again:
        again.doc = offline
        again.hello()
        number = again.send(again.missing)
        again.wait(lambda: again.saved >= number)
        content = json.dumps(_read_page(people.owner, page_id)["content"])
        assert "Offline" in content and "Online" in content and "Before" not in content

        # Sending the same thing again changes nothing, and is still confirmed.
        version = _read_page(people.owner, page_id)["version"]
        number = again.send(again.missing)
        again.wait(lambda: again.saved >= number)
        assert _read_page(people.owner, page_id)["version"] == version


def test_titles_are_shared_and_an_empty_one_keeps_the_last(people: People) -> None:
    page_id = _page(people)
    with _live(people.owner, page_id) as live:
        live.hello()

        def rename(title: str):
            def action(doc) -> None:
                text = doc.get("title", type=Text)
                text.clear()
                text += title

            number = live.change(action)
            live.wait(lambda: live.saved >= number)
            return _read_page(people.owner, page_id)["title"]

        assert rename("  New   name ") == "New name"
        assert rename("") == "New name"
        # Renaming it elsewhere, such as in the page tree, reaches the live session.
        version = _read_page(people.owner, page_id)["version"]
        _ok(_save(people.owner, page_id, version, title="From the tree"))
        live.wait(lambda: read_state(live.doc.get_update()).title == "From the tree")


def test_restoring_a_version_reaches_everyone_and_keeps_them_connected(people: People) -> None:
    page_id = _page(people)
    _ok(_save(people.owner, page_id, 1, content=_text("First")))
    _ok(_save(people.owner, page_id, 2, content=_text("Second"), new_revision=True))
    history = _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions"))
    first = next(item for item in history if item["version"] == 2)
    with _live(people.member, page_id) as live:
        live.hello()
        assert "Second" in live.text()
        restore = f"{API}/doc-pages/{page_id}/revisions/{first['id']}/restore"
        _ok(people.owner.post(restore, json={"expected_version": 3}))
        live.wait(lambda: "First" in live.text() and "Second" not in live.text())
        number = live.type("After")
        live.wait(lambda: live.saved >= number)
    content = json.dumps(_read_page(people.owner, page_id)["content"])
    assert "First" in content and "After" in content
    texts = [
        json.dumps(
            _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions/{item['id']}"))["content"]
        )
        for item in _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions"))
    ]
    assert any("Second" in text for text in texts)


def test_two_server_processes_keep_each_others_edits(people: People, db: Session) -> None:
    """Each process has its own room. Whichever saves second merges with the first."""
    page_id = uuid.UUID(_page(people))
    owner = uuid.UUID(_ok(people.owner.get(f"{API}/auth/me"))["id"])
    start = doc_page_service.load_live_state(db, page_id)
    assert start is not None
    # Opening it again does not make it again: that would repeat all the content when merged.
    assert doc_page_service.load_live_state(db, page_id) == start

    def edited(text: str) -> bytes:
        doc = open_doc(start.state)
        paragraph = doc.get("content", type=XmlFragment).children.append(XmlElement("paragraph"))
        paragraph.children.append(XmlText(text))
        return doc.get_update()

    one = doc_page_service.save_live_page(db, page_id, edited("One"), start.revision, [owner])
    two = doc_page_service.save_live_page(
        db, page_id, edited("Two"), start.revision, [uuid.UUID(people.member_id)]
    )
    assert one and not one.has_other_edits
    assert two and two.has_other_edits
    content = json.dumps(read_state(two.state).content)
    assert content.count("One") == 1 and content.count("Two") == 1
    # The first process finds the other's edits at its next check.
    newer = doc_page_service.newer_state(db, page_id, one.revision)
    assert newer and newer.state == two.state
    assert doc_page_service.newer_state(db, page_id, newer.revision) is None


def test_a_failed_save_is_reported_retried_and_not_confirmed(
    people: People, monkeypatch: pytest.MonkeyPatch
) -> None:
    page_id = _page(people)
    real = doc_page_service.save_live_page
    failures = [RuntimeError("database down"), RuntimeError("still down")]

    def sometimes(*args):
        if failures:
            raise failures.pop()
        return real(*args)

    monkeypatch.setattr(doc_page_service, "save_live_page", sometimes)
    with _live(people.owner, page_id) as live:
        live.hello()
        number = live.type("Kept safe")
        live.wait(lambda: live.save_failed)
        assert live.saved < number
        live.wait(lambda: live.saved >= number)
    assert "Kept safe" in json.dumps(_read_page(people.owner, page_id)["content"])


def test_edits_are_saved_when_the_last_person_leaves_at_once(people: People) -> None:
    page_id = _page(people)
    with _live(people.owner, page_id) as live:
        live.hello()
        live.type("Quick")
        # Wait until the server has it, without waiting for it to be saved.
        live.socket.send_bytes(bytes([doc_live.PRESENCE]) + b"null")
        live.wait(lambda: bool(live.people))
    for _ in range(100):
        if "Quick" in json.dumps(_read_page(people.owner, page_id)["content"]):
            return
        threading.Event().wait(0.05)
    raise AssertionError("The edit was lost")


def test_unsafe_live_content_is_never_in_the_saved_copy(people: People) -> None:
    """Other people's editors block it too, but reading, search and exports rely on this."""
    page_id = _page(people)
    task = _task(people.owner, people.board_id)

    def attack(doc) -> None:
        content = doc.get("content", type=XmlFragment).children
        content.append(XmlElement("iframe")).attributes["src"] = "https://evil.example"
        content.append(XmlElement("image")).attributes["src"] = "https://evil.example/x.png"
        button = content.append(XmlElement("docButton"))
        button.attributes["href"] = "javascript:alert(1)"
        button.attributes["label"] = "Safe label"
        column = content.append(XmlElement("columnLayout")).children.append(XmlElement("column"))
        column.attributes["background"] = "red;position:fixed"
        paragraph = column.children.append(XmlElement("paragraph"))
        text = paragraph.children.append(XmlText())
        text.insert(0, "Kept text", {"link": {"href": "java\nscript:alert(1)"}})
        paragraph.children.append(XmlElement("taskReference")).attributes["taskId"] = task["id"]

    with _live(people.owner, page_id) as live:
        live.hello()
        number = live.change(attack)
        live.wait(lambda: live.saved >= number)
    saved = json.dumps(_read_page(people.owner, page_id)["content"])
    for bad in ("iframe", "evil.example", "script:", "position:fixed"):
        assert bad not in saved
    assert "Kept text" in saved and "Safe label" in saved
    pages = _ok(people.owner.get(f"{API}/tasks/{task['id']}/doc-pages"))
    assert [(item["page_id"], item["linked"]) for item in pages] == [(page_id, False)]


def test_a_live_editor_cannot_link_a_task_they_cannot_open(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    secret = _task(people.owner, people.board_id, "Secret")
    _share(people.owner, doc["id"], "outsider", "edit")

    def reference(doc) -> None:
        paragraph = doc.get("content", type=XmlFragment).children.append(XmlElement("paragraph"))
        node = paragraph.children.append(XmlElement("taskReference"))
        node.attributes["taskId"] = secret["id"]

    with _live(people.outsider, page_id) as live:
        live.hello()
        number = live.change(reference)
        live.wait(lambda: live.saved >= number)
    assert _ok(people.owner.get(f"{API}/tasks/{secret['id']}/doc-pages")) == []


# Access


def test_who_can_connect(people: People, db: Session) -> None:
    page_id = _page(people)

    def refused(client: TestClient, **options) -> int:
        with _live(client, page_id, **options) as live:
            return live.closed()

    assert refused(people.outsider) == doc_live.CLOSE_NO_ACCESS
    assert refused(bind_client(db)) == doc_live.CLOSE_SIGNED_OUT
    # Another site could otherwise use a visitor's cookies, because CORS does not cover WebSockets.
    assert refused(people.owner, origin="https://evil.example") == doc_live.CLOSE_BAD_ORIGIN
    assert refused(people.owner, origin=None) == doc_live.CLOSE_BAD_ORIGIN
    # An editor that does not know the newest blocks would delete them.
    assert refused(people.owner, version=1) == doc_live.CLOSE_RELOAD_APP
    # Nobody who was refused made the shared document, or was sent anything from it.
    assert db.scalar(select(DocPageState.page_id)) is None


@pytest.mark.parametrize("role", ["view", "comment"])
def test_readers_see_live_changes_but_cannot_make_any(people: People, role: str) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _share(people.owner, doc["id"], "outsider", role)
    with _live(people.owner, page_id) as owner, _live(people.outsider, page_id) as reader:
        owner.hello()
        reader.hello()
        assert reader.access == {"type": "access", "role": role, "can_edit": False}
        reader.access = None
        ignored = reader.type("Not allowed")
        reader.wait(lambda: reader.access is not None)

        number = owner.type("Allowed")
        owner.wait(lambda: owner.saved >= number)
        reader.wait(lambda: "Allowed" in reader.text())
        assert "Not allowed" not in owner.text()
        assert reader.saved < ignored
    assert "Not allowed" not in json.dumps(_read_page(people.owner, page_id)["content"])


def test_removing_access_ends_the_session_and_stops_new_content(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _share(people.owner, doc["id"], "outsider", "edit")
    with _live(people.outsider, page_id) as live, _live(people.owner, page_id) as owner:
        live.hello()
        owner.hello()
        number = live.type("While allowed")
        live.wait(lambda: live.saved >= number)
        _ok(people.owner.delete(f"{API}/docs/{doc['id']}/shares/{people.outsider_id}"))
        assert live.closed() == doc_live.CLOSE_NO_ACCESS
        number = owner.type("After removal")
        owner.wait(lambda: owner.saved >= number)
    assert "After removal" not in live.text()
    assert "While allowed" in json.dumps(_read_page(people.owner, page_id)["content"])


def test_logging_out_ends_the_session(people: People) -> None:
    page_id = _page(people)
    with _live(people.member, page_id) as live:
        live.hello()
        _ok(people.member.post(f"{API}/auth/logout"), 204)
        assert live.closed() == doc_live.CLOSE_SIGNED_OUT


@pytest.mark.parametrize("stop", ["archive", "protect document", "protect page"])
def test_archiving_or_protecting_stops_live_edits(people: People, stop: str) -> None:
    doc = _doc(people.owner, people.board_id)
    doc_path, page_id = f"{API}/docs/{doc['id']}", doc["pages"][0]["id"]
    with _live(people.member, page_id) as live:
        live.hello()
        number = live.type("Before")
        live.wait(lambda: live.saved >= number)
        if stop == "archive":
            _ok(people.owner.post(f"{doc_path}/archive"))
        elif stop == "protect document":
            _ok(people.owner.patch(f"{doc_path}/settings", json={"is_protected": True}))
        else:
            path = f"{API}/doc-pages/{page_id}/protection"
            _ok(people.owner.put(path, json={"is_protected": True}))
        live.wait(lambda: live.access is not None and not live.access["can_edit"])
        live.access = None
        live.type("After")
        live.wait(lambda: live.access is not None)
    content = json.dumps(_read_page(people.owner, page_id)["content"])
    assert "Before" in content and "After" not in content


def test_deleting_a_page_ends_its_session(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page = _ok(people.owner.post(f"{API}/docs/{doc['id']}/pages", json={"title": "Gone"}), 201)
    with _live(people.member, page["id"]) as live:
        live.hello()
        _ok(people.owner.delete(f"{API}/doc-pages/{page['id']}"))
        assert live.closed() == doc_live.CLOSE_NO_ACCESS


def test_the_server_says_who_people_are(people: People) -> None:
    page_id = _page(people)
    with _live(people.owner, page_id) as owner, _live(people.member, page_id) as member:
        owner.hello()
        member.hello()
        cursor = {"anchor": {"item": None}, "head": {"item": None}}
        member.socket.send_bytes(bytes([doc_live.PRESENCE]) + json.dumps(cursor).encode())
        owner.wait(lambda: any(person["cursor"] == cursor for person in owner.people))
        assert {person["name"] for person in owner.people} == {"Test Owner", "Mate"}
        mate = next(person for person in owner.people if person["cursor"])
        assert (mate["name"], mate["user_id"]) == ("Mate", people.member_id)
        assert owner.you != mate["id"]

        # A browser can only send where its cursor is, never who it is.
        fake = {"anchor": None, "name": "Test Owner"}
        member.socket.send_bytes(bytes([doc_live.PRESENCE]) + json.dumps(fake).encode())
        assert member.closed() == doc_live.CLOSE_BAD_MESSAGE
        owner.wait(lambda: len(owner.people) == 1)


@pytest.mark.parametrize(
    "message",
    [b"", b"\x09", bytes([doc_live.EDIT]) + b"\x00\x00\x00\x01\xff\xff\xff", bytes([doc_live.PRESENCE]) + b"{"],
)
def test_broken_messages_only_end_their_own_session(people: People, message: bytes) -> None:
    page_id = _page(people)
    with _live(people.owner, page_id) as owner, _live(people.member, page_id) as member:
        owner.hello()
        member.hello()
        member.socket.send_bytes(message)
        assert member.closed() == doc_live.CLOSE_BAD_MESSAGE
        number = owner.type("Still working")
        owner.wait(lambda: owner.saved >= number)


def test_an_older_app_cannot_overwrite_newer_blocks(people: People, db: Session) -> None:
    page_id = _page(people)
    _ok(_save(people.owner, page_id, 1, content=RICH, format_version=FORMAT_VERSION))
    assert _read_page(people.owner, page_id)["format_version"] == 2
    refused = _save(people.owner, page_id, 2, content=_text("All gone"))
    assert (refused.status_code, refused.json()["code"]) == (409, "doc_reload_app")
    # It can still rename the page, because that keeps the content.
    _ok(_save(people.owner, page_id, 2, title="Renamed"))
    page = db.get(DocPage, uuid.UUID(page_id))
    assert page is not None and same_content(page.content, RICH)

    # A setting that the second version would drop.
    icons = _doc(people.owner, people.board_id, "Icons")["pages"][0]["id"]
    heading = {"type": "heading", "attrs": {"level": 2, "icon": "flag"}}
    content = {"type": "doc", "content": [heading]}
    _ok(_save(people.owner, icons, 1, content=content, format_version=FORMAT_VERSION))
    assert _read_page(people.owner, icons)["format_version"] == FORMAT_VERSION == 3
    refused = _save(people.owner, icons, 2, content=_text("All gone"), format_version=2)
    assert (refused.status_code, refused.json()["code"]) == (409, "doc_reload_app")

    other = _doc(people.owner, people.board_id, "Other")
    plain = other["pages"][0]["id"]
    _ok(_save(people.owner, plain, 1, content=_with_task(str(uuid.uuid4()))))
    assert _read_page(people.owner, plain)["format_version"] == 1
