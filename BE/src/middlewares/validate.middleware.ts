import { NextFunction, Request, Response } from "express";
import { ZodType } from "zod";

interface RequestSchemas {
    params?: ZodType;
    body?: ZodType;
    query?: ZodType;
}

// Validates and replaces req.params / req.body with the parsed result, so controllers
// only ever see whitelisted, correctly typed fields. A ZodError is passed to the
// errorHandler, which responds with 400 and the list of issues.
//
// req.query is a read-only getter in Express 5, so the parsed query is stored in
// res.locals.query instead (controllers read it from there).
export const validate =
    (schemas: RequestSchemas) =>
    (req: Request, res: Response, next: NextFunction) => {
        try {
            if (schemas.params) req.params = schemas.params.parse(req.params) as Request["params"];
            if (schemas.body) req.body = schemas.body.parse(req.body);
            if (schemas.query) res.locals.query = schemas.query.parse(req.query);
            next();
        } catch (error) {
            next(error);
        }
    };
