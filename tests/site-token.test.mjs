import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const DAY = 86_400_000;
/** GitHub 响应头的写法：`2027-12-20 23:59:59 +0800` 或以 UTC 结尾。 */
const stamp = (days, zone = "UTC") => `${new Date(Date.now() + days * DAY).toISOString().slice(0, 19).replace("T", " ")} ${zone}`;

function check(t, { status = 200, expiration, offline = false, token = "site-token" } = {}) {
  const root = mkdtempSync(join(tmpdir(), "market-site-token-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const preload = join(root, "fetch.mjs"), log = join(root, "log.jsonl");
  writeFileSync(log, "");
  writeFileSync(preload, `
    import {appendFileSync} from "node:fs";
    globalThis.fetch = async (url, options = {}) => {
      appendFileSync(${JSON.stringify(log)}, JSON.stringify({url, method: options.method || "GET", auth: options.headers.Authorization}) + "\\n");
      if (${offline}) throw new Error("offline");
      return new Response("{}", {status: ${status}, headers: ${JSON.stringify(expiration ? { "github-authentication-token-expiration": expiration } : {})}});
    };
  `);
  const result = spawnSync(process.execPath, ["scripts/check-site-token.mjs"], { encoding: "utf8",
    env: { ...process.env, NODE_OPTIONS: `--import=${preload}`, SITE_DEPLOY_TOKEN: token } });
  return { ...result, requests: readFileSync(log, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)) };
}

test("a working token passes with one read-only request and never reaches the log", t => {
  const result = check(t, { expiration: stamp(200.5) });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /可用，还有 200 天到期/);
  assert.deepEqual(result.requests, [{ url: "https://api.github.com/repos/NotchAny/notchany-site/actions/workflows/deploy.yml", method: "GET", auth: "Bearer site-token" }]);
  assert.ok(!(result.stdout + result.stderr).includes("site-token"));
  assert.equal(check(t).stdout.trim(), "官网部署令牌可用");
});

test("a rejected, missing or soon-expiring token fails the job", t => {
  for (const status of [401, 403, 404]) {
    const rejected = check(t, { status });
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, new RegExp(`::error::官网部署令牌不可用（GitHub ${status}）`));
  }
  const missing = check(t, { token: " " });
  assert.equal(missing.status, 1);
  assert.deepEqual(missing.requests, []);
  for (const zone of ["UTC", "+0000"]) {
    const expiring = check(t, { expiration: stamp(13.5, zone) });
    assert.equal(expiring.status, 1);
    assert.match(expiring.stderr, /::error::官网部署令牌还有 13 天到期/);
  }
  assert.equal(check(t, { expiration: stamp(14.5) }).status, 0);
});

test("a GitHub outage is reported without blaming the token", t => {
  for (const outage of [check(t, { status: 503 }), check(t, { offline: true })]) {
    assert.equal(outage.status, 0, outage.stderr);
    assert.match(outage.stderr, /::warning::暂时无法确认官网部署令牌/);
  }
});

test("the daily reconciliation checks the token in a job of its own", () => {
  const source = readFileSync(new URL("../.github/workflows/reconcile-market.yml", import.meta.url), "utf8");
  assert.match(source, /\n  schedule:\n/);
  const job = source.slice(source.indexOf("\n  site-token:"));
  assert.match(job, /run: node scripts\/check-site-token\.mjs/);
  assert.match(job, /SITE_DEPLOY_TOKEN: \$\{\{ secrets\.SITE_DEPLOY_TOKEN \}\}/);
  assert.ok(!job.includes("MARKET_INTERNAL_HMAC_SECRET"));
});
