import { defineStorage } from "@aws-amplify/backend";

export const storage = defineStorage({
  name: "ExpenseStorage",

  access: (allow) => ({
    "icon/*": [allow.authenticated.to(["read"])],
  }),
});
