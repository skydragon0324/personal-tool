# Deploying on RHEL 9

This guide installs the whole application on RHEL 9: the React frontend, the FastAPI backend and PostgreSQL. For RHEL 8, use [Deploying on RHEL 8](RHEL8_DEPLOYMENT.md). To move from a RHEL 8 server, see [Moving from a RHEL 8 server](#moving-from-a-rhel-8-server).

> **What has been tested**
>
> - **Tested:** the rules in `deploy/nginx` for pages, `/api`, caching, upload size and security headers. They were tested on NGINX 1.30.8 for Windows, with the production build and the real backend. The full TLS server configuration was not tested.
> - **Checked, not installed:** the offline Python packages in `backend/packages/rhel9-python3.11`. A dry-run install for Python 3.11 on Linux x86_64 finds every package.
> - **Not tested:** the commands on an actual RHEL 9 server, the backend on RHEL 9's Python 3.11, the systemd service, SELinux, the firewall, TLS, backups and restores. **Try all of these on a staging server first.**
> - **Python:** this project uses Python 3.11 (tested with 3.11.9), as on RHEL 8. **Red Hat ended support for it on RHEL 9 in May 2026.** See [Supported versions](#2-supported-versions).

Replace `tasks.example.com` and everything in `CAPITAL_LETTERS`. Never put real passwords in Git.

## Contents

1. [Architecture](#1-architecture)
2. [Supported versions](#2-supported-versions)
3. [Before you start](#3-before-you-start)
4. [Packages](#4-packages)
5. [User, folders and permissions](#5-user-folders-and-permissions)
6. [PostgreSQL](#6-postgresql)
7. [Backend](#7-backend)
8. [Database migrations](#8-database-migrations)
9. [Backend service](#9-backend-service)
10. [Build the frontend](#10-build-the-frontend)
11. [Publish the frontend](#11-publish-the-frontend)
12. [SELinux](#12-selinux)
13. [NGINX and HTTPS](#13-nginx-and-https)
14. [Create the first account, then open the firewall](#14-create-the-first-account-then-open-the-firewall)
15. [CORS, cookies, CSRF and proxy headers](#15-cors-cookies-csrf-and-proxy-headers)
16. [Checks](#16-checks)
17. [Logs](#17-logs)
18. [Managing services](#18-managing-services)
19. [Backups](#19-backups)
20. [Updates](#20-updates)
21. [Rollback](#21-rollback)
22. [Troubleshooting](#22-troubleshooting)
23. [Security checklist](#23-security-checklist)

## 1. Architecture

```text
Browser
   |  HTTPS, port 443
   v
NGINX
   |-- /assets/*, pages --> files in /var/www/personal-tool/current
   `-- /api/*           --> FastAPI (uvicorn), 127.0.0.1:8000
       (/api/v1/live/* over WebSocket, for editing documents together)
                               |-- PostgreSQL, 127.0.0.1:5432
                               `-- uploads, /var/lib/personal-tool/uploads
```

**The frontend does not need a Node.js service.** The build creates plain HTML, CSS and JavaScript files, and NGINX sends them to the browser. Node.js is only used to build those files, and does not need to be installed on the production server. Never use `npm run dev` or `npm run preview` in production.

The frontend and API use the same address, which keeps cookies, CORS and CSRF simple.

## 2. Supported versions

RHEL 9 support dates come from [Red Hat's Application Streams life cycle](https://access.redhat.com/support/policy/updates/rhel-app-streams-life-cycle), checked on 2026-12-02.

| Component | Use | Status |
|---|---|---|
| RHEL | 9.6 or later, updated | 9.4 is the first release with PostgreSQL 16, and 9.6 the first with NGINX 1.26 |
| Python | 3.11 | Used by this project and tested with 3.11.9. RHEL 9 installs a later 3.11 patch release, which is compatible. **Red Hat ended support for it on RHEL 9 in May 2026, so do not expect security updates from Red Hat.** |
| PostgreSQL | 16 | Supported on RHEL 9 until May 2029. Backend tests and migrations were run on PostgreSQL 17.11, **not on 16**. Development with Docker Compose uses 16. |
| NGINX | 1.26 | Supported on RHEL 9 until May 2028. The rules were tested on 1.30.8, **not on 1.26**. NGINX 1.24 also works, but is supported only until May 2027. |
| Node.js | Exactly 20.9.0, **build machine only** | **End of life since 2026-04-30.** This version is a project requirement. See [the risks](MIGRATION_PLAN.md#2-nodejs-version-exactly-2090). |

**Python 3.11 and the other choices.** The backend is designed for Python 3.11.9, so this guide uses 3.11. These are the Python versions that RHEL 9 offers:

| Python on RHEL 9 | Supported until | Can this release use it? |
|---|---|---|
| 3.9 (the system Python) | The end of RHEL 9 | **No.** The backend uses newer Python syntax (`str \| None`), which needs 3.10 or later. |
| **3.11** | **Ended May 2026** | **Yes. This guide uses it.** Every package has a ready-made wheel for it. Red Hat no longer gives it security updates. |
| 3.12 | April 2027 | Probably, but the backend has not been tested on it |
| 3.14 (RHEL 9.8 and later) | May 2029 | **No, not yet.** Some pinned packages, such as `psycopg2-binary` 2.9.10, have no wheels for it. They must be upgraded and tested first. |

**Because 3.11 gets no more security updates from Red Hat, plan a move to Python 3.14.** It needs a backend release with newer packages, tests on 3.14, and a new Python environment ([step 7](#7-backend)). Until then, keep the API reachable only through NGINX, as this guide sets it up, and have the risk accepted in writing.

Before going live, run the backend tests on the server's Python 3.11. Use a **separate test database**, never the production one. See [Tests in the README](../README.md#tests).

## 3. Before you start

You need:

- A registered and updated RHEL 9 server (9.6 or later, x86_64), and an account that can use `sudo`. The offline Python packages are for x86_64 only. For aarch64, see [step 7](#7-backend).
- A domain name that points to the server
- A TLS certificate, including its chain, and its private key
- Space for backups on a **different** machine
- A separate build machine for the frontend. It should be isolated, hold no production secrets, and be unreachable from the internet.

See [System requirements](SYSTEM_REQUIREMENTS.md) for server sizes. Keep ports 80 and 443 closed to other people until [step 14](#14-create-the-first-account-then-open-the-firewall).

## 4. Packages

All of these come from RHEL's BaseOS and AppStream repositories:

```bash
sudo dnf update
sudo dnf module list postgresql nginx      # check that streams 16 and 1.26 are available
sudo dnf module enable postgresql:16 nginx:1.26
sudo dnf install postgresql-server postgresql nginx \
  python3.11 python3.11-pip git tar policycoreutils-python-utils
python3.11 --version                       # Python 3.11.x
```

- **Enable the modules before installing.** Without them, RHEL 9 installs its default versions, PostgreSQL 13 and NGINX 1.20.
- **Python 3.11 is a normal package on RHEL 9, not a module.** If `dnf` cannot find it, run `dnf list --showduplicates python3.11` and check that the AppStream repository is enabled. It is installed next to the system's Python 3.9 and does not replace it. Do not change `/usr/bin/python3`, because RHEL's own tools need 3.9.
- If another stream of PostgreSQL or NGINX is already enabled, do not switch to a different one until you have read Red Hat's instructions. **A new major version of PostgreSQL also needs a data upgrade.**

## 5. User, folders and permissions

```bash
# The backend runs as this user, which cannot sign in.
sudo useradd --system --home-dir /opt/personal-tool --no-create-home --shell /sbin/nologin personal-tool

sudo git clone REPOSITORY_URL /opt/personal-tool
sudo git -C /opt/personal-tool checkout RELEASE_TAG

# The only folder the backend may write to
sudo install -d -o personal-tool -g personal-tool -m 0750 /var/lib/personal-tool /var/lib/personal-tool/uploads

# Built versions of the frontend
sudo install -d -o root -g root -m 0755 /var/www/personal-tool /var/www/personal-tool/releases

# Backups
sudo install -d -o root -g root -m 0700 /var/backups/personal-tool
```

| Path | Owner | Who can use it |
|---|---|---|
| `/opt/personal-tool` (code and Python packages) | `root` | The backend can read it but not change it |
| `/opt/personal-tool/backend/.env` | `root:personal-tool`, mode `0640` | The backend can read it. Other users cannot. |
| `/var/lib/personal-tool/uploads` | `personal-tool`, mode `0750` | Only the backend can read and write. NGINX has no access. |
| `/var/www/personal-tool` | `root` | NGINX can read it |
| `/var/backups/personal-tool` | `root`, mode `0700` | Only `root` |

## 6. PostgreSQL

On a **new** server only:

```bash
sudo postgresql-setup --initdb
```

Do not run this if `/var/lib/pgsql/data` already has data. In `/var/lib/pgsql/data/pg_hba.conf`, add this line **above** the other `host` lines, so the app signs in with its password:

```text
host    personal_tool    personal_tool    127.0.0.1/32    scram-sha-256
```

Keep PostgreSQL's default `listen_addresses = 'localhost'`. Then create the database and its user:

```bash
sudo systemctl enable --now postgresql
sudo systemctl reload postgresql
sudo -u postgres psql -c "SHOW password_encryption;"   # must be scram-sha-256

# This asks for a new password. Choose a long random one.
sudo -u postgres createuser --pwprompt --no-superuser --no-createdb --no-createrole personal_tool
sudo -u postgres createdb --owner=personal_tool --encoding=UTF8 --template=template0 personal_tool

# Check the connection. It asks for the password.
psql -h 127.0.0.1 -U personal_tool -d personal_tool -c "SELECT current_user;"
```

## 7. Backend

The Python packages for RHEL 9 are in `backend/packages/rhel9-python3.11`: 40 ready-made wheels for Python 3.11 on x86_64, and a `SHA256SUMS` file. With them, the server needs **no internet access and no compiler**.

**Copy the wheels to the server.** Git ignores `backend/packages/`, so `git clone` does not bring them. On a machine with the same release checked out:

```bash
tar -C backend/packages -czf rhel9-python3.11.tar.gz rhel9-python3.11
sha256sum rhel9-python3.11.tar.gz > rhel9-python3.11.tar.gz.sha256
```

Copy both files to the server, and confirm the SHA-256 value in a trusted way, as for the frontend ([step 10](#10-build-the-frontend)). Then, in the folder with the two files:

```bash
sha256sum -c rhel9-python3.11.tar.gz.sha256 || exit 1
sudo tar --no-same-owner -xzf rhel9-python3.11.tar.gz -C /opt/personal-tool/backend/packages
cd /opt/personal-tool/backend/packages/rhel9-python3.11
sha256sum -c --quiet SHA256SUMS && echo "all wheels OK"
```

Create the Python environment and install the exact package versions, **from that folder only**:

```bash
sudo python3.11 -m venv /opt/personal-tool/venv
sudo /opt/personal-tool/venv/bin/pip install --no-index \
  --find-links /opt/personal-tool/backend/packages/rhel9-python3.11 \
  -r /opt/personal-tool/backend/requirements.txt
sudo /opt/personal-tool/venv/bin/python -c "import fastapi, psycopg2, pycrdt, uvloop; print('packages OK')"
```

- `--no-index` stops pip from downloading anything. If a package is missing, the install stops and names it.
- **If the server can reach PyPI**, you can install without the wheels: `sudo /opt/personal-tool/venv/bin/pip install --only-binary=:all: -r /opt/personal-tool/backend/requirements.txt`. The other packages may then get newer versions than the tested ones.
- **aarch64 servers:** the supplied wheels do not work. Make a set for `manylinux_2_28_aarch64` in the same way. See `backend/packages/rhel9-python3.11/README.md`.
- See that README for how the set was made, and remake it when `requirements.txt` changes.

Create the settings file:

```bash
sudo install -o root -g personal-tool -m 0640 /dev/null /opt/personal-tool/backend/.env
sudoedit /opt/personal-tool/backend/.env
```

```dotenv
PG_HOST=127.0.0.1
PG_PORT=5432
PG_USER=personal_tool
PG_PASSWORD='YOUR_PASSWORD'
PG_DATABASE=personal_tool
PG_SCHEMA=public
PUBLIC_BASE_URL=https://tasks.example.com
CORS_ORIGINS=https://tasks.example.com
ENVIRONMENT=production
COOKIE_SECURE=true
UPLOAD_DIR=/var/lib/personal-tool/uploads
MAX_UPLOAD_BYTES=10485760
SESSION_TTL_DAYS=30
```

| Setting | Meaning |
|---|---|
| `PG_HOST`, `PG_PORT`, `PG_USER`, `PG_DATABASE` | How to connect to PostgreSQL |
| `PG_PASSWORD` | Keep the single quotes. Do not percent-encode the password. If it contains `'` or `\`, put a `\` before each one. |
| `PG_SCHEMA` | `public`, unless the app shares a database with other projects. Do not change it on a server that already has data: the app would start with an empty schema. |
| `DATABASE_URL` | Optional. **Existing servers can keep using it.** When it is set, all the `PG_` settings are ignored. Percent-encode special characters in its password. |
| `PUBLIC_BASE_URL` | The address browsers use for the API, without a slash at the end. File links are made from it. |
| `CORS_ORIGINS` | The exact addresses of the web app, separated by commas. Never use `*`. |
| `ENVIRONMENT` | Always `production`. `development` shows internal error details to users. |
| `COOKIE_SECURE` | Sends the cookies only over HTTPS |
| `UPLOAD_DIR` | Must be the folder in `ReadWritePaths` in the systemd service |
| `MAX_UPLOAD_BYTES` | The largest file allowed. If you raise it, also raise `client_max_body_size` in `personal-tool-locations.conf`. |
| `SESSION_TTL_DAYS` | How many days a sign-in lasts |

Do not set `TEST_DATABASE_URL` in production. Settings in the process's environment take priority over this file.

## 8. Database migrations

Back up any existing database first ([step 19](#19-backups)). Then run:

```bash
cd /opt/personal-tool/backend
sudo -u personal-tool env PYTHONDONTWRITEBYTECODE=1 /opt/personal-tool/venv/bin/alembic upgrade head
sudo -u personal-tool env PYTHONDONTWRITEBYTECODE=1 /opt/personal-tool/venv/bin/alembic current
```

The second command should show `(head)`. For this release, that is `027_docs_live`. `026_docs` and `027_docs_live` add the tables and columns for documents. They do not change tasks or boards. `027_docs_live` keeps every existing page and version, and fills in who wrote and edited each page. **Undoing it deletes data:** see [step 21](#21-rollback).

## 9. Backend service

The service file is [personal-tool-backend.service](../deploy/systemd/personal-tool-backend.service). It runs uvicorn on `127.0.0.1:8000` as `personal-tool`, and only lets it write to the upload folder and its own temporary files.

```bash
sudo install -m 0644 /opt/personal-tool/deploy/systemd/personal-tool-backend.service /etc/systemd/system/
sudo systemd-analyze verify /etc/systemd/system/personal-tool-backend.service

# Let systemd start programs from the Python environment (SELinux)
sudo semanage fcontext -a -t bin_t '/opt/personal-tool/venv/bin(/.*)?'
sudo restorecon -Rv /opt/personal-tool/venv/bin

sudo systemctl daemon-reload
sudo systemctl enable --now personal-tool-backend
curl -fsS http://127.0.0.1:8000/api/v1/health       # {"status":"ok"}
```

It uses one worker process. **Keep one if you use documents.** With more, edits are still saved and combined through the database, but people only see each other's names and cursors when they are connected to the same worker, and they see each other's edits a little later. Before adding more with `--workers`, also check the server's memory and PostgreSQL's connection limit. Each worker can open up to 15 connections with the app's current settings.

## 10. Build the frontend

Do this on the **build machine**, not on the production server. Download Node.js 20.9.0 and check the file:

```bash
curl -fsSLO https://nodejs.org/dist/v20.9.0/node-v20.9.0-linux-x64.tar.xz
echo "9033989810bf86220ae46b1381bdcdc6c83a0294869ba2ad39e1061f1e69217a  node-v20.9.0-linux-x64.tar.xz" | sha256sum -c -
```

This SHA-256 value comes from nodejs.org's `SHASUMS256.txt`. A checksum from the same website does not prove who created the file, so also check the signature by following [Node.js's instructions](https://github.com/nodejs/node#verifying-binaries). Continue only if both checks pass:

```bash
mkdir -p "$HOME/node-20.9.0"
tar -xJf node-v20.9.0-linux-x64.tar.xz -C "$HOME/node-20.9.0" --strip-components=1
export PATH="$HOME/node-20.9.0/bin:$PATH"
node --version                                     # v20.9.0
npm --version                                      # 10.1.0
```

Check out **the same release** as the server, then build it:

```bash
cd personal-tool/frontend
npm ci                                             # stops if a package does not accept Node.js 20.9.0
npm run lint
npm test
VITE_API_URL=https://tasks.example.com npm run build

RELEASE=$(date -u +%Y%m%d%H%M%S)-$(git rev-parse --short HEAD)
tar -C dist -czf "personal-tool-frontend-$RELEASE.tar.gz" .
sha256sum "personal-tool-frontend-$RELEASE.tar.gz" > "personal-tool-frontend-$RELEASE.tar.gz.sha256"
```

- `VITE_API_URL` must be the same address as `PUBLIC_BASE_URL`. It becomes part of the public files, so **never put a secret in it**. If it changes, build again.
- The build also checks types. It stops if the address is not valid, or if only the old `NEXT_PUBLIC_API_URL` is set.
- **Always set `VITE_API_URL` for production.** Without it, the app looks for the API on port 8000, which is not public.

Copy both files to the server. Use a trusted way to confirm the SHA-256 value. If someone can change both files, the checksum will not reveal it.

## 11. Publish the frontend

Each version gets its own folder, and the `current` link points to the one in use. On the server, in the folder with the two copied files:

```bash
RELEASE=THE_RELEASE_NAME
sha256sum -c "personal-tool-frontend-$RELEASE.tar.gz.sha256" || exit 1

TARGET=/var/www/personal-tool/releases/$RELEASE
sudo install -d -o root -g root -m 0755 "$TARGET"
sudo tar --no-same-owner --no-same-permissions -xzf "personal-tool-frontend-$RELEASE.tar.gz" -C "$TARGET"
sudo chmod -R u=rwX,go=rX "$TARGET"
sudo restorecon -Rv "$TARGET"
sudo test -f "$TARGET/index.html" || exit 1

# Switch to this version in one step
sudo ln -s "releases/$RELEASE" /var/www/personal-tool/current.new
sudo mv -T /var/www/personal-tool/current.new /var/www/personal-tool/current
```

`exit 1` closes an interactive shell, so you may prefer to put these commands in a script. NGINX does not need a restart. Keep at least the previous version so you can go back to it.

## 12. SELinux

Keep SELinux on (`getenforce` should show `Enforcing`).

```bash
# Let NGINX connect to FastAPI
sudo setsebool -P httpd_can_network_connect 1

# NGINX should be able to read the frontend
ls -Zd /var/www/personal-tool /var/www/personal-tool/releases/*    # should show httpd_sys_content_t
```

If the type is different, run `sudo restorecon -Rv /var/www/personal-tool`. **Do not give the upload folder a web content type**, because NGINX must not read it. This setting lets NGINX make any network connection, so use a narrower policy if your security rules require one. If something is blocked, find out why ([step 22](#22-troubleshooting)) instead of turning SELinux off.

## 13. NGINX and HTTPS

Copy the configuration files:

```bash
sudo install -d -m 0755 /etc/nginx/snippets
sudo install -m 0644 /opt/personal-tool/deploy/nginx/personal-tool-locations.conf /etc/nginx/snippets/
sudo install -m 0644 /opt/personal-tool/deploy/nginx/personal-tool-headers.conf   /etc/nginx/snippets/
sudo install -m 0644 /opt/personal-tool/deploy/nginx/personal-tool.conf           /etc/nginx/conf.d/
sudo vi /etc/nginx/conf.d/personal-tool.conf        # set the domain name and certificate paths
```

Put the certificate and its chain in `/etc/pki/tls/certs/`, and the private key in `/etc/pki/tls/private/`. The key should be owned by `root` with mode `0600`:

```bash
sudo chown root:root /etc/pki/tls/private/tasks.example.com.key
sudo chmod 0600 /etc/pki/tls/private/tasks.example.com.key
sudo restorecon -v /etc/pki/tls/certs/tasks.example.com.fullchain.pem /etc/pki/tls/private/tasks.example.com.key
sudo nginx -t
sudo systemctl enable --now nginx
sudo systemctl reload nginx
```

| Address | What NGINX does |
|---|---|
| `/api/...` | Sends the request to FastAPI and keeps the full path. Uploads can be up to 11 MB, which leaves room for a 10 MiB file and the rest of the form. |
| `/api/v1/live/...` | Sends the WebSocket connection for editing documents to FastAPI, and keeps it open. **Without this rule, document pages never load.** |
| `/assets/...` | Sends the built file, which browsers can keep for a year. **A missing file returns 404, not `index.html`.** Open tabs need this to find out that a new version is available. |
| `/index.html` and app pages | Sends `index.html`, which browsers check for changes each time. This is the **SPA fallback**: it makes `/boards/<id>` work when someone opens or refreshes it. |
| Other files, such as `/favicon.ico` | Sends the file |
| `http://...` | Redirects to HTTPS |

- **Unknown pages:** NGINX returns status 200, and the app shows its "not found" page. NGINX does not know which pages the app has.
- **Attachments:** these go through `/api/`, so FastAPI can check who may open them. **Never use `root` or `alias` to serve the upload folder.**
- **API documentation:** `/docs`, `/redoc` and `/openapi.json` are not public.
- **`http2`:** the supplied file uses `listen 443 ssl http2;`, the NGINX 1.24 setting. NGINX 1.26 still accepts it, but `nginx -t` warns that it is deprecated. To remove the warning on 1.26, change both `listen 443` lines to `listen 443 ssl;` and `listen [::]:443 ssl;`, and add `http2 on;` below them. Do not do this on 1.24, which does not recognise `http2 on;`.
- **TLS and RHEL 9's crypto policy:** RHEL 9's `DEFAULT` policy does not accept certificates signed with SHA-1, or RSA keys shorter than 2048 bits. Check with `update-crypto-policies --show`, and use a certificate that meets the policy. Do not lower the policy to `LEGACY`.
- **Other sites:** the HTTP redirect handles `tasks.example.com`, and also any name not covered by another site on port 80 if it is the default there. Check this if the server has other sites.
- **Certificates:** use your organisation's certificate process or another trusted provider. Renew certificates before they expire and reload NGINX afterwards. Set up an expiry alert, and test the renewal.
- **HSTS:** this tells browsers to use only HTTPS. Turn it on only after HTTPS and renewals work reliably, because it is hard to undo. Add it to `personal-tool-headers.conf`, starting with a short time: `add_header Strict-Transport-Security "max-age=300" always;`

## 14. Create the first account, then open the firewall

> **Important:** the first person to register takes over the built-in starter account and any boards it has. Create your own account **before** anyone else can reach the server. Skip this if the database already has your accounts.

On the server, put the new account's details in a private file:

```bash
sudo install -m 0600 /dev/null /root/first-account.json
sudoedit /root/first-account.json
```

```json
{ "display_name": "YOUR NAME", "login_id": "YOUR_LOGIN_ID", "password": "A_LONG_PASSWORD", "timezone": "UTC" }
```

```bash
sudo curl -sS -o /dev/null -w '%{http_code}\n' http://127.0.0.1:8000/api/v1/auth/register \
  -H 'Origin: https://tasks.example.com' -H 'Content-Type: application/json' \
  --data @/root/first-account.json                  # 201 means the account was created
sudo rm -f /root/first-account.json
```

If you do not get `201`, find out why before opening the firewall. Then open only the web ports:

```bash
sudo firewall-cmd --permanent --add-service=http
sudo firewall-cmd --permanent --add-service=https
sudo firewall-cmd --reload
sudo firewall-cmd --list-all
```

**Do not open ports 3000, 5432 or 8000.** Also check any cloud or network firewalls. Anyone who can reach the site can register, and there is no limit on sign-in attempts. If that is not acceptable, allow only your own network or VPN, or add limits in NGINX and test them.

## 15. CORS, cookies, CSRF and proxy headers

- **Use one address:** `VITE_API_URL`, `PUBLIC_BASE_URL` and `CORS_ORIGINS` should all be `https://tasks.example.com`.
- **Origin:** requests that change data, as well as sign-in and registration, must have an `Origin` listed in `CORS_ORIGINS`, even when the app and API use the same address. The scheme, name and port must match exactly.
- **CSRF:** after sign-in, changes also need the `X-CSRF-Token` header. The app adds it, and NGINX passes it on by default.
- **Cookies:** they use `SameSite=Lax` and have no `Domain`. The app reads the CSRF token from sign-in or `/auth/csrf`. It can also read it from its cookie, but only when the app and API use the same host name.
- **HTTP:** with `COOKIE_SECURE=true`, sign-in does not stay active over plain HTTP.
- **Proxy headers:** NGINX sends `Host`, `X-Real-IP`, `X-Forwarded-For` and `X-Forwarded-Proto`. uvicorn trusts the forwarded address and scheme only when they come from `127.0.0.1`. If there is another proxy in front of NGINX, set up its trusted addresses too. Otherwise, the logs show that proxy's address.

If the app and API must use different addresses, set `VITE_API_URL` and `PUBLIC_BASE_URL` to the API's address, and `CORS_ORIGINS` to the app's address. Both must use HTTPS and belong to the same site, for example `tasks.example.com` and `api.example.com`. Otherwise, `SameSite=Lax` stops the app's API requests from including the session cookie. Test this setup thoroughly, because it was not part of the tests for this guide.

## 16. Checks

On the server:

```bash
curl -fsS http://127.0.0.1:8000/api/v1/health        # the API is running
sudo -u postgres pg_isready                          # PostgreSQL accepts connections
sudo nginx -t
```

`/api/v1/health` **does not check the database**. Signing in does.

From another computer:

```bash
SITE=https://tasks.example.com
curl -fsS "$SITE/api/v1/health"                                         # {"status":"ok"}
curl -sS -o /dev/null -w '%{http_code}\n' "$SITE/boards/example"        # 200: SPA fallback
curl -sS -o /dev/null -w '%{http_code}\n' "$SITE/assets/missing.js"     # 404
curl -sS -o /dev/null -w '%{http_code}\n' "$SITE/api/v1/auth/me"        # 401: not signed in
curl -sSI "$SITE/" | grep -i cache-control                              # no-cache
curl -sSI http://tasks.example.com/ | grep -i location                  # https://tasks.example.com/
```

In a browser:

1. Sign in, refresh the page, then sign out and sign in again.
2. Create, edit and move a task. Refresh the page to check that the changes were saved.
3. Move a board into a folder.
4. Upload an image and a document. Open both, and try the image slideshow.
5. Open a board's address directly in a new tab, then refresh it.
6. Try the filters, search, calendar and reports.
7. Open a board that you share with another user. In its **Documents** tab, create a document and type in it until it says **Saved**. Open the same page as that user in another browser. Check that each of you sees the other's name and typing.
8. Check the app on a phone.
9. Look for errors in the browser's developer tools.

## 17. Logs

```bash
sudo journalctl -u personal-tool-backend -f
sudo journalctl -u personal-tool-backend --since "1 hour ago"
sudo tail -f /var/log/nginx/access.log /var/log/nginx/error.log
```

- **Backend:** the logs go to the systemd journal. To keep them after a restart, create `/var/log/journal`, then run `sudo systemctl restart systemd-journald`. To limit their size, set, for example, `SystemMaxUse=1G` in `/etc/systemd/journald.conf`.
- **NGINX:** RHEL's package includes log rotation. Check it with `sudo logrotate --debug /etc/logrotate.d/nginx`.
- **PostgreSQL:** check the rotation settings, such as `log_filename` and `log_truncate_on_rotation`, in `postgresql.conf`.
- Logs can contain IP addresses and private data, including search text in addresses. Limit who can read them and how long they are kept.
- Set up alerts for stopped services, `5xx` errors, low disk space, failed backups and certificates that will expire soon.

## 18. Managing services

| Task | Command |
|---|---|
| Check the status | `sudo systemctl status personal-tool-backend nginx postgresql` |
| Start, stop or restart the API | `sudo systemctl start personal-tool-backend` (or `stop`, `restart`) |
| Apply NGINX changes | `sudo nginx -t && sudo systemctl reload nginx` |
| Check that services start with the server | `sudo systemctl is-enabled personal-tool-backend nginx postgresql` |

Restart the API after changing its code or `.env`. After changing its service file, first run `sudo systemctl daemon-reload`. Publishing a new frontend version does not need a restart.

## 19. Backups

Back up the database **and** the uploaded files together. Stop the API first, so that the two match:

```bash
set -o pipefail
umask 077
STAMP=$(date -u +%Y%m%d%H%M%S)
DIR=/var/backups/personal-tool

sudo systemctl stop personal-tool-backend
sudo -u postgres pg_dump --format=custom personal_tool | sudo tee "$DIR/database-$STAMP.dump" > /dev/null && echo "database saved"
sudo tar -C /var/lib/personal-tool -czf "$DIR/uploads-$STAMP.tar.gz" uploads && echo "uploads saved"
sudo systemctl start personal-tool-backend

# Check that the files can be read
sudo cat "$DIR/database-$STAMP.dump" | sudo -u postgres pg_restore --list > /dev/null && echo "database backup can be read"
sudo tar -tzf "$DIR/uploads-$STAMP.tar.gz" > /dev/null && echo "uploads backup can be read"
```

**Continue only if you see all four messages.** The new files are private if `sudo` keeps the shell's `umask`, and their folder is private in any case. Copy the backups, encrypted, to another machine. Keep a separate encrypted copy of `.env` and the TLS private key.

Set up regular backups, decide how long to keep them, and **regularly practise restoring them to a separate server**. Being able to read a backup file does not prove that it can be restored.

## 20. Updates

Users cannot use the app during a full update, so choose a quiet time.

1. Read the release notes and check whether there are new migrations. Try the update on a staging server.
2. Record the version now in use: `git -C /opt/personal-tool rev-parse HEAD` and `readlink /var/www/personal-tool/current`.
3. Build and test the new frontend ([step 10](#10-build-the-frontend)), and copy it to the server.
4. Make a new backup ([step 19](#19-backups)).
5. Update the backend, stopping if a command fails:

   ```bash
   sudo systemctl stop personal-tool-backend
   sudo git -C /opt/personal-tool fetch --tags
   sudo git -C /opt/personal-tool checkout NEW_RELEASE_TAG
   # Copy the release's rhel9-python3.11 wheels first, as in step 7
   sudo /opt/personal-tool/venv/bin/pip install --no-index \
     --find-links /opt/personal-tool/backend/packages/rhel9-python3.11 \
     -r /opt/personal-tool/backend/requirements.txt
   cd /opt/personal-tool/backend
   sudo -u personal-tool env PYTHONDONTWRITEBYTECODE=1 /opt/personal-tool/venv/bin/alembic upgrade head
   sudo restorecon -Rv /opt/personal-tool/venv/bin
   sudo systemctl start personal-tool-backend
   curl -fsS http://127.0.0.1:8000/api/v1/health
   ```

6. Compare the files in `deploy/` with the ones in use. Copy any changes, but keep your domain name and certificate paths. If the service file changed, run `daemon-reload` and restart the service. Run `nginx -t` before reloading NGINX.
7. Publish the frontend ([step 11](#11-publish-the-frontend)).
8. Run the [checks](#16-checks).

If someone already has the app open, it may ask for an old file that no longer exists. NGINX returns 404, and the app reloads the page to get the new version. To prevent endless reloads, it does this automatically at most once every 10 seconds, then shows a **Reload the page** button. **Unsaved changes on that page can be lost.** If the new API does not work with the old frontend, ask users to save their work and reload.

Edits to documents are different: they are kept in the browser until the server has saved them. They survive the update, and are saved when the page connects again.

### Updating to live documents (migration `027_docs_live`)

This update needs all four of these, or documents will not open:

1. **The new Python package, `pycrdt`.** The `pip install` command in step 5 installs it. `backend/packages/rhel9-python3.11` includes it.
2. **The migration**, with `alembic upgrade head`. Back up the database first.
3. **The new NGINX rule for `/api/v1/live/`**, in `personal-tool-locations.conf`. Copy the file to `/etc/nginx/snippets/`, then run `sudo nginx -t && sudo systemctl reload nginx`. If you have another proxy in front of NGINX, it must also allow WebSocket connections.
4. **The new frontend, published straight after the backend.** Both must have the same version of the document format (now 3). While they differ, documents cannot be edited, and the app asks people to reload. Browser tabs that are still open with the old version must be reloaded too. This way, an old version can never remove blocks or icons that it does not know.

`CORS_ORIGINS` must include the exact address people use, because live connections are only accepted from there.

Ask people to finish editing documents and check that they say **Saved** before the update. Edits from the old version that were not saved go in the page's **History** the next time that person opens the page in the same browser.

### Moving from a RHEL 8 server

Do not upgrade the RHEL 8 server in place. Set up a new RHEL 9 server, copy the data to it, then switch the domain name. The old server stays as it is, so you can go back to it.

1. **Use the same release on both servers.** If the RHEL 8 server runs the old Next.js frontend, first move it to this version with [the RHEL 8 guide](RHEL8_DEPLOYMENT.md#moving-an-existing-server-from-nextjs-to-this-version).
2. **Set up the RHEL 9 server** with steps 3 to 13 of this guide, with these differences:
   - In step 6, create the database and its user, but leave the database **empty**.
   - **Skip step 8 for now**, because the restored database already has its tables.
   - **Skip step 14.** The accounts come from the old server. Keep the firewall closed.
3. **Stop the old server and back it up.** Users cannot use the app from now until the switch. On the RHEL 8 server, make a backup as in [step 19](#19-backups). Leave its API **stopped**, so nothing changes after the backup.
4. **Copy the backup** (`database-STAMP.dump` and `uploads-STAMP.tar.gz`) to the new server in an encrypted way, for example with `scp`. Compare their `sha256sum` values on both servers.
5. **Restore the database** on the RHEL 9 server, with its API stopped:

   ```bash
   sudo cat database-STAMP.dump | \
     sudo -u postgres pg_restore --exit-on-error --no-owner --role=personal_tool --dbname=personal_tool
   cd /opt/personal-tool/backend
   sudo -u personal-tool env PYTHONDONTWRITEBYTECODE=1 /opt/personal-tool/venv/bin/alembic upgrade head
   sudo -u personal-tool env PYTHONDONTWRITEBYTECODE=1 /opt/personal-tool/venv/bin/alembic current   # (head)
   ```

   A dump from PostgreSQL 16 or an older version can be restored into PostgreSQL 16. A dump from a newer version cannot be.

6. **Restore the uploads:**

   ```bash
   sudo tar --no-same-owner -xzf uploads-STAMP.tar.gz -C /var/lib/personal-tool
   sudo chown -R personal-tool:personal-tool /var/lib/personal-tool/uploads
   sudo chmod -R u=rwX,g=rX,o= /var/lib/personal-tool/uploads
   sudo restorecon -Rv /var/lib/personal-tool
   ```

7. **Check `.env`.** Use the old values for `PUBLIC_BASE_URL`, `CORS_ORIGINS` and `UPLOAD_DIR`. Use the **new** database password from step 6. Copy the TLS certificate and key as in [step 13](#13-nginx-and-https).
8. **Start and test before switching.** Start the API. From another computer, run the [checks](#16-checks) against the new server without changing DNS, for example with `curl --resolve tasks.example.com:443:NEW_SERVER_IP`. Sign in with an existing account, and open an uploaded file and a document.
9. **Switch.** Open the firewall as in step 14, then point the domain name at the new server. Disable the old API with `sudo systemctl disable personal-tool-backend`, so it cannot start again by mistake. Keep the old server and its data until the new one has worked for some time.

## 21. Rollback

**Frontend only:** point `current` at the previous version. The old frontend must work with the API now in use.

```bash
PREVIOUS=THE_PREVIOUS_RELEASE_NAME
sudo test -f "/var/www/personal-tool/releases/$PREVIOUS/index.html" || exit 1
sudo ln -s "releases/$PREVIOUS" /var/www/personal-tool/current.new
sudo mv -T /var/www/personal-tool/current.new /var/www/personal-tool/current
```

**Backend, if the update had no migrations:** stop the API, check out the previous release, install its `requirements.txt`, run `restorecon` as in step 20, and start the API. Publish the matching frontend too, then run the checks.

**Backend, if the update had migrations:** do not run `alembic downgrade` unless it was tested for this release, because it can delete data. The safest way is usually to restore the database **and** uploads from the same backup. **This loses everything added or changed since that backup**, so get approval first. Back up the current data before you start, and restore to a *new* database. For example, with the API stopped:

```bash
sudo -u postgres createdb --owner=personal_tool --encoding=UTF8 --template=template0 personal_tool_restored
sudo cat /var/backups/personal-tool/database-STAMP.dump | \
  sudo -u postgres pg_restore --exit-on-error --no-owner --role=personal_tool --dbname=personal_tool_restored
```

Check the restored data. Extract the matching uploads to a new folder and check its owner, mode and SELinux type. Update `PG_DATABASE` (or `DATABASE_URL`, if you use it) and add a matching line to `pg_hba.conf`. For the uploads, either update both `UPLOAD_DIR` and `ReadWritePaths`, or rename the folders without deleting any. Check out the matching code, start the API and run the checks. Keep the old database and files until everything works. **Practise this on a separate server before you need it.**

**Documents (`027_docs_live`):** its downgrade was tested on a copy of test data. It kept every page, its text, and the versions that were there before. **It deletes everything that was added with it:** synced blocks (and what is written in them), templates, icons, covers, subtitles, page styles, protection, wiki labels, contributors, the passages and assignees of comments, and links between tasks and pages that were made by hand. The previous version of the app also **cannot show columns, toggles, banners and the other new blocks, and may remove them from a page when someone edits it**. So restore the backup instead, unless no one has used the new features yet.

**Back to the RHEL 8 server, after a move:** point the domain name back at the old server and start its API. **Anything added or changed on the RHEL 9 server since the switch is lost.** To keep it, back up the RHEL 9 server and restore that backup on the old one, as in [Moving from a RHEL 8 server](#moving-from-a-rhel-8-server). Both servers must run the same release.

**Back to Next.js:** this is possible only on RHEL 8. See [the RHEL 8 guide](RHEL8_DEPLOYMENT.md#21-rollback).

## 22. Troubleshooting

| Problem | What to check |
|---|---|
| **502 Bad Gateway** | Is the API running? Check `systemctl status personal-tool-backend`, its logs and `curl http://127.0.0.1:8000/api/v1/health`. If it works locally, check `getsebool httpd_can_network_connect`. |
| **`pip install` says `No matching distribution found`** | Check that the environment uses Python 3.11 (`/opt/personal-tool/venv/bin/python --version`) and that the server is x86_64 (`uname -m`). Check that the wheel folder matches this release's `requirements.txt`. |
| **`nginx -t` warns that `listen ... http2` is deprecated** | This is harmless on NGINX 1.26. To remove it, see [step 13](#13-nginx-and-https). |
| **The API does not start (`203/EXEC`)** | Check that `/opt/personal-tool/venv/bin/uvicorn` exists, and its SELinux type ([step 9](#9-backend-service)) |
| **The API does not start (`226/NAMESPACE`)** | Check that the folder in `ReadWritePaths` exists |
| **Access denied** | Run `sudo ausearch -m AVC -ts recent` and `ls -Z`. Fix the file's type or use the right setting. Do not create a rule from `audit2allow` without understanding what it allows. |
| **Refreshing a page returns 404** | The SPA fallback is missing. Check `location /` in the NGINX configuration. |
| **Blank page, or scripts with the wrong type (`text/html`)** | Check that the whole version was copied, and that a missing `/assets/` file returns 404 |
| **Document pages keep loading, or always say Offline** | Check that NGINX has the `/api/v1/live/` rule with its `Upgrade` and `Connection` lines, and that any other proxy allows WebSocket connections. In the API's environment, `python -c "import websockets, pycrdt"` must work. |
| **A document says the server doesn't accept live editing from this address** | `CORS_ORIGINS` must exactly match the address in the browser. Restart the API after changing it. |
| **403 Forbidden for pages** | Check the folder permissions, where `current` points, and the SELinux types |
| **The browser uses the wrong API address, or port 8000** | `VITE_API_URL` was wrong or missing. Build and publish the frontend again. |
| **The build says `NEXT_PUBLIC_API_URL` is no longer used** | Rename it to `VITE_API_URL` |
| **`npm ci` stops with `EBADENGINE`** | Use Node.js 20.9.0 and npm 10.1.0 or later. Do not turn off `engine-strict`. |
| **`403 invalid_origin`** | `CORS_ORIGINS` must exactly match the address in the browser. Restart the API after changing it. |
| **`403 csrf_failed`** | Reload the page. Check that another proxy is not removing cookies or `X-CSRF-Token`. |
| **Sign-in works, but the next page asks you to sign in again** | Use HTTPS. Check `COOKIE_SECURE`, the cookies in the browser, and whether the app and API are on the same site. |
| **Images and files do not open** | Check `PUBLIC_BASE_URL`, then the upload folder and its permissions |
| **413 when uploading** | If the response is HTML, check `client_max_body_size` in NGINX. If it is JSON, check `MAX_UPLOAD_BYTES`. |
| **Database sign-in fails** | Check the `PG_` settings. If `DATABASE_URL` is also set, only that is used, and its password must be percent-encoded. Then check the order of the lines in `pg_hba.conf` |
| **The new version does not appear** | Check `readlink /var/www/personal-tool/current`, then reload the page. `index.html` must have `Cache-Control: no-cache`. |
| **Fonts look different** | The browser could not reach Google Fonts. The app still works, with other fonts. |

## 23. Security checklist

- [ ] RHEL, NGINX, PostgreSQL and Python are supported and updated, and the backend tests pass on the server's Python 3.11.
- [ ] Someone has accepted in writing that Red Hat no longer updates Python 3.11, and a date is set to move to Python 3.14.
- [ ] Your own account was created before the server became public.
- [ ] You have decided who may register, and how sign-in attempts are limited.
- [ ] Only ports 80 and 443, and controlled SSH access, are open. Ports 3000, 5432 and 8000 are closed.
- [ ] HTTPS works, HTTP redirects to it, and certificate renewal has been tested.
- [ ] `ENVIRONMENT=production`, `COOKIE_SECURE=true`, and `CORS_ORIGINS` has only your own addresses.
- [ ] `.env` has mode `0640`, the TLS key has mode `0600`, and no secrets are in Git, logs or `VITE_` settings.
- [ ] The database user is not a superuser and has its own strong password.
- [ ] The API runs as `personal-tool` and can write only to the upload folder and its own temporary files.
- [ ] SELinux is enforcing, and NGINX cannot read the uploads.
- [ ] You have decided whether uploaded files need a virus scan, because the app does not scan them.
- [ ] Backups are encrypted and stored on another machine, and restoring them has been tested.
- [ ] Logs are rotated, access to them is limited, and alerts work.
- [ ] Someone has accepted the Node.js 20.9.0 risks in writing. Node.js is used only on an isolated build machine without production secrets, and a date is set to review this.
- [ ] `npm audit` results have been reviewed for this release. See [known issues](UPGRADE_RECOMMENDATIONS.md#known-security-issues).
