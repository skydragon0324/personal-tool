"""Generate docs/openapi.json and the generated part of docs/API_REFERENCE.md from the code.

Run from the backend folder, with the virtual environment active:

    python scripts/generate_api_docs.py          # update the files
    python scripts/generate_api_docs.py --check  # only check them; exits with 1 if out of date

It does not connect to the database. FastAPI's schema leaves out sign-in and most errors, so this
script adds them: it checks which endpoints use ``get_current_user``, and follows each endpoint's
code to find every ``HTTPException`` it can reach. It skips code behind an
option that is off (such as ``if owner_only:``), but does not work out other conditions.
"""

from __future__ import annotations

import ast
import json
import sys
from collections.abc import Iterable, Iterator
from functools import lru_cache
from pathlib import Path
from typing import Any

BACKEND = Path(__file__).resolve().parents[1]
DOCS = BACKEND.parent / "docs"
OPENAPI_FILE = DOCS / "openapi.json"
REFERENCE_FILE = DOCS / "API_REFERENCE.md"
START = "<!-- GENERATED: do not edit below. Run backend/scripts/generate_api_docs.py -->"
END = "<!-- END GENERATED -->"

sys.path.insert(0, str(BACKEND))

from fastapi.routing import APIRoute  # noqa: E402

from app.api.deps import get_current_user  # noqa: E402
from app.core.error_codes import ERROR_MESSAGES, error_code  # noqa: E402
from app.main import app  # noqa: E402

API = "/api/v1"

# Headings, in order, with the start of the paths they cover. The first match wins.
GROUPS: list[tuple[str, tuple[str, ...]]] = [
    ("Health", ("/health",)),
    ("Authentication and account", ("/auth",)),
    ("Board folders", ("/board-folders",)),
    ("Columns (statuses)", ("/columns", "/boards/{board_id}/columns")),
    ("Categories", ("/boards/{board_id}/categories",)),
    ("Boards and members", ("/boards",)),
    ("Task ordering and movement", ("/tasks/{task_id}/move", "/tasks/{task_id}/move-to-board")),
    ("Subtasks", ("/tasks/{task_id}/subtasks",)),
    ("Attachments", ("/tasks/{task_id}/attachments",)),
    ("Tasks", ("/tasks",)),
    ("Search", ("/search",)),
    ("Calendar", ("/calendar",)),
    ("Schedule", ("/schedule",)),
    ("Plans", ("/plans", "/plan-days", "/plan-items")),
    ("Docs", ("/docs", "/doc-pages", "/doc-comments", "/doc-attachments", "/doc-templates", "/task-references", "/page-references", "/page-search")),
    ("Notes", ("/notes",)),
    ("Notifications", ("/notifications",)),
    ("Dashboard and today", ("/dashboard", "/today")),
    ("Inbox", ("/inbox",)),
]

# What each endpoint does, for those without a docstring. A new endpoint needs one or the other.
PURPOSES: dict[str, str] = {
    "GET /health": "Check that the API process is running. It does not check the database.",
    "POST /auth/register": "Create an account and sign in. The first account takes over the built-in starter account and its boards.",
    "POST /auth/login": "Sign in with a login ID and password.",
    "POST /auth/logout": "End the current session, if there is one.",
    "GET /auth/me": "Get the signed-in user.",
    "PATCH /auth/me": "Change your name or login ID. Changing the login ID needs `current_password`.",
    "POST /auth/password": "Change your password and sign out all your other sessions.",
    "GET /auth/csrf": "Get a new CSRF token for this session. The previous one stops working.",
    "GET /dashboard/summary": "Get the Home page summary for a day.",
    "GET /today": "Get the tasks, schedule and pinned notes for a day.",
    "GET /board-folders": "List your board folders.",
    "POST /board-folders": "Create a board folder.",
    "PATCH /board-folders/{folder_id}": "Rename a board folder.",
    "DELETE /board-folders/{folder_id}": "Delete a folder. Its boards are kept, outside any folder.",
    "GET /inbox": "List your inbox items, with unprocessed items first.",
    "POST /inbox": "Add an inbox item.",
    "PATCH /inbox/{item_id}": "Change an inbox item, or mark it as processed or not processed.",
    "DELETE /inbox/{item_id}": "Delete an inbox item.",
    "GET /boards": "List the boards you own or are a member of.",
    "POST /boards": "Create a board. Without `statuses`, it gets the default ones.",
    "GET /boards/{board_id}": "Get a board and its task counts.",
    "PATCH /boards/{board_id}": "Change a board's name, colour, icon, time zone or folder. Owner only.",
    "DELETE /boards/{board_id}": "Permanently delete an archived board, with its tasks and files. Owner only.",
    "PATCH /boards/{board_id}/reorder": "Move an active board to another place in your list. Owner only.",
    "POST /boards/{board_id}/archive": "Archive a board and keep its data. Owner only.",
    "POST /boards/{board_id}/restore": "Restore an archived board. Owner only.",
    "GET /boards/{board_id}/view": "Get a board's active statuses and the tasks in a date range.",
    "GET /boards/{board_id}/categories": "List a board's categories.",
    "POST /boards/{board_id}/categories": "Create a category on a board.",
    "GET /boards/{board_id}/columns": "List a board's statuses.",
    "POST /boards/{board_id}/columns": "Add a status to a board. Owner only.",
    "GET /boards/{board_id}/members": "List a board's owner and members.",
    "POST /boards/{board_id}/members": "Add an existing user to a board by login ID. Owner only.",
    "PATCH /columns/{column_id}": "Change a status. Owner only.",
    "PATCH /columns/{column_id}/reorder": "Move an active status to another place. Owner only.",
    "POST /columns/{column_id}/archive": "Archive a status. If it has tasks, `move_to_column_id` says where to move them. Owner only.",
    "POST /columns/{column_id}/restore": "Restore an archived status. Owner only.",
    "GET /notes": "List your notes, with optional filters.",
    "POST /notes": "Create a note.",
    "GET /notes/{note_id}": "Get a note.",
    "PATCH /notes/{note_id}": "Change a note.",
    "DELETE /notes/{note_id}": "Delete a note.",
    "DELETE /notifications": "Dismiss all your notifications.",
    "GET /notifications/preferences": "Get your notification settings.",
    "PATCH /notifications/preferences": "Change your notification settings.",
    "POST /notifications/read-all": "Mark all your notifications as read.",
    "POST /notifications/{notification_id}/read": "Mark a notification as read.",
    "DELETE /notifications/{notification_id}": "Dismiss a notification.",
    "GET /plans": "List your plans and their progress.",
    "POST /plans": "Create a plan.",
    "GET /plans/{plan_id}": "Get a plan with its days and items.",
    "PATCH /plans/{plan_id}": "Change a plan's name or description.",
    "DELETE /plans/{plan_id}": "Delete a plan with its days and items.",
    "POST /plans/{plan_id}/days": "Add a day to a plan. A plan can have each date only once.",
    "PATCH /plan-days/{day_id}": "Change a plan day.",
    "DELETE /plan-days/{day_id}": "Delete a plan day and its items.",
    "POST /plan-days/{day_id}/items": "Add an item to a plan day.",
    "PATCH /plan-items/{item_id}": "Change a plan item, or mark it as done or not done.",
    "DELETE /plan-items/{item_id}": "Delete a plan item.",
    "GET /schedule": "List the schedule entries for a week.",
    "POST /schedule": "Create a schedule entry.",
    "GET /schedule/{entry_id}": "Get a schedule entry.",
    "PATCH /schedule/{entry_id}": "Change a schedule entry.",
    "DELETE /schedule/{entry_id}": "Delete a schedule entry.",
    "PUT /schedule/{entry_id}/occurrences/{occurrence_date}": "Set the state of a schedule entry on one date.",
    "POST /tasks": "Create a task. It goes to the top of its status.",
    "GET /tasks/{task_id}": "Get a task with all its details.",
    "PATCH /tasks/{task_id}": "Change a task. Fields you leave out stay the same.",
    "DELETE /tasks/{task_id}": "Delete a task.",
    "PATCH /tasks/{task_id}/move": "Move a task within its status or to another status on the same board. See [Moving tasks and version conflicts](#moving-tasks-and-version-conflicts).",
    "POST /tasks/{task_id}/attachments": "Upload one file to a task. See [File uploads](#file-uploads).",
    "GET /tasks/{task_id}/attachments/{attachment_id}/download": "Download an attached file. You must be able to open its task.",
    "DELETE /tasks/{task_id}/attachments/{attachment_id}": "Delete an attached file.",
    "POST /tasks/{task_id}/subtasks": "Add a sub-task. Sub-tasks cannot have their own sub-tasks.",
    "PATCH /tasks/{task_id}/subtasks/reorder": "Move a sub-task before or after another one.",
    "PATCH /tasks/{task_id}/subtasks/{subtask_id}": "Rename a sub-task, or mark it as done or not done.",
    "DELETE /tasks/{task_id}/subtasks/{subtask_id}": "Delete a sub-task.",
}

# ---------------------------------------------------------------------------
# Following the code to find errors
# ---------------------------------------------------------------------------


class Module:
    """A parsed app module: its functions, text constants and imports from other app modules."""

    def __init__(self, name: str) -> None:
        self.name = name
        path = BACKEND / Path(*name.split("."))
        source = path.with_suffix(".py") if path.with_suffix(".py").is_file() else path / "__init__.py"
        tree = ast.parse(source.read_text(encoding="utf-8"))
        self.functions: dict[str, ast.FunctionDef | ast.AsyncFunctionDef] = {}
        self.constants: dict[str, str] = {}
        for node in tree.body:
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                self.functions[node.name] = node
            elif (
                isinstance(node, ast.Assign)
                and isinstance(node.value, ast.Constant)
                and isinstance(node.value.value, str)
            ):
                for target in node.targets:
                    if isinstance(target, ast.Name):
                        self.constants[target.id] = node.value.value
        # Also covers imports inside functions, which the services use to avoid import loops.
        self.imports: dict[str, tuple[str, str]] = {}
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module and node.module.startswith("app"):
                for alias in node.names:
                    self.imports[alias.asname or alias.name] = (node.module, alias.name)


def _module_exists(name: str) -> bool:
    path = BACKEND / Path(*name.split("."))
    return path.with_suffix(".py").is_file() or (path / "__init__.py").is_file()


@lru_cache(maxsize=None)
def _module(name: str) -> Module:
    return Module(name)


def _find_function(module: Module, callee: ast.expr) -> tuple[Module, str] | None:
    """The app function a call refers to: ``name(...)`` or ``module.name(...)``."""
    if isinstance(callee, ast.Name):
        if callee.id in module.functions:
            return module, callee.id
        imported = module.imports.get(callee.id)
        if imported and _module_exists(imported[0]) and imported[1] in _module(imported[0]).functions:
            return _module(imported[0]), imported[1]
    elif isinstance(callee, ast.Attribute):
        if isinstance(callee.value, ast.Name):
            imported = module.imports.get(callee.value.id)
            if imported and _module_exists(f"{imported[0]}.{imported[1]}"):
                target = _module(f"{imported[0]}.{imported[1]}")
                if callee.attr in target.functions:
                    return target, callee.attr
    return None


# What is known about a function's parameters: texts used in messages, and true/false options.
Values = dict[str, str | bool]


def _text(module: Module, node: ast.expr | None, values: Values) -> str | None:
    """The text of an error message. Unknown parts of an f-string become ``x``."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.Name):
        known = values.get(node.id)
        if isinstance(known, str):
            return known
        if node.id in module.constants:
            return module.constants[node.id]
        imported = module.imports.get(node.id)
        if imported and _module_exists(imported[0]):
            return _module(imported[0]).constants.get(imported[1])
    if isinstance(node, ast.JoinedStr):
        parts = []
        for part in node.values:
            if isinstance(part, ast.Constant):
                parts.append(str(part.value))
            elif isinstance(part, ast.FormattedValue):
                parts.append(_text(module, part.value, values) or "x")
        return "".join(parts)
    return None


def _status(node: ast.expr | None) -> int | None:
    if isinstance(node, ast.Constant) and isinstance(node.value, int):
        return node.value
    if isinstance(node, ast.Attribute) and node.attr.startswith("HTTP_"):
        return int(node.attr.split("_")[1])
    return None


# Methods called on the storage object, which the code gets from get_storage().
STORAGE_METHODS = {"save", "open", "delete"}


def _storage_function(method: str) -> list[ast.FunctionDef]:
    path = BACKEND / "app/services/storage.py"
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.ClassDef) and node.name == "LocalStorageService":
            return [
                item
                for item in node.body
                if isinstance(item, ast.FunctionDef) and item.name in {method, "_resolve_key"}
            ]
    raise RuntimeError("LocalStorageService not found")


def _is_storage_call(module: Module, callee: ast.expr) -> bool:
    if not isinstance(callee, ast.Attribute) or callee.attr not in STORAGE_METHODS:
        return False
    owner = callee.value
    if isinstance(owner, ast.Name):
        return owner.id == "storage" and "get_storage" in module.imports
    return isinstance(owner, ast.Call) and isinstance(owner.func, ast.Name) and owner.func.id == "get_storage"


Errors = set[tuple[int, str]]


def _reachable(node: ast.AST, values: Values) -> Iterator[ast.AST]:
    """Like ``ast.walk``, but leaves out the body of ``if option:`` when the option is off."""
    yield node
    if isinstance(node, ast.If) and isinstance(node.test, ast.Name) and values.get(node.test.id) is False:
        children: Iterable[ast.AST] = node.orelse
    else:
        children = ast.iter_child_nodes(node)
    for child in children:
        yield from _reachable(child, values)


def _passed_values(
    module: Module, call: ast.Call, definition: ast.FunctionDef | ast.AsyncFunctionDef, values: Values
) -> Values:
    """What is known about the parameters of the called function: its defaults, then the arguments."""
    arguments = definition.args
    passed: Values = {}

    def learn(name: str, value: ast.expr | None, where: Module, known: Values) -> None:
        passed.pop(name, None)
        if isinstance(value, ast.Constant) and isinstance(value.value, bool):
            passed[name] = value.value
        elif isinstance(value, ast.Name) and isinstance(known.get(value.id), bool):
            passed[name] = known[value.id]
        else:
            text = _text(where, value, known)
            if text is not None:
                passed[name] = text

    if arguments.defaults:
        for parameter, default in zip(arguments.args[-len(arguments.defaults) :], arguments.defaults):
            learn(parameter.arg, default, module, {})
    for parameter, keyword_default in zip(arguments.kwonlyargs, arguments.kw_defaults):
        learn(parameter.arg, keyword_default, module, {})
    for parameter, argument in zip(arguments.args, call.args):
        learn(parameter.arg, argument, module, values)
    for keyword in call.keywords:
        if keyword.arg:
            learn(keyword.arg, keyword.value, module, values)
    return passed


def _collect(module: Module, function: ast.AST, values: Values, seen: set[Any], found: Errors) -> None:
    for node in _reachable(function, values):
        if not isinstance(node, ast.Call):
            continue
        if isinstance(node.func, ast.Name) and node.func.id == "HTTPException":
            keywords = {item.arg: item.value for item in node.keywords}
            status = _status(keywords.get("status_code"))
            detail = _text(module, keywords.get("detail"), values)
            if status is None or detail is None:
                raise RuntimeError(f"Cannot read the error in {module.name}, line {node.lineno}")
            code = error_code(detail)
            found.add((status, code[0] if code else detail))
            continue
        if _is_storage_call(module, node.func):
            assert isinstance(node.func, ast.Attribute)
            storage = _module("app.services.storage")
            for method in _storage_function(node.func.attr):
                key: Any = ("storage", method.name)
                if key not in seen:
                    seen.add(key)
                    _collect(storage, method, {}, seen, found)
            continue
        target = _find_function(module, node.func)
        if target is None:
            continue
        next_module, name = target
        definition = next_module.functions[name]
        passed = _passed_values(module, node, definition, values)
        key = (next_module.name, name, tuple(sorted(passed.items())))
        if key not in seen:
            seen.add(key)
            _collect(next_module, definition, passed, seen, found)


def endpoint_errors(route: APIRoute, signed_in: bool) -> Errors:
    module = _module(route.endpoint.__module__)
    found: Errors = set()
    _collect(module, module.functions[route.endpoint.__name__], {}, set(), found)
    if signed_in:
        found.add((401, "not_authenticated"))
    if signed_in and next(iter(route.methods)) != "GET":
        found |= {(403, "invalid_origin"), (403, "csrf_failed")}
    return found


# ---------------------------------------------------------------------------
# Writing the Markdown
# ---------------------------------------------------------------------------


def _uses_current_user(route: APIRoute) -> bool:
    def search(dependant: Any) -> bool:
        return any(item.call is get_current_user or search(item) for item in dependant.dependencies)

    return search(route.dependant)


def _cell(text: object) -> str:
    return " ".join(str(text).split()).replace("|", "\\|")


def _type_link(name: str) -> str:
    return f"[{name}](#type-{name.lower()})"


def _type(schema: dict[str, Any]) -> str:
    if "$ref" in schema:
        return _type_link(schema["$ref"].rsplit("/", 1)[-1])
    if "anyOf" in schema:
        return " or ".join(_type(item) for item in schema["anyOf"])
    if "const" in schema:
        return f'`"{schema["const"]}"`'
    if "enum" in schema:
        return " or ".join(f'`"{value}"`' for value in schema["enum"])
    kind = schema.get("type")
    if kind == "array":
        return f"list of {_type(schema.get('items', {}))}"
    if kind == "object":
        values = schema.get("additionalProperties")
        return f"object of {_type(values)}" if isinstance(values, dict) and values else "object"
    if kind == "string" and schema.get("format"):
        return {"uuid": "UUID", "date": "date", "date-time": "date-time", "binary": "file", "time": "time"}.get(
            schema["format"], f"string ({schema['format']})"
        )
    return str(kind) if kind else "any"


def _rules(schema: dict[str, Any]) -> str:
    labels = {
        "minLength": "at least {} characters",
        "maxLength": "at most {} characters",
        "minimum": "at least {}",
        "maximum": "at most {}",
        "minItems": "at least {} items",
        "maxItems": "at most {} items",
        "pattern": "pattern `{}`",
    }
    rules: list[str] = []
    for part in [schema, *schema.get("anyOf", [])]:
        for key, label in labels.items():
            if key in part:
                rules.append(label.format(part[key]))
    if schema.get("default") is not None:
        rules.append(f"default `{json.dumps(schema['default'])}`")
    if schema.get("description"):
        rules.insert(0, schema["description"])
    return _cell("; ".join(rules)) or "–"


def _group(path: str) -> str:
    for name, prefixes in GROUPS:
        for prefix in prefixes:
            # "/tasks/{task_id}/move" must not also cover "/tasks/{task_id}/move-to-board".
            if path == prefix or path.startswith(f"{prefix}/"):
                return name
    raise RuntimeError(f"{path} is not in any group; add it to GROUPS")


def _purpose(method: str, path: str, operation: dict[str, Any]) -> str:
    key = f"{method} {path}"
    text = operation.get("description") or PURPOSES.get(key)
    if not text:
        raise RuntimeError(f"{key} has no description; add a docstring or an entry in PURPOSES")
    return _cell(text)


def _access(method: str, signed_in: bool, path: str) -> str:
    if signed_in:
        return "Session cookie" if method == "GET" else "Session cookie, allowed `Origin` and CSRF token"
    if path == "/auth/logout":
        return "Allowed `Origin`. If there is a valid session, the CSRF token is also needed"
    return "None" if method == "GET" else "Allowed `Origin`"


def _body(operation: dict[str, Any], schemas: dict[str, Any]) -> str | None:
    body = operation.get("requestBody")
    if not body:
        return None
    media, content = next(iter(body["content"].items()))
    schema = content["schema"]
    if media == "multipart/form-data":
        fields = schemas[schema["$ref"].rsplit("/", 1)[-1]]["properties"]
        return f"`{media}` with " + ", ".join(f"`{name}` (the file)" for name in fields)
    return f"`{media}`, {_type(schema)}"


def _response(operation: dict[str, Any], path: str) -> tuple[str, str]:
    status = next(code for code in operation["responses"] if code.startswith("2"))
    if path.endswith("/download"):
        return status, "The file"
    content = operation["responses"][status].get("content")
    if not content:
        return status, "Empty"
    return status, _type(content["application/json"]["schema"])


def _endpoint(method: str, path: str, operation: dict[str, Any], route: APIRoute, schemas: dict[str, Any]) -> list[str]:
    signed_in = _uses_current_user(route)
    status, response = _response(operation, path)
    lines = [f"#### `{method} {API}{path}`", "", _purpose(method, path, operation), ""]
    lines.append(f"- **Access:** {_access(method, signed_in, path)}")
    for place, label in (("path", "Path parameters"), ("query", "Query parameters")):
        items = [item for item in operation.get("parameters", []) if item["in"] == place]
        if not items:
            continue
        lines.append(f"- **{label}:**")
        for item in items:
            schema = dict(item["schema"])
            if item.get("description"):
                schema["description"] = item["description"]
            note = "required" if item.get("required") else "optional"
            rules = _rules(schema)
            extra = "" if rules == "–" else f". {rules}"
            lines.append(f"  - `{item['name']}`: {_type(schema)}, {note}{extra}")
    body = _body(operation, schemas)
    if body:
        lines.append(f"- **Request body:** {body}")
    lines.append(f"- **Success:** `{status}`. {response}")
    errors = endpoint_errors(route, signed_in)
    if "422" in operation["responses"]:
        errors.add((422, "validation_failed"))
    by_status: dict[int, list[str]] = {}
    for code, name in sorted(errors):
        by_status.setdefault(code, []).append(f"`{name}`")
    if by_status:
        parts = "; ".join(f"`{code}` {', '.join(names)}" for code, names in by_status.items())
        lines.append(f"- **Errors:** {parts}")
    lines.append("")
    return lines


def _data_types(schemas: dict[str, Any]) -> list[str]:
    lines = [
        "### Data types",
        "",
        "In a response, every field listed is always present. *Required* is about requests: a field marked *no* can be left out.",
        "",
    ]
    hidden = {"HTTPValidationError", "ValidationError"}
    for name, schema in sorted(schemas.items()):
        if name in hidden or name.startswith("Body_"):
            continue
        lines += [f'<a id="type-{name.lower()}"></a>', "", f"#### {name}", ""]
        if schema.get("description"):
            lines += [_cell(schema["description"]), ""]
        if "properties" not in schema:
            lines += [f"One of: {_type(schema)}", ""]
            continue
        required = set(schema.get("required", []))
        lines += ["| Field | Type | Required | Rules |", "|---|---|---|---|"]
        for field, detail in schema["properties"].items():
            needed = "yes" if field in required else "no"
            lines.append(f"| `{field}` | {_cell(_type(detail))} | {needed} | {_rules(detail)} |")
        lines.append("")
    return lines


def _error_codes() -> list[str]:
    lines = [
        "### Error codes",
        "",
        "Parts of a message in `{braces}` vary. Their values are also sent in `params`.",
        "",
        "| Code | Message (`detail`) |",
        "|---|---|",
    ]
    lines += [f"| `{code}` | {_cell(message)} |" for code, message in sorted(ERROR_MESSAGES.items())]
    return [*lines, ""]


def build_openapi() -> str:
    return json.dumps(app.openapi(), indent=2, ensure_ascii=False) + "\n"


def build_reference() -> str:
    spec = app.openapi()
    schemas = spec["components"]["schemas"]
    routes = {
        (method, route.path): route
        for route in app.routes
        if isinstance(route, APIRoute)
        for method in route.methods
    }
    groups: dict[str, list[str]] = {name: [] for name, _ in GROUPS}
    count = 0
    for full_path, operations in spec["paths"].items():
        path = full_path.removeprefix(API)
        for method, operation in operations.items():
            route = routes[(method.upper(), full_path)]
            groups[_group(path)] += _endpoint(method.upper(), path, operation, route, schemas)
            count += 1
    unused = {key for key in PURPOSES if tuple(key.split(" ", 1)) not in {(m, p.removeprefix(API)) for m, p in routes}}
    if unused:
        raise RuntimeError(f"PURPOSES has endpoints that do not exist: {sorted(unused)}")
    lines = [START, "", f"## Endpoints ({count})", ""]
    for name, content in groups.items():
        lines += [f"### {name}", "", *content]
    lines += ["## Reference tables", "", *_data_types(schemas), *_error_codes(), END]
    return "\n".join(lines) + "\n"


def with_generated_part(current: str) -> str:
    """The reference with its generated part replaced. The text before it is written by hand."""
    if START not in current:
        raise RuntimeError(f"{REFERENCE_FILE.name} must contain this line: {START}")
    return current[: current.index(START)] + build_reference()


def outdated_files() -> list[str]:
    outdated = []
    if not OPENAPI_FILE.is_file() or OPENAPI_FILE.read_text(encoding="utf-8") != build_openapi():
        outdated.append(OPENAPI_FILE.name)
    current = REFERENCE_FILE.read_text(encoding="utf-8")
    if current != with_generated_part(current):
        outdated.append(REFERENCE_FILE.name)
    return outdated


def main() -> int:
    if "--check" in sys.argv[1:]:
        outdated = outdated_files()
        if outdated:
            print(f"Out of date: {', '.join(outdated)}. Run: python scripts/generate_api_docs.py")
            return 1
        print("The API documentation is up to date.")
        return 0
    updated = with_generated_part(REFERENCE_FILE.read_text(encoding="utf-8"))
    OPENAPI_FILE.write_text(build_openapi(), encoding="utf-8", newline="\n")
    REFERENCE_FILE.write_text(updated, encoding="utf-8", newline="\n")
    print(f"Updated {OPENAPI_FILE.name} and {REFERENCE_FILE.name}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
