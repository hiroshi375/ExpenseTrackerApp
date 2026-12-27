import { defineFunction } from "@aws-amplify/backend";

export const recurringExpenseAutoGeneration =
    defineFunction({
        name: "recurringExpenseAutoGeneration",
        entry: "./handler.ts",
        timeoutSeconds: 300,
        memoryMB: 256,
        resourceGroupName: "data",
    });
