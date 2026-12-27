import { DatabaseError, UniqueConstraintError, ValidationError, ValidationErrorItem } from "sequelize";
import Stripe from "stripe";
import { describe, expect, it } from "vitest";
import { formatError, sanitizeError, scrub } from "./sanitize";

// All values are fake. None of them may appear in anything that is logged.
const EMAIL = "victim@example.com";
const HASH = "$2b$10$ZOY648Imo8Bgmr11a9jK7.S0WfoHQzkC3SQZ/a9.2Bl81CpnPuQEe";
const PASSWORD = "Plain123!";

const dbError = (code: string, sqlMessage: string) =>
    new DatabaseError(
        Object.assign(new Error(sqlMessage), {
            code,
            sqlMessage,
            sql: "INSERT INTO Users VALUES (?,?)",
            parameters: [EMAIL, HASH],
        }) as never,
    );

const thrownBy = (fn: () => unknown): unknown => {
    try {
        fn();
    } catch (err) {
        return err;
    }
    throw new Error("expected a throw");
};

describe("formatError: database errors", () => {
    it("drops SQL, parameters and the message", () => {
        const out = formatError(dbError("ER_DATA_TOO_LONG", `Data too long: ${PASSWORD}`));
        for (const secret of [EMAIL, HASH, PASSWORD, "INSERT INTO"]) expect(out).not.toContain(secret);
        expect(out).toContain("SequelizeDatabaseError: Database error ER_DATA_TOO_LONG");
    });

    it("keeps the message of schema errors, which only names tables and columns", () => {
        const out = formatError(dbError("ER_BAD_FIELD_ERROR", "Unknown column 'tokenVersion' in 'SELECT'"));
        expect(out).toContain("Unknown column 'tokenVersion'");
        expect(out).not.toContain(HASH);
    });

    it("names the field of a validation error, never its value", () => {
        const item = new ValidationErrorItem("bad", "validation error", "email", EMAIL, null as never, "isEmail", "isEmail", []);
        const out = formatError(new ValidationError(`Validation error: ${EMAIL}`, [item]));
        expect(out).toContain("(email)");
        expect(out).not.toContain(EMAIL);
    });

    it("does not show the duplicated value", () => {
        const parent = Object.assign(new Error(`Duplicate entry '${EMAIL}'`), { code: "ER_DUP_ENTRY", sql: "INSERT" });
        const out = formatError(new UniqueConstraintError({ parent, fields: { email: EMAIL } } as never));
        expect(out).toContain("ER_DUP_ENTRY");
        expect(out).not.toContain(EMAIL);
    });

    it("treats a raw mysql2 error the same way", () => {
        const raw = Object.assign(new Error(`Incorrect value: ${PASSWORD}`), { code: "ER_X", sqlMessage: PASSWORD });
        expect(formatError(raw)).not.toContain(PASSWORD);
    });
});

describe("formatError: parser errors", () => {
    it("does not quote unparsable input (JSON.parse puts it in the message)", () => {
        const err = thrownBy(() => JSON.parse(`{"password":${PASSWORD}}`));
        expect((err as Error).message).toContain("Plain"); // the hazard is real
        expect(formatError(err)).not.toContain("Plain");
    });

    it("does not print the body-parser body", () => {
        const err = Object.assign(new Error(`bad ${PASSWORD}`), { type: "entity.parse.failed", body: PASSWORD });
        expect(formatError(err)).not.toContain(PASSWORD);
    });

    it("does not quote an undecodable path", () => {
        expect(formatError(new URIError(`Failed to decode param '${PASSWORD}'`))).not.toContain(PASSWORD);
    });
});

describe("formatError: Stripe", () => {
    const stripe = new Stripe("sk_test_unit");

    it("gives the reason of a bad signature, not the payload or header", () => {
        const err = thrownBy(() => stripe.webhooks.constructEvent("ATTACKER_BODY", "t=1,v1=ATTACKER_HEADER", "whsec_unit"));
        expect(formatError(err)).not.toContain("ATTACKER");
        expect(sanitizeError(err).message).toBe("No signatures found matching the expected signature for payload");
    });

    it("keeps code and request id, not the client secret", () => {
        const err = Object.assign(new Error("Card declined"), {
            code: "card_declined",
            requestId: "req_123",
            payment_intent: { client_secret: "pi_1_secret_TOP" },
        });
        const out = formatError(err);
        expect(out).toContain("card_declined");
        expect(out).toContain("req_123");
        expect(out).not.toContain("TOP");
    });
});

describe("formatError: any error", () => {
    it("keeps stack frames, so it can still be traced", () => {
        expect(formatError(new TypeError("x is not a function"))).toMatch(/sanitize\.test\.ts:\d+:\d+/);
    });

    it("ignores fake frames inside a message", () => {
        const out = formatError(new Error("boom\n    at forged (/etc/fake.js:1:1)"));
        expect(out).not.toMatch(/^\s+at forged/m);
    });

    it("shows the code of a network cause", () => {
        const err = Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } });
        expect(formatError(err)).toContain("ENOTFOUND");
    });

    it("never prints the properties of a thrown object", () => {
        expect(formatError({ status: 500, message: "failed", password: PASSWORD })).toBe("NonError: failed");
    });

    it.each([null, undefined, 42, "text"])("accepts a thrown %s", (value) => {
        expect(formatError(value)).toContain("NonError");
    });

    it("never throws itself", () => {
        const hostile = Object.defineProperty(new Error("x"), "code", {
            get() {
                throw new Error("getter");
            },
        });
        expect(() => formatError(hostile)).not.toThrow();
    });
});

describe("scrub", () => {
    it.each([
        ["e-mail", EMAIL],
        ["URL-encoded e-mail", "victim%40example.com"],
        ["bcrypt hash", HASH],
        ["client secret", "pi_3Abc_secret_Xyz"],
        ["Stripe key", "sk_test_51AbCdEf"],
        ["webhook secret", "whsec_AbCdEf123"],
        ["Brevo key", "xkeysib-0a1b2c3d"],
        ["Bearer token", "Bearer abc.def.ghi"],
        ["JWT", "eyJhbGciOi.eyJpZCI6MX0.c2lnbmF0dXJl"],
    ])("removes %s", (_name, secret) => {
        expect(scrub(`before ${secret} after`)).not.toContain(secret);
    });

    it("removes a quoted duplicate value", () => {
        expect(scrub("Duplicate entry 'HOLIDAY20' for key 'code'")).not.toContain("HOLIDAY20");
    });

    it("puts everything on one line", () => {
        expect(scrub(`a\r\n[alert] forged${String.fromCharCode(0x2028)}b`)).not.toMatch(/[\r\n\p{Zl}]/u);
    });

    it.each(["a".repeat(200_000), "eyJ".repeat(50_000), "a.".repeat(50_000) + "@"])("is fast on hostile input", (input) => {
        const started = Date.now();
        scrub(input);
        expect(Date.now() - started).toBeLessThan(500);
    });
});

describe("scrub: disguised values", () => {
    it.each([
        ["non-ASCII e-mail", "to jos\u00e9@example.com failed", "jos"],
        ["non-Latin e-mail", "to мария@пример.бг failed", "мария"],
        ["IDN domain", "to anna@m\u00fcller.de failed", "anna"],
        ["symbols in the e-mail", "to first&last!x@example.com", "first&last"],
        ["long local part", `to marker${"x".repeat(80)}@example.com`, "marker"],
        ["quoted local part", 'to "john doe"@example.com', "john doe"],
        ["IP domain", "to bob@[10.0.0.1]", "bob"],
        ["encoded dot", "/x/victim%40example%2Ecom", "victim"],
        ["double encoding", "/x/victim%2540example.com", "victim"],
        ["encoded local part", "/x/jos%C3%A9%40example.com", "jos"],
        ["invisible character", "vic\u200btim@example.com", "tim@"],
        ["encoded key", "k%3Dsk_test_SECRETVALUE", "SECRETVALUE"],
        ["encoded JWT", "t%3DeyJhbGciOiJI.eyJpZCI6MX0.SECRETVALUE", "SECRETVALUE"],
        ["JWT after an underscore", "token_eyJhbGciOiJI.eyJpZCI6MX0.SECRETVALUE", "SECRETVALUE"],
        ["encoded Bearer", "Bearer%20abc.SECRETVALUE", "SECRETVALUE"],
        ["password in JSON", 'body {"password":"SECRET VALUE"}', "VALUE"],
        ["password assignment", "login password=SECRETVALUE failed", "SECRETVALUE"],
        ["credentials in a URL", "mysql://root:SECRETVALUE@db:3306/e", "SECRETVALUE"],
        ["e-mail cut by the length limit", `${".".repeat(3985)} victim@example.com`, "victim"],
        ["key cut by the length limit", `${".".repeat(3991)} sk_test_SECRETVALUE`, "sk_t"],
    ])("removes %s", (_name, input, secret) => {
        expect(scrub(input)).not.toContain(secret);
    });

    it.each([
        "/app/products/12",
        "express@5.1.0",
        "at run (/srv/node_modules/@sentry/node/build/index.js:12:5)",
        "at run (/srv/.pnpm/express@5.1.0/node_modules/x.js:1:2)",
        "at verifyToken (C:\\Users\\User\\Desktop\\BE\\src\\services\\token.service.ts:30:15)",
        "Unknown column 'tokenVersion' in 'SELECT'",
        "JWT_SECRET is not set",
        "585beb95-2824-41d6-af5c-0737f34e7314",
        "pi_3Abc123",
    ])("leaves %s alone", (text) => {
        expect(scrub(text)).toBe(text);
    });

    it("removes random e-mails in random surroundings", () => {
        let seed = 42; // fixed, so a failure can be reproduced
        const random = (n: number) => Math.floor((((seed = (seed * 16807) % 2147483647) - 1) / 2147483646) * n);
        const pick = <T>(items: readonly T[]): T => items[random(items.length)];
        const chars = [..."abcxyz019._+-'&!#$*~^\u00e9ж"];
        const before = ["", " ", "'", '"', "(", "<", "/", ":", "=", ",", "[", "to ", '{"email":"', "%20", "\n"];
        const after = ["", " ", "'", '"', ")", ">", "/", ":", ",", "]", ".", '"}', "%20", "\n"];
        const leaked: string[] = [];
        for (let i = 0; i < 20_000; i++) {
            const local = `Qz7${Array.from({ length: random(20) }, () => pick(chars)).join("")}k`;
            const domain = pick(["example.com", "mail.example.co.uk", "m\u00fcller.de", "пример.бг", "xn--mller-kva.de", "a-b.io"]);
            const email = `${local}${pick(["@", "%40", "%2540"])}${domain}`;
            const input = pick(before) + email + pick(after);
            if (scrub(input).includes("Qz7")) leaked.push(input);
        }
        expect(leaked.slice(0, 5)).toEqual([]);
    });

    it.each(["%25".repeat(2000), "a@".repeat(2000), "a.".repeat(2000) + "@" + "a.".repeat(2000), "password".repeat(500), "x://".repeat(1000)])(
        "is fast on hostile input #%#",
        (input) => {
            const started = Date.now();
            scrub(input);
            expect(Date.now() - started).toBeLessThan(500);
        },
    );
});

describe("scrub: everything after a label", () => {
    it.each([
        ["Basic credentials", "authorization: Basic SECRETVALUE"],
        ["second cookie", "cookie: a=1; sid=SECRETVALUE"],
        ["words after the first", "password: my SECRETVALUE"],
        ["separators in the value", "password=ab,c;d&SECRETVALUE"],
        ["escaped quote", '{"password":"abc\\"SECRETVALUE"}'],
        ["escaped JSON", '{\\"password\\":\\"SECRETVALUE\\"}'],
        ["doubly escaped JSON", '{\\\\\\"currentPassword\\\\\\":\\\\\\"SECRETVALUE'],
        ["hash column", "password_hash = SECRETVALUE"],
        ["quote inside a duplicate value", "Duplicate entry 'O'SECRETVALUE' for key 'x'"],
    ])("removes %s", (_name, input) => {
        expect(scrub(input)).not.toContain("SECRETVALUE");
    });

    it.each(["TokenExpiredError: jwt expired", "JsonWebTokenError: invalid signature", "Invalid time value", "Order 12 fulfilled"])(
        "leaves %s alone",
        (text) => expect(scrub(text)).toBe(text),
    );
});

describe("formatError: messages that quote a value", () => {
    const SECRET = "SECRETVALUE";
    it.each([
        ["Node argument check", () => Buffer.alloc(SECRET as never)],
        ["property on a string", () => Object.assign(new Error(), { message: `Cannot create property 'id' on string '${SECRET}'` })],
        ["in operator", () => "a" in (SECRET as never)],
        ["BigInt", () => BigInt(SECRET)],
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- internals without types
        ["Sequelize escape", () => require("sequelize/lib/sql-string").escape({ email: SECRET }, "+00:00", "mysql")],
        // eslint-disable-next-line @typescript-eslint/no-require-imports -- internals without types
        ["Sequelize replacements", () => require("sequelize/lib/utils").format([`SELECT ?`, { email: SECRET }], "mysql")],
        ["MySQL value in a plain error", () => new Error(`Truncated incorrect DOUBLE value: '${SECRET}'`)],
        ["wrapped parser error", () => new Error(`Bad payload: Unexpected token 'S', "${SECRET}" is not valid JSON`)],
    ])("hides the value: %s", (_name, make) => {
        let err: unknown;
        try {
            err = make();
        } catch (thrown) {
            err = thrown;
        }
        expect(formatError(err)).not.toContain(SECRET);
    });

    it("hides any message thrown inside Sequelize or mysql2, and keeps the location", () => {
        const err = new Error(`value used was not equal: '${SECRET}'`);
        err.stack = `Error: ${err.message}\n    at findOrCreate (/srv/node_modules/sequelize/lib/model.js:1443:21)\n    at save (/srv/src/a.ts:3:4)`;
        expect(formatError(err)).not.toContain(SECRET);
        expect(formatError(err)).toContain("/srv/src/a.ts:3:4");
    });

    it("keeps the common 'undefined in WHERE' message", () => {
        const err = new Error('WHERE parameter "id" has invalid "undefined" value');
        err.stack = `Error: ${err.message}\n    at whereItemQuery (/srv/node_modules/sequelize/lib/q.js:1:2)`;
        expect(formatError(err)).toContain('"id" has invalid');
    });
});

describe("scrub: label variants", () => {
    const words = ["password", "passwd", "pwd", "passphrase", "passcode", "secret", "token", "api_key", "apiKey", "api key", "authorization", "cookie", "credentials"];
    const prefixes = ["", "new", "current_", "x-", "user."];
    const suffixes = ["", "s", "2", "Confirm", "_confirmation", "_access_key", "-hash", "Value", "[0]", "]", " confirm"];
    const separators = [":", "=", ": ", " = ", '":"', "':'", '\\":\\"', " => "];

    it("removes the value for every combination", () => {
        const leaked: string[] = [];
        for (const word of words)
            for (const prefix of prefixes)
                for (const suffix of suffixes)
                    for (const separator of separators) {
                        const input = `failed ${prefix}${word}${suffix}${separator}SECRETVALUE`;
                        if (scrub(input).includes("SECRETVALUE")) leaked.push(input);
                    }
        expect(leaked.slice(0, 8)).toEqual([]);
    });

    it.each(["passwordConfirm: X1", "password2=X1", "secret_access_key=X1", "tokens: X1"])("removes the reported %s", (input) => {
        expect(scrub(input)).not.toContain("X1");
    });

    it.each([
        "TokenExpiredError: jwt expired",
        "TokenError: bad",
        "JsonWebTokenError: invalid signature",
        "Table 'e.RefreshTokens' doesn't exist",
        "Unknown column 'tokenVersion' in 'SELECT'",
        "at parse (/srv/node_modules/cookie-parser/index.js:12:5)",
        "at Object.verifyToken (/srv/secret-project/src/services/token.service.ts:30:15)",
        "STRIPE_WEBHOOK_SECRET (or STRIPE_LOCAL_WEBHOOK_SECRET in dev) is not set",
        "secretOrPrivateKey must have a value",
    ])("leaves %s alone", (text) => expect(scrub(text)).toBe(text));
});

describe("scrub: found in review", () => {
    it.each([
        "cookie=email=bob@example.com; sid=SECRETVALUE",
        "private_key: SECRETVALUE",
        "login pass=SECRETVALUE",
        "Bearer abc+SECRETVALUE/x==",
    ])("hides the value in %s", (input) => expect(scrub(input)).not.toContain("SECRETVALUE"));
});

describe("R2: rare formats", () => {
    it.each([
        ["URL password with /", "mysql://root:pa/SECRETVALUE@db:3306/e"],
        ["URL password with @", "mysql://root:SECRETVALUE@part2@db:3306/e"],
        ["URL password starting with digits", "mysql://root:123/SECRETVALUE@db/e"],
        ["http URL password", "https://user:pa/SECRETVALUE@host.example/x"],
        ["Brevo SMTP key", "key xsmtpsib-SECRETVALUE"],
        ["escaped e-mail", "to SECRETVALUE\\u0040example.com"],
        ["escaped non-ASCII e-mail", "to SECRETVALUE@m\\u00fcller.de"],
        ["doubly escaped e-mail", "to SECRETVALUE\\\\u0040example.com"],
    ])("removes a %s", (_name, input) => expect(scrub(input)).not.toContain("SECRETVALUE"));

    it.each(["code", "name", "requestId"])("does not copy a secret from err.%s", (property) => {
        const err = Object.assign(new Error("failed"), { [property]: "sk_live_SECRETVALUE" });
        expect(formatError(err)).not.toContain("SECRETVALUE");
    });

    it.each(["at run (file:///C:/app/node_modules/@sentry/node/index.js:1:2)", "at f (C:\\Users\\me\\utils\\x.ts:3:4)", "https://docs.stripe.com/webhooks/signature", "http://localhost:4200"])(
        "leaves %s alone",
        (text) => expect(scrub(text)).toBe(text),
    );
});
