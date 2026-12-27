import { safeError } from "./scrub";

describe("what may leave the browser", () => {
    const cases: [string, string][] = [
        ["e-mail", "failed for SECRET@example.com"],
        ["encoded e-mail", "at /x/SECRET%40example%2Ecom"],
        ["client secret", "received pi_123_secret_SECRET"],
        ["password", "bad password: SECRET"],
        ["label variant", "passwordConfirm=SECRET"],
        ["Bearer token", "Bearer SECRET"],
        ["query string", "failed at https://vendo.example/vendo?email=SECRET"],
        ["quoted value", "Cannot use 'in' operator to search for 'a' in SECRET"],
    ];
    for (const [name, message] of cases) {
        it(`has no ${name}`, () => {
            const safe = safeError(new Error(message));
            expect(safe.message + safe.stack).not.toContain("SECRET");
        });
    }

    it("does not quote input that could not be parsed", () => {
        let error: unknown;
        try {
            JSON.parse('{"password":SECRET}');
        } catch (thrown) {
            error = thrown;
        }
        expect(safeError(error).stack).not.toContain("SECRET");
    });

    it("keeps Chrome and Firefox frames, without the query", () => {
        const error = new Error("boom");
        error.stack = "Error: boom\n    at pay (https://vendo.example/chunk.js?token=SECRET:10:20)\npay@https://vendo.example/main.js:3:4";
        const stack = safeError(error).stack!;
        expect(stack).toContain("https://vendo.example/chunk.js:10:20");
        expect(stack).toContain("pay@https://vendo.example/main.js:3:4");
        expect(stack).not.toContain("SECRET");
    });

    it("never copies properties, or a thrown value", () => {
        expect(JSON.stringify(safeError(Object.assign(new Error("x"), { body: "SECRET" })))).not.toContain("SECRET");
        expect(safeError("SECRET").stack).not.toContain("SECRET");
    });
});
