// Keep the real Better Auth authorization URL, OAuth state, callback, and database path.
const originalFetch = globalThis.fetch;
globalThis.fetch = Object.assign(async (
  input: Parameters<typeof fetch>[0],
  init?: Parameters<typeof fetch>[1],
) => {
  const url = input instanceof Request ? input.url : String(input);
  if (url !== "https://oauth2.googleapis.com/token") return originalFetch(input, init);

  const code = new URLSearchParams(String(init?.body)).get("code");
  if (!code) return Response.json({ error: "invalid_grant" }, { status: 400 });
  const [sub, email, verified = "1"] = code.split(":");
  const claims = { sub, name: "Test Google user", email, email_verified: verified === "1" };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  return Response.json({
    id_token: `eyJhbGciOiJSUzI1NiJ9.${payload}.test`,
    access_token: "fixture-access-token",
    token_type: "Bearer",
    expires_in: 600,
  });
}, { preconnect: originalFetch.preconnect });
