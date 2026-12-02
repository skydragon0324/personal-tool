# TypeScript and JavaScript: comparison and recommendation

## 1. Executive summary

The frontend is written in TypeScript: about 34,000 lines, including tests, when the migration to Vite began. **We recommend keeping TypeScript.**

- TypeScript is JavaScript with types, which describe what each value may contain. Tools use them to find many mistakes before the app is released.
- **Browsers run JavaScript, not TypeScript.** The build removes the types. TypeScript does not inherently make the app slower or faster in the browser.
- Converting this project to JavaScript would remove these checks from code that handles permissions, task order and file uploads. It would be a lot of work, with no speed gain for users.

## 2. Purpose

This document explains the two languages, how they differ and which one suits this project. It is written for developers and for managers who do not write code.

## 3. Scope

It covers only the web frontend (`frontend/`). The backend is written in Python with FastAPI and is not affected.

## 4. Definitions

| Term | Meaning |
|---|---|
| **Type** | A description of what a value may contain, such as text, a number or a task |
| **Type checking** | Automatically checking that the code uses each value correctly, without running the code |
| **Compile** | Translate code from one form to another, here from TypeScript to JavaScript |
| **Runtime** | While the app is running, here in the user's browser |
| **API contract** | What the frontend and the backend have agreed to send each other |
| **Refactoring** | Changing how code is organised without changing what it does |
| **Null** | A deliberately empty value, such as a file that has no download address |

## 5. What JavaScript is

JavaScript is the programming language that web browsers run. It does not need type checking or a compile step, although most large apps still use a build tool to combine and shrink their files. Many mistakes with types appear only when the code runs.

## 6. What TypeScript is

TypeScript adds types to JavaScript, and existing JavaScript syntax also works in it. Developers write types such as "a download address is text or null". TypeScript works out many other types itself.

## 7. How TypeScript is compiled

In this project, checking types and creating the JavaScript are separate steps:

1. **Check:** `npm run typecheck` runs `tsc --noEmit`. It reports type errors and creates no files.
2. **Build:** Vite removes the types, converts newer code for the supported browsers, and combines and shrinks the files.

`npm run build` does both and stops if there is a type error. The development server (`npm run dev`) and the tests **do not check types**, so also run `npm run typecheck` or use an editor that shows type errors.

```ts
// TypeScript
function label(name: string | null): string {
  return name ?? "No name";
}
```

```js
// The JavaScript that browsers run: the types are gone.
function label(name) {
  return name ?? "No name";
}
```

## 8. Advantages of TypeScript

### Errors are found before release

A misspelled field name or a missing value can be found before users see the problem. Type checking does not find mistakes in the logic, so tests are still needed.

### Safer use of the API

The types for tasks, boards, users and other API data show which fields exist and which can be empty. If the types are updated after the API changes, type checking shows most of the code that needs to change.

### Safer refactoring

When a function or field is renamed, type checking points to the code that still uses the old name.

### Autocomplete and editor support

Editors can suggest valid fields, explain functions and rename things throughout the project. JavaScript editors can do some of this too, but with less information.

### Checked component properties

Type checking finds missing or incorrect values passed to React components.

### Optional and empty values

With the project's `strict` setting, code must deal with values that may be missing before using them. This prevents many errors such as "cannot read properties of null".

### Maintainability

It is easier to change large or unfamiliar code when tools check how its parts work together.

### Documentation through types

Types describe the data and are checked with the code, so they are less likely to become outdated than a separate document. They do not explain *why* a rule exists.

### Team collaboration

Types give everyone the same description of shared data, which helps new developers and code reviews.

## 9. Advantages of JavaScript

- There is less to learn at first.
- Small scripts and experiments can be quick to write.
- It runs without a compile step or type-checking setup.
- There are no complicated types to understand or maintain.
- Editors can also check JavaScript if developers add types in comments (JSDoc).

## 10. Disadvantages and trade-offs of both

| Topic | TypeScript | JavaScript |
|---|---|---|
| Learning | Developers need to learn types | Less to learn |
| Build | Needs a compile step. Type checking took about 9 seconds here. | A build step is optional, but most large apps use one |
| Mistakes | Many are found before the code runs | More appear when the code runs |
| Large changes | Type checking shows much of the code that is affected | Depends more on tests, searching and memory |
| Libraries | Some have missing or incorrect types | No types needed |
| Data from outside | **Types cannot check it at runtime** | Not checked either |
| Ways around the checks | `any` and type assertions can hide mistakes | No type checks unless they are added |

Types do not check the data the server actually sends. That needs checks that run in the app, or tests of the API contract. Generating the types from the API's OpenAPI schema keeps the two descriptions in step, but does not check data at runtime. See [Upgrade recommendations](UPGRADE_RECOMMENDATIONS.md).

## 11. Runtime performance

**TypeScript compiles to JavaScript and does not inherently make the app slower in the browser.** Types such as `interface` and `: string` add no code to the final files. A few TypeScript features, such as regular `enum`s, do create JavaScript. Any effect comes from the JavaScript they create, not from type checking.

| What affects speed | While developing or building | In the browser |
|---|---|---|
| Type checking | Yes | No |
| Node.js version | Yes | No, not directly. Here, Node.js only runs the tools. |
| Build tool (Vite) | Yes | Yes, if its output changes, such as file size or how the code is split |
| App code, libraries, images and API | Some | **Yes, usually the most** |

## 12. Examples from this project

### A file may have no download address

In [types.ts](../frontend/src/features/board/types.ts):

```ts
export interface TaskAttachment {
  original_name: string;
  download_url: string | null;
  // ...
}
```

Code that needs an address must first check for `null`. The slideshow also checks the value when the app runs, and leaves out images that have no address ([gallery-images.ts](../frontend/src/features/tasks/utils/gallery-images.ts)).

### Data whose shape is not known

A task's rich text can contain many kinds of data, so its type does not assume a fixed shape. The slideshow reads each part as `unknown` and checks it before using it:

```ts
const walk = (node: unknown) => {
  if (!node || typeof node !== "object") return;
  // ...
};
```

`unknown` makes developers check the value first, while `any` turns type checking off. The app and its build settings contain no explicit `any`.

### Translations

In [i18n/index.ts](../frontend/src/i18n/index.ts), `MessageKey` is worked out from the English texts:

```ts
export type MessageKey = KeyPaths<Messages>;
```

As a result, `t("common.save")` is accepted, but a misspelled name such as `t("common.saev")` is a type error. In JavaScript, users could see the key instead of the text.

### Replacing Next.js

The app's own router functions have a declared type in [navigation.ts](../frontend/src/lib/navigation.ts):

```ts
export interface AppRouter {
  query: Readonly<Record<string, string | undefined>>;
  push: (href: string) => void;
  replace: (href: string) => void;
}
```

During the move from Next.js to React Router, type checking compared the components with this type. Each query value may be missing, so components must handle that.

Type checking did not find everything. Comparing the old and new apps in a browser found three differences it could not see: page changes were no longer announced to screen readers, the page had to wait for Google Fonts, and the tap highlight on phones was missing. **TypeScript, tests and browser checks find different problems.**

## 13. Risks of converting this project to JavaScript

| Risk | Effect |
|---|---|
| Mistakes in API data | Wrong or missing fields could reach users |
| Permissions and sign-in | Mistakes such as misspelled role names are less likely to be noticed. The backend still makes the final decision on permissions. |
| Task order and drag and drop | Missing IDs or versions could cause failed moves |
| Empty dates, files and assignees | Errors while users work |
| Translations | Missing or misspelled keys could appear on the screen |
| Conversion work | About 34,000 lines to convert and review, with little benefit for users |
| Future changes | More manual checking and tests needed for the same confidence |

## 14. Recommendation for this project

Keep TypeScript, and:

1. Keep `strict` turned on, and run `npm run typecheck` before every release.
2. Avoid `any`. Use `unknown` and check the value. If something unsafe cannot be avoided, keep it in one place and explain why.
3. Keep checking important outside data when the app runs.
4. Generate the API types from the backend's OpenAPI schema, as a separate project.
5. Use TypeScript 5.9 for now. The installed `typescript-eslint` supports TypeScript versions from 4.8.4 up to, but not including, 6.0.

**Follow-up:** [screen-capture.ts](../frontend/src/features/tasks/utils/screen-capture.ts) has one `as unknown as` type assertion. It is for `ImageCapture`, a browser feature that not every browser has. The code already checks that the feature exists before using it. Moving its type to a shared file would remove the assertion. It was there before the migration and was not changed.

## 15. Conclusion

JavaScript is a good choice for small scripts and experiments. This app has many connected parts and is changed often, so finding mistakes early is worth the cost of TypeScript. Since users' browsers run JavaScript either way, converting the project would make it harder to maintain without making it faster.

## 16. References

- [The TypeScript Handbook](https://www.typescriptlang.org/docs/handbook/intro.html)
- [TypeScript: the basics, including how types are removed](https://www.typescriptlang.org/docs/handbook/2/basic-types.html)
- [TypeScript `strict` setting](https://www.typescriptlang.org/tsconfig/#strict)
- [TypeScript for JavaScript programmers](https://www.typescriptlang.org/docs/handbook/typescript-in-5-minutes.html)
- [Type checking JavaScript files](https://www.typescriptlang.org/docs/handbook/type-checking-javascript-files.html)
- [JavaScript on MDN](https://developer.mozilla.org/en-US/docs/Web/JavaScript)
- [ECMAScript language specification](https://tc39.es/ecma262/)
- [Vite and TypeScript](https://vite.dev/guide/features.html#typescript)
