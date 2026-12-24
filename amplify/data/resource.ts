import { a, defineData, type ClientSchema } from "@aws-amplify/backend";
import { householdGroupApi } from "../functions/householdGroupApi/resource";

import { INCOME_DATE_INDEX } from "./incomeIndexes";
import { TRANSACTION_GROUP_INDEX } from "./transactionIndexes";

const schema = a
    .schema({
        IncomeCategory: a.enum(["SALARY", "SIDE_INCOME", "OTHER", "UNCATEGORIZED"]),

        Income: a
            .model({
                groupId: a.id().required(),
                incomeId: a.id().required(),
                dateIncomeKey: a.string().required(),
                createFingerprint: a.string().required(),
                title: a.string().required(),
                amount: a.float().required(),
                receivedOn: a.date().required(),
                category: a.ref("IncomeCategory").required(),
                createdByUserId: a.string().required(),
                updatedByUserId: a.string().required(),
                version: a.integer().required(),
            })
            .identifier(["groupId", "incomeId"])
            .secondaryIndexes((index) => [
                index("groupId").sortKeys(["dateIncomeKey"]).name(INCOME_DATE_INDEX).queryField(null),
            ])
            .disableOperations(["queries", "mutations", "subscriptions"]),

        GroupIncomeItem: a.customType({
            groupId: a.id().required(),
            incomeId: a.id().required(),
            title: a.string().required(),
            amount: a.float().required(),
            receivedOn: a.date().required(),
            category: a.ref("IncomeCategory").required(),
            createdByUserId: a.string().required(),
            updatedByUserId: a.string().required(),
            createdAt: a.datetime().required(),
            updatedAt: a.datetime().required(),
            version: a.integer().required(),
        }),

        GroupIncomePage: a.customType({
            items: a.ref("GroupIncomeItem").array().required(),
            nextCursor: a.string(),
        }),

        createGroupIncome: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                incomeId: a.id().required(),
                title: a.string().required(),
                amount: a.float().required(),
                receivedOn: a.date().required(),
                category: a.ref("IncomeCategory").required(),
            })
            .returns(a.ref("GroupIncomeItem").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        updateGroupIncome: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                incomeId: a.id().required(),
                expectedVersion: a.integer().required(),
                title: a.string().required(),
                amount: a.float().required(),
                receivedOn: a.date().required(),
                category: a.ref("IncomeCategory").required(),
            })
            .returns(a.ref("GroupIncomeItem").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        getGroupIncome: a
            .query()
            .arguments({ groupId: a.id().required(), incomeId: a.id().required() })
            .returns(a.ref("GroupIncomeItem").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        listGroupIncome: a
            .query()
            .arguments({ groupId: a.id().required(), month: a.string().required(), cursor: a.string() })
            .returns(a.ref("GroupIncomePage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        HouseholdGroupAccess: a.customType({
            groupId: a.id().required(),
            role: a.string().required(),
        }),

        checkHouseholdGroupAccess: a
            .query()
            .arguments({ groupId: a.id().required() })
            .returns(a.ref("HouseholdGroupAccess").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupExpenseApprovalState: a.enum([
            "UNSUBMITTED", "PENDING", "APPROVED", "REJECTED", "SUPERSEDED",
            "LEGACY_PENDING", "LEGACY_APPROVED", "LEGACY_REJECTED", "UNKNOWN",
        ]),

        GroupExpenseListItem: a.customType({
            id: a.id().required(),
            userId: a.id().required(),
            categoryId: a.id(),
            title: a.string().required(),
            amount: a.float().required(),
            paymentMethod: a.string().required(),
            transactionDate: a.datetime().required(),
            storeName: a.string(),
            receiptImage: a.string(),
            approvalStatus: a.string(),
            approvalState: a.ref("GroupExpenseApprovalState").required(),
            hasPendingApprovalRequest: a.boolean(),
            hasApprovalRequestHistory: a.boolean(),
            description: a.string(),
        }),

        GroupExpenseListPage: a.customType({
            items: a.ref("GroupExpenseListItem").required().array().required(),
            nextId: a.id(),
        }),

        listGroupExpenses: a
            .query()
            .arguments({ groupId: a.id().required(), nextId: a.id() })
            .returns(a.ref("GroupExpenseListPage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        RecurringExpenseRule: a.customType({
            ruleId: a.id().required(), revision: a.integer().required(), active: a.boolean().required(),
            title: a.string().required(), amount: a.float().required(), storeName: a.string().required(),
            paymentMethod: a.string().required(), categoryId: a.id().required(), startDate: a.date().required(),
            endDate: a.date(), frequency: a.string().required(), adjustment: a.string().required(),
            businessDay: a.integer(), holidays: a.date().required().array().required(),
        }),
        RecurringExpensePage: a.customType({
            items: a.ref("RecurringExpenseRule").required().array().required(), cursor: a.string(),
        }),
        listRecurringExpenses: a.query()
            .arguments({ groupId: a.id().required(), cursor: a.string() })
            .returns(a.ref("RecurringExpensePage").required())
            .authorization((allow) => [allow.authenticated()]).handler(a.handler.function(householdGroupApi)),
        RecurringExpenseOccurrence: a.customType({
            expenseId: a.id().required(), nominalDate: a.date().required(), scheduledDate: a.date().required(),
        }),
        RecurringExpenseOccurrencePage: a.customType({
            items: a.ref("RecurringExpenseOccurrence").required().array().required(), cursor: a.string(),
        }),
        listRecurringExpenseOccurrences: a.query()
            .arguments({ groupId: a.id().required(), ruleId: a.id().required(), cursor: a.string() })
            .returns(a.ref("RecurringExpenseOccurrencePage").required())
            .authorization((allow) => [allow.authenticated()]).handler(a.handler.function(householdGroupApi)),
        saveRecurringExpense: a.mutation()
            .arguments({
                groupId: a.id().required(), ruleId: a.id().required(), expectedRevision: a.integer(),
                active: a.boolean().required(), title: a.string().required(), amount: a.float().required(),
                storeName: a.string().required(), paymentMethod: a.string().required(), categoryId: a.id(),
                startDate: a.date().required(), endDate: a.date(), frequency: a.string().required(),
                adjustment: a.string().required(), businessDay: a.integer(), holidays: a.date().required().array().required(),
            })
            .returns(a.ref("RecurringExpenseRule").required())
            .authorization((allow) => [allow.authenticated()]).handler(a.handler.function(householdGroupApi)),
        generateRecurringExpense: a.mutation()
            .arguments({ groupId: a.id().required(), ruleId: a.id().required(), periodDate: a.date().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()]).handler(a.handler.function(householdGroupApi)),

        GroupTransactionCsvPage: a.customType({
            csv: a.string().required(),
            nextCursor: a.string(),
            rowCount: a.integer().required(),
        }),
        GroupTransactionCsvRow: a.customType({
            row: a.integer().required(),
            status: a.string().required(),
            message: a.string(),
            date: a.date(),
            title: a.string(),
            kind: a.string(),
            amount: a.float(),
        }),
        GroupTransactionCsvResult: a.customType({
            fingerprint: a.string().required(),
            rows: a.ref("GroupTransactionCsvRow").required().array().required(),
        }),
        exportGroupTransactionCsv: a.query()
            .arguments({ groupId: a.id().required(), kind: a.string().required(), month: a.string().required(), cursor: a.string() })
            .returns(a.ref("GroupTransactionCsvPage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),
        previewGroupTransactionCsv: a.query()
            .arguments({ groupId: a.id().required(), csv: a.string().required() })
            .returns(a.ref("GroupTransactionCsvResult").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),
        importGroupTransactionCsv: a.mutation()
            .arguments({ groupId: a.id().required(), csv: a.string().required(),
                expectedFingerprint: a.string().required(), rows: a.integer().required().array().required() })
            .returns(a.ref("GroupTransactionCsvResult").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupPendingApprovalPage: a.customType({
            items: a.ref("GroupExpenseListItem").required().array().required(),
            nextId: a.id(),
            readOnly: a.boolean().required(),
        }),

        listGroupPendingApprovals: a
            .query()
            .arguments({ groupId: a.id().required(), nextId: a.id() })
            .returns(a.ref("GroupPendingApprovalPage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupBudgetCategoryAmount: a.customType({
            categoryId: a.id().required(),
            amount: a.integer().required(),
        }),

        GroupMonthlyBudget: a.customType({
            groupId: a.id().required(),
            month: a.string().required(),
            monthlyAmount: a.integer(),
            categories: a.ref("GroupBudgetCategoryAmount").required().array().required(),
            version: a.integer().required(),
            updatedAt: a.datetime(),
            canManage: a.boolean().required(),
        }),

        getGroupMonthlyBudget: a
            .query()
            .arguments({ groupId: a.id().required(), month: a.string().required() })
            .returns(a.ref("GroupMonthlyBudget").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        saveGroupMonthlyBudget: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                month: a.string().required(),
                expectedVersion: a.integer().required(),
                monthlyAmount: a.integer(),
                categories: a.ref("GroupBudgetCategoryAmount").required().array().required(),
            })
            .returns(a.ref("GroupMonthlyBudget").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        MonthlyExpenseCategoryTotal: a.customType({
            categoryId: a.id().required(),
            name: a.string().required(),
            archived: a.boolean().required(),
            amount: a.float().required(),
            count: a.integer().required(),
        }),

        MonthlyExpenseUserTotal: a.customType({
            name: a.string().required(),
            amount: a.float().required(),
        }),

        MonthlyGroupExpenseSummary: a.customType({
            month: a.string().required(),
            totalAmount: a.float().required(),
            expenseCount: a.integer().required(),
            categories: a.ref("MonthlyExpenseCategoryTotal").required().array().required(),
            users: a.ref("MonthlyExpenseUserTotal").required().array().required(),
        }),

        getMonthlyGroupExpenseSummary: a
            .query()
            .arguments({ groupId: a.id().required(), month: a.string().required(), includeUsers: a.boolean() })
            .returns(a.ref("MonthlyGroupExpenseSummary").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupMonthlyCashFlow: a.customType({
            month: a.string().required(),
            income: a.float().required(),
            expense: a.float().required(),
            balance: a.float().required(),
        }),

        getGroupMonthlyCashFlow: a
            .query()
            .arguments({ groupId: a.id().required(), startMonth: a.string().required(), endMonth: a.string().required() })
            .returns(a.ref("GroupMonthlyCashFlow").required().array().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        ReceiptUpload: a.customType({
            key: a.string().required(),
            url: a.url().required(),
        }),

        prepareReceiptUpload: a
            .mutation()
            .arguments({ groupId: a.id(), expenseId: a.id(), size: a.integer().required() })
            .returns(a.ref("ReceiptUpload").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        ReceiptOcrResult: a.customType({
            storeName: a.string().required(),
            paymentMethod: a.string().required(),
            amount: a.float().required(),
            transactionDate: a.string().required(),
            title: a.string().required(),
            description: a.string().required(),
            items: a.ref("SplitExpenseLine").required().array().required(),
        }),

        recognizeReceipt: a
            .mutation()
            .arguments({ groupId: a.id(), expenseId: a.id(), key: a.string().required() })
            .returns(a.ref("ReceiptOcrResult").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        getReceiptUrl: a
            .query()
            .arguments({ expenseId: a.id().required() })
            .returns(a.url().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupExpenseDetail: a.customType({
            id: a.id().required(),
            groupId: a.id(),
            categoryId: a.id(),
            title: a.string().required(),
            amount: a.float().required(),
            paymentMethod: a.string().required(),
            transactionDate: a.datetime().required(),
            storeName: a.string(),
            description: a.string(),
            receiptImage: a.string(),
            editVersion: a.datetime(),
            deleteVersion: a.datetime(),
            approvalState: a.ref("GroupExpenseApprovalState").required(),
            canViewApprovalHistory: a.boolean(),
        }),

        getGroupExpense: a
            .query()
            .arguments({ id: a.id().required() })
            .returns(a.ref("GroupExpenseDetail").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        GroupExpenseApprovalEvent: a.customType({
            eventKey: a.string().required(),
            action: a.ref("ApprovalHistoryAction").required(),
            occurredAt: a.datetime().required(),
            actorRole: a.ref("ApprovalActorRole").required(),
        }),

        GroupExpenseApprovalItem: a.customType({
            requestId: a.id().required(),
            requestedAt: a.datetime().required(),
            requestedTitle: a.string().required(),
            requestedAmount: a.float().required(),
            status: a.ref("ApprovalRequestStatus").required(),
            events: a.ref("GroupExpenseApprovalEvent").required().array().required(),
        }),

        GroupExpenseApprovalPage: a.customType({
            items: a.ref("GroupExpenseApprovalItem").required().array().required(),
            nextRequestedAt: a.datetime(),
            nextRequestId: a.id(),
            submitVersion: a.datetime(),
            submitTitle: a.string(),
            submitAmount: a.float(),
            reviewRequestId: a.id(),
            hasPendingRequest: a.boolean().required(),
            approvalStatus: a.string(),
            approvalReadOnly: a.boolean().required(),
            approvalState: a.ref("GroupExpenseApprovalState").required(),
        }),

        listGroupExpenseApprovals: a
            .query()
            .arguments({ transactionId: a.id().required(), beforeRequestedAt: a.datetime(), beforeRequestId: a.id() })
            .returns(a.ref("GroupExpenseApprovalPage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        submitGroupExpenseApproval: a
            .mutation()
            .arguments({ transactionId: a.id().required(), expectedUpdatedAt: a.datetime().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        decideGroupExpenseApproval: a
            .mutation()
            .arguments({ requestId: a.id().required(), decision: a.string().required() })
            .returns(a.ref("ApprovalRequestStatus").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        renameHouseholdGroup: a
            .mutation()
            .arguments({ groupId: a.id().required(), name: a.string().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        createHouseholdGroupWithOwner: a
            .mutation()
            .arguments({
                name: a.string().required(),
                displayName: a.string(),
            })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        RegisteredReceiptMatch: a.customType({
            matched: a.boolean().required(),
            expenseId: a.id(),
        }),

        findRegisteredReceipt: a
            .query()
            .arguments({ groupId: a.id().required(), receiptImage: a.string().required() })
            .returns(a.ref("RegisteredReceiptMatch").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        createGroupExpense: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                requestId: a.id(),
                categoryId: a.id(),
                title: a.string().required(),
                amount: a.float().required(),
                paymentMethod: a.string().required(),
                transactionDate: a.datetime().required(),
                storeName: a.string().required(),
                description: a.string(),
                receiptImage: a.string(),
            })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        deleteGroupExpense: a
            .mutation()
            .arguments({ id: a.id().required(), expectedUpdatedAt: a.datetime().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        updateGroupExpense: a
            .mutation()
            .arguments({
                id: a.id().required(),
                expectedUpdatedAt: a.datetime().required(),
                categoryId: a.id(),
                title: a.string().required(),
                amount: a.float().required(),
                paymentMethod: a.string().required(),
                transactionDate: a.datetime().required(),
                storeName: a.string().required(),
                description: a.string(),
                receiptImage: a.string(),
            })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        SplitExpenseLine: a.customType({
            title: a.string().required(),
            amount: a.float().required(),
            categoryId: a.id(),
            selectedCategoryId: a.id(),
            description: a.string(),
        }),

        createGroupExpenseSplit: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                requestId: a.id(),
                items: a.ref("SplitExpenseLine").required().array().required(),
                paymentMethod: a.string().required(),
                transactionDate: a.datetime().required(),
                storeName: a.string(),
                receiptImage: a.string(),
            })
            .returns(a.id().required().array().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        User: a.model({
            userId: a.id().required(),
            username: a.string().required(),
            email: a.email().required(),
            role: a.string(),
            lastLoginAt: a.datetime(),
        }),

        Category: a
            .model({
                name: a.string().required(),
                parentCategoryName: a.string(),
                type: a.string(),
                iconImage: a.string(),
                color: a.string(),
                groupId: a.id(),
                status: a.enum(["ACTIVE", "ARCHIVED"]),
                createdByUserId: a.string(),
            })
            .disableOperations(["queries", "mutations", "subscriptions"])
            .authorization((allow) => [allow.authenticated().to(["read"])]),

        GroupCategoryItem: a.customType({
            id: a.id().required(),
            name: a.string().required(),
            archived: a.boolean().required(),
            color: a.string(),
        }),

        GroupCategoryPage: a.customType({
            items: a.ref("GroupCategoryItem").required().array().required(),
            nextId: a.id(),
            canManage: a.boolean().required(),
        }),

        listGroupCategories: a
            .query()
            .arguments({ groupId: a.id().required(), nextId: a.id() })
            .returns(a.ref("GroupCategoryPage").required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        createGroupCategory: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                name: a.string().required(),
                color: a.string(),
                iconImage: a.string(),
            })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        updateGroupCategory: a
            .mutation()
            .arguments({
                groupId: a.id().required(),
                categoryId: a.id().required(),
                name: a.string().required(),
                color: a.string(),
                iconImage: a.string(),
            })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        archiveGroupCategory: a
            .mutation()
            .arguments({ groupId: a.id().required(), categoryId: a.id().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        restoreGroupCategory: a
            .mutation()
            .arguments({ groupId: a.id().required(), categoryId: a.id().required() })
            .returns(a.id().required())
            .authorization((allow) => [allow.authenticated()])
            .handler(a.handler.function(householdGroupApi)),

        Transaction: a
            .model({
                type: a.string().required(),
                amount: a.float().required(),
                categoryId: a.id().required(),
                title: a.string().required(),
                description: a.string(),
                paymentMethod: a.string().required(),
                transactionDate: a.datetime().required(),
                receiptImage: a.string(),
                storeName: a.string(),
                tags: a.string(),
                approvalStatus: a.string(),

                userId: a.id().required(),
                groupId: a.id(),
                createdByUserId: a.string(),
                approvedBy: a.string(),
                approvedAt: a.datetime(),
                rejectedBy: a.string(),
                rejectedAt: a.datetime(),
                approvalComment: a.string(),
            })
            .disableOperations(["queries", "mutations", "subscriptions"])
            .secondaryIndexes((index) => [
                index("groupId").name(TRANSACTION_GROUP_INDEX).queryField(null).projection("KEYS_ONLY"),
            ])
            .authorization((allow) => [allow.authenticated().to(["read"])]),

        ApprovalRequestStatus: a.enum(["PENDING", "APPROVED", "REJECTED", "SUPERSEDED", "CANCELLED"]),
        ApprovalHistoryAction: a.enum(["SUBMITTED", "APPROVED", "REJECTED", "SUPERSEDED", "CANCELLED"]),
        ApprovalActorRole: a.enum(["OWNER", "ADMIN", "APPROVER", "MEMBER"]),

        // Each submission gets its own ID. The submission mutation will claim one
        // active slot on Transaction in the same write as the request and history.
        ApprovalRequest: a
            .model({
                requestId: a.id().required(),
                transactionId: a.id().required(),
                groupId: a.id().required(),
                requestedByUserId: a.string().required(),
                requestedAt: a.datetime().required(),
                transactionUpdatedAt: a.datetime().required(),
                requestedTitle: a.string().required(),
                requestedAmount: a.float().required(),
                status: a.ref("ApprovalRequestStatus").required(),
                decidedByUserId: a.string(),
                decidedAt: a.datetime(),
                decisionComment: a.string(),
            })
            .identifier(["requestId"])
            .secondaryIndexes((index) => [
                index("transactionId")
                    .sortKeys(["requestedAt"])
                    .name("approvalRequestsByTransaction")
                    .queryField(null),
                index("groupId")
                    .sortKeys(["status", "requestedAt"])
                    .name("approvalRequestsByGroupStatus")
                    .queryField(null),
            ])
            .disableOperations(["queries", "mutations", "subscriptions"]),

        ApprovalHistory: a
            .model({
                requestId: a.id().required(),
                // The server assigns a fixed-width sequence for chronological sorting.
                eventKey: a.string().required(),
                transactionId: a.id().required(),
                groupId: a.id().required(),
                action: a.ref("ApprovalHistoryAction").required(),
                previousStatus: a.ref("ApprovalRequestStatus"),
                nextStatus: a.ref("ApprovalRequestStatus").required(),
                actorUserId: a.string().required(),
                actorRole: a.ref("ApprovalActorRole").required(),
                occurredAt: a.datetime().required(),
                comment: a.string(),
            })
            .identifier(["requestId", "eventKey"])
            .disableOperations(["queries", "mutations", "subscriptions"]),

        HouseholdGroup: a
            .model({
                groupId: a.id().required(),
                name: a.string().required(),
                // 業務上のユーザーID
                createdByUserId: a.string().required(),
                // Amplify owner認可専用
                createdByOwner: a.string().required(),
                memberOwners: a.string().array(),
                status: a.enum(["ACTIVE", "ARCHIVED"]),
            })
            .identifier(["groupId"])
            .disableOperations(["mutations"])
            .secondaryIndexes((index) => [
                index("createdByUserId").queryField(
                    "listHouseholdGroupsByCreatedByUserId",
                ),
            ])
            .authorization((allow) => [
                allow.ownerDefinedIn("createdByOwner").to(["read"]),
                allow.ownersDefinedIn("memberOwners").to(["read"]),
            ]),

        GroupMember: a
            .model({
                // 所属グループ
                groupId: a.id().required(),
                // Cognito userId
                // 複合主キーのsort keyとして使用
                userId: a.string().required(),
                // owner認可専用フィールド
                // userIdを直接owner fieldに使えないため分離
                memberOwner: a.string().required(),
                // グループ内で表示する名前
                displayName: a.string(),
                // グループ内での権限
                role: a.enum(["OWNER", "ADMIN", "APPROVER", "MEMBER"]),
                // メンバー状態
                status: a.enum(["ACTIVE", "INVITED", "SUSPENDED", "LEFT"]),
                // 参加日時
                joinedAt: a.datetime(),
                // このメンバーを追加したユーザー
                // 業務上「誰がこのメンバーを追加したか」
                createdByUserId: a.string().required(),
                // Amplify owner認可専用
                createdByOwner: a.string().required(),
                // 同じグループに属するユーザーのowner情報
                groupOwners: a.string().array(),
            })
            .identifier(["groupId", "userId"])
            .secondaryIndexes((index) => [
                index("groupId").queryField("listGroupMembersByGroupId"),
                index("userId").queryField("listGroupMembershipsByUserId"),
            ])
            .authorization((allow) => [
                // メンバー本人
                allow.ownerDefinedIn("memberOwner").to(["read"]),
                // 同じグループのメンバー
                allow.ownersDefinedIn("groupOwners").to(["read"]),
                // 所属を追加したユーザーにも参照だけを許可
                allow.ownerDefinedIn("createdByOwner").to(["read"]),
            ]),
    })
    .authorization((allow) => [allow.authenticated()]);

export type Schema = ClientSchema<typeof schema>;

export const data = defineData({
    schema,
});
