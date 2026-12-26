# 把构建通知发到咕咕群

[English](group-webhooks.md) | 简体中文

Webhook 是一个用来接收消息的网址。先从终端发一条测试消息，再让 GitHub Actions 把每次手动运行的编号发到同一个群里。

## 1. 创建群通知地址

1. 打开一个你担任群主或管理员的测试群。
2. 点击群名，进入 **详情 → 群管理 → 外部通知 → Webhook**，点 **添加 Webhook**。
3. 名称填 **Build notices**，在 **接收成员（可选）** 里选自己，点 **创建**，再点 **复制地址**。

拿到地址的人可以往群里发消息。把它保存在密钥管理器里，别放进代码、截图或日志。

## 2. 从终端发送测试消息

在 Bash 中运行下面的命令。第一行等待你粘贴通知地址，输入时不会显示。按回车发送。

```bash
read -r -s -p 'Webhook URL: ' GUGU_WEBHOOK
printf '\n'
printf 'url = "%s"\n' "$GUGU_WEBHOOK" |
  curl -q --config - --silent --max-time 20 --proto '=https' \
    -H 'Content-Type: application/json' \
    --data '{"text":"Build 1042 passed. The quote workbook is ready for review."}' \
    --output /dev/null --write-out 'HTTP %{http_code}\n'
unset GUGU_WEBHOOK
```

看到 `HTTP 200` 后，回群找到带 **Webhook** 标记的 **Build notices**。正文来自请求中的 `text`，最长 4,000 个字符。遇到超时，先回群确认消息是否到达，以免重复发送。

![测试群收到 Build notices 发来的构建消息](../assets/group-webhook.png)

## 3. 接入 GitHub Actions

在测试仓库进入 **Settings → Secrets and variables → Actions → New repository secret**。名称填 `GUGU_WEBHOOK`，值粘贴群通知地址，点 **Add secret**。

在默认分支新建 `.github/workflows/notice.yml`，粘贴并提交以下内容。

```yaml
name: Send a build notice to Gugu
on:
  workflow_dispatch:

permissions: {}

jobs:
  notify:
    runs-on: ubuntu-latest
    timeout-minutes: 2
    steps:
      - name: Notify the test group
        shell: bash
        env:
          GUGU_WEBHOOK: ${{ secrets.GUGU_WEBHOOK }}
        run: |
          set -euo pipefail
          test -n "$GUGU_WEBHOOK"
          [[ "$GUGU_WEBHOOK" =~ ^https://[a-zA-Z0-9.-]+(:[0-9]+)?/functions/v1/group-webhook/[a-zA-Z0-9_-]+$ ]]
          body=$(printf '{"text":"Actions run %s reached the Gugu test group."}' "$GITHUB_RUN_ID")
          status=$(printf 'url = "%s"\n' "$GUGU_WEBHOOK" |
            curl -q --config - --silent --max-time 20 --proto '=https' \
              -H 'Content-Type: application/json' --data "$body" \
              --output /dev/null --write-out '%{http_code}')
          printf 'Run %s returned HTTP %s\n' "$GITHUB_RUN_ID" "$status"
          [[ "$status" == 2?? ]]
```

1. 进入 **Actions → Send a build notice to Gugu → Run workflow**。选择默认分支，点 **Run workflow**。
2. 打开这次运行，展开 **notify → Notify the test group**，在日志里找到运行编号，回群查看 **Build notices** 的消息。

日志和群消息里的编号一致就成功了。

## 清理测试配置

在仓库的 Actions 密钥列表删除 `GUGU_WEBHOOK`，再回到群的 **Webhook** 列表，打开 **Build notices**，点 **删除 Webhook**。

[GitHub 密钥设置](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) | [手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
