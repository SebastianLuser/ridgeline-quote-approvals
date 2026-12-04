import http from "node:http";
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InvalidError,
  NotFoundError,
  NotImplementedError,
  PayloadTooLargeError,
  UnauthorizedError,
} from "../app/errors.ts";
import { type ProcessDeps, processDraft } from "../app/process-draft.ts";
import {
  authenticate,
  decide,
  getAudit,
  getQuote,
  listQuotes,
  markSent,
  type ReviewDeps,
  requireSpecialist,
} from "../app/review.ts";
import type { Approver } from "../domain/approvers.ts";
import { toRoutingResult } from "../domain/quote.ts";
import { hoursBetween } from "../domain/time.ts";

export type Health = { database: boolean; exported_at: Date | null; stock_api: boolean };

export type ServerDeps = {
  process: ProcessDeps;
  health: () => Promise<Health>;
  log?: (line: string) => void;
};

type Context = {
  params: Record<string, string>;
  query: URLSearchParams;
  body: unknown;
  user: Approver | null;
};
type Result = { status: number; body: unknown };
type Handler = (ctx: Context) => Promise<Result>;
type Route = { method: string; pattern: RegExp; names: string[]; auth: boolean; handler: Handler };

const MAX_BODY_BYTES = 1024 * 1024;

function compile(method: string, path: string, auth: boolean, handler: Handler): Route {
  const names: string[] = [];
  const source = path.replace(/:(\w+)/g, (_, name: string) => {
    names.push(name);
    return "([^/]+)";
  });
  return { method, pattern: new RegExp(`^${source}$`), names, auth, handler };
}

async function readBody(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new PayloadTooLargeError("request body is too large");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch {
    throw new BadRequestError("request body is not valid JSON");
  }
}

function errorResult(error: unknown): { result: Result; unexpected: boolean } {
  const message = error instanceof Error ? error.message : "unexpected error";
  const known = (status: number, code: string, extra: object = {}) => ({
    result: { status, body: { error: code, message, ...extra } },
    unexpected: false,
  });
  if (error instanceof InvalidError) return known(422, "invalid", { details: error.details });
  if (error instanceof BadRequestError) return known(400, "bad_request");
  if (error instanceof PayloadTooLargeError) return known(413, "payload_too_large");
  if (error instanceof UnauthorizedError) return known(401, "unauthorized");
  if (error instanceof ForbiddenError) return known(403, "forbidden");
  if (error instanceof NotFoundError) return known(404, "not_found");
  if (error instanceof ConflictError) return known(409, "conflict");
  if (error instanceof NotImplementedError) return known(501, "not_implemented");
  return {
    result: { status: 500, body: { error: "internal", message: "internal server error" } },
    unexpected: true,
  };
}

export function createServer(deps: ServerDeps): http.Server {
  const review: ReviewDeps = {
    reporting: deps.process.reporting,
    quotes: deps.process.quotes,
    clock: deps.process.clock,
  };
  const log = deps.log ?? ((line: string) => console.log(line));
  const asObject = (body: unknown): Record<string, unknown> =>
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? (body as Record<string, unknown>)
      : {};
  const user = (ctx: Context): Approver => {
    if (!ctx.user) throw new UnauthorizedError("X-User-Id header is required");
    return ctx.user;
  };

  const routes: Route[] = [
    compile("GET", "/health", false, async () => {
      const health = await deps.health();
      const exportedAt = health.exported_at;
      return {
        status: health.database ? 200 : 503,
        body: {
          status: health.database ? "ok" : "degraded",
          database: health.database ? "ok" : "down",
          stock_api: health.stock_api ? "ok" : "unavailable",
          reporting_export: exportedAt
            ? {
                exported_at: exportedAt,
                age_hours: Number(hoursBetween(exportedAt, deps.process.clock()).toFixed(1)),
              }
            : null,
        },
      };
    }),

    compile("POST", "/drafts", true, async (ctx) => {
      requireSpecialist(user(ctx));
      const { record, created } = await processDraft(deps.process, ctx.body);
      return {
        status: created ? 201 : 200,
        body: { ...toRoutingResult(record), quote_status: record.status },
      };
    }),

    compile("GET", "/quotes", true, async (ctx) => ({
      status: 200,
      body: await listQuotes(review, user(ctx), {
        status: ctx.query.get("status") ?? undefined,
        mine: ctx.query.get("mine") === "true",
      }),
    })),

    compile("GET", "/quotes/:id", true, async (ctx) => ({
      status: 200,
      body: await getQuote(review, ctx.params.id ?? ""),
    })),

    compile("GET", "/quotes/:id/audit", true, async (ctx) => ({
      status: 200,
      body: await getAudit(review, ctx.params.id ?? ""),
    })),

    compile("POST", "/quotes/:id/approve", true, async (ctx) => {
      const { comment } = asObject(ctx.body);
      const quote = await decide(
        review,
        user(ctx),
        ctx.params.id ?? "",
        "approved",
        typeof comment === "string" ? comment : null,
      );
      return { status: 200, body: await getQuote(review, quote.draft_id) };
    }),

    compile("POST", "/quotes/:id/reject", true, async (ctx) => {
      const { reason } = asObject(ctx.body);
      const quote = await decide(
        review,
        user(ctx),
        ctx.params.id ?? "",
        "rejected",
        typeof reason === "string" ? reason : null,
      );
      return { status: 200, body: await getQuote(review, quote.draft_id) };
    }),

    compile("POST", "/quotes/:id/mark-sent", true, async (ctx) => {
      const quote = await markSent(review, user(ctx), ctx.params.id ?? "", asObject(ctx.body));
      return { status: 200, body: await getQuote(review, quote.draft_id) };
    }),

    compile("PATCH", "/quotes/:id", true, async () => {
      throw new NotImplementedError(
        "editing is not implemented: an edit would reprice, reroute and void prior approvals",
      );
    }),
  ];

  async function handle(req: http.IncomingMessage): Promise<{ result: Result; userId?: string }> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const route = routes.find((r) => r.method === req.method && r.pattern.test(url.pathname));
    if (!route) {
      const known = routes.some((r) => r.pattern.test(url.pathname));
      return {
        result: {
          status: known ? 405 : 404,
          body: {
            error: known ? "method_not_allowed" : "not_found",
            message: `${req.method} ${url.pathname}`,
          },
        },
      };
    }
    const match = route.pattern.exec(url.pathname);
    let params: Record<string, string>;
    try {
      params = Object.fromEntries(
        route.names.map((name, i) => [name, decodeURIComponent(match?.[i + 1] ?? "")]),
      );
    } catch {
      throw new BadRequestError("the URL contains a malformed percent escape");
    }
    const userId = req.headers["x-user-id"];
    const headerValue = Array.isArray(userId) ? userId[0] : userId;
    const caller = route.auth ? await authenticate(review, headerValue) : null;
    const body = req.method === "GET" ? undefined : await readBody(req);
    const result = await route.handler({ params, query: url.searchParams, body, user: caller });
    return { result, userId: headerValue };
  }

  return http.createServer(async (req, res) => {
    const started = Date.now();
    let outcome: { result: Result; userId?: string };
    let unexpected = false;
    try {
      outcome = await handle(req);
    } catch (error) {
      const mapped = errorResult(error);
      unexpected = mapped.unexpected;
      outcome = { result: mapped.result };
      if (unexpected) log(JSON.stringify({ level: "error", message: (error as Error).stack }));
    }
    const payload = JSON.stringify(outcome.result.body);
    res.writeHead(outcome.result.status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(payload),
    });
    res.end(payload);
    log(
      JSON.stringify({
        level: "info",
        method: req.method,
        path: req.url,
        status: outcome.result.status,
        user: req.headers["x-user-id"] ?? null,
        ms: Date.now() - started,
      }),
    );
  });
}
