# Retro 项目主页

主页以静态文件介绍 Runtime，并使用普通链接打开官方 Playground。构建时把 `VITE_PLAYGROUND_URL` 设为已部署的试玩站根地址。默认链接为 `./playground/`，适用于通过同一站点的子路径访问独立试玩服务。

在仓库根目录运行以下命令，将生成的 `homepage/site/` 发布到 Cloudflare Pages。构建需要 Node.js 22.12 或更新版本及 npm。

```sh
npm ci
VITE_PLAYGROUND_URL=https://play.example.org/ npm run build:homepage
```

自行部署试玩服务请参阅 [Playground](../playground/README.md)。

## GitHub Actions 发布

在 `94fzb/retro` 的 Actions 中手动运行 `Build Retro homepage`。默认生成可下载的 `retro-homepage` 静态站点。勾选 `Publish the built site to Cloudflare Pages` 后，工作流还会把同一次构建的文件上传至 Retro 的 Pages 项目。

| Retro 仓库设置 | 用途 |
| --- | --- |
| Actions variable `VITE_PLAYGROUND_URL` | 已部署的试玩站根地址，含结尾的 `/` |
| Actions variable `CLOUDFLARE_PAGES_PROJECT_NAME` | Retro 官网对应的 Pages 项目名 |
| Actions variable `CLOUDFLARE_ACCOUNT_ID` | 项目所属的 Cloudflare 账户 |
| Actions secret `CF_ACCESS_TOKEN` | 该账户具有 Cloudflare Pages 编辑权限的令牌 |

将 Pages 的生产分支设为 `main`，在 Actions 中选择 `main` 发布正式站点。其他分支按 Pages 项目的规则生成预览。本地发布时，构建后设置 `CLOUDFLARE_ACCOUNT_ID`、`CLOUDFLARE_PAGES_PROJECT_NAME` 和 `CLOUDFLARE_API_TOKEN`，再运行 `bash homepage/deploy.sh`。
