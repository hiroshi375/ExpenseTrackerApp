import {
    createAuthorizationReader,
} from "../householdGroupApi/authorizationReader";

type AuthorizationTables = {
    membership: string;
    group: string;
};

type AutoGenerationIdentity = {
    groupId: string;
    createdByUserId: string;
};

export type AutoGenerationMembership = {
    groupId: string;
    userId: string;
    role: "OWNER" | "ADMIN";
};

/**
 * 自動生成時に認可されなかったことを示す。
 *
 * DynamoDBへの接続失敗などのシステムエラーとは
 * 区別して扱う。
 */
export class AutoGenerationAuthorizationError
    extends Error {
    constructor() {
        super(
            "Recurring expense auto generation is unauthorized.",
        );

        this.name =
            "AutoGenerationAuthorizationError";
    }
}

/**
 * 定期支出の作成者が現在も生成権限を
 * 持っていることを確認する。
 *
 * Cognitoの認証情報は使用しない。
 * DynamoDBへの書き込みは行わない。
 */
export async function requireAutoGenerationMembership(
    tables: AuthorizationTables,
    identity: AutoGenerationIdentity,
): Promise<AutoGenerationMembership> {
    const {
        groupId,
        createdByUserId,
    } = identity;

    if (
        typeof groupId !== "string" ||
        !groupId.trim() ||
        typeof createdByUserId !== "string" ||
        !createdByUserId.trim()
    ) {
        throw new AutoGenerationAuthorizationError();
    }

    if (
        !tables.membership?.trim() ||
        !tables.group?.trim()
    ) {
        throw new Error(
            "Auto generation authorization tables are required.",
        );
    }

    const reader = createAuthorizationReader(
        tables.membership,
        tables.group,
    );

    // 現在のメンバー資格と権限を確認する。
    const membership = await reader.getMembership(
        groupId,
        createdByUserId,
    );

    if (
        !membership ||
        membership.groupId !== groupId ||
        membership.userId !== createdByUserId ||
        membership.status !== "ACTIVE" ||
        (
            membership.role !== "OWNER" &&
            membership.role !== "ADMIN"
        )
    ) {
        throw new AutoGenerationAuthorizationError();
    }

    // 家計グループが現在も有効であることを確認する。
    const group = await reader.getGroup(groupId);

    if (
        !group ||
        group.groupId !== groupId ||
        group.status !== "ACTIVE"
    ) {
        throw new AutoGenerationAuthorizationError();
    }

    return {
        groupId,
        userId: createdByUserId,
        role: membership.role,
    };
}
