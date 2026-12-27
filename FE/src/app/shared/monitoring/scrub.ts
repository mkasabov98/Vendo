// Makes browser errors safe to send to Sentry.
//
// The patterns are a copy of BE/src/lib/sanitize.ts (the two apps are built and deployed separately):
// change both. Only loaded together with Sentry, so it costs nothing in the initial bundle.

const MAX_INPUT = 4000;

// An e-mail: the local part may be quoted or hold any symbol except delimiters, the domain may be
// non-ASCII or an [IP]. The last label starts with a letter, so express@5.1.0 is not an e-mail.
const EMAIL =
    /(?:"[^"@]{1,64}"|[^\s@/\\:;,<>()[\]"]{1,256})@(?:\[[\da-f.:]+\]|(?:[\p{L}\p{N}\p{M}%-]{1,63}\.){1,8}[\p{L}%][\p{L}\p{N}\p{M}%-]{1,62})/giu;
// password=..., "token":"...", cookie: ...: everything after the label goes. Where such a value ends
// cannot be known (spaces, separators, escaped quotes), so losing the rest of the text is the price.
// The label may continue (passwordConfirm, password2, secret_access_key, tokens), but class names
// such as TokenExpiredError are not labels.
const LABELLED =
    /((?:password|passwd|pwd|passphrase|passcode|\bpass\b|private[-_ ]?key|secret|token(?!(?:Expired)?Error\b)|api[-_ ]?key|authorization|cookie|credential)[\w[\]-]{0,64}(?: confirm(?:ation)?)?[\\"']*\s*[:=][\s\\"']*)[^\s\\"'].*$/i;
// Node, V8, Sequelize and MySQL messages that end in the offending value.
const QUOTED_VALUE = [
    /\b(Received ).+$/,
    /\b(Invalid value ).+$/,
    /\b((?:Incorrect|Truncated incorrect) (?:\w+ ){0,3}value: ).+$/,
    /\b(Cannot create property ).+$/,
    /\b(Cannot use 'in' operator to search for ).+$/,
    /\b(Cannot convert ).+$/,
];

// Undo URL encoding of printable ASCII, also when repeated (%2540), and \\u escapes, so neither can hide a value.
function decode(text: string): string {
    let out = text;
    for (let i = 0; i < 5; i++) {
        const next = out
            .replace(/%(2[\da-f]|[3-6][\da-f]|7[\da-e])/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
            .replace(/\\{1,8}u([\da-fA-F]{4})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
        if (next === out) break;
        out = next;
    }
    return out;
}

// Half an e-mail or key matches no pattern, so the word that was cut by the limit is dropped.
function limit(text: string): string {
    if (text.length <= MAX_INPUT) return text;
    const head = text.slice(0, MAX_INPUT);
    const lastSpace = head.lastIndexOf(" ");
    return `${lastSpace > 0 ? head.slice(0, lastSpace) : ""} [cut]`;
}

export function scrub(value: unknown): string {
    const text = decode(limit(String(value ?? "")))
        .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ") // one line: input cannot forge log lines
        .replace(/\p{Cf}/gu, "") // invisible characters
        .replace(LABELLED, "$1[redacted]") // first: the patterns below could eat the label
        // user:password@ up to the last @ of the word, as the password may hold / and @
        .replace(/\b([a-z][a-z+]{1,15}:\/\/)[^\s/@:]{0,200}:[^\s]{0,300}@/gi, "$1[credentials]@")
        .replace(/\b([a-z][a-z+]{1,15}:\/\/)[^\s/@]{1,200}@/gi, "$1[credentials]@")
        .replace(EMAIL, "[email]")
        .replace(/\$2[aby]\$\d\d\$[./\w]*/g, "[hash]")
        .replace(/\b\w+_secret_\w+/g, "[secret]")
        .replace(/(?:[sr]k_(?:live|test)_|whsec_|x(?:key|smtp)sib-)[\w-]+/g, "[key]")
        .replace(/Bearer\s+[\w.~+/=-]+/gi, "Bearer [token]")
        .replace(/eyJ[\w-]{2,}\.[\w-]+\.[\w-]+/g, "[token]")
        .replace(/(Duplicate entry )'.*?(?:'(?= for key )|$)/g, "$1'[value]'");
    return QUOTED_VALUE.reduce((out, pattern) => out.replace(pattern, "$1[value]"), text);
}

// Copied into logs as is, so it must also hold nothing that scrub would remove.

const MAX_FRAMES = 20;
// Chrome: "    at fn (url:1:2)". Firefox and Safari: "fn@url:1:2".
const FRAME = /^(\s*at .+|[^\s]*@(https?|file):\/\/.+):\d+:\d+\)?$/;
const withoutQuery = (text: string) => text.replace(/(https?:\/\/[^\s?#)]+)[?#][^\s):]*/g, "$1");

export function safeError(thrown: unknown): Error {
    try {
        if (!(thrown instanceof Error)) return withStack(new Error("A value that is not an Error was thrown"), []);

        const raw = String(thrown.message ?? "");
        const unparsable = thrown.name === "SyntaxError" || raw.includes("is not valid JSON");
        const safe = new Error(unparsable ? "Could not parse input" : scrub(withoutQuery(raw)));
        safe.name = /^\w{1,80}$/.test(thrown.name) ? thrown.name : "Error";

        let stack = String(thrown.stack ?? "");
        // Chrome starts the stack with the raw message, which can hold lines that look like frames.
        const at = raw ? stack.indexOf(raw) : -1;
        if (at >= 0) stack = stack.slice(at + raw.length);
        const frames = stack
            .split("\n")
            .filter((line) => line.length < 500 && FRAME.test(line))
            .slice(0, MAX_FRAMES)
            .map(safeFrame);
        return withStack(safe, frames);
    } catch {
        return withStack(new Error("The error could not be read"), []);
    }
}

function safeFrame(line: string): string {
    const frame = withoutQuery(line.trim());
    // In "fn@https://host/x.js:1:2" the @ is not part of an e-mail: scrub both sides on their own.
    const at = frame.startsWith("at ") ? -1 : frame.search(/@(https?|file):\/\//);
    return at < 0 ? `    ${scrub(frame)}` : `${scrub(frame.slice(0, at))}@${scrub(frame.slice(at + 1))}`;
}

function withStack(error: Error, frames: string[]): Error {
    error.stack = [`${error.name}: ${error.message}`, ...frames].join("\n");
    return error;
}
