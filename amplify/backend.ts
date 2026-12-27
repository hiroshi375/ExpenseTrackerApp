import { defineBackend } from "@aws-amplify/backend";

import { ArnFormat, Aspects, CfnResource, RemovalPolicy, Stack } from "aws-cdk-lib";
import { AttributeType, BillingMode, Table } from "aws-cdk-lib/aws-dynamodb";
import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { TRANSACTION_GROUP_INDEX } from "./data/transactionIndexes";
import { INCOME_DATE_INDEX } from "./data/incomeIndexes";
import { householdGroupApi } from "./functions/householdGroupApi/resource";
import { recurringExpenseAutoGeneration } from "./functions/recurringExpenseAutoGeneration/resource";
import { OCR_MODEL_ID, OCR_PROFILE_ID } from "./functions/receiptRecognition/model";
import { receiptRecognition } from "./functions/receiptRecognition/resource";
import { storage } from "./storage/resource";
import { configureRecurringExpenseScheduler } from "./recurringExpenseScheduler";
const backend = defineBackend({
  auth,
  data,
  storage,
  receiptRecognition,
  householdGroupApi,
  recurringExpenseAutoGeneration,
});

// Run after Amplify's sandbox aspect, which otherwise enables replacement on GSI changes.
Aspects.of(backend.stack).add({
  visit(construct) {
    // Amplify's sandbox defaults also change native DynamoDB table retention.
    if ((construct === receiptRegistration.node.defaultChild || construct === monthlyBudget.node.defaultChild || construct === recurringExpense.node.defaultChild) &&
        construct instanceof CfnResource) {
      construct.applyRemovalPolicy(RemovalPolicy.RETAIN);
    }
    if (construct instanceof CfnResource &&
        construct.cfnResourceType === "Custom::AmplifyDynamoDBTable") {
      construct.addPropertyOverride("allowDestructiveGraphqlSchemaUpdates", false);
      construct.addPropertyOverride("replaceTableUponGsiUpdate", false);
      construct.addPropertyOverride("deletionProtectionEnabled", true);
    }
  },
}, { priority: 1000 });

const { Category, GroupMember, HouseholdGroup, Transaction } = backend.data.resources.tables;
const householdGroupLambda = backend.householdGroupApi.resources.lambda;
const autoGenerationLambda =
    backend.recurringExpenseAutoGeneration.resources.lambda;
const receiptRegistration = new Table(backend.createStack("receipt-registration"), "ReceiptRegistration", {
  partitionKey: { name: "id", type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  deletionProtection: true,
  removalPolicy: RemovalPolicy.RETAIN,
});
const monthlyBudget = new Table(backend.createStack("monthly-budget"), "GroupMonthlyBudget", {
  partitionKey: { name: "groupId", type: AttributeType.STRING },
  sortKey: { name: "month", type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  deletionProtection: true,
  removalPolicy: RemovalPolicy.RETAIN,
});
const recurringExpense = new Table(backend.createStack("recurring-expense"), "RecurringExpense", {
  partitionKey: { name: "groupId", type: AttributeType.STRING },
  sortKey: { name: "key", type: AttributeType.STRING },
  billingMode: BillingMode.PAY_PER_REQUEST,
  deletionProtection: true,
  removalPolicy: RemovalPolicy.RETAIN,
});
backend.householdGroupApi.addEnvironment("RECURRING_EXPENSE_TABLE_NAME", recurringExpense.tableName);
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:GetItem", "dynamodb:Query"],
  resources: [recurringExpense.tableArn],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:PutItem", "dynamodb:ConditionCheckItem"],
  resources: [recurringExpense.tableArn],
  conditions: { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } },
}));
backend.householdGroupApi.addEnvironment("GROUP_MONTHLY_BUDGET_TABLE_NAME", monthlyBudget.tableName);
backend.householdGroupApi.addEnvironment("RECEIPT_REGISTRATION_TABLE_NAME", receiptRegistration.tableName);
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:GetItem"],
  resources: [receiptRegistration.tableArn, monthlyBudget.tableArn],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:PutItem"],
  resources: [receiptRegistration.tableArn, monthlyBudget.tableArn],
  conditions: { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } },
}));

backend.householdGroupApi.addEnvironment("CATEGORY_TABLE_NAME", Category.tableName);
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:PutItem", "dynamodb:UpdateItem"],
  resources: [Category.tableArn],
  conditions: {
    StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
  },
}));

householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:Scan"],
  resources: [Category.tableArn],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:ConditionCheckItem"],
  resources: [Category.tableArn],
}));

const receiptBucket = backend.storage.resources.bucket;
backend.householdGroupApi.addEnvironment("RECEIPT_BUCKET", receiptBucket.bucketName);
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["s3:GetObject"],
  resources: [receiptBucket.arnForObjects("receipt/*"), receiptBucket.arnForObjects("group-receipt/*")],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["s3:PutObject"],
  resources: [receiptBucket.arnForObjects("group-receipt/*")],
}));

householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:GetItem"],
    resources: [GroupMember.tableArn, HouseholdGroup.tableArn, Transaction.tableArn],
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:PutItem"],
    resources: [GroupMember.tableArn, HouseholdGroup.tableArn, Transaction.tableArn],
    conditions: {
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
    },
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:ConditionCheckItem"],
    resources: [GroupMember.tableArn, HouseholdGroup.tableArn],
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:Query"],
    resources: [`${Transaction.tableArn}/index/${TRANSACTION_GROUP_INDEX}`],
  }),
);
const { Income } = backend.data.resources.tables;
backend.householdGroupApi.addEnvironment("INCOME_TABLE_NAME", Income.tableName);
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:GetItem"],
  resources: [Income.tableArn],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:PutItem"],
  resources: [Income.tableArn],
  conditions: { StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" } },
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["dynamodb:Query"],
  resources: [`${Income.tableArn}/index/${INCOME_DATE_INDEX}`],
}));

const { ApprovalRequest, ApprovalHistory } = backend.data.resources.tables;
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:BatchGetItem"],
    resources: [Transaction.tableArn, ApprovalRequest.tableArn, Category.tableArn],
  }),
);
const approvalReadOnly = process.env.APPROVAL_READ_ONLY ?? "0";
if (approvalReadOnly !== "0" && approvalReadOnly !== "1") {
  throw new Error("APPROVAL_READ_ONLY must be 0 or 1.");
}
backend.householdGroupApi.addEnvironment("APPROVAL_READ_ONLY", approvalReadOnly);
backend.householdGroupApi.addEnvironment("APPROVAL_REQUEST_TABLE_NAME", ApprovalRequest.tableName);
backend.householdGroupApi.addEnvironment("APPROVAL_HISTORY_TABLE_NAME", ApprovalHistory.tableName);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:PutItem"],
    resources: [ApprovalRequest.tableArn, ApprovalHistory.tableArn],
    conditions: {
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
    },
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:GetItem"],
    resources: [ApprovalRequest.tableArn],
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:UpdateItem"],
    resources: [ApprovalRequest.tableArn],
    conditions: {
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
    },
  }),
);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:Query"],
    resources: [`${ApprovalRequest.tableArn}/index/approvalRequestsByTransaction`, ApprovalHistory.tableArn],
  }),
);
backend.householdGroupApi.addEnvironment("TRANSACTION_TABLE_NAME", Transaction.tableName);
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:UpdateItem"],
    resources: [Transaction.tableArn, HouseholdGroup.tableArn],
    conditions: {
      StringEquals: { "dynamodb:EnclosingOperation": "TransactWriteItems" },
    },
  }),
);
backend.householdGroupApi.addEnvironment(
  "GROUP_MEMBER_TABLE_NAME",
  GroupMember.tableName,
);
backend.householdGroupApi.addEnvironment(
  "HOUSEHOLD_GROUP_TABLE_NAME",
  HouseholdGroup.tableName,
);
backend.householdGroupApi.addEnvironment(
  "COGNITO_ISSUER",
  `https://${backend.auth.resources.userPool.userPoolProviderName}`,
);

const stack = Stack.of(householdGroupLambda);
const profileArn = stack.formatArn({
  service: "bedrock", resource: "inference-profile",
  resourceName: OCR_PROFILE_ID, arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
});
const foundationModels = ["ap-northeast-1", "ap-northeast-3"].map((region) => stack.formatArn({
  service: "bedrock", region, account: "", resource: "foundation-model",
  resourceName: OCR_MODEL_ID, arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["bedrock:InvokeModel"],
  resources: [profileArn],
}));
householdGroupLambda.addToRolePolicy(new PolicyStatement({
  actions: ["bedrock:InvokeModel"],
  resources: foundationModels,
  conditions: { StringEquals: { "bedrock:InferenceProfileArn": profileArn } },
}));


// ==================================================
// 定期支出自動生成専用Lambda
// ==================================================

// 現在の環境に属する既存DynamoDBテーブルを参照する。
// テーブル名を直接指定しないことで、
// Sandboxと本番環境の混在を防止する。

backend.recurringExpenseAutoGeneration.addEnvironment(
    "HOUSEHOLD_GROUP_TABLE_NAME",
    HouseholdGroup.tableName,
);

backend.recurringExpenseAutoGeneration.addEnvironment(
    "GROUP_MEMBER_TABLE_NAME",
    GroupMember.tableName,
);

backend.recurringExpenseAutoGeneration.addEnvironment(
    "RECURRING_EXPENSE_TABLE_NAME",
    recurringExpense.tableName,
);

backend.recurringExpenseAutoGeneration.addEnvironment(
    "TRANSACTION_TABLE_NAME",
    Transaction.tableName,
);

backend.recurringExpenseAutoGeneration.addEnvironment(
    "CATEGORY_TABLE_NAME",
    Category.tableName,
);

// 初期状態では必ず無効とする。
// handler.ts側の有効化判定は⑦-6で実装する。

backend.recurringExpenseAutoGeneration.addEnvironment(
    "AUTO_GENERATION_ENABLED",
    "false",
);

// 有効化日が承認されるまでは仮の将来日を設定する。
// この日付は実際の自動生成開始日ではない。

backend.recurringExpenseAutoGeneration.addEnvironment(
    "AUTO_GENERATION_START_DATE",
    "9999-12-31",
);


// ==================================================
// 定期支出自動生成：読み取り専用IAM権限
// ==================================================

// 登録者のメンバー資格、家計グループの状態、
// 定期支出ルールおよび発生履歴を確認する。

autoGenerationLambda.addToRolePolicy(
    new PolicyStatement({
        actions: [
            "dynamodb:GetItem",
        ],
        resources: [
            HouseholdGroup.tableArn,
            GroupMember.tableArn,
            recurringExpense.tableArn,
        ],
    }),
);

// 有効な定期支出ルールをページ単位で取得する。
// Scan権限はRecurringExpenseだけに限定する。

autoGenerationLambda.addToRolePolicy(
    new PolicyStatement({
        actions: [
            "dynamodb:Scan",
        ],
        resources: [
            recurringExpense.tableArn,
        ],
    }),
);


// ==================================================
// 定期支出自動生成：トランザクション限定IAM権限
// ==================================================

// 支出登録直前に、メンバー・グループ・カテゴリ・
// 定期支出ルールの状態を再確認する。

autoGenerationLambda.addToRolePolicy(
    new PolicyStatement({
        actions: [
            "dynamodb:ConditionCheckItem",
        ],
        resources: [
            HouseholdGroup.tableArn,
            GroupMember.tableArn,
            Category.tableArn,
            recurringExpense.tableArn,
        ],
        conditions: {
            StringEquals: {
                "dynamodb:EnclosingOperation":
                    "TransactWriteItems",
            },
        },
    }),
);

// 発生履歴と支出明細の一括登録のみを許可する。
// トランザクション外のPutItemは許可しない。

autoGenerationLambda.addToRolePolicy(
    new PolicyStatement({
        actions: [
            "dynamodb:PutItem",
        ],
        resources: [
            recurringExpense.tableArn,
            Transaction.tableArn,
        ],
        conditions: {
            StringEquals: {
                "dynamodb:EnclosingOperation":
                    "TransactWriteItems",
            },
        },
    }),
);

// ==================================================
// 定期支出自動生成：Scheduler・再試行・異常監視
// ==================================================

configureRecurringExpenseScheduler(
    Stack.of(autoGenerationLambda),
    autoGenerationLambda,
);
