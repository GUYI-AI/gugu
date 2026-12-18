# Send build notifications to a Gugu group

English | [简体中文](group-webhooks.zh-CN.md)

A webhook is a URL that accepts messages for your group. Send a test message from your terminal, then have GitHub Actions post a run ID to the same group each time you start the workflow.

## 1. Create a group webhook

1. Open a test group where you’re an owner or administrator.
2. Click the group name, go to **Details → Group management → External notifications → Webhooks** and choose **Add webhook**.
3. Name it **Build notices**, select yourself under **Recipients (optional)**, click **Create**, then **Copy address**.

Anyone with the address can post to the group. Store it in a secret manager and keep it out of code, screenshots and logs.

## 2. Send a test message from your terminal

Run the following in Bash. Paste the address at the prompt and press Enter. Bash hides your input.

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

After `HTTP 200`, look for **Build notices** with the **Webhook** tag in the group. The message comes from the `text` field, which accepts up to 4,000 characters. If the request times out, check the group before trying again to avoid duplicates.

![A build message from Build notices in the test group](../assets/group-webhook.png)

## 3. Connect GitHub Actions

In your test repository, go to **Settings → Secrets and variables → Actions → New repository secret**. Name it `GUGU_WEBHOOK`, paste the webhook address as the value and click **Add secret**.

Create `.github/workflows/notice.yml` on the default branch and commit the following workflow.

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

1. Open **Actions → Send a build notice to Gugu → Run workflow**, select the default branch and click **Run workflow**.
2. Open the run, expand **notify → Notify the test group** and compare the run ID in the log with the message from **Build notices** in your group.

Matching run IDs in the log and group message confirm delivery.

## Clean up the test

Delete `GUGU_WEBHOOK` from the repository’s Actions secrets. In the group’s **Webhooks** list, open **Build notices** and click **Delete webhook**.

[Using GitHub secrets](https://docs.github.com/en/actions/how-tos/write-workflows/choose-what-workflows-do/use-secrets) | [Running a workflow manually](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
