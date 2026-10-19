# pi-ask-user

面向本机 **@earendil-works/pi-coding-agent 1.3.0** 的轻量 Ask User 扩展。目标不是复刻 Juicesharp 的完整问卷，而是保留单题提问、单选、多选及自由输入，同时把模型可见的工具声明压缩到最低实用复杂度。

## 设计取舍

- 只注册一个 `ask_user_question` 工具；必填参数只有 `question`，选填 `options: string[]`、`multiSelect: boolean`。
- 不注册 `promptSnippet`、`promptGuidelines`、后台事件钩子或自定义系统提示词；**不会让初始上下文变为零**，常驻工具自身的 description 和 JSON Schema 仍会进入模型请求。
- 不传 `options` 时自由输入使用 Pi 原生 `ctx.ui.input()`；传入选项的单选和多选在终端统一使用 **单窗口 TUI**。方向键移到「✎ 自定义」后**直接打字即可开始输入**（多选还支持 Space 打开输入框），**输入文字原地显示在自定义选项那一行，不会插入第二行编辑框**。复用 Pi SDK 的 `Input`，支持 Unicode、光标移动、退格、粘贴与撤销；RPC/ACP 环境仍回退原生 `select/input`。
- TUI **↑/↓ 始终用于移动选项**，即使正在编辑非空自定义文字也可以直接移开。**多选用 Space 勾选/取消，在任意选项位置按 Enter 立即提交**，无需移动到最底部；选择为空时不会提交。**单选仅 Enter 确认，在选项列表上 Space 无效**（输入自定义文本时 Space 仍可输入空格）。**自定义内容与所有预设选项互斥**：开始输入自定义文字后 Enter 只提交自定义内容，不会合并预设选项；↑/↓ 移回预设选项时恢复之前的勾选，并保留自定义草稿，再次编辑时又会覆盖预设选项。终端宽度改变时自动限宽。RPC/ACP 仍使用原生对话框：多选自定义输入确认后直接提交，取消输入后返回原勾选状态；单选原生输入取消则取消整题。
- **自定义选项和普通选项使用相同的标记**：单选时光标落在自定义项上显示 `(●)`，移开后显示 `( )`；多选时使用 `[x]` / `[ ]`。输入中的标记与文字在同一行。
- **光标落在「✎ 自定义」就立即淡化预设选项**，无需先开始输入；光标移回普通选项时恢复正常颜色。该变化只影响显示，不丢失多选中的勾选状态。
- **仅用亮暗区分输入状态**：从自定义项按 ↑ 移到普通选项时保留已输入文字，未激活时文字变暗；返回自定义项时自动恢复文字亮度及输入焦点，直接继续编辑，按 Enter 可立即提交，无需额外按键。始终只显示「✎ 自定义: 内容」这一行，不显示「[编辑中]」「草稿」等标签。
- **避免重复自定义选项**：工具会提示模型不要在 `options` 中另加「其他／自己填写」，并过滤明确表示要自行输入的冗余选项（如「以上都不算，我自己填」），只显示插件内置的「✎ 自定义」。不带自行填写含义的普通「以上都不算」仍保留。如果过滤后一个有效预设选项也没有，则转为自由文本输入。
- **界面保持单行快捷键提示**：不再额外显示「直接输入文字编辑；Space 打开编辑框」「空格勾选，Enter 提交」或「Esc 取消」等冗余说明。Esc 仍保留原有退出选项的按键行为。
- 取消、空输入、无 UI、异常都返回明确状态；`AbortSignal` 向原生 dialog 传递，取消后不采纳过期回答。
- 使用 `executionMode: "sequential"` 和内部调用锁，防止同实例的弹窗重叠。不会请求模型、读写项目文件或访问网络。
- `model-only`：只供模型直接调用，不供其他工具脚本任意间接调用。`typebox`、`pi-tui` 声明为 Pi 宿主提供的 Peer Dependencies，避免运行时双份模块警告。
- 选项上限 8，单个选项最多 120 字符，问题最多 500 字符；用户仍能选择“自定义”。
- 不支持多题批量表单、Markdown 选项预览、远程回答事件通道；这些需求仍推荐 Juicesharp。
- **工具历史显示：** 扩展注册 `renderCall` 和 `renderResult`，使原生 Pi 的工具记录展示实际问题、选项、回答或取消状态。模型可见的 `content` 保持不变，结构化 `details` 则升级为 CC 兼容的答案对象协议。
- **CC UI 兼容：** `details.answers` 现在采用与 `minuque/pi-cc-extensions` 的 `ask_user_question` 专用渲染器兼容的对象数组：每次提问产生一个对象，多选放在 `selected` 内；单选为 `kind: "option"`，自定义输入为 `kind: "custom"`，多选为 `kind: "multi"`。不会再把多个语言误判为多个问题。
- **模型侧保持简洁：** 模型仍读取 `content[0].text` 中的 `User answered: ["Python","TypeScript"]`，工具调用的 `question/options/multiSelect` Schema 无变更。历史会话的旧 `details.answers: string[]` 仍可由本插件自身的原生渲染器读取，但 CC 的历史摘要可能需要新的工具调用才能按新格式展示。

## 环境与测试

需要 Node.js ≥ 22.19 和 Pi Agent。本仓库已经在 WSL 中使用 Node.js 24.15.0 / `@earendil-works/pi-coding-agent` 1.3.0 验证。

进入目录运行：

```bash
cd /home/hzf/workspace/projects-dev/pi-extensions-mine/pi-ask-user
npm ci
npm run verify
```

测试包括 TypeBox Schema、最小模型工具声明、文本/单选/多选、终端按键及窗口宽度、自定义答案、重复项过滤、取消与 AbortSignal、无 UI、RPC 模拟、错误恢复、并发队列，以及**真实 Pi 1.3 扩展加载器**的包发现和工具执行测试。运行这些测试**不会调用 LLM**。

仅临时使用这个扩展进行人工交互验收（`--no-extensions` 排除其他插件，`-e` 显式加载本插件）：

```bash
pi --no-extensions -e /home/hzf/workspace/projects-dev/pi-extensions-mine/pi-ask-user
```

进入 Pi 后尝试让 Agent“必须询问我使用 PostgreSQL 还是 SQLite，再决定实现方案”，再测试“让我多选需要的功能”。人工交互验收会涉及你当前模型；上述自动测试不需要它。

## 正式启用（手动执行）

**尚未修改你本机的 `~/.pi/agent/settings.json`。** 请先确认旧插件是否仍注册：

```bash
pi list
```

如果它仍然存在，先卸载，避免重复注册同名工具：

```bash
pi remove npm:@juicesharp/rpiv-ask-user-question
pi install /home/hzf/workspace/projects-dev/pi-extensions-mine/pi-ask-user
```

然后重启 Pi 或运行 `/reload`。这会按官方 Pi 本地包机制引用此目录，而不是复制源文件；后续直接修改本项目即可维护扩展。

取消本地包安装：

```bash
pi remove /home/hzf/workspace/projects-dev/pi-extensions-mine/pi-ask-user
```

## 工具调用示例

无选项时请求自由输入：

```json
{"question":"数据库密码使用哪个本地环境变量？"}
```

单选：

```json
{"question":"选择缓存后端？","options":["Redis","内存缓存"]}
```

多选：

```json
{"question":"需要哪些功能？","options":["日志","限流","追踪"],"multiSelect":true}
```

假如多选时原先勾选了「日志」「限流」，然后在「自定义」输入「只需要追踪」，最终只返回 `["只需要追踪"]`，**不会同时返回日志或限流**。若在自定义编辑时按 ↑ 返回普通选项，则恢复「日志」「限流」勾选，原输入草稿仍保留以供再次编辑；Esc 会取消整个 TUI 问题。RPC/ACP 的原生对话框也遵循自定义回答覆盖预设选择的原则。

返回结果的 `details` 包含 `status`、`cancelled`、`question`、`mode`、`answers`（**答案对象数组**）和可选 `reason`。一次工具调用只询问一道问题，因此成功时 `answers` 长度始终为 1，取消/无交互/参数错误时为空。CC 兼容示例：

```json
{
  "status": "answered",
  "cancelled": false,
  "question": "选择语言？",
  "mode": "multi",
  "answers": [{
    "questionIndex": 0,
    "question": "选择语言？",
    "kind": "multi",
    "answer": null,
    "selected": ["Python", "TypeScript"]
  }]
}
```

用户取消时不会自作主张选择默认值。此格式兼容当前 CC UI 的特定约定，**不是 Pi SDK 规定的全局问答标准**。

## 后续维护

运行 `npm run verify` 作为修改前后的回归门槛。当前重点优化目标是模型侧 Schema，而不是插件 npm 包体积。可以在 Pi 的上下文查看器中以开启/关闭本扩展的 A/B 实验测量真实 Token；不同模型 Tokenizer 的结果会有所不同。

不建议同时加载另一个同名 `ask_user_question`，也不建议把每个 UI 实现细节重新写进工具 description。
