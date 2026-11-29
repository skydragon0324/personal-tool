// Browser features that jsdom does not have. This runs before any module is loaded, because
// React Router needs TextEncoder as soon as it is imported.
const { TextDecoder, TextEncoder } = require("util");

Object.assign(globalThis, { TextDecoder, TextEncoder });
