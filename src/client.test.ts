import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DEFAULT_FEED_TIMEOUT_MS, JoboClient, assertValidApiKeyFormat, isValidApiKeyFormat } from "./client";
import {
  FeedCursorRestartRequiredError,
  InsufficientCreditsError,
  JoboApiError,
  JoboError,
  JoboTransportError,
  RateLimitError,
} from "./errors";
import type { Transport, TransportRequest, TransportResponse } from "./transport";
import { VERSION } from "./version";

const VALID_KEY = `jbe_live_${"a".repeat(21)}_${"b".repeat(43)}`;

interface Canned {
  status: number;
  headers?: Record<string, string>;
  body?: unknown;
}

/** Replays a queued list of responses and records every request made. */
function stubTransport(responses: Canned[]): Transport & { requests: TransportRequest[] } {
  const queue = [...responses];
  const requests: TransportRequest[] = [];

  return {
    requests,
    async request(req: TransportRequest): Promise<TransportResponse> {
      requests.push(req);
      const next = queue.shift();
      if (!next) throw new Error("stubTransport ran out of responses");
      return {
        status: next.status,
        headers: next.headers ?? {},
        body: next.body === undefined ? "" : JSON.stringify(next.body),
      };
    },
  };
}

function makeClient(transport: Transport, overrides: Record<string, unknown> = {}) {
  return new JoboClient({
    apiKey: VALID_KEY,
    transport,
    // No real sleeping in tests; jitter pinned for determinism.
    retry: { sleep: async () => {}, random: () => 0.5 },
    ...overrides,
  });
}

describe("API key format validation", () => {
  it("accepts a well-formed live key", () => {
    expect(isValidApiKeyFormat(VALID_KEY)).toBe(true);
  });

  it("accepts a test key", () => {
    expect(isValidApiKeyFormat(`jbe_test_${"a".repeat(21)}_${"b".repeat(43)}`)).toBe(true);
  });

  it.each([
    ["wrong prefix", `sk_live_${"a".repeat(21)}_${"b".repeat(43)}`],
    ["short secret", `jbe_live_${"a".repeat(21)}_${"b".repeat(10)}`],
    ["empty", ""],
  ])("rejects %s", (_label, key) => {
    expect(isValidApiKeyFormat(key)).toBe(false);
  });

  it("throws with a link to the key page", () => {
    expect(() => assertValidApiKeyFormat("nope")).toThrow(/enterprise\.jobo\.world\/api-keys/);
  });
});

describe("error mapping and retry policy", () => {
  it("does not retry 402 — a retry costs the same and fails the same", async () => {
    const transport = stubTransport([
      {
        status: 402,
        body: {
          error: "Insufficient credits",
          detail: "This request needs 300 credits ($0.30). Your wallet balance is 120 credits ($0.12). Top up your wallet to continue.",
        },
      },
    ]);
    const client = makeClient(transport);

    await expect(client.searchJobs({ q: "rust" })).rejects.toBeInstanceOf(InsufficientCreditsError);
    expect(transport.requests).toHaveLength(1);
  });

  it("does not retry a void feed cursor", async () => {
    const transport = stubTransport([
      {
        status: 409,
        body: { code: "feed_cursor_restart_required", detail: "Cursor expired.", replacement_request: { batch_size: 500 } },
      },
    ]);
    const client = makeClient(transport);

    const error = await client.feed({ cursor: "stale" }).catch((e) => e);
    expect(error).toBeInstanceOf(FeedCursorRestartRequiredError);
    expect((error as FeedCursorRestartRequiredError).replacementRequest).toEqual({ batch_size: 500 });
    expect(transport.requests).toHaveLength(1);
  });

  it("retries a 429 and honours Retry-After", async () => {
    const delays: number[] = [];
    const transport = stubTransport([
      { status: 429, headers: { "retry-after": "7" }, body: { error: "Rate limit exceeded" } },
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport, {
      retry: { sleep: async (ms: number) => void delays.push(ms), random: () => 0.5 },
    });

    const result = await client.searchJobs({ q: "rust" });
    expect(result.data.total).toBe(0);
    expect(transport.requests).toHaveLength(2);
    expect(delays).toEqual([7000]);
  });

  it("lets a poller opt out of retrying 429, while still retrying 5xx", async () => {
    const transport = stubTransport([
      { status: 429, headers: { "retry-after": "7" }, body: { error: "Rate limit exceeded" } },
    ]);
    const client = makeClient(transport, {
      retry: { sleep: async () => {}, random: () => 0.5, retryRateLimit: false },
    });

    // Three requests to learn what the first already said, on a schedule that
    // will ask again anyway — the poll's watermark is untouched either way.
    await expect(client.searchJobs({ q: "rust" })).rejects.toBeInstanceOf(RateLimitError);
    expect(transport.requests).toHaveLength(1);
  });

  it("still retries an unavailable backend when 429 retries are off — the two are unrelated", async () => {
    const transport = stubTransport([
      { status: 503, headers: { "retry-after": "5" }, body: { title: "Search temporarily unavailable" } },
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport, {
      retry: { sleep: async () => {}, random: () => 0.5, retryRateLimit: false },
    });

    await client.searchJobs({ q: "rust" });
    expect(transport.requests).toHaveLength(2);
  });

  it("retries 5xx up to the attempt cap then surfaces the error", async () => {
    const transport = stubTransport([
      { status: 500, body: { detail: "boom" } },
      { status: 500, body: { detail: "boom" } },
      { status: 500, body: { detail: "boom" } },
    ]);
    const client = makeClient(transport);

    // The feed, because replaying it is free: a job already delivered is not billed again.
    await expect(client.feed({ sources: ["greenhouse"] })).rejects.toBeInstanceOf(JoboApiError);
    expect(transport.requests).toHaveLength(3);
  });

  it("waits the Retry-After of a 503, on the header the API sends it in", async () => {
    const delays: number[] = [];
    const transport = stubTransport([
      { status: 503, headers: { "retry-after": "5" }, body: { title: "Feed temporarily unavailable" } },
      { status: 200, body: { jobs: [], next_cursor: null, has_more: false } },
    ]);
    const client = makeClient(transport, {
      retry: { sleep: async (ms: number) => void delays.push(ms), random: () => 0.5 },
    });

    await client.feed({ sources: ["greenhouse"] });

    // Not the sub-second backoff: the breaker behind the 503 is still open then.
    expect(delays).toEqual([5000]);
    expect(transport.requests).toHaveLength(2);
  });

  it("does not retry the 503 the API sends without Retry-After: the search ran out of time", async () => {
    const tookTooLong = {
      status: 503,
      body: { status: 503, title: "Search took too long", detail: "Retrying the same request will not help." },
    };

    for (const call of ["search", "feed"] as const) {
      const transport = stubTransport([tookTooLong]);
      const client = makeClient(transport);

      const attempt = call === "search" ? client.searchJobs({ q: "rust" }) : client.feed({ sources: ["greenhouse"] });
      const error = await attempt.catch((e) => e);

      expect(error).toBeInstanceOf(JoboApiError);
      expect((error as JoboApiError).retryAfterSeconds).toBeNull();
      expect(transport.requests).toHaveLength(1);
    }
  });

  it("retries a proxy's 503, which has no JSON body, on a request that is safe to replay", async () => {
    const transport: Transport & { requests: TransportRequest[] } = {
      requests: [],
      async request(req) {
        this.requests.push(req);
        return this.requests.length === 1
          ? { status: 503, headers: {}, body: "<html>503 Service Temporarily Unavailable</html>" }
          : { status: 200, headers: {}, body: JSON.stringify({ jobs: [], next_cursor: null, has_more: false }) };
      },
    };
    const client = makeClient(transport);

    await client.feed({ sources: ["greenhouse"] });
    expect(transport.requests).toHaveLength(2);
  });

  it("does not replay a billed search whose response was lost", async () => {
    // A 500 can be raised after the charge, while the body is being built.
    const failed = stubTransport([{ status: 500, body: { detail: "boom" } }]);
    await expect(makeClient(failed).searchJobsAdvanced({ queries: ["rust"] })).rejects.toBeInstanceOf(JoboApiError);
    expect(failed.requests).toHaveLength(1);

    // So can a timeout: the API may have answered after the host gave up.
    let calls = 0;
    const timedOut: Transport = {
      async request() {
        calls++;
        throw new Error("timeout of 30000ms exceeded");
      },
    };
    await expect(makeClient(timedOut).searchJobs({ q: "rust" })).rejects.toBeInstanceOf(JoboTransportError);
    expect(calls).toBe(1);
  });

  it("wraps what a transport throws, and replays it where replaying is free", async () => {
    let calls = 0;
    const flaky: Transport = {
      async request() {
        calls++;
        if (calls < 3) throw new Error("socket hang up");
        return { status: 200, headers: {}, body: JSON.stringify({ jobs: [], next_cursor: null, has_more: false }) };
      },
    };

    const result = await makeClient(flaky).feed({ sources: ["greenhouse"] });

    expect(result.data.has_more).toBe(false);
    expect(calls).toBe(3);
  });

  it("does not retry a 400", async () => {
    const transport = stubTransport([{ status: 400, body: { detail: "bad page_size" } }]);
    const client = makeClient(transport);

    await expect(client.searchJobs({ page_size: 9999 })).rejects.toBeInstanceOf(JoboApiError);
    expect(transport.requests).toHaveLength(1);
  });

  it("classifies 429 with retry_after_seconds in the body", async () => {
    const transport = stubTransport([
      { status: 429, body: { error: "Rate limit exceeded", retry_after_seconds: 3 } },
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const delays: number[] = [];
    const client = makeClient(transport, {
      retry: { sleep: async (ms: number) => void delays.push(ms), random: () => 0.5 },
    });

    await client.searchJobs({ q: "rust" });
    expect(delays).toEqual([3000]);
  });

  it("surfaces the rate limit error type", async () => {
    const transport = stubTransport([
      { status: 429, headers: { "retry-after": "1" }, body: {} },
      { status: 429, headers: { "retry-after": "1" }, body: {} },
      { status: 429, headers: { "retry-after": "1" }, body: {} },
    ]);
    const client = makeClient(transport);
    await expect(client.searchJobs({ q: "x" })).rejects.toBeInstanceOf(RateLimitError);
  });
});

describe("usage headers", () => {
  it("parses credit and rate-limit headers and fires onUsage", async () => {
    const transport = stubTransport([
      {
        status: 200,
        headers: {
          "x-credits-deducted": "75",
          "x-credits-balance": "4200",
          "x-ratelimit-remaining": "59",
          "x-total-count": "812",
        },
        body: { jobs: [], total: 812, page: 1, page_size: 25, total_pages: 33, facets: {} },
      },
    ]);
    const seen: unknown[] = [];
    const client = makeClient(transport, { onUsage: (u: unknown) => seen.push(u) });

    const result = await client.searchJobs({ q: "rust" });

    expect(result.usage.creditsDeducted).toBe(75);
    expect(result.usage.creditsBalance).toBe(4200);
    expect(result.usage.totalCount).toBe(812);
    expect(client.creditBalance).toBe(4200);
    expect(seen).toHaveLength(1);
  });

  it("does not block allowance-covered or free requests from a stale wallet floor", async () => {
    const transport = stubTransport([
      {
        status: 200,
        headers: { "x-credits-balance": "100" },
        body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} },
      },
      {
        status: 200,
        headers: { "x-quota-remaining": "50" },
        body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} },
      },
    ]);
    const client = makeClient(transport, { creditFloor: 500 });

    await client.searchJobs({ q: "rust" });
    await client.searchJobs({ q: "rust" });
    expect(transport.requests).toHaveLength(2);
  });
});

describe("request shaping", () => {
  const emptyPage = { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} };

  it("names its own version in the default User-Agent", async () => {
    const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    // The constant is hand-written, so this is what stops it going stale.
    expect(VERSION).toBe(manifest.version);

    const transport = stubTransport([{ status: 200, body: emptyPage }]);
    await makeClient(transport).searchJobs({ q: "go" });

    expect(transport.requests[0]!.headers["User-Agent"]).toBe(`jobo-connector-core/${VERSION}`);
  });

  it("gives a feed page the long timeout it needs, and nothing else", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], next_cursor: null, has_more: false } },
      { status: 200, body: emptyPage },
    ]);
    const client = makeClient(transport);

    await client.feed({ sources: ["greenhouse"] });
    await client.searchJobs({ q: "go" });

    // The feed asks clients to wait at least 120 seconds.
    expect(transport.requests[0]!.timeoutMs).toBe(DEFAULT_FEED_TIMEOUT_MS);
    expect(DEFAULT_FEED_TIMEOUT_MS).toBeGreaterThanOrEqual(120_000);
    expect(transport.requests[1]!.timeoutMs).toBe(30_000);
  });

  it("lets a host with a shorter run shorten the feed timeout", async () => {
    const transport = stubTransport([{ status: 200, body: { jobs: [], next_cursor: null, has_more: false } }]);

    await makeClient(transport, { feedTimeoutMs: 25_000 }).feed({ sources: ["greenhouse"] });

    expect(transport.requests[0]!.timeoutMs).toBe(25_000);
  });

  it("pages expired ids with batch_size, the parameter the API reads", async () => {
    const page = { status: 200, body: { job_ids: [], next_cursor: null, has_more: false } };
    const transport = stubTransport([page, page]);
    const client = makeClient(transport);

    await client.getExpiredJobIds({ expired_since: "2026-11-20T00:00:00Z", batch_size: 5000 });
    // `limit` was this method's name for it before 0.6.0, and the API ignored it.
    await client.getExpiredJobIds({ limit: 200 });

    const first = new URL(transport.requests[0]!.url);
    expect(first.pathname).toBe("/api/jobs/expired");
    expect(first.searchParams.get("batch_size")).toBe("5000");
    const second = new URL(transport.requests[1]!.url);
    expect(second.searchParams.get("batch_size")).toBe("200");
    expect(second.searchParams.has("limit")).toBe(false);
  });

  it("refuses an empty id instead of calling the search route it would become", async () => {
    const transport = stubTransport([]);
    const client = makeClient(transport);

    // `/api/jobs/` with nothing after it is the billed job search.
    await expect(client.getJob("  ")).rejects.toBeInstanceOf(JoboError);
    await expect(client.getCompany("")).rejects.toBeInstanceOf(JoboError);
    expect(transport.requests).toHaveLength(0);
  });

  it("reports when the API answered, from the Date header", async () => {
    const transport = stubTransport([
      { status: 200, headers: { date: "Mon, 23 Nov 2026 10:15:30 GMT" }, body: emptyPage },
      { status: 200, body: emptyPage },
    ]);
    const client = makeClient(transport);

    expect((await client.searchJobs({ q: "go" })).serverTime).toBe("2026-11-23T10:15:30.000Z");
    expect((await client.searchJobs({ q: "go" })).serverTime).toBeNull();
  });

  it("sends the key header and comma-joins array params", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport);

    await client.searchJobs({ q: "go", sources: ["greenhouse", "lever_co"], work_model: ["remote"] });

    const req = transport.requests[0]!;
    expect(req.headers["X-Api-Key"]).toBe(VALID_KEY);
    expect(req.url).toContain("sources=greenhouse%2Clever_co");
    expect(req.url).toContain("work_model=remote");
  });

  it("identifies the connector with X-Jobo-Client, independently of the User-Agent", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    // Hosts own their HTTP stack and may rewrite a User-Agent, so attribution
    // rides on a header nothing else claims.
    const client = makeClient(transport, { client: "n8n" });

    await client.searchJobs({ q: "go" });

    expect(transport.requests[0]!.headers["X-Jobo-Client"]).toBe("n8n");
  });

  it("omits X-Jobo-Client entirely when no connector name was given", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport);

    await client.searchJobs({ q: "go" });

    // An empty header would be indistinguishable from an unrecognised client.
    expect(transport.requests[0]!.headers).not.toHaveProperty("X-Jobo-Client");
  });

  it("omits null values but serialises empty arrays as `key=` (API tri-state)", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport);

    await client.searchJobs({ q: "go", sources: [], location: undefined });

    const url = transport.requests[0]!.url;
    // Empty list must reach the API: for include_facets/include_fields the
    // server distinguishes absent (default) from empty (none).
    expect(url).toContain("sources=");
    expect(url).not.toContain("location=");
  });

  it("sends include_facets as a facet-name list, never a boolean", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport);

    await client.searchJobs({ q: "go", include_facets: ["skills", "industries"] });
    await client.searchJobs({ q: "go", include_facets: [] });

    expect(transport.requests[0]!.url).toContain("include_facets=skills%2Cindustries");
    expect(transport.requests[1]!.url).toContain("include_facets=");
    expect(transport.requests[1]!.url).not.toContain("include_facets=true");
  });
});

describe("connector metadata endpoints", () => {
  const emptyOk = { status: 200, body: {} } as const;

  it("filters() hits /api/connectors/filters", async () => {
    const transport = stubTransport([emptyOk]);
    const client = makeClient(transport);

    await client.filters();

    const req = transport.requests[0]!;
    expect(req.method).toBe("GET");
    expect(req.url).toBe("https://connect.jobo.world/api/connectors/filters");
  });

  it("filterOptions() path-encodes the facet and passes q/limit", async () => {
    const transport = stubTransport([emptyOk]);
    const client = makeClient(transport);

    await client.filterOptions("industries", { q: "fin tech", limit: 25 });

    expect(transport.requests[0]!.url).toBe(
      "https://connect.jobo.world/api/connectors/filter-options/industries?q=fin%20tech&limit=25",
    );
  });

  it("suggestCompanies() hits the connector company typeahead", async () => {
    const transport = stubTransport([{ status: 200, body: { suggestions: [] } }]);
    const client = makeClient(transport);

    await client.suggestCompanies("stri pe", 10);

    expect(transport.requests[0]!.method).toBe("GET");
    expect(transport.requests[0]!.url).toBe(
      "https://connect.jobo.world/api/connectors/companies/suggest?q=stri%20pe&limit=10",
    );
  });

  it("occupations() reads the taxonomy", async () => {
    const transport = stubTransport([{ status: 200, body: { version: "1", categories: [] } }]);
    const client = makeClient(transport);

    const { data } = await client.occupations();

    expect(transport.requests[0]!.url).toBe("https://connect.jobo.world/api/occupations");
    expect(data.version).toBe("1");
  });

  it("filterOptions() accepts the occupation facets", async () => {
    const transport = stubTransport([emptyOk]);
    const client = makeClient(transport);

    await client.filterOptions("job_subcategories", { limit: 250 });

    expect(transport.requests[0]!.url).toBe(
      "https://connect.jobo.world/api/connectors/filter-options/job_subcategories?limit=250",
    );
  });

  it("searchJobsAdvanced() POSTs the body as JSON", async () => {
    const transport = stubTransport([
      { status: 200, body: { jobs: [], total: 0, page: 1, page_size: 25, total_pages: 0, facets: {} } },
    ]);
    const client = makeClient(transport);

    await client.searchJobsAdvanced({ companies: { include: ["stripe.com"] }, page_size: 5 });

    const req = transport.requests[0]!;
    expect(req.method).toBe("POST");
    expect(req.url).toBe("https://connect.jobo.world/api/jobs/search");
    expect(req.headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(req.body!)).toEqual({ companies: { include: ["stripe.com"] }, page_size: 5 });
  });

  it("suggestLocations() encodes the query and default limit", async () => {
    const transport = stubTransport([emptyOk]);
    const client = makeClient(transport);

    await client.suggestLocations("berl");

    expect(transport.requests[0]!.url).toBe(
      "https://connect.jobo.world/api/connectors/locations/suggest?q=berl&limit=5",
    );
  });

  it("createWebhook() posts the registration and replays it after an outage", async () => {
    const transport = stubTransport([
      { status: 503, headers: { "retry-after": "1" } },
      { status: 201, body: { id: "w1", signing_secret: "whsec_x" } },
    ]);

    const { data } = await makeClient(transport).createWebhook({
      url: "https://n8n.example.com/webhook/1",
      filters: { queries: ["nurse"] },
      max_jobs_per_day: 100,
    });

    expect(data.signing_secret).toBe("whsec_x");
    expect(transport.requests).toHaveLength(2);
    expect(transport.requests[1]!.url).toBe("https://connect.jobo.world/api/webhooks");
    expect(JSON.parse(transport.requests[1]!.body!)).toEqual({
      url: "https://n8n.example.com/webhook/1",
      filters: { queries: ["nurse"] },
      max_jobs_per_day: 100,
    });
  });

  it("deleteWebhook() treats a webhook that is already gone as deleted, and reports anything else", async () => {
    const transport = stubTransport([{ status: 204 }, { status: 404 }, { status: 401 }]);
    const client = makeClient(transport);

    await client.deleteWebhook("w/1");
    await client.deleteWebhook("w1");
    await expect(client.deleteWebhook("w1")).rejects.toMatchObject({ status: 401 });

    expect(transport.requests[0]).toMatchObject({ method: "DELETE", url: "https://connect.jobo.world/api/webhooks/w%2F1" });
  });
});
