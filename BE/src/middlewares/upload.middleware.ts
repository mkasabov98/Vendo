import { NextFunction, Request, Response } from "express";
import multer from "multer";
import { z } from "zod";
import { AppError, BadRequestError } from "../errors/AppError";

// Excel uploads for the imports (EXCEL-TEMPLATES-PLAN.md, Phase 0.3): one .xlsx file in the form field
// "file", at most 5 MB, kept in memory (never written to disk). The controller reads req.file.buffer.

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;

const parser = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_UPLOAD_BYTES, files: 1, fields: 10, parts: 12 },
    // The mimetype is unreliable across browsers and systems; the extension is checked here and the
    // content (a ZIP) by readWorkbook().
    fileFilter: (_req, file, callback) => {
        if (/\.xlsx$/i.test(file.originalname)) callback(null, true);
        else callback(new BadRequestError("Only .xlsx files can be uploaded. Save the file from Excel as 'Excel Workbook (.xlsx)'."));
    },
}).single("file");

export const uploadXlsx = (req: Request, res: Response, next: NextFunction) => {
    parser(req, res, (error: unknown) => {
        if (!error) {
            if (!req.file) return next(new BadRequestError("No file uploaded: send the .xlsx file in the form field 'file'"));
            return next();
        }
        if (error instanceof multer.MulterError) {
            if (error.code === "LIMIT_FILE_SIZE") return next(new AppError(413, "The file is larger than 5 MB"));
            return next(new BadRequestError("Send one .xlsx file in the form field 'file'"));
        }
        next(error);
    });
};

// ?dryRun=true checks the file and changes nothing (the "Check" step of the import dialog).
export const importQuery = z.object({ dryRun: z.enum(["true", "false"]).optional() });
export const isDryRun = (res: Response) => (res.locals.query as z.infer<typeof importQuery> | undefined)?.dryRun === "true";
