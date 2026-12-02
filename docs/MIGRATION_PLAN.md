# Frontend migration plan: Next.js 12 to React + Vite

> **Status on 2026-11-29: the migration is finished and tested, but not committed or deployed.** The project owner chose option F in section 2, exactly Node.js 20.9.0, after seeing the risks. [Results](#8-results) lists what was tested and what was not.

The baseline, inventory and first decisions were written on 2026-11-29, before any source file was changed. This document records the baseline, what the app used from Next.js, the decisions made and the order of work. The backend stays on Python/FastAPI and its API does not change.

## 1. Baseline

Measured on commit `9dc7ace`, Windows 11, 16 logical CPUs, 16 GB RAM.

| Check | Result |
|---|---|
| Runtime | Node.js 12.22.12, npm 6.14.16, Python 3.11.9 |
| TypeScript (`tsc --noEmit`) | Pass |
| Lint | Pass, no warnings |
| Frontend tests | 77 suites, 352 tests, all pass |
| Frontend production build | Pass, 15 static pages |
| Backend tests | 207 pass, **1 fails (see below)** |
| Alembic, empty database to `025_remove_task_recurrence` | Pass |
| `npm audit`, all dependencies | 1 critical (`next`), 2 high, 2 moderate, 1 low |
| `npm audit --omit=dev` | 1 critical (`next`), 1 high, 2 moderate |

Backend tests ran on a throwaway PostgreSQL 17 server with a temporary upload folder. No existing database or uploaded file was used.

### Failures that existed before the migration

- `app/tests/test_error_codes.py::test_every_api_error_message_has_a_code` fails. The message *"Weekdays must be unique values from 0 (Monday) to 6 (Sunday)"* is missing from `backend/app/core/error_codes.py`.
- At the time, the checked-in example (`backend/.env.example`) had a second `DATABASE_URL` where `TEST_DATABASE_URL` should be. This has since been fixed. A `.env` copied from the old one cannot run the backend tests, which refuse to start without a separate test database.

## 2. Node.js version: exactly 20.9.0

**Exactly 20.9.0 is mandatory.** Work stopped when this was confirmed, because it is an unsupported setup. On 2026-11-29, after seeing the risks and alternatives, the project owner replied: "go with option 1, exactly 20.9.0". That is option F below. An earlier draft chose Node.js 24.

**Still needed:** the reason for the requirement, the name of the person accepting the risk, and a date to review it. None of these has been given.

### Risks

| Risk | Details |
|---|---|
| No security fixes | Node.js 20 reached end of life on 2026-04-30. The Node.js security posts of June, July, October and November 2026 fix only versions 22, 24 and 26, and say that end-of-life versions are always affected. |
| Missing Node.js 20 fixes | 20.9.0 is from 2023-10-24. The last Node.js 20 release is 20.20.2 (2026-03-24). Its security release alone fixed two high-severity problems in the 20.x line: CVE-2026-21637 and CVE-2026-21710. This is not a full list. |
| No Red Hat updates | Red Hat retired the RHEL 8 Node.js 20 stream in April 2026. It may not offer exactly 20.9.0, so an exact install needs its own source, checksum check and owner. |
| Older tools | Vite 7 and 8, `@vitejs/plugin-react` 5 and ESLint 10 do not accept 20.9.0. ESLint 9 reached end of life on 2026-08-06. Vite 6.4 gets security patches only. |
| Pinned packages | Some packages must stay on older versions. Any dependency update can bring in one that needs Node.js 20.19 or later, so engine checks must be strict. |

**Where the risk applies:** after the move to Vite, NGINX serves static files, so no Node.js process handles visitors' requests in production. That removes the exposure of a public Node.js server. The risk stays on developers' computers and build servers, where Node.js runs third-party code. It does not make 20.9.0 supported. Staying on Next.js would keep Node.js handling visitors' requests.

### Versions that accept 20.9.0

| Package | Version | Note |
|---|---|---|
| `vite` | 6.4.6 | Security patches only |
| `@vitejs/plugin-react` | 4.7.0 | Version 5 needs 20.19 or later |
| `react-router` | 7.18.7 | Latest version 7 |
| `typescript` | 5.9.3 | |
| `eslint`, `@eslint/js` | 9.39.5 | **End of life** |
| `typescript-eslint` | 8.55.0 | Newer versions bring in `eslint-visitor-keys` 5, which needs 20.19 or later |
| `eslint-plugin-react-hooks` | 7.1.1 | |
| `jest`, `jest-environment-jsdom` | 30.5.2 | |
| `@testing-library/jest-dom` | 6.9.1 | 6.10 needs Node.js 22 |
| `markdown-it` (indirect) | 14.3.3 | Override that keeps the current version. Version 15 brings in `entities` 8, which needs 20.19 or later. |

React, Mantine and Tiptap keep their previous versions.

**What was checked:** npm 10.1.0 on Node.js 20.9.0 created a new lockfile with strict engine checks, and all 743 packages in it accept 20.9.0. `npm ci`, the type check, lint, all tests and the build passed on that version. `npm audit` lists 58 moderate results, which come from three problems. See [Known security issues](UPGRADE_RECOMMENDATIONS.md#known-security-issues).

**Versions that changed:** the first lockfile kept the old production versions, but it was deleted during the work. The project owner then asked for a new one. It updated 22 production packages (including indirect ones) within their allowed ranges, including dnd-kit, React Query and ProseMirror packages. React Router adds three new ones. These updates were part of the browser tests.

### Alternatives

| Option | Security fixes | Trade-off |
|---|---|---|
| **A. Node.js 24 (recommended)** | Until 2028-04-30 | Does not meet the 20.9.0 requirement. Works with current Vite and ESLint. |
| B. Node.js 22 | Until 2027-04-30 | Same, with less time. |
| C. Node.js 20.20.2 | None | Still end of life, but has all the public Node.js 20 fixes. Only possible if "20.9.0" can mean "20.9.0 or later in version 20". Accepts current Vite and ESLint. |
| D. Build on Node.js 24, use 20.9.0 elsewhere | For the build | Production only needs the built files, so this works if the rule covers the server but not the build. |
| E. Paid extended support for Node.js 20 | From the vendor | Costs money, and its version will not be 20.9.0. Not evaluated. |
| **F. Exactly 20.9.0 with the versions above** | None | Meets the requirement. Someone must accept the risks above. |

### Rules for using 20.9.0

1. Record who accepted the risk, why, and when to review it. **(Still needed)**
2. Keep `engines.node` and `.nvmrc` set to `20.9.0`, and `engine-strict=true` in `.npmrc`. (Done)
3. Install with `npm ci` from the lockfile, only on isolated build machines that hold no production secrets.
4. Do not open the Vite development server to the network.
5. Run every check on Node.js 20.9.0 itself, not on a newer version.

Sources: [Node.js release schedule](https://github.com/nodejs/Release), [Node.js end-of-life versions](https://nodejs.org/en/about/eol), [March 2026](https://nodejs.org/en/blog/vulnerability/march-2026-security-releases) and [November 2026](https://nodejs.org/en/blog/vulnerability/november-2026-security-releases) security releases, [RHEL Application Streams life cycle](https://access.redhat.com/support/policy/updates/rhel-app-streams-life-cycle), [Vite releases](https://vite.dev/releases), [ESLint version support](https://eslint.org/version-support/). Package requirements come from the npm registry.

## 3. What the app used from Next.js

| Feature | Used? | Where | Replacement |
|---|---|---|---|
| File-based routes | 13 routes | `src/pages` | Explicit routes in React Router |
| Dynamic routes | 2 | `boards/[boardId]`, `plans/[planId]` | `/boards/:boardId`, `/plans/:planId` |
| Redirect | 1 | `/` to `/today` in `next.config.js` | Route redirect that keeps the query string |
| `next/router` | Yes | `src/lib/navigation.ts` and the two dynamic pages | The same `navigation.ts`, on React Router |
| `next/link` | 11 components | Links use only `href`, styling and refs | A small `Link` that keeps the `href` prop |
| `next/head`, `_app` | Yes | Title, viewport, CSS order, providers | `index.html` and the root layout |
| `_document` | Yes | Fonts, icon, colour-scheme scripts | `index.html` |
| Persistent layout (`getLayout`) | 11 routes | Workspace shell | One parent layout route |
| `next/image`, `next/font`, `next/dynamic`, `next/script` | No | | |
| API routes, middleware | No | | |
| `getServerSideProps`, `getStaticProps`, `getInitialProps` | No | | |
| Per-page code splitting | Automatic | | Lazy routes |
| `NEXT_PUBLIC_API_URL` | Yes | `src/lib/api-client.ts` | `VITE_API_URL`, checked when the app is built |
| `next/jest`, `eslint-config-next` | Yes | Test and lint setup | `@swc/jest` and an ESLint flat config. Accessibility and image rules from `eslint-config-next` are no longer checked, because their plugins do not all support the newer ESLint versions. |

**Conclusion: a client-side app is a safe replacement.** Pages were prerendered, but `I18nProvider` renders nothing until the browser has chosen a language, so the prerendered pages had no visible content. All data already loads in the browser.

### Behaviour Next.js provided that must be kept

1. The workspace shell stays mounted when moving between pages.
2. New pages start at the top, and Back restores the scroll position.
3. `/today/` becomes `/today`.
4. If a page's script is missing after a deployment, the browser loads the page again.
5. Unknown addresses show a "not found" page. **One difference:** NGINX answers them with status 200, not 404, because it cannot know the app's routes.
6. CSS loads in the same order: Tailwind reset, Mantine, then the app.
7. The stored colour scheme is applied before the first paint.

**Three more were missed in this list and found later,** by comparing the old and new apps in a browser. All three were fixed:

8. Screen readers are told when a page changes.
9. The page does not wait for Google Fonts. Next.js added their CSS to each page when it was built.
10. Phones show a highlight when something is tapped. Tailwind 3.4 removes it.

The development server also changed: it only accepts connections from the same computer.

## 4. Dependencies

These changes have been made, with the versions in section 2.

The test assertions are the safety net, so Jest stays. Changing the framework and the test runner together would make failures harder to explain.

| Decision | Packages | Reason |
|---|---|---|
| Keep | React 18.2, Mantine 7.17, TanStack Query, dnd-kit, Day.js, Tiptap 2 | They work with the new tools. Moving to new major versions is separate work. Some packages had smaller updates when the new lockfile was created. |
| Upgrade | TypeScript 5.9, ESLint 9, Jest 30, Testing Library, PostCSS, Autoprefixer, Tailwind 3.4, type packages | The old versions were held back by Node 12. TypeScript 7 is not used: `typescript-eslint` supports versions below 6.1. Tailwind 4 is a separate migration. |
| Add | Vite 6, `@vitejs/plugin-react` 4, React Router 7, `@swc/jest`, `@swc/core`, `typescript-eslint`, `eslint-plugin-react-hooks` | They replace what Next.js provided. |
| Remove | `next`, `eslint-config-next`, `abort-controller`, `babel-loader`, Babel presets, `core-js` and the pins of indirect packages | Only needed for Next.js or Node 12. |

## 5. Browser support

The repository had no Browserslist. Chrome 105 was a deliberate target, shown by `src/test/old-browsers.test.ts` and commit `c16f93d`. **Chrome 103** was also installed on the development computer, and the old app works in it, so 103 became the minimum.

Vite's default target changes between major versions, and Vite 8's starts at Chrome 111. The build therefore uses the `browserslist` in `package.json`: Chrome and Edge 103, Firefox 101, and Safari and iOS 15.4. The Firefox and Safari versions come from Mantine's browser support list. They were not tested.

## 6. Order of work

1. Record the baseline and keep a build of the old app for comparison.
2. Add Vite, the router, `index.html` and the environment check.
3. Replace the Next.js imports, then the test and lint setup.
4. Remove Next.js only after searching for remaining uses.
5. Run every check on the approved Node.js version.
6. Compare the old and new apps in a real browser, using NGINX and a throwaway backend.
7. Write the documentation from what was verified.

## 7. Rollback

The database and existing API behaviour have not changed, so only the frontend needs to be rolled back: go back to the last Next.js release (commit `9dc7ace`), use Node.js 12 and `NEXT_PUBLIC_API_URL`, and restore the old systemd service and NGINX configuration. See [Rollback](RHEL8_DEPLOYMENT.md#21-rollback). Read that version's guide with `git show 9dc7ace:RHEL8_FRONTEND_DEPLOYMENT.md`.

## 8. Results

All frontend checks ran on Windows with the real Node.js 20.9.0.

| Check | Result |
|---|---|
| `npm ci` with strict engine checks | Pass. The lockfile did not change. |
| Type check | Pass |
| Lint | Pass, no warnings |
| Frontend tests | 81 suites, 388 tests, all pass (77 suites and 352 tests before) |
| Production build | Pass |
| Backend tests (Python 3.11.9, PostgreSQL 17.11) | 209 pass, including 2 new ones. **The same 1 test fails as before the migration.** |
| Alembic | All 25 migrations ran on an empty database. No migration files were changed. |
| API documentation | 89 endpoints, generated from the code and checked by a test |
| NGINX rules | Page fallback, `/api`, caching, security headers, compression, 404 for missing files and 413 for large uploads all worked on NGINX 1.30.8 |
| Old and new app, Chrome 158 | 43 of 43 checks pass: text, titles, fonts, background and overflow on 12 pages at 3 screen sizes, plus browser errors and the sidebar link |
| Screenshots | 36 of 36 have no visible differences (pixelmatch threshold 0.1) **when web fonts are blocked**. With fonts, text differs slightly because Google sends newer font files. |
| Browser tests, new app | 37 of 37 pass, three times in a row |
| Same browser tests, old app | All 33 that apply to it pass |
| Chrome 103 | 27 of 27 checks pass across both apps: sign-in, 11 pages and the slideshow |
| Google Fonts not responding | The sign-in page appears in both apps |

The browser tests used the production build, NGINX, the real backend and a temporary database. They covered sign-in, registration and sign-out; CSRF; page addresses, refresh, Back and Forward; creating and editing tasks; dragging tasks and boards; version conflicts; filters, search and the calendar; uploads and downloads; the slideshow at three sizes; language and dark mode; API errors; and missing page files after an update. These test scripts are not in the repository.

### Changes to existing tests

- The sidebar tests now find the board link by its element instead of its role. In real Chrome, dnd-kit gives the link a button role in both apps, but the old test setup did not show this.
- The notepad test no longer expects arguments that only Next.js used.
- Tests use the new file locations. One check of the Next.js configuration now checks the new route list instead.
- The tests for choosing the Next.js build folder were removed with that code.

### What was not tested

- A real RHEL 8 server, including systemd, SELinux, the firewall, HTTPS, backups and restores
- PostgreSQL 16 and NGINX 1.24, which are recommended for RHEL 8, and Python 3.11 on RHEL 8 itself. Python 3.12 was not tested either: permission to download and run it was not given, and the project uses 3.11.
- Firefox, Safari, Edge, real phones and tablets, and real screen readers
- How many users the server can support, and page speed in the browser
- Known security problems in the Python packages
