# API reference

This document describes the Task Management HTTP API (FastAPI, version 2.0.0). The part below **Endpoints** is generated from the code, so do not edit it by hand. See [Changing the API](#changing-the-api).

## Contents

- [Overview](#overview)
- [Authentication](#authentication)
- [Requests and responses](#requests-and-responses)
- [Errors](#errors)
- [Lists, filters, sorting and dates](#lists-filters-sorting-and-dates)
- [Examples](#examples)
- [File uploads](#file-uploads)
- [Moving tasks and version conflicts](#moving-tasks-and-version-conflicts)
- [Interactive documentation and OpenAPI](#interactive-documentation-and-openapi)
- [Security notes](#security-notes)
- [Changing the API](#changing-the-api)
- [Live document editing](#live-document-editing)
- [Endpoints](#endpoints-136)
- [Reference tables: data types and error codes](#reference-tables)

## Overview

| | |
|---|---|
| Local address | `http://localhost:8000/api/v1` |
| Production address | `https://tasks.example.com/api/v1` (replace with your own domain) |
| Version | In the path: `/api/v1`. The app version in OpenAPI (`2.0.0`) is separate. |
| Data format | JSON (UTF-8), except file uploads and downloads |
| IDs | UUIDs |

You can open a board if you own it or are a member of it. If you cannot open something, the API returns `404`, the same as if it did not exist. Members can work with tasks and create categories. Changing a board, its statuses or its members is only for the owner, and others get `403 owner_only`. The exception is that a member can remove themselves.

## Authentication

The API uses a session cookie. It does not use API keys or bearer tokens.

1. `POST /auth/register` or `POST /auth/login` returns the user and a `csrf_token`, and sets two cookies.
2. Send the session cookie with every later request.
3. Requests that change data (`POST`, `PUT`, `PATCH`, `DELETE`) also need these headers:
   - `Origin`: an address listed in the backend's `CORS_ORIGINS`. Browsers add it automatically, but other clients must add it themselves. Sign-in and registration need it too.
   - `X-CSRF-Token`: this session's current CSRF token. Sign-in and registration do not need it.

### Cookies

| Cookie | JavaScript can read it | Purpose |
|---|---|---|
| `life_session` | No (`HttpOnly`) | Identifies the session. The database stores only a SHA-256 hash of it. |
| `life_csrf` | Yes | Lets the web app put the CSRF token in the header. |

Both cookies use `SameSite=Lax` and `Path=/`. They last 30 days (`SESSION_TTL_DAYS`), counted from sign-in; using the app does not extend this. They are `Secure` when `COOKIE_SECURE=true`, or when it is not set and `ENVIRONMENT=production`. Browsers do not save `Secure` cookies from an `http://` site (some make an exception for `localhost`).

`GET /auth/csrf` makes a new CSRF token, and the previous one stops working. If you get `403 csrf_failed`, request a new token and try once more.

**Signing out** deletes the session on the server, so its cookie no longer works. The response does not currently tell the browser to delete its cookies. See [Upgrade recommendations](UPGRADE_RECOMMENDATIONS.md#1-security).

## Requests and responses

- Send JSON with `Content-Type: application/json`. Send files as `multipart/form-data`.
- In most `PATCH` requests, a field you leave out stays the same. If a field can be `null`, sending `null` clears it.
- `204` responses have no content.

| Status | Meaning |
|---|---|
| `200` | Success |
| `201` | Created |
| `204` | Success, with no content |
| `400` | The request is not valid, for example a file type that is not allowed or a wrong current password |
| `401` | Not signed in, the session has ended, or the sign-in details are wrong |
| `403` | Wrong `Origin`, missing or wrong CSRF token, or only the owner can do this |
| `404` | Not found, or you cannot open it |
| `409` | Conflict, for example a name that is already used or an outdated task version |
| `413` | The file is too large |
| `422` | A value is missing, not valid, or breaks a rule |
| `500` | Unexpected server error |

## Errors

FastAPI errors have this format:

```json
{
  "detail": "File extension '.exe' is not allowed",
  "code": "extension_not_allowed",
  "params": { "extension": ".exe" }
}
```

- `detail`: the message in English. Use it for logs, but do not base program logic on it, because the wording can change.
- `code`: a stable code, listed under [Error codes](#error-codes). Use it to decide what to do and to translate the message. It and `params` are left out if the message has no code.
- `params`: the parts of the message that vary. All values are text.

When a value in the request is not valid, `detail` is a list with one entry for each problem:

```json
{
  "detail": [
    {
      "type": "string_too_short",
      "loc": ["body", "title"],
      "msg": "String should have at least 1 character",
      "input": "",
      "ctx": { "min_length": 1 }
    }
  ],
  "code": "validation_failed",
  "params": {}
}
```

If one of the app's own rules was the first problem, `code` is that rule's code, for example `title_required`. With `ENVIRONMENT=development`, `500` responses also have an `error` field with internal details. Never use that setting in production.

**NGINX errors are different.** If NGINX stops a request, for example with `413` (too large) or `502` (the API is not running), the response is an HTML page.

**Known gap:** the message "Weekdays must be unique values from 0 (Monday) to 6 (Sunday)" has no code of its own. Those errors use `validation_failed`.

## Lists, filters, sorting and dates

The API does not have pages. Some lists have a limit, and some say when there is more:

| Endpoint | Limit | Shows when there is more |
|---|---|---|
| `GET /boards/{board_id}/view` | `limit`, 1 to 500 (default 500) | `truncated` |
| `GET /calendar/tasks` | `limit`, 1 to 1,000 (default 500), and at most 62 days | `truncated` |
| `GET /dashboard/tasks` | 1,000 | `truncated` |
| `GET /search` | `limit`, 1 to 20 for each type (default 5) | `has_more` for each type |
| `GET /notifications` | The latest 50 | No |

Other lists return everything. Filters are query parameters, described with each endpoint. Clients cannot choose the order. Tasks on a board use the order people set by dragging them.

- **Date:** `YYYY-MM-DD`, for example `2026-11-29`. It has no time zone. Parameters such as `today` are the user's local date, so the client must send them.
- **Date and time:** ISO 8601. `remind_at` must include a time zone, for example `2026-11-30T09:00:00+00:00`.
- **Time zone:** an IANA name, such as `Europe/Berlin`.

## Examples

These examples use Bash and [jq](https://jqlang.org/). `Origin` must be listed in `CORS_ORIGINS`. Replace the values in capital letters with your own.

```bash
BASE=http://localhost:8000/api/v1
ORIGIN=http://localhost:3000

# Sign in. cookies.txt then gives access to the account: keep it private and delete it afterwards.
CSRF=$(curl -sS -c cookies.txt "$BASE/auth/login" \
  -H "Origin: $ORIGIN" -H "Content-Type: application/json" \
  -d '{"login_id": "YOUR_LOGIN_ID", "password": "YOUR_PASSWORD"}' | jq -r .csrf_token)

# Read: only the cookie is needed.
curl -sS -b cookies.txt "$BASE/boards" | jq '.[] | {id, name, role}'
curl -sS -b cookies.txt "$BASE/boards/BOARD_ID/view?start_date=2026-11-01&end_date=2026-11-30"
curl -sS -b cookies.txt "$BASE/calendar/tasks?start_date=2026-11-01&end_date=2026-11-30"
curl -sS -b cookies.txt --get "$BASE/search" --data-urlencode "q=quarterly report" -d type=task

# Change something: the cookie, Origin and CSRF token are all needed.
curl -sS -b cookies.txt "$BASE/tasks" \
  -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" -H "Content-Type: application/json" \
  -d '{
    "column_id": "COLUMN_ID",
    "category_id": "CATEGORY_ID",
    "title": "Prepare the report",
    "due_date": "2026-11-30",
    "priority": "high"
  }'

curl -sS -b cookies.txt -X PATCH "$BASE/tasks/TASK_ID" \
  -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" -H "Content-Type: application/json" \
  -d '{"title": "Prepare the final report"}'

# Sign out.
curl -sS -b cookies.txt -X POST "$BASE/auth/logout" -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF"
rm cookies.txt
```

Get the IDs from `GET /boards`, `GET /boards/{board_id}/columns` and `GET /boards/{board_id}/categories`. To avoid saving the password in your shell history, put the JSON in a private file and use `-d @login.json`.

## File uploads

Send one file in each request, as the form field `file`:

```bash
# Upload. curl sets the Content-Type header for the form, so do not add it.
curl -sS -b cookies.txt "$BASE/tasks/TASK_ID/attachments" \
  -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" \
  -F "file=@report.pdf;type=application/pdf"

# Download.
curl -sS -b cookies.txt -o report.pdf "$BASE/tasks/TASK_ID/attachments/ATTACHMENT_ID/download"

# Delete.
curl -sS -b cookies.txt -X DELETE "$BASE/tasks/TASK_ID/attachments/ATTACHMENT_ID" \
  -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF"
```

- **Size:** at most 10 MiB by default (10,485,760 bytes, set by `MAX_UPLOAD_BYTES`). Empty files are refused.
- **File name endings:** `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.pdf`, `.txt`, `.md`, `.doc`, `.docx`, `.xls`, `.xlsx`, `.csv`, `.zip`
- **Content types:** PNG, JPEG, GIF, WebP, PDF, plain text, Markdown, CSV, Word (old and new), Excel (old and new), ZIP, and `application/octet-stream`.

Both the file name ending and the content type must be allowed, but the API does not check what is inside the file. PNG, JPEG, GIF and WebP content types get `attachment_kind: "image"`, and all others get `"file"`. The API makes `download_url` from its `PUBLIC_BASE_URL` setting. Downloads need the session cookie, and the user must be able to open the task.

## Moving tasks and version conflicts

Each task has a `version`. To move a task within its status or to another status on the same board, send the version you last received:

```bash
curl -sS -b cookies.txt -X PATCH "$BASE/tasks/TASK_ID/move" \
  -H "Origin: $ORIGIN" -H "X-CSRF-Token: $CSRF" -H "Content-Type: application/json" \
  -d '{
    "target_column_id": "COLUMN_ID",
    "expected_version": 4,
    "after_task_id": "OTHER_TASK_ID"
  }'
```

The new place is chosen by the first of these that is set:

1. `after_task_id`: directly after that task
2. `before_task_id`: directly before that task
3. `target_position`: that place, counting from 0. A number past the end means the end.
4. None of them: the end of the status

The task in `after_task_id` or `before_task_id` must already be in the target status, or the API returns `422 anchor_not_in_list`.

The API makes each move in one database transaction. It locks the task, checks its version, then locks the tasks in both statuses before changing their order. A completed move increases `version`. If the task is already in the requested place, nothing changes and the version stays the same.

If the task has changed since you loaded it, you get:

```json
{
  "detail": "Task version is stale; refresh and try again",
  "code": "task_version_stale",
  "params": {}
}
```

Load the board again, show its current order and let the user decide whether to try again. **Do not simply send the same move with the new version number**, because that could undo someone else's change.

`POST /tasks/{task_id}/move-to-board` moves a task to another board. Its `expected_version` is optional: include it to get the same check. `PATCH /tasks/{task_id}` does not check a version, so the last change to a field is kept.

## Interactive documentation and OpenAPI

The backend provides these addresses. They are outside `/api`, so the supplied NGINX configuration does not make them public:

| Address on the server | Content |
|---|---|
| [http://localhost:8000/docs](http://localhost:8000/docs) | Swagger UI |
| [http://localhost:8000/redoc](http://localhost:8000/redoc) | ReDoc |
| [http://localhost:8000/openapi.json](http://localhost:8000/openapi.json) | OpenAPI 3.1 schema |

Swagger UI and ReDoc load their scripts from the internet. To open them on a production server, use an SSH tunnel: `ssh -L 8000:127.0.0.1:8000 user@server`. Requests that change data will not work from Swagger UI, because it does not send the CSRF token, and its address is not normally in `CORS_ORIGINS`.

[openapi.json](openapi.json) is a copy of the schema kept in version control. OpenAPI does not describe the session cookie, `Origin`, the CSRF token or most errors, but this document does.

## Security notes

- **Register the first account before making a new server public.** The first person to register takes over the built-in starter account and any boards it has.
- **Registration is open** to anyone who can reach the API, and there is no limit on sign-in attempts. If the server is on the internet, limit both at NGINX or restrict who can reach it.
- Use HTTPS, `ENVIRONMENT=production` and `COOKIE_SECURE=true`. Put only your own web addresses in `CORS_ORIGINS`.
- Do not use NGINX to serve the upload folder directly. The API checks who may open each file.
- Uploaded files are not scanned for viruses.
- Passwords must have at least 8 characters and are stored as Argon2 hashes. Changing the password signs out all other sessions.

## Live document editing

Pages are edited over a WebSocket, so that several people can write at the same time. The content is a [Yjs](https://docs.yjs.dev) document in the layout that `y-prosemirror` uses: an XML fragment called `content`, and shared texts called `title` and `subtitle`. Synced blocks work the same way, with their own page id.

`GET /api/v1/live/doc-pages/{page_id}?format=3` starts a connection. It needs the session cookie and an `Origin` from `CORS_ORIGINS`. `format` is the editor's version of the content format. It must be the same as the server's, because Yjs deletes blocks that an editor does not know.

Messages are binary. The first byte is the type, and numbers are big-endian.

| From | Type | Rest of the message |
|---|---|---|
| Client | `0` hello | The client's Yjs state vector. Send this first. |
| Client | `1` edit | A 4-byte number that is higher for each edit on this connection, then a Yjs update. After the sync, also send everything the server is missing as an edit. |
| Client | `2` presence | JSON: the cursor as `{"anchor", "head"}` (Yjs relative positions), or `null` |
| Server | `0` sync | A 4-byte length, the server's state vector of that length, then a Yjs update with what the client is missing |
| Server | `1` edit | A Yjs update from someone else |
| Server | `2` presence | JSON: `{"you", "people": [{"id", "user_id", "name", "can_edit", "cursor"}]}`. The names come from the accounts, not from the clients. |
| Server | `3` status | JSON: `{"type": "access", "role", "can_edit"}`, `{"type": "saved", "edit"}` or `{"type": "save_failed"}` |

**An edit is only safe after `saved`.** It means that every edit up to that number is in the database. Keep edits until then, and send them again after reconnecting: sending an edit twice has no effect. Edits are ignored while `can_edit` is false.

Access is checked again every 2 seconds, and before an edit if the last check was more than a second ago. Anything that is not allowed in a page, such as images from other sites, is left out when the page is saved.

| Close code | Meaning |
|---|---|
| `1012` | The server is restarting. Connect again. |
| `4400` | The message could not be read |
| `4401` | Signed out |
| `4403` | The `Origin` is not allowed |
| `4404` | The page does not exist, or you can no longer open it |
| `4413` | The page is too large |
| `4426` | `format` is not the server's version. Reload the app. |
| `4429` | The client is too slow to keep up. Connect again. |

## Changing the API

`/api/v1` is used by the web app and possibly by others, so keep it compatible:

- **Safe changes:** a new endpoint, an optional request field, a response field or an error code. Clients should ignore fields they do not know.
- **Breaking changes:** removing or renaming something, changing a type or the meaning of something, making a field required, or changing a `code`. Add these under a new version such as `/api/v2`, and keep `/api/v1` while clients move to it.
- Register every new error message in `backend/app/core/error_codes.py`, and add its translations to the frontend (`serverErrors` in `frontend/src/i18n`).
- Update the TypeScript types in the frontend when you change a request or response.

After any change, update this document and [openapi.json](openapi.json):

```bash
cd backend
python scripts/generate_api_docs.py          # update both files
python scripts/generate_api_docs.py --check  # check only; exits with 1 if out of date
```

Use the package versions in `requirements.txt`, because other versions can produce a different schema. A backend test (`app/tests/test_api_docs.py`) fails if the files are out of date. A new endpoint needs a docstring or an entry in `PURPOSES` in the script.

In the generated part, **Errors** lists every error that the endpoint's code can reach, so some need unusual conditions. A `500` can also happen anywhere if something unexpected goes wrong.

<!-- GENERATED: do not edit below. Run backend/scripts/generate_api_docs.py -->

## Endpoints (136)

### Health

#### `GET /api/v1/health`

Check that the API process is running. It does not check the database.

- **Access:** None
- **Success:** `200`. object of string

### Authentication and account

#### `POST /api/v1/auth/register`

Create an account and sign in. The first account takes over the built-in starter account and its boards.

- **Access:** Allowed `Origin`
- **Request body:** `application/json`, [RegisterRequest](#type-registerrequest)
- **Success:** `201`. [AuthResponse](#type-authresponse)
- **Errors:** `403` `invalid_origin`; `409` `login_id_taken`; `422` `validation_failed`

#### `POST /api/v1/auth/login`

Sign in with a login ID and password.

- **Access:** Allowed `Origin`
- **Request body:** `application/json`, [LoginRequest](#type-loginrequest)
- **Success:** `200`. [AuthResponse](#type-authresponse)
- **Errors:** `401` `invalid_login`; `403` `invalid_origin`; `422` `validation_failed`

#### `POST /api/v1/auth/logout`

End the current session, if there is one.

- **Access:** Allowed `Origin`. If there is a valid session, the CSRF token is also needed
- **Success:** `204`. Empty
- **Errors:** `403` `csrf_failed`, `invalid_origin`

#### `GET /api/v1/auth/me`

Get the signed-in user.

- **Access:** Session cookie
- **Success:** `200`. [UserRead](#type-userread)
- **Errors:** `401` `not_authenticated`

#### `PATCH /api/v1/auth/me`

Change your name or login ID. Changing the login ID needs `current_password`.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [ProfileUpdateRequest](#type-profileupdaterequest)
- **Success:** `200`. [UserRead](#type-userread)
- **Errors:** `400` `current_password_required`, `current_password_wrong`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `409` `login_id_taken`; `422` `validation_failed`

#### `POST /api/v1/auth/password`

Change your password and sign out all your other sessions.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [PasswordChangeRequest](#type-passwordchangerequest)
- **Success:** `204`. Empty
- **Errors:** `400` `current_password_wrong`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `422` `validation_failed`

#### `GET /api/v1/auth/csrf`

Get a new CSRF token for this session. The previous one stops working.

- **Access:** Session cookie
- **Success:** `200`. [CsrfResponse](#type-csrfresponse)
- **Errors:** `401` `not_authenticated`

### Board folders

#### `GET /api/v1/board-folders`

List your board folders.

- **Access:** Session cookie
- **Success:** `200`. list of [BoardFolderRead](#type-boardfolderread)
- **Errors:** `401` `not_authenticated`

#### `POST /api/v1/board-folders`

Create a board folder.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [BoardFolderWrite](#type-boardfolderwrite)
- **Success:** `201`. [BoardFolderRead](#type-boardfolderread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `409` `folder_name_taken`; `422` `validation_failed`

#### `PATCH /api/v1/board-folders/{folder_id}`

Rename a board folder.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `folder_id`: UUID, required
- **Request body:** `application/json`, [BoardFolderWrite](#type-boardfolderwrite)
- **Success:** `200`. [BoardFolderRead](#type-boardfolderread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `folder_not_found`; `409` `folder_name_taken`; `422` `validation_failed`

#### `DELETE /api/v1/board-folders/{folder_id}`

Delete a folder. Its boards are kept, outside any folder.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `folder_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `folder_not_found`; `422` `validation_failed`

### Columns (statuses)

#### `GET /api/v1/boards/{board_id}/columns`

List a board's statuses.

- **Access:** Session cookie
- **Path parameters:**
  - `board_id`: UUID, required
- **Query parameters:**
  - `include_archived`: boolean, optional. default `true`
- **Success:** `200`. list of [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `validation_failed`

#### `POST /api/v1/boards/{board_id}/columns`

Add a status to a board. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Request body:** `application/json`, [ColumnCreate](#type-columncreate)
- **Success:** `201`. [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/columns/{column_id}`

Change a status. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `column_id`: UUID, required
- **Request body:** `application/json`, [ColumnUpdate](#type-columnupdate)
- **Success:** `200`. [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `column_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/columns/{column_id}`

Delete a status. Tasks in an active status move to `move_to_column_id` first.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `column_id`: UUID, required
- **Query parameters:**
  - `move_to_column_id`: UUID or null, optional
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `column_not_found`; `409` `status_has_tasks`; `422` `choose_active_status`, `last_active_status`, `move_same_status`, `status_with_tasks_not_deletable`, `validation_failed`

#### `PATCH /api/v1/columns/{column_id}/reorder`

Move an active status to another place. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `column_id`: UUID, required
- **Request body:** `application/json`, [ColumnReorder](#type-columnreorder)
- **Success:** `200`. [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `column_not_found`, `status_not_found`; `422` `archived_statuses_not_reorderable`, `validation_failed`

#### `POST /api/v1/columns/{column_id}/archive`

Archive a status. If it has tasks, `move_to_column_id` says where to move them. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `column_id`: UUID, required
- **Request body:** `application/json`, [ColumnArchive](#type-columnarchive)
- **Success:** `200`. [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `column_not_found`; `409` `status_has_tasks`; `422` `choose_active_status`, `last_active_status`, `move_same_status`, `validation_failed`

#### `POST /api/v1/columns/{column_id}/restore`

Restore an archived status. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `column_id`: UUID, required
- **Success:** `200`. [ColumnRead](#type-columnread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `column_not_found`; `422` `validation_failed`

### Categories

#### `GET /api/v1/boards/{board_id}/categories`

List a board's categories.

- **Access:** Session cookie
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `200`. list of [CategoryRead](#type-categoryread)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `validation_failed`

#### `POST /api/v1/boards/{board_id}/categories`

Create a category on a board.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Request body:** `application/json`, [CategoryCreate](#type-categorycreate)
- **Success:** `201`. [CategoryRead](#type-categoryread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`; `409` `category_name_exists`; `422` `validation_failed`

### Boards and members

#### `GET /api/v1/boards`

List the boards you own or are a member of.

- **Access:** Session cookie
- **Query parameters:**
  - `include_archived`: boolean, optional. default `true`
- **Success:** `200`. list of [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `POST /api/v1/boards`

Create a board. Without `statuses`, it gets the default ones.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [BoardCreate](#type-boardcreate)
- **Success:** `201`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `folder_not_found`; `409` `board_name_exists`; `422` `validation_failed`

#### `GET /api/v1/boards/{board_id}`

Get a board and its task counts.

- **Access:** Session cookie
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `200`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/boards/{board_id}`

Change a board's name, colour, icon, time zone or folder. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Request body:** `application/json`, [BoardUpdate](#type-boardupdate)
- **Success:** `200`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`, `folder_not_found`; `409` `board_name_exists`, `board_name_taken`; `422` `validation_failed`

#### `DELETE /api/v1/boards/{board_id}`

Permanently delete an archived board, with its tasks and files. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`; `422` `active_board_not_deletable`, `validation_failed`; `500` `board_files_not_deleted`

#### `PATCH /api/v1/boards/{board_id}/reorder`

Move an active board to another place in your list. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Request body:** `application/json`, [BoardReorder](#type-boardreorder)
- **Success:** `200`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`; `422` `archived_boards_not_reorderable`, `validation_failed`

#### `POST /api/v1/boards/{board_id}/archive`

Archive a board and keep its data. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `200`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`; `422` `last_active_board`, `validation_failed`

#### `POST /api/v1/boards/{board_id}/restore`

Restore an archived board. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `200`. [BoardRead](#type-boardread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`; `422` `validation_failed`

#### `GET /api/v1/boards/{board_id}/view`

Get a board's active statuses and the tasks in a date range.

- **Access:** Session cookie
- **Path parameters:**
  - `board_id`: UUID, required
- **Query parameters:**
  - `date`: date or null, optional. Legacy single day (YYYY-MM-DD)
  - `start_date`: date or null, optional
  - `end_date`: date or null, optional
  - `date_field`: `"due_date"` or `"created_at"`, optional. default `"due_date"`
  - `unbounded`: boolean, optional. default `false`
  - `limit`: integer, optional. at least 1; at most 500; default `500`
- **Success:** `200`. [BoardView](#type-boardview)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `date_range_required`, `date_range_too_long`, `end_before_start`, `invalid_date_field`, `validation_failed`

#### `GET /api/v1/boards/{board_id}/members`

List a board's owner and members.

- **Access:** Session cookie
- **Path parameters:**
  - `board_id`: UUID, required
- **Success:** `200`. [BoardMembersRead](#type-boardmembersread)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `validation_failed`

#### `POST /api/v1/boards/{board_id}/members`

Add an existing user to a board by login ID. Owner only.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
- **Request body:** `application/json`, [BoardInvite](#type-boardinvite)
- **Success:** `201`. [BoardInviteResult](#type-boardinviteresult)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`, `login_id_not_found`; `409` `already_member`; `422` `already_own_board`, `validation_failed`

#### `DELETE /api/v1/boards/{board_id}/members/{member_user_id}`

Owner removes a member, or a member leaves the board (their own id).

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `board_id`: UUID, required
  - `member_user_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`, `owner_only`; `404` `board_not_found`, `member_not_found`; `422` `validation_failed`

### Task ordering and movement

#### `PATCH /api/v1/tasks/{task_id}/move`

Move a task within its status or to another status on the same board. See [Moving tasks and version conflicts](#moving-tasks-and-version-conflicts).

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `application/json`, [TaskMove](#type-taskmove)
- **Success:** `200`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `column_not_found`, `task_not_found`; `409` `task_version_stale`; `422` `anchor_not_in_list`, `move_into_archived_status`, `move_to_other_board_status`, `validation_failed`

#### `POST /api/v1/tasks/{task_id}/move-to-board`

Move the task to another board; assignees stay only if they are on that board too.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `application/json`, [TaskMoveToBoard](#type-taskmovetoboard)
- **Success:** `200`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`, `task_not_found`; `409` `task_version_stale`; `422` `choose_target_status`, `move_parent_instead`, `move_to_archived_board`, `target_board_no_statuses`, `task_already_on_board`, `validation_failed`

### Subtasks

#### `POST /api/v1/tasks/{task_id}/subtasks`

Add a sub-task. Sub-tasks cannot have their own sub-tasks.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `application/json`, [SubtaskCreate](#type-subtaskcreate)
- **Success:** `201`. [SubtaskRead](#type-subtaskread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `task_not_found`; `422` `subtask_no_nesting`, `validation_failed`

#### `PATCH /api/v1/tasks/{task_id}/subtasks/reorder`

Move a sub-task before or after another one.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `application/json`, [SubtaskReorder](#type-subtaskreorder)
- **Success:** `200`. list of [SubtaskRead](#type-subtaskread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `subtask_not_found`, `task_not_found`; `422` `anchor_not_in_list`, `validation_failed`

#### `PATCH /api/v1/tasks/{task_id}/subtasks/{subtask_id}`

Rename a sub-task, or mark it as done or not done.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
  - `subtask_id`: UUID, required
- **Request body:** `application/json`, [SubtaskUpdate](#type-subtaskupdate)
- **Success:** `200`. [SubtaskRead](#type-subtaskread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `column_not_found`, `subtask_not_found`, `task_not_found`; `409` `task_version_stale`; `422` `anchor_not_in_list`, `move_into_archived_status`, `move_to_other_board_status`, `validation_failed`

#### `DELETE /api/v1/tasks/{task_id}/subtasks/{subtask_id}`

Delete a sub-task.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
  - `subtask_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `subtask_not_found`, `task_not_found`; `422` `validation_failed`

### Attachments

#### `POST /api/v1/tasks/{task_id}/attachments`

Upload one file to a task. See [File uploads](#file-uploads).

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `multipart/form-data` with `file` (the file)
- **Success:** `201`. [TaskAttachmentRead](#type-taskattachmentread)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `task_not_found`; `413` `file_too_large`; `422` `validation_failed`

#### `GET /api/v1/tasks/{task_id}/attachments/{attachment_id}/download`

Download an attached file. You must be able to open its task.

- **Access:** Session cookie
- **Path parameters:**
  - `task_id`: UUID, required
  - `attachment_id`: UUID, required
- **Success:** `200`. The file
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `404` `attachment_not_found`, `file_not_found`, `task_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/tasks/{task_id}/attachments/{attachment_id}`

Delete an attached file.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
  - `attachment_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `attachment_not_found`, `task_not_found`; `422` `validation_failed`

### Tasks

#### `GET /api/v1/tasks/{task_id}/doc-pages`

List the pages that reference or are linked to a task, in active documents you can open.

- **Access:** Session cookie
- **Path parameters:**
  - `task_id`: UUID, required
- **Success:** `200`. list of [TaskDocPage](#type-taskdocpage)
- **Errors:** `401` `not_authenticated`; `404` `task_not_found`; `422` `validation_failed`

#### `POST /api/v1/tasks`

Create a task. It goes to the top of its status.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [TaskCreate](#type-taskcreate)
- **Success:** `201`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `category_not_found`, `column_not_found`, `task_not_found`; `422` `assignee_not_on_board`, `category_other_board`, `http_urls_only`, `invalid_url`, `place_in_archived_status`, `unsafe_url`, `url_required`, `validation_failed`

#### `GET /api/v1/tasks/{task_id}`

Get a task with all its details.

- **Access:** Session cookie
- **Path parameters:**
  - `task_id`: UUID, required
- **Success:** `200`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `401` `not_authenticated`; `404` `task_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/tasks/{task_id}`

Change a task. Fields you leave out stay the same.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Request body:** `application/json`, [TaskUpdate](#type-taskupdate)
- **Success:** `200`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `category_not_found`, `column_not_found`, `task_not_found`; `422` `assignee_not_on_board`, `category_id_null`, `category_other_board`, `http_urls_only`, `invalid_url`, `place_in_archived_status`, `start_after_due`, `unsafe_url`, `url_required`, `validation_failed`

#### `DELETE /api/v1/tasks/{task_id}`

Delete a task.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `task_not_found`; `422` `validation_failed`

#### `GET /api/v1/tasks/{task_id}/history`

Who changed what on the task and when, newest first.

- **Access:** Session cookie
- **Path parameters:**
  - `task_id`: UUID, required
- **Success:** `200`. list of [TaskHistoryRead](#type-taskhistoryread)
- **Errors:** `401` `not_authenticated`; `404` `task_not_found`; `422` `validation_failed`

#### `POST /api/v1/tasks/{task_id}/duplicate`

Copy the task (content, links, sub-tasks, files) right below the original, unassigned.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `task_id`: UUID, required
- **Success:** `201`. [TaskDetailRead](#type-taskdetailread)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `file_not_found`, `task_not_found`; `413` `file_too_large`; `422` `validation_failed`

### Search

#### `GET /api/v1/search`

Tasks, boards, notes and plans you can open whose names or text contain `q`.

- **Access:** Session cookie
- **Query parameters:**
  - `q`: string, optional. Text to look for (case-insensitive); at most 200 characters; default `""`
  - `type`: `"task"` or `"board"` or `"note"` or `"plan"` or null, optional. Only this kind of result
  - `limit`: integer, optional. Most results per type; at least 1; at most 20; default `5`
- **Success:** `200`. [SearchResponse](#type-searchresponse)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

### Calendar

#### `GET /api/v1/calendar/tasks`

Tasks due in the visible calendar range, across every active board you can access.

- **Access:** Session cookie
- **Query parameters:**
  - `start_date`: date, required. First visible day, YYYY-MM-DD (inclusive)
  - `end_date`: date, required. Last visible day, YYYY-MM-DD (inclusive)
  - `board_id`: UUID or null, optional
  - `limit`: integer, optional. at least 1; at most 1000; default `500`
- **Success:** `200`. [CalendarTaskList](#type-calendartasklist)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `date_range_too_long`, `end_before_start`, `validation_failed`

### Schedule

#### `GET /api/v1/schedule`

List the schedule entries for a week.

- **Access:** Session cookie
- **Query parameters:**
  - `week_start`: date, required. Monday of the visible week
  - `today`: date, required. Local calendar date YYYY-MM-DD
- **Success:** `200`. [ScheduleWeekRead](#type-scheduleweekread)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`, `week_start_monday`

#### `POST /api/v1/schedule`

Create a schedule entry.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [ScheduleEntryCreate](#type-scheduleentrycreate)
- **Success:** `201`. [ScheduleEntryRead](#type-scheduleentryread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `422` `validation_failed`

#### `GET /api/v1/schedule/{entry_id}`

Get a schedule entry.

- **Access:** Session cookie
- **Path parameters:**
  - `entry_id`: UUID, required
- **Success:** `200`. [ScheduleEntryRead](#type-scheduleentryread)
- **Errors:** `401` `not_authenticated`; `404` `schedule_entry_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/schedule/{entry_id}`

Change a schedule entry.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `entry_id`: UUID, required
- **Request body:** `application/json`, [ScheduleEntryUpdate](#type-scheduleentryupdate)
- **Success:** `200`. [ScheduleEntryRead](#type-scheduleentryread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `schedule_entry_not_found`; `422` `end_time_after_start`, `validation_failed`, `week_start_required`

#### `DELETE /api/v1/schedule/{entry_id}`

Delete a schedule entry.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `entry_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `schedule_entry_not_found`; `422` `validation_failed`

#### `PUT /api/v1/schedule/{entry_id}/occurrences/{occurrence_date}`

Set the state of a schedule entry on one date.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `entry_id`: UUID, required
  - `occurrence_date`: date, required
- **Request body:** `application/json`, [ScheduleOccurrenceUpdate](#type-scheduleoccurrenceupdate)
- **Success:** `200`. [ScheduleOccurrenceRead](#type-scheduleoccurrenceread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `schedule_entry_not_found`; `422` `not_on_this_date`, `validation_failed`

### Plans

#### `GET /api/v1/plans`

List your plans and their progress.

- **Access:** Session cookie
- **Success:** `200`. list of [PlanRead](#type-planread)
- **Errors:** `401` `not_authenticated`

#### `POST /api/v1/plans`

Create a plan.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [PlanCreate](#type-plancreate)
- **Success:** `201`. [PlanDetail](#type-plandetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_not_found`; `422` `validation_failed`

#### `GET /api/v1/plans/overview`

Progress across all plans: totals, per-plan state, today's items and a daily timeline.

- **Access:** Session cookie
- **Query parameters:**
  - `today`: date, required. Local calendar date YYYY-MM-DD
- **Success:** `200`. [PlanOverview](#type-planoverview)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `GET /api/v1/plans/{plan_id}`

Get a plan with its days and items.

- **Access:** Session cookie
- **Path parameters:**
  - `plan_id`: UUID, required
- **Success:** `200`. [PlanDetail](#type-plandetail)
- **Errors:** `401` `not_authenticated`; `404` `plan_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/plans/{plan_id}`

Change a plan's name or description.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `plan_id`: UUID, required
- **Request body:** `application/json`, [PlanUpdate](#type-planupdate)
- **Success:** `200`. [PlanDetail](#type-plandetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/plans/{plan_id}`

Delete a plan with its days and items.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `plan_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_not_found`; `422` `validation_failed`

#### `POST /api/v1/plans/{plan_id}/days`

Add a day to a plan. A plan can have each date only once.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `plan_id`: UUID, required
- **Request body:** `application/json`, [PlanDayCreate](#type-plandaycreate)
- **Success:** `201`. [PlanDayRead](#type-plandayread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_day_not_found`, `plan_not_found`; `409` `plan_day_taken`; `422` `validation_failed`

#### `PATCH /api/v1/plan-days/{day_id}`

Change a plan day.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `day_id`: UUID, required
- **Request body:** `application/json`, [PlanDayUpdate](#type-plandayupdate)
- **Success:** `200`. [PlanDayRead](#type-plandayread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_day_not_found`; `409` `plan_day_taken`; `422` `validation_failed`

#### `DELETE /api/v1/plan-days/{day_id}`

Delete a plan day and its items.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `day_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_day_not_found`; `422` `validation_failed`

#### `POST /api/v1/plan-days/{day_id}/items`

Add an item to a plan day.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `day_id`: UUID, required
- **Request body:** `application/json`, [PlanItemCreate](#type-planitemcreate)
- **Success:** `201`. [PlanItemRead](#type-planitemread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_day_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/plan-items/{item_id}`

Change a plan item, or mark it as done or not done.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `item_id`: UUID, required
- **Request body:** `application/json`, [PlanItemUpdate](#type-planitemupdate)
- **Success:** `200`. [PlanItemRead](#type-planitemread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_item_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/plan-items/{item_id}`

Delete a plan item.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `item_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `plan_item_not_found`; `422` `validation_failed`

### Docs

#### `GET /api/v1/docs`

List the documents you can open. Templates are only in `templates` and `archived`. `query` searches document titles, page titles and page text. `board_id` only lists the documents on that board, which you must be able to open. Without it, documents on archived boards are left out.

- **Access:** Session cookie
- **Query parameters:**
  - `show`: `"active"` or `"favorites"` or `"wikis"` or `"templates"` or `"archived"`, optional. default `"active"`
  - `query`: string or null, optional. at most 100 characters
  - `board_id`: UUID or null, optional
- **Success:** `200`. list of [DocRead](#type-docread)
- **Errors:** `401` `not_authenticated`; `404` `board_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs`

Create a document with one empty page on a board you own or are a member of.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [DocCreate](#type-doccreate)
- **Success:** `201`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`, `doc_not_found`; `409` `doc_already_created`; `422` `doc_board_archived`, `validation_failed`

#### `GET /api/v1/docs/{doc_id}`

Get a document and its page tree, without the content of the pages.

- **Access:** Session cookie
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/docs/{doc_id}`

Rename a document. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocUpdate](#type-docupdate)
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`; `409` `doc_archived`, `doc_protected`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/duplicate`

Copy a document's pages and images. Sharing, comments, history and favorites are not copied.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocDuplicate](#type-docduplicate)
- **Success:** `201`. [DocDetail](#type-docdetail)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`, `doc_not_found`, `file_not_found`; `413` `file_too_large`; `422` `doc_board_archived`, `validation_failed`

#### `PATCH /api/v1/docs/{doc_id}/settings`

Make a document a wiki, or protect it. Nobody can edit a protected document, but people can still comment. Only people who manage the document can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocSettings](#type-docsettings)
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/typography`

Give every page that is not protected the same font and text size. Page widths do not change. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocTypography](#type-doctypography)
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`; `409` `doc_archived`, `doc_protected`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/templates`

Save a copy of a document, or of one page and its subpages, as a template.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocTemplateCreate](#type-doctemplatecreate)
- **Success:** `201`. [DocDetail](#type-docdetail)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`, `doc_not_found`, `doc_page_not_found`, `file_not_found`; `413` `file_too_large`; `422` `doc_board_archived`, `validation_failed`

#### `POST /api/v1/doc-templates/{template_id}/docs`

Create a document from a template you can open.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `template_id`: UUID, required
- **Request body:** `application/json`, [DocFromTemplate](#type-docfromtemplate)
- **Success:** `201`. [DocDetail](#type-docdetail)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `board_not_found`, `doc_not_found`, `doc_template_not_found`, `file_not_found`; `409` `doc_already_created`; `413` `file_too_large`; `422` `doc_board_archived`, `validation_failed`

#### `POST /api/v1/docs/{doc_id}/pages/from-template`

Add copies of a template's pages to a document, and get the first one. Needs edit access to the document.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [PageFromTemplate](#type-pagefromtemplate)
- **Success:** `201`. [DocPageRead](#type-docpageread)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`, `doc_template_not_found`, `file_not_found`; `409` `doc_archived`, `doc_protected`; `413` `file_too_large`; `422` `validation_failed`

#### `GET /api/v1/docs/{doc_id}/export`

Download all of a document's pages as one file. Tasks, pages and synced blocks you cannot open are not included.

- **Access:** Session cookie
- **Path parameters:**
  - `doc_id`: UUID, required
- **Query parameters:**
  - `format`: `"html"` or `"markdown"`, required
- **Success:** `200`. any
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`; `422` `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}/export`

Download one page as a file. Tasks, pages and synced blocks you cannot open are not included.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
- **Query parameters:**
  - `format`: `"html"` or `"markdown"`, required
- **Success:** `200`. any
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`, `doc_page_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/archive`

Archive a document, which makes it read-only. Only people who manage it can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/restore`

Restore an archived document. Only people who manage it can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `PUT /api/v1/docs/{doc_id}/favorite`

Add a document to your favorites. Other people do not see this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/docs/{doc_id}/favorite`

Remove a document from your favorites.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `GET /api/v1/docs/{doc_id}/people`

List everyone who can open a document, and their roles.

- **Access:** Session cookie
- **Path parameters:**
  - `doc_id`: UUID, required
- **Success:** `200`. [DocPeople](#type-docpeople)
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/docs/{doc_id}/sharing`

Set what board members can do. Only people who manage the document can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocSharingUpdate](#type-docsharingupdate)
- **Success:** `200`. [DocPeople](#type-docpeople)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `PUT /api/v1/docs/{doc_id}/shares`

Give one person their own access, or change it. Only people who manage the document can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocShareInput](#type-docshareinput)
- **Success:** `200`. [DocPeople](#type-docpeople)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`, `login_id_not_found`; `409` `doc_share_manager`; `422` `validation_failed`

#### `DELETE /api/v1/docs/{doc_id}/shares/{person_id}`

Remove someone's own access. Board members get the board's access again. Only people who manage the document can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
  - `person_id`: UUID, required
- **Success:** `200`. [DocPeople](#type-docpeople)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/attachments`

Upload a PNG, JPEG, GIF or WebP image for use in a document's pages. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `multipart/form-data` with `file` (the file)
- **Success:** `201`. [DocAttachmentRead](#type-docattachmentread)
- **Errors:** `400` `content_type_not_allowed`, `doc_images_only`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`; `409` `doc_archived`, `doc_protected`; `413` `file_too_large`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/files`

Upload a file to attach to a document's pages. The same kinds of file as for tasks are allowed. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `multipart/form-data` with `file` (the file)
- **Success:** `201`. [DocAttachmentRead](#type-docattachmentread)
- **Errors:** `400` `content_type_not_allowed`, `empty_file`, `extension_not_allowed`, `invalid_storage_key`; `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`; `409` `doc_archived`, `doc_protected`; `413` `file_too_large`; `422` `validation_failed`

#### `GET /api/v1/doc-attachments/{attachment_id}/download`

Download an image or file. You must be able to open a document that uses it.

- **Access:** Session cookie
- **Path parameters:**
  - `attachment_id`: UUID, required
- **Success:** `200`. The file
- **Errors:** `400` `invalid_storage_key`; `401` `not_authenticated`; `404` `attachment_not_found`, `file_not_found`; `422` `validation_failed`

#### `POST /api/v1/docs/{doc_id}/pages`

Add an empty page or subpage after the others in the same place. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `doc_id`: UUID, required
- **Request body:** `application/json`, [DocPageCreate](#type-docpagecreate)
- **Success:** `201`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_protected`; `413` `doc_content_too_large`; `422` `doc_content_invalid`, `doc_image_not_uploaded`, `unsafe_url`, `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}`

Get a page and its content.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
- **Success:** `200`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`, `doc_page_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/doc-pages/{page_id}`

Save a page's title or content. Needs edit access. If the page has changed since `expected_version`, nothing is saved and the response is 409.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocPageUpdate](#type-docpageupdate)
- **Success:** `200`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_page_version_stale`, `doc_protected`, `doc_reload_app`; `413` `doc_content_too_large`; `422` `doc_content_invalid`, `doc_image_not_uploaded`, `unsafe_url`, `validation_failed`

#### `DELETE /api/v1/doc-pages/{page_id}`

Permanently delete a page with its comments and history. Its subpages take its place, or are deleted too with `children=delete`. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Query parameters:**
  - `children`: `"move"` or `"delete"`, optional. default `"move"`
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_last_page`, `doc_page_protected`, `doc_protected`; `422` `doc_not_a_page`, `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/move`

Move a page and its subpages to another place in the same document. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocPageMove](#type-docpagemove)
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `422` `doc_not_a_page`, `doc_page_cycle`, `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/move-to-doc`

Move a page and its subpages to the end of another document, and get that document. Page ids do not change. Needs edit access to both documents.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocPageMoveToDoc](#type-docpagemovetodoc)
- **Success:** `200`. [DocDetail](#type-docdetail)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_last_page`, `doc_page_protected`, `doc_protected`; `422` `doc_not_a_page`, `doc_page_already_here`, `validation_failed`

#### `PATCH /api/v1/doc-pages/{page_id}/settings`

Change a page's icon, cover, font, text size or width. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocPageSettings](#type-docpagesettings)
- **Success:** `200`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `422` `doc_cover_invalid`, `doc_not_a_page`, `validation_failed`

#### `PUT /api/v1/doc-pages/{page_id}/protection`

Protect one page, or stop protecting it. Its subpages are not affected. Only people who manage the document can do this.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocPageProtection](#type-docpageprotection)
- **Success:** `200`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_manage_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `422` `doc_not_a_page`, `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/synced-blocks`

Create the shared content of a synced block. Read and edit it like a page, using the id in the response. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [SyncedBlockCreate](#type-syncedblockcreate)
- **Success:** `201`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `413` `doc_content_too_large`; `422` `doc_content_invalid`, `doc_image_not_uploaded`, `doc_not_a_page`, `unsafe_url`, `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}/tasks`

List the tasks that a page references or is linked to. Tasks you cannot open are left out.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
- **Success:** `200`. list of [DocPageTaskRead](#type-docpagetaskread)
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`, `doc_page_not_found`; `422` `validation_failed`

#### `PUT /api/v1/doc-pages/{page_id}/tasks/{task_id}`

Link a task you can open to a page. Needs edit access to the page.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
  - `task_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`, `task_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `422` `doc_not_a_page`, `validation_failed`

#### `DELETE /api/v1/doc-pages/{page_id}/tasks/{task_id}`

Remove a link made by hand. References in the page's content are not changed. Needs edit access to the page.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
  - `task_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`, `task_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `422` `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/duplicate`

Copy a page and its subpages, right after the original. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Success:** `201`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `422` `doc_not_a_page`, `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}/revisions`

List a page's saved versions, newest first. Needs edit access.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
- **Success:** `200`. list of [DocRevisionSummary](#type-docrevisionsummary)
- **Errors:** `401` `not_authenticated`; `403` `doc_edit_access`; `404` `doc_not_found`, `doc_page_not_found`; `422` `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}/revisions/{revision_id}`

Get one saved version of a page and its content. Needs edit access.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
  - `revision_id`: UUID, required
- **Success:** `200`. [DocRevisionRead](#type-docrevisionread)
- **Errors:** `401` `not_authenticated`; `403` `doc_edit_access`; `404` `doc_not_found`, `doc_page_not_found`, `doc_revision_not_found`; `422` `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/revisions/{revision_id}/restore`

Restore a saved version as a new version. The one it replaces stays in the history. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
  - `revision_id`: UUID, required
- **Request body:** `application/json`, [DocRevisionRestore](#type-docrevisionrestore)
- **Success:** `200`. [DocPageRead](#type-docpageread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`, `doc_revision_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_page_version_stale`, `doc_protected`; `422` `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/conflict-copies`

Keep edits that conflict with the saved page in its history, without changing the page. Needs edit access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocConflictCopy](#type-docconflictcopy)
- **Success:** `201`. [DocRevisionRead](#type-docrevisionread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_edit_access`, `invalid_origin`; `404` `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`, `doc_page_protected`, `doc_protected`; `413` `doc_content_too_large`; `422` `doc_content_invalid`, `doc_image_not_uploaded`, `unsafe_url`, `validation_failed`

#### `GET /api/v1/doc-pages/{page_id}/comments`

List a page's comments and replies, oldest first.

- **Access:** Session cookie
- **Path parameters:**
  - `page_id`: UUID, required
- **Success:** `200`. list of [DocCommentRead](#type-doccommentread)
- **Errors:** `401` `not_authenticated`; `404` `doc_not_found`, `doc_page_not_found`; `422` `validation_failed`

#### `POST /api/v1/doc-pages/{page_id}/comments`

Comment on a page or reply to a thread. Mentioned people get a notification. Needs comment access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `page_id`: UUID, required
- **Request body:** `application/json`, [DocCommentCreate](#type-doccommentcreate)
- **Success:** `201`. [DocCommentRead](#type-doccommentread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_comment_access`, `invalid_origin`; `404` `doc_comment_not_found`, `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`; `422` `doc_assignee_no_access`, `doc_comment_not_assignable`, `doc_mention_no_access`, `validation_failed`

#### `PATCH /api/v1/doc-comments/{comment_id}`

Resolve, reopen or assign a thread, using the id of its first comment. Needs comment access.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `comment_id`: UUID, required
- **Request body:** `application/json`, [DocCommentUpdate](#type-doccommentupdate)
- **Success:** `200`. [DocCommentRead](#type-doccommentread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `doc_comment_access`, `invalid_origin`; `404` `doc_comment_not_found`, `doc_not_found`, `doc_page_not_found`; `409` `doc_archived`; `422` `doc_assignee_no_access`, `doc_comment_not_thread`, `validation_failed`

#### `GET /api/v1/task-references`

Get the current title and status of up to 100 tasks. Tasks you cannot open are left out.

- **Access:** Session cookie
- **Query parameters:**
  - `ids`: list of UUID, required. at least 1 items; at most 100 items
- **Success:** `200`. list of [TaskReference](#type-taskreference)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `GET /api/v1/page-references`

Get the current title and document of up to 100 pages. Pages you cannot open are left out.

- **Access:** Session cookie
- **Query parameters:**
  - `ids`: list of UUID, required. at least 1 items; at most 100 items
- **Success:** `200`. list of [PageReference](#type-pagereference)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `GET /api/v1/page-search`

Find up to 20 pages by page or document title. Without `query`, get the latest edited ones.

- **Access:** Session cookie
- **Query parameters:**
  - `query`: string, optional. at most 100 characters; default `""`
- **Success:** `200`. list of [PageReference](#type-pagereference)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

### Notes

#### `GET /api/v1/notes`

List your notes, with optional filters.

- **Access:** Session cookie
- **Query parameters:**
  - `query`: string or null, optional
  - `priority`: `"low"` or `"medium"` or `"high"` or null, optional
  - `pinned`: boolean or null, optional
- **Success:** `200`. list of [NoteRead](#type-noteread)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `POST /api/v1/notes`

Create a note.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [NoteCreate](#type-notecreate)
- **Success:** `201`. [NoteRead](#type-noteread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `422` `validation_failed`

#### `GET /api/v1/notes/{note_id}`

Get a note.

- **Access:** Session cookie
- **Path parameters:**
  - `note_id`: UUID, required
- **Success:** `200`. [NoteRead](#type-noteread)
- **Errors:** `401` `not_authenticated`; `404` `note_not_found`; `422` `validation_failed`

#### `PATCH /api/v1/notes/{note_id}`

Change a note.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `note_id`: UUID, required
- **Request body:** `application/json`, [NoteUpdate](#type-noteupdate)
- **Success:** `200`. [NoteRead](#type-noteread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `note_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/notes/{note_id}`

Delete a note.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `note_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `note_not_found`; `422` `validation_failed`

### Notifications

#### `GET /api/v1/notifications`

Generate any notifications that are now due, then return the latest ones.

- **Access:** Session cookie
- **Success:** `200`. [NotificationFeed](#type-notificationfeed)
- **Errors:** `401` `not_authenticated`

#### `DELETE /api/v1/notifications`

Dismiss all your notifications.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`

#### `GET /api/v1/notifications/preferences`

Get your notification settings.

- **Access:** Session cookie
- **Success:** `200`. [NotificationPreferencesRead](#type-notificationpreferencesread)
- **Errors:** `401` `not_authenticated`

#### `PATCH /api/v1/notifications/preferences`

Change your notification settings.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [NotificationPreferencesUpdate](#type-notificationpreferencesupdate)
- **Success:** `200`. [NotificationPreferencesRead](#type-notificationpreferencesread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `422` `setting_not_null`, `validation_failed`

#### `POST /api/v1/notifications/read-all`

Mark all your notifications as read.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`

#### `POST /api/v1/notifications/{notification_id}/read`

Mark a notification as read.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `notification_id`: UUID, required
- **Success:** `200`. [NotificationRead](#type-notificationread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `notification_not_found`; `422` `validation_failed`

#### `POST /api/v1/notifications/{notification_id}/snooze`

Remind me about this task again at `remind_at` and hide the notice until then.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `notification_id`: UUID, required
- **Request body:** `application/json`, [NotificationSnooze](#type-notificationsnooze)
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `notification_not_found`, `task_not_found`; `422` `not_about_task`, `pick_future_time`, `validation_failed`

#### `POST /api/v1/notifications/{notification_id}/complete-task`

Mark the notification's task as done (moves it to the board's completed status).

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `notification_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `column_not_found`, `notification_not_found`, `task_not_found`; `409` `task_version_stale`; `422` `anchor_not_in_list`, `move_into_archived_status`, `move_to_other_board_status`, `no_completed_status`, `not_about_task`, `validation_failed`

#### `DELETE /api/v1/notifications/{notification_id}`

Dismiss a notification.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `notification_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `notification_not_found`; `422` `validation_failed`

### Dashboard and today

#### `GET /api/v1/dashboard/summary`

Get the Home page summary for a day.

- **Access:** Session cookie
- **Query parameters:**
  - `today`: date, required. Local calendar date YYYY-MM-DD
- **Success:** `200`. [DashboardSummary](#type-dashboardsummary)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `GET /api/v1/dashboard/tasks`

Tasks across all boards you can access, for the task table on the Boards page.

- **Access:** Session cookie
- **Query parameters:**
  - `state`: `"open"` or `"done"` or `"all"`, optional. default `"open"`
  - `board_id`: UUID or null, optional
- **Success:** `200`. [DashboardTaskList](#type-dashboardtasklist)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

#### `GET /api/v1/today`

Get the tasks, schedule and pinned notes for a day.

- **Access:** Session cookie
- **Query parameters:**
  - `date`: date, required. Local calendar date YYYY-MM-DD
- **Success:** `200`. [TodayRead](#type-todayread)
- **Errors:** `401` `not_authenticated`; `422` `validation_failed`

### Inbox

#### `GET /api/v1/inbox`

List your inbox items, with unprocessed items first.

- **Access:** Session cookie
- **Success:** `200`. list of [InboxItemRead](#type-inboxitemread)
- **Errors:** `401` `not_authenticated`

#### `POST /api/v1/inbox`

Add an inbox item.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Request body:** `application/json`, [InboxItemCreate](#type-inboxitemcreate)
- **Success:** `201`. [InboxItemRead](#type-inboxitemread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `422` `validation_failed`

#### `PATCH /api/v1/inbox/{item_id}`

Change an inbox item, or mark it as processed or not processed.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `item_id`: UUID, required
- **Request body:** `application/json`, [InboxItemUpdate](#type-inboxitemupdate)
- **Success:** `200`. [InboxItemRead](#type-inboxitemread)
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `inbox_item_not_found`; `422` `validation_failed`

#### `DELETE /api/v1/inbox/{item_id}`

Delete an inbox item.

- **Access:** Session cookie, allowed `Origin` and CSRF token
- **Path parameters:**
  - `item_id`: UUID, required
- **Success:** `204`. Empty
- **Errors:** `401` `not_authenticated`; `403` `csrf_failed`, `invalid_origin`; `404` `inbox_item_not_found`; `422` `validation_failed`

## Reference tables

### Data types

In a response, every field listed is always present. *Required* is about requests: a field marked *no* can be left out.

<a id="type-authresponse"></a>

#### AuthResponse

| Field | Type | Required | Rules |
|---|---|---|---|
| `user` | [UserRead](#type-userread) | yes | – |
| `csrf_token` | string | yes | – |

<a id="type-boardcolumnread"></a>

#### BoardColumnRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | no | default `"slate"` |
| `icon_name` | string or null | no | – |
| `position` | integer | yes | – |
| `is_done` | boolean | yes | – |
| `archived_at` | date-time or null | no | – |
| `tasks` | list of [TaskSummaryRead](#type-tasksummaryread) | yes | – |

<a id="type-boardcreate"></a>

#### BoardCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 100 characters |
| `color` | string | no | default `"teal"` |
| `icon_name` | string or null | no | default `"home"` |
| `timezone` | string | no | default `"UTC"` |
| `folder_id` | UUID or null | no | – |
| `statuses` | list of [BoardStatusSeed](#type-boardstatusseed) or null | no | at most 20 items |

<a id="type-boardfolderread"></a>

#### BoardFolderRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `position` | integer | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-boardfolderwrite"></a>

#### BoardFolderWrite

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 80 characters |

<a id="type-boardinvite"></a>

#### BoardInvite

| Field | Type | Required | Rules |
|---|---|---|---|
| `login_id` | string | yes | – |

<a id="type-boardinviteresult"></a>

#### BoardInviteResult

| Field | Type | Required | Rules |
|---|---|---|---|
| `status` | `"added"` | yes | – |
| `members` | [BoardMembersRead](#type-boardmembersread) | yes | – |

<a id="type-boardmembersread"></a>

#### BoardMembersRead

Owner first, then members by name.

| Field | Type | Required | Rules |
|---|---|---|---|
| `people` | list of [BoardPerson](#type-boardperson) | yes | – |
| `can_manage` | boolean | yes | – |

<a id="type-boardperson"></a>

#### BoardPerson

Someone who can work on a board; used for member lists and task assignees.

| Field | Type | Required | Rules |
|---|---|---|---|
| `user_id` | UUID | yes | – |
| `display_name` | string | yes | – |
| `login_id` | string | yes | – |
| `role` | `"owner"` or `"member"` | yes | – |

<a id="type-boardread"></a>

#### BoardRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | yes | – |
| `icon_name` | string or null | yes | – |
| `timezone` | string | yes | – |
| `position` | integer | yes | – |
| `archived_at` | date-time or null | yes | – |
| `folder_id` | UUID or null | no | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `total_tasks` | integer | no | default `0` |
| `completed_tasks` | integer | no | default `0` |
| `status_count` | integer | no | default `0` |
| `attachment_count` | integer | no | default `0` |
| `role` | `"owner"` or `"member"` | no | default `"owner"` |
| `owner_name` | string or null | no | – |
| `member_count` | integer | no | default `0` |

<a id="type-boardreorder"></a>

#### BoardReorder

| Field | Type | Required | Rules |
|---|---|---|---|
| `target_position` | integer | yes | at least 0.0 |

<a id="type-boardstatusseed"></a>

#### BoardStatusSeed

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 50 characters |
| `color` | string | no | default `"slate"` |
| `icon_name` | string or null | no | – |
| `is_done` | boolean | no | default `false` |
| `position` | integer | no | at least 0.0; at most 19.0; default `0` |

<a id="type-boardsummary"></a>

#### BoardSummary

| Field | Type | Required | Rules |
|---|---|---|---|
| `total` | integer | yes | – |
| `completed` | integer | yes | – |
| `remaining` | integer | yes | – |

<a id="type-boardupdate"></a>

#### BoardUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string or null | no | at least 1 characters; at most 100 characters |
| `color` | string or null | no | – |
| `icon_name` | string or null | no | – |
| `timezone` | string or null | no | – |
| `folder_id` | UUID or null | no | – |

<a id="type-boardview"></a>

#### BoardView

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | no | default `"teal"` |
| `icon_name` | string or null | no | – |
| `timezone` | string | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `start_date` | string | yes | – |
| `end_date` | string | yes | – |
| `date_field` | string | no | default `"due_date"` |
| `unbounded` | boolean | no | default `false` |
| `truncated` | boolean | no | default `false` |
| `task_limit` | integer | no | default `500` |
| `summary` | [BoardSummary](#type-boardsummary) | yes | – |
| `columns` | list of [BoardColumnRead](#type-boardcolumnread) | yes | – |
| `role` | `"owner"` or `"member"` | no | default `"owner"` |

<a id="type-calendartask"></a>

#### CalendarTask

One task on the Calendar: enough to draw it on its due day and open or reschedule it.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `is_done` | boolean | yes | – |
| `priority` | string | yes | – |
| `board_id` | UUID | yes | – |
| `board_name` | string | yes | – |
| `board_color` | string | yes | – |
| `status_id` | UUID | yes | – |
| `status_name` | string | yes | – |

<a id="type-calendartasklist"></a>

#### CalendarTaskList

| Field | Type | Required | Rules |
|---|---|---|---|
| `start_date` | date | yes | – |
| `end_date` | date | yes | – |
| `items` | list of [CalendarTask](#type-calendartask) | yes | – |
| `truncated` | boolean | yes | – |
| `limit` | integer | yes | – |

<a id="type-categorycreate"></a>

#### CategoryCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 60 characters |
| `color` | string | no | at least 1 characters; at most 32 characters; default `"teal"` |

<a id="type-categoryread"></a>

#### CategoryRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | yes | – |
| `board_id` | UUID | yes | – |
| `position` | integer | yes | – |
| `created_at` | date-time | yes | – |

<a id="type-categorysummary"></a>

#### CategorySummary

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | yes | – |

<a id="type-columnarchive"></a>

#### ColumnArchive

| Field | Type | Required | Rules |
|---|---|---|---|
| `move_to_column_id` | UUID or null | no | – |

<a id="type-columncreate"></a>

#### ColumnCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 50 characters |
| `color` | string | no | default `"slate"` |
| `icon_name` | string or null | no | – |
| `is_done` | boolean | no | default `false` |

<a id="type-columnread"></a>

#### ColumnRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `board_id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | yes | – |
| `icon_name` | string or null | yes | – |
| `position` | integer | yes | – |
| `is_done` | boolean | yes | – |
| `archived_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `task_count` | integer | no | default `0` |

<a id="type-columnreorder"></a>

#### ColumnReorder

| Field | Type | Required | Rules |
|---|---|---|---|
| `target_position` | integer | yes | at least 0.0 |

<a id="type-columnupdate"></a>

#### ColumnUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string or null | no | at least 1 characters; at most 50 characters |
| `color` | string or null | no | – |
| `icon_name` | string or null | no | – |
| `is_done` | boolean or null | no | – |

<a id="type-csrfresponse"></a>

#### CsrfResponse

| Field | Type | Required | Rules |
|---|---|---|---|
| `csrf_token` | string | yes | – |

<a id="type-dashboardattention"></a>

#### DashboardAttention

| Field | Type | Required | Rules |
|---|---|---|---|
| `overdue` | list of [DashboardAttentionItem](#type-dashboardattentionitem) | yes | – |
| `due_today` | list of [DashboardAttentionItem](#type-dashboardattentionitem) | yes | – |

<a id="type-dashboardattentionitem"></a>

#### DashboardAttentionItem

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `due_date` | date | yes | – |
| `priority` | string | yes | – |
| `board_id` | UUID | yes | – |
| `board_name` | string | yes | – |
| `status_id` | UUID | yes | – |
| `status_name` | string | yes | – |

<a id="type-dashboardboardstats"></a>

#### DashboardBoardStats

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `color` | string | yes | – |
| `icon_name` | string or null | yes | – |
| `total` | integer | yes | – |
| `open` | integer | yes | – |
| `completed` | integer | yes | – |
| `completion_rate` | number | yes | – |
| `overdue` | integer | yes | – |
| `due_today` | integer | yes | – |
| `status_count` | integer | yes | – |

<a id="type-dashboardperson"></a>

#### DashboardPerson

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `display_name` | string | yes | – |

<a id="type-dashboardprioritycounts"></a>

#### DashboardPriorityCounts

| Field | Type | Required | Rules |
|---|---|---|---|
| `high` | integer | no | default `0` |
| `medium` | integer | no | default `0` |
| `low` | integer | no | default `0` |

<a id="type-dashboardsummary"></a>

#### DashboardSummary

| Field | Type | Required | Rules |
|---|---|---|---|
| `today` | date | yes | – |
| `active_boards` | integer | yes | – |
| `total_tasks` | integer | yes | – |
| `open_tasks` | integer | yes | – |
| `completed_tasks` | integer | yes | – |
| `completion_rate` | number | yes | – |
| `overdue` | integer | yes | – |
| `due_today` | integer | yes | – |
| `boards` | list of [DashboardBoardStats](#type-dashboardboardstats) | yes | – |
| `priority` | [DashboardPriorityCounts](#type-dashboardprioritycounts) | yes | – |
| `attention` | [DashboardAttention](#type-dashboardattention) | yes | – |

<a id="type-dashboardtasklist"></a>

#### DashboardTaskList

| Field | Type | Required | Rules |
|---|---|---|---|
| `items` | list of [DashboardTaskRow](#type-dashboardtaskrow) | yes | – |
| `truncated` | boolean | yes | – |

<a id="type-dashboardtaskrow"></a>

#### DashboardTaskRow

One task in the cross-board task list on the Boards page.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `board_id` | UUID | yes | – |
| `board_name` | string | yes | – |
| `board_color` | string | yes | – |
| `status_id` | UUID | yes | – |
| `status_name` | string | yes | – |
| `status_color` | string | yes | – |
| `is_done` | boolean | yes | – |
| `category_name` | string | yes | – |
| `category_color` | string | yes | – |
| `priority` | string | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `completed_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `assignees` | list of [DashboardPerson](#type-dashboardperson) | yes | – |
| `subtask_total` | integer | yes | – |
| `subtask_completed` | integer | yes | – |

<a id="type-docattachmentread"></a>

#### DocAttachmentRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `original_name` | string | yes | – |
| `content_type` | string | yes | – |
| `size_bytes` | integer | yes | – |
| `download_url` | string | yes | – |

<a id="type-doccommentanchor"></a>

#### DocCommentAnchor

| Field | Type | Required | Rules |
|---|---|---|---|
| `start` | string | yes | at least 1 characters; at most 500 characters; pattern `^[A-Za-z0-9+/=]+$` |
| `end` | string | yes | at least 1 characters; at most 500 characters; pattern `^[A-Za-z0-9+/=]+$` |
| `text` | string | yes | at least 1 characters; at most 2000 characters |

<a id="type-doccommentcreate"></a>

#### DocCommentCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `body` | string | yes | at least 1 characters; at most 5000 characters |
| `parent_comment_id` | UUID or null | no | – |
| `mention_user_ids` | list of UUID | no | at most 50 items |
| `anchor` | [DocCommentAnchor](#type-doccommentanchor) or null | no | – |
| `assignee_user_id` | UUID or null | no | – |

<a id="type-doccommentperson"></a>

#### DocCommentPerson

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `display_name` | string | yes | – |

<a id="type-doccommentread"></a>

#### DocCommentRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `page_id` | UUID | yes | – |
| `parent_comment_id` | UUID or null | yes | – |
| `author` | [DocCommentPerson](#type-doccommentperson) or null | yes | – |
| `body` | string | yes | – |
| `anchor_start` | string or null | yes | – |
| `anchor_end` | string or null | yes | – |
| `anchor_text` | string or null | yes | – |
| `assignee` | [DocCommentPerson](#type-doccommentperson) or null | yes | – |
| `mentions` | list of [DocCommentPerson](#type-doccommentperson) | yes | – |
| `resolved_at` | date-time or null | yes | – |
| `resolved_by_name` | string or null | yes | – |
| `created_at` | date-time | yes | – |

<a id="type-doccommentupdate"></a>

#### DocCommentUpdate

Fields you leave out stay the same.

| Field | Type | Required | Rules |
|---|---|---|---|
| `resolved` | boolean or null | no | – |
| `assignee_user_id` | UUID or null | no | – |

<a id="type-docconflictcopy"></a>

#### DocConflictCopy

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `content` | object or null | no | – |

<a id="type-doccontributor"></a>

#### DocContributor

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `display_name` | string | yes | – |

<a id="type-doccreate"></a>

#### DocCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `request_id` | UUID or null | no | – |
| `board_id` | UUID | yes | – |
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `first_page_title` | string | no | at least 1 characters; at most 160 characters; default `"Untitled page"` |

<a id="type-docdetail"></a>

#### DocDetail

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `board_id` | UUID or null | yes | – |
| `board_name` | string or null | yes | – |
| `owner_name` | string or null | yes | – |
| `role` | `"view"` or `"comment"` or `"edit"` or `"manage"` | yes | – |
| `is_favorite` | boolean | yes | – |
| `is_wiki` | boolean | yes | – |
| `is_protected` | boolean | yes | – |
| `template_kind` | `"doc"` or `"page"` or null | yes | – |
| `page_count` | integer | yes | – |
| `archived_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `match` | [DocMatch](#type-docmatch) or null | no | – |
| `pages` | list of [DocPageSummary](#type-docpagesummary) | yes | – |

<a id="type-docduplicate"></a>

#### DocDuplicate

| Field | Type | Required | Rules |
|---|---|---|---|
| `board_id` | UUID | yes | – |

<a id="type-docfromtemplate"></a>

#### DocFromTemplate

| Field | Type | Required | Rules |
|---|---|---|---|
| `request_id` | UUID or null | no | – |
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `board_id` | UUID | yes | – |

<a id="type-docmatch"></a>

#### DocMatch

The page that matched a search, with the text around the match if its content matched.

| Field | Type | Required | Rules |
|---|---|---|---|
| `page_id` | UUID | yes | – |
| `title` | string | yes | – |
| `snippet` | string or null | no | – |

<a id="type-docpagecreate"></a>

#### DocPageCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `parent_page_id` | UUID or null | no | – |
| `content` | object or null | no | – |

<a id="type-docpagemove"></a>

#### DocPageMove

| Field | Type | Required | Rules |
|---|---|---|---|
| `parent_page_id` | UUID or null | yes | – |
| `position` | integer | yes | at least 0.0 |

<a id="type-docpagemovetodoc"></a>

#### DocPageMoveToDoc

| Field | Type | Required | Rules |
|---|---|---|---|
| `doc_id` | UUID | yes | – |
| `parent_page_id` | UUID or null | no | – |

<a id="type-docpageprotection"></a>

#### DocPageProtection

| Field | Type | Required | Rules |
|---|---|---|---|
| `is_protected` | boolean | yes | – |

<a id="type-docpageread"></a>

#### DocPageRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `parent_page_id` | UUID or null | yes | – |
| `position` | integer | yes | – |
| `title` | string | yes | – |
| `icon` | string or null | yes | – |
| `is_protected` | boolean | yes | – |
| `version` | integer | yes | – |
| `doc_id` | UUID | yes | – |
| `kind` | `"page"` or `"synced"` | yes | – |
| `home_page_id` | UUID or null | yes | – |
| `subtitle` | string | yes | – |
| `cover` | string or null | yes | – |
| `style` | [PageStyle](#type-pagestyle) | yes | – |
| `format_version` | integer | yes | – |
| `role` | `"view"` or `"comment"` or `"edit"` or `"manage"` | yes | – |
| `can_edit` | boolean | yes | – |
| `author_name` | string or null | yes | – |
| `contributors` | list of [DocContributor](#type-doccontributor) | yes | – |
| `content` | object or null | yes | – |
| `updated_by_name` | string or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-docpagesettings"></a>

#### DocPageSettings

How a page looks. Fields you leave out stay the same, and null removes the icon or cover.

| Field | Type | Required | Rules |
|---|---|---|---|
| `icon` | string or null | no | at least 1 characters; at most 16 characters |
| `cover` | string or null | no | at most 80 characters; pattern `^([a-z]{2,20}\|attachment:[0-9a-f-]{36})$` |
| `style` | [PageStyle](#type-pagestyle) or null | no | – |

<a id="type-docpagesummary"></a>

#### DocPageSummary

A page in the page tree, without its content.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `parent_page_id` | UUID or null | yes | – |
| `position` | integer | yes | – |
| `title` | string | yes | – |
| `icon` | string or null | yes | – |
| `is_protected` | boolean | yes | – |
| `version` | integer | yes | – |

<a id="type-docpagetaskread"></a>

#### DocPageTaskRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `board_id` | UUID | yes | – |
| `status_name` | string | yes | – |
| `status_color` | string | yes | – |
| `is_done` | boolean | yes | – |
| `mentioned` | boolean | yes | – |
| `linked` | boolean | yes | – |

<a id="type-docpageupdate"></a>

#### DocPageUpdate

Fields you leave out stay the same.

| Field | Type | Required | Rules |
|---|---|---|---|
| `expected_version` | integer | yes | at least 1.0 |
| `title` | string or null | no | at least 1 characters; at most 160 characters |
| `subtitle` | string or null | no | at most 300 characters |
| `content` | object or null | no | – |
| `format_version` | integer | no | at least 1.0; default `1` |
| `new_revision` | boolean | no | default `false` |

<a id="type-docpeople"></a>

#### DocPeople

Everyone who can open the document.

| Field | Type | Required | Rules |
|---|---|---|---|
| `board_role` | `"view"` or `"comment"` or `"edit"` | yes | – |
| `people` | list of [DocPerson](#type-docperson) | yes | – |

<a id="type-docperson"></a>

#### DocPerson

| Field | Type | Required | Rules |
|---|---|---|---|
| `user_id` | UUID | yes | – |
| `display_name` | string | yes | – |
| `login_id` | string | yes | – |
| `role` | `"view"` or `"comment"` or `"edit"` or `"manage"` | yes | – |
| `on_board` | boolean | yes | – |
| `has_share` | boolean | yes | – |

<a id="type-docread"></a>

#### DocRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `board_id` | UUID or null | yes | – |
| `board_name` | string or null | yes | – |
| `owner_name` | string or null | yes | – |
| `role` | `"view"` or `"comment"` or `"edit"` or `"manage"` | yes | – |
| `is_favorite` | boolean | yes | – |
| `is_wiki` | boolean | yes | – |
| `is_protected` | boolean | yes | – |
| `template_kind` | `"doc"` or `"page"` or null | yes | – |
| `page_count` | integer | yes | – |
| `archived_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `match` | [DocMatch](#type-docmatch) or null | no | – |

<a id="type-docrevisionread"></a>

#### DocRevisionRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `version` | integer | yes | – |
| `kind` | `"created"` or `"edit"` or `"restore"` or `"conflict"` | yes | – |
| `title` | string | yes | – |
| `user_name` | string or null | yes | – |
| `contributor_names` | list of string | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `content` | object or null | yes | – |

<a id="type-docrevisionrestore"></a>

#### DocRevisionRestore

| Field | Type | Required | Rules |
|---|---|---|---|
| `expected_version` | integer | yes | at least 1.0 |

<a id="type-docrevisionsummary"></a>

#### DocRevisionSummary

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `version` | integer | yes | – |
| `kind` | `"created"` or `"edit"` or `"restore"` or `"conflict"` | yes | – |
| `title` | string | yes | – |
| `user_name` | string or null | yes | – |
| `contributor_names` | list of string | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-docsettings"></a>

#### DocSettings

Fields you leave out stay the same.

| Field | Type | Required | Rules |
|---|---|---|---|
| `is_wiki` | boolean or null | no | – |
| `is_protected` | boolean or null | no | – |

<a id="type-docshareinput"></a>

#### DocShareInput

| Field | Type | Required | Rules |
|---|---|---|---|
| `login_id` | string | yes | – |
| `role` | `"view"` or `"comment"` or `"edit"` | yes | – |

<a id="type-docsharingupdate"></a>

#### DocSharingUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `board_role` | `"view"` or `"comment"` or `"edit"` | yes | – |

<a id="type-doctemplatecreate"></a>

#### DocTemplateCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `board_id` | UUID | yes | – |
| `page_id` | UUID or null | no | – |

<a id="type-doctypography"></a>

#### DocTypography

| Field | Type | Required | Rules |
|---|---|---|---|
| `font` | `"sans"` or `"serif"` or `"mono"` | yes | – |
| `size` | `"small"` or `"normal"` or `"large"` | yes | – |

<a id="type-docupdate"></a>

#### DocUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |

<a id="type-inboxitemcreate"></a>

#### InboxItemCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 200 characters |
| `details` | string | no | at most 5000 characters; default `""` |

<a id="type-inboxitemread"></a>

#### InboxItemRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `details` | string | yes | – |
| `is_processed` | boolean | yes | – |
| `processed_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-inboxitemupdate"></a>

#### InboxItemUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 200 characters |
| `details` | string or null | no | at most 5000 characters |
| `is_processed` | boolean or null | no | – |

<a id="type-loginrequest"></a>

#### LoginRequest

| Field | Type | Required | Rules |
|---|---|---|---|
| `login_id` | string | yes | at least 1 characters; at most 64 characters |
| `password` | string | yes | at least 1 characters; at most 1024 characters |

<a id="type-notecreate"></a>

#### NoteCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `body` | string | no | default `""` |
| `priority` | `"low"` or `"medium"` or `"high"` or null | no | – |
| `is_pinned` | boolean | no | default `false` |

<a id="type-noteread"></a>

#### NoteRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `body` | string | yes | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | yes | – |
| `is_pinned` | boolean | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-noteupdate"></a>

#### NoteUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 160 characters |
| `body` | string or null | no | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | no | – |
| `is_pinned` | boolean or null | no | – |

<a id="type-notificationfeed"></a>

#### NotificationFeed

| Field | Type | Required | Rules |
|---|---|---|---|
| `items` | list of [NotificationRead](#type-notificationread) | yes | – |
| `unread_count` | integer | yes | – |
| `server_time` | date-time | yes | – |

<a id="type-notificationpreferencesread"></a>

#### NotificationPreferencesRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `digest_enabled` | boolean | yes | – |
| `digest_time` | time | yes | – |
| `schedule_enabled` | boolean | yes | – |
| `schedule_lead_minutes` | integer | yes | – |
| `task_reminders_enabled` | boolean | yes | – |
| `overdue_enabled` | boolean | yes | – |
| `quiet_hours_enabled` | boolean | yes | – |
| `quiet_start` | time | yes | – |
| `quiet_end` | time | yes | – |

<a id="type-notificationpreferencesupdate"></a>

#### NotificationPreferencesUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `digest_enabled` | boolean or null | no | – |
| `digest_time` | time or null | no | – |
| `schedule_enabled` | boolean or null | no | – |
| `schedule_lead_minutes` | integer or null | no | at least 0.0; at most 240.0 |
| `task_reminders_enabled` | boolean or null | no | – |
| `overdue_enabled` | boolean or null | no | – |
| `quiet_hours_enabled` | boolean or null | no | – |
| `quiet_start` | time or null | no | – |
| `quiet_end` | time or null | no | – |

<a id="type-notificationread"></a>

#### NotificationRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `kind` | `"daily_digest"` or `"schedule_start"` or `"task_reminder"` or `"board_shared"` or `"task_assigned"` or `"task_overdue"` or `"doc_shared"` or `"doc_mention"` or `"doc_assigned"` | yes | – |
| `title` | string | yes | – |
| `body` | string | yes | – |
| `body_key` | string or null | no | – |
| `body_params` | object or null | no | – |
| `board_id` | UUID or null | yes | – |
| `task_id` | UUID or null | yes | – |
| `schedule_entry_id` | UUID or null | yes | – |
| `doc_id` | UUID or null | no | – |
| `doc_page_id` | UUID or null | no | – |
| `fire_at` | date-time | yes | – |
| `read_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |

<a id="type-notificationsnooze"></a>

#### NotificationSnooze

Remind about the notification's task again at this time (must include an offset).

| Field | Type | Required | Rules |
|---|---|---|---|
| `remind_at` | date-time | yes | – |

<a id="type-pagefromtemplate"></a>

#### PageFromTemplate

| Field | Type | Required | Rules |
|---|---|---|---|
| `template_id` | UUID | yes | – |
| `parent_page_id` | UUID or null | no | – |

<a id="type-pagereference"></a>

#### PageReference

A page's current title and document.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `icon` | string or null | yes | – |
| `doc_id` | UUID | yes | – |
| `doc_title` | string | yes | – |

<a id="type-pagestyle"></a>

#### PageStyle

Anything left out is the default: sans, normal and default width.

| Field | Type | Required | Rules |
|---|---|---|---|
| `font` | `"sans"` or `"serif"` or `"mono"` or null | no | – |
| `size` | `"small"` or `"normal"` or `"large"` or null | no | – |
| `width` | `"default"` or `"full"` or null | no | – |

<a id="type-passwordchangerequest"></a>

#### PasswordChangeRequest

| Field | Type | Required | Rules |
|---|---|---|---|
| `current_password` | string | yes | at least 1 characters; at most 1024 characters |
| `new_password` | string | yes | at least 8 characters; at most 1024 characters |

<a id="type-planbehindday"></a>

#### PlanBehindDay

| Field | Type | Required | Rules |
|---|---|---|---|
| `plan_id` | UUID | yes | – |
| `plan_name` | string | yes | – |
| `day_id` | UUID | yes | – |
| `day` | date | yes | – |
| `open_items` | integer | yes | – |
| `total_items` | integer | yes | – |

<a id="type-plancreate"></a>

#### PlanCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string | yes | at least 1 characters; at most 120 characters |
| `description` | string | no | at most 2000 characters; default `""` |

<a id="type-plandaycreate"></a>

#### PlanDayCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `day` | date | yes | – |
| `title` | string | no | at most 120 characters; default `""` |

<a id="type-plandayread"></a>

#### PlanDayRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `plan_id` | UUID | yes | – |
| `day` | date | yes | – |
| `title` | string | yes | – |
| `items` | list of [PlanItemRead](#type-planitemread) | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-plandayupdate"></a>

#### PlanDayUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `day` | date or null | no | – |
| `title` | string or null | no | at most 120 characters |

<a id="type-plandetail"></a>

#### PlanDetail

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `description` | string | yes | – |
| `position` | integer | yes | – |
| `day_count` | integer | yes | – |
| `item_count` | integer | yes | – |
| `completed_count` | integer | yes | – |
| `first_day` | date or null | yes | – |
| `last_day` | date or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `days` | list of [PlanDayRead](#type-plandayread) | yes | – |

<a id="type-planinsight"></a>

#### PlanInsight

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `day_count` | integer | yes | – |
| `item_count` | integer | yes | – |
| `completed_count` | integer | yes | – |
| `completion_rate` | number | yes | – |
| `first_day` | date or null | yes | – |
| `last_day` | date or null | yes | – |
| `state` | `"empty"` or `"upcoming"` or `"active"` or `"finished"` | yes | – |
| `days_done` | integer | yes | – |
| `days_left` | integer | yes | – |
| `missed_items` | integer | yes | – |
| `next_day` | date or null | yes | – |

<a id="type-planitemcreate"></a>

#### PlanItemCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 500 characters |

<a id="type-planitemread"></a>

#### PlanItemRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `day_id` | UUID | yes | – |
| `title` | string | yes | – |
| `is_completed` | boolean | yes | – |
| `completed_at` | date-time or null | yes | – |
| `position` | integer | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-planitemupdate"></a>

#### PlanItemUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 500 characters |
| `is_completed` | boolean or null | no | – |

<a id="type-planoverview"></a>

#### PlanOverview

| Field | Type | Required | Rules |
|---|---|---|---|
| `today` | date | yes | – |
| `totals` | [PlanOverviewTotals](#type-planoverviewtotals) | yes | – |
| `plans` | list of [PlanInsight](#type-planinsight) | yes | – |
| `today_items` | list of [PlanTodayItem](#type-plantodayitem) | yes | – |
| `timeline` | list of [PlanTimelinePoint](#type-plantimelinepoint) | yes | – |
| `behind` | list of [PlanBehindDay](#type-planbehindday) | yes | – |

<a id="type-planoverviewtotals"></a>

#### PlanOverviewTotals

| Field | Type | Required | Rules |
|---|---|---|---|
| `plans` | integer | yes | – |
| `active_plans` | integer | yes | – |
| `days` | integer | yes | – |
| `items` | integer | yes | – |
| `completed` | integer | yes | – |
| `completion_rate` | number | yes | – |
| `today_total` | integer | yes | – |
| `today_completed` | integer | yes | – |
| `missed_items` | integer | yes | – |

<a id="type-planread"></a>

#### PlanRead

List entry: plan metadata plus progress counts.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `name` | string | yes | – |
| `description` | string | yes | – |
| `position` | integer | yes | – |
| `day_count` | integer | yes | – |
| `item_count` | integer | yes | – |
| `completed_count` | integer | yes | – |
| `first_day` | date or null | yes | – |
| `last_day` | date or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-plantimelinepoint"></a>

#### PlanTimelinePoint

| Field | Type | Required | Rules |
|---|---|---|---|
| `day` | date | yes | – |
| `planned` | integer | yes | – |
| `completed` | integer | yes | – |

<a id="type-plantodayitem"></a>

#### PlanTodayItem

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `is_completed` | boolean | yes | – |
| `plan_id` | UUID | yes | – |
| `plan_name` | string | yes | – |
| `day_id` | UUID | yes | – |

<a id="type-planupdate"></a>

#### PlanUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `name` | string or null | no | at least 1 characters; at most 120 characters |
| `description` | string or null | no | at most 2000 characters |

<a id="type-priority"></a>

#### Priority

One of: `"low"` or `"medium"` or `"high"`

<a id="type-profileupdaterequest"></a>

#### ProfileUpdateRequest

Fields left out are not changed. Changing the login ID needs the current password.

| Field | Type | Required | Rules |
|---|---|---|---|
| `display_name` | string or null | no | at least 1 characters; at most 80 characters |
| `login_id` | string or null | no | – |
| `current_password` | string or null | no | at most 1024 characters |

<a id="type-progressread"></a>

#### ProgressRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `total` | integer | yes | – |
| `completed` | integer | yes | – |
| `remaining` | integer | yes | – |
| `percentage` | number | yes | – |

<a id="type-registerrequest"></a>

#### RegisterRequest

| Field | Type | Required | Rules |
|---|---|---|---|
| `display_name` | string | yes | at least 1 characters; at most 80 characters |
| `login_id` | string | yes | – |
| `password` | string | yes | at least 8 characters; at most 1024 characters |
| `timezone` | string | no | default `"UTC"` |

<a id="type-scheduleentrycreate"></a>

#### ScheduleEntryCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `kind` | `"routine"` or `"this_week"` | yes | – |
| `weekdays` | list of integer | yes | at least 1 items; at most 7 items |
| `week_start` | date or null | no | – |
| `start_time` | time | yes | – |
| `end_time` | time | yes | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | no | – |
| `color` | string | no | default `"teal"` |
| `notes` | string | no | default `""` |

<a id="type-scheduleentryread"></a>

#### ScheduleEntryRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `kind` | `"routine"` or `"this_week"` | yes | – |
| `weekdays` | list of integer | yes | – |
| `week_start` | date or null | yes | – |
| `start_time` | time | yes | – |
| `end_time` | time | yes | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | yes | – |
| `color` | string | yes | – |
| `notes` | string | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-scheduleentryupdate"></a>

#### ScheduleEntryUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 160 characters |
| `kind` | `"routine"` or `"this_week"` or null | no | – |
| `weekdays` | list of integer or null | no | at least 1 items; at most 7 items |
| `week_start` | date or null | no | – |
| `start_time` | time or null | no | – |
| `end_time` | time or null | no | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | no | – |
| `color` | string or null | no | – |
| `notes` | string or null | no | – |

<a id="type-scheduleoccurrenceread"></a>

#### ScheduleOccurrenceRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `schedule_entry_id` | UUID | yes | – |
| `occurrence_date` | date | yes | – |
| `is_completed` | boolean | yes | – |
| `completed_at` | date-time or null | yes | – |

<a id="type-scheduleoccurrenceupdate"></a>

#### ScheduleOccurrenceUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `is_completed` | boolean | yes | – |

<a id="type-scheduleweekread"></a>

#### ScheduleWeekRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `week_start` | date | yes | – |
| `today` | date | yes | – |
| `entries` | list of [ScheduleEntryRead](#type-scheduleentryread) | yes | – |
| `occurrences` | list of [ScheduleOccurrenceRead](#type-scheduleoccurrenceread) | yes | – |

<a id="type-searchgroup"></a>

#### SearchGroup

| Field | Type | Required | Rules |
|---|---|---|---|
| `type` | `"task"` or `"board"` or `"note"` or `"plan"` | yes | – |
| `items` | list of [SearchResult](#type-searchresult) | yes | – |
| `has_more` | boolean | yes | – |

<a id="type-searchresponse"></a>

#### SearchResponse

| Field | Type | Required | Rules |
|---|---|---|---|
| `query` | string | yes | – |
| `groups` | list of [SearchGroup](#type-searchgroup) | yes | – |

<a id="type-searchresult"></a>

#### SearchResult

One hit in the command palette. The same shape for every type.

| Field | Type | Required | Rules |
|---|---|---|---|
| `type` | `"task"` or `"board"` or `"note"` or `"plan"` | yes | – |
| `id` | UUID | yes | – |
| `label` | string | yes | – |
| `secondary` | string or null | no | – |
| `board_id` | UUID or null | no | – |
| `board_name` | string or null | no | – |
| `board_color` | string or null | no | – |
| `due_date` | date or null | no | – |
| `is_done` | boolean or null | no | – |

<a id="type-subtaskcreate"></a>

#### SubtaskCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string | yes | at least 1 characters; at most 160 characters |

<a id="type-subtaskread"></a>

#### SubtaskRead

A sub-task as listed under its parent. Open the sub-task itself for full details.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `task_id` | UUID | yes | – |
| `title` | string | yes | – |
| `is_completed` | boolean | yes | – |
| `position` | integer | yes | – |
| `column_id` | UUID | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `priority` | [Priority](#type-priority) | yes | – |
| `completed_at` | date-time or null | yes | – |
| `assignees` | list of [TaskAssigneeRead](#type-taskassigneeread) | no | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-subtaskreorder"></a>

#### SubtaskReorder

| Field | Type | Required | Rules |
|---|---|---|---|
| `subtask_id` | UUID | yes | – |
| `before_subtask_id` | UUID or null | no | – |
| `after_subtask_id` | UUID or null | no | – |

<a id="type-subtaskupdate"></a>

#### SubtaskUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 160 characters |
| `is_completed` | boolean or null | no | – |

<a id="type-syncedblockcreate"></a>

#### SyncedBlockCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `content` | object | yes | – |

<a id="type-taskassigneeread"></a>

#### TaskAssigneeRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `display_name` | string | yes | – |
| `login_id` | string | yes | – |

<a id="type-taskattachmentread"></a>

#### TaskAttachmentRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `original_name` | string | yes | – |
| `content_type` | string | yes | – |
| `size_bytes` | integer | yes | – |
| `attachment_kind` | string | yes | – |
| `created_at` | date-time | yes | – |
| `download_url` | string or null | no | – |

<a id="type-taskcreate"></a>

#### TaskCreate

| Field | Type | Required | Rules |
|---|---|---|---|
| `column_id` | UUID | yes | – |
| `category_id` | UUID | yes | – |
| `title` | string | yes | at least 1 characters; at most 160 characters |
| `description` | string or null | no | – |
| `content` | object or null | no | – |
| `start_date` | date or null | no | – |
| `due_date` | date | yes | – |
| `priority` | [Priority](#type-priority) | no | default `"medium"` |
| `links` | list of [TaskLinkInput](#type-tasklinkinput) | no | – |
| `remind_at` | date-time or null | no | – |
| `assignee_ids` | list of UUID or null | no | – |

<a id="type-taskdetailread"></a>

#### TaskDetailRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `column_id` | UUID | yes | – |
| `title` | string | yes | – |
| `description` | string or null | yes | – |
| `content` | object or null | yes | – |
| `content_text` | string or null | yes | – |
| `content_schema_version` | integer | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `priority` | [Priority](#type-priority) | yes | – |
| `position` | integer | yes | – |
| `version` | integer | yes | – |
| `completed_at` | date-time or null | yes | – |
| `remind_at` | date-time or null | no | – |
| `assignees` | list of [TaskAssigneeRead](#type-taskassigneeread) | no | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `links` | list of [TaskLinkRead](#type-tasklinkread) | yes | – |
| `attachments` | list of [TaskAttachmentRead](#type-taskattachmentread) | yes | – |
| `subtasks` | list of [SubtaskRead](#type-subtaskread) | no | – |
| `parent` | [TaskParentRead](#type-taskparentread) or null | no | – |
| `category` | [CategorySummary](#type-categorysummary) | yes | – |

<a id="type-taskdocpage"></a>

#### TaskDocPage

A page related to a task.

| Field | Type | Required | Rules |
|---|---|---|---|
| `page_id` | UUID | yes | – |
| `page_title` | string | yes | – |
| `doc_id` | UUID | yes | – |
| `doc_title` | string | yes | – |
| `linked` | boolean | yes | – |

<a id="type-taskhistoryread"></a>

#### TaskHistoryRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `created_at` | date-time | yes | – |
| `actor_id` | UUID or null | yes | – |
| `actor_name` | string | yes | – |
| `action` | string | yes | – |
| `changes` | list of object | yes | – |

<a id="type-tasklinkinput"></a>

#### TaskLinkInput

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID or null | no | – |
| `label` | string | yes | at least 1 characters; at most 200 characters |
| `url` | string | yes | at least 1 characters; at most 2000 characters |
| `position` | integer | yes | at least 0.0 |

<a id="type-tasklinkread"></a>

#### TaskLinkRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `label` | string | yes | – |
| `url` | string | yes | – |
| `position` | integer | yes | – |
| `created_at` | date-time | yes | – |

<a id="type-taskmove"></a>

#### TaskMove

| Field | Type | Required | Rules |
|---|---|---|---|
| `target_column_id` | UUID | yes | – |
| `expected_version` | integer | yes | at least 1.0 |
| `before_task_id` | UUID or null | no | – |
| `after_task_id` | UUID or null | no | – |
| `target_position` | integer or null | no | at least 0.0 |

<a id="type-taskmovetoboard"></a>

#### TaskMoveToBoard

| Field | Type | Required | Rules |
|---|---|---|---|
| `board_id` | UUID | yes | – |
| `column_id` | UUID or null | no | – |
| `expected_version` | integer or null | no | at least 1.0 |

<a id="type-taskparentread"></a>

#### TaskParentRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |

<a id="type-taskreference"></a>

#### TaskReference

A task's current title and status.

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `board_id` | UUID | yes | – |
| `status_name` | string | yes | – |
| `status_color` | string | yes | – |
| `is_done` | boolean | yes | – |

<a id="type-tasksummaryread"></a>

#### TaskSummaryRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `column_id` | UUID | yes | – |
| `title` | string | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `priority` | [Priority](#type-priority) | yes | – |
| `position` | integer | yes | – |
| `version` | integer | yes | – |
| `completed_at` | date-time or null | yes | – |
| `created_at` | date-time | yes | – |
| `updated_at` | date-time | yes | – |
| `content_preview` | string | yes | – |
| `checklist_completed` | integer | yes | – |
| `checklist_total` | integer | yes | – |
| `link_count` | integer | yes | – |
| `attachment_count` | integer | yes | – |
| `subtask_total` | integer | no | default `0` |
| `subtask_completed` | integer | no | default `0` |
| `category` | [CategorySummary](#type-categorysummary) | yes | – |
| `assignees` | list of [TaskAssigneeRead](#type-taskassigneeread) | no | – |

<a id="type-taskupdate"></a>

#### TaskUpdate

| Field | Type | Required | Rules |
|---|---|---|---|
| `title` | string or null | no | at least 1 characters; at most 160 characters |
| `description` | string or null | no | – |
| `content` | object or null | no | – |
| `start_date` | date or null | no | – |
| `due_date` | date or null | no | – |
| `priority` | [Priority](#type-priority) or null | no | – |
| `category_id` | UUID or null | no | – |
| `links` | list of [TaskLinkInput](#type-tasklinkinput) or null | no | – |
| `remind_at` | date-time or null | no | – |
| `assignee_ids` | list of UUID or null | no | – |

<a id="type-todaypinnednoteread"></a>

#### TodayPinnedNoteRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `preview` | string | yes | – |
| `priority` | string or null | yes | – |
| `updated_at` | date-time | yes | – |

<a id="type-todayread"></a>

#### TodayRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `date` | date | yes | – |
| `task_progress` | [ProgressRead](#type-progressread) | yes | – |
| `schedule_progress` | [ProgressRead](#type-progressread) | yes | – |
| `active_tasks` | list of [TodayTaskRead](#type-todaytaskread) | yes | – |
| `overdue_tasks` | list of [TodayTaskRead](#type-todaytaskread) | yes | – |
| `schedules` | list of [TodayScheduleRead](#type-todayscheduleread) | yes | – |
| `pinned_notes` | list of [TodayPinnedNoteRead](#type-todaypinnednoteread) | yes | – |
| `pinned_notes_total` | integer | yes | – |

<a id="type-todayscheduleread"></a>

#### TodayScheduleRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `kind` | `"routine"` or `"this_week"` | yes | – |
| `weekdays` | list of integer | yes | – |
| `week_start` | date or null | yes | – |
| `start_time` | time | yes | – |
| `end_time` | time | yes | – |
| `priority` | `"low"` or `"medium"` or `"high"` or null | yes | – |
| `color` | string | yes | – |
| `notes` | string | yes | – |
| `is_completed` | boolean | yes | – |
| `completed_at` | date-time or null | yes | – |

<a id="type-todaytaskread"></a>

#### TodayTaskRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `title` | string | yes | – |
| `start_date` | date | yes | – |
| `due_date` | date | yes | – |
| `priority` | [Priority](#type-priority) | yes | – |
| `completed_at` | date-time or null | yes | – |
| `board_id` | UUID | yes | – |
| `board_name` | string | yes | – |
| `board_color` | string | yes | – |
| `board_icon_name` | string or null | yes | – |
| `status_id` | UUID | yes | – |
| `status_name` | string | yes | – |
| `status_color` | string | yes | – |
| `status_is_done` | boolean | yes | – |
| `subtask_completed` | integer | yes | – |
| `subtask_total` | integer | yes | – |
| `deadline_status` | `"overdue"` or `"due_today"` or `"starts_today"` or `"in_progress"` or `"completed"` | yes | – |

<a id="type-userread"></a>

#### UserRead

| Field | Type | Required | Rules |
|---|---|---|---|
| `id` | UUID | yes | – |
| `login_id` | string | yes | – |
| `display_name` | string | yes | – |
| `timezone` | string | yes | – |
| `created_at` | date-time | yes | – |

### Error codes

Parts of a message in `{braces}` vary. Their values are also sent in `params`.

| Code | Message (`detail`) |
|---|---|
| `active_board_not_deletable` | Active boards cannot be deleted. Archive the board first. |
| `already_member` | {name} is already on this board |
| `already_own_board` | You already own this board |
| `anchor_not_in_list` | Anchor item is not in the target list |
| `archived_boards_not_reorderable` | Archived boards cannot be reordered |
| `archived_statuses_not_reorderable` | Archived statuses cannot be reordered |
| `assignee_not_on_board` | Tasks can only be assigned to people on this board |
| `attachment_not_found` | Attachment not found |
| `board_files_not_deleted` | Could not delete board files |
| `board_name_exists` | A board named "{name}" already exists |
| `board_name_required` | Board name is required |
| `board_name_taken` | A board with that name already exists |
| `board_not_found` | Board not found |
| `category_id_null` | category_id cannot be null |
| `category_name_exists` | A category named "{name}" already exists on this board |
| `category_name_required` | Category name is required |
| `category_not_found` | Category not found |
| `category_other_board` | Category does not belong to the same board as the task |
| `category_required` | Category is required |
| `choose_active_status` | Choose a valid active status to move tasks into |
| `choose_target_status` | Choose an active status on the target board |
| `column_not_found` | Column not found |
| `comment_required` | Comment is required |
| `completed_status_required` | At least one status must count as completed |
| `content_type_not_allowed` | Content type '{type}' is not allowed |
| `csrf_failed` | CSRF check failed |
| `current_password_required` | Enter your current password to change your login ID |
| `current_password_wrong` | Current password is incorrect |
| `date_range_required` | Both start_date and end_date are required |
| `date_range_too_long` | Date range cannot exceed {days} days |
| `doc_already_created` | This document was already created with other details. Close this form to find it in the list. |
| `doc_archived` | Archived documents are read-only. Restore the document first. |
| `doc_assignee_no_access` | Comments can only be assigned to people who can comment on this document |
| `doc_board_archived` | Choose a board that is not archived |
| `doc_comment_access` | You need comment access to this document |
| `doc_comment_not_assignable` | Only the first comment of a thread can be assigned |
| `doc_comment_not_found` | Comment not found |
| `doc_comment_not_thread` | Only the first comment of a thread can be resolved |
| `doc_content_invalid` | The page content is not valid |
| `doc_content_too_large` | The page is too large |
| `doc_cover_invalid` | Choose a color or an image from this document as the cover |
| `doc_edit_access` | You need edit access to this document |
| `doc_image_not_uploaded` | Images must be uploaded to the document |
| `doc_images_only` | Only images can be added to a document |
| `doc_last_page` | A document must keep at least one page |
| `doc_manage_access` | Only people who manage this document can do this |
| `doc_mention_no_access` | You can only mention people who can open this document |
| `doc_not_a_page` | This can only be done with a page |
| `doc_not_found` | Document not found |
| `doc_page_already_here` | The page is already in this document |
| `doc_page_cycle` | A page cannot be moved inside itself or its subpages |
| `doc_page_not_found` | Page not found |
| `doc_page_protected` | This page is protected. Someone who manages the document can turn this off. |
| `doc_page_version_stale` | This page was changed somewhere else |
| `doc_protected` | This document is protected. Someone who manages it can turn this off. |
| `doc_reload_app` | Reload the app to edit this page. It uses newer features. |
| `doc_revision_not_found` | Page version not found |
| `doc_share_manager` | This person already manages the document |
| `doc_template_not_found` | Template not found |
| `empty_file` | Empty file |
| `end_before_start` | end_date must be on or after start_date |
| `end_time_after_start` | end_time must be later than start_time |
| `extension_not_allowed` | File extension '{extension}' is not allowed |
| `field_required` | {field} is required |
| `file_not_found` | File not found |
| `file_too_large` | File exceeds {bytes} bytes |
| `folder_name_required` | Folder name is required |
| `folder_name_taken` | A folder with that name already exists |
| `folder_not_found` | Folder not found |
| `http_urls_only` | Only http and https URLs are allowed |
| `inbox_item_not_found` | Inbox item not found |
| `inbox_title_required` | Inbox title is required |
| `internal_error` | Internal server error |
| `invalid_color` | Color must be one of: {options} |
| `invalid_date_field` | date_field must be due_date or created_at |
| `invalid_icon` | Icon must be one of: {options} |
| `invalid_login` | Invalid login ID or password |
| `invalid_origin` | Invalid origin |
| `invalid_storage_key` | Invalid storage key |
| `invalid_timezone` | Invalid timezone |
| `invalid_url` | Invalid URL |
| `last_active_board` | The last active board cannot be archived |
| `last_active_status` | The last active status cannot be archived |
| `login_id_invalid` | Login ID must be 3-32 letters, numbers, dots, dashes or underscores |
| `login_id_not_found` | No account with that login ID |
| `login_id_taken` | Login ID already taken |
| `member_not_found` | Member not found |
| `move_into_archived_status` | Cannot move a task into an archived status |
| `move_parent_instead` | Move the parent task to move its sub-tasks |
| `move_same_status` | Tasks cannot be moved into the same status |
| `move_to_archived_board` | Tasks cannot be moved to an archived board |
| `move_to_other_board_status` | Cannot move a task to a status on another board |
| `name_required` | Name is required |
| `no_completed_status` | This board has no completed status to move the task to |
| `not_about_task` | This notification is not about a task |
| `not_authenticated` | Not authenticated |
| `not_found` | {label} not found |
| `not_on_this_date` | Schedule does not occur on this date |
| `note_not_found` | Note not found |
| `notification_not_found` | Notification not found |
| `owner_only` | Only the board owner can do this |
| `pick_future_time` | Pick a time in the future |
| `place_in_archived_status` | Cannot place a task in an archived status |
| `plan_day_not_found` | Day not found |
| `plan_day_taken` | This plan already has that day |
| `plan_item_not_found` | Item not found |
| `plan_not_found` | Plan not found |
| `priority_required` | Priority is required |
| `remind_at_needs_timezone` | remind_at must include a timezone offset |
| `schedule_entry_not_found` | Schedule entry not found |
| `setting_not_null` | {key} cannot be null |
| `start_after_due` | start_date must be on or before due_date |
| `status_count_range` | Provide between 1 and 20 statuses |
| `status_has_tasks` | This status still has tasks. Move them to another status before archiving. |
| `status_name_required` | Status name is required |
| `status_names_unique` | Status names must be unique |
| `status_not_found` | Status not found |
| `status_with_tasks_not_deletable` | Statuses with tasks cannot be deleted |
| `subtask_no_nesting` | A sub-task cannot have its own sub-tasks |
| `subtask_not_found` | Subtask not found |
| `subtask_title_required` | Subtask title is required |
| `target_board_no_statuses` | The target board has no statuses yet |
| `task_already_on_board` | The task is already on this board |
| `task_not_found` | Task not found |
| `task_version_stale` | Task version is stale; refresh and try again |
| `text_required` | Text is required |
| `timezone_not_valid` | Timezone is not valid |
| `title_required` | Title is required |
| `uncategorized_missing` | Uncategorized category is missing for this board |
| `unsafe_url` | Unsafe URL |
| `url_required` | URL is required |
| `validation_failed` | Some of the values are not valid |
| `week_start_monday` | week_start must be a Monday |
| `week_start_required` | week_start is required for this-week entries |

<!-- END GENERATED -->
