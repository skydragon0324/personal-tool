# System requirements

Each requirement is marked to show where it comes from:

- **Tested:** used or measured during the move to Vite in November 2026. See the [migration plan](MIGRATION_PLAN.md#8-results).
- **Configured:** set in the code or project settings.
- **Estimate:** a starting point for planning. **It has not been load-tested.**

## End users

### Browsers

The web app is built for the browsers in `browserslist` in [package.json](../frontend/package.json). Vite and Autoprefixer both use this list:

| Browser | Minimum version (configured) | Tested |
|---|---|---|
| Chrome on a computer | 103 | **103 and 158, on Windows** |
| Edge on a computer | 103 | No. It uses the same engine as Chrome, but that is not the same as testing it. |
| Firefox on a computer | 101 | No |
| Safari on a Mac | 15.4 | No |
| Safari on iPhone and iPad | iOS or iPadOS 15.4 | No |
| Chrome on Android | 103 | No. Only phone-sized windows in Chrome on a computer were tested. |

The build converts newer code for these browsers, but **does not add browser features they are missing**. Being on this list does not mean that every feature was tested in that browser.

- **What was tested:** Chrome 158 was used for all the browser tests, and compared with the old app at three screen sizes. In Chrome 103, sign-in worked, all 11 signed-in pages opened without errors, and the slideshow fitted its window. Drag and drop was not tested in Chrome 103.
- **Why Chrome 103:** it was installed on the development computer, and the old app works in it. Mantine, the app's component library, lists support only from Chrome 108, so test Chrome 103 to 107 again after every Mantine update.
- **Recommended:** use one of the latest two stable versions of Chrome, Edge, Firefox or Safari. Test these before each release. Older versions may not get security fixes, even if the app still works in them.
- **Not supported:** Internet Explorer.
- **Screenshots:** this feature needs a supported browser on a computer. See the [user manual](../USER_MANUAL.md).

To change the minimum versions, update `browserslist`, the test in `frontend/config/app-env.test.ts` and this table. Then test the oldest version of each browser.

### Browser settings

- **JavaScript** must be turned on.
- **Cookies:** allow cookies from the app's site. Sign-in uses `life_session`, and the CSRF check uses `life_csrf`. If the API has a different address, allow cookies from that address too. It must be on the same site as the app.
- **CSRF:** users do not need to do anything. Proxies and browser extensions must not remove the cookies, `Origin` or `X-CSRF-Token`.
- **HTTPS:** production needs HTTPS. Browsers also need it for some features, such as notifications and screenshots. They usually make an exception for `localhost`.
- **Site storage (`localStorage`):** saves choices such as language, colours and collapsed sections. Allow it to keep these choices.
- **Notifications:** optional. They need the user's permission and work only while the app is open.

### Screen size

| Screen | Window size | Source |
|---|---|---|
| Phone | 390 × 844 | Tested: every page and the slideshow |
| Tablet | 820 × 1180 | Tested: every page and the slideshow |
| Computer | 1440 × 900 | Tested: every page and the slideshow |
| Best for boards with several statuses | 1280 pixels wide or more | Estimate |

These tests used Chrome windows of each size, not real phones or tablets. On screens narrower than 768 pixels, a menu replaces the sidebar.

### Network

| | Value | Source |
|---|---|---|
| Download for the sign-in page, with an empty cache | About 275 KB | Tested |
| Download for Home or a board, including other pages loaded in advance | About 620 KB | Tested |
| Speed | 1 Mbit/s or more. Use 5 Mbit/s or more if you often use large files. | Estimate |
| Delay (round trip) | Less than 200 ms | Estimate |

The downloads were measured through NGINX with compression level 6. They do not include API data, fonts or attachments. At 1 Mbit/s, the Home download alone takes about 5 seconds.

Fonts come from `fonts.googleapis.com` and `fonts.gstatic.com`. If these are blocked, the app uses other fonts. This was tested for the sign-in page, which still appeared when Google Fonts did not respond. There is no offline mode.

### Attachments

- **Size:** at most 10 MiB per file. This can be changed with `MAX_UPLOAD_BYTES` (configured).
- **Images:** PNG, JPEG, GIF and WebP
- **Documents and other files:** PDF, TXT, Markdown, DOC, DOCX, XLS, XLSX, CSV and ZIP

Both the file name ending and the content type must be allowed. Files are not scanned for viruses. See [File uploads](API_REFERENCE.md#file-uploads).

### Accessibility

- Screen readers are told when a page changes (tested automatically, but not with a real screen reader).
- The slideshow works with the arrow keys and Escape, and its buttons have labels (tested).
- Text is available in English, Simplified Chinese and Russian.
- **Known issue:** screen readers announce a board link in the sidebar as a button when it can be dragged. The old app has the same issue.
- The app has **not** had a full accessibility (WCAG) review. Before making any claims, test it with NVDA or JAWS on Windows, VoiceOver on Apple devices and TalkBack on Android, as well as with a keyboard, zoom and colour contrast checks.

## Development

| Requirement | Version or amount | Source |
|---|---|---|
| Operating system | Windows 11 | Tested |
| | macOS or Linux | Not tested. Check that every tool supports it. |
| Node.js | **Exactly 20.9.0.** It has been end of life since 2026-04-30. [Read the risks](MIGRATION_PLAN.md#2-nodejs-version-exactly-2090). | Configured and tested |
| npm | 10.1.0 or later. 10.1.0 comes with Node.js 20.9.0. | Configured; 10.1.0 tested |
| Python | 3.11.9 | Tested. Python 3.12 has **not** been tested. |
| PostgreSQL | 17.11 for the backend tests and every migration from an empty database | Tested |
| | 16, in Docker Compose | Configured, but not tested during the migration |
| | 13 or later, because a migration uses the built-in `gen_random_uuid()` | Configured; 13 itself was not tested, and is no longer supported |
| Git | A version that still gets updates | Estimate |
| CPU | At least 2 cores, 4 recommended | Estimate. Tests used a computer with 16 logical processors. |
| RAM | At least 8 GB, 16 GB recommended | Estimate. Tests used a computer with 16 GB, but memory use was not measured. |
| Disk | At least 5 GB free, 10 GB recommended, plus uploads and databases | Estimate. `node_modules` used 194 MB, and the built frontend 1.9 MB (tested). |
| Browser tools | Chrome or Edge developer tools. Use another browser too before a release. | Estimate |

Docker is optional. **Do not use a production database for development or tests.** Node.js 20.9.0 no longer gets security fixes, so keep its development server on `localhost`. Do not install packages with it on a computer that holds production secrets.

On Windows, use `D:\` with a capital letter in terminal paths. With the old Next.js version, using `d:\` sometimes loaded React twice and broke the production build. Vite did not have this problem in our tests, but using one form is safer.

## Production servers

**These sizes are estimates.** They assume normal office use, with the API, PostgreSQL and NGINX on one server, and the frontend built on another machine. Measure real use before choosing a size. "Users active at once" means people using the app at the same time, not all registered users.

| | Small | Medium | Larger |
|---|---|---|---|
| Users active at once | Up to 10 | Up to 50 | Up to 200, after load testing |
| CPU, minimum | 2 vCPU | 4 vCPU | 8 vCPU in total |
| CPU, recommended | 2 vCPU | 4–8 vCPU | 12 vCPU or more in total |
| RAM, minimum | 4 GB | 8 GB | 16 GB in total |
| RAM, recommended | 8 GB | 16 GB | 32 GB or more in total |
| System disk, minimum (SSD) | 40 GB | 60 GB | 80 GB for each server |
| System disk, recommended (SSD) | 60 GB | 100 GB | 100 GB for each server |
| Database storage, minimum | 10 GB | 25 GB | 50 GB |
| Database storage, recommended | 20 GB | 50 GB | 100 GB |
| Attachments, to start | 20 GB | 100 GB | 500 GB |
| Backups, to start (on another machine) | 100 GB | 500 GB | 2 TB |
| Network, minimum | 10 Mbit/s | 50 Mbit/s | 200 Mbit/s |
| Network, recommended | 100 Mbit/s | 500 Mbit/s | 1 Gbit/s |
| Setup | One server | One server, or a separate database server | Separate database server. Load-test it and plan for failures. |

### Planning storage and capacity

- **Attachments** usually need the most space. 1,000 files of 2 MB use about 2 GB. 1,000 files of the maximum size (10 MiB) use about 10 GB.
- **Backups:** add the sizes of the database and attachments, and multiply by the number of full backups you keep. Leave extra space for growth and for testing restores.
- **Disk space:** set alerts at 70% and 85% full. PostgreSQL can stop working if the disk is full.
- **Several API servers need more work first:** attachments are stored on the server's own disk, so every API server would need the same shared storage. Adding servers alone does not solve this.
- **Database connections:** each API process can open up to 15 connections with the current settings. Include them all when you set PostgreSQL's connection limit.
- **Notifications:** each open tab checks for new notifications regularly, even in the background. Include these requests in load tests.

### Software

| Component | Requirement | Status |
|---|---|---|
| RHEL | 8.10 | Required by the package versions below. The app has not been tested on it. |
| NGINX | 1.24 | Recommended on RHEL 8. The rules were tested on 1.30.8, not on 1.24. |
| PostgreSQL | 16 | Recommended on RHEL 8. The backend was tested on 17.11, not on 16. |
| Python | 3.11 | Tested with 3.11.9 on Windows, not on RHEL 8. **Red Hat ended support for it on RHEL 8 in May 2026.** |
| Node.js | Not needed on the production server | The build needs exactly 20.9.0 |

**Frontend build machine (estimate):** at least 2 vCPU, 4 GB of RAM and 10 GB of free disk space. We recommend 4 vCPU, 8 GB and 20 GB. It needs access to the npm registry or a trusted internal copy of it. Node.js 20.9.0 for Linux needs glibc 2.28 or later, which RHEL 8 has. **The frontend build has not been tested on RHEL 8.**

See [Deploying on RHEL 8](RHEL8_DEPLOYMENT.md).

**On RHEL 9 (9.6 or later):** NGINX 1.26, PostgreSQL 16 and **Python 3.11**, as on RHEL 8. **Red Hat ended support for Python 3.11 on RHEL 9 in May 2026.** The backend cannot use RHEL 9's system Python 3.9. Offline packages are in `backend/packages/rhel9-python3.11`. See [Deploying on RHEL 9](RHEL9_DEPLOYMENT.md#2-supported-versions).

## Before you choose a server size

1. Create realistic test data, including attachments.
2. Test sign-in, loading boards, search, drag and drop, uploads and notification checks, with the expected number of users plus some extra.
3. Measure response times, errors, CPU, memory, disk use and database connections.
4. Try a backup and a restore while the app is in use.
5. Save the results, and replace the estimates in this document.

## References

- [Node.js release schedule](https://github.com/nodejs/Release)
- [RHEL Application Streams life cycle](https://access.redhat.com/support/policy/updates/rhel-app-streams-life-cycle)
- [Mantine browser support](https://mantine.dev/browser-support)
- [Browserslist](https://browsersl.ist/)
- [PostgreSQL versions](https://www.postgresql.org/support/versioning/)
