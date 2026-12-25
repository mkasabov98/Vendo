import { NextFunction, Response } from "express";
import { User } from "../../models/user.model";
import { AuthRequest } from "../../middlewares/authenticate.middleware";
import { issueToken } from "../../services/token.service";

export const changePassword = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const { currentPassword, newPassword } = req.body;

    try {
        const user = await User.scope("withPassword").findByPk(req.user.id);
        if (!user) throw { status: 404, message: "User not found" };

        const passwordMatch = await user.checkPassword(currentPassword);
        if (!passwordMatch) throw { status: 400, message: "Current password is incorrect" };

        user.password = newPassword;
        // Revoke every session issued with the old password (e.g. a stolen token)...
        user.tokenVersion += 1;
        await user.save();

        // ...and hand this session a new token so the user stays logged in here.
        res.status(200).json({ message: "Password updated successfully", token: issueToken(user) });
    } catch (error) {
        next(error);
    }
};

