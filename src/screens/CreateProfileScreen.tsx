import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Text, TextInput } from "react-native-paper";
import { getMyProfile, registerMyProfile } from "../services/profileService";

export default function CreateProfileScreen({ onComplete }: { onComplete: () => void }) {
    const [name, setName] = useState("");
    const [registeredName, setRegisteredName] = useState<string | null>();
    const [attempt, setAttempt] = useState(0);
    const [loadFailed, setLoadFailed] = useState(false);
    const [saveError, setSaveError] = useState("");
    const [saving, setSaving] = useState(false);
    const pending = useRef(false);

    useEffect(() => {
        let active = true;
        getMyProfile().then(
            (profile) => { if (active) setRegisteredName(profile?.username ?? null); },
            () => { if (active) setLoadFailed(true); },
        );
        return () => { active = false; };
    }, [attempt]);

    async function save() {
        if (pending.current || !name.trim()) return;
        pending.current = true;
        setSaving(true);
        setSaveError("");
        try {
            await registerMyProfile(name);
            onComplete();
        } catch (error) {
            setSaveError(error instanceof Error ? error.message : "プロフィールを登録できませんでした。");
        } finally {
            pending.current = false;
            setSaving(false);
        }
    }

    return (
        <View style={styles.form}>
            {loadFailed ? <>
                <Text>プロフィールを取得できませんでした。</Text>
                <Button onPress={() => { setLoadFailed(false); setAttempt((value) => value + 1); }}>再試行</Button>
            </> : registeredName === undefined ? <ActivityIndicator />
                : registeredName !== null ? <>
                    <Text variant="titleMedium">登録済みプロフィール</Text>
                    <Text>{registeredName}</Text>
                    <Button onPress={onComplete}>ホームに戻る</Button>
                </> : <>
                    <Text variant="titleMedium">プロフィール登録</Text>
                    <TextInput label="ユーザー名" value={name} mode="outlined" onChangeText={setName} disabled={saving} />
                    {saveError !== "" && <Text accessibilityRole="alert">{saveError}</Text>}
                    <Button mode="contained" loading={saving} disabled={saving || !name.trim()} onPress={() => void save()}>登録</Button>
                </>}
        </View>
    );
}

const styles = StyleSheet.create({ form: { flex: 1, justifyContent: "center", padding: 20, gap: 12 } });
