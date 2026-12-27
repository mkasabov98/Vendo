// Makes errors and text safe to log (ERROR-LOGGING-PLAN.md 3.2).
//
// Never pass an error object to console or a logger: Sequelize attaches the SQL and its parameters
// (e-mails, password hashes), Stripe the webhook body, body-parser the request body. Use formatError().

export interface SafeError {
    type: string;
    message: string;
    code?: string;
    requestId?: string; // Stripe's, to look the call up in their dashboard
    stack?: string;
}

// The properties we read from library errors. Nothing else is ever copied.
interface ErrorLike {
    name?: unknown;
    message?: unknown;
    stack?: unknown;
    code?: unknown;
    type?: unknown;
    requestId?: unknown;
    sqlMessage?: unknown;
    original?: { code?: unknown; sqlMessage?: unknown };
    cause?: { code?: unknown };
    errors?: { path?: unknown }[];
}

const MAX_INPUT = 4000; // cut before the regexes run, so hostile input cannot make them slow
const MAX_FRAMES = 15;
const IDENTIFIER = /^[\w.-]{1,80}$/;
const FRAME = /^\s+at .*(:\d+:\d+\)?|<anonymous>\)|\(native\))$/;
// These messages only name tables and columns, and are needed to diagnose a schema that is out of date.
const SCHEMA_ERRORS = new Set(["ER_BAD_FIELD_ERROR", "ER_NO_SUCH_TABLE"]);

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
// A plain Error thrown inside these libraries often contains the values of the query.
const DB_LIBRARY = /node_modules[\\/](sequelize|mysql2)[\\/]/;
const UNDEFINED_IN_WHERE = /^WHERE parameter "\w+" has invalid "undefined" value$/;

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
const identifier = (value: unknown): string | undefined =>
    typeof value === "string" && IDENTIFIER.test(value) && scrub(value) === value ? value : undefined;

// Database, parser and signature errors quote user input, so their messages are replaced.
function safeMessage(err: ErrorLike, type: string, frames: string[], code?: string): string {
    const sqlMessage = err.sqlMessage ?? err.original?.sqlMessage;
    if (type.startsWith("Sequelize") || sqlMessage !== undefined) {
        if (code && SCHEMA_ERRORS.has(code)) return `Database error ${code}: ${scrub(sqlMessage)}`;
        const fields = Array.isArray(err.errors) ? err.errors.map((e) => identifier(e?.path)).filter(Boolean) : [];
        return `Database error ${code ?? type}${fields.length ? ` (${fields.join(", ")})` : ""}`;
    }
    if (type === "SyntaxError" || err.type === "entity.parse.failed" || /is not valid JSON/.test(String(err.message))) {
        return "Could not parse input";
    }
    if (type === "URIError") return "Could not decode input";
    // Constant texts from the SDK. The first sentence is the reason, the rest is help text.
    if (err.type === "StripeSignatureVerificationError") return scrub(String(err.message).split(/\.\s/)[0]);
    const thrownIn = frames.find((frame) => !frame.includes("(node:"));
    if (thrownIn && DB_LIBRARY.test(thrownIn) && !UNDEFINED_IN_WHERE.test(String(err.message))) {
        return "Database library error (see the stack)";
    }
    return scrub(err.message);
}

function stackFrames(err: ErrorLike): string[] {
    let stack = String(err.stack ?? "");
    // A stack starts with the raw message, which can span lines that look like frames: cut it off.
    const message = String(err.message ?? "");
    const at = message ? stack.indexOf(message) : -1;
    if (at >= 0) stack = stack.slice(at + message.length);
    return stack
        .split("\n")
        .filter((line) => line.length < 500 && FRAME.test(line))
        .slice(0, MAX_FRAMES)
        .map((line) => `    ${scrub(line.trim())}`);
}

export function sanitizeError(thrown: unknown): SafeError {
    try {
        if (!(thrown instanceof Error)) {
            const message = (thrown as ErrorLike | null)?.message;
            return { type: "NonError", message: scrub(typeof message === "string" ? message : typeof thrown) };
        }
        const err = thrown as unknown as ErrorLike;
        const type = identifier(err.name) ?? "Error";
        const code = identifier(err.code) ?? identifier(err.original?.code) ?? identifier(err.cause?.code);
        const frames = stackFrames(err);
        const message = safeMessage(err, type, frames, code);
        const stack = [`${type}: ${message}`, ...frames].join("\n");
        return { type, message, code, requestId: identifier(err.requestId), stack };
    } catch {
        return { type: "UnreadableError", message: "The error could not be read" }; // logging must never throw
    }
}

// For console: one safe string with the type, message, ids and stack frames.
export function formatError(thrown: unknown): string {
    const { type, message, code, requestId, stack } = sanitizeError(thrown);
    const ids = [code && `code=${code}`, requestId && `requestId=${requestId}`].filter(Boolean).join(" ");
    const [head, ...frames] = (stack ?? `${type}: ${message}`).split("\n");
    return [ids ? `${head} [${ids}]` : head, ...frames].join("\n");
}
