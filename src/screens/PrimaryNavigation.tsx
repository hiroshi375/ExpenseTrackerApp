import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import { StyleSheet, View } from "react-native";
import { Button } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type { RootStackParamList } from "../navigation/RootNavigator";

const destinations = [
    { route: "Home", label: "ホーム", icon: "home-outline" },
    { route: "ExpenseList", label: "経費", icon: "format-list-bulleted" },
    { route: "Management", label: "管理", icon: "cog-outline" },
] as const;

export default function PrimaryNavigation({
    navigation, current,
}: {
    navigation: Pick<NativeStackNavigationProp<RootStackParamList>, "reset" | "popTo">;
    current: typeof destinations[number]["route"];
}) {
    const { bottom } = useSafeAreaInsets();
    return (
        <View style={[styles.bar, { paddingBottom: bottom + 12 }]}>
            {destinations.map(({ route, label, icon }) => (
                <Button key={route} mode={current === route ? "contained-tonal" : "text"} icon={icon}
                    accessibilityState={{ selected: current === route }}
                    onPress={() => {
                        if (route === current) return;
                        if (route === "Home") {
                            navigation.popTo("Home");
                        } else {
                            navigation.reset({ index: 1, routes: [{ name: "Home" }, { name: route }] });
                        }
                    }}
                    style={styles.button}>
                    {label}
                </Button>
            ))}
        </View>
    );
}

const styles = StyleSheet.create({
    bar: { flexDirection: "row", gap: 4, paddingHorizontal: 10, paddingTop: 4 },
    button: { flex: 1 },
});
