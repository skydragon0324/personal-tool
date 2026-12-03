# Task Management

A workspace for managing tasks on separate boards, such as Personal, Work and Friends. Boards can be shared with other people.

## Documentation

| Document | What it covers |
|---|---|
| [User manual](USER_MANUAL.md) | How to use the app |
| [API reference](docs/API_REFERENCE.md) and [OpenAPI schema](docs/openapi.json) | Every API endpoint, sign-in, errors and examples |
| [Deploying on RHEL 9](docs/RHEL9_DEPLOYMENT.md) | Installing on RHEL 9 with Python 3.11, and moving from RHEL 8 |
| [Deploying on RHEL 8](docs/RHEL8_DEPLOYMENT.md) | Installing, updating, backing up and rolling back |
| [System requirements](docs/SYSTEM_REQUIREMENTS.md) | Browsers, development computers and servers |
| [Migration plan and results](docs/MIGRATION_PLAN.md) | The move from Next.js to Vite, the Node.js decision and the test results |
| [Upgrade recommendations](docs/UPGRADE_RECOMMENDATIONS.md) | Known security issues and next steps |
| [TypeScript and JavaScript](docs/TYPESCRIPT_VS_JAVASCRIPT.md) | Why the frontend uses TypeScript |

## Architecture

```text
Browser --> React app (static files) --> FastAPI (/api/v1) --> PostgreSQL
                                             `--> uploaded files
```

| Folder | What it contains |
|---|---|
| `frontend/` | React 18 and TypeScript, built with Vite. It also uses React Router, Mantine, TanStack Query, Tiptap and dnd-kit. |
| `backend/` | Python, FastAPI, SQLAlchemy and Alembic |
| `deploy/` | NGINX and systemd files for production |
| `docs/` | Documentation |

In production, NGINX sends the built frontend to the browser and passes `/api` requests to FastAPI. **Node.js only builds the frontend. It is not a production service.**

In the frontend, [routes.tsx](frontend/src/app/routes.tsx) lists the pages, and [main.tsx](frontend/src/main.tsx) starts the app.

## Versions

| Tool | Version |
|---|---|
| Node.js | **Exactly 20.9.0** (see the warning below) |
| npm | 10.1.0 or later |
| Python | 3.11. Tested on 3.11.9. **Red Hat ended support for 3.11 on RHEL 8 in May 2026** (see [Supported versions](docs/RHEL8_DEPLOYMENT.md#2-supported-versions)). |
| PostgreSQL | Tested on 17.11. Docker Compose uses 16, which is also recommended on RHEL 8, but was not tested during the migration. |
| Browsers | See [System requirements](docs/SYSTEM_REQUIREMENTS.md#browsers) |

> **Security warning:** Node.js 20 reached end of life on 2026-04-30, and 20.9.0 gets no security fixes. It is used because this project requires exactly that version. Use it only for development on your own computer and on isolated build machines without production secrets. Keep its development server on `localhost`. [Read the risks and alternatives](docs/MIGRATION_PLAN.md#2-nodejs-version-exactly-2090).

The install stops if Node.js, npm or a package does not meet its version requirement. **Do not turn this check off** (`engine-strict` in `frontend/.npmrc`). Some packages are kept on older versions that accept 20.9.0, so do not update them all at once.

This repository is set up to install **completely offline**. Every Python and JavaScript dependency is vendored in-tree, so no internet connection is needed on the machine you install it on.

---

## Contents

```bash
docker compose up -d
# In backend/.env: PG_PORT=5432, PG_USER=todo, PG_PASSWORD=todo, PG_DATABASE=daily_todo
```

> **Why Python 3.11 specifically?** `backend/packages/` contains pre-compiled binary wheels — `psycopg2_binary`, `pydantic_core`, `SQLAlchemy`, `greenlet` and others ship compiled C extensions tied to one CPython version. A 3.12 interpreter will reject every `cp311` wheel and, with no internet to fall back on, the install fails outright.

```bash
# Start (Windows example)
& "C:\Program Files\PostgreSQL\14\bin\pg_ctl.exe" -D ".pgdata" -l ".pgdata/logfile" start
# In backend/.env: PG_HOST=127.0.0.1, PG_PORT=5433, and your own user, password and database
```

The script is idempotent — re-running it is safe. It will:

1. Verify Python 3.11, Node 20, and locate `psql.exe`.
2. Create `backend\.env` and `frontend\.env.local` from their `.env.example` files (existing files are left untouched).
3. Create `backend\.venv` and install the backend from `backend\packages\`.
4. Install the frontend from `frontend\vendor\npm-cache\`.
5. Prompt for your **postgres superuser password**, then create the `todo` role and the `daily_todo` / `daily_todo_test` databases.
6. Run `alembic upgrade head`.

If you'd rather provision the database yourself, pass `-SkipDatabase` and follow step 4 of the manual instructions below.

---

## Offline install (manual)

Do this if the script fails, or if you want to understand each step.

### 1. Environment files

```powershell
copy backend\.env.example backend\.env
copy frontend\.env.example frontend\.env.local
```

The defaults work for a standard local PostgreSQL install. See [Configuration](#configuration) if yours differs.

### 2. Backend dependencies

```powershell
cd backend
python -m venv .venv
.venv\Scripts\activate          # Windows (macOS and Linux: source .venv/bin/activate)
pip install -r requirements.txt
copy .env.example .env          # Windows (macOS and Linux: cp .env.example .env)
```

In `backend/.env`, set the database and `CORS_ORIGINS`:

| Setting | Meaning |
|---|---|
| `PG_HOST`, `PG_PORT` | Where PostgreSQL is |
| `PG_USER`, `PG_PASSWORD` | The database sign-in. Put single quotes around a password with special characters. Do not percent-encode it. |
| `PG_DATABASE` | The database's name |
| `PG_SCHEMA` | `public`, unless the app shares a database with other projects. Then give it its own schema, using lowercase letters, numbers and `_`. Only that schema is used, and `alembic upgrade head` creates it if it is missing. **Changing this later does not move your data:** the app starts with an empty schema. |

You can still use one `DATABASE_URL` instead. **When it is set, all the `PG_` settings are ignored**, so remove it to use them. Settings in the terminal's environment come before the ones in the file. Then run:

```bash
alembic upgrade head
uvicorn app.main:app --reload --port 8000
```

- API documentation: http://localhost:8000/docs (Swagger UI) or http://localhost:8000/redoc
- Check that the API is running: http://localhost:8000/api/v1/health

The first account created takes over the built-in starter account and its boards.

### 3. Frontend

With [nvm-windows](https://github.com/coreybutler/nvm-windows), run `nvm install 20.9.0` and `nvm use 20.9.0`. With nvm on macOS or Linux, run `nvm install` in `frontend/`, which reads `.nvmrc`.

```bash
cd frontend
node --version                  # must be v20.9.0
copy .env.example .env.local    # Windows (macOS and Linux: cp .env.example .env.local)
npm ci
npm run dev
```

Open http://localhost:3000. On Windows, use a path that starts with `D:\` rather than `d:\`.

The development server only accepts connections from your own computer and always uses port 3000, which must be listed in `CORS_ORIGINS`. If another program is using that port, stop that program first.

### Changing the server address

| File | Setting | What it is |
|------|---------|------------|
| `backend/.env` | `PUBLIC_BASE_URL` | The address browsers use for the API. Links to images and files use it, including images already in tasks. |
| `backend/.env` | `CORS_ORIGINS` | The addresses of the web app, separated by commas |
| `frontend/.env.local` | `VITE_API_URL` | The same address as `PUBLIC_BASE_URL`. **It is public, so never put a secret here.** |

Restart the backend after changing its settings. After changing `VITE_API_URL`, build the frontend again, or restart the development server. If it is not set, the app uses port 8000 on the host it was loaded from. An invalid address stops the build.

The backend always reads `backend/.env`, whichever folder it is started from. Environment variables take priority over this file.

## Frontend commands

Run these in `frontend/`:

| Command | What it does |
|---|---|
| `npm ci` | Installs the exact package versions in the lockfile |
| `npm run dev` | Starts the development server |
| `npm run typecheck` | Checks the types |
| `npm run lint` | Checks the code. Warnings also count as failures. |
| `npm test` | Runs the tests |
| `npm run build` | Checks the types and builds the app in `dist/` |
| `npm run preview` | Opens the built app on your computer. **Do not use this in production.** |

There is no `npm start`, because NGINX serves the built app in production. See [Deploying on RHEL 8](docs/RHEL8_DEPLOYMENT.md).

### Columns, recurrence, and the rest
| Method | Path | Description |
|---|---|---|
| `PATCH` | `/columns/{id}` · `/reorder` | Update or reorder a status column. |
| `POST` | `/columns/{id}/archive` · `/restore` | Archive or restore a status. |
| `GET` | `/task-recurrence` · `/{series_id}` | List or read recurring series. |
| `PATCH` | `/task-recurrence/{series_id}` | Edit a series. |
| `POST` | `/task-recurrence/{series_id}/stop` · `/resume` · `/generate` | Series lifecycle. |
| `GET` `POST` | `/notes`, `/notes/{id}` | Notepad CRUD. |
| `GET` `POST` | `/schedule`, `/schedule/{id}` | Schedule entries. |
| `PUT` | `/schedule/{id}/occurrences/{date}` | Mark one occurrence complete. |
| `GET` | `/today` | Today view. |
| `GET` | `/dashboard/summary` | Dashboard counts. |
| `GET` | `/health` | Health check. |

---

## Tests

### Backend

Backend tests **must** use a dedicated database. They never use the app's own database.

Tests require a dedicated database and never fall back to `DATABASE_URL`. `TEST_DATABASE_URL` must point at a different database, which `scripts\setup.ps1` creates for you.

```sql
CREATE DATABASE daily_todo_test;
```

2. Set `TEST_DATABASE_URL` in `backend/.env`. It must be a different database from the one the app uses, even if `PG_SCHEMA` is different:

```
TEST_DATABASE_URL=postgresql://todo:todo@127.0.0.1:5433/daily_todo_test
```

3. Run tests:

```bash
cd backend
.venv\Scripts\python.exe -m pytest -q
```

If `TEST_DATABASE_URL` is missing, or is the app's own database, pytest stops immediately with an error. Test commits are rolled back so they cannot leak into other tests or the development database. Existing development data is never deleted automatically.

The tests also save uploaded files, so set `UPLOAD_DIR` to a temporary folder when you run them.

**Known failure:** `test_every_api_error_message_has_a_code` failed before the migration and still does. See [Upgrade recommendations](docs/UPGRADE_RECOMMENDATIONS.md#4-testing).

### Frontend

```bash
cd frontend
npm run lint
npm test
npm run build
```

## API changes

After changing the API, update its documentation. A backend test fails if you do not:

```bash
cd backend
python scripts/generate_api_docs.py
```

## Documents

People edit documents together over a WebSocket (`/api/v1/live/`), using Yjs in the browser and [pycrdt](https://github.com/y-crdt/pycrdt) in the backend. No other service is needed.

- **After getting this version:** install the backend's `requirements.txt` again (it now includes `pycrdt`), run `alembic upgrade head`, and run `npm ci` in `frontend/`. Back up the database first. Undoing migration `027_docs_live` [deletes data](docs/RHEL8_DEPLOYMENT.md#21-rollback).
- **With NGINX or another proxy:** it must allow WebSocket connections to `/api/v1/live/`. See the [deployment guide](docs/RHEL8_DEPLOYMENT.md#13-nginx-and-https).
- **When adding a kind of block, formatting or block setting** (such as a section's icon): add it to `frontend/src/features/docs/editor/doc-schema.ts` and `backend/app/services/doc_content.py`, and raise `FORMAT_VERSION` in both. Browsers with the old version then ask to be reloaded, instead of deleting blocks that they do not know.
- The messages are described in the [API reference](docs/API_REFERENCE.md#live-document-editing).

## Moving from the Next.js version

- **Rename `NEXT_PUBLIC_API_URL` to `VITE_API_URL`** in `frontend/.env.local` and your build settings. The development server and build stop with an explanation if only the old name is set.
- Use Node.js 20.9.0 instead of 12, and run `npm ci`.
- Use `npm run preview` instead of `npm start` to check a build on your computer. In production, use NGINX instead of the Next.js service.
- The development server no longer accepts connections from other computers.
- `.next`, `.next-dev`, `.swc`, `next-env.d.ts` and `tsconfig.tsbuildinfo` in `frontend/` are no longer used. Git ignores them, and you can delete them.
- Moving from Next.js to Vite did not change the database or existing API behaviour. See the [results](docs/MIGRATION_PLAN.md#8-results) and [rollback steps](docs/RHEL8_DEPLOYMENT.md#21-rollback).
