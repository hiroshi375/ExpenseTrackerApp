export function canReviewGroupExpenses(role: string): boolean {
    return role === "OWNER" || role === "ADMIN" || role === "APPROVER";
}
