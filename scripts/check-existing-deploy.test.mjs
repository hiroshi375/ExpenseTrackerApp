import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const stack = "amplify-expensetrackerapp-satouhiroshi-sandbox-5a2597929c";
const directory = mkdtempSync(join(tmpdir(), "deploy-check-"));
test.after(() => rmSync(directory, { recursive: true, force: true }));

const existing = {
    TransactionTable: {
        Type: "Custom::AmplifyDynamoDBTable",
        Properties: {
            allowDestructiveGraphqlSchemaUpdates: false,
            replaceTableUponGsiUpdate: false,
            deletionProtectionEnabled: true,
            keySchema: [{ AttributeName: "id", KeyType: "HASH" }],
        },
    },
    TableManagerCustomProvider: { Type: "AWS::Lambda::Function", Properties: {} },
    Api: { Type: "AWS::AppSync::GraphQLApi", Properties: { Name: "existing" } },
};
const recurring = {
    Type: "AWS::DynamoDB::Table",
    DeletionPolicy: "Retain",
    UpdateReplacePolicy: "Retain",
    Properties: {
        AttributeDefinitions: ["groupId", "key"].map(AttributeName => ({ AttributeName, AttributeType: "S" })),
        KeySchema: [{ AttributeName: "groupId", KeyType: "HASH" }, { AttributeName: "key", KeyType: "RANGE" }],
        BillingMode: "PAY_PER_REQUEST",
        DeletionProtectionEnabled: true,
    },
};

function fixture(data, tables) {
    const path = mkdtempSync(join(directory, "cdk-"));
    const files = {}, Resources = {};
    for (const [id, children] of Object.entries({ data, recurringexpense83377E81: tables })) {
        if (!children) continue;
        const hash = String(Object.keys(files).length).repeat(64);
        const filename = id + ".nested.template.json";
        files[hash] = { source: { path: filename } };
        Resources[id] = { Type: "AWS::CloudFormation::Stack", Properties: { TemplateURL: "/" + hash + ".json" } };
        writeFileSync(join(path, filename), JSON.stringify({ Resources: children }));
    }
    writeFileSync(join(path, stack + ".assets.json"), JSON.stringify({ files }));
    writeFileSync(join(path, stack + ".template.json"), JSON.stringify({ Resources }));
    return path;
}

const baseline = fixture(existing);

const baselineWithRecurring = fixture(existing, {
    RecurringExpenseBA82813A: recurring,
});

function check(
    data,
    tables,
    { baselinePath = baseline, allowRecurringAddition = true } = {},
) {
    return spawnSync(
        process.execPath,
        [
            fileURLToPath(
                new URL("./check-existing-deploy.mjs", import.meta.url),
            ),
            fixture(data, tables),
            "--baseline",
            baselinePath,
            ...(allowRecurringAddition ? ["--allow-recurring-addition"] : []),
        ],
        { encoding: "utf8" },
    );
}

test("allows only the expected recurring table", () => {
    const result = check(existing, { RecurringExpenseBA82813A: recurring });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Allowed new tables: RecurringExpense\./);
});

for (const [name, mutate] of Object.entries({
    partition: (_, t) => t.Properties.KeySchema[0].AttributeName = "other",
    sort: (_, t) => t.Properties.KeySchema[1].AttributeName = "other",
    protection: (_, t) => t.Properties.DeletionProtectionEnabled = false,
    deletion: (_, t) => delete t.DeletionPolicy,
    replacement: (_, t) => delete t.UpdateReplacePolicy,
    condition: (_, t) => t.Condition = "Optional",
    extra: (d, t) => d.Unexpected = t,
    removal: d => delete d.TransactionTable,
    rename: d => d.TransactionTable.Properties.tableName = "replacement",
    key: d => d.TransactionTable.Properties.keySchema = [],
    index: d => d.TransactionTable.Properties.globalSecondaryIndexes = [{}],
    api: d => delete d.Api,
})) {
    test("blocks " + name, () => {
        const data = structuredClone(existing), table = structuredClone(recurring);
        mutate(data, table);
        const result = check(data, { RecurringExpenseBA82813A: table });
        assert.equal(result.status, 1);
        assert.match(result.stderr, /(data|recurringexpense83377E81)\//);
    });
}

// ==================================================
// 定期支出自動生成配信：既存テーブル保護
// ==================================================

function checkStrict(
    data = existing,
    tables = {
        RecurringExpenseBA82813A: recurring,
    },
    baselinePath = baselineWithRecurring,
) {
    return check(data, tables, {
        baselinePath,
        allowRecurringAddition: false,
    });
}

test("strict mode allows unchanged existing tables", () => {
    const result = checkStrict();

    assert.equal(result.status, 0, result.stderr);

    assert.match(
        result.stdout,
        /New protected resources: 0\./,
    );

    assert.doesNotMatch(
        result.stdout,
        /Allowed new tables/,
    );
});

test("strict mode blocks recurring table addition", () => {
    const result = checkStrict(
        existing,
        { RecurringExpenseBA82813A: recurring },
        baseline,
    );

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /RecurringExpenseBA82813A/,
    );
});

test("strict mode blocks recurring table removal", () => {
    const result = checkStrict(existing, {});

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /RecurringExpenseBA82813A/,
    );
});

test("strict mode blocks recurring table rename", () => {
    const result = checkStrict(existing, {
        RenamedRecurringExpense: recurring,
    });

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /RecurringExpenseBA82813A/,
    );
});

test("strict mode blocks unexpected new table", () => {
    const result = checkStrict(existing, {
        RecurringExpenseBA82813A: recurring,
        UnexpectedTable: recurring,
    });

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /UnexpectedTable/,
    );
});

for (const [name, mutate] of Object.entries({
    partition: t =>
        t.Properties.KeySchema[0].AttributeName = "other",

    sort: t =>
        t.Properties.KeySchema[1].AttributeName = "other",

    index: t =>
        t.Properties.GlobalSecondaryIndexes = [{}],

    protection: t =>
        t.Properties.DeletionProtectionEnabled = false,

    deletion: t =>
        t.DeletionPolicy = "Delete",

    replacement: t =>
        t.UpdateReplacePolicy = "Delete",

    condition: t =>
        t.Condition = "Optional",
})) {
    test("strict mode blocks existing recurring " + name, () => {
        const table = structuredClone(recurring);

        mutate(table);

        const result = checkStrict(existing, {
            RecurringExpenseBA82813A: table,
        });

        assert.equal(result.status, 1);

        assert.match(
            result.stderr,
            /RecurringExpenseBA82813A/,
        );
    });
}

test("strict mode blocks unchanged unsafe native table", () => {
    const table = structuredClone(recurring);

    table.Properties.DeletionProtectionEnabled = false;

    const tables = {
        RecurringExpenseBA82813A: table,
    };

    const unsafeBaseline = fixture(existing, tables);

    const result = checkStrict(
        existing,
        tables,
        unsafeBaseline,
    );

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /native table protection is unsafe/,
    );
});

test("addition permission requires local baseline", () => {
    const result = spawnSync(process.execPath, [
        fileURLToPath(
            new URL(
                "./check-existing-deploy.mjs",
                import.meta.url,
            ),
        ),
        baselineWithRecurring,
        "--allow-recurring-addition",
    ], { encoding: "utf8" });

    assert.equal(result.status, 1);

    assert.match(
        result.stderr,
        /requires --baseline/,
    );
});

test("unknown command option is rejected", () => {
    const result = spawnSync(process.execPath, [
        fileURLToPath(
            new URL(
                "./check-existing-deploy.mjs",
                import.meta.url,
            ),
        ),
        baselineWithRecurring,
        "--baseline",
        baselineWithRecurring,
        "--unknown-option",
    ], { encoding: "utf8" });

    assert.equal(result.status, 1);

    assert.match(result.stderr, /Usage:/);
});
