# 写一个 App

> 界面上叫 App;仓库与代码里仍叫 extension。

怎么写、有哪些接口,只有一份原文,咕咕里的 agent 用 `guide_read` 读,从 `apps` 那篇开始。这里不另写一份,写了就会漂。

- **教程**:`apps/desktop/src/session/shared/extensions/authoring-guide.ts`。
- **接口参考**:[`apps/`](apps/) 下每个主题一篇,构建时装进客户端,和接口同一个版本。
- `tests/unit/desktop/mcp/guguGuide6614.test.ts` 把两处合起来核对代码:每个动词、每个能力词、每个 `app_*` 工具。
- 清单能写什么、上限多少:`apps/desktop/src/session/shared/extensions/manifest.ts` 的 zod schema。
- 动词各要哪个能力、要不要手势:`apps/desktop/src/session/shared/extensions/bridge-protocol.ts` 的 `BRIDGE_VERBS`。
- 能跑的样例:`examples/extensions/`(写法示例,不随包发)。

结构与防线见 [架构](../design/session-extensions-architecture.md);上架见 [发布到市场](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)。
