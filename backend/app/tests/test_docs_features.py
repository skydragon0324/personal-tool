"""Templates, wikis, protection, styles, moving between documents, synced blocks, files and exports."""

from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient

from app.services.doc_content import MAX_COLUMNS, clean_doc_content, validate_doc_content
from app.tests.test_docs import (
    API,
    PNG,
    People,
    _doc,
    _doc_of,
    _link,
    _ok,
    _own_board,
    _page,
    _save,
    _share,
    _task,
    _text,
    _tree,
    _upload,
    _with_task,
    people,
    upload_folder,
)

__all__ = ["people", "upload_folder"]  # Fixtures used below.

ANCHOR = {"start": "AAEC", "end": "AwQF", "text": "the passage"}


def _save_rich(client: TestClient, page_id: str, version: int, content: dict) -> dict:
    return _ok(_save(client, page_id, version, content=content, format_version=2))


def _read(client: TestClient, page_id: str) -> dict:
    return _ok(client.get(f"{API}/doc-pages/{page_id}"))


# Content


def test_layouts_have_at_most_eight_columns() -> None:
    def layout(count: int) -> dict:
        column = {"type": "column", "content": [{"type": "paragraph"}]}
        return _doc_of({"type": "columnLayout", "content": [column] * count})

    validate_doc_content(layout(MAX_COLUMNS))
    with pytest.raises(Exception, match="not valid"):
        validate_doc_content(layout(MAX_COLUMNS + 1))
    # Two people can each add the last column at the same moment. Neither column is lost.
    assert len(clean_doc_content(layout(9))["content"][0]["content"]) == 9


@pytest.mark.parametrize(
    "node",
    [
        {"type": "column", "attrs": {"background": "red;position:fixed"}},
        {"type": "docButton", "attrs": {"label": "x", "href": "javascript:alert(1)"}},
        {"type": "syncedBlock", "attrs": {"syncedId": "nope"}},
        {"type": "pageReference", "attrs": {"pageId": 5}},
        {"type": "fileAttachment", "attrs": {}},
    ],
)
def test_unsafe_new_blocks_are_refused(client: TestClient, node: dict) -> None:
    page_id = _doc(client, _own_board(client))["pages"][0]["id"]
    response = _save(client, page_id, 1, content=_doc_of(node), format_version=2)
    assert response.status_code == 422


# Wikis, templates and protection


def test_wikis_and_templates_have_their_own_lists(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    root = doc["pages"][0]["id"]
    child = _page(people.owner, doc["id"], "Child", root)["id"]
    _page(people.owner, doc["id"], "Sibling")
    _ok(_save(people.owner, child, 1, content=_text("Reusable text")))
    style = {"style": {"font": "serif"}, "icon": "🚀"}
    _ok(people.owner.patch(f"{API}/doc-pages/{child}/settings", json=style))

    settings = f"{API}/docs/{doc['id']}/settings"
    assert people.member.patch(settings, json={"is_wiki": True}).status_code == 403
    _ok(people.owner.patch(settings, json={"is_wiki": True}))

    def listed(show: str) -> list[str]:
        return [item["id"] for item in _ok(people.member.get(f"{API}/docs?show={show}"))]

    assert listed("wikis") == [doc["id"]]
    make = f"{API}/docs/{doc['id']}/templates"
    whole = _ok(
        people.owner.post(make, json={"title": "Whole", "board_id": people.board_id}), 201
    )
    part = _ok(
        people.owner.post(
            make, json={"title": "Part", "board_id": people.board_id, "page_id": root}
        ),
        201,
    )
    assert (whole["template_kind"], part["template_kind"]) == ("doc", "page")
    assert _tree(part) == {None: ["Untitled page"], "Untitled page": ["Child"]}
    assert set(listed("templates")) == {whole["id"], part["id"]}
    # Templates are not ordinary documents, so they do not fill the other lists or searches.
    assert listed("active") == listed("wikis") == [doc["id"]]
    found = _ok(people.owner.get(f"{API}/docs", params={"query": "Reusable"}))
    assert [item["id"] for item in found] == [doc["id"]]

    new = _ok(
        people.member.post(
            f"{API}/doc-templates/{whole['id']}/docs",
            json={"title": "From template", "board_id": people.board_id},
        ),
        201,
    )
    assert (new["title"], new["template_kind"], new["role"]) == ("From template", None, "manage")
    assert new["page_count"] == 3
    copied = next(page for page in new["pages"] if page["title"] == "Child")
    copy = _read(people.member, copied["id"])
    assert (copy["content"], copy["style"]["font"], copy["icon"]) == (
        _text("Reusable text"),
        "serif",
        "🚀",
    )

    added = _ok(
        people.member.post(
            f"{API}/docs/{new['id']}/pages/from-template",
            json={"template_id": part["id"], "parent_page_id": copied["id"]},
        ),
        201,
    )
    assert added["parent_page_id"] == copied["id"]
    assert _ok(people.member.get(f"{API}/docs/{new['id']}"))["page_count"] == 5

    # Only people who can open a template can use it, and an ordinary document is not a template.
    own = {"title": "X", "board_id": _own_board(people.outsider)}
    for template in (whole["id"], doc["id"]):
        refused = people.outsider.post(f"{API}/doc-templates/{template}/docs", json=own)
        assert (refused.status_code, refused.json()["code"]) == (404, "doc_template_not_found")
    ordinary = people.owner.post(
        f"{API}/doc-templates/{doc['id']}/docs",
        json={"title": "X", "board_id": people.board_id},
    )
    assert ordinary.status_code == 404


def test_protected_documents_cannot_be_edited_but_can_be_discussed(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    path = f"{API}/docs/{doc['id']}"
    _ok(people.owner.patch(f"{path}/settings", json={"is_protected": True}))
    # This applies to everyone, including the owner.
    for client in (people.owner, people.member):
        for response in (
            _save(client, page_id, 1, title="X"),
            client.patch(path, json={"title": "X"}),
            client.post(f"{path}/pages", json={"title": "X"}),
            client.patch(f"{API}/doc-pages/{page_id}/settings", json={"icon": "🚀"}),
            client.post(f"{path}/typography", json={"font": "mono", "size": "large"}),
            client.post(f"{API}/doc-pages/{page_id}/duplicate"),
            _upload(client, doc["id"]),
        ):
            assert (response.status_code, response.json()["code"]) == (409, "doc_protected")
        assert _read(client, page_id)["can_edit"] is False
    _ok(people.member.post(f"{API}/doc-pages/{page_id}/comments", json={"body": "Hi"}), 201)
    _ok(people.member.get(f"{API}/doc-pages/{page_id}/revisions"))
    assert people.member.get(f"{API}/doc-pages/{page_id}/export?format=html").status_code == 200
    _ok(people.owner.patch(f"{path}/settings", json={"is_protected": False}))
    _ok(_save(people.member, page_id, 1, title="Allowed again"))


def test_protecting_one_page(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    other_doc = _doc(people.owner, people.board_id, "Other")
    page = _page(people.owner, doc["id"], "Fixed")["id"]
    child = _page(people.owner, doc["id"], "Child", page)["id"]
    free = _page(people.owner, doc["id"], "Free")["id"]
    protection = f"{API}/doc-pages/{page}/protection"
    assert people.member.put(protection, json={"is_protected": True}).status_code == 403
    assert people.outsider.put(protection, json={"is_protected": True}).status_code == 404
    _ok(people.owner.put(protection, json={"is_protected": True}))

    for response in (
        _save(people.owner, page, 1, title="X"),
        people.owner.delete(f"{API}/doc-pages/{page}"),
        people.owner.post(
            f"{API}/doc-pages/{page}/move", json={"parent_page_id": None, "position": 0}
        ),
        people.owner.post(
            f"{API}/doc-pages/{page}/move-to-doc", json={"doc_id": other_doc["id"]}
        ),
    ):
        assert (response.status_code, response.json()["code"]) == (409, "doc_page_protected")
    # Subpages have their own setting.
    _ok(_save(people.member, child, 1, title="Child edited"))

    # A protected subpage cannot be deleted or moved away together with its parent.
    _ok(people.owner.put(protection, json={"is_protected": False}))
    _ok(people.owner.put(f"{API}/doc-pages/{child}/protection", json={"is_protected": True}))
    for response in (
        people.owner.delete(f"{API}/doc-pages/{page}?children=delete"),
        people.owner.post(
            f"{API}/doc-pages/{page}/move-to-doc", json={"doc_id": other_doc["id"]}
        ),
    ):
        assert (response.status_code, response.json()["code"]) == (409, "doc_page_protected")

    # Typography for all pages leaves protected ones as they are.
    _ok(
        people.member.post(
            f"{API}/docs/{doc['id']}/typography", json={"font": "mono", "size": "large"}
        )
    )
    assert _read(people.owner, child)["style"]["font"] is None
    assert _read(people.owner, free)["style"]["font"] == "mono"


# How pages look


def test_styles_are_for_one_page_until_applied_to_all(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    one = doc["pages"][0]["id"]
    two = _page(people.owner, doc["id"], "Two")["id"]
    three = _page(people.owner, doc["id"], "Three", two)["id"]

    def style(page_id: str, **values: str) -> None:
        _ok(people.member.patch(f"{API}/doc-pages/{page_id}/settings", json={"style": values}))

    style(one, font="serif")
    style(one, size="large")
    style(two, width="full")
    assert _read(people.owner, one)["style"] == {"font": "serif", "size": "large", "width": None}
    assert _read(people.owner, two)["style"] == {"font": None, "size": None, "width": "full"}

    path = f"{API}/docs/{doc['id']}/typography"
    _ok(people.member.post(path, json={"font": "serif", "size": "large"}))
    for page_id, width in ((one, None), (two, "full"), (three, None)):
        assert _read(people.owner, page_id)["style"] == {
            "font": "serif",
            "size": "large",
            "width": width,
        }
    # How a page looks is not its content, so it does not get in the way of someone typing.
    assert _read(people.owner, two)["version"] == 1
    assert people.member.post(path, json={"font": "comic", "size": "large"}).status_code == 422
    _share(people.owner, doc["id"], "outsider", "comment")
    assert people.outsider.post(path, json={"font": "mono", "size": "small"}).status_code == 403


def test_covers_are_colors_or_images_from_the_document(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    path = f"{API}/doc-pages/{page_id}/settings"
    image = _ok(_upload(people.owner, doc["id"]), 201)["id"]
    elsewhere = _doc(people.owner, people.board_id, "Other")["id"]
    foreign = _ok(_upload(people.owner, elsewhere), 201)["id"]

    _ok(people.owner.patch(path, json={"cover": f"attachment:{image}", "icon": "📘"}))
    page = _read(people.member, page_id)
    assert (page["cover"], page["icon"]) == (f"attachment:{image}", "📘")
    refused = people.owner.patch(path, json={"cover": f"attachment:{foreign}"})
    assert (refused.status_code, refused.json()["code"]) == (422, "doc_cover_invalid")
    for bad in ("https://evil.example/x.png", "url(x)", "attachment:nope"):
        assert people.owner.patch(path, json={"cover": bad}).status_code == 422

    # A copy gets its own cover image.
    copy = _ok(
        people.owner.post(f"{API}/docs/{doc['id']}/duplicate", json={"board_id": people.board_id}),
        201,
    )
    copied = _read(people.owner, copy["pages"][0]["id"])["cover"]
    assert copied.startswith("attachment:") and image not in copied
    _ok(people.owner.patch(path, json={"cover": None, "icon": None}))
    page = _read(people.owner, page_id)
    assert (page["cover"], page["icon"]) == (None, None)


# Moving between documents


def test_moving_a_page_to_another_document_keeps_everything(people: People) -> None:
    source = _doc(people.owner, people.board_id, "Source")
    target = _doc(people.owner, people.board_id, "Target")
    parent = target["pages"][0]["id"]
    page = _page(people.owner, source["id"], "Moving")["id"]
    child = _page(people.owner, source["id"], "Child", page)["id"]
    image = _ok(_upload(people.owner, source["id"]), 201)["id"]
    url = f"{API}/doc-attachments/{image}/download"
    task = _task(people.owner, people.board_id)
    content = _with_task(task["id"])
    content["content"].append({"type": "image", "attrs": {"src": url}})
    _ok(_save(people.owner, page, 1, content=content))
    comment = _ok(
        people.owner.post(
            f"{API}/doc-pages/{page}/comments", json={"body": "Stays", "anchor": ANCHOR}
        ),
        201,
    )
    _share(people.owner, target["id"], "outsider", "view")
    assert people.outsider.get(url).status_code == 404

    moved = _ok(
        people.member.post(
            f"{API}/doc-pages/{page}/move-to-doc",
            json={"doc_id": target["id"], "parent_page_id": parent},
        )
    )
    assert moved["id"] == target["id"]
    assert _tree(moved) == {
        None: ["Untitled page"],
        "Untitled page": ["Moving"],
        "Moving": ["Child"],
    }
    assert _tree(_ok(people.owner.get(f"{API}/docs/{source['id']}"))) == {None: ["Untitled page"]}

    # The same ids, so the old links work. Access now comes from the new document.
    for page_id in (page, child):
        assert _read(people.outsider, page_id)["doc_id"] == target["id"]
    assert people.outsider.get(url).content == PNG
    comments = _ok(people.outsider.get(f"{API}/doc-pages/{page}/comments"))
    assert (comments[0]["id"], comments[0]["anchor_text"]) == (comment["id"], "the passage")
    assert len(_ok(people.owner.get(f"{API}/doc-pages/{page}/revisions"))) == 2
    linked = _ok(people.owner.get(f"{API}/tasks/{task['id']}/doc-pages"))
    assert [(item["page_id"], item["doc_id"]) for item in linked] == [(page, target["id"])]


def test_moving_to_another_document_needs_edit_access_to_both(people: People) -> None:
    source = _doc(people.owner, people.board_id, "Source")
    first = source["pages"][0]["id"]
    page = _page(people.owner, source["id"], "Page")["id"]
    target = _doc(people.owner, people.board_id, "Target")
    path = f"{API}/doc-pages/{page}/move-to-doc"

    assert people.outsider.post(path, json={"doc_id": target["id"]}).status_code == 404
    private = _doc(people.outsider, _own_board(people.outsider), "Private")
    assert people.member.post(path, json={"doc_id": private["id"]}).status_code == 404
    _share(people.owner, target["id"], "mate", "comment")
    refused = people.member.post(path, json={"doc_id": target["id"]})
    assert (refused.status_code, refused.json()["code"]) == (403, "doc_edit_access")
    same = people.owner.post(path, json={"doc_id": source["id"]})
    assert (same.status_code, same.json()["code"]) == (422, "doc_page_already_here")
    wrong_parent = {"doc_id": target["id"], "parent_page_id": first}
    assert people.owner.post(path, json=wrong_parent).status_code == 404

    _ok(people.owner.post(path, json={"doc_id": target["id"]}))
    last = people.owner.post(
        f"{API}/doc-pages/{first}/move-to-doc", json={"doc_id": target["id"]}
    )
    assert (last.status_code, last.json()["code"]) == (409, "doc_last_page")


def test_files_used_by_another_board_survive_deleting_the_first(client: TestClient) -> None:
    old = _ok(client.post(f"{API}/boards", json={"name": "Old"}), 201)
    source = _doc(client, old["id"], "Source")
    target = _doc(client, _own_board(client), "Target")
    page = _page(client, source["id"], "Page")["id"]
    image = _ok(_upload(client, source["id"]), 201)["id"]
    unused = _ok(_upload(client, source["id"]), 201)["id"]
    url = f"{API}/doc-attachments/{image}/download"
    _ok(_save(client, page, 1, content=_doc_of({"type": "image", "attrs": {"src": url}})))
    _ok(client.post(f"{API}/doc-pages/{page}/move-to-doc", json={"doc_id": target["id"]}))
    _ok(client.post(f"{API}/boards/{old['id']}/archive"))
    _ok(client.delete(f"{API}/boards/{old['id']}"), 204)
    assert client.get(url).content == PNG
    assert client.get(f"{API}/doc-attachments/{unused}/download").status_code == 404


# Synced blocks


def _synced(client: TestClient, page_id: str, *lines: str) -> str:
    response = client.post(
        f"{API}/doc-pages/{page_id}/synced-blocks", json={"content": _text(*lines)}
    )
    return _ok(response, 201)["id"]


def _uses(synced_id: str) -> dict:
    return _doc_of({"type": "syncedBlock", "attrs": {"syncedId": synced_id}})


def test_synced_blocks_follow_their_source_and_its_access(people: People) -> None:
    home_doc = _doc(people.owner, people.board_id, "Home")
    home = home_doc["pages"][0]["id"]
    block = _synced(people.owner, home, "Shared words")
    other = _doc(people.owner, people.board_id, "Other")
    other_page = other["pages"][0]["id"]
    _save_rich(people.owner, home, 1, _uses(block))
    _save_rich(people.owner, other_page, 1, _uses(block))

    # It is edited, and keeps its history, like a page, but it is not in the page tree.
    _ok(_save(people.member, block, 1, content=_text("Changed words")))
    source = _read(people.owner, block)
    assert (source["kind"], source["home_page_id"]) == ("synced", home)
    assert source["content"] == _text("Changed words")
    assert len(_ok(people.owner.get(f"{API}/doc-pages/{block}/revisions"))) == 2
    assert _ok(people.owner.get(f"{API}/docs/{home_doc['id']}"))["page_count"] == 1
    for response in (
        people.owner.delete(f"{API}/doc-pages/{block}"),
        people.owner.post(f"{API}/doc-pages/{block}/duplicate"),
        people.owner.post(f"{API}/doc-pages/{block}/move-to-doc", json={"doc_id": other["id"]}),
    ):
        assert (response.status_code, response.json()["code"]) == (422, "doc_not_a_page")
    # A block inside another could end up containing itself.
    nested = _save(people.owner, block, 2, content=_uses(block), format_version=2)
    assert nested.status_code == 422

    # Search finds its text on the page it was made on.
    found = _ok(people.owner.get(f"{API}/docs", params={"query": "changed words"}))
    assert [(item["id"], item["match"]["page_id"]) for item in found] == [(home_doc["id"], home)]

    # Access to a page that shows the block does not give access to what is in the block.
    _share(people.owner, other["id"], "outsider", "edit")
    _ok(people.outsider.get(f"{API}/doc-pages/{other_page}"))
    assert people.outsider.get(f"{API}/doc-pages/{block}").status_code == 404
    assert _ok(people.outsider.get(f"{API}/docs", params={"query": "changed words"})) == []
    for format_ in ("html", "markdown"):
        path = f"{API}/doc-pages/{other_page}/export?format={format_}"
        assert "Changed words" in people.owner.get(path).text
        hidden = people.outsider.get(path).text
        assert "Changed words" not in hidden and "Not available" in hidden

    # A copy shows the same block. Deleting the page it was made on does not remove it.
    copy = _ok(
        people.owner.post(f"{API}/docs/{other['id']}/duplicate", json={"board_id": people.board_id}),
        201,
    )
    assert _read(people.owner, copy["pages"][0]["id"])["content"] == _uses(block)
    _page(people.owner, home_doc["id"], "Another")
    _ok(people.owner.delete(f"{API}/doc-pages/{home}"))
    assert _read(people.owner, block)["home_page_id"] is None


def test_synced_blocks_move_with_the_page_they_were_made_on(people: People) -> None:
    source = _doc(people.owner, people.board_id, "Source")
    page = _page(people.owner, source["id"], "Page")["id"]
    block = _synced(people.owner, page, "Words")
    target = _doc(people.owner, people.board_id, "Target")
    _share(people.owner, target["id"], "outsider", "view")
    assert people.outsider.get(f"{API}/doc-pages/{block}").status_code == 404
    _ok(people.owner.post(f"{API}/doc-pages/{page}/move-to-doc", json={"doc_id": target["id"]}))
    assert _read(people.outsider, block)["doc_id"] == target["id"]
    assert people.outsider.post(
        f"{API}/doc-pages/{page}/synced-blocks", json={"content": _text("x")}
    ).status_code == 403


# Tasks and pages


def test_tasks_can_be_linked_by_hand_as_well_as_mentioned(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    task = _task(people.owner, people.board_id)
    path = f"{API}/doc-pages/{page_id}/tasks"

    def related(client: TestClient) -> list[tuple[bool, bool]]:
        return [(item["mentioned"], item["linked"]) for item in _ok(client.get(path))]

    for _ in range(2):
        _ok(people.member.put(f"{path}/{task['id']}"), 204)
    assert related(people.owner) == [(False, True)]
    pages = _ok(people.owner.get(f"{API}/tasks/{task['id']}/doc-pages"))
    assert [(item["page_id"], item["linked"]) for item in pages] == [(page_id, True)]

    # Saving the page only changes whether the task is mentioned.
    _ok(_save(people.owner, page_id, 1, content=_with_task(task["id"])))
    assert related(people.owner) == [(True, True)]
    _ok(_save(people.owner, page_id, 2, content=_text("No mention")))
    assert related(people.owner) == [(False, True)]
    _ok(_save(people.owner, page_id, 3, content=_with_task(task["id"])))
    _ok(people.member.delete(f"{path}/{task['id']}"), 204)
    assert related(people.owner) == [(True, False)]

    # Neither side shows anything to someone who can only open the other.
    _share(people.owner, doc["id"], "outsider", "edit")
    assert related(people.outsider) == []
    own_task = _task(people.outsider, _own_board(people.outsider), "Theirs")
    assert people.outsider.put(f"{path}/{task['id']}").status_code == 404
    assert people.member.put(f"{path}/{own_task['id']}").status_code == 404
    _share(people.owner, doc["id"], "outsider", "comment")
    assert people.outsider.put(f"{path}/{own_task['id']}").status_code == 403


def test_pages_can_be_found_and_shown_by_people_who_can_open_them(people: People) -> None:
    doc = _doc(people.owner, people.board_id, "Handbook")
    page = _page(people.owner, doc["id"], "Travel rules")["id"]

    def search(client: TestClient, query: str) -> list[str]:
        found = _ok(client.get(f"{API}/page-search", params={"query": query}))
        return [item["id"] for item in found]

    def references(client: TestClient) -> list[str]:
        found = _ok(client.get(f"{API}/page-references", params={"ids": [page]}))
        return [item["title"] for item in found]

    assert search(people.member, "travel") == [page]
    assert page in search(people.member, "handbook") and page in search(people.member, "")
    assert references(people.member) == ["Travel rules"]
    _ok(_save(people.owner, page, 1, title="Trip rules"))
    assert references(people.member) == ["Trip rules"]
    assert search(people.outsider, "trip") == [] and references(people.outsider) == []


# Comments on a passage


def test_passage_comments_and_assignment(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    _share(people.owner, doc["id"], "outsider", "comment")
    path = f"{API}/doc-pages/{page_id}/comments"

    # A commenter can attach a comment to a passage without being able to change the text.
    root = _ok(
        people.outsider.post(
            path,
            json={"body": "Unclear", "anchor": ANCHOR, "assignee_user_id": people.member_id},
        ),
        201,
    )
    assert (root["anchor_start"], root["anchor_end"], root["anchor_text"]) == tuple(ANCHOR.values())
    assert root["assignee"]["display_name"] == "Mate"
    assert _save(people.outsider, page_id, 1, content=_text("Rewritten")).status_code == 403
    notices = _ok(people.member.get(f"{API}/notifications"))["items"]
    assert [item["doc_page_id"] for item in notices if item["kind"] == "doc_assigned"] == [page_id]

    reply = _ok(
        people.member.post(
            path, json={"body": "Fixed", "parent_comment_id": root["id"], "anchor": ANCHOR}
        ),
        201,
    )
    assert reply["anchor_start"] is None
    update = f"{API}/doc-comments/{root['id']}"
    cleared = _ok(people.owner.patch(update, json={"assignee_user_id": None}))
    assert cleared["assignee"] is None and cleared["resolved_at"] is None
    resolved = _ok(people.owner.patch(update, json={"resolved": True}))
    again = _ok(people.owner.patch(update, json={"assignee_user_id": people.outsider_id}))
    assert resolved["resolved_at"] and again["resolved_at"]
    assert again["assignee"]["display_name"] == "Outsider"

    # Only someone who could answer it can be assigned.
    _share(people.owner, doc["id"], "mate", "view")
    for person in (people.member_id, str(uuid.uuid4())):
        refused = people.owner.patch(update, json={"assignee_user_id": person})
        assert (refused.status_code, refused.json()["code"]) == (422, "doc_assignee_no_access")
    bad = people.owner.post(
        path, json={"body": "x", "anchor": {**ANCHOR, "start": "<script>"}}
    )
    assert bad.status_code == 422


# Files and exports


def test_files_can_be_attached_and_always_download(people: People) -> None:
    doc = _doc(people.owner, people.board_id)

    def upload(client: TestClient, name: str, kind: str):
        return client.post(
            f"{API}/docs/{doc['id']}/files", files={"file": (name, b"file content", kind)}
        )

    file = _ok(upload(people.member, "plan.pdf", "application/pdf"), 201)
    assert (file["original_name"], file["size_bytes"]) == ("plan.pdf", 12)
    url = f"{API}/doc-attachments/{file['id']}/download"
    response = people.owner.get(url)
    assert response.content == b"file content"
    assert response.headers["content-disposition"].startswith("attachment")
    assert people.outsider.get(url).status_code == 404
    assert upload(people.outsider, "plan.pdf", "application/pdf").status_code == 404
    assert upload(people.owner, "page.html", "text/html").json()["code"] == "extension_not_allowed"

    page_id = doc["pages"][0]["id"]
    node = {"type": "fileAttachment", "attrs": {"attachmentId": file["id"], "name": "plan.pdf"}}
    _save_rich(people.owner, page_id, 1, _doc_of(node))
    copy = _ok(
        people.owner.post(f"{API}/docs/{doc['id']}/duplicate", json={"board_id": people.board_id}),
        201,
    )
    copied = _read(people.owner, copy["pages"][0]["id"])["content"]["content"][0]["attrs"]
    assert copied["attachmentId"] != file["id"]
    new_url = f"{API}/doc-attachments/{copied['attachmentId']}/download"
    assert people.owner.get(new_url).content == b"file content"


def _cell(text: str, **attrs: object) -> dict:
    return {"type": "tableCell", "attrs": attrs, "content": _text(text)["content"]}


def test_exports_have_all_the_content_and_nothing_can_run(people: People) -> None:
    doc = _doc(people.owner, people.board_id, 'Plan: "A/B" <1>')
    first = doc["pages"][0]["id"]
    _page(people.owner, doc["id"], "Last")
    second = _page(people.owner, doc["id"], "Second <b>", first)["id"]
    image = _ok(_upload(people.owner, doc["id"]), 201)["id"]
    task = _task(people.owner, people.board_id, "Order *paper*")
    content = _doc_of(
        {"type": "tableOfContents"},
        {
            "type": "heading",
            "attrs": {"level": 2},
            "content": [{"type": "text", "text": "Goals <script>alert(1)</script>"}],
        },
        {
            "type": "columnLayout",
            "content": [
                {"type": "column", "attrs": {"width": 2}, "content": _text("Left")["content"]},
                {
                    "type": "column",
                    "content": [
                        {
                            "type": "taskList",
                            "content": [
                                {
                                    "type": "taskItem",
                                    "attrs": {"checked": True},
                                    "content": _text("Done thing")["content"],
                                }
                            ],
                        }
                    ],
                },
            ],
        },
        {
            "type": "table",
            "content": [
                {"type": "tableRow", "content": [_cell("wide | cell", colspan=2)]},
                {"type": "tableRow", "content": [_cell("c", colwidth=[90]), _cell("d")]},
            ],
        },
        {"type": "toggle", "content": _text("Summary", "Hidden part")["content"]},
        {"type": "image", "attrs": {"src": f"{API}/doc-attachments/{image}/download", "alt": "Pic"}},
        *_with_task(task["id"])["content"],
        *_link("https://example.com/a?b=1")["content"],
    )
    _save_rich(people.owner, second, 1, content)

    response = people.owner.get(f"{API}/docs/{doc['id']}/export?format=html")
    assert response.headers["content-disposition"].startswith("attachment")
    html = response.text
    assert "<script" not in html and "&lt;script&gt;" in html
    assert "default-src 'none'" in html
    assert "Second &lt;b&gt;" in html and 'colspan="2"' in html and "width:90px" in html
    for text in ("Left", "Done thing", "Hidden part", "Order *paper*", "checked", "data:image/png"):
        assert text in html
    # Each page is followed by its subpages.
    assert html.index("Untitled page") < html.index("Second &lt;b&gt;") < html.index(">Last<")

    markdown = people.owner.get(f"{API}/doc-pages/{second}/export?format=markdown").text
    assert "- [x] Done thing" in markdown
    assert "| wide \\| cell |  |\n| --- | --- |\n| c | d |" in markdown
    assert "Order \\*paper\\*" in markdown and "\\<script\\>" in markdown
    assert "[x](<https://example.com/a?b=1>)" in markdown

    # Someone who can only open the document does not get the task's name.
    _share(people.owner, doc["id"], "outsider", "view")
    shared = people.outsider.get(f"{API}/docs/{doc['id']}/export?format=html").text
    assert "Hidden part" in shared and "Order *paper*" not in shared


def test_documents_say_who_created_them(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    name = _ok(people.owner.get(f"{API}/auth/me"))["display_name"]
    assert name and doc["owner_name"] == name
    # It is the same for other people.
    listed = _ok(people.member.get(f"{API}/docs"))
    assert [item["owner_name"] for item in listed if item["id"] == doc["id"]] == [name]


def test_icons_are_checked_and_exported(people: People) -> None:
    def section(icon: object) -> dict:
        return _doc_of(
            {
                "type": "banner",
                "attrs": {"color": "#228be6", "icon": icon},
                "content": _text("Goals")["content"],
            }
        )

    page_id = _doc(people.owner, people.board_id)["pages"][0]["id"]
    for bad in ('x"><script>', "rocket", 1, ["info"]):
        refused = _save(people.owner, page_id, 1, content=section(bad), format_version=3)
        assert refused.status_code == 422, bad
        cleaned = clean_doc_content(section(bad))["content"][0]
        assert cleaned["attrs"] == {"color": "#228be6"}
        assert cleaned["content"], "only the icon is removed"

    _ok(_save(people.owner, page_id, 1, content=section("target"), format_version=3))
    html = people.owner.get(f"{API}/doc-pages/{page_id}/export?format=html").text
    # What the import needs to make the same section again.
    assert '<div class="banner" data-banner data-color="#228be6" data-icon="target"' in html
    assert '[data-icon="target"]::before' in html
    markdown = people.owner.get(f"{API}/doc-pages/{page_id}/export?format=markdown").text
    assert "> Goals" in markdown


def test_exports_need_access(people: People) -> None:
    doc = _doc(people.owner, people.board_id)
    page_id = doc["pages"][0]["id"]
    for path in (f"{API}/docs/{doc['id']}/export", f"{API}/doc-pages/{page_id}/export"):
        for format_ in ("html", "markdown"):
            assert people.member.get(f"{path}?format={format_}").status_code == 200
            assert people.outsider.get(f"{path}?format={format_}").status_code == 404
        assert people.owner.get(f"{path}?format=exe").status_code == 422
