export const financeChartColors = {
    income: "#21AB99",
    expense: "#D35432",
};

export function categoryChartColor(kind: keyof typeof financeChartColors, index: number) {
    const palette = kind === "income"
        ? [financeChartColors.income, "#55C4AE", "#80D5C4", "#A7E5D7", "#169689", "#407D87"]
        : ["#B73C26", "#E86640", "#F39865", "#FFC4A0", "#A5433F", "#D67C65"];
    return palette[index % palette.length];
}
