import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

const stack = "amplify-expensetrackerapp-satouhiroshi-sandbox-5a2597929c";
const tableType = "Custom::AmplifyDynamoDBTable";
const incomeTableLocation = "data7552DF31/amplifyDataIncomeNestedStackIncomeNestedStackResource40EEC5C2/IncomeTable";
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
            resource.Type === "AWS::DynamoDB::Table" ||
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

function inspect(before, after) {
    const failures = [];
    const additions = [];
    const transaction = [...before].find(([id]) => id.endsWith("/TransactionTable"))?.[1];
    const tables = [...after].filter(([, resource]) => resource.Type === tableType);
    if (!tables.some(([id]) => id.endsWith("/TransactionTable")) ||
        ![...after.values()].some((resource) => resource.Type === "AWS::Lambda::Function")) {
        failures.push("Transaction table or Amplify table provider is missing.");
    }

    for (const id of new Set([...before.keys(), ...after.keys()])) {
        const current = before.get(id);
        const next = after.get(id);
        if (!current && next?.Type === tableType && id === incomeTableLocation) {
            const proposed = next.Properties;
            const source = transaction?.Properties;
            const nameParts = source?.tableName?.["Fn::Join"]?.[1];
            const expectedName = nameParts?.length === 3 && nameParts[0] === "Transaction-" &&
                nameParts[1]?.Ref && nameParts[2] === "-NONE"
                ? { "Fn::Join": ["", ["Income-", nameParts[1], "-NONE"]] }
                : null;
            const [index] = proposed?.globalSecondaryIndexes ?? [];
            const expectedKey = (hash, range) => [
                { attributeName: hash, keyType: "HASH" },
                { attributeName: range, keyType: "RANGE" },
            ];
            if (!expectedName || !source.ServiceToken ||
                !isDeepStrictEqual(proposed?.tableName, expectedName) ||
                !isDeepStrictEqual(proposed.ServiceToken, source.ServiceToken) ||
                !hasTableSafeguards(proposed) ||
                !isDeepStrictEqual(proposed.keySchema, expectedKey("groupId", "incomeId")) ||
                proposed.globalSecondaryIndexes?.length !== 1 ||
                index?.indexName !== "incomeByGroupDate" ||
                !isDeepStrictEqual(index.keySchema, expectedKey("groupId", "dateIncomeKey"))) {
                failures.push(`${id}: Income addition has an unexpected table name, provider, safeguards, key or index.`);
            } else {
                additions.push("Income");
            }
            continue;
        }
        if (!current || !next || current.Type !== next.Type) {
            failures.push(`${id}: protected resource added, removed or changed type.`);
            continue;
        }

        const old = current.Properties;
        const proposed = next.Properties;
        if (next.Type === tableType) {
            if (!hasTableSafeguards(proposed)) {
                failures.push(`${id}: destructive updates, GSI replacement or deletion protection settings are unsafe or unknown.`);
            }
            for (const key of ["attributeDefinitions", "globalSecondaryIndexes"]) {
                if (!isDeepStrictEqual(ordered(old[key] ?? []), ordered(proposed[key] ?? []))) {
                    failures.push(`${id}: ${key} changed; review separately from routine deployment.`);
                }
            }
            for (const key of ["DeletionPolicy", "UpdateReplacePolicy", "Condition"]) {
                if (!isDeepStrictEqual(current[key], next[key])) {
                    failures.push(`${id}: ${key} changed.`);
                }
            }
            for (const key of ["tableName", "keySchema", "ServiceToken", "localSecondaryIndexes"]) {
                if (!isDeepStrictEqual(old[key], proposed[key])) {
                    failures.push(`${id}: ${key} changed.`);
                }
            }
        } else if (!isDeepStrictEqual(old, proposed)) {
            failures.push(`${id}: DynamoDB or table provider definition changed.`);
        }
    }
    return { failures, additions };
}

try {
    const [candidate, option, baseline, ...extra] = process.argv.slice(2);
    if (!candidate || extra.length || (option ? option !== "--baseline" || !baseline : baseline)) {
        throw new Error("Usage: node scripts/check-existing-deploy.mjs <candidate-cdk.out> [--baseline <baseline-cdk.out>]");
    }
    const after = synthesized(candidate);
    const { failures, additions } = inspect(baseline ? synthesized(baseline) : deployed(), after);
    if (failures.length) throw new Error(failures.join("\n"));
    if (additions.length) console.log(`Allowed new tables: ${additions.join(", ")}.`);
    console.log("PASS: table identity, keys, indexes and provider are unchanged; deletion and replacement safeguards are enabled in the candidate.");
} catch (error) {
    console.error(`STOP: ${error.message}`);
    process.exitCode = 1;
}
