from __future__ import annotations

import uuid
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.main import app
from app.models import DocAttachment, DocPage, DocPageRevision, DocPageTask
from app.services.doc_content import doc_text
from app.services.storage import get_storage
from app.tests.auth_helpers import bind_client, register_user

API = "/api/v1"
DAY = date.today().isoformat()
PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 32


class People:
    """The board owner, a board member and someone outside the board, each signed in."""

    def __init__(self, owner: TestClient, db: Session) -> None:
        self.owner = owner
        self.member = bind_client(db)
        self.member_id = register_user(self.member, login_id="mate", display_name="Mate")["user"]["id"]
        self.outsider = bind_client(db)
        self.outsider_id = register_user(
            self.outsider, login_id="outsider", display_name="Outsider"
        )["user"]["id"]
        self.board_id = _own_board(owner)
        response = owner.post(f"{API}/boards/{self.board_id}/members", json={"login_id": "mate"})
        assert response.status_code == 201, response.text


@pytest.fixture(autouse=True)
def upload_folder(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(get_settings(), "upload_dir", str(tmp_path))


@pytest.fixture()
def people(client: TestClient, db: Session):
    try:
        yield People(client, db)
    finally:
        app.dependency_overrides.clear()


def _own_board(client: TestClient) -> str:
    return next(item["id"] for item in client.get(f"{API}/boards").json() if item["role"] == "owner")


def _ok(response, status: int = 200):
    assert response.status_code == status, response.text
    return response.json() if response.content else None


def _doc(client: TestClient, board_id: str, title: str = "Handbook") -> dict:
    return _ok(client.post(f"{API}/docs", json={"board_id": board_id, "title": title}), 201)


def _page(client: TestClient, doc_id: str, title: str, parent: str | None = None) -> dict:
    payload = {"title": title, "parent_page_id": parent}
    return _ok(client.post(f"{API}/docs/{doc_id}/pages", json=payload), 201)


def _text(*parts: str) -> dict:
    return {
        "type": "doc",
        "content": [
            {"type": "paragraph", "content": [{"type": "text", "text": part}]} for part in parts
        ],
    }


def _with_task(task_id: str) -> dict:
    return {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                "content": [{"type": "taskReference", "attrs": {"taskId": task_id}}],
            }
        ],
    }


def _save(client: TestClient, page_id: str, version: int, **changes):
    return client.patch(
        f"{API}/doc-pages/{page_id}", json={"expected_version": version, **changes}
    )


def _share(client: TestClient, doc_id: str, login_id: str, role: str) -> dict:
    return _ok(
        client.put(f"{API}/docs/{doc_id}/shares", json={"login_id": login_id, "role": role})
    )


def _task(client: TestClient, board_id: str, title: str = "Order paper") -> dict:
    column = client.get(f"{API}/boards/{board_id}/columns").json()[0]
    category = client.get(f"{API}/boards/{board_id}/categories").json()[0]
    payload = {
        "column_id": column["id"],
        "category_id": category["id"],
        "title": title,
        "due_date": DAY,
    }
    return _ok(client.post(f"{API}/tasks", json=payload), 201)


def _tree(doc: dict) -> dict[str | None, list[str]]:
    """Page titles in order, by the title of their parent."""
    titles = {page["id"]: page["title"] for page in doc["pages"]}
    tree: dict[str | None, list[str]] = {}
    for page in sorted(doc["pages"], key=lambda item: item["position"]):
        tree.setdefault(titles.get(page["parent_page_id"]), []).append(page["title"])
    for parent_id in {page["parent_page_id"] for page in doc["pages"]}:
        positions = sorted(p["position"] for p in doc["pages"] if p["parent_page_id"] == parent_id)
        assert positions == list(range(len(positions)))
    return tree


# Documents


def test_create_reload_rename_archive_and_restore(client: TestClient) -> None:
    board_id = _own_board(client)
    doc = _doc(client, board_id, "  Handbook ")
    assert (doc["title"], doc["role"], doc["page_count"]) == ("Handbook", "manage", 1)
    page_id = doc["pages"][0]["id"]

    saved = _ok(_save(client, page_id, 1, title="Welcome", content=_text("Hello there")))
    assert saved["version"] == 2
    reloaded = _ok(client.get(f"{API}/doc-pages/{page_id}"))
    assert (reloaded["title"], reloaded["content"]) == ("Welcome", _text("Hello there"))
    assert reloaded["updated_by_name"] == "Test Owner"

    renamed = _ok(client.patch(f"{API}/docs/{doc['id']}", json={"title": "Team handbook"}))
    assert (renamed["id"], renamed["title"]) == (doc["id"], "Team handbook")
    assert renamed["pages"][0]["id"] == page_id

    _ok(client.post(f"{API}/docs/{doc['id']}/archive"))
    assert _ok(client.get(f"{API}/docs")) == []
    assert [item["id"] for item in _ok(client.get(f"{API}/docs?show=archived"))] == [doc["id"]]
    # Archived: still readable, but nothing can change.
    _ok(client.get(f"{API}/doc-pages/{page_id}"))
    for response in (
        _save(client, page_id, 2, title="Changed"),
        client.patch(f"{API}/docs/{doc['id']}", json={"title": "Changed"}),
        client.post(f"{API}/docs/{doc['id']}/pages", json={"title": "New"}),
        client.post(f"{API}/doc-pages/{page_id}/comments", json={"body": "Hi"}),
    ):
        assert (response.status_code, response.json()["code"]) == (409, "doc_archived")

    _ok(client.post(f"{API}/docs/{doc['id']}/restore"))
    _ok(_save(client, page_id, 2, title="Changed"))


@pytest.mark.parametrize("title", ["", "   ", None, "x" * 161])
def test_titles_are_checked(client: TestClient, title: str | None) -> None:
    doc = _doc(client, _own_board(client))
    page_id = doc["pages"][0]["id"]
    assert client.patch(f"{API}/docs/{doc['id']}", json={"title": title}).status_code == 422
    assert _save(client, page_id, 1, title=title).status_code == 422


def test_favorites_are_personal(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    for _ in range(2):
        _ok(people.member.put(f"{API}/docs/{doc['id']}/favorite"), 204)
    favorites = _ok(people.member.get(f"{API}/docs?show=favorites"))
    assert [(item["id"], item["is_favorite"]) for item in favorites] == [(doc["id"], True)]
    assert _ok(people.owner.get(f"{API}/docs?show=favorites")) == []
    _ok(people.member.delete(f"{API}/docs/{doc['id']}/favorite"), 204)
    assert _ok(people.member.get(f"{API}/docs?show=favorites")) == []


def test_search_finds_titles_and_text_only_in_readable_documents(people: People) -> None:
    doc = _doc(people.owner, people.board_id, "Handbook")
    page = _page(people.owner, doc["id"], "Travel rules")
    content = {
        "type": "doc",
        "content": [
            {
                "type": "paragraph",
                # Formatting in the middle of a word must not hide it from search.
                "content": [
                    {"type": "text", "text": "Use the re"},
                    {"type": "text", "text": "imburse", "marks": [{"type": "bold"}]},
                    {"type": "text", "text": "ment form, 100% online"},
                ],
            }
        ],
    }
    _ok(_save(people.owner, page["id"], 1, content=content))

    def search(client: TestClient, query: str) -> list[dict]:
        return _ok(client.get(f"{API}/docs", params={"query": query}))

    assert search(people.owner, "HANDBOOK")[0]["match"] is None
    assert search(people.owner, "travel")[0]["match"] == {
        "page_id": page["id"],
        "title": "Travel rules",
        "snippet": None,
    }
    found = search(people.member, "reimbursement")[0]["match"]
    assert found["page_id"] == page["id"] and "reimbursement form" in found["snippet"]
    assert len(search(people.owner, "100%")) == 1
    assert search(people.owner, "100_") == []  # % and _ are ordinary characters

    for query in ("handbook", "travel", "reimbursement"):
        assert search(people.outsider, query) == []
    _share(people.owner, doc["id"], "outsider", "view")
    shared = search(people.outsider, "reimbursement")
    # They can open the document, but must not learn about its board.
    assert (shared[0]["board_id"], shared[0]["board_name"]) == (None, None)


def test_documents_on_archived_boards_are_hidden(client: TestClient) -> None:
    board = _ok(client.post(f"{API}/boards", json={"name": "Old"}), 201)
    doc = _doc(client, board["id"])
    _ok(client.post(f"{API}/boards/{board['id']}/archive"))
    assert _ok(client.get(f"{API}/docs")) == []
    assert _ok(client.get(f"{API}/docs?query=handbook")) == []
    refused = client.post(f"{API}/docs", json={"board_id": board["id"], "title": "New"})
    assert (refused.status_code, refused.json()["code"]) == (422, "doc_board_archived")
    _ok(client.post(f"{API}/boards/{board['id']}/restore"))
    assert [item["id"] for item in _ok(client.get(f"{API}/docs"))] == [doc["id"]]


def test_a_board_only_lists_its_own_documents_for_everyone_on_it(people: People) -> None:
    owner, member = people.owner, people.member
    alpha = people.board_id
    beta = _ok(owner.post(f"{API}/boards", json={"name": "Beta"}), 201)["id"]
    notes = _doc(owner, alpha, "Alpha release notes")
    by_member = _doc(member, alpha, "Alpha from a teammate")
    decisions = _doc(owner, beta, "Beta decisions")

    def titles(client: TestClient, board_id: str | None, **params: str) -> list[str]:
        params = {**params, **({"board_id": board_id} if board_id else {})}
        # Sorted, because here every document has the same time.
        return sorted(item["title"] for item in _ok(client.get(f"{API}/docs", params=params)))

    for client in (owner, member):
        assert titles(client, alpha) == ["Alpha from a teammate", "Alpha release notes"]
    assert titles(owner, beta) == ["Beta decisions"]
    assert titles(owner, None) == [
        "Alpha from a teammate",
        "Alpha release notes",
        "Beta decisions",
    ]
    assert titles(owner, beta, query="release") == []
    assert titles(owner, alpha, query="release") == ["Alpha release notes"]
    assert titles(owner, beta, show="favorites") == []

    # It is the same document everywhere, with the same content.
    page = notes["pages"][0]
    _ok(
        member.patch(
            f"{API}/doc-pages/{page['id']}",
            json={"expected_version": 1, "content": _text("Edited from the board")},
        )
    )
    assert titles(owner, None, query="edited from the board") == ["Alpha release notes"]
    assert titles(owner, alpha, query="edited from the board") == ["Alpha release notes"]
    assert titles(owner, beta, query="edited from the board") == []

    # Filters also stay on the board.
    for doc, board_id in ((by_member, alpha), (decisions, beta)):
        _ok(owner.post(f"{API}/docs/{doc['id']}/archive"))
        assert titles(owner, board_id, show="archived") == [doc["title"]]
    copied = owner.post(f"{API}/docs/{notes['id']}/duplicate", json={"board_id": beta})
    assert _ok(copied, 201)["board_id"] == beta
    assert titles(owner, beta) == ["Alpha release notes (copy)"]
    assert titles(owner, alpha) == ["Alpha release notes"]


def test_a_board_needs_its_own_access(people: People) -> None:
    owner, member, outsider = people.owner, people.member, people.outsider
    doc = _doc(owner, people.board_id, "Shared by itself")
    _doc(owner, people.board_id, "Not shared")
    missing = str(uuid.uuid4())

    def refused(client: TestClient, board_id: str) -> None:
        for response in (
            client.get(f"{API}/docs?board_id={board_id}"),
            client.post(f"{API}/docs", json={"board_id": board_id, "title": "Mine"}),
        ):
            assert (response.status_code, response.json()["code"]) == (404, "board_not_found")

    refused(outsider, people.board_id)
    refused(outsider, missing)
    assert owner.get(f"{API}/docs?board_id=nope").status_code == 422
    assert owner.post(f"{API}/docs", json={"title": "No board"}).status_code == 422

    # Someone who may only read one document can open it, but not its board's list, and they cannot
    # add a document there.
    share = {"login_id": "outsider", "role": "view"}
    _ok(owner.put(f"{API}/docs/{doc['id']}/shares", json=share))
    assert _ok(outsider.get(f"{API}/docs/{doc['id']}"))["board_id"] is None
    assert [item["title"] for item in _ok(outsider.get(f"{API}/docs"))] == ["Shared by itself"]
    refused(outsider, people.board_id)

    # Access ends with membership.
    assert len(_ok(member.get(f"{API}/docs?board_id={people.board_id}"))) == 2
    _ok(owner.delete(f"{API}/boards/{people.board_id}/members/{people.member_id}"), 204)
    refused(member, people.board_id)


def test_an_archived_board_still_lists_its_documents(client: TestClient) -> None:
    board = _ok(client.post(f"{API}/boards", json={"name": "Old"}), 201)
    doc = _doc(client, board["id"])
    _ok(client.post(f"{API}/boards/{board['id']}/archive"))
    listed = _ok(client.get(f"{API}/docs?board_id={board['id']}"))
    assert [item["id"] for item in listed] == [doc["id"]]
    assert _ok(client.get(f"{API}/docs")) == []


def test_sending_a_request_again_does_not_create_a_second_document(people: People) -> None:
    owner, member = people.owner, people.member
    other_board = _ok(owner.post(f"{API}/boards", json={"name": "Beta"}), 201)["id"]
    request = {
        "board_id": people.board_id,
        "title": "Only once",
        "request_id": str(uuid.uuid4()),
    }
    first = _ok(owner.post(f"{API}/docs", json=request), 201)
    again = _ok(owner.post(f"{API}/docs", json=request), 201)
    assert (again["id"], again["pages"]) == (first["id"], first["pages"])
    for change in ({"title": "Other title"}, {"board_id": other_board}):
        refused = owner.post(f"{API}/docs", json={**request, **change})
        assert (refused.status_code, refused.json()["code"]) == (409, "doc_already_created")
    assert len(_ok(owner.get(f"{API}/docs"))) == 1

    # The same id from someone else has nothing to do with it. Nor does a new one, or none.
    assert _ok(member.post(f"{API}/docs", json=request), 201)["id"] != first["id"]
    for request_id in (str(uuid.uuid4()), None):
        _ok(owner.post(f"{API}/docs", json={**request, "request_id": request_id}), 201)
    assert len(_ok(owner.get(f"{API}/docs"))) == 4

    template = _ok(
        owner.post(
            f"{API}/docs/{first['id']}/templates",
            json={"title": "Template", "board_id": people.board_id},
        ),
        201,
    )
    request = {"board_id": other_board, "title": "Copy", "request_id": str(uuid.uuid4())}
    url = f"{API}/doc-templates/{template['id']}/docs"
    copies = {_ok(owner.post(url, json=request), 201)["id"] for _ in range(2)}
    assert len(copies) == 1
    assert len(_ok(owner.get(f"{API}/docs?board_id={other_board}"))) == 1


# Pages


def test_nested_pages_move_keep_their_links_and_cannot_form_a_loop(client: TestClient) -> None:
    doc = _doc(client, _own_board(client))
    first = doc["pages"][0]["id"]
    a = _page(client, doc["id"], "A")["id"]
    b = _page(client, doc["id"], "B")["id"]
    a1 = _page(client, doc["id"], "A1", a)["id"]
    a2 = _page(client, doc["id"], "A2", a)["id"]
    a1x = _page(client, doc["id"], "A1x", a1)["id"]

    def move(page_id: str, parent: str | None, position: int):
        return client.post(
            f"{API}/doc-pages/{page_id}/move",
            json={"parent_page_id": parent, "position": position},
        )

    moved = _ok(move(a2, a, 0))
    assert _tree(moved) == {
        None: ["Untitled page", "A", "B"],
        "A": ["A2", "A1"],
        "A1": ["A1x"],
    }
    moved = _ok(move(a, b, 99))
    assert _tree(moved)["B"] == ["A"] and _tree(moved)[None] == ["Untitled page", "B"]
    for target in (a, a1, a1x, b):
        response = move(b, target, 0)
        assert (response.status_code, response.json()["code"]) == (422, "doc_page_cycle")
    moved = _ok(move(b, None, 0))
    assert _tree(moved)[None] == ["B", "Untitled page"]
    # Moving is not an edit, so it does not get in the way of someone who is typing.
    assert {page["version"] for page in moved["pages"]} == {1}
    for page_id in (first, a, b, a1, a2, a1x):
        assert _ok(client.get(f"{API}/doc-pages/{page_id}"))["doc_id"] == doc["id"]

    other = _doc(client, _own_board(client), "Other")
    other_page = other["pages"][0]["id"]
    assert move(a, other_page, 0).status_code == 404
    response = client.post(
        f"{API}/docs/{doc['id']}/pages", json={"title": "X", "parent_page_id": other_page}
    )
    assert response.status_code == 404


def test_deleting_a_page_with_subpages(client: TestClient, db: Session) -> None:
    doc = _doc(client, _own_board(client))
    first = doc["pages"][0]["id"]
    a = _page(client, doc["id"], "A")["id"]
    _page(client, doc["id"], "B")
    a1 = _page(client, doc["id"], "A1", a)["id"]
    _page(client, doc["id"], "A2", a)
    _page(client, doc["id"], "A1x", a1)

    # By default, the subpages take the place of the deleted page.
    after = _ok(client.delete(f"{API}/doc-pages/{a}"))
    assert _tree(after) == {None: ["Untitled page", "A1", "A2", "B"], "A1": ["A1x"]}
    assert client.get(f"{API}/doc-pages/{a}").status_code == 404

    after = _ok(client.delete(f"{API}/doc-pages/{a1}?children=delete"))
    assert _tree(after) == {None: ["Untitled page", "A2", "B"]}
    left = db.scalars(select(DocPage.title).where(DocPage.doc_id == uuid.UUID(doc["id"]))).all()
    assert sorted(left) == ["A2", "B", "Untitled page"]

    only = _doc(client, _own_board(client), "Small")
    root = only["pages"][0]["id"]
    _page(client, only["id"], "Child", root)
    refused = client.delete(f"{API}/doc-pages/{root}?children=delete")
    assert (refused.status_code, refused.json()["code"]) == (409, "doc_last_page")
    assert _tree(_ok(client.delete(f"{API}/doc-pages/{root}"))) == {None: ["Child"]}
    assert first != root


def test_duplicating_a_page_copies_its_subpages(client: TestClient) -> None:
    doc = _doc(client, _own_board(client))
    a = _page(client, doc["id"], "A")["id"]
    _page(client, doc["id"], "B")
    a1 = _page(client, doc["id"], "A1", a)["id"]
    _page(client, doc["id"], "A1x", a1)
    _ok(_save(client, a1, 1, content=_text("Inside A1")))

    copy = _ok(client.post(f"{API}/doc-pages/{a}/duplicate"), 201)
    assert (copy["title"], copy["version"]) == ("A (copy)", 1)
    after = _ok(client.get(f"{API}/docs/{doc['id']}"))
    assert len(after["pages"]) == 8
    top = [p["title"] for p in after["pages"] if p["parent_page_id"] is None]
    assert top == ["Untitled page", "A", "A (copy)", "B"]
    copied_child = next(p for p in after["pages"] if p["parent_page_id"] == copy["id"])
    assert copied_child["id"] != a1
    content = _ok(client.get(f"{API}/doc-pages/{copied_child['id']}"))["content"]
    assert content == _text("Inside A1")
    assert [p["title"] for p in after["pages"] if p["parent_page_id"] == copied_child["id"]] == ["A1x"]
    history = _ok(client.get(f"{API}/doc-pages/{copy['id']}/revisions"))
    assert [(item["kind"], item["title"]) for item in history] == [("created", "A (copy)")]


# Content


def _doc_of(*nodes: dict) -> dict:
    return {"type": "doc", "content": list(nodes)}


def _link(href: object) -> dict:
    mark = {"type": "link", "attrs": {"href": href}}
    text = {"type": "text", "text": "x", "marks": [mark]}
    return _doc_of({"type": "paragraph", "content": [text]})


def _deep(levels: int) -> dict:
    node: dict = {"type": "paragraph"}
    for _ in range(levels):
        node = {"type": "blockquote", "content": [node]}
    return _doc_of(node)


@pytest.mark.parametrize(
    ("content", "code"),
    [
        ({"type": "paragraph"}, "doc_content_invalid"),
        (_doc_of({"type": "iframe", "attrs": {"src": "https://example.com"}}), "doc_content_invalid"),
        (_doc_of({"type": "doc"}), "doc_content_invalid"),
        (_doc_of({"type": ["paragraph"]}), "doc_content_invalid"),
        (_doc_of({"type": "paragraph", "attrs": {"x": {"y": 1}}}), "doc_content_invalid"),
        (_doc_of({"type": "taskReference", "attrs": {"taskId": "abc"}}), "doc_content_invalid"),
        (_deep(150), "doc_content_invalid"),
        (_link("http://[broken"), "doc_content_invalid"),
        (_link("javascript:alert(1)"), "unsafe_url"),
        (_link(" java\nscript:alert(1)"), "unsafe_url"),
        (_link("data:text/html,x"), "unsafe_url"),
        (
            _doc_of({"type": "image", "attrs": {"src": "https://example.com/a.png"}}),
            "doc_image_not_uploaded",
        ),
        (_doc_of({"type": "image", "attrs": {}}), "doc_image_not_uploaded"),
    ],
)
def test_unsafe_or_unknown_content_is_refused(client: TestClient, content: dict, code: str) -> None:
    page_id = _doc(client, _own_board(client))["pages"][0]["id"]
    response = _save(client, page_id, 1, content=content)
    assert (response.status_code, response.json()["code"]) == (422, code)
    copy = client.post(
        f"{API}/doc-pages/{page_id}/conflict-copies", json={"title": "Mine", "content": content}
    )
    assert (copy.status_code, copy.json()["code"]) == (422, code)
    page = _ok(client.get(f"{API}/doc-pages/{page_id}"))
    assert (page["version"], page["content"]) == (1, None)


def test_all_supported_content_is_saved_and_size_is_limited(client: TestClient) -> None:
    page_id = _doc(client, _own_board(client))["pages"][0]["id"]
    word = [{"type": "text", "text": "word"}]
    paragraph = {"type": "paragraph", "content": word}
    cell = {"type": "tableCell", "attrs": {"colspan": 1, "colwidth": [120]}, "content": [paragraph]}
    content = _doc_of(
        {"type": "heading", "attrs": {"level": 2}, "content": word},
        {"type": "bulletList", "content": [{"type": "listItem", "content": [paragraph]}]},
        {"type": "orderedList", "content": [{"type": "listItem", "content": [paragraph]}]},
        {
            "type": "taskList",
            "content": [{"type": "taskItem", "attrs": {"checked": True}, "content": [paragraph]}],
        },
        {"type": "table", "content": [{"type": "tableRow", "content": [cell]}]},
        {"type": "blockquote", "content": [paragraph]},
        {"type": "codeBlock", "attrs": {"language": None}, "content": word},
        {"type": "horizontalRule"},
        *_link("mailto:a@example.com")["content"],
        *_link("/docs/1")["content"],
        *_link("https://example.com")["content"],
    )
    _ok(_save(client, page_id, 1, content=content))
    assert _ok(client.get(f"{API}/doc-pages/{page_id}"))["content"] == content

    response = _save(client, page_id, 2, content=_text("x" * 2_000_001))
    assert (response.status_code, response.json()["code"]) == (413, "doc_content_too_large")


def test_text_for_search_has_one_line_per_block() -> None:
    assert doc_text(_text("One", "", "Two")) == "One\nTwo"
    assert doc_text(None) == ""


def _upload(client: TestClient, doc_id: str, name: str = "a.png", kind: str = "image/png"):
    return client.post(f"{API}/docs/{doc_id}/attachments", files={"file": (name, PNG, kind)})


def test_images_follow_the_document_and_are_copied_with_it(people: People, db: Session) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    for name, kind in (("a.pdf", "application/pdf"), ("a.pdf", "image/png"), ("a.png", "text/plain")):
        refused = _upload(people.owner, doc["id"], name, kind)
        assert (refused.status_code, refused.json()["code"]) == (400, "doc_images_only")

    image = _ok(_upload(people.owner, doc["id"]), 201)
    url = f"{API}/doc-attachments/{image['id']}/download"
    assert image["download_url"].endswith(url)
    _ok(
        _save(
            people.owner,
            page_id,
            1,
            content=_doc_of({"type": "image", "attrs": {"src": f"http://old-server{url}"}}),
        )
    )
    # Shown from this server, wherever it was saved.
    page = _ok(people.owner.get(f"{API}/doc-pages/{page_id}"))
    assert page["content"]["content"][0]["attrs"]["src"] == image["download_url"]

    assert people.member.get(url).content == PNG
    assert people.outsider.get(url).status_code == 404
    assert bind_client(db).get(url).status_code == 401
    assert _upload(people.outsider, doc["id"]).status_code == 404

    copy = _ok(
        people.owner.post(f"{API}/docs/{doc['id']}/duplicate", json={"board_id": people.board_id}),
        201,
    )
    copied = _ok(people.owner.get(f"{API}/doc-pages/{copy['pages'][0]['id']}"))
    src = copied["content"]["content"][0]["attrs"]["src"]
    assert url not in src
    # The copy has its own file: access to it does not depend on the original.
    _share(people.owner, copy["id"], "outsider", "view")
    copied_path = src[src.index("/api/") :]
    assert people.outsider.get(copied_path).content == PNG
    assert people.outsider.get(url).status_code == 404


def test_deleting_a_board_deletes_its_document_images(client: TestClient, db: Session) -> None:
    board = _ok(client.post(f"{API}/boards", json={"name": "Old"}), 201)
    doc = _doc(client, board["id"])
    image = _ok(_upload(client, doc["id"]), 201)
    key = db.scalar(
        select(DocAttachment.storage_key).where(DocAttachment.id == uuid.UUID(image["id"]))
    )
    assert key is not None
    path = get_storage().open(key)
    _ok(client.post(f"{API}/boards/{board['id']}/archive"))
    _ok(client.delete(f"{API}/boards/{board['id']}"), 204)
    assert not path.exists()
    assert client.get(f"{API}/docs/{doc['id']}").status_code == 404


def test_duplicating_a_document(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _page(people.owner, doc["id"], "Child", page_id)
    _ok(_save(people.owner, page_id, 1, content=_text("Shared text")))
    _ok(people.owner.patch(f"{API}/docs/{doc['id']}/sharing", json={"board_role": "view"}))
    _ok(people.owner.post(f"{API}/doc-pages/{page_id}/comments", json={"body": "Hi"}), 201)
    _share(people.owner, doc["id"], "outsider", "view")

    # Someone who can read it can copy it, but only to a board they are on.
    path = f"{API}/docs/{doc['id']}/duplicate"
    refused = people.outsider.post(path, json={"board_id": people.board_id})
    assert (refused.status_code, refused.json()["code"]) == (404, "board_not_found")
    copy = _ok(people.outsider.post(path, json={"board_id": _own_board(people.outsider)}), 201)
    assert (copy["title"], copy["role"]) == ("Handbook (copy)", "manage")
    assert _tree(copy) == {None: ["Untitled page"], "Untitled page": ["Child"]}
    new_page = next(p for p in copy["pages"] if p["parent_page_id"] is None)["id"]
    content = _ok(people.outsider.get(f"{API}/doc-pages/{new_page}"))["content"]
    assert content == _text("Shared text")
    assert _ok(people.outsider.get(f"{API}/doc-pages/{new_page}/comments")) == []
    sharing = _ok(people.outsider.get(f"{API}/docs/{copy['id']}/people"))
    assert (sharing["board_role"], len(sharing["people"])) == ("view", 1)
    assert people.owner.get(f"{API}/docs/{copy['id']}").status_code == 404


# Saving and history


def test_a_save_based_on_an_old_version_changes_nothing(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _ok(_save(people.owner, page_id, 1, content=_text("From the owner")))

    refused = _save(people.member, page_id, 1, content=_text("From the member"))
    assert (refused.status_code, refused.json()["code"]) == (409, "doc_page_version_stale")
    page = _ok(people.member.get(f"{API}/doc-pages/{page_id}"))
    assert (page["version"], page["content"]) == (2, _text("From the owner"))

    # The member's edits can be kept in the history without changing the page.
    payload = {"title": "Mine", "content": _text("From the member")}
    kept = _ok(
        people.member.post(f"{API}/doc-pages/{page_id}/conflict-copies", json=payload), 201
    )
    assert _ok(people.owner.get(f"{API}/doc-pages/{page_id}"))["version"] == 2
    revision = _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions/{kept['id']}"))
    assert (revision["kind"], revision["content"]) == ("conflict", _text("From the member"))

    # Or replace the page on purpose, with the owner's version still in the history.
    _ok(_save(people.member, page_id, 2, content=_text("From the member"), new_revision=True))
    history = _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions"))
    contents = [
        _ok(people.owner.get(f"{API}/doc-pages/{page_id}/revisions/{item['id']}"))["content"]
        for item in history
    ]
    assert _text("From the owner") in contents


def test_autosaves_share_a_history_entry_unless_separate(client: TestClient, db: Session) -> None:
    page_id = _doc(client, _own_board(client))["pages"][0]["id"]

    def history() -> list[tuple[str, int]]:
        items = _ok(client.get(f"{API}/doc-pages/{page_id}/revisions"))
        return [(item["kind"], item["version"]) for item in items]

    _ok(_save(client, page_id, 1, content=_text("a")))
    _ok(_save(client, page_id, 2, content=_text("ab")))
    assert history() == [("edit", 3), ("created", 1)]

    # Replacing your own work after a conflict in another tab must not overwrite that entry.
    _ok(_save(client, page_id, 3, content=_text("replaced"), new_revision=True))
    assert history() == [("edit", 4), ("edit", 3), ("created", 1)]

    db.execute(
        update(DocPageRevision)
        .where(DocPageRevision.page_id == uuid.UUID(page_id))
        .values(created_at=datetime.now(UTC) - timedelta(minutes=6))
    )
    db.expire_all()
    _ok(_save(client, page_id, 4, content=_text("later")))
    assert history() == [("edit", 5), ("edit", 4), ("edit", 3), ("created", 1)]


def test_restoring_adds_a_version_and_keeps_the_replaced_one(client: TestClient) -> None:
    page_id = _doc(client, _own_board(client))["pages"][0]["id"]
    path = f"{API}/doc-pages/{page_id}/revisions"
    _ok(_save(client, page_id, 1, title="First", content=_text("first")))
    _ok(_save(client, page_id, 2, title="Second", content=_text("second"), new_revision=True))
    first = next(item for item in _ok(client.get(path)) if item["version"] == 2)

    stale = client.post(f"{path}/{first['id']}/restore", json={"expected_version": 2})
    assert (stale.status_code, stale.json()["code"]) == (409, "doc_page_version_stale")
    restored = _ok(client.post(f"{path}/{first['id']}/restore", json={"expected_version": 3}))
    assert (restored["title"], restored["version"]) == ("First", 4)
    assert restored["content"] == _text("first")

    # Typing right after a restore starts a new entry, so the restored version is kept too.
    _ok(_save(client, page_id, 4, content=_text("first, then more")))
    history = _ok(client.get(path))
    assert [(item["kind"], item["version"], item["title"]) for item in history] == [
        ("edit", 5, "First"),
        ("restore", 4, "First"),
        ("edit", 3, "Second"),
        ("edit", 2, "First"),
        ("created", 1, "Untitled page"),
    ]

    other = _doc(client, _own_board(client), "Other")["pages"][0]["id"]
    wrong_page = f"{API}/doc-pages/{other}/revisions/{first['id']}"
    assert client.get(wrong_page).status_code == 404
    refused = client.post(f"{wrong_page}/restore", json={"expected_version": 1})
    assert (refused.status_code, refused.json()["code"]) == (404, "doc_revision_not_found")


# Tasks


def test_tasks_and_pages_link_both_ways_and_stay_current(people: People, db: Session) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    task = _task(people.owner, people.board_id)
    _ok(_save(people.owner, page_id, 1, content=_with_task(task["id"])))

    def pages(client: TestClient):
        return client.get(f"{API}/tasks/{task['id']}/doc-pages")

    def references(client: TestClient) -> list[dict]:
        return _ok(client.get(f"{API}/task-references", params={"ids": [task["id"]]}))

    assert _ok(pages(people.member)) == [
        {
            "page_id": page_id,
            "page_title": "Untitled page",
            "doc_id": doc["id"],
            "doc_title": "Handbook",
            "linked": False,
        }
    ]
    assert references(people.member)[0]["title"] == "Order paper"

    _ok(people.owner.patch(f"{API}/tasks/{task['id']}", json={"title": "Order ink"}))
    done = next(
        item
        for item in _ok(people.owner.get(f"{API}/boards/{people.board_id}/columns"))
        if item["is_done"]
    )
    _ok(
        people.owner.patch(
            f"{API}/tasks/{task['id']}/move",
            json={"target_column_id": done["id"], "expected_version": task["version"]},
        )
    )
    current = references(people.member)[0]
    assert (current["title"], current["status_name"], current["is_done"]) == (
        "Order ink",
        done["name"],
        True,
    )

    # Someone with only the document sees that there is a task, but nothing about it.
    _share(people.owner, doc["id"], "outsider", "edit")
    _ok(people.outsider.get(f"{API}/doc-pages/{page_id}"))
    assert references(people.outsider) == []
    assert pages(people.outsider).status_code == 404
    # Their edits keep the link, but cannot add a link to a task they cannot open.
    secret = _task(people.owner, people.board_id, "Secret")
    both = _with_task(task["id"])
    both["content"] += _with_task(secret["id"])["content"]
    _ok(_save(people.outsider, page_id, 2, content=both))
    assert len(_ok(pages(people.owner))) == 1
    assert _ok(people.owner.get(f"{API}/tasks/{secret['id']}/doc-pages")) == []

    # Someone who can open the task but not the document does not see the page.
    private_board = _own_board(people.member)
    private = _doc(people.member, private_board, "Private")
    _ok(_save(people.member, private["pages"][0]["id"], 1, content=_with_task(task["id"])))
    assert len(_ok(pages(people.member))) == 2
    assert [item["doc_title"] for item in _ok(pages(people.owner))] == ["Handbook"]

    # Removing the reference removes the link; so does deleting the task.
    _ok(_save(people.owner, page_id, 3, content=_text("No tasks")))
    assert _ok(pages(people.owner)) == []
    _ok(people.owner.delete(f"{API}/tasks/{task['id']}"), 204)
    assert db.scalars(select(DocPageTask.page_id)).all() == []
    assert references(people.owner) == []


# Comments


def test_comments_replies_mentions_and_resolving(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _ok(people.owner.patch(f"{API}/docs/{doc['id']}/sharing", json={"board_role": "comment"}))
    path = f"{API}/doc-pages/{page_id}/comments"

    root = _ok(
        people.owner.post(
            path, json={"body": " @Mate please check ", "mention_user_ids": [people.member_id]}
        ),
        201,
    )
    assert root["body"] == "@Mate please check"
    assert [person["display_name"] for person in root["mentions"]] == ["Mate"]
    notice = next(
        item
        for item in _ok(people.member.get(f"{API}/notifications"))["items"]
        if item["kind"] == "doc_mention"
    )
    assert (notice["doc_id"], notice["doc_page_id"]) == (doc["id"], page_id)

    reply = _ok(
        people.member.post(path, json={"body": "Done", "parent_comment_id": root["id"]}), 201
    )
    nested = _ok(
        people.owner.post(path, json={"body": "Thanks", "parent_comment_id": reply["id"]}), 201
    )
    assert nested["parent_comment_id"] == root["id"]

    refused = people.member.patch(f"{API}/doc-comments/{reply['id']}", json={"resolved": True})
    assert (refused.status_code, refused.json()["code"]) == (422, "doc_comment_not_thread")
    resolved = _ok(people.member.patch(f"{API}/doc-comments/{root['id']}", json={"resolved": True}))
    assert resolved["resolved_at"] and resolved["resolved_by_name"] == "Mate"
    listed = _ok(people.owner.get(path))
    assert [item["body"] for item in listed] == ["@Mate please check", "Done", "Thanks"]
    reopened = _ok(people.owner.patch(f"{API}/doc-comments/{root['id']}", json={"resolved": False}))
    assert reopened["resolved_at"] is None

    no_access = people.owner.post(
        path, json={"body": "@Outsider", "mention_user_ids": [people.outsider_id]}
    )
    assert (no_access.status_code, no_access.json()["code"]) == (422, "doc_mention_no_access")
    assert people.owner.post(path, json={"body": "  "}).json()["code"] == "comment_required"
    other = _doc(people.owner, people.board_id, "Other")["pages"][0]["id"]
    wrong_page = people.owner.post(
        f"{API}/doc-pages/{other}/comments",
        json={"body": "Hi", "parent_comment_id": root["id"]},
    )
    assert (wrong_page.status_code, wrong_page.json()["code"]) == (404, "doc_comment_not_found")


# Access


class Target:
    """A document with something of every kind in it, and a request for everything you can do."""

    def __init__(self, people: People) -> None:
        owner = people.owner
        self.people = people
        self.doc_id = _doc(owner, people.board_id)["id"]
        page = _page(owner, self.doc_id, "Target")
        self.page_id = page["id"]
        _ok(_save(owner, self.page_id, 1, content=_text("secret text")))
        self.image_id = _ok(_upload(owner, self.doc_id), 201)["id"]
        self.comment_id = _ok(
            owner.post(f"{API}/doc-pages/{self.page_id}/comments", json={"body": "Hi"}), 201
        )["id"]
        self.revision_id = _ok(owner.get(f"{API}/doc-pages/{self.page_id}/revisions"))[0]["id"]

    def read(self, client: TestClient) -> dict[str, int]:
        doc, page = f"{API}/docs/{self.doc_id}", f"{API}/doc-pages/{self.page_id}"
        return {
            path: client.get(path).status_code
            for path in (
                doc,
                f"{doc}/people",
                page,
                f"{page}/comments",
                f"{API}/doc-attachments/{self.image_id}/download",
            )
        }

    def comment(self, client: TestClient) -> dict[str, int]:
        return {
            "comment": client.post(
                f"{API}/doc-pages/{self.page_id}/comments", json={"body": "Hello"}
            ).status_code,
            "resolve": client.patch(
                f"{API}/doc-comments/{self.comment_id}", json={"resolved": True}
            ).status_code,
        }

    def edit(self, client: TestClient) -> dict[str, int]:
        """Every request that needs edit access. The last one deletes the page."""
        doc, page = f"{API}/docs/{self.doc_id}", f"{API}/doc-pages/{self.page_id}"
        version = self.people.owner.get(page).json()["version"]
        revision = f"{page}/revisions/{self.revision_id}"
        return {
            "history": client.get(f"{page}/revisions").status_code,
            "version": client.get(revision).status_code,
            "rename": client.patch(doc, json={"title": "Renamed"}).status_code,
            "add page": client.post(f"{doc}/pages", json={"title": "New"}).status_code,
            "upload": _upload(client, self.doc_id).status_code,
            "save": _save(client, self.page_id, version, title="New title").status_code,
            "restore": client.post(
                f"{revision}/restore", json={"expected_version": version + 1}
            ).status_code,
            "conflict copy": client.post(
                f"{page}/conflict-copies", json={"title": "Mine"}
            ).status_code,
            "move": client.post(
                f"{page}/move", json={"parent_page_id": None, "position": 0}
            ).status_code,
            "duplicate": client.post(f"{page}/duplicate").status_code,
            "delete": client.delete(page).status_code,
        }

    def manage(self, client: TestClient) -> dict[str, int]:
        doc = f"{API}/docs/{self.doc_id}"
        return {
            "board access": client.patch(
                f"{doc}/sharing", json={"board_role": "edit"}
            ).status_code,
            "share": client.put(
                f"{doc}/shares", json={"login_id": "outsider", "role": "edit"}
            ).status_code,
            "unshare": client.delete(f"{doc}/shares/{self.people.member_id}").status_code,
            "archive": client.post(f"{doc}/archive").status_code,
            "restore": client.post(f"{doc}/restore").status_code,
        }


def _all(results: dict[str, int], *allowed: int) -> None:
    assert results and {name: code for name, code in results.items() if code not in allowed} == {}


def test_outsiders_cannot_reach_anything_by_id(people: People, db: Session) -> None:
    target = Target(people)
    for group in (target.read, target.comment, target.edit, target.manage):
        _all(group(people.outsider), 404)
        _all(group(bind_client(db)), 401)
    for method in ("put", "delete"):
        path = f"{API}/docs/{target.doc_id}/favorite"
        assert getattr(people.outsider, method)(path).status_code == 404
    copy = people.outsider.post(
        f"{API}/docs/{target.doc_id}/duplicate", json={"board_id": _own_board(people.outsider)}
    )
    assert copy.status_code == 404
    board = people.outsider.post(f"{API}/docs", json={"board_id": people.board_id, "title": "X"})
    assert board.status_code == 404
    for query in ("", "?query=secret", "?show=favorites", "?show=archived"):
        assert _ok(people.outsider.get(f"{API}/docs{query}")) == []
    page = _ok(people.owner.get(f"{API}/doc-pages/{target.page_id}"))
    assert (page["version"], page["content"]) == (2, _text("secret text"))


@pytest.mark.parametrize("who", ["member", "outsider"])
@pytest.mark.parametrize("role", ["view", "comment", "edit"])
def test_each_role_can_do_only_what_it_allows(people: People, who: str, role: str) -> None:
    """The same rules for board access (the member) and a direct share (the outsider)."""
    target = Target(people)
    if who == "member":
        path = f"{API}/docs/{target.doc_id}/sharing"
        _ok(people.owner.patch(path, json={"board_role": role}))
    else:
        _share(people.owner, target.doc_id, "outsider", role)
    client: TestClient = getattr(people, who)

    assert _ok(client.get(f"{API}/docs/{target.doc_id}"))["role"] == role
    _all(target.manage(client), 403)
    _all(target.read(client), 200)
    _all(target.comment(client), *((403,) if role == "view" else (200, 201)))
    _all(target.edit(client), *((200, 201) if role == "edit" else (403,)))


def test_own_access_replaces_board_access_and_ends_with_it(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]

    def role() -> str:
        return _ok(people.member.get(f"{API}/docs/{doc['id']}"))["role"]

    assert role() == "edit"
    sharing = _share(people.owner, doc["id"], "MATE", "view")
    assert role() == "view"
    mate = next(item for item in sharing["people"] if item["login_id"] == "mate")
    assert (mate["role"], mate["on_board"], mate["has_share"]) == ("view", True, True)
    assert _save(people.member, page_id, 1, title="X").status_code == 403

    _ok(people.owner.delete(f"{API}/docs/{doc['id']}/shares/{people.member_id}"))
    assert role() == "edit"

    # Their own access must not outlive their place on the board.
    _share(people.owner, doc["id"], "mate", "edit")
    _ok(
        people.owner.post(
            f"{API}/doc-pages/{page_id}/comments",
            json={"body": "@Mate", "mention_user_ids": [people.member_id]},
        ),
        201,
    )
    notices = _ok(people.member.get(f"{API}/notifications"))["items"]
    notice = next(item for item in notices if item["kind"] == "doc_mention")
    _ok(people.owner.delete(f"{API}/boards/{people.board_id}/members/{people.member_id}"), 204)
    assert people.member.get(f"{API}/docs/{doc['id']}").status_code == 404
    assert people.member.get(f"{API}/doc-pages/{page_id}").status_code == 404
    # Notices about a document you can no longer open are hidden, with its title.
    after = _ok(people.member.get(f"{API}/notifications"))["items"]
    assert all(item["doc_id"] is None for item in after)
    assert people.member.post(f"{API}/notifications/{notice['id']}/read").status_code == 404


def test_sharing_with_someone_outside_the_board(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    _share(people.owner, doc["id"], "outsider", "comment")
    # Only the document is shared.
    assert people.outsider.get(f"{API}/boards/{people.board_id}").status_code == 404
    assert [item["id"] for item in _ok(people.outsider.get(f"{API}/docs"))] == [doc["id"]]

    def shared_notices() -> int:
        items = _ok(people.outsider.get(f"{API}/notifications"))["items"]
        return sum(item["kind"] == "doc_shared" for item in items)

    assert shared_notices() == 1
    _share(people.owner, doc["id"], "outsider", "view")  # A changed role is not a new share.
    assert shared_notices() == 1

    path = f"{API}/docs/{doc['id']}/shares"
    missing = people.owner.put(path, json={"login_id": "nobody", "role": "view"})
    assert (missing.status_code, missing.json()["code"]) == (404, "login_id_not_found")
    assert people.owner.put(path, json={"login_id": "mate", "role": "manage"}).status_code == 422
    _ok(people.owner.delete(f"{path}/{people.outsider_id}"))
    assert people.outsider.get(f"{API}/docs/{doc['id']}").status_code == 404
    assert _ok(people.outsider.get(f"{API}/docs")) == []


def test_a_member_manages_their_own_document_while_on_the_board(people: People) -> None:
    doc = _doc(people.member, people.board_id, "By Mate")
    assert doc["role"] == "manage"
    assert _ok(people.owner.get(f"{API}/docs/{doc['id']}"))["role"] == "manage"
    for login_id in ("mate", "owner"):
        refused = people.owner.put(
            f"{API}/docs/{doc['id']}/shares", json={"login_id": login_id, "role": "view"}
        )
        assert (refused.status_code, refused.json()["code"]) == (409, "doc_share_manager")
    _ok(people.owner.delete(f"{API}/boards/{people.board_id}/members/{people.member_id}"), 204)
    assert people.member.get(f"{API}/docs/{doc['id']}").status_code == 404
