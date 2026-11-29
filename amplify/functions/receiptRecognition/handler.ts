// The legacy HTTP endpoint no longer accepts client-supplied receipt keys.
export const handler = async () => ({
    statusCode: 410,
    body: JSON.stringify({ ok: false, errorCode: "UPGRADE_REQUIRED" }),
});
