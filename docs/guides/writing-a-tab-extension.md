# 写一个 App

> 界面上叫 App;仓库与代码里仍叫 extension。

怎么写、有哪些接口,只有一份原文,咕咕里的 agent 用 `guide_read` 读,从 `apps` 那篇开始。这里不另写一份,写了就会漂。

- **原文**:[`apps/`](apps/index.md),一件事一页,文件路径就是页名(`apps/ui/menus.md` 是 `apps/ui/menus`)。构建时装进客户端,和接口同一个版本。
- **接口表**(`<!-- table: … -->` 之间)从代码生成,❌ 手改:字写在代码里(`app-runtime/gugu-api.ts`、`manifest.ts` 的 `.describe()`、`ui/ui-elements.ts`),再跑
  `pnpm vitest run tests/unit/desktop/mcp/appGuidePages.test.ts --project gugu --update`。
- `tests/unit/desktop/mcp/appGuide*.test.ts` 核对代码:每个接口、每个清单字段恰好在一页,每页的例子真跑。新接口没写说明就红。
- `apps/apps-*.md` 只给已发布的旧客户端指路,不装进客户端。
- 清单能写什么、上限多少:`apps/desktop/src/session/shared/extensions/manifest.ts` 的 zod schema。
- 动词各要哪个能力、要不要手势:`apps/desktop/src/session/shared/extensions/bridge-protocol.ts` 的 `BRIDGE_VERBS`。
- 完整的 App 源码:[gugu-apps 的 `sources/`](https://github.com/GUYI-AI/gugu-apps/tree/main/sources)。

结构与防线见 [架构](../design/session-extensions-architecture.md);上架见 [发布到市场](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)。
