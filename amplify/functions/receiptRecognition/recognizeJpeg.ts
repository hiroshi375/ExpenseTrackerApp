import { BedrockRuntimeClient, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";
import { Buffer } from "node:buffer";
import type { Schema } from "../../data/resource";
import { OCR_PROFILE_ID } from "./model";

const bedrock = new BedrockRuntimeClient({});

function text(value: unknown, fallback = "") {
    return typeof value === "string" ? value : fallback;
}

function amount(value: unknown, fallback = 0) {
    return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

export async function recognizeJpeg(bytes: Uint8Array): Promise<Schema["ReceiptOcrResult"]["type"]> {
    const base64 = Buffer.from(bytes).toString("base64");

    const prompt = {
        anthropic_version: "bedrock-2023-05-31",

        max_tokens: 3000,

        system: `
あなたはレシート解析AIです。

画像からレシート情報を抽出してください。

必ずJSONのみ返してください。
Markdownは禁止です。
説明文は禁止です。
コードブロックは禁止です。

出力形式：

{
  "storeName": "",
  "amount": 0,
  "totalAmount": 0,
  "transactionDate": "",
  "category": "",
  "title": "",
  "description": "",
  "items": [
{
  "title": "",
  "amount": 0,
  "category": "",
  "description": ""
}
  ]
}
`,

        messages: [
            {
                role: "user",

                content: [
                    {
                        type: "image",

                        source: {
                            type: "base64",

                            media_type: "image/jpeg",

                            data: base64,
                        },
                    },

                    {
                        type: "text",

                        text: `
このレシート画像から以下を抽出してください。

タイトル(件名)
金額（税込金額）
店舗名
支払い方法
利用日
カテゴリ
説明（メモ）

金額は数値のみ。
利用日はISO 8601形式で返してください。
レシートから時刻が読み取れる場合は、必ず時刻も含めてください。
例：
- 日付のみ読み取れる場合: "2026-06-05"
- 日付と時刻が読み取れる場合: "2026-06-05T14:32:00+09:00"
時刻が読み取れない場合は、時刻を推測しないでください。

レシートの明細行を可能な限り分解してください。
1つの明細を1トランザクション候補として items に入れてください。
合計金額は totalAmount に入れてください。
明細が読み取れない場合は items を空配列にしてください。

カテゴリは以下から選択：

医療費
交際費
交通費
娯楽
住居費
食費
水道光熱費
生活雑費
慶弔費
租税公課
耐久消費財
通信費
美容_被服費
趣味
保険・年金
`,
                    },
                ],
            },
        ],
    };

    const result = await bedrock.send(
        new InvokeModelCommand({
            modelId: OCR_PROFILE_ID,
            body: JSON.stringify(prompt),
            contentType: "application/json",
        }),
        { abortSignal: AbortSignal.timeout(23000) },
    );

    const response = JSON.parse(new TextDecoder().decode(result.body));
    const raw = text(response.content?.[0]?.text).trim();
    let decoded: unknown;
    try {
        decoded = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ""));
    } catch {
        throw new Error("Invalid OCR response.");
    }
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw new Error("Invalid OCR response.");
    }

    const parsed = decoded as Record<string, unknown>;
    return {
        storeName: text(parsed.storeName),
        paymentMethod: text(parsed.paymentMethod),
        amount: amount(parsed.amount, amount(parsed.totalAmount)),
        transactionDate: text(parsed.transactionDate),
        title: text(parsed.title),
        description: text(parsed.description),
        items: Array.isArray(parsed.items) ? parsed.items.flatMap((item: unknown) => {
            if (!item || typeof item !== "object" || Array.isArray(item)) return [];
            const line = item as Record<string, unknown>;
            return [{
                title: text(line.title),
                amount: amount(line.amount),
                categoryId: text(line.category, "other"),
                description: text(line.description),
            }];
        }) : [],
    };
}
