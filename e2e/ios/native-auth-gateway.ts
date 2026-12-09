// Private simulator fixture. The app, device grant, session and workspace
// endpoints are real. Only the external Google identity is synthetic.
const origin = "http://localhost:4173";

Bun.serve({
  hostname: "localhost",
  port: 4173,
  async fetch(request) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === "/device" && url.searchParams.has("user_code")) {
      console.info("Device verification page requested");
    }
    if (path.startsWith("/api/auth/") || path.startsWith("/v1/")) {
      const target = new URL(path + url.search, path.startsWith("/api/auth/")
        ? "http://127.0.0.1:3001"
        : "http://127.0.0.1:8080");
      const response = await fetch(target, {
        method: request.method,
        headers: request.headers,
        body: request.body,
        redirect: "manual",
      });
      if (path === "/api/auth/sign-in/social" && response.ok) {
        const result = await response.json();
        const state = new URL(result.url).searchParams.get("state");
        if (!state) return Response.json({ error: "missing_fixture_state" }, { status: 500 });
        const callback = new URL("/api/auth/callback/google/", origin);
        callback.searchParams.set("state", state);
        callback.searchParams.set("code", "ios-fixture:ios-fixture@gmail.com");
        const headers = new Headers(response.headers);
        headers.delete("content-length");
        headers.set("location", callback.href);
        return Response.json({ ...result, url: callback.href }, { headers });
      }
      return response;
    }
    const file = Bun.file(new URL(path === "/" || path === "/device" ? "index.html" : "." + path,
      new URL("../../web/dist/", import.meta.url)));
    return await file.exists() ? new Response(file) : new Response("Not found", { status: 404 });
  },
});
