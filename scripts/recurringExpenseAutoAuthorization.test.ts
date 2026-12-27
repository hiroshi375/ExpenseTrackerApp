import { test, type TestContext } from "node:test";
import { strict as assert } from "node:assert";

import {
    GetCommand,
    type GetCommandInput,
} from "@aws-sdk/lib-dynamodb";

import {
    dynamo,
} from "../amplify/functions/householdGroupApi/dynamo";

import {
    requireAutoGenerationMembership,
    AutoGenerationAuthorizationError,
} from "../amplify/functions/recurringExpenseAutoGeneration/authorization";

const tables = {
    membership: "mock-membership",
    group: "mock-group",
};

const identity = {
    groupId: "test-group",
    createdByUserId: "test-owner",
};

const baseMembership = {
    groupId: identity.groupId,
    userId: identity.createdByUserId,
    role: "OWNER",
    status: "ACTIVE",
};

const baseGroup = {
    groupId: identity.groupId,
    status: "ACTIVE",
};

type MockItem = Record<string, unknown>;

function setup(
    t: TestContext,
    options: {
        membership?: MockItem | null;
        group?: MockItem | null;
        failMembership?: boolean;
        failGroup?: boolean;
    } = {},
) {
    const requests: GetCommandInput[] = [];

    t.mock.method(
        dynamo,
        "send",
        async (command: unknown) => {
            if (!(command instanceof GetCommand)) {
                throw new Error(
                    "Unexpected AWS command blocked",
                );
            }

            requests.push(command.input);

            if (
                command.input.TableName ===
                tables.membership
            ) {
                if (options.failMembership) {
                    throw new Error(
                        "Mock membership read failure",
                    );
                }

                const item =
                    options.membership === undefined
                        ? baseMembership
                        : options.membership;

                return {
                    Item: item ?? undefined,
                };
            }

            if (
                command.input.TableName ===
                tables.group
            ) {
                if (options.failGroup) {
                    throw new Error(
                        "Mock group read failure",
                    );
                }

                const item =
                    options.group === undefined
                        ? baseGroup
                        : options.group;

                return {
                    Item: item ?? undefined,
                };
            }

            throw new Error(
                "Unexpected table access blocked",
            );
        },
    );

    return { requests };
}

function authorize() {
    return requireAutoGenerationMembership(
        tables,
        identity,
    );
}

// ==================================================
// 1. 正常系
// ==================================================

test("01 有効なOWNERを許可する", async (t) => {
    setup(t);

    assert.deepEqual(
        await authorize(),
        {
            groupId: identity.groupId,
            userId: identity.createdByUserId,
            role: "OWNER",
        },
    );
});

test("02 有効なADMINを許可する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            role: "ADMIN",
        },
    });

    assert.equal(
        (await authorize()).role,
        "ADMIN",
    );
});

test("03 作成者本人のメンバー情報を取得する", async (t) => {
    const { requests } = setup(t);

    await authorize();

    assert.equal(requests.length, 2);

    assert.equal(
        requests[0].TableName,
        tables.membership,
    );

    assert.deepEqual(
        requests[0].Key,
        {
            groupId: identity.groupId,
            userId: identity.createdByUserId,
        },
    );
});

test("04 対象の家計グループを取得する", async (t) => {
    const { requests } = setup(t);

    await authorize();

    assert.equal(
        requests[1].TableName,
        tables.group,
    );

    assert.deepEqual(
        requests[1].Key,
        {
            groupId: identity.groupId,
        },
    );
});

test("05 強い整合性のある読み取りを使用する", async (t) => {
    const { requests } = setup(t);

    await authorize();

    assert.equal(requests.length, 2);

    for (const request of requests) {
        assert.equal(
            request.ConsistentRead,
            true,
        );
    }
});

// ==================================================
// 2. メンバー資格・権限
// ==================================================

test("06 MEMBERを拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            role: "MEMBER",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("07 APPROVERを拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            role: "APPROVER",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("08 不正な権限を拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            role: "UNKNOWN",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("09 無効なメンバーを拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            status: "INACTIVE",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("10 存在しないメンバーを拒否する", async (t) => {
    setup(t, {
        membership: null,
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("11 別グループのメンバー情報を拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            groupId: "another-group",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("12 作成者と異なるユーザー情報を拒否する", async (t) => {
    setup(t, {
        membership: {
            ...baseMembership,
            userId: "another-user",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

// ==================================================
// 3. グループの有効性
// ==================================================

test("13 無効な家計グループを拒否する", async (t) => {
    setup(t, {
        group: {
            ...baseGroup,
            status: "INACTIVE",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("14 存在しない家計グループを拒否する", async (t) => {
    setup(t, {
        group: null,
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

test("15 異なる家計グループ情報を拒否する", async (t) => {
    setup(t, {
        group: {
            ...baseGroup,
            groupId: "another-group",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );
});

// ==================================================
// 4. 不正な入力
// ==================================================

test("16 空のグループIDを拒否する", async (t) => {
    const { requests } = setup(t);

    for (const groupId of ["", "   "]) {
        await assert.rejects(
            () => requireAutoGenerationMembership(
                tables,
                {
                    ...identity,
                    groupId,
                },
            ),
            AutoGenerationAuthorizationError,
        );
    }

    assert.equal(requests.length, 0);
});

test("17 空の作成者IDを拒否する", async (t) => {
    const { requests } = setup(t);

    for (const createdByUserId of ["", "   "]) {
        await assert.rejects(
            () => requireAutoGenerationMembership(
                tables,
                {
                    ...identity,
                    createdByUserId,
                },
            ),
            AutoGenerationAuthorizationError,
        );
    }

    assert.equal(requests.length, 0);
});

test("18 テーブル名の設定不備を拒否する", async (t) => {
    const { requests } = setup(t);

    await assert.rejects(
        () => requireAutoGenerationMembership(
            {
                ...tables,
                membership: "",
            },
            identity,
        ),
        /authorization tables are required/,
    );

    await assert.rejects(
        () => requireAutoGenerationMembership(
            {
                ...tables,
                group: "   ",
            },
            identity,
        ),
        /authorization tables are required/,
    );

    assert.equal(requests.length, 0);
});

// ==================================================
// 5. 異常系・再認可
// ==================================================

test("19 メンバー読み取りエラーを通知する", async (t) => {
    setup(t, {
        failMembership: true,
    });

    await assert.rejects(
        authorize,
        (error: unknown) => {
            assert.ok(error instanceof Error);

            assert.ok(
                !(error instanceof
                    AutoGenerationAuthorizationError),
            );

            assert.equal(
                error.message,
                "Mock membership read failure",
            );

            return true;
        },
    );
});

test("20 グループ読み取りエラーを通知する", async (t) => {
    setup(t, {
        failGroup: true,
    });

    await assert.rejects(
        authorize,
        (error: unknown) => {
            assert.ok(error instanceof Error);

            assert.ok(
                !(error instanceof
                    AutoGenerationAuthorizationError),
            );

            assert.equal(
                error.message,
                "Mock group read failure",
            );

            return true;
        },
    );
});

test("21 認可失敗時はグループ取得を行わない", async (t) => {
    const { requests } = setup(t, {
        membership: {
            ...baseMembership,
            role: "MEMBER",
        },
    });

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );

    assert.equal(requests.length, 1);
});

test("22 再認可時に権限変更を検知する", async (t) => {
    const membership = {
        ...baseMembership,
    };

    const { requests } = setup(t, {
        membership,
    });

    assert.equal(
        (await authorize()).role,
        "OWNER",
    );

    membership.role = "MEMBER";

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );

    assert.equal(requests.length, 3);
});

test("23 再認可時にグループの無効化を検知する", async (t) => {
    const group = {
        ...baseGroup,
    };

    const { requests } = setup(t, {
        group,
    });

    await authorize();

    group.status = "INACTIVE";

    await assert.rejects(
        authorize,
        AutoGenerationAuthorizationError,
    );

    assert.equal(requests.length, 4);
});

test("24 認可エラーに個人情報を含めない", async (t) => {
    setup(t, {
        membership: null,
    });

    await assert.rejects(
        authorize,
        (error: unknown) => {
            assert.ok(
                error instanceof
                    AutoGenerationAuthorizationError,
            );

            assert.ok(
                !error.message.includes(
                    identity.groupId,
                ),
            );

            assert.ok(
                !error.message.includes(
                    identity.createdByUserId,
                ),
            );

            return true;
        },
    );
});
