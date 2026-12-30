# Docs

`guides/` explains how to do something. `design/` records why a part of Gugu is shaped the way it is.

## Guides

- [Community development setup](guides/ONBOARDING.md)
- [Development tools](guides/development-tools.md)
- [Send build notifications to a group](guides/group-webhooks.md) | [把构建通知发到群里](guides/group-webhooks.zh-CN.md)
- [Run Gugu yourself](guides/self-hosting.md) · [自己部署咕咕](guides/self-hosting.zh-CN.md)
- [Optional official services](guides/optional-cloud-services.md)
- [Write an App](guides/writing-a-tab-extension.md) · [App API](guides/apps/) · [Publish an App](https://github.com/GUYI-AI/gugu-apps#publish-a-local-app)
- [Main-process logging](guides/logging.md)
- [Figures in a reply](guides/agent-visuals.md)
- [Agent voice calls through the gateway](guides/agent-voice-call-gateway-handoff.md)
- [Auto mode: the harness's own reviewer](agents/ai-review.md)
- [Android push](android-push.md)
- [Build archive downloads](guides/build-archive-cache.md) · [Linux CI dependencies](guides/ci-linux-tools.md)

## What the app records and sends

- [Product events](guides/product-events.md)
- [Error summaries](guides/error-summary-reporting.md)
- [Renderer diagnostics, kept on this computer](local-renderer-diagnostics.md)
- [Beta typing diagnostics, kept on this computer](guides/beta-typing-diagnostics.md)

## Design

- [Groups, topics, sessions, agents, devices and folders](design/concepts.md)
- [Client state model and sources of truth](design/client-state-model.md)
- [UI visual spec](design/ui-visual-spec.md) · [UI states and motion](design/ui-states-motion-spec.html)
- [Session page Apps architecture](design/session-extensions-architecture.md)
- [Devices abstraction](design/devices-abstraction-design.md)
- [Topic controls use backend authority](design/topic-management-authority.md)
- [Agent runtime read cursor](design/agent-runtime-read-cursor.md)
- [Hiding a conversation row](engineering/conversation-list-shared.md)
- [Queued and waiting messages](product/session-input-delivery.md)

## Security

- [Protected private storage](security/protected-private-storage.md)
- [Service permissions](security/service-permissions.md)
