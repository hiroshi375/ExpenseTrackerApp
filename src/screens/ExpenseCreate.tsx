import "../config/amplifyInit";
import { useFocusEffect, useNavigation } from "@react-navigation/native";
import type {
    NativeStackNavigationProp,
    NativeStackScreenProps,
} from "@react-navigation/native-stack";
import { getCurrentUser } from "aws-amplify/auth";
import { generateClient } from "aws-amplify/data";
import * as ImageManipulator from "expo-image-manipulator";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, ScrollView, View } from "react-native";
import {
    ActivityIndicator,
    Button,
    Card,
    Menu,
    Surface,
    Text,
    TextInput,
} from "react-native-paper";
import { DatePickerModal } from "react-native-paper-dates";
import type { Schema } from "../../amplify/data/resource";
import { canUseReceiptOcr } from "../config/amplifyConfig";
import type { RootStackParamList } from "../navigation/RootNavigator";
import { getCurrentHouseholdGroupId } from "../services/currentHouseholdGroupService";

import { registerExpenseWithDuplicateCheck, type ExpenseRegistrationAttempt } from "../services/expenseRegistrationService";
import { useGroupCategories } from "../services/useGroupCategories";
import CategoryPicker from "./CategoryPicker";
import ExpenseApprovalPanel from "./ExpenseApprovalPanel";
import ReceiptImageViewer from "./ReceiptImageViewer";
import { formatExpenseApprovalState } from "./expenseApprovalLabels";

type Props = NativeStackScreenProps<RootStackParamList, "ExpenseCreate">;

const client = generateClient<Schema>();
const RECEIPT_TARGET_BYTES = 1536 * 1024;
const RECEIPT_MAX_BYTES = 5 * 1024 * 1024;

async function loadExpenseReceiptUrl(expenseId: string) {
    const user = await getCurrentUser();
    const { data, errors } = await client.queries.getReceiptUrl({ expenseId }, { authMode: "userPool" });
    if (!data || errors?.length || user.userId !== (await getCurrentUser()).userId) {
        throw new Error("画像を取得できませんでした。");
    }
    return data;
}

type ReceiptTarget = { expenseId: string } | { groupId: string };
type ReceiptAttempt = {
    asset: ImagePicker.ImagePickerAsset;
    imageUri?: string;
    upload?: { key: string; target: ReceiptTarget };
};
type ReceiptReview = { missing: string[]; kept: string[] };

export default function ExpenseCreate(props: Props) {
    const expenseId = props.route.params?.expenseId;
    return <ExpenseForm key={expenseId ? `expense:${expenseId}` : "new-expense"} {...props} />;
}

function ExpenseForm({ route }: Props) {
    const navigation =
        useNavigation<
            NativeStackNavigationProp<RootStackParamList, "ExpenseCreate">
        >();

    const expenseId = route.params?.expenseId;
    const refreshReceiptUrl = useCallback(() => {
        if (!expenseId) throw new Error("支出が指定されていません。");
        return loadExpenseReceiptUrl(expenseId);
    }, [expenseId]);
    const capturedImageUri = route.params?.capturedImageUri;
    const capturedImageWidth = route.params?.capturedImageWidth ?? 0;
    const capturedImageHeight = route.params?.capturedImageHeight ?? 0;

    const [title, setTitle] = useState("");
    const [amount, setAmount] = useState("");
    const [storeName, setStoreName] = useState("");
    const [description, setDescription] = useState("");

    const [imageUri, setImageUri] = useState<string | null>(null); //今回新しく選択・撮影したローカル画像の表示用

    const [loading, setLoading] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const deleteInFlight = useRef(false);
    const saving = useRef(false);
    const registration = useRef<ExpenseRegistrationAttempt | null>(null);
    const [paymentMethod, setPaymentMethod] = useState("現金");
    const [transactionDate, setTransactionDate] = useState<string>(
        new Date().toISOString(),
    );
    const [open, setOpen] = useState(false);
    const [paymentMenuVisible, setPaymentMenuVisible] = useState(false);
    const [loadedExpense, setLoadedExpense] = useState<Schema["GroupExpenseDetail"]["type"] | null>(null);
    const [selectedGroupId, setSelectedGroupId] = useState<string | null>(null);
    const [categoryId, setCategoryId] = useState<string>();
    const categoryGroupId = expenseId ? loadedExpense?.groupId : selectedGroupId;
    const categories = useGroupCategories(categoryGroupId);

    useFocusEffect(useCallback(() => {
        if (expenseId) return;
        let active = true;
        getCurrentHouseholdGroupId().then(
            (groupId) => { if (active) setSelectedGroupId(groupId); },
            () => { if (active) setSelectedGroupId(null); },
        );
        return () => { active = false; };
    }, [expenseId]));
    useEffect(() => {
        if (!expenseId) setCategoryId(undefined);
    }, [expenseId, selectedGroupId]);
    const [loadFailed, setLoadFailed] = useState(false);
    const [loadAttempt, setLoadAttempt] = useState(0);
    const [receiptImageUrl, setReceiptImageUrl] = useState(""); // 編集時に既存データから読み込んだS3に保存された画像のURL表示用
    const [newReceiptImagePath, setNewReceiptImagePath] = useState(""); // 今回新しく選択・撮影した画像のS3パスを保持するため
    const [titleError, setTitleError] = useState("");
    const [amountError, setAmountError] = useState("");
    const [storeNameError, setStoreNameError] = useState("");
    const paymentMethods = [
        "現金",
        "クレジット",
        "PASMO",
        "楽天Pay",
        "PayPay",
        "J-CoinPay",
        "Amazon Pay",
        "Edy",
        "QR決済",
    ];
    const editVersion = loadedExpense?.editVersion;
    const readOnlyExpense = !!expenseId && !editVersion;
    const canSave =
        (!expenseId || !!editVersion) &&
        title.trim() !== "" &&
        amount.trim() !== "" &&
        storeName.trim() !== "" &&
        paymentMethod.trim() !== "";
    const [receiptReadMode, setReceiptReadMode] = useState<"single" | "split">(
        "single",
    );
    const [readModeMenuVisible, setReadModeMenuVisible] = useState(false);
    const processingImageRef = useRef(false);
    const failedReceipt = useRef<ReceiptAttempt | null>(null);
    const [receiptFailure, setReceiptFailure] = useState<string | null>(null);
    const [receiptReview, setReceiptReview] = useState<ReceiptReview | null>(null);
    const paymentEdited = useRef(false);
    const dateEdited = useRef(false);
    const canRestoreImage = !readOnlyExpense;
    // ここで日付と時刻を結合してISO 8601形式に変換している
    const formatDateTime = (value: string) => {
        const d = new Date(value);

        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, "0");
        const dd = String(d.getDate()).padStart(2, "0");
        const hh = String(d.getHours()).padStart(2, "0");
        const mi = String(d.getMinutes()).padStart(2, "0");

        return `${yyyy}-${mm}-${dd} ${hh}:${mi}`;
    };

    // ここでは時刻のみを抽出している
    const formatTime = (value: string) => {
        const d = new Date(value);
        const hh = String(d.getHours()).padStart(2, "0");
        const mi = String(d.getMinutes()).padStart(2, "0");
        return `${hh}:${mi}`;
    };

    // -----------------------------
    // レシート画像の正規化（回転・リサイズ）関数を共通化
    // -----------------------------
    const normalizeReceiptImage = async (
        asset: ImagePicker.ImagePickerAsset,
    ) => {
        const sideways = asset.width > asset.height;
        const actions: ImageManipulator.Action[] = sideways ? [{ rotate: 90 }] : [];
        const originalLongEdge = Math.max(asset.width, asset.height);
        if (originalLongEdge > 2800) actions.push({ resize: { height: 2800 } });

        const manipulated = await ImageManipulator.manipulateAsync(
            asset.uri, actions, { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG },
        );
        const { width, height } = manipulated;
        const image = await (await fetch(manipulated.uri)).blob();
        if (image.size <= RECEIPT_TARGET_BYTES && Math.max(width, height) <= 2800) {
            return manipulated;
        }

        const resize = height >= width ? { height: 1800 } : { width: 1800 };
        return ImageManipulator.manipulateAsync(
            manipulated.uri, Math.max(width, height) > 1800 ? [{ resize }] : [],
            { compress: 0.68, format: ImageManipulator.SaveFormat.JPEG },
        );
    };

    // -----------------------------
    // S3アップロード
    // -----------------------------
    const resolveReceiptTarget = async (groupId?: string | null): Promise<ReceiptTarget> => {
        if (expenseId) return { expenseId };
        const selectedGroupId = groupId ?? await getCurrentHouseholdGroupId();
        if (!selectedGroupId) throw new Error("使用する家計簿グループを選択してください。");
        return { groupId: selectedGroupId };
    };

    const uploadReceiptImage = async (uri: string, target: ReceiptTarget) => {
        const local = await fetch(uri);
        const blob = await local.blob();
        if (blob.size < 1 || blob.size > RECEIPT_MAX_BYTES) {
            throw new Error("レシート画像の容量を5 MiB以下にしてください。");
        }
        const { data, errors } = await client.mutations.prepareReceiptUpload(
            { ...target, size: blob.size },
            { authMode: "userPool" },
        );
        if (errors?.length || !data) {
            throw new Error("レシート画像のアップロードを許可できませんでした。");
        }
        const uploaded = await fetch(data.url, {
            method: "PUT",
            headers: { "Content-Type": "image/jpeg", "If-None-Match": "*" },
            body: blob,
        });
        if (!uploaded.ok) throw new Error("レシート画像を保存できませんでした。");
        return data.key;
    };

    // -----------------------------
    // OCR API呼び出し
    // -----------------------------
    const callReceiptRecognition = async (key: string, target: ReceiptTarget) => {
        const { data, errors } = await client.mutations.recognizeReceipt(
            { ...target, key },
            { authMode: "userPool" },
        );
        if (errors?.length || !data) throw new Error("レシート解析に失敗しました。手入力で保存できます。");
        return data;
    };

    const applyReceiptOcrResult = (data: Schema["ReceiptOcrResult"]["type"]) => {
        const missing: string[] = [];
        const kept: string[] = [];
        const applyField = (
            label: string,
            current: string,
            incoming: string | undefined,
            setValue: (value: string) => void,
        ) => {
            if (!incoming) {
                missing.push(label);
            } else if (current.trim()) {
                if (current !== incoming) kept.push(label + "（読み取り結果：" + incoming + "）");
            } else {
                setValue(incoming);
            }
        };

        applyField("件名", title, data.title?.trim(), setTitle);
        applyField("金額", amount, Number.isFinite(data.amount) && data.amount !== 0
            ? String(data.amount) : undefined, setAmount);
        applyField("店舗名", storeName, data.storeName?.trim(), setStoreName);
        applyField("メモ", description, data.description?.trim(), setDescription);

        const recognizedPayment = data.paymentMethod?.trim();
        applyField("支払方法", expenseId || paymentEdited.current ? paymentMethod : "",
            recognizedPayment && paymentMethods.includes(recognizedPayment)
                ? recognizedPayment : undefined, setPaymentMethod);
        const dateValue = data.transactionDate?.trim();
        const dateOnly = dateValue && /^\d{4}-\d{2}-\d{2}$/.test(dateValue);
        const date = new Date(dateOnly ? dateValue + "T00:00:00" : dateValue ?? "");
        const validDate = Number.isFinite(date.getTime()) &&
            (!dateOnly || formatDateTime(date.toISOString()).startsWith(dateValue));
        applyField("利用日", expenseId || dateEdited.current ? transactionDate : "",
            validDate ? date.toISOString() : undefined, setTransactionDate);
        setReceiptReview({ missing, kept });
    };

    const processReceiptAsset = async (attempt: ReceiptAttempt) => {
        if (!attempt.imageUri) {
            const manipulated = await normalizeReceiptImage(attempt.asset);
            attempt.imageUri = manipulated.uri;
            setImageUri(attempt.imageUri);
            setNewReceiptImagePath("");
        }

        if (!canUseReceiptOcr) return;

        const target = await resolveReceiptTarget();
        if (attempt.upload) {
            const previous = attempt.upload.target;
            const sameTarget = "groupId" in target
                ? "groupId" in previous && target.groupId === previous.groupId
                : "expenseId" in previous && target.expenseId === previous.expenseId;
            if (!sameTarget) {
                failedReceipt.current = attempt;
                setReceiptFailure("読み取りを始めた家計簿グループで再試行してください。");
                return;
            }
        } else {
            const key = await uploadReceiptImage(attempt.imageUri, target);
            attempt.upload = { key, target };
            setNewReceiptImagePath(key);
        }
        const imageKey = attempt.upload.key;
        const data = await callReceiptRecognition(imageKey, target);

        if (receiptReadMode === "split" && "groupId" in target) {
            navigation.navigate("ExpenseSplitCreate", {
                receiptImagePath: imageKey,
                receiptPreviewUri: attempt.imageUri,
                receiptTotal: Number.isFinite(data.amount) && data.amount !== 0 ? data.amount : undefined,
                groupId: target.groupId,
                storeName: data.storeName?.trim() || storeName,
                paymentMethod: data.paymentMethod?.trim() || paymentMethod,
                transactionDate: data.transactionDate?.trim() && Number.isFinite(Date.parse(data.transactionDate))
                    ? data.transactionDate : transactionDate,
                items: (data.items ?? []).map((item) => ({
                    title: item.title ?? "",
                    amount: Number(item.amount ?? 0),
                    categoryId: item.categoryId ?? "default",
                    description: item.description ?? "",
                })),
            });

            return;
        }

        applyReceiptOcrResult(data);
    };

    const runReceiptAttempt = async (attempt: ReceiptAttempt) => {
        if (processingImageRef.current) return;
        processingImageRef.current = true;
        failedReceipt.current = null;
        setReceiptFailure(null);
        setReceiptReview(null);
        setLoading(true);
        try {
            await processReceiptAsset(attempt);
        } catch (error) {
            console.error(error);
            if (canUseReceiptOcr) {
                failedReceipt.current = attempt;
                setReceiptFailure(attempt.upload ? "レシートを読み取れませんでした。"
                    : attempt.imageUri ? "レシート画像を送信できませんでした。"
                    : "レシート画像を処理できませんでした。");
            } else {
                Alert.alert("レシート処理に失敗しました",
                    error instanceof Error ? error.message : "もう一度お試しください。");
            }
        } finally {
            processingImageRef.current = false;
            setLoading(false);
        }
    };

    const continueWithManualReceipt = async () => {
        const attempt = failedReceipt.current;
        if (receiptReadMode !== "split" || expenseId) {
            failedReceipt.current = null;
            setReceiptFailure(null);
            return;
        }
        if (!attempt || processingImageRef.current) return;
        processingImageRef.current = true;
        setLoading(true);
        try {
            const target = await resolveReceiptTarget();
            if (!("groupId" in target)) return;
            const previous = attempt.upload?.target;
            if (previous && (!("groupId" in previous) || previous.groupId !== target.groupId)) {
                setReceiptFailure("読み取りを始めた家計簿グループで手入力してください。");
                return;
            }
            const openEditor = () => {
                failedReceipt.current = null;
                setReceiptFailure(null);
                navigation.navigate("ExpenseSplitCreate", {
                    groupId: target.groupId,
                    receiptImagePath: attempt.upload?.key ?? "",
                    receiptPreviewUri: attempt.imageUri ?? attempt.asset.uri,
                    storeName,
                    paymentMethod,
                    transactionDate,
                    items: [],
                });
            };
            if (attempt.upload) {
                openEditor();
            } else {
                Alert.alert("レシート画像は未保存です",
                    "この画像を見ながら明細を入力できます。続けると支出には画像が付きません。", [
                        { text: "戻る", style: "cancel" },
                        { text: "画像を添付せず手入力", onPress: openEditor },
                    ]);
            }
        } catch {
            setReceiptFailure("使用する家計簿グループを確認できませんでした。再試行してください。");
        } finally {
            processingImageRef.current = false;
            setLoading(false);
        }
    };

    const handleImagePickerResult = async (result: ImagePicker.ImagePickerResult | null) => {
        if (!result || result.canceled) return;
        const asset = result.assets?.[0];
        if (!asset) {
            Alert.alert("エラー", "画像を取得できませんでした");
            return;
        }
        await runReceiptAttempt({ asset });
    };

    // -----------------------------
    // 画像選択
    // -----------------------------
    const pickImage = async () => {
        try {
            const permission =
                await ImagePicker.requestMediaLibraryPermissionsAsync();

            if (!permission.granted) {
                Alert.alert("エラー", "画像権限が必要です");
                return;
            }

            const result = await ImagePicker.launchImageLibraryAsync({
                mediaTypes: ImagePicker.MediaTypeOptions.Images,
                quality: 1,
                exif: true,
            });

            await handleImagePickerResult(result);
        } catch (e: any) {
            console.error(e);
            Alert.alert("画像を選択できませんでした", "もう一度お試しください。");
        }
    };

    // -----------------------------
    // カメラ撮影
    // -----------------------------
    const takePhoto = () => {
        navigation.navigate("ReceiptCamera");
    };

    // -----------------------------
    // OCR結果を複数明細モードでExpenseSplitCreateに渡す
    // -----------------------------
    const validateForm = () => {
        let valid = true;

        setTitleError("");
        setAmountError("");
        setStoreNameError("");

        if (!title.trim()) {
            setTitleError("件名を入力してください");
            valid = false;
        }

        if (!amount.trim()) {
            setAmountError("金額を入力してください");
            valid = false;
        }

        if (!storeName.trim()) {
            setStoreNameError("店舗名を入力してください");
            valid = false;
        }

        if (!paymentMethod.trim()) {
            valid = false;
        }

        return valid;
    };
    // -----------------------------
    // 登録
    // -----------------------------
    const confirmDelete = () => {
        const deleteVersion = loadedExpense?.deleteVersion;
        if (!expenseId || !deleteVersion || loading || deleteInFlight.current) return;

        Alert.alert(
            "この支出を削除しますか？",
            "保存済みの支出が一覧から消えます。承認待ちの申請がある場合は取り消されます。",
            [
                { text: "キャンセル", style: "cancel" },
                {
                    text: "削除する",
                    style: "destructive",
                    onPress: async () => {
                        if (deleteInFlight.current) return;
                        deleteInFlight.current = true;
                        setDeleting(true);
                        try {
                            const { data, errors } = await client.mutations.deleteGroupExpense(
                                { id: expenseId, expectedUpdatedAt: deleteVersion },
                                { authMode: "userPool" },
                            );
                            if (errors?.length || data !== expenseId) throw new Error("Expense deletion failed.");
                            if (navigation.isFocused()) {
                                if (navigation.canGoBack()) navigation.goBack();
                                else navigation.reset({ index: 1, routes: [{ name: "Home" }, { name: "ExpenseList" }] });
                            }
                        } catch {
                            if (navigation.isFocused()) {
                                Alert.alert("削除できませんでした", "支出を開き直し、最新の状態と権限を確認してください。");
                            }
                        } finally {
                            deleteInFlight.current = false;
                            setDeleting(false);
                        }
                    },
                },
            ],
        );
    };

    const onCreate = async () => {
        if (saving.current || loading || processingImageRef.current || deleteInFlight.current ||
            (expenseId && !editVersion) || !validateForm()) return;
        saving.current = true;
        try {
            const amountValue = Number(amount.replace(/,/g, ""));
            if (!Number.isFinite(amountValue)) {
                setAmountError("金額は数値で入力してください");
                return;
            }

            setLoading(true);

            const groupId = expenseId ? null : await getCurrentHouseholdGroupId();
            if (!expenseId && !groupId) {
                Alert.alert("家計簿グループ", "家計簿グループ管理で使用するグループを選択してください。");
                return;
            }

            if (!expenseId && categoryId && groupId !== categoryGroupId) {
                Alert.alert("家計簿グループ", "使用するグループが変わりました。カテゴリを選び直してください。");
                setSelectedGroupId(groupId);
                return;
            }

            // 編集時に画像を変更しない場合、サーバー側で現在の参照を保持する。
            const changedReceiptPath =
                newReceiptImagePath || (imageUri ? await uploadReceiptImage(imageUri, await resolveReceiptTarget(groupId)) : "");

            if (changedReceiptPath && changedReceiptPath !== newReceiptImagePath) {
                setNewReceiptImagePath(changedReceiptPath);
            }

            // -----------------------------
            // Transaction作成(編集の場合は更新)
            // -----------------------------
            if (expenseId && editVersion) {
                const { data, errors } = await client.mutations.updateGroupExpense(
                    {
                        id: expenseId,
                        expectedUpdatedAt: editVersion,
                        title,
                        amount: amountValue,
                        paymentMethod,
                        transactionDate: transactionDate,
                        storeName,
                        description,
                        receiptImage: changedReceiptPath || undefined,
                        categoryId,
                    },
                    {
                        authMode: "userPool",
                    },
                );
                if (errors?.length || !data) {
                    throw new Error("支出の更新に失敗しました。");
                }
            } else if (groupId) {
                const input = {
                    groupId, title, amount: amountValue, paymentMethod, transactionDate,
                    storeName, description, receiptImage: changedReceiptPath || undefined, categoryId,
                };
                const id = await registerExpenseWithDuplicateCheck(
                    registration, input, amountValue,
                    (id) => navigation.push("ExpenseCreate", { expenseId: id }),
                    (requestId) => client.mutations.createGroupExpense({ ...input, requestId }, { authMode: "userPool" }),
                );
                if (!id) return;
            }

            Alert.alert("成功", expenseId ? "更新しました" : "登録しました");

            navigation.reset({
                index: 1,
                routes: [{ name: "Home" }, { name: "ExpenseList" }],
            });
        } catch (e) {
            console.error(e);
            Alert.alert(
                "エラー",
                expenseId ? "更新に失敗しました。権限を確認し、支出を開き直してください。"
                    : "登録結果を確認できませんでした。同じ内容で再試行してください。",
            );
        } finally {
            saving.current = false;
            setLoading(false);
        }
    };

    useEffect(() => {
        if (!expenseId) return;

        let active = true;
        const loadExpense = async () => {
            try {
                const { userId } = await getCurrentUser();
                const { data: item, errors } = await client.queries.getGroupExpense(
                    { id: expenseId },
                    { authMode: "userPool" },
                );

                if (errors?.length || !item || item.id !== expenseId ||
                    userId !== (await getCurrentUser()).userId) {
                    throw new Error("支出を表示できませんでした。");
                }
                if (!active) return;

                setTitle(item.title);
                setAmount(String(item.amount));
                setStoreName(item.storeName ?? "");
                setPaymentMethod(item.paymentMethod);
                setDescription(item.description ?? "");
                setTransactionDate(new Date(item.transactionDate).toISOString());
                setLoadedExpense(item);
                setCategoryId(undefined);

                if (item.receiptImage) {
                    try {
                        const imageUrl = await loadExpenseReceiptUrl(expenseId);
                        if (userId === (await getCurrentUser()).userId && active) {
                            setReceiptImageUrl(imageUrl);
                        }
                    } catch (error) {
                        console.error("[ExpenseCreate] receipt load error:", error);
                    }
                }
            } catch (error) {
                console.error("[ExpenseCreate] expense load error:", error);
                if (active) setLoadFailed(true);
            }
        };

        void loadExpense();
        return () => {
            active = false;
        };
    }, [expenseId, loadAttempt]);

    // -----------------------------
    // expo-camera で撮影した画像を受け取り、OCR処理へ流す
    // -----------------------------
    useEffect(() => {
        if (!capturedImageUri || readOnlyExpense) {
            return;
        }

        if (processingImageRef.current) return;
        navigation.setParams({
            capturedImageUri: undefined,
            capturedImageWidth: undefined,
            capturedImageHeight: undefined,
        });
        void runReceiptAttempt({ asset: {
            uri: capturedImageUri,
            width: capturedImageWidth,
            height: capturedImageHeight,
        } });

        // capturedImageUri が変わった時だけ処理する
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [capturedImageUri, readOnlyExpense]);

    // -----------------------------
    // Androidでカメラ撮影中にActivityが破棄された場合の復元処理
    // -----------------------------
    useEffect(() => {
        if (!canRestoreImage) return;

        let active = true;
        const restorePendingImagePickerResult = async () => {
            try {
                const pendingResult = await ImagePicker.getPendingResultAsync();

                if (!active || !pendingResult) {
                    return;
                }

                if ("canceled" in pendingResult) {
                    await handleImagePickerResult(pendingResult);
                    return;
                }

                if ("code" in pendingResult) {
                    console.warn(
                        "ImagePicker pending result error:",
                        pendingResult,
                    );
                }
            } catch (e) {
                console.error("getPendingResultAsync error:", e);
            }
        };

        restorePendingImagePickerResult();

        return () => {
            active = false;
        };

        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [canRestoreImage]);

    if (expenseId && !loadedExpense) {
        return (
            <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 16 }}>
                {loadFailed ? (
                    <>
                        <Text>支出を表示できませんでした。</Text>
                        <Button onPress={() => {
                            setLoadFailed(false);
                            setLoadAttempt((attempt) => attempt + 1);
                        }}>再試行</Button>
                        <Button onPress={() => navigation.goBack()}>戻る</Button>
                    </>
                ) : <ActivityIndicator accessibilityLabel="支出を読み込み中" />}
            </View>
        );
    }

    return (
        <ScrollView
            contentContainerStyle={{
                padding: 16,
                paddingBottom: 80,
            }}
        >
            <Card>
                <Card.Content>
                    {loading && (
                        <View
                            style={{
                                marginTop: 10,
                                alignItems: "center",
                            }}
                        >
                            <ActivityIndicator />

                            <Text
                                style={{
                                    marginTop: 8,
                                }}
                            >
                                {canUseReceiptOcr ? "解析中..." : "処理中..."}
                            </Text>
                        </View>
                    )}

                    {receiptFailure && (
                        <View style={{ marginVertical: 12, gap: 4 }}>
                            <Text accessibilityLiveRegion="polite" variant="titleSmall">{receiptFailure}</Text>
                            <Text>入力した内容はそのまま使えます。</Text>
                            <Button mode="contained-tonal" disabled={loading} onPress={() => {
                                if (failedReceipt.current) void runReceiptAttempt(failedReceipt.current);
                            }}>同じ画像で再試行</Button>
                            <Button disabled={loading} onPress={takePhoto}>撮り直す</Button>
                            <Button disabled={loading} onPress={() => void continueWithManualReceipt()}>
                                手入力に切り替える
                            </Button>
                        </View>
                    )}
                    {receiptReview && (
                        <View style={{ marginVertical: 12, gap: 4 }}>
                            <Text accessibilityLiveRegion="polite" variant="titleSmall">
                                レシートの読み取り結果を確認
                            </Text>
                            <Text>画像と照らし合わせ、必要な項目を修正してから保存してください。</Text>
                            {receiptReview.missing.length > 0 &&
                                <Text>読み取れなかった項目：{receiptReview.missing.join("、")}</Text>}
                            {receiptReview.kept.length > 0 &&
                                <Text>入力済みの値を保持：{receiptReview.kept.join("、")}</Text>}
                        </View>
                    )}

                    <CategoryPicker
                        items={categories.items}
                        value={categoryId ?? loadedExpense?.categoryId}
                        onChange={readOnlyExpense ? undefined : setCategoryId}
                    />
                    {categories.failed && <Button onPress={categories.reload}>カテゴリを再取得</Button>}

                    <TextInput
                        label="件名"
                        editable={!readOnlyExpense && !loading}
                        value={title}
                        onChangeText={(text) => {
                            setTitle(text);
                            if (text.trim()) setTitleError("");
                        }}
                        mode="outlined"
                        error={!!titleError}
                        style={{
                            marginTop: 10,
                        }}
                    />
                    {titleError ? (
                        <Text style={{ color: "red", marginTop: 4 }}>
                            {titleError}
                        </Text>
                    ) : null}

                    <TextInput
                        label="金額"
                        editable={!readOnlyExpense && !loading}
                        value={amount}
                        onChangeText={(text) => {
                            setAmount(text);
                            if (text.trim()) setAmountError("");
                        }}
                        keyboardType="numeric"
                        mode="outlined"
                        error={!!amountError}
                        style={{
                            marginTop: 10,
                        }}
                    />
                    {amountError ? (
                        <Text style={{ color: "red", marginTop: 4 }}>
                            {amountError}
                        </Text>
                    ) : null}

                    <TextInput
                        label="店舗名"
                        editable={!readOnlyExpense && !loading}
                        value={storeName}
                        onChangeText={(text) => {
                            setStoreName(text);
                            if (text.trim()) setStoreNameError("");
                        }}
                        mode="outlined"
                        error={!!storeNameError}
                        style={{
                            marginTop: 10,
                        }}
                    />
                    {storeNameError ? (
                        <Text style={{ color: "red", marginTop: 4 }}>
                            {storeNameError}
                        </Text>
                    ) : null}

                    <Menu
                        visible={paymentMenuVisible}
                        onDismiss={() => setPaymentMenuVisible(false)}
                        anchor={
                            <Button
                                mode="outlined"
                                onPress={() => setPaymentMenuVisible(true)}
                                disabled={readOnlyExpense || loading}
                                style={{ marginTop: 10, marginBottom: 12 }}
                            >
                                支払方法：{paymentMethod || "未選択"}
                            </Button>
                        }
                    >
                        {paymentMethods.map((method) => (
                            <Menu.Item
                                key={method}
                                onPress={() => {
                                    paymentEdited.current = true;
                                    setPaymentMethod(method);
                                    setPaymentMenuVisible(false);
                                }}
                                title={method}
                            />
                        ))}
                    </Menu>
                    {!paymentMethod.trim() ? (
                        <Text style={{ color: "red", marginTop: 4 }}>
                            支払方法を選択してください
                        </Text>
                    ) : null}

                    <Menu
                        visible={readModeMenuVisible}
                        onDismiss={() => setReadModeMenuVisible(false)}
                        anchor={
                            <Button
                                mode="outlined"
                                onPress={() => setReadModeMenuVisible(true)}
                                disabled={readOnlyExpense || !!expenseId || loading || !!receiptFailure}
                                style={{ marginTop: 10 }}
                            >
                                読み込み方法：
                                {receiptReadMode === "single"
                                    ? "1レシート1明細"
                                    : "1レシート複数明細"}
                            </Button>
                        }
                    >
                        <Menu.Item
                            title="1レシート1明細"
                            onPress={() => {
                                setReceiptReadMode("single");
                                setReadModeMenuVisible(false);
                            }}
                        />
                        <Menu.Item
                            title="1レシート複数明細"
                            onPress={() => {
                                setReceiptReadMode("split");
                                setReadModeMenuVisible(false);
                            }}
                        />
                    </Menu>
                    <View
                        style={{
                            flexDirection: "row",
                            alignItems: "center",
                            gap: 10,
                            marginTop: 10,
                        }}
                    >
                        <Button
                            mode="outlined"
                            onPress={() => setOpen(true)}
                            disabled={readOnlyExpense || loading}
                            style={{
                                marginTop: 10,
                                flex: 1.4,
                            }}
                        >
                            {transactionDate
                                ? formatDateTime(transactionDate)
                                : "利用日を選択"}
                        </Button>
                        <TextInput
                            label="利用時刻 HH:mm"
                            editable={!readOnlyExpense && !loading}
                            value={formatTime(transactionDate)}
                            onChangeText={(text) => {
                                const m = text.match(/^(\d{1,2}):(\d{2})$/);
                                if (!m) return;

                                const hour = Number(m[1]);
                                const minute = Number(m[2]);

                                if (
                                    hour < 0 ||
                                    hour > 23 ||
                                    minute < 0 ||
                                    minute > 59
                                )
                                    return;
                                const d = new Date(transactionDate);
                                d.setHours(Number(m[1]), Number(m[2]), 0, 0);
                                dateEdited.current = true;
                                setTransactionDate(d.toISOString());
                            }}
                            mode="outlined"
                            style={{ marginTop: 10, flex: 1 }}
                            contentStyle={{
                                height: 30,
                            }}
                        />
                    </View>
                    <DatePickerModal
                        locale="ja"
                        mode="single"
                        visible={open}
                        onDismiss={() => setOpen(false)}
                        date={
                            transactionDate
                                ? new Date(transactionDate)
                                : undefined
                        }
                        onConfirm={(params) => {
                            setOpen(false);

                            const d = params.date;
                            if (!d) return;

                            const current = new Date(transactionDate);
                            const selected = new Date(d);

                            selected.setHours(
                                current.getHours(),
                                current.getMinutes(),
                                current.getSeconds(),
                                0,
                            );

                            dateEdited.current = true;
                            setTransactionDate(selected.toISOString());
                        }}
                    />

                    <TextInput
                        label="メモ"
                        editable={!readOnlyExpense && !loading}
                        value={description}
                        onChangeText={setDescription}
                        multiline
                        numberOfLines={5}
                        mode="outlined"
                        style={{
                            marginTop: 10,
                        }}
                    />

                    <Button
                        mode="outlined"
                        onPress={pickImage}
                        disabled={loading || readOnlyExpense}
                        style={{
                            marginTop: 10,
                        }}
                    >
                        レシート選択
                    </Button>

                    <Button
                        mode="outlined"
                        onPress={takePhoto}
                        disabled={loading || readOnlyExpense}
                        style={{ marginTop: 10 }}
                    >
                        カメラ撮影
                    </Button>
                    {(imageUri || loadedExpense?.receiptImage) && (
                        <ReceiptImageViewer key={imageUri ?? expenseId} uri={imageUri ?? (receiptImageUrl || undefined)}
                            loadFullImage={imageUri ? undefined : refreshReceiptUrl} />
                    )}
                    {readOnlyExpense && (
                        <Text style={{ marginTop: 12 }}>
                            この支出は閲覧のみ可能です。
                        </Text>
                    )}
                    {/* 保存ボタン */}
                    <Surface
                        elevation={4}
                        style={{
                            alignSelf: "center",
                            width: "95%",
                            marginTop: 24,
                            marginBottom: 60,
                            borderRadius: 14,
                            overflow: "hidden",
                        }}
                    >
                        <Button
                            mode="contained"
                            onPress={onCreate}
                            disabled={!canSave || loading || deleting}
                            buttonColor="#4f5f6f"
                            textColor="#ffffff"
                            contentStyle={{
                                paddingVertical: 8,
                            }}
                            labelStyle={{
                                fontSize: 16,
                                fontWeight: "bold",
                                letterSpacing: 0.5,
                            }}
                            style={{
                                borderRadius: 14,
                            }}
                        >
                            保存
                        </Button>
                    </Surface>
                </Card.Content>
            </Card>
            {expenseId && loadedExpense && (
                loadedExpense.canViewApprovalHistory
                    ? <ExpenseApprovalPanel transactionId={expenseId} initialState={loadedExpense.approvalState} />
                    : <Text style={{ marginTop: 16 }}>支出の承認状態：{formatExpenseApprovalState(loadedExpense.approvalState)}</Text>
            )}
            {expenseId && loadedExpense?.deleteVersion && (
                <Button
                    mode="outlined"
                    textColor="#b3261e"
                    style={{ marginTop: 16 }}
                    disabled={loading || deleting}
                    loading={deleting}
                    onPress={confirmDelete}
                >
                    この支出を削除
                </Button>
            )}
        </ScrollView>
    );
}
