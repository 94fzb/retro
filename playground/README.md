# Retro Playground

官方试玩站与私有部署使用同一个可执行 JAR。运行需要 Java 17 或更新版本。

```sh
java -jar retro-software-playground-0.0.1-SNAPSHOT.jar
```

浏览器打开 http://localhost:6068/ 。服务绑定 0.0.0.0。首个参数可指定端口，第二个参数可指定含有 rm303.1、rm303.2、rm303.3 的本地固件预设文件。本机回环地址可以访问这些预设。在线试玩资源通过本服务向 soft.pxmux.com 转发请求。

从源码构建时，在仓库根目录运行 `./mvnw clean package`。可执行 JAR 位于 `playground/target/`。

## AWS Lambda Function URL

从仓库根目录运行 `./mvnw -Plambda clean package`。也可在 GitHub Actions 手动运行 `Build Playground Lambda ZIP`，下载并解开 `playground-lambda` 构建产物。

首次在 Lambda 控制台选择「从头开始创建」，函数名可用 `retro-playground`，选择 Java 17、x86_64 和基本执行角色。在「代码」中上传 `retro-software-playground-0.0.1-SNAPSHOT-lambda.zip`，配置下表参数。为公开试玩站创建 Function URL 时选择 `NONE` 鉴权。后续版本更新同一个函数的代码包。ZIP 内的 `run.sh` 会启动同一份 Playground JAR。

| 设置 | 值 |
| --- | --- |
| 函数 Handler | `run.sh` |
| Lambda Layer | AWS Lambda Web Adapter，在商业区域使用 `arn:aws:lambda:<region>:753240598075:layer:LambdaAdapterLayerX86:24`（v0.9.1） |
| 环境变量 | `AWS_LAMBDA_EXEC_WRAPPER=/opt/bootstrap`、`AWS_LWA_INVOKE_MODE=response_stream` |
| Function URL 调用模式 | `RESPONSE_STREAM` |
| 函数超时 | 可先设为 120 秒，覆盖上游读取与镜像传输 |

浏览器向 Playground 同源请求固件。Playground 从 soft.pxmux.com 分块读取，Web Adapter 将二进制响应流送回浏览器。Lambda 单次流式响应上限为 200 MB，前 6 MB 之后带宽上限为 2 MB/s。网页使用清单中的 SHA-256 校验下载结果。相关配置见 [AWS Java 流式示例](https://github.com/awslabs/aws-lambda-web-adapter/tree/v0.9.1/examples/springboot-response-streaming-zip) 和 [Lambda 响应流配额](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html)。

## 体验与验证

- Java ME 默认试玩《蹦球传说》。游戏 JAR 从同源转发地址下载并校验版本，AI 重绘入口会加载对应素材包。
- MRP 示例支持触屏、按键、WAV 和存档。NES 提供虚拟手柄和即时存档。
- Nokia 5310 可运行 09.42 网络镜像或用户导入的固件。原厂浏览器访问互联网、基带注册和信号强度模拟为暂缓项。
- 在共享卡管理器导入的文件，可从 Java ME 的 E: 盘和 RM-303 的 256 MiB FAT16 卡访问。
