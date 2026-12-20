import { Image } from "expo-image";
import { useEffect, useState } from "react";
import { Modal, Platform, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { ActivityIndicator, Button, Text } from "react-native-paper";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";

type Props = {
    uri?: string;
    loadFullImage?: () => Promise<string>;
};

export default function ReceiptImageViewer({ uri, loadFullImage }: Props) {
    const [open, setOpen] = useState(false);

    return (
        <>
            <Pressable accessibilityRole="button" accessibilityLabel="レシート画像を拡大"
                onPress={() => setOpen(true)} style={styles.preview}>
                {uri && <Image source={{ uri }} contentFit="contain" style={styles.thumbnail} />}
                <Text style={styles.caption}>レシート画像を拡大</Text>
            </Pressable>
            {open && <FullImage uri={uri} loadFullImage={loadFullImage} onClose={() => setOpen(false)} />}
        </>
    );
}

function FullImage({ uri, loadFullImage, onClose }: Props & { onClose: () => void }) {
    const [source, setSource] = useState<string | undefined>(loadFullImage ? undefined : uri);
    const [error, setError] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [zoom, setZoom] = useState(1);
    const [ratio, setRatio] = useState<number>();
    const [viewport, setViewport] = useState({ width: 0, height: 0 });

    useEffect(() => {
        if (!loadFullImage) return;
        let active = true;
        loadFullImage().then(
            (url) => { if (active) setSource(url); },
            () => { if (active) setError(true); },
        );
        return () => { active = false; };
    }, [attempt, loadFullImage]);

    const retry = () => {
        setError(false);
        setSource(loadFullImage ? undefined : uri);
        setAttempt((value) => value + 1);
    };

    const baseWidth = ratio ? Math.min(viewport.width, viewport.height * ratio) : viewport.width;
    const width = baseWidth * zoom;
    const height = ratio ? width / ratio : viewport.height;

    const image = source && (
        <Image key={attempt} source={{ uri: source }} contentFit="contain"
            allowDownscaling={false} cachePolicy="none"
            onLoad={({ source: dimensions }) => {
                if (dimensions.width && dimensions.height) {
                    setRatio(dimensions.width / dimensions.height);
                }
            }}
            onError={() => setError(true)} style={{ width, height }} />
    );

    return (
        <Modal visible presentationStyle="fullScreen" animationType="fade" onRequestClose={onClose}>
            <SafeAreaProvider style={styles.screen}>
                <SafeAreaView style={styles.screen} edges={["top", "bottom", "left", "right"]}>
                    <View style={styles.canvas}
                        onLayout={({ nativeEvent: { layout } }) => setViewport({ width: layout.width, height: layout.height })}>
                        {error ? (
                            <View style={styles.center}>
                                <Text style={styles.light}>レシート画像を表示できませんでした。</Text>
                                <Button textColor="white" onPress={retry}>画像を再取得</Button>
                            </View>
                        ) : !source ? (
                            <ActivityIndicator accessibilityLabel="レシート画像を読み込み中" color="white" style={styles.center} />
                        ) : Platform.OS === "ios" ? (
                            <ScrollView
                                horizontal={width > viewport.width}
                                style={styles.canvas}
                                contentInsetAdjustmentBehavior="never"
                                directionalLockEnabled={false}
                                showsHorizontalScrollIndicator
                                showsVerticalScrollIndicator
                                contentContainerStyle={{
                                    width: Math.max(viewport.width, width),
                                    height: Math.max(viewport.height, height),
                                    flexDirection: "column",
                                    alignItems: "center",
                                    justifyContent: "center",
                                }}
                            >
                                {image}
                            </ScrollView>
                        ) : (
                            <ScrollView horizontal nestedScrollEnabled
                                style={styles.canvas}
                                scrollEnabled={width > viewport.width}
                                contentContainerStyle={{ width: Math.max(viewport.width, width) }}>
                                <ScrollView nestedScrollEnabled
                                    style={{
                                        width: Math.max(viewport.width, width),
                                        height: viewport.height,
                                        flexShrink: 0,
                                    }}
                                    scrollEnabled={height > viewport.height}
                                    contentContainerStyle={{
                                        height: Math.max(viewport.height, height),
                                        flexShrink: 0,
                                        alignItems: "center",
                                        justifyContent: "center",
                                    }}>
                                    {image}
                                </ScrollView>
                            </ScrollView>
                        )}
                    </View>
                    <View style={styles.toolbar}>
                        <ViewerControl label="縮小" text="−" disabled={zoom <= 1}
                            onPress={() => setZoom((value) => Math.max(1, value - 1))} />
                        <Text style={styles.light}>{zoom * 100}%</Text>
                        <ViewerControl label="拡大" text="＋" disabled={zoom >= 4}
                            onPress={() => setZoom((value) => Math.min(4, value + 1))} />
                        <ViewerControl label="閉じる" text="閉じる" onPress={onClose} />
                    </View>
                </SafeAreaView>
            </SafeAreaProvider>
        </Modal>
    );
}

function ViewerControl({ label, text, disabled, onPress }: {
    label: string;
    text: string;
    disabled?: boolean;
    onPress: () => void;
}) {
    return (
        <Pressable accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ disabled: !!disabled }} disabled={disabled}
            onPress={onPress} style={[styles.control, disabled && styles.disabled]}>
            <Text style={styles.controlText}>{text}</Text>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    preview: { marginTop: 12 },
    thumbnail: { width: "100%", height: 240 },
    caption: { textAlign: "center", padding: 10 },
    screen: { flex: 1, backgroundColor: "#17191c" },
    toolbar: {
        flexDirection: "row", alignItems: "center", justifyContent: "center",
        flexShrink: 0, gap: 10, padding: 8, backgroundColor: "#17191c",
    },
    control: {
        minWidth: 44, minHeight: 44, paddingHorizontal: 12, borderRadius: 8,
        justifyContent: "center", alignItems: "center", backgroundColor: "#f4f5f6",
    },
    controlText: { color: "#17191c", fontWeight: "600" },
    disabled: { opacity: 0.45 },
    light: { color: "white" },
    canvas: { flex: 1, overflow: "hidden" },
    center: { flex: 1, alignItems: "center", justifyContent: "center" },
});
