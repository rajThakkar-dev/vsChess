export const host = "127.0.0.1";
export const port = Number(process.env.VSCHESS_PORT ?? 3210);
export const origin = `http://${host}:${port}`;
