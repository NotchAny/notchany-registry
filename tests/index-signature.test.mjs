import test from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { publicKeyFromPrivate, signIndex, verifyIndexSignature, verifyIndexSignatureFile, writeIndexSignature } from "../scripts/index-signature.mjs";

const pem = (type = "ed25519", options = {}) => generateKeyPairSync(type, options).privateKey.export({ type: "pkcs8", format: "pem" });

test("签名可用对应公钥验证，字节、kid 或公钥不对即失败", () => {
  const key = pem();
  const bytes = Buffer.from('{"index_schema":2}\n');
  const text = signIndex(bytes, { privateKeyPEM: key, keyID: "market-index-test" });
  assert.deepEqual(Object.keys(JSON.parse(text)), ["version", "algorithm", "kid", "signature"]);
  const trusted = { "market-index-test": publicKeyFromPrivate(key) };
  assert.equal(verifyIndexSignature(bytes, text, trusted), "market-index-test");
  assert.throws(() => verifyIndexSignature(Buffer.from('{"index_schema":2} \n'), text, trusted), /mismatch/);
  assert.throws(() => verifyIndexSignature(bytes, text, { "market-index-other": trusted["market-index-test"] }), /Untrusted/);
  assert.throws(() => verifyIndexSignature(bytes, text, { "market-index-test": publicKeyFromPrivate(pem()) }), /mismatch/);
  assert.throws(() => verifyIndexSignature(bytes, text.replace('"version": 1', '"version": 2'), trusted), /Unsupported/);
  assert.throws(() => verifyIndexSignature(bytes, "{", trusted), /not JSON/);
});

test("kid 必须带 market-index- 前缀，私钥必须是 Ed25519 PEM", () => {
  assert.throws(() => signIndex(Buffer.alloc(0), { privateKeyPEM: pem(), keyID: "license-2026-09" }), /KEY_ID/);
  assert.throws(() => signIndex(Buffer.alloc(0), { privateKeyPEM: pem("rsa", { modulusLength: 2048 }), keyID: "market-index-test" }), /Ed25519/);
  assert.throws(() => signIndex(Buffer.alloc(0), { privateKeyPEM: "not a key", keyID: "market-index-test" }), /PEM/);
  assert.throws(() => signIndex(Buffer.alloc(0), { privateKeyPEM: "", keyID: "market-index-test" }), /required/);
});

test("无私钥时清掉残留签名，要求签名而无钥则失败，有钥则写出且可按文件复核", t => {
  const dir = mkdtempSync(join(tmpdir(), "index-signature-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const indexPath = join(dir, "index.json");
  writeFileSync(indexPath, '{"index_schema":2}\n');
  writeFileSync(indexPath + ".sig", "stale");
  assert.equal(writeIndexSignature(indexPath, {}), false);
  assert.equal(existsSync(indexPath + ".sig"), false);
  assert.throws(() => writeIndexSignature(indexPath, { MARKET_INDEX_SIGNING_REQUIRED: "1" }), /required/);
  const env = { MARKET_INDEX_SIGNING_KEY: pem(), MARKET_INDEX_SIGNING_KEY_ID: "market-index-test" };
  assert.equal(writeIndexSignature(indexPath, env), true);
  verifyIndexSignatureFile(indexPath, env);
  assert.throws(() => verifyIndexSignatureFile(indexPath, { ...env, MARKET_INDEX_SIGNING_KEY_ID: "market-index-next" }), /Untrusted/);
  assert.throws(() => verifyIndexSignatureFile(indexPath, { ...env, MARKET_INDEX_SIGNING_KEY: pem() }), /mismatch/);
  writeFileSync(indexPath, '{"index_schema":2,"packages":[]}\n');
  assert.throws(() => verifyIndexSignatureFile(indexPath, env), /mismatch/);
  rmSync(indexPath + ".sig");
  assert.throws(() => verifyIndexSignatureFile(indexPath, env), /Missing/);
});
