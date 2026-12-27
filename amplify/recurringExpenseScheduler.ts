import {
    ArnFormat,
    Duration,
    Stack,
} from "aws-cdk-lib";

import {
    Alarm,
    ComparisonOperator,
    Metric,
    TreatMissingData,
} from "aws-cdk-lib/aws-cloudwatch";

import {
    SnsAction,
} from "aws-cdk-lib/aws-cloudwatch-actions";

import {
    PolicyStatement,
    Role,
    ServicePrincipal,
} from "aws-cdk-lib/aws-iam";

import {
    CfnEventInvokeConfig,
    IFunction,
} from "aws-cdk-lib/aws-lambda";

import {
    CfnSchedule,
    CfnScheduleGroup,
} from "aws-cdk-lib/aws-scheduler";

import {
    Topic,
} from "aws-cdk-lib/aws-sns";

import {
    Queue,
    QueueEncryption,
} from "aws-cdk-lib/aws-sqs";

import {
    Construct,
} from "constructs";


// ==================================================
// 定期支出自動生成：Scheduler・再試行・異常監視
// ==================================================

export function configureRecurringExpenseScheduler(
    scope: Construct,
    autoGenerationLambda: IFunction,
): void {
    const stack = Stack.of(scope);

    // Lambdaと関連リソースを同一スタックに配置する。
    // スタック間の循環依存を防止する。

    if (Stack.of(autoGenerationLambda) !== stack) {
        throw new Error(
            "Recurring expense scheduler must use the Lambda stack.",
        );
    }

    const schedulerScope = new Construct(
        scope,
        "RecurringExpenseAutomation",
    );


    // ==================================================
    // 1. 配信失敗・処理失敗イベントの保存
    // ==================================================

    const schedulerFailureQueue = new Queue(
        schedulerScope,
        "SchedulerFailureQueue",
        {
            encryption: QueueEncryption.SQS_MANAGED,
            enforceSSL: true,
            retentionPeriod: Duration.days(14),
        },
    );

    const lambdaFailureQueue = new Queue(
        schedulerScope,
        "LambdaFailureQueue",
        {
            encryption: QueueEncryption.SQS_MANAGED,
            enforceSSL: true,
            retentionPeriod: Duration.days(14),
        },
    );


    // ==================================================
    // 2. Scheduler専用グループ
    // ==================================================

    const scheduleGroup = new CfnScheduleGroup(
        schedulerScope,
        "ScheduleGroup",
    );

    const scheduleGroupArn = stack.formatArn({
        service: "scheduler",
        resource: "schedule-group",
        resourceName: scheduleGroup.ref,
        arnFormat: ArnFormat.SLASH_RESOURCE_NAME,
    });


    // ==================================================
    // 3. Scheduler専用IAMロール
    // ==================================================

    const schedulerRole = new Role(
        schedulerScope,
        "SchedulerExecutionRole",
        {
            assumedBy: new ServicePrincipal(
                "scheduler.amazonaws.com",
                {
                    conditions: {
                        StringEquals: {
                            "aws:SourceAccount": stack.account,
                        },
                        ArnEquals: {
                            "aws:SourceArn": scheduleGroupArn,
                        },
                    },
                },
            ),
        },
    );

    // 自動生成専用Lambdaの呼び出しだけを許可する。

    schedulerRole.addToPolicy(
        new PolicyStatement({
            actions: ["lambda:InvokeFunction"],
            resources: [
                autoGenerationLambda.functionArn,
            ],
        }),
    );

    // 配信失敗キューへの書き込みだけを許可する。

    schedulerRole.addToPolicy(
        new PolicyStatement({
            actions: ["sqs:SendMessage"],
            resources: [
                schedulerFailureQueue.queueArn,
            ],
        }),
    );


    // ==================================================
    // 4. EventBridge Scheduler
    // ==================================================

    const schedule = new CfnSchedule(
        schedulerScope,
        "DailySchedule",
        {
            description:
                "Daily recurring expense generation at 00:10 JST",

            groupName: scheduleGroup.ref,

            scheduleExpression:
                "cron(10 0 * * ? *)",

            scheduleExpressionTimezone:
                "Asia/Tokyo",

            flexibleTimeWindow: {
                mode: "OFF",
            },

            // 初期状態では必ず無効化する。
            state: "DISABLED",

            target: {
                arn: autoGenerationLambda.functionArn,

                roleArn: schedulerRole.roleArn,

                input: JSON.stringify({
                    scheduledTime:
                        "<aws.scheduler.scheduled-time>",
                }),

                retryPolicy: {
                    maximumEventAgeInSeconds: 3600,
                    maximumRetryAttempts: 2,
                },

                deadLetterConfig: {
                    arn: schedulerFailureQueue.queueArn,
                },
            },
        },
    );

    // IAMポリシーの作成完了後にSchedulerを作成する。

    schedule.node.addDependency(schedulerRole);


    // ==================================================
    // 5. Lambda非同期実行・失敗イベント転送
    // ==================================================

    const failureQueueGrant = lambdaFailureQueue.grant(
        autoGenerationLambda,
        "sqs:SendMessage",
    );

    const invokeConfig = new CfnEventInvokeConfig(
        schedulerScope,
        "LambdaAsyncInvokeConfig",
        {
            functionName:
                autoGenerationLambda.functionName,

            qualifier: "$LATEST",

            maximumEventAgeInSeconds: 3600,

            maximumRetryAttempts: 2,

            destinationConfig: {
                onFailure: {
                    destination:
                        lambdaFailureQueue.queueArn,
                },
            },
        },
    );

    // 転送先へのIAM権限を設定してから有効にする。

    failureQueueGrant.applyBefore(invokeConfig);


    // ==================================================
    // 6. 管理者向け異常通知
    // ==================================================

    const alarmTopic = new Topic(
        schedulerScope,
        "AlarmTopic",
        {
            displayName:
                "Recurring Expense Automation Alerts",
        },
    );

    // メールアドレスはソースコードに直接記述しない。
    // 通知先はSandbox検証時に別途設定する。


    // ==================================================
    // 7. CloudWatch異常監視
    // ==================================================

    function createAlarm(
        id: string,
        metric: Metric,
        description: string,
    ): void {
        const alarm = new Alarm(
            schedulerScope,
            id,
            {
                metric,

                alarmDescription: description,

                threshold: 1,

                evaluationPeriods: 1,

                datapointsToAlarm: 1,

                comparisonOperator:
                    ComparisonOperator
                        .GREATER_THAN_OR_EQUAL_TO_THRESHOLD,

                treatMissingData:
                    TreatMissingData.NOT_BREACHING,
            },
        );

        alarm.addAlarmAction(
            new SnsAction(alarmTopic),
        );
    }

    function schedulerMetric(
        metricName: string,
    ): Metric {
        return new Metric({
            namespace: "AWS/Scheduler",

            metricName,

            dimensionsMap: {
                ScheduleGroup: scheduleGroup.ref,
            },

            statistic: "Sum",

            period: Duration.minutes(5),
        });
    }

    function lambdaMetric(
        metricName: string,
    ): Metric {
        return new Metric({
            namespace: "AWS/Lambda",

            metricName,

            dimensionsMap: {
                FunctionName:
                    autoGenerationLambda.functionName,
            },

            statistic: "Sum",

            period: Duration.minutes(5),
        });
    }

    function queueMetric(
        queue: Queue,
    ): Metric {
        return new Metric({
            namespace: "AWS/SQS",

            metricName:
                "ApproximateNumberOfMessagesVisible",

            dimensionsMap: {
                QueueName: queue.queueName,
            },

            statistic: "Maximum",

            period: Duration.minutes(5),
        });
    }

    // 監視1：Scheduler配信エラー

    createAlarm(
        "SchedulerTargetErrorAlarm",
        schedulerMetric("TargetErrorCount"),
        "Recurring expense scheduler target error",
    );

    // 監視2：Schedulerイベント破棄

    createAlarm(
        "SchedulerDroppedAlarm",
        schedulerMetric("InvocationDroppedCount"),
        "Recurring expense scheduler invocation dropped",
    );

    // 監視3：Lambda実行エラー

    createAlarm(
        "LambdaErrorAlarm",
        lambdaMetric("Errors"),
        "Recurring expense Lambda execution error",
    );

    // 監視4：Lambda非同期イベント破棄

    createAlarm(
        "LambdaAsyncDroppedAlarm",
        lambdaMetric("AsyncEventsDropped"),
        "Recurring expense Lambda async event dropped",
    );

    // 監視5：Lambda失敗イベント転送エラー

    createAlarm(
        "LambdaDestinationFailureAlarm",
        lambdaMetric("DestinationDeliveryFailures"),
        "Recurring expense Lambda failure destination error",
    );

    // 監視6：Scheduler配信失敗キュー

    createAlarm(
        "SchedulerFailureQueueAlarm",
        queueMetric(schedulerFailureQueue),
        "Recurring expense scheduler failure queue is not empty",
    );

    // 監視7：Lambda処理失敗キュー

    createAlarm(
        "LambdaFailureQueueAlarm",
        queueMetric(lambdaFailureQueue),
        "Recurring expense Lambda failure queue is not empty",
    );
}
