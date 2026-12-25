#!/usr/bin/env node
// 官网部署令牌失效时，发布流程只告警，官网改由定时任务刷新，曾因此两个多月没人发现。
// 每天和每次发布后查一次：失效或快到期就让任务失败，提醒管理员更换。只发只读请求，不会触发部署。
import { SITE_REPOSITORY } from "./registry-repo.mjs";

const NOTICE_DAYS = 14;
const HOW_TO_REPLACE = "请重新生成令牌并更新 repository secret SITE_DEPLOY_TOKEN，要求见 README_CN.md";

const token = process.env.SITE_DEPLOY_TOKEN?.trim();
if (!token) fail("未配置官网部署令牌");

let response;
try {
  response = await fetch(`https://api.github.com/repos/${SITE_REPOSITORY}/actions/workflows/deploy.yml`, {
    headers: { Accept: "application/vnd.github+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
    signal: AbortSignal.timeout(30_000),
  });
} catch (error) { skip(error.message); }
if ([401, 403, 404].includes(response.status)) fail(`官网部署令牌不可用（GitHub ${response.status}）`);
if (!response.ok) skip(`GitHub ${response.status}`);

// 不过期的令牌没有这个响应头，天数为 NaN，不触发提醒。
const days = Math.floor((Date.parse(response.headers.get("github-authentication-token-expiration") ?? "") - Date.now()) / 86_400_000);
if (days < NOTICE_DAYS) fail(`官网部署令牌还有 ${Math.max(days, 0)} 天到期`);
console.log(Number.isNaN(days) ? "官网部署令牌可用" : `官网部署令牌可用，还有 ${days} 天到期`);

function fail(reason) { console.error(`::error::${reason}。${HOW_TO_REPLACE}`); process.exit(1); }
// GitHub 一时不可用说明不了令牌有问题，留给下一次检查。
function skip(reason) { console.warn(`::warning::暂时无法确认官网部署令牌（${reason}），下次再查`); process.exit(0); }
