export default {
  "stepProgress": "{{current}} / {{total}}",
  "stepAria": "第 {{current}} 步，共 {{total}} 步",
  "previous": "上一步",
  "next": "下一步",
  "done": "完成",
  "retry": "重试",
  "interface": {
    "chapter": "认识界面",
    "interfaceChats": {
      "title": "群和对话都在左边",
      "body": "点一条就能打开。红色数字表示有事等你处理。"
    },
    "interfaceResize": {
      "title": "拖这条边，调宽窄",
      "body": "按住这条边左右拖，左边这一列就变宽或变窄。"
    },
    "interfaceSplit": { "title": "拖着智能体，并排看", "body": "按住 {{name}}，拖到右边边缘再松开，它的对话就和群并排打开。" },
    "interfaceAvatar": {
      "title": "更多入口在头像里",
      "body": "点左下角头像，联系人、市场、咕咕助理和设置都在里面。"
    }
  },
  "create": {
    "installing": "{{name}} 还在安装，装好后发送键会自动亮起",
    "sendingTitle": "正在建智能体",
    "sendingBody": "建好后，智能体会出现在左侧，开始执行任务。",
    "failedTitle": "没建成",
    "waitingForHost": "等 {{device}} 连上",
    "retryWhenConnected": "连上后点重试",
    "waitForConfirmation": "连上后会接着建，不用重发",
    "failedReason": "没建成：{{noticeTitle}}",
    "installingOnDevice": "正在 {{device}} 上装 {{name}}，装好就接着建"
  },
  "firstAgent": {
    "offline": {"title": "等电脑上线", "body": "运行它的电脑离线了。电脑开机、打开{{brand}}后，它会自动接着做。"},
    "task": {"title": "发送任务，新建智能体", "body": "选择文件夹，确认任务内容后点击发送按钮。"},
    "working": {"title": "等待智能体回复", "body": "智能体已建好，完成任务后会在群里回复。"},
    "result": {"title": "结果到了", "body": "结果就在这条回复里。还有事，在群里 @ {{name}}。", "fileBody": "{{file}} 就在这条回复里，点开就能看。还有事，在群里 @ {{name}}。"},
    "failure": {"title": "还没做成", "body": "原因写在卡片下面。处理好后，在群里 @ {{name}} 就能接着做。"}
  },
  "group": {
    "endGuide": "结束引导",
    "build": {
      "menu": {
        "title": "先建一个群",
        "body": "点 +，选「新建群聊」。"
      },
      "name": {
        "title": "起个群名",
        "body": "按要做的事起名，之后随时能改。起好后点「下一步」。"
      },
      "members": {
        "title": "拉人进群",
        "body": "选好智能体或联系人后，点「新建群聊」。不选人也能直接创建。"
      }
    },
    "inside": {
      "agent": {
        "title": "在群里建智能体",
        "body": "点「新建智能体」。建好后它就是群成员，谁都能 @ 它派活。"
      },
      "details": {
        "title": "点群名，进群详情",
        "body": "点顶部的群名，再点「详情」。群名在标签页上时，右键点标签页打开名片。"
      },
      "task": {
        "title": "选文件夹，发出任务",
        "body": "把这个文件夹看一遍，写一份说明：里面有什么、各部分干什么用，存成 说明.md。"
      }
    },
    "doneTitle": "群导览完成",
    "doneBody": "想再看：设置 → 帮助与导览。",
    "addMembers": "拉人进群"
  },
  "help": {
    "label": "帮助与导览",
    "resume": "继续导览 {{current}} / {{total}}",
    "restart": "从头开始导览",
    "group": "群导览"
  }
}
