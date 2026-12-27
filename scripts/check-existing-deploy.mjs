import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const stack = "amplify-expensetrackerapp-satouhiroshi-sandbox-5a2597929c";
const tableType = "Custom::AmplifyDynamoDBTable";
const recurringExpenseLocation = "recurringexpense83377E81/RecurringExpenseBA82813A";
const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

function collect(template, parents, resources, readNested) {
    if (!template.Resources || typeof template.Resources !== "object") {
        throw new Error("Template resources could not be verified.");
    }
    for (const [id, resource] of Object.entries(template.Resources)) {
        const location = [...parents, id];
        if (resource.Type === "AWS::CloudFormation::Stack") {
            const { template: nested, readNested: readChildren } = readNested(id, resource);
            collect(nested, location, resources, readChildren);
        } else if (
            resource.Type === tableType ||
            resource.Type === "AWS::AppSync::GraphQLApi" ||
            resource.Type === "AWS::DynamoDB::Table" ||
            resource.Type === "AWS::DynamoDB::GlobalTable" ||
            (resource.Type === "AWS::Lambda::Function" &&
                (resource.Properties?.Handler?.startsWith("amplify-table-manager-handler.") ||
                    /TableManagerCustomProvider/.test(id)))
        ) {
            resources.set(location.join("/"), resource);
        }
    }
}

function synthesized(directory) {
    const assets = readJson(join(directory, stack + ".assets.json")).files;
    const readNested = (_id, resource) => {
        const url = JSON.stringify(resource.Properties.TemplateURL);
        const hash = url.match(/\/([0-9a-f]{64})\.json/)?.[1];
        const filename = assets[hash]?.source?.path;
        if (!filename || !/^[\w.-]+\.nested\.template\.json$/.test(filename)) {
            throw new Error("Cannot resolve a candidate nested stack.");
        }
        return { template: readJson(join(directory, filename)), readNested };
    };
    const resources = new Map();
    collect(readJson(join(directory, stack + ".template.json")), [], resources, readNested);
    return resources;
}

function deployed() {
    const aws = (...args) => JSON.parse(execFileSync("aws", [
        "--profile", process.env.AWS_PROFILE ?? "default",
        "--region", "ap-northeast-1", "--no-cli-pager", "--output", "json",
        "cloudformation", ...args,
    ], { encoding: "utf8" }));

    function readStack(stackId) {
        const { TemplateBody } = aws("get-template", "--stack-name", stackId);
        let nestedIds;
        return {
            template: typeof TemplateBody === "string" ? JSON.parse(TemplateBody) : TemplateBody,
            readNested(id) {
                nestedIds ??= new Map(aws("list-stack-resources", "--stack-name", stackId)
                    .StackResourceSummaries.map((resource) => [resource.LogicalResourceId, resource.PhysicalResourceId]));
                const physicalId = nestedIds.get(id);
                if (!physicalId) throw new Error(`Cannot locate deployed nested stack ${id}.`);
                return readStack(physicalId);
            },
        };
    }

    const resources = new Map();
    const { template, readNested } = readStack(stack);
    collect(template, [], resources, readNested);
    return resources;
}

function ordered(entries) {
    if (!Array.isArray(entries)) throw new Error("Unexpected table schema property.");
    return [...entries].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
}

function hasTableSafeguards(properties) {
    return properties?.allowDestructiveGraphqlSchemaUpdates === false &&
        properties.replaceTableUponGsiUpdate === false &&
        properties.deletionProtectionEnabled === true;
}

function isProtectedRecurringExpense(resource) {
    if (resource?.Type !== "AWS::DynamoDB::Table" ||
        resource.DeletionPolicy !== "Retain" ||
        resource.UpdateReplacePolicy !== "Retain" ||
        resource.Condition !== undefined || !resource.Properties) {
        return false;
    }
    // Tags do not define a table's identity, keys, or protection.
    const { Tags, ...properties } = resource.Properties;
    return isDeepStrictEqual(properties, {
        AttributeDefinitions: [
            { AttributeName: "groupId", AttributeType: "S" },
            { AttributeName: "key", AttributeType: "S" },
        ],
        BillingMode: "PAY_PER_REQUEST",
        DeletionProtectionEnabled: true,
        KeySchema: [
            { AttributeName: "groupId", KeyType: "HASH" },
            { AttributeName: "key", KeyType: "RANGE" },
        ],
    });
}

function inspect(before, after, { allowRecurringAddition = false } = {}) {
    const failures = [];
    const additions = [];
    const tables = [...after].filter(
        ([, resource]) => resource.Type === tableType,
    );
    if (
        !tables.some(([id]) => id.endsWith("/TransactionTable")) ||
        ![...after.values()].some(
            (resource) => resource.Type === "AWS::Lambda::Function",
        )
    ) {
        failures.push(
            "Transaction table or Amplify table provider is missing.",
        );
    }

    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const current = before.get(id);
        const next = after.get(id);
        if (
            allowRecurringAddition &&
            !current &&
            id === recurringExpenseLocation &&
            isProtectedRecurringExpense(next)
        ) {
            additions.push("RecurringExpense");
            continue;
        }
        if (!current || !next || current.Type !== next.Type) {
            failures.push(
                `${id}: protected resource added, removed or changed type.`,
            );
            continue;
        }

        const old = current.Properties;
        const proposed = next.Properties;
        // 既存のネイティブDynamoDBテーブルについても、
        // 削除保護と保持ポリシーを明示的に検証する。
        if (
            next.Type === "AWS::DynamoDB::Table" ||
            next.Type === "AWS::DynamoDB::GlobalTable"
        ) {
            if (
                proposed?.DeletionProtectionEnabled !== true ||
                next.DeletionPolicy !== "Retain" ||
                next.UpdateReplacePolicy !== "Retain" ||
                next.Condition !== undefined
            ) {
                failures.push(
                    `${id}: native table protection is unsafe or unknown.`,
                );
            }
        }
        if (next.Type !== "AWS::Lambda::Function") {
            for (const key of [
                "DeletionPolicy",
                "UpdateReplacePolicy",
                "Condition",
            ]) {
                if (!isDeepStrictEqual(current[key], next[key])) {
                    failures.push(`${id}: ${key} changed.`);
                }
            }
        }
        if (next.Type === tableType) {
            if (!hasTableSafeguards(proposed)) {
                failures.push(
                    `${id}: destructive updates, GSI replacement or deletion protection settings are unsafe or unknown.`,
                );
            }
            for (const key of [
                "attributeDefinitions",
                "globalSecondaryIndexes",
            ]) {
                if (
                    !isDeepStrictEqual(
                        ordered(old[key] ?? []),
                        ordered(proposed[key] ?? []),
                    )
                ) {
                    failures.push(
                        `${id}: ${key} changed; review separately from routine deployment.`,
                    );
                }
            }
            for (const key of [
                "tableName",
                "keySchema",
                "ServiceToken",
                "localSecondaryIndexes",
            ]) {
                if (!isDeepStrictEqual(old[key], proposed[key])) {
                    failures.push(`${id}: ${key} changed.`);
                }
            }
        } else if (!isDeepStrictEqual(old, proposed)) {
            failures.push(`${id}: protected resource definition changed.`);
        }
    }
    return { failures, additions };
}

try {
    const [candidate, ...options] = process.argv.slice(2);

    const usage =
        "Usage: node scripts/check-existing-deploy.mjs " +
        "<candidate-cdk.out> " +
        "[--baseline <baseline-cdk.out>] " +
        "[--allow-recurring-addition]";

    if (!candidate || candidate.startsWith("--")) {
        throw new Error(usage);
    }

    let baseline;
    let allowRecurringAddition = false;

    for (let i = 0; i < options.length; i++) {
        const option = options[i];

        if (option === "--baseline") {
            const value = options[++i];

            if (baseline !== undefined || !value || value.startsWith("--")) {
                throw new Error(usage);
            }

            baseline = value;
        } else if (option === "--allow-recurring-addition") {
            if (allowRecurringAddition) {
                throw new Error(usage);
            }

            allowRecurringAddition = true;
        } else {
            throw new Error(usage);
        }
    }

    // 新規テーブル追加許可はローカル比較に限定する。
    if (allowRecurringAddition && !baseline) {
        throw new Error("--allow-recurring-addition requires --baseline.");
    }

    const after = synthesized(candidate);

    const before = baseline ? synthesized(baseline) : deployed();

    const { failures, additions } = inspect(before, after, {
        allowRecurringAddition,
    });

    if (failures.length) {
        throw new Error(failures.join("\n"));
    }

    if (additions.length) {
        console.log(`Allowed new tables: ${additions.join(", ")}.`);
    } else {
        console.log("New protected resources: 0.");
    }

    console.log(
        "PASS: table identity, keys, indexes and provider " +
            "are unchanged; deletion and replacement safeguards " +
            "are enabled in the candidate.",
    );
} catch (error) {
    console.error(`STOP: ${error.message}`);
    process.exitCode = 1;
}
