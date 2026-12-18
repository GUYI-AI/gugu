# 设备与设备管理面板

## 意图

[核心概念](concepts.md)定义了设备、群和工作目录的关系。设备管理面板让用户识别本机和远端设备、给设备改名、移除设备，并在创建 agent 时选择运行位置。

## 当前实现与目标的差异

- **按设备路由**：创建 agent 时指定[目标设备](../../packages/core/src/cloud/ownedAgent.ts)。设备命令由目标设备[认领并处理](../../packages/core/src/cloud/deviceCommands.ts)。例如从 Mac 发起、在 Linux 运行时，Linux 端需要运行咕咕。
- **手机也是设备**：[手机设备运行时](../../apps/desktop/src/mobile/phone-device/phoneDeviceRuntime.ts)登记设备行、上报心跳、订阅这台手机的 RPC 频道。动作由手机执行，收发规则与桌面共用。
- [设备服务](../../packages/core/src/cloud/devices.ts)已提供列举、改名与移除。[聊天服务](../../apps/desktop/src/lib/chat.ts)读取本机快照并标记当前设备。
- [设备状态](../../apps/desktop/src/store/devices.tsx)按变更刷新列表，将机器和手机分开提供给界面。设备已登记只说明有这个设备，执行能力仍须按上报内容判定。下文选择器与管理面板的规则是设计目标。

## 领域模型：Device
| 字段 | 说明 |
|---|---|
| `device_id` | 不可变自然键(machine-id 派生) |
| `label` | **用户可编辑友好名**;默认=平台基名+序号(`Mac 1`/`Linux 1`),复用 #1183 「基名+不撞号序号」命名器 |
| `hostname` | 自动、技术细节、UI 小字副标 |
| `platform` | 设备的操作系统。桌面和服务器有 macOS、Linux、Windows 等，Android 手机也登记为设备，平台值为 `android` |
| `is_online` | 派生、实时(复用 presence) |
| `capabilities` | 包含 `terminals`、`runtimes`、`host_runtime_capability` 等。手机动作端在这里标记 `host_kind: phone` 并列出 `actions`，见 [phoneDeviceRow.ts](../../apps/desktop/src/mobile/phone-device/phoneDeviceRow.ts) |
| 派生 `isCurrent` | `=== ` local device_id → 「本机」badge |
| 派生 `daysOffline` | 离线设备显示「N 天未上线」,帮认僵尸 |

## 决策（grilling 结论）
1. **命名**：`label` 可改,默认平台基名+序号,可编辑。本机打「本机」badge;hostname 降为小字。
2. **面板位置**：**设置内一个「设备」pane**(与现有设置面板并列),不单开顶级导航。
3. **「增」**：**启动 gugu 即自动注册**,无手动创建表单(面板只做查/改/删 + 一句引导)。
4. **「删」语义(分期)**：
   - Phase 1 = **a 拦 + c 显式级联**：无绑定 agent 直接删；有绑定 agent 则**默认拦住**、列出、要删须**显式勾选「连同 agent 一起删」+二次确认**。全程无静默、无 orphan 中间态。
   - **本机不可删**(在线且会重注册,删无意义 → 按钮禁用+标「本机正在运行」)。
   - 僵尸设备(重装→machine-id 变→旧行永离线)**纯手动删**,靠「N 天未上线」认;不自动清(防误杀关机几天的正经设备)。
5. **选设备(selector)**：**仅在线可选**;离线可见但置灰不可选;排序 **本机 → 其他在线 → 离线**,默认选本机(在线时)。**不排队等上线**。
6. **能力门控**：按设备上报的能力选择可执行的操作。手机作为动作设备时，能执行哪些动作看 `capabilities.actions`。能否托管某种 agent 另看运行时能力。缺少所需能力时明确报错。
7. **抽象形态**：**前端更重的 store**(与 `store/chat` 同构),而非轻 hook(presence 一变即 stale)也非纯后端。

## 目标结构与分期

- 设备面板与创建 agent 的选择器只订阅 [devices.tsx](../../apps/desktop/src/store/devices.tsx) 中的设备状态。它负责列表、实时在线状态、本机标记、排序和刷新，提供改名与移除操作。两处共用设备行，显示平台、名称、本机标记、在线状态和离线天数。
- 设备服务通过 `listDevices`、`renameDevice` 和 `removeDevice` 处理列表、改名、移除和级联选项。后端通过 `identity` 和行级安全策略限定只有所有者可以管理自己的设备。

以下记录设计顺序，当前实现见上文。

- **Phase 1**（本 issue）：store + `renameDevice`/`removeDevice` RPC(a+c 语义)+ 设置「设备」pane(查/改名/删,本机不可删,僵尸天数提示)+ create-agent selector 改用 store(排序/门控/仅在线可选)。
- **Phase 2**：**rebind**(把已有 agent 迁到另一台设备)→ 引入 orphan→救活;a 的「拦」处多一个「迁走」选项。
- **前提线**：#1726（Linux 跑 gugu）——已验证跨设备可用,不阻塞本设计。

## 暂缓/存疑
- **引擎级门控**(选 codex 只让 `runtimes` 含 codex 的设备可选):先不做(桌面都能装引擎,过度门控挡路),留待 `runtimes` 采集可靠后细化。
- `daysOffline` 无硬「僵尸」阈值,只显示天数由用户判断。
