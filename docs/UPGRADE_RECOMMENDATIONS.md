# Upgrade recommendations

What the move from Next.js 12 on Node.js 12 to Vite 6 on Node.js 20.9.0 improved, and what to do next. **Unless marked as done, nothing here has been implemented.**

## What changed, and why

**A newer version of Node.js does not make the app faster in the browser.** Here, Node.js only runs the development, test and build tools.

| | Before | After | Comes from |
|---|---|---|---|
| Type check | 32 s | 9 s | Newer Node.js and TypeScript, and new settings |
| Lint | 55 s | 26 s | Newer Node.js and ESLint, and different rules |
| Tests | 153 s (352 tests) | 39 s (388 tests) | Newer Node.js and Jest, and less code to convert |
| Build, including type checking | 123 s (also lints) | 60 s (does not lint) | Mainly a different build process. Vite's own part took about 10 s. |
| Download for Home | 623 KB | 618 KB | Build tool, libraries and compression: **about the same** |
| Download for sign-in | 269 KB | 275 KB | **About the same** |
| Critical and high `npm audit` results | 3 | 0 | Next.js was removed, and tools were updated |
| Node.js service in production | Needed | Not needed | Static files instead of a Next.js server |

Each time was measured **once** on the same Windows computer. Other programs were running, so treat the times as a guide. The tools and Node.js changed together, so these numbers cannot show how much each one helped. The downloads were measured through NGINX at compression level 6.

Page speed in the browser (such as Core Web Vitals) was **not measured**, so there is no claim that the app is faster for users.

## Known security issues

`npm audit` on 2026-11-29 found no critical or high issues. It listed 58 moderate results for all packages, 34 of them in packages that can be used in production. They come from **three** problems, because each affected package is counted separately:

| Problem | Where | What to do |
|---|---|---|
| [Tiptap: `mergeAttributes()` and `__proto__`](https://github.com/advisories/GHSA-cp6q-959q-f8rh) | **Production:** the task text editor | It affects 2.x and 3.x versions before 3.30.4, and no 2.x version fixes it. We have **not** checked whether this app can be attacked this way, so do not treat it as a false alarm. Check this first, then plan the move to Tiptap 3 (see [Security](#1-security)). |
| [glob: cancelled searches can continue](https://github.com/advisories/GHSA-3g3m-2fjr-6pw4) | Development only: Jest | Not part of the app users download. Run tests only on code and file patterns you trust. Update it when a version that accepts Node.js 20.9.0 is available. |
| [minimatch: denial of service](https://github.com/advisories/GHSA-g3hv-75wg-m249) | Development only: test and lint tools | Same as above. |

No result has been marked as a false alarm or as an accepted risk. **Do not run `npm audit fix --force`**, because it can install incompatible versions.

Other known risks:

- **Node.js 20.9.0** gets no security fixes. **ESLint 9** is also end of life, and Vite 6.4 gets security fixes only. See [the decision and its risks](MIGRATION_PLAN.md#2-nodejs-version-exactly-2090).
- **Python packages** were not checked for known security problems. This needs a tool such as `pip-audit`.

## How to read the recommendations

- **Complexity:** small (up to 2 days), medium (up to 2 weeks) or large (longer). These are estimates.
- **Risk:** the risk of making the change.
- **Priority:** P1 (do first), P2 (plan it), P3 (when there is a need).
- **Source:** where the improvement comes from: Node.js, React tools (build, test and frontend tools), the backend, app code, or operations.

## 1. Security

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Use a supported Node.js version for builds.** Node.js 24 is supported until April 2028. Production does not need Node.js. | Security fixes for developers and build servers, and access to current tools | Medium | Medium | **P1** | Node.js |
| **Check the Tiptap problem, then move to Tiptap 3.** First check which editor attributes can come from saved task text. Version 3 also affects `@mantine/tiptap`, so check that they work together. Test saved text, images and links. | Fixes the known problem in the text editor | Medium | Medium | **P1** | App code |
| **Limit sign-in attempts and decide who can register.** Anyone who can reach the site can create an account. | Makes it harder to guess passwords or create unwanted accounts | Medium | Medium | **P1** | Backend and operations |
| **Make it safe to set up a new server.** Use a one-time setup code before someone can take over the starter account. | A stranger cannot take over a new server's starter account | Medium | Medium | **P1** | Backend |
| **Check Python packages for security problems,** and update the pinned versions after testing. | Finds known problems in the backend | Small | Low | **P1** | Operations |
| **Clear the cookies when someone signs out.** The session already ends on the server, so the old cookies do not work. The response just does not delete them from the browser. | Cleaner sign-out on shared computers | Small | Low | P2 | Backend |
| **Add a Content Security Policy.** Test it in report-only mode first. It must allow the two colour scripts and the font `onload` code in `index.html`, Mantine's styles, Google Fonts and the API. | Limits the harm from injected scripts | Medium | Medium | P2 | Operations and app code |
| **Scan uploaded files for viruses.** | Safer file sharing | Large | Medium | P2 | Backend and operations |
| **Update ESLint and Vite** after moving to a supported Node.js version. | Supported tools | Medium | Medium | P2 | React tools |

## 2. Build performance

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Cache npm downloads, but not `node_modules`, in CI.** | Faster automated checks | Small | Low | P2 | Operations |
| **Try the latest Vite** after the Node.js upgrade, and measure builds several times with each version. | May shorten build times | Medium | Medium | P3 | React tools |

## 3. Development experience

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Fast updates while developing (done).** Vite shows most changes without reloading the page. The speed difference was not measured. | Quicker feedback for developers | – | – | Done | React tools |
| **Add one command that runs all the checks.** | Fewer missed checks | Small | Low | P2 | Operations |
| **Use one line-ending style** with a `.gitattributes` file. | Fewer Git changes that only affect line endings | Small | Low | P3 | Operations |

## 4. Testing

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Add the missing code for the weekday error.** One backend test already fails because of this. Also add its translations. | All backend tests pass, and the message is translated | Small | Low | **P1** | Backend and app code |
| **Keep browser tests in the project.** The migration tests were temporary and are not in the repository. Start with sign-in, drag and drop, uploads, refreshing pages and the slideshow. Use a separate database. | Finds problems that unit tests cannot see | Medium | Low | **P1** | React tools |
| **Run the backend tests on RHEL 8 with Python 3.11 and PostgreSQL 16.** | Checks the versions used on RHEL 8 before going live. Also plan a move to a supported Python version, because Red Hat ended support for 3.11 on RHEL 8 in May 2026 | Small | Low | **P1** | Backend and operations |
| **Test on RHEL 8:** the service, SELinux, NGINX 1.24, HTTPS, backups and restores. | Finds deployment problems before users do | Medium | Low | **P1** | Operations |
| **Compare screenshots automatically,** with fixed data and fonts. | Finds accidental design changes | Medium | Low | P2 | React tools |
| **Try Vitest,** in a separate project after the Node.js upgrade. The current version does not accept Node.js 20. Jest works, so change only if there is a clear benefit. | Tests could share Vite's settings | Medium | Medium | P3 | React tools |

## 5. Error monitoring

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Collect browser errors,** including the app version. Remove private data such as task text, cookies and tokens. Keep source maps private. | Problems can be found before users report them | Medium | Medium | P2 | App code and operations |
| **Collect backend errors with a request ID.** Remove private data here too. | Easier to find the cause of a user's problem | Medium | Low | P2 | Backend |

## 6. Performance measurement

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Measure Core Web Vitals** (LCP, INP and CLS) for real users, and respect their privacy. | Shows how fast the app feels to users | Medium | Low | P2 | App code |
| **Test with large boards,** for example 500 tasks, on a slow computer and a slow network. | Shows what to improve before changing the code | Small | Low | P2 | App code |
| **Load-test the API,** including the regular notification checks. | Replaces the estimates in [System requirements](SYSTEM_REQUIREMENTS.md) | Medium | Low | P2 | Backend |

## 7. Bundle-size optimization

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Find out what is in the largest files.** Vite warns that the main file is 593 KB (190 KB compressed). A shared file used for tasks is 437 KB (138 KB compressed). | Shows which changes would reduce downloads the most | Small | Low | P2 | React tools |
| **Set size limits in CI.** | Finds large increases before a release | Small | Low | P2 | React tools |

## 8. Code splitting and lazy loading

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Load pages separately (done).** Each page has its own file. After sign-in, the app loads the other pages when the browser is idle. | Keeps the page loading that Next.js provided | – | – | Done | React tools and app code |
| **Load the text editor only when it is needed.** Measure it first. Show a loading message and keep unsaved text safe. | May make boards and sign-in open faster | Medium | Medium | P2 | App code |
| **Do not load pages in advance when the browser asks to save data.** | Uses less mobile data | Small | Low | P3 | App code |

## 9. Asset and image optimization

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Keep the page from waiting for fonts (done).** Text uses other fonts until Google Fonts has loaded. | Sign-in still works when Google Fonts does not respond (tested) | – | – | Done | App code |
| **Host the fonts with the app.** Check the licences, and include only the characters needed. | Better privacy, and the same fonts on private networks | Small | Low | P2 | App code |
| **Create small versions of uploaded images.** Limit image dimensions and processing to protect the server. | Faster boards when tasks have many images | Large | Medium | P2 | Backend and app code |
| **Set browser caching for attachments.** Keep them private and keep checking permissions. | Fewer repeated downloads | Medium | Medium | P3 | Backend |

## 10. Offline or PWA support

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **First find out whether users need to work offline.** Handling changes made by several people is difficult. Storing private data on devices also needs careful design. | Avoids building something nobody needs | Small | Low | P3 | App code |
| **Make the app installable,** without offline data at first. A service worker can keep old files, so test updates carefully. | Can be opened from a desktop or home screen | Medium | Medium | P3 | React tools and app code |

## 11. Accessibility

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Announce page changes (done).** This keeps the screen-reader announcements that Next.js provided. | Screen readers are told which page has opened | – | – | Done | App code |
| **Make draggable board links work as links for screen readers.** dnd-kit gives them the button role, as it did in the old app. Use a separate drag handle or set the link role, and test with a keyboard. | Screen readers announce them correctly | Medium | Medium | P2 | App code |
| **Review the app against WCAG 2.2 AA,** with automated and manual tests. | Finds problems that stop people from using the app | Medium | Low | P2 | App code |

## 12. Real-time updates

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Try Server-Sent Events for notifications and board changes.** Keep the regular checks as a fallback. Check permissions for every event, and test NGINX, connection limits and several API processes. | Team changes appear sooner, possibly with fewer requests | Large | Medium | P3 | Backend and app code |

## 13. Optimistic task ordering

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Review what happens when a move fails.** Test slow networks, quick repeated moves and two people moving the same task. The API already finds outdated moves with `expected_version`. | Task order is clear and correct for everyone | Medium | Medium | P2 | App code |

## 14. API types from FastAPI's OpenAPI schema

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Keep a copy of the OpenAPI schema (done).** A test fails if it is out of date. | API changes are easier to see and review | – | – | Done | Backend |
| **Generate the TypeScript types from `docs/openapi.json`,** one group at a time. Choose a tool that accepts the chosen Node.js version, and check the generated types in CI. | The frontend and API types stay the same | Medium | Low | P2 | React tools |

Generated types do not check data while the app is running. OpenAPI also does not describe the session cookie, `Origin`, CSRF or most errors.

## 15. Automated dependency updates

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Use Dependabot or Renovate** for npm and Python packages. Use small groups, run all checks and have a person review each update. With Node.js 20.9.0, use `npm ci` and keep the engine check on. | Security fixes are noticed sooner | Small | Medium | P2 | Operations |
| **Read the changes before updating `@file-viewer/doc`,** which reads old Word (`.doc`) files in the browser. It is a young project with one maintainer and frequent releases. Version 3.3.4 was reviewed: only its viewer can use the network, and the build leaves the viewer out. Check both again after an update. | Less risk from a package that reads files from other people | Small | Low | P2 | Document import |
| **Review the pinned versions regularly.** `markdown-it` and `typescript-eslint` are kept on older versions because their newer versions bring in packages that do not accept 20.9.0. | Pins are removed when they are no longer needed | Small | Low | P2 | Node.js and React tools |

## 16. CI/CD

The repository has no GitHub Actions setup.

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Check every change automatically:** `npm ci`, lint, tests, build, backend tests with a temporary PostgreSQL database, migrations, the API docs check and security checks. Use an isolated Node.js 20.9.0 machine without production secrets. | Problems are found before they are merged | Medium | Low | **P1** | Operations |
| **Build each version once** and test that same build. Save its checksum and list of packages. Require approval before production. | The version you test is the version you release | Medium | Medium | P2 | Operations |

## 17. Observability

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Add a separate readiness check that also tests the database.** Keep `/health` as it is, and do not show private details. | Monitoring can find database problems | Small | Low | P2 | Backend |
| **Use structured logs** with a request ID, status and time. Do not record passwords, cookies, CSRF tokens or task text. | Makes problems easier to investigate | Medium | Low | P2 | Backend |
| **Monitor** errors, response times, database connections, disk space, backups and certificates. Agree who responds to each alert. | Problems can be found early | Medium | Low | P2 | Operations |

## 18. Caching

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Cache built files for a year, and check `index.html` each time (done).** | Repeat visits download less, and users get new versions | – | – | Done | Operations |
| **Measure before caching any API data.** Never let NGINX or a CDN share private data between users. | Avoids showing private or outdated data | Medium | Medium | P3 | Backend |

## 19. Browser compatibility

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Use one browser list for the whole build (done).** It includes Chrome 103, which was tested. | A future Vite update will not raise the minimum browser versions by itself | – | – | Done | React tools |
| **Test Firefox, Safari, Edge and real phones** before each release. Only Chrome has been tested. | Finds browser-specific problems | Medium | Low | **P1** | React tools |
| **Review the oldest browsers each year,** based on real use and security support. | Balances user needs with safety and maintenance | Small | Low | P3 | App code |

## 20. Future React features

The app still uses React 18.2, as it did before the migration.

| Recommendation | Benefit | Complexity | Risk | Priority | Source |
|---|---|---|---|---|---|
| **Plan React 19 as a separate project.** Check every library, especially Mantine, dnd-kit and Tiptap. | Access to newer features and fixes | Large | Medium | P3 | App code and libraries |
| **Try React Compiler** only if measurements show that components draw too often. | May avoid some unnecessary drawing | Medium | Medium | P3 | React tools |
| **Use `useTransition` or `useDeferredValue`** (already in React 18) if filters or search are slow in real use. | Typing can stay smooth while results update | Small | Low | P3 | App code |

React Server Components need a framework and a server that support them. They do not work in this app, which runs only in the browser.

## Suggested order

1. **Before going live:** check the Tiptap problem, limit registration and sign-in attempts, and test on RHEL 8 with Python 3.11 and PostgreSQL 16. Test Firefox, Safari, Edge and real phones, and check the Python packages.
2. **Next:** fix the failing weekday test and the example test database setting, set up CI, and keep browser tests in the project.
3. **As soon as the 20.9.0 rule allows it:** move the build to Node.js 24, then update Vite and ESLint in a separate change.
4. **After that:** use measurements to decide what else is worth doing.
