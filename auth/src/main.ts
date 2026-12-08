import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { APIError, betterAuth, getCurrentAdapter, type BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint, getAuthoritativeSessionFromCtx } from "better-auth/api";
import { getMigrations } from "better-auth/db/migration";
import { bearer, deviceAuthorization, jwt } from "better-auth/plugins";
import { passkey } from "@better-auth/passkey";
import { Pool } from "pg";

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} to start the auth service.`);
  return value;
}

const publicURL = new URL(requireEnv("AUTH_PUBLIC_URL"));
const origin = publicURL.origin;
if (
  publicURL.href !== `${origin}/` ||
  (publicURL.protocol !== "https:" &&
    !(publicURL.protocol === "http:" && publicURL.hostname === "localhost"))
) {
  throw new Error("AUTH_PUBLIC_URL must be an HTTPS origin or http://localhost with an optional port.");
}

const secret = requireEnv("BETTER_AUTH_SECRET");
if (secret.length < 32) throw new Error("BETTER_AUTH_SECRET must be at least 32 characters.");
const signupMode = process.env.ZORID_SIGNUP_MODE ?? "private";
if (signupMode !== "private" && signupMode !== "self-service") {
  throw new Error("ZORID_SIGNUP_MODE must be private or self-service.");
}
const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
const googleOwnerEmail = process.env.AUTH_GOOGLE_OWNER_EMAIL?.trim().toLowerCase();
if (Boolean(googleClientId) !== Boolean(googleClientSecret)) {
  throw new Error("Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET to enable Google login.");
}
const googleCallbackPath = "/api/auth/callback/google";
const googleRedirectURI = process.env.GOOGLE_REDIRECT_URI?.trim() || origin + googleCallbackPath;
if (![origin + googleCallbackPath, origin + googleCallbackPath + "/"].includes(googleRedirectURI)) {
  throw new Error("GOOGLE_REDIRECT_URI must match the Google callback on AUTH_PUBLIC_URL.");
}
const google = googleClientId && googleClientSecret ? {
  redirectURI: googleRedirectURI,
  clientId: googleClientId,
  clientSecret: googleClientSecret,
  disableIdTokenSignIn: true,
  includeGrantedScopes: false,
  prompt: "select_account" as const,
} : undefined;

const bootstrapCode = process.env.AUTH_BOOTSTRAP_CODE;
const bootstrapHash = bootstrapCode ? hashCode(bootstrapCode) : undefined;
const bootstrapLifetime = 300;
const bootstrapRecordId = "00000000-0000-4000-8000-000000000001";
const bootstrapBinding = bootstrapHash && createHmac("sha256", secret)
  .update("zorid-bootstrap:")
  .update(bootstrapHash)
  .digest("hex");

const pool = new Pool({
  connectionString: process.env.AUTH_DATABASE_URL || requireEnv("DATABASE_URL"),
  options: "-c search_path=zorid_auth",
});

function hashCode(code: string): Buffer {
  return createHash("sha256").update(code).digest();
}

function registrationDenied() {
  return new APIError("FORBIDDEN", { message: "A valid bootstrap code is required." });
}

const bootstrap = {
  id: "zorid-bootstrap",
  schema: {
    bootstrapCode: {
      modelName: "bootstrap_code",
      fields: {
        digest: { type: "string", unique: true },
        used: { type: "boolean", defaultValue: false },
      },
    },
  },
  endpoints: {
    providers: createAuthEndpoint("/providers", { method: "GET" }, async (ctx) =>
      ctx.json({ google: Boolean(google), signupMode }),
    ),
    bootstrap: createAuthEndpoint("/bootstrap", { method: "POST" }, async (ctx) => {
      if (signupMode === "self-service") throw new APIError("NOT_FOUND");
      if (ctx.headers?.get("origin") !== origin) throw registrationDenied();
      const code = ctx.body?.code;
      if (
        typeof code !== "string" ||
        !bootstrapHash ||
        !timingSafeEqual(hashCode(code), bootstrapHash)
      ) {
        throw registrationDenied();
      }
      const digest = bootstrapHash.toString("hex");
      if (!(await isBootstrapAvailable(digest))) throw registrationDenied();

      const cookie = ctx.context.createAuthCookie("bootstrap");
      const value = JSON.stringify({
        binding: bootstrapBinding,
        expiresAt: Date.now() + bootstrapLifetime * 1000,
        userId: randomUUID(),
      });
      await ctx.setSignedCookie(cookie.name, value, ctx.context.secret, {
        ...cookie.attributes,
        maxAge: bootstrapLifetime,
      });
      ctx.setHeader("Cache-Control", "no-store");
      return ctx.json({ success: true });
    }),
  },
} satisfies BetterAuthPlugin;

async function isBootstrapAvailable(digest: string): Promise<boolean> {
  const result = await pool.query(
    'SELECT 1 FROM bootstrap_code WHERE digest = $1 AND used = false',
    [digest],
  );
  return result.rowCount === 1;
}

async function claimBootstrap(adapter: Awaited<ReturnType<typeof getCurrentAdapter>>, digest?: string) {
  return (await adapter.updateMany({
    model: "bootstrapCode",
    where: [
      { field: "id", value: bootstrapRecordId },
      { field: "used", value: false },
      ...(digest === undefined ? [] : [{ field: "digest", value: digest }]),
    ],
    update: { used: true },
  })) === 1;
}

const primaryPasskeys = passkey({
  rpID: publicURL.hostname,
  rpName: "Zorid",
  origin,
  authenticatorSelection: { residentKey: "required", userVerification: "required" },
  registration: {
    requireSession: false,
    resolveUser: async ({ ctx }) => {
      if (signupMode === "self-service") {
        const id = randomUUID();
        return { id, name: `Zorid · ${id.slice(0, 8)}`, displayName: "Zorid" };
      }
      const grant = await readGrant(ctx);
      if (!(await isBootstrapAvailable(grant.digest))) throw registrationDenied();
      return { id: grant.userId, name: "Zorid" };
    },
    afterVerification: async ({ ctx, user }) => {
      if (await getAuthoritativeSessionFromCtx(ctx)) return;
      // Better Auth wraps registration, passkey persistence, and session creation
      // in the same database transaction when createSession is enabled.
      if (!ctx.body.createSession) {
        if (signupMode === "private") throw registrationDenied();
        throw new APIError("BAD_REQUEST", { message: "New passkey accounts require session creation." });
      }
      const adapter = await getCurrentAdapter(ctx.context.adapter);
      if (signupMode === "private") {
        const grant = await readGrant(ctx);
        if (grant.userId !== user.id || !(await claimBootstrap(adapter, grant.digest))) {
          throw registrationDenied();
        }
      }

      const now = new Date();
      await adapter.create({
        model: "user",
        forceAllowId: true,
        data: {
          id: user.id,
          name: user.displayName ?? user.name,
          email: `${user.id}@zorid.invalid`,
          emailVerified: false,
          createdAt: now,
          updatedAt: now,
        },
      });
      if (signupMode === "private") {
        const cookie = ctx.context.createAuthCookie("bootstrap");
        ctx.setCookie(cookie.name, "", { ...cookie.attributes, maxAge: 0 });
      }
    },
  },
});

type RegistrationOptions = NonNullable<NonNullable<Parameters<typeof passkey>[0]>["registration"]>;
type RegistrationContext = Parameters<NonNullable<RegistrationOptions["resolveUser"]>>[0]["ctx"]
  | Parameters<NonNullable<RegistrationOptions["afterVerification"]>>[0]["ctx"];

async function readGrant(ctx: RegistrationContext) {
  const cookie = ctx.context.createAuthCookie("bootstrap");
  const signed = await ctx.getSignedCookie(cookie.name, ctx.context.secret);
  if (!signed || !bootstrapHash) throw registrationDenied();
  const grant = JSON.parse(signed) as { binding: string; expiresAt: number; userId: string };
  if (grant.expiresAt <= Date.now() || grant.binding !== bootstrapBinding) {
    throw registrationDenied();
  }
  return { userId: grant.userId, digest: bootstrapHash.toString("hex") };
}

const deviceClients = new Set(["zorid-cli", "zorid-desktop", "zorid-android", "zorid-ios"]);

const auth = betterAuth({
  appName: "Zorid",
  baseURL: origin,
  secret,
  database: pool,
  telemetry: { enabled: false },
  socialProviders: google ? { google } : {},
  account: {
    accountLinking: { disableImplicitLinking: true, allowDifferentEmails: true },
    encryptOAuthTokens: true,
  },
  user: {
    validateUserInfo: async ({ user, source }, ctx) => {
      const denied = { error: "google_account_not_allowed" };
      if (source.method !== "oauth" || source.oauth?.providerId !== "google" || user.emailVerified !== true) {
        return denied;
      }
      if (source.action !== "create-user") return;
      if (signupMode === "self-service") return;

      // Google only vouches for current email ownership for Gmail and Workspace accounts.
      const email = user.email?.toLowerCase();
      const hostedDomain = source.oauth.profile?.hd;
      if (!googleOwnerEmail || email !== googleOwnerEmail ||
        (!email.endsWith("@gmail.com") && (typeof hostedDomain !== "string" || !hostedDomain))) {
        return denied;
      }
      const adapter = await getCurrentAdapter(ctx.context.adapter);
      // Google creates the user and account in the same transaction. The shared
      // bootstrap row also serializes this claim against passkey registration.
      if (await adapter.count({ model: "user" }) || !(await claimBootstrap(adapter))) return denied;
    },
  },
  advanced: { database: { generateId: "uuid" }, useSecureCookies: publicURL.protocol === "https:" },
  rateLimit: {
    enabled: true,
    customRules: {
      "/bootstrap": { window: 60, max: 10 },
      ...(signupMode === "self-service" && {
        "/sign-in/social": { window: 60, max: 20 },
        "/callback/google": { window: 60, max: 20 },
        "/passkey/generate-register-options": { window: 60, max: 20 },
        "/passkey/verify-registration": { window: 60, max: 20 },
      }),
    },
  },
  plugins: [
    bootstrap,
    primaryPasskeys,
    bearer(),
    jwt({
      disableSettingJwtHeader: true,
      jwks: { keyPairConfig: { alg: "EdDSA" } },
      jwt: {
        issuer: origin,
        audience: origin,
        expirationTime: "5m",
        definePayload: () => ({}),
      },
    }),
    deviceAuthorization({
      expiresIn: "10m",
      verificationUri: "/device",
      validateClient: (clientId) => deviceClients.has(clientId),
    }),
  ],
});

async function migrate() {
  const client = await pool.connect();
  try {
    // Serialize schema setup if multiple service replicas start together.
    await client.query("SELECT pg_advisory_lock(hashtext('zorid_auth_schema'))");
    await client.query("CREATE SCHEMA IF NOT EXISTS zorid_auth");
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();
    // Registration must not reuse a credential ID already bound to another account.
    await client.query('CREATE UNIQUE INDEX IF NOT EXISTS passkey_credential_id_unique ON passkey ("credentialID")');
    await client.query(
      `INSERT INTO bootstrap_code (id, digest, used)
       VALUES ($1, $2, EXISTS (SELECT 1 FROM "user"))
       ON CONFLICT (id) DO UPDATE SET digest = EXCLUDED.digest WHERE NOT bootstrap_code.used`,
      [bootstrapRecordId, bootstrapHash?.toString("hex") ?? ""],
    );
  } finally {
    // Closing the connection releases the session lock even when a migration fails.
    client.release(true);
  }
}

await migrate();

const server = Bun.serve({
  port: Number(process.env.AUTH_PORT || 3001),
  async fetch(request) {
    const path = new URL(request.url).pathname;
    if (request.method === "GET" && path === "/health") return new Response("ok");
    if (!path.startsWith("/api/auth/")) return new Response(null, { status: 404 });
    if (request.method === "GET" && path === googleCallbackPath + "/") {
      const url = new URL(request.url);
      url.pathname = googleCallbackPath;
      request = new Request(url, request);
    }
    const response = await auth.handler(request);
    response.headers.set("Cache-Control", "no-store");
    return response;
  },
});
console.info(`Zorid auth listening on port ${server.port}`);
