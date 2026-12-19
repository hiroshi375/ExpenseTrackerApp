import "../config/amplifyInit";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import type { Schema } from "../../amplify/data/resource";

const client = generateClient<Schema>({ authMode: "userPool" });

async function findProfile(userId: string) {
    let nextToken: string | null | undefined;
    do {
        const result = await client.models.User.list({ filter: { userId: { eq: userId } }, nextToken });
        if (result.errors?.length) throw new Error("プロフィールを取得できませんでした。");
        const profile = result.data.find((item) => item.userId === userId);
        if (profile) return profile;
        nextToken = result.nextToken;
    } while (nextToken);
    return null;
}

export async function getMyProfile() {
    const { userId } = await getCurrentUser();
    return findProfile(userId);
}

export async function registerMyProfile(name: string) {
    const { userId, signInDetails } = await getCurrentUser();
    const email = signInDetails?.loginId;
    if (!email || !name.trim()) throw new Error("ユーザー名とメールアドレスを確認してください。");
    const existing = await findProfile(userId);
    if (existing) return existing;
    if ((await getCurrentUser()).userId !== userId) throw new Error("利用者が切り替わりました。");
    const result = await client.models.User.create({ userId, username: name.trim(), email, role: "user" });
    if (result.errors?.length || !result.data) throw new Error("プロフィールを登録できませんでした。");
    return result.data;
}
