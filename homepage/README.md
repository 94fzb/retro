# Retro 项目主页

主页以静态文件介绍 Runtime，并使用普通链接打开官方 Playground。构建时把 `VITE_PLAYGROUND_URL` 设为已部署的试玩站根地址。默认链接为 `./playground/`，适用于通过同一站点的子路径访问独立试玩服务。

在仓库根目录运行以下命令，将生成的 `homepage/site/` 发布到 Cloudflare Pages。构建需要 Node.js 22.12 或更新版本及 npm。

```sh
npm ci
VITE_PLAYGROUND_URL=https://retro-play.hibegin.com/ npm run build:homepage
```

自行部署试玩服务请参阅 [Playground](../playground/README.md)。

## GitHub Actions 发布

推送到 `main` 或在 `94fzb/retro` 的 Actions 中手动运行 `Build Retro homepage` 时，工作流会生成 `retro-homepage` 静态站点产物，并默认发布到 Retro 的 Cloudflare Pages 项目。手动触发时取消勾选 `Publish the built site to Cloudflare Pages` 可仅构建静态产物。

| Retro 仓库设置 | 用途 |
| --- | --- |
| Actions variable `VITE_PLAYGROUND_URL` | 正式 Playground 地址 `https://retro-play.hibegin.com/` |
| Actions variable `CLOUDFLARE_PAGES_PROJECT_NAME` | Retro 官网对应的 Pages 项目名 |
| Actions secret `CF_ACCESS_TOKEN` | 该账户具有 Cloudflare Pages 编辑权限的令牌 |

首页发布脚本默认使用 Retro 的 Cloudflare Account ID。

将 Pages 的生产分支设为 `main`，在 Actions 中选择 `main` 发布正式站点。其他分支按 Pages 项目的规则生成预览。本地发布时，构建后设置 `CLOUDFLARE_PAGES_PROJECT_NAME` 和 `CLOUDFLARE_API_TOKEN`，再运行 `bash homepage/deploy.sh`。

## 线上同步验收

1. 在 `Build Retro homepage` 中找到本次提交对应的 `main` 运行，确认 `Publish to Cloudflare Pages` 步骤显示 `success`。只构建静态包的运行会显示 `skipped`。 [首页工作流](https://github.com/94fzb/retro/actions/workflows/homepage.yml)
2. 请求对外首页，确认返回 `HTTP 200`。下载同一次运行的 `retro-homepage` 产物，核对线上 `index.html` 引用的 JS 和 CSS 文件名与产物一致。若要确认线上文件来自这次构建，把这些 URL 下载下来与产物比对 SHA-256。 [Retro 对外首页](https://retro.hibegin.com/)
3. 从线上首页点击「在线试玩」，确认跳到 AWS 对外域名并显示「在线试玩」。 [对外试玩入口](https://retro-play.hibegin.com/)
