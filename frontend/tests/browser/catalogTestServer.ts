import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import {
  createServer as createHttpServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { createServer as createNetServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inject } from "vitest";
import type { VoltafloraRuntimeConfig } from "../../src/catalog/config";
import { createTestDatabase, resolveFixedBinary } from "./postgres";

export interface CatalogTestServer {
  apiBaseUrl: string;
  authIssuer: string;
  authDomain: string;
  cognitoClientId: string;
  runtimeConfig: (synthBaseUrl: string, marketBaseUrl?: string) => VoltafloraRuntimeConfig;
  stop: () => Promise<void>;
}

const CLIENT_ID = "voltaflora-test";
const TEST_SUB = "sub-playwright-maker";
const TEST_HANDLE = "studio_maker";
const TEST_EMAIL = "maker@voltaflora.test";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function findFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const srv = createNetServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close((err) => (err ? reject(err) : resolvePort(port)));
    });
  });
}

function encodeJwt(payload: Record<string, unknown>): string {
  const b64 = (obj: Record<string, unknown>) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "none", typ: "JWT" })}.${b64(payload)}.sig`;
}

function setCorsHeaders(res: ServerResponse): void {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "*");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  setCorsHeaders(res);
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(body));
}

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolveBody(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function handleOidcToken(
  issuer: string,
  codes: Map<string, string | undefined>,
  body: string,
  res: ServerResponse
): void {
  const form = new URLSearchParams(body);
  const code = form.get("code") ?? "";
  const nonce = codes.get(code);
  codes.delete(code);
  const now = Math.floor(Date.now() / 1000);
  const idClaims: Record<string, unknown> = {
    iss: issuer,
    aud: CLIENT_ID,
    sub: TEST_SUB,
    preferred_username: TEST_HANDLE,
    email: TEST_EMAIL,
    iat: now,
    exp: now + 3600,
  };
  if (nonce) idClaims.nonce = nonce;
  const accessClaims = {
    iss: issuer,
    client_id: CLIENT_ID,
    sub: TEST_SUB,
    username: TEST_HANDLE,
    preferred_username: TEST_HANDLE,
    email: TEST_EMAIL,
    token_use: "access",
    ahara_apps: "voltaflora",
    iat: now,
    exp: now + 3600,
  };
  sendJson(res, 200, {
    access_token: encodeJwt(accessClaims),
    id_token: encodeJwt(idClaims),
    token_type: "Bearer",
    expires_in: 3600,
    scope: "openid email profile",
  });
}

function handleOidcAuthorize(
  parsed: URL,
  issuer: string,
  codes: Map<string, string | undefined>,
  code: string,
  res: ServerResponse
): void {
  const redirectUri = parsed.searchParams.get("redirect_uri") ?? `${issuer}/`;
  const state = parsed.searchParams.get("state") ?? "";
  codes.set(code, parsed.searchParams.get("nonce") ?? undefined);
  const target = new URL(redirectUri);
  target.searchParams.set("code", code);
  if (state) target.searchParams.set("state", state);
  res.writeHead(302, { Location: target.toString() }).end();
}

function sendOidcDiscovery(iss: string, res: ServerResponse): void {
  sendJson(res, 200, {
    issuer: iss,
    authorization_endpoint: `${iss}/authorize`,
    token_endpoint: `${iss}/token`,
    userinfo_endpoint: `${iss}/userinfo`,
    end_session_endpoint: `${iss}/logout`,
  });
}

function createOidcHandler(issuerRef: { url: string }) {
  const codes = new Map<string, string | undefined>();
  let seq = 0;
  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "OPTIONS") {
      setCorsHeaders(res);
      res.writeHead(204).end();
      return;
    }
    const parsed = new URL(req.url ?? "/", issuerRef.url);
    switch (parsed.pathname) {
      case "/.well-known/openid-configuration":
        return sendOidcDiscovery(issuerRef.url, res);
      case "/authorize":
        return handleOidcAuthorize(parsed, issuerRef.url, codes, `test-code-${++seq}`, res);
      case "/token":
        return handleOidcToken(issuerRef.url, codes, await readRequestBody(req), res);
      case "/userinfo":
        return sendJson(res, 200, {
          sub: TEST_SUB,
          preferred_username: TEST_HANDLE,
          email: TEST_EMAIL,
        });
      case "/logout": {
        const out = parsed.searchParams.get("logout_uri") ?? `${issuerRef.url}/`;
        res.writeHead(302, { Location: out }).end();
        return;
      }
      default:
        sendJson(res, 404, { error: "not_found" });
    }
  };
}

function startOidcServer(): Promise<{ server: Server; issuer: string }> {
  return new Promise((resolveOidc, reject) => {
    const issuerRef = { url: "http://127.0.0.1:0" };
    const handler = createOidcHandler(issuerRef);
    const server = createHttpServer((req, res) => {
      void handler(req, res);
    });
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      issuerRef.url = `http://127.0.0.1:${port}`;
      resolveOidc({ server, issuer: issuerRef.url });
    });
  });
}

function resolveDevServerBinary(): string {
  const here = fileURLToPath(new URL(".", import.meta.url));
  const binPath = resolve(here, "../../../backend/target/debug/voltaflora-dev");
  if (!existsSync(binPath)) {
    const cargoBin = resolveFixedBinary("cargo");
    const manifest = resolve(here, "../../../backend/Cargo.toml");
    execFileSync(cargoBin, ["build", "--manifest-path", manifest, "--bin", "voltaflora-dev"], {
      stdio: "inherit",
    });
  }
  return binPath;
}

async function startApiServer(
  databaseUrl: string
): Promise<{ proc: ChildProcess; apiBaseUrl: string }> {
  const port = await findFreePort();
  const bin = resolveDevServerBinary();
  let log = "";
  const proc = spawn(bin, [], {
    env: {
      ...process.env,
      DATABASE_URL: databaseUrl,
      VOLTAFLORA_PORT: String(port),
      RUST_LOG: "warn",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [proc.stdout, proc.stderr]) {
    stream?.on("data", (chunk: Buffer) => {
      log += chunk.toString("utf8");
    });
  }

  const apiBaseUrl = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 250; attempt++) {
    if (proc.exitCode !== null) {
      throw Error(`voltaflora-dev exited early (${proc.exitCode}): ${log}`);
    }
    try {
      const res = await fetch(`${apiBaseUrl}/health`);
      if (res.ok) return { proc, apiBaseUrl };
    } catch {
      // Wait for server bind
    }
    await sleep(200);
  }
  proc.kill("SIGTERM");
  throw Error(`Timed out waiting for voltaflora-dev health check: ${log}`);
}

export async function startCatalogTestServer(): Promise<CatalogTestServer> {
  const oidc = await startOidcServer();
  try {
    const api = await startApiServer(createTestDatabase(inject("postgres")));
    return {
      apiBaseUrl: api.apiBaseUrl,
      authIssuer: oidc.issuer,
      authDomain: oidc.issuer,
      cognitoClientId: CLIENT_ID,
      runtimeConfig(synthBaseUrl: string, marketBaseUrl?: string): VoltafloraRuntimeConfig {
        return {
          apiBaseUrl: api.apiBaseUrl,
          synthBaseUrl,
          marketBaseUrl: marketBaseUrl ?? synthBaseUrl,
          authIssuer: oidc.issuer,
          authDomain: oidc.issuer,
          cognitoClientId: CLIENT_ID,
        };
      },
      async stop() {
        api.proc.kill("SIGTERM");
        await new Promise<void>((r) => oidc.server.close(() => r()));
      },
    };
  } catch (err) {
    oidc.server.close();
    throw err;
  }
}
