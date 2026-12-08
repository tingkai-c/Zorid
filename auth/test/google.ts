import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";

const testDatabaseURL = process.env.AUTH_TEST_DATABASE_URL;
if (!testDatabaseURL) throw new Error("Set AUTH_TEST_DATABASE_URL to a PostgreSQL URL with CREATEDB privileges.");

const databaseURL = new URL(testDatabaseURL);
const admin = new Pool({ connectionString: testDatabaseURL });
const origin = "http://localhost:8088";
const callbackURL = "/device?user_code=KEEP";
const errorCallbackURL = "/?oauth=1";
const googleRequest = { provider: "google", callbackURL, errorCallbackURL };
const bootstrapCode = "fixture-bootstrap";

type AuthOptions = {
  google?: boolean;
  ownerEmail?: string;
  bootstrapCode?: string;
  signupMode?: "private" | "self-service";
};
type RequestAuth = (
  path: string,
  body?: Record<string, unknown>,
  headers?: Record<string, string>,
) => Promise<Response>;

async function withAuth(
  options: AuthOptions,
  check: (request: RequestAuth, database: Pool) => Promise<void>,
) {
  const databaseName = `zorid_auth_test_${randomUUID().replaceAll("-", "")}`;
  const url = new URL(databaseURL);
  url.pathname = "/" + databaseName;
  await admin.query(`CREATE DATABASE "${databaseName}"`);
  const database = new Pool({ connectionString: url.href, options: "-c search_path=zorid_auth" });
  const service = Bun.spawn([process.execPath, "--preload", "./test/google-provider.ts", "./src/main.ts"], {
    cwd: import.meta.dir + "/..",
    env: {
      ...process.env,
      AUTH_PUBLIC_URL: origin,
      AUTH_PORT: "0",
      AUTH_DATABASE_URL: url.href,
      ZORID_SIGNUP_MODE: options.signupMode ?? "private",
      BETTER_AUTH_SECRET: randomUUID(),
      AUTH_BOOTSTRAP_CODE: options.bootstrapCode ?? "",
      GOOGLE_REDIRECT_URI: origin + "/api/auth/callback/google/",
      GOOGLE_CLIENT_ID: options.google ? "fixture-client" : "",
      GOOGLE_CLIENT_SECRET: options.google ? "fixture-secret" : "",
      AUTH_GOOGLE_OWNER_EMAIL: options.ownerEmail ?? "",
    },
    stdout: "pipe",
    stderr: "inherit",
  });

  const stdout = service.stdout.getReader();
  try {
    let output = "";
    const decoder = new TextDecoder();
    const ready = AbortSignal.timeout(15_000);
    const timeout = new Promise<never>((_, reject) => {
      ready.addEventListener("abort", () => reject(ready.reason), { once: true });
    });
    let port: string | undefined;
    while (!port) {
      const chunk = await Promise.race([stdout.read(), timeout]);
      assert.ok(!chunk.done, `Auth service exited during startup: ${output}`);
      output += decoder.decode(chunk.value, { stream: true });
      port = output.match(/Zorid auth listening on port (\d+)\r?\n/)?.[1];
    }

    await check((path, body, headers) => fetch(`http://localhost:${port}/api/auth${path}`, {
      method: body ? "POST" : "GET",
      redirect: "manual",
      headers: {
        origin,
        "x-forwarded-for": "192.0.2.254",
        ...(body && { "Content-Type": "application/json" }),
        ...headers,
      },
      body: body && JSON.stringify(body),
    }), database);
  } finally {
    service.kill();
    await service.exited;
    await stdout.cancel();
    await database.end();
    await admin.query(`DROP DATABASE "${databaseName}"`);
  }
}

function cookies(response: Response) {
  return response.headers.getSetCookie().map(line => line.split(";")[0]).join("; ");
}

let nextIP = 1;
async function authorize(
  request: RequestAuth,
  code: string,
  endpoint = "/sign-in/social",
  headers?: Record<string, string>,
) {
  const forwardedIP = { "x-forwarded-for": `192.0.2.${nextIP++}` };
  const start = await request(endpoint, googleRequest, { ...forwardedIP, ...headers });
  assert.equal(start.status, 200, await start.clone().text());
  const authorization = new URL((await start.json()).url);
  assert.equal(authorization.origin, "https://accounts.google.com");
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.equal(authorization.searchParams.get("redirect_uri"), origin + "/api/auth/callback/google/");
  const state = authorization.searchParams.get("state");
  assert.ok(state);
  const response = await request("/callback/google/?" + new URLSearchParams({ code, state }), undefined, {
    ...forwardedIP,
    cookie: cookies(start),
  });
  assert.equal(response.status, 302, await response.clone().text());
  return response;
}

function assertRegistrationDenied(response: Response) {
  const location = new URL(response.headers.get("location") ?? "", origin);
  assert.equal(location.origin, origin);
  assert.equal(location.pathname, "/");
  assert.equal(location.searchParams.get("oauth"), "1");
  assert.equal(location.searchParams.get("error"), "google_account_not_allowed");
}

try {
  await withAuth({}, async request => {
    assert.deepEqual(await (await request("/providers")).json(), { google: false, signupMode: "private" });
    assert.equal((await request("/sign-in/social", googleRequest)).status, 404);
    assert.equal((await request("/passkey/generate-register-options")).status, 403);
    for (const clientId of ["zorid-desktop", "zorid-android", "zorid-ios"]) {
      const grant = await request("/device/code", { client_id: clientId });
      assert.equal(grant.status, 200);
      const { verification_uri_complete, user_code } = await grant.json();
      assert.equal(new URL(verification_uri_complete).searchParams.get("user_code"), user_code);
    }
    assert.equal((await request("/device/code", { client_id: "unknown" })).status, 400);
  });

  await withAuth({ google: true, ownerEmail: "owner@gmail.com", bootstrapCode }, async (request, database) => {
    assert.deepEqual(await (await request("/providers")).json(), { google: true, signupMode: "private" });
    assert.equal((await request("/bootstrap", { code: bootstrapCode })).status, 200);
    for (const code of ["intruder:other@gmail.com", "unverified:owner@gmail.com:0"]) {
      assertRegistrationDenied(await authorize(request, code));
    }

    // Both callbacks carry the configured email. Only one provider subject can claim it.
    const callbacks = await Promise.all([
      authorize(request, "owner:owner@gmail.com"),
      authorize(request, "other-sub:owner@gmail.com"),
    ]);
    assert.equal(callbacks.filter(response => response.headers.get("location") === callbackURL).length, 1);
    assert.equal((await database.query('SELECT id FROM "user"')).rowCount, 1);
    assert.equal((await database.query("SELECT used FROM bootstrap_code")).rows[0].used, true);
    assert.equal((await request("/bootstrap", { code: bootstrapCode })).status, 403);

    const accounts = await database.query('SELECT "accountId" FROM account');
    assert.equal(accounts.rowCount, 1);
    const returning = await authorize(request, accounts.rows[0].accountId + ":owner@gmail.com");
    assert.equal(returning.headers.get("location"), callbackURL);
    const session = await request("/get-session", undefined, { cookie: cookies(returning) });
    assert.equal((await session.json()).user.email, "owner@gmail.com");
  });

  await withAuth({ google: true }, async request => {
    assertRegistrationDenied(await authorize(request, "linked-sub:linked@gmail.com"));
  });

  await withAuth({ google: true, signupMode: "self-service", bootstrapCode }, async (request, database) => {
    assert.deepEqual(await (await request("/providers")).json(), { google: true, signupMode: "self-service" });
    assert.equal((await request("/bootstrap", { code: bootstrapCode })).status, 404);
    assertRegistrationDenied(await authorize(request, "unverified:unverified@gmail.com:0"));

    const getUser = async (code: string) => {
      const response = await authorize(request, code);
      assert.equal(response.headers.get("location"), callbackURL);
      const session = await request("/get-session", undefined, { cookie: cookies(response) });
      return (await session.json()).user;
    };
    const first = await getUser("first:one@gmail.com");
    const second = await getUser("second:two@example.com");
    assert.notEqual(first.id, second.id);
    assert.equal((await getUser("first:one@gmail.com")).id, first.id);
    assert.equal((await database.query('SELECT id FROM "user"')).rowCount, 2);
    assert.equal((await database.query("SELECT used FROM bootstrap_code")).rows[0].used, false);

    const registrationPath = "/passkey/generate-register-options";
    const firstChallenge = await request(registrationPath);
    const secondChallenge = await request(registrationPath);
    assert.equal(firstChallenge.status, 200);
    assert.equal(secondChallenge.status, 200);
    assert.notEqual(cookies(firstChallenge), cookies(secondChallenge));
    const firstOptions = await firstChallenge.json();
    const secondOptions = await secondChallenge.json();
    assert.notEqual(firstOptions.challenge, secondOptions.challenge);
    assert.notEqual(firstOptions.user.id, secondOptions.user.id);
    assert.notEqual(firstOptions.user.name, secondOptions.user.name);
    assert.equal(firstOptions.authenticatorSelection.userVerification, "required");
    const pending = await database.query<{ id: string }>(
      `SELECT value::jsonb->'userData'->>'id' AS id FROM verification WHERE value::jsonb->>'type' = 'registration'`,
    );
    assert.equal(pending.rowCount, 2);
    assert.equal(new Set(pending.rows.map(row => row.id)).size, 2);
    for (const row of pending.rows) assert.match(row.id, /^[0-9a-f-]{36}$/);
    assert.equal((await database.query('SELECT id FROM "user"')).rowCount, 2);

    const attempts = await Promise.all(Array.from({ length: 20 }, () => request(registrationPath)));
    assert.equal(attempts.filter(response => response.status === 429).length, 2);
    for (const response of attempts) await response.body?.cancel();
  });

  await withAuth({ google: true, ownerEmail: "linked@gmail.com" }, async (request, database) => {
    // Seed the shape of an existing passkey-created account and its authenticated session.
    const id = randomUUID();
    const token = randomUUID();
    await database.query(
      'INSERT INTO "user" (id, name, email, "emailVerified", "createdAt", "updatedAt") VALUES ($1, $2, $3, false, NOW(), NOW())',
      [id, "Passkey owner", id + "@zorid.invalid"],
    );
    await database.query(
      `INSERT INTO session (id, token, "userId", "expiresAt", "createdAt", "updatedAt")
       VALUES ($1, $2, $3, NOW() + INTERVAL '1 hour', NOW(), NOW())`,
      [randomUUID(), token, id],
    );

    assertRegistrationDenied(await authorize(request, "linked-sub:linked@gmail.com"));
    assert.equal((await request("/link-social", googleRequest)).status, 401);
    const linked = await authorize(request, "linked-sub:linked@gmail.com", "/link-social", {
      authorization: "Bearer " + token,
    });
    assert.equal(linked.headers.get("location"), callbackURL);
    const signIn = await authorize(request, "linked-sub:linked@gmail.com");
    const session = await request("/get-session", undefined, { cookie: cookies(signIn) });
    assert.equal((await session.json()).user.id, id);
    assert.equal((await database.query('SELECT id FROM "user"')).rowCount, 1);
  });

  console.info("Google OAuth, private account claim, explicit linking, and self-service signup passed.");
} finally {
  await admin.end();
}
