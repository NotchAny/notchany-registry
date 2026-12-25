import test from "node:test";
import assert from "node:assert/strict";
import { mergedPullRequestForCommit, supersededPublicationPulls } from "../scripts/github-pr.mjs";
import { REGISTRY_REPOSITORY } from "../scripts/registry-repo.mjs";

const merged = { number: 131, merged_at: "2026-12-25T11:47:53Z", base: { ref: "main" } };

function lookup(responses, delays = [10, 20, 30]) {
  const paths = [], waits = [];
  const run = mergedPullRequestForCommit("abc", {
    load: async path => { paths.push(path); return responses[Math.min(paths.length, responses.length) - 1]; },
    wait: async ms => { waits.push(ms); },
    delays,
  });
  return { run, paths, waits };
}

test("a merge commit GitHub has not associated yet is looked up again instead of failing the publication", async () => {
  const late = lookup([[], [], [merged]]);
  assert.equal(await late.run, merged);
  assert.deepEqual(late.paths, Array(3).fill("/commits/abc/pulls"));
  assert.deepEqual(late.waits, [10, 20]);

  const immediate = lookup([[merged]]);
  assert.equal(await immediate.run, merged);
  assert.deepEqual(immediate.waits, []);
});

test("the lookup gives up after its last delay and ignores pulls that did not merge into main", async () => {
  const unrelated = [{ ...merged, merged_at: null }, { ...merged, base: { ref: "release" } }];
  const never = lookup([unrelated]);
  assert.equal(await never.run, null);
  assert.deepEqual(never.waits, [10, 20, 30]);
  assert.equal(never.paths.length, 4);
});

test("a commit that belongs to several merged pulls is refused without retrying", async () => {
  const ambiguous = lookup([[merged, { ...merged, number: 132 }]]);
  assert.equal(await ambiguous.run, null);
  assert.deepEqual(ambiguous.waits, []);
});

test("only other generated publication pulls of this repository are superseded", () => {
  const pull = (number, ref, full_name = REGISTRY_REPOSITORY) => ({ number, head: { ref, repo: full_name && { full_name } } });
  const pulls = [pull(7, "codex/publish-new"), pull(5, "codex/publish-old"), pull(4, "add-theme-x"),
    pull(3, "codex/publish-fork", "alice/notchany-registry"), pull(2, "codex/publish-gone", null)];
  assert.deepEqual(supersededPublicationPulls(pulls, 7).map(pr => pr.number), [5]);
});
