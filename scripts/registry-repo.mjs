// 市场 registry 的唯一仓库坐标；commercial-server 审核策略与 App 端各自持有同值常量，迁移时须三处同改。
export const REGISTRY_REPOSITORY = "NotchAny/notchany-registry";
export const REGISTRY_URL = `https://github.com/${REGISTRY_REPOSITORY}`;
/** 官网所在的私有仓库：发布后用 SITE_DEPLOY_TOKEN 触发它的 deploy.yml。 */
export const SITE_REPOSITORY = "NotchAny/notchany-site";
