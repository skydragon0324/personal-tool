"""The API documentation in docs/ must match the code."""

from __future__ import annotations

import importlib.util
from pathlib import Path
from types import ModuleType

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "generate_api_docs.py"


def _generator() -> ModuleType:
    spec = importlib.util.spec_from_file_location("generate_api_docs", SCRIPT)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_api_docs_are_up_to_date() -> None:
    assert _generator().outdated_files() == [], "Run: python scripts/generate_api_docs.py"


def test_errors_are_found_by_following_the_code() -> None:
    """Checks a few endpoints whose errors come from different kinds of helper functions."""
    generator = _generator()
    routes = {
        (method, route.path): route
        for route in generator.app.routes
        if isinstance(route, generator.APIRoute)
        for method in route.methods
    }

    def errors(method: str, path: str) -> set[tuple[int, str]]:
        return generator.endpoint_errors(routes[(method, f"/api/v1{path}")], signed_in=True)

    move = errors("PATCH", "/tasks/{task_id}/move")
    assert {
        (401, "not_authenticated"),
        (403, "csrf_failed"),
        (404, "task_not_found"),
        (409, "task_version_stale"),
        (422, "anchor_not_in_list"),
    } <= move

    upload = errors("POST", "/tasks/{task_id}/attachments")
    assert {(400, "extension_not_allowed"), (400, "content_type_not_allowed"), (413, "file_too_large")} <= upload

    # `if owner_only:` only counts where that option can be on.
    owner_only = (403, "owner_only")
    assert owner_only not in move  # members can move tasks
    assert owner_only not in errors("GET", "/boards/{board_id}")
    assert owner_only in errors("PATCH", "/boards/{board_id}")
    assert owner_only in errors("DELETE", "/boards/{board_id}/members/{member_user_id}")

    # The message is built from a value passed to a helper.
    assert (404, "plan_not_found") in errors("GET", "/plans/{plan_id}")
    assert (403, "csrf_failed") not in errors("GET", "/plans/{plan_id}")
