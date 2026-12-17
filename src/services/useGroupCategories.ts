import { useFocusEffect } from "@react-navigation/native";
import { useCallback, useState } from "react";
import { listGroupCategories } from "./groupCategoryService";

export function useGroupCategories(groupId: string | null | undefined) {
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<{
        groupId: string;
        attempt: number;
        data?: Awaited<ReturnType<typeof listGroupCategories>>;
    }>();
    useFocusEffect(useCallback(() => {
        if (!groupId) return;
        let active = true;
        setResult(undefined);
        listGroupCategories(groupId).then(
            (data) => { if (active) setResult({ groupId, attempt, data }); },
            () => { if (active) setResult({ groupId, attempt }); },
        );
        return () => { active = false; };
    }, [groupId, attempt]));
    const current = result?.groupId === groupId && result?.attempt === attempt ? result : undefined;
    return {
        items: current?.data?.items,
        canManage: current?.data?.canManage === true,
        loading: !!groupId && !current,
        failed: !!current && !current.data,
        reload: () => setAttempt((value) => value + 1),
    };
}
