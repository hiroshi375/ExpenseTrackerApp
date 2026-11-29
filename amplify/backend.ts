import { defineBackend } from "@aws-amplify/backend";

import { PolicyStatement } from "aws-cdk-lib/aws-iam";
import { auth } from "./auth/resource";
import { data } from "./data/resource";
import { TRANSACTION_GROUP_INDEX } from "./data/transactionIndexes";
import { householdGroupApi } from "./functions/householdGroupApi/resource";
import { receiptRecognition } from "./functions/receiptRecognition/resource";
import { storage } from "./storage/resource";
const backend = defineBackend({
  auth,
  data,
  storage,
  receiptRecognition,
  householdGroupApi,
});

const { GroupMember, HouseholdGroup, Transaction } = backend.data.resources.tables;
const householdGroupLambda = backend.householdGroupApi.resources.lambda;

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
householdGroupLambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["dynamodb:BatchGetItem"],
    resources: [Transaction.tableArn],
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

// -----------------------------
// Bedrock Invoke権限
// -----------------------------
backend.receiptRecognition.resources.lambda.addToRolePolicy(
  new PolicyStatement({
    actions: ["bedrock:InvokeModel"],
    resources: ["*"],
  }),
);
