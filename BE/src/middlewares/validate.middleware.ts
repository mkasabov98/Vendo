import { NextFunction, Request, Response } from "express";
import { ZodType } from "zod";

interface RequestSchemas {
    params?: ZodType;
    body?: ZodType;
}

// Validates and replaces req.params / req.body with the parsed result, so controllers
// only ever see whitelisted, correctly typed fields. A ZodError is passed to the
// errorHandler, which responds with 400 and the list of issues.
//
// Note: req.query is a read-only getter in Express 5, so query validation would need
// a different mechanism (e.g. res.locals) and is not handled here yet.
export const validate =
    (schemas: RequestSchemas) =>
    (req: Request, _res: Response, next: NextFunction) => {
        try {
            if (schemas.params) req.params = schemas.params.parse(req.params) as Request["params"];
            if (schemas.body) req.body = schemas.body.parse(req.body);
            next();
        } catch (error) {
            next(error);
        }
    };
