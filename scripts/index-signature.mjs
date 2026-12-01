// 市场索引的 Ed25519 签名。CI 对 index/v2/index.json 的字节签名写出 index.json.sig；
// App 内置公钥验签后，索引可以经任意镜像（Cloudflare 自定义域）分发——镜像只搬运字节，
// 被攻破也改不了 sha256 真源。零第三方依赖，Node ≥18。
import { createPrivateKey, createPublicKey, sign, verify } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";

export const SIGNATURE_SUFFIX = ".sig";
export const KEY_ID_PATTERN = /^market-index-[a-z0-9][a-z0-9-]{0,62}$/;

function loadPrivateKey(pem) {
  if (!pem) throw new Error("MARKET_INDEX_SIGNING_KEY is required");
  let key;
  try { key = createPrivateKey(pem); } catch { throw new Error("MARKET_INDEX_SIGNING_KEY is not a PEM private key"); }
  if (key.asymmetricKeyType !== "ed25519") throw new Error("MARKET_INDEX_SIGNING_KEY must be an Ed25519 key");
  return key;
}

function checkKeyID(keyID) {
  if (typeof keyID !== "string" || !KEY_ID_PATTERN.test(keyID)) throw new Error("Invalid MARKET_INDEX_SIGNING_KEY_ID");
  return keyID;
}

/** 对索引字节签名，返回 .sig 文件内容（JSON 文本）。 */
export function signIndex(bytes, { privateKeyPEM, keyID }) {
  const key = loadPrivateKey(privateKeyPEM);
  const document = { version: 1, algorithm: "Ed25519", kid: checkKeyID(keyID), signature: sign(null, bytes, key).toString("base64") };
  return JSON.stringify(document, null, 2) + "\n";
}

/** 用 kid → raw 32 字节公钥（Buffer）表验签；任何形状或签名问题都抛错。 */
export function verifyIndexSignature(bytes, signatureText, trustedKeys) {
  let document;
  try { document = JSON.parse(signatureText); } catch { throw new Error("Index signature is not JSON"); }
  if (document?.version !== 1 || document.algorithm !== "Ed25519") throw new Error("Unsupported index signature");
  const raw = trustedKeys[checkKeyID(document.kid)];
  if (!raw) throw new Error(`Untrusted index signing key ${document.kid}`);
  if (typeof document.signature !== "string" || !/^[A-Za-z0-9+/]+={0,2}$/.test(document.signature)) throw new Error("Malformed index signature");
  const publicKey = createPublicKey({ key: Buffer.concat([Buffer.from("302a300506032b6570032100", "hex"), raw]), format: "der", type: "spki" });
  if (!verify(null, bytes, publicKey, Buffer.from(document.signature, "base64"))) throw new Error("Index signature mismatch");
  return document.kid;
}

/** 从 PEM 私钥导出 raw 32 字节公钥，供 CI 自校验与密钥登记。 */
export function publicKeyFromPrivate(pem) {
  const spki = createPublicKey(loadPrivateKey(pem)).export({ type: "spki", format: "der" });
  return spki.subarray(spki.length - 32);
}

/**
 * build-index 末尾调用：有私钥就签名；MARKET_INDEX_SIGNING_REQUIRED=1 而无私钥则失败；
 * 本地无钥构建删除残留的旧签名，避免与新索引不匹配的 .sig 被误提交。
 */
export function writeIndexSignature(indexPath, env = process.env) {
  const signaturePath = indexPath + SIGNATURE_SUFFIX;
  if (!env.MARKET_INDEX_SIGNING_KEY) {
    if (env.MARKET_INDEX_SIGNING_REQUIRED === "1") throw new Error("MARKET_INDEX_SIGNING_KEY is required for publication");
    rmSync(signaturePath, { force: true });
    return false;
  }
  writeFileSync(signaturePath, signIndex(readFileSync(indexPath), { privateKeyPEM: env.MARKET_INDEX_SIGNING_KEY, keyID: env.MARKET_INDEX_SIGNING_KEY_ID }));
  return true;
}

/** 发布校验：.sig 必须存在，且由 CI 持有的这把私钥、这个 kid 签出。 */
export function verifyIndexSignatureFile(indexPath, env = process.env) {
  const keyID = checkKeyID(env.MARKET_INDEX_SIGNING_KEY_ID);
  let signatureText;
  try { signatureText = readFileSync(indexPath + SIGNATURE_SUFFIX, "utf8"); } catch { throw new Error("Missing index signature"); }
  const kid = verifyIndexSignature(readFileSync(indexPath), signatureText, { [keyID]: publicKeyFromPrivate(env.MARKET_INDEX_SIGNING_KEY) });
  if (kid !== keyID) throw new Error("Index signature key mismatch");
}
