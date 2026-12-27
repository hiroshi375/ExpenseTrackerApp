import assert from "node:assert/strict";
import { test } from "node:test";

import {
    App,
    Stack,
} from "aws-cdk-lib";

import {
    Match,
    Template,
} from "aws-cdk-lib/assertions";

import {
    Code,
    Function as LambdaFunction,
    Runtime,
} from "aws-cdk-lib/aws-lambda";

import {
    configureRecurringExpenseScheduler,
} from "../amplify/recurringExpenseScheduler";


// ==================================================
// テスト専用AWS構成
// AWSへのデプロイは行わない。
// ==================================================

const app = new App();

const stack = new Stack(
    app,
    "RecurringExpenseSchedulerTest",
    {
        env: {
            account: "111111111111",
            region: "ap-northeast-1",
        },
    },
);

const lambda = new LambdaFunction(
    stack,
    "AutoGenerationLambda",
    {
        runtime: Runtime.NODEJS_22_X,
        handler: "index.handler",

        code: Code.fromInline(
            "exports.handler = async () => ({});",
        ),
    },
);

configureRecurringExpenseScheduler(
    stack,
    lambda,
);

const template = Template.fromStack(stack);

const lambdaArn = stack.resolve(
    lambda.functionArn,
);

const lambdaName = stack.resolve(
    lambda.functionName,
);

const scheduleGroupId = template.getResourceId(
    "AWS::Scheduler::ScheduleGroup",
);

// キューの識別には構成上の論理IDを利用する。
// 同一設定の2つのキューを区別する。

const queues = template.findResources(
    "AWS::SQS::Queue",
);

const schedulerQueueIds = Object.keys(queues)
    .filter((id) =>
        id.includes("SchedulerFailureQueue"),
    );

const lambdaQueueIds = Object.keys(queues)
    .filter((id) =>
        id.includes("LambdaFailureQueue"),
    );

assert.equal(schedulerQueueIds.length, 1);
assert.equal(lambdaQueueIds.length, 1);

const schedulerQueueArn = {
    "Fn::GetAtt": [
        schedulerQueueIds[0],
        "Arn",
    ],
};

const lambdaQueueArn = {
    "Fn::GetAtt": [
        lambdaQueueIds[0],
        "Arn",
    ],
};


// ==================================================
// Scheduler本体
// ==================================================

test("01 Schedulerは1個だけ作成する", () => {
    template.resourceCountIs(
        "AWS::Scheduler::Schedule",
        1,
    );
});

test("02 Scheduler専用グループを作成する", () => {
    template.resourceCountIs(
        "AWS::Scheduler::ScheduleGroup",
        1,
    );

    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            GroupName: {
                Ref: scheduleGroupId,
            },
        },
    );
});

test("03 Schedulerは初期状態で無効", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            State: "DISABLED",
        },
    );
});

test("04 毎日00:10に日本時間で実行する", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            ScheduleExpression:
                "cron(10 0 * * ? *)",

            ScheduleExpressionTimezone:
                "Asia/Tokyo",
        },
    );
});

test("05 Flexible Time WindowはOFF", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            FlexibleTimeWindow: {
                Mode: "OFF",
            },
        },
    );
});

test("06 実行予定日時をLambdaに渡す", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            Target: {
                Input: JSON.stringify({
                    scheduledTime:
                        "<aws.scheduler.scheduled-time>",
                }),
            },
        },
    );
});

test("07 Scheduler再試行は2回・最大3600秒", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            Target: {
                RetryPolicy: {
                    MaximumEventAgeInSeconds: 3600,
                    MaximumRetryAttempts: 2,
                },
            },
        },
    );
});

test("08 呼び出し先は自動生成Lambdaのみ", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            Target: {
                Arn: lambdaArn,
            },
        },
    );
});


// ==================================================
// Scheduler専用IAM
// ==================================================

test("09 IAM信頼条件を専用グループに限定する", () => {
    template.hasResourceProperties(
        "AWS::IAM::Role",
        {
            AssumeRolePolicyDocument: {
                Statement: Match.arrayWith([
                    Match.objectLike({
                        Effect: "Allow",

                        Action: "sts:AssumeRole",

                        Principal: {
                            Service:
                                "scheduler.amazonaws.com",
                        },

                        Condition: {
                            StringEquals: {
                                "aws:SourceAccount":
                                    "111111111111",
                            },

                            ArnEquals: {
                                "aws:SourceArn":
                                    Match.anyValue(),
                            },
                        },
                    }),
                ]),
            },
        },
    );

    const roles = template.findResources(
        "AWS::IAM::Role",
    );

    const schedulerRoles = Object.values(roles)
        .filter((resource) =>
            JSON.stringify(resource)
                .includes("scheduler.amazonaws.com"),
        );

    assert.equal(schedulerRoles.length, 1);

    const serialized = JSON.stringify(
        schedulerRoles[0],
    );

    assert.ok(
        serialized.includes(scheduleGroupId),
    );

    assert.ok(
        serialized.includes("schedule-group"),
    );
});

test("10 SchedulerのIAM権限を2操作に限定する", () => {
    const roleId = template.getResourceId(
        "AWS::IAM::Role",
        {
            Properties: {
                AssumeRolePolicyDocument: {
                    Statement: Match.arrayWith([
                        Match.objectLike({
                            Principal: {
                                Service:
                                    "scheduler.amazonaws.com",
                            },
                        }),
                    ]),
                },
            },
        },
    );

    const policies = template.findResources(
        "AWS::IAM::Policy",
    );

    const schedulerPolicies = Object.values(
        policies,
    ).filter((resource) =>
        JSON.stringify(
            resource.Properties.Roles ?? [],
        ).includes(roleId),
    );

    assert.equal(
        schedulerPolicies.length,
        1,
    );

    const statements =
        schedulerPolicies[0]
            .Properties
            .PolicyDocument
            .Statement;

    assert.equal(statements.length, 2);

    const actions = statements.flatMap(
        (statement: { Action: string | string[] }) =>
            Array.isArray(statement.Action)
                ? statement.Action
                : [statement.Action],
    );

    assert.deepEqual(
        actions.sort(),
        [
            "lambda:InvokeFunction",
            "sqs:SendMessage",
        ].sort(),
    );

    const invokeStatement = statements.find(
        (statement: { Action: string }) =>
            statement.Action === "lambda:InvokeFunction",
    );

    const sendStatement = statements.find(
        (statement: { Action: string }) =>
            statement.Action === "sqs:SendMessage",
    );

    assert.ok(invokeStatement);
    assert.ok(sendStatement);

    assert.deepEqual(
        invokeStatement.Resource,
        lambdaArn,
    );

    assert.deepEqual(
        sendStatement.Resource,
        schedulerQueueArn,
    );
});


// ==================================================
// SQS失敗イベント保存
// ==================================================

test("11 失敗保存用SQSは2個だけ作成する", () => {
    template.resourceCountIs(
        "AWS::SQS::Queue",
        2,
    );
});

test("12 SQSは暗号化し14日間保持する", () => {
    template.resourcePropertiesCountIs(
        "AWS::SQS::Queue",
        {
            SqsManagedSseEnabled: true,
            MessageRetentionPeriod: 1209600,
        },
        2,
    );
});

test("13 SQSは非暗号化通信を拒否する", () => {
    template.resourcePropertiesCountIs(
        "AWS::SQS::QueuePolicy",
        {
            PolicyDocument: {
                Statement: Match.arrayWith([
                    Match.objectLike({
                        Effect: "Deny",

                        Condition: {
                            Bool: {
                                "aws:SecureTransport":
                                    "false",
                            },
                        },
                    }),
                ]),
            },
        },
        2,
    );
});

test("14 Scheduler配信失敗は専用SQSに保存する", () => {
    template.hasResourceProperties(
        "AWS::Scheduler::Schedule",
        {
            Target: {
                DeadLetterConfig: {
                    Arn: schedulerQueueArn,
                },
            },
        },
    );
});


// ==================================================
// Lambda非同期再試行
// ==================================================

test("15 Lambda再試行は2回・最大3600秒", () => {
    template.resourceCountIs(
        "AWS::Lambda::EventInvokeConfig",
        1,
    );

    template.hasResourceProperties(
        "AWS::Lambda::EventInvokeConfig",
        {
            FunctionName: lambdaName,

            Qualifier: "$LATEST",

            MaximumEventAgeInSeconds: 3600,

            MaximumRetryAttempts: 2,
        },
    );
});

test("16 Lambda失敗先と転送権限を限定する", () => {
    template.hasResourceProperties(
        "AWS::Lambda::EventInvokeConfig",
        {
            DestinationConfig: {
                OnFailure: {
                    Destination: lambdaQueueArn,
                },

                OnSuccess: Match.absent(),
            },
        },
    );

    template.hasResourceProperties(
        "AWS::IAM::Policy",
        {
            PolicyDocument: {
                Statement: Match.arrayWith([
                    Match.objectLike({
                        Effect: "Allow",

                        Action: "sqs:SendMessage",

                        Resource: lambdaQueueArn,
                    }),
                ]),
            },
        },
    );
});


// ==================================================
// CloudWatch・SNS
// ==================================================

test("17 CloudWatchアラーム7個を正しく設定する", () => {
    template.resourceCountIs(
        "AWS::CloudWatch::Alarm",
        7,
    );

    const expectedMetrics = [
        ["AWS/Scheduler", "TargetErrorCount", "Sum"],
        ["AWS/Scheduler", "InvocationDroppedCount", "Sum"],
        ["AWS/Lambda", "Errors", "Sum"],
        ["AWS/Lambda", "AsyncEventsDropped", "Sum"],
        ["AWS/Lambda", "DestinationDeliveryFailures", "Sum"],
    ];

    for (const [
        namespace,
        metricName,
        statistic,
    ] of expectedMetrics) {
        template.hasResourceProperties(
            "AWS::CloudWatch::Alarm",
            {
                Namespace: namespace,
                MetricName: metricName,
                Statistic: statistic,
                Threshold: 1,
                Period: 300,
                EvaluationPeriods: 1,
                DatapointsToAlarm: 1,
                TreatMissingData: "notBreaching",
                ComparisonOperator:
                    "GreaterThanOrEqualToThreshold",
            },
        );
    }

    template.resourcePropertiesCountIs(
        "AWS::CloudWatch::Alarm",
        {
            Namespace: "AWS/SQS",

            MetricName:
                "ApproximateNumberOfMessagesVisible",

            Statistic: "Maximum",

            Threshold: 1,

            Period: 300,

            EvaluationPeriods: 1,

            DatapointsToAlarm: 1,

            TreatMissingData: "notBreaching",

            ComparisonOperator:
                "GreaterThanOrEqualToThreshold",
        },
        2,
    );
});

test("18 全アラームは専用SNSに通知する", () => {
    template.resourceCountIs(
        "AWS::SNS::Topic",
        1,
    );

    template.resourceCountIs(
        "AWS::SNS::Subscription",
        0,
    );

    const topicId = template.getResourceId(
        "AWS::SNS::Topic",
    );

    template.resourcePropertiesCountIs(
        "AWS::CloudWatch::Alarm",
        {
            AlarmActions: [
                {
                    Ref: topicId,
                },
            ],
        },
        7,
    );
});


// ==================================================
// 安全性
// ==================================================

test("19 DynamoDBや自動再投入構成を追加しない", () => {
    const forbiddenTypes = [
        "AWS::DynamoDB::Table",
        "AWS::DynamoDB::GlobalTable",
        "Custom::AmplifyDynamoDBTable",
        "AWS::Lambda::EventSourceMapping",
        "AWS::Events::Rule",
        "AWS::Pipes::Pipe",
    ];

    for (const resourceType of forbiddenTypes) {
        template.resourceCountIs(
            resourceType,
            0,
        );
    }

    template.resourceCountIs(
        "AWS::Lambda::Function",
        1,
    );
});

test("20 異なるスタックへの配置を拒否する", () => {
    const otherStack = new Stack(
        new App(),
        "OtherStack",
    );

    assert.throws(
        () =>
            configureRecurringExpenseScheduler(
                otherStack,
                lambda,
            ),

        /must use the Lambda stack/,
    );
});
