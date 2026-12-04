# Retro Software 项目主页

主页以静态文件介绍 Runtime，并使用普通链接打开官方 Playground。构建时把 `VITE_PLAYGROUND_URL` 设为已部署的试玩站根地址。默认链接为 `./playground/`，适用于通过同一站点的子路径访问独立试玩服务。

在仓库根目录运行以下命令，将生成的 `homepage/site/` 发布到静态托管服务。构建需要 Node.js 22.12 或更新版本及 npm。

```sh
cd web
npm ci
VITE_PLAYGROUND_URL=https://play.example.org/ npm run build:homepage
```

自行部署试玩服务请参阅 [Playground](../playground/README.md)。
