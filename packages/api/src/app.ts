import { Hono, type Context } from "hono";
import { serveStatic } from "hono/bun";
import { cors } from "hono/cors";
import { logger } from "hono/logger";
import { createEksRouter } from "./routes/eks";
import { createEc2Router } from "./routes/ec2";
import { createSecretsManagerRouter } from "./routes/secretsmanager";
import { scopedAwsRoutes } from "./routes/scoped";
import { createEc2Service } from "./services/ec2";
import { createEksService } from "./services/eks";
import clouds, { EXPORT_ACTION } from "./routes/clouds";
import { activityRecorder, createActivityRoutes, mcpChangeRecorder } from "./routes/activity";
import { activityLog } from "./service/activityLog";
import { createHealthRoutes } from "./routes/health";
import { NotFoundError, toHttpError } from "./cloud-spi/errors";
import type { CloudProvider } from "./cloud-spi/types";
import { resolveScopedCloud } from "./service/defaultCloud";
import { handleMcpRequest, MCP_PATH, MCP_REQUEST_TIMEOUT_SECONDS, mcpEnabledFromEnv, mcpOriginAllowed } from "./mcp/http";
import type { McpServerOptions } from "./mcp/server";

/** The part of Bun's `Server` a route may use to extend its own request's idle timeout. */
export interface RequestTimeoutServer {
  timeout(request: Request, seconds: number): void;
}

export interface ApiBindings {
  server?: RequestTimeoutServer;
}

export function createApiApp(
  cloudRoutes: Hono = clouds,
  scope: CloudProvider | null = resolveScopedCloud(),
  healthRoutes: Hono = createHealthRoutes(undefined, scope),
  mcpOptions: McpServerOptions = {},
) {
  const app = new Hono<{ Bindings: ApiBindings }>();

  // Secrets Manager and KMS routes handle sensitive values with server-side
  // AWS credentials, so an unrestricted `cors()` would let any web page in the
  // browser drive them cross-origin. Restrict CORS to trusted origins for those
  // routes and keep the permissive default elsewhere. In production the frontend
  // is served from the same origin (see serveStatic below), so same-origin requests
  // are unaffected; cross-origin callers must be explicitly allow-listed.
  //
  // The default is the console's own address, in both the forms a browser
  // reaches it by: the name and the loopback address. The dev server serves
  // both, so a console opened by the address is the console the operator
  // asked for.
  //
  // A single CORS middleware handles both cases: stacking two `cors()` calls
  // would either short-circuit the OPTIONS preflight in the wrong handler or let
  // the later one overwrite `Access-Control-Allow-Origin` on real requests.
  const trustedOrigins = (
    process.env.CORS_ALLOWED_ORIGINS ?? "http://localhost:4500,http://127.0.0.1:4500"
  )
    .split(",")
    .map((origin) => origin.trim())
    .filter(Boolean);

  app.use("*", async (c, next) => {
    const origin = c.req.header("origin");
    if (
      // A delete is a write as well, and a browser asks first for one that is
      // not a safe method. The preflight of the path is refused by the rule
      // below, so this is the answer for a client that does not ask.
      (c.req.method === "POST" || c.req.method === "DELETE") &&
      isProtectedKeyRoute(c.req.path) &&
      origin &&
      origin !== browserOrigin(c) &&
      !trustedOrigins.includes(origin)
    ) {
      return c.json({ error: "Forbidden" }, 403);
    }
    await next();
  });

  app.use(
    "*",
    cors({
      origin: (origin, c) =>
        isSensitiveCredentialRoute(c.req.path)
          ? trustedOrigins.includes(origin)
            ? origin
            : null
          : "*",
    }),
  );
  app.use("*", logger());

  // Mounted before every route it observes: one recorder covers the generic
  // SPI routes and the legacy AWS-only routes alike. GET /api/activity below
  // reads what this records.
  app.use("/api/*", activityRecorder(activityLog));

  // EKS, EC2 and Secrets Manager predate /api/clouds and are AWS only, so a console
  // scoped to another cloud does not serve them either.
  if (scope !== null && scope !== "aws") {
    app.use("*", async (c, next) => {
      if (isAwsOnlyRoute(c.req.path)) {
        const { status, body } = toHttpError(new NotFoundError("Unknown cloud"));
        return c.json(body, status);
      }
      await next();
    });
  }

  // Like /api/clouds, these follow the account each request names.
  app.route("/api/eks", scopedAwsRoutes("/api/eks", (clients) => createEksRouter(createEksService(clients.eks))));
  app.route(
    "/api/ec2",
    scopedAwsRoutes("/api/ec2", (clients) => createEc2Router(createEc2Service(clients.ec2, clients.elbv2))),
  );
  app.route(
    "/api/secretsmanager",
    scopedAwsRoutes("/api/secretsmanager", (clients) => createSecretsManagerRouter(clients.secretsManager)),
  );
  app.route("/api/clouds", cloudRoutes);
  // Console Contract v2: what an emulator that starts this console polls.
  app.route("/api/health", healthRoutes);
  // What this console changed, across every cloud it serves (issue #446).
  app.route("/api/activity", createActivityRoutes(activityLog));
  // The same adapters as MCP tools, for AI agents (Streamable HTTP, stateless).
  if (mcpEnabledFromEnv()) {
    // An agent's changes land in the same feed as the console's own.
    const recordMcpChange = mcpChangeRecorder(activityLog, MCP_PATH);
    app.on(["GET", "POST", "DELETE"], MCP_PATH, (c) => {
      if (!mcpOriginAllowed(c.req.raw, trustedOrigins)) return c.json({ error: "Forbidden" }, 403);
      c.env?.server?.timeout(c.req.raw, MCP_REQUEST_TIMEOUT_SECONDS);
      return handleMcpRequest(c.req.raw, { scope, onChange: recordMcpChange, ...mcpOptions });
    });
  }

  // Serve static frontend files when public/ directory is present (production)
  app.use("*", serveStatic({ root: "./public" }));
  app.get("*", serveStatic({ path: "./public/index.html" }));

  return app;
}

/**
 * Bun's fetch handler. Bun passes its server as the second argument; handing it
 * on as `c.env.server` lets a long-running route raise its own idle timeout.
 */
export function createBunFetch(app: ReturnType<typeof createApiApp>) {
  return (request: Request, server?: RequestTimeoutServer) =>
    app.fetch(request, { server });
}

/**
 * The origin the browser reached the console by.
 *
 * <p>A reverse proxy that ends the TLS forwards the request over plain HTTP, so
 * the scheme of the request's own URL is not the scheme the browser used. The
 * proxy says which scheme it was, and the host is the one the request was
 * sent to, so the two together are the origin the browser had.
 *
 * <p>The host is not taken from a forwarded header: a client may name any
 * header it likes, and the host of a request is the one it was sent to. The
 * scheme may be taken from the proxy, because a false scheme only makes the
 * request look cross-origin and is refused, and never the other way round.
 */
function browserOrigin(c: Context): string {
  const url = new URL(c.req.url);
  const forwarded = c.req.header("x-forwarded-proto")?.split(",")[0]?.trim();
  const proto = forwarded || url.protocol.replace(/:$/, "");
  return `${proto}://${url.host}`;
}

function isAwsOnlyRoute(path: string): boolean {
  return /^\/api\/(?:eks|ec2|secretsmanager)(?:\/|$)/.test(path);
}

function isSensitiveCredentialRoute(path: string): boolean {
  return (
    path.startsWith("/api/secretsmanager") ||
    path === MCP_PATH ||
    /^\/api\/clouds\/[^/]+\/services\/kms\/resources\/[^/]+\/(?:encrypt|decrypt|sign|verify|rotate|cancel-deletion)$/.test(path) ||
    // An export hands the key's material to the browser, so it is served the
    // way the KMS crypto routes are. The rule follows the shape of the route
    // and the action the route names, so a service that exports material
    // through it is protected as well and a rename of the action cannot leave
    // the rule behind.
    new RegExp(`^/api/clouds/[^/]+/services/[^/]+/resources/[^/]+/${EXPORT_ACTION}$`).test(path) ||
    isProtectedKeyRoute(path)
  );
}

/**
 * The routes that are closed to another origin.
 *
 * <p>The rule is by path, so a path here is closed to every method on it: the
 * write it names and the read of the same row with it. A hostile page should
 * not drive a key, and it should not learn which keys the account holds.
 */
function isProtectedKeyRoute(path: string): boolean {
  return (
    /^\/api\/clouds\/[^/]+\/services\/kms\/resources\/[^/]+\/(?:rotate|cancel-deletion|recover|purge-deleted)$/.test(path) ||
    /^\/api\/clouds\/[^/]+\/services\/(?:secrets|certificates)\/resources\/[^/]+\/(?:recover|purge-deleted)$/.test(path) ||
    // A policy says who may use the key, the replication says where it lives
    // and the usage says whether the key works at all, so all three are
    // refused when they come from another origin.
    /^\/api\/clouds\/[^/]+\/services\/paymentcryptography\/resources\/[^/]+\/(?:policy|replication|usage)$/.test(path) ||
    // The export hands the key's material out, so a request that comes from
    // another origin is refused as well and not only kept from the page.
    new RegExp(`^/api/clouds/[^/]+/services/[^/]+/resources/[^/]+/${EXPORT_ACTION}$`).test(path) ||
    // The keys the account holds, and the row of one of them: the list says
    // which keys there are, and the delete takes a key away. A hostile page
    // should not learn which keys the account holds, and it should not drive
    // one away.
    /^\/api\/clouds\/[^/]+\/services\/(?:kms|paymentcryptography)\/resources$/.test(path) ||
    // The row of a key and what is written on it: the delete takes the key
    // away, the tags are written on it, and the row itself says what the key
    // is, so all of it is closed from another origin.
    /^\/api\/clouds\/[^/]+\/services\/(?:kms|paymentcryptography)\/resources\/[^/]+(?:\/tags)?$/.test(path)
  );
}
