import { DataTypes, Model, Optional } from "sequelize";
import sequelize from "../config/database";
import bcrypt from "bcrypt";
import { UserRoles } from "../enums/user-enums.enum";

interface UserAttributes {
    id: number;
    email: string;
    password: string;
    role: UserRoles;
    tokenVersion: number;
}

interface UserCreationAttributes extends Optional<UserAttributes, "id" | "tokenVersion"> {}

export class User
    extends Model<UserAttributes, UserCreationAttributes>
    implements UserAttributes
{
    public id!: number;
    public email!: string;
    public password!: string;
    public role!: UserRoles;
    public tokenVersion!: number;

    public readonly createdAt!: Date;
    public readonly updatedAt!: Date;

    // Requires the hash to be loaded: query with User.scope("withPassword").
    public async checkPassword(password: string): Promise<boolean> {
        if (typeof this.password !== "string") {
            throw new Error('checkPassword() needs the password hash: load the user with User.scope("withPassword")');
        }
        return bcrypt.compare(password, this.password);
    }

    // Never serialize the hash, even if an instance that has it (e.g. the result of
    // User.create) is passed to res.json().
    public toJSON() {
        const values = { ...this.get() } as Partial<UserAttributes>;
        delete values.password;
        return values as object;
    }
}

User.init(
    {
        id: {
            type: DataTypes.INTEGER.UNSIGNED,
            primaryKey: true,
            allowNull: false,
            autoIncrement: true,
        },
        email: {
            type: DataTypes.STRING,
            allowNull: false,
            validate: {
                isEmail: true,
            },
        },
        password: {
            type: DataTypes.STRING,
            allowNull: false,
        },
        role: {
            type: DataTypes.INTEGER,
            allowNull: false,
            defaultValue: UserRoles.User,
        },
        // Embedded in every JWT ("tv"). Incrementing it invalidates all tokens issued before,
        // e.g. on password change (see services/token.service.ts and authenticate.middleware.ts).
        tokenVersion: {
            type: DataTypes.INTEGER.UNSIGNED,
            allowNull: false,
            defaultValue: 0,
        },
    },
    {
        sequelize,
        tableName: "Users",
        modelName: "User",
        indexes: [{ unique: true, fields: ["email"] }],
        // The password hash is not loaded by default. Only code that must verify a
        // password (login, change password) opts in with User.scope("withPassword").
        defaultScope: {
            attributes: { exclude: ["password"] },
        },
        scopes: {
            withPassword: {
                attributes: { include: ["password"] },
            },
        },
    }
);

User.beforeCreate(async (user: User) => {
    const salt = await bcrypt.genSalt(10);
    user.password = await bcrypt.hash(user.password, salt);
});

// The hooks above only run per instance. Bulk operations skip them unless
// individualHooks is set, which would store plaintext passwords, so force it on.
User.beforeBulkCreate((_users: User[], options) => {
    options.individualHooks = true;
});

User.beforeBulkUpdate((options: { attributes?: Record<string, unknown>; individualHooks?: boolean }) => {
    if (options.attributes && "password" in options.attributes) {
        options.individualHooks = true;
    }
});

User.beforeUpdate(async (user: User) => {
    if (user.changed("password")) {
        const salt = await bcrypt.genSalt(10);
        user.password = await bcrypt.hash(user.password, salt);
    }
});
