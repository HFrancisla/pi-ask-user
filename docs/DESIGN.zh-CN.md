# pi-ask-user 设计说明

这是一个面向当前 Pi 扩展 API 的单题交互工具。它只注册 `ask_user_question`，支持自由输入、单选和多选，同时保持模型侧 Schema 与返回内容尽量精简。

## 当前契约

工具参数只有三个字段：

- `question: string`：必填，1–500 个字符。
- `options?: string[]`：可选，2–8 项，每项 1–120 个字符；不传时使用自由输入。
- `multiSelect?: boolean`：可选；为 `true` 时必须同时提供 `options`。

每次调用只询问一个问题。结果的 `details` 采用本项目自己的当前契约，不承载第三方兼容格式：

```ts
interface AskDetails {
  status: "answered" | "cancelled" | "unavailable" | "invalid";
  question: string;
  mode: "text" | "single" | "multi";
  answers: string[];
  reason?: string;
}
```

成功回答时 `answers` 保存最终答案；取消、无交互环境或参数无效时为空数组。模型侧 `content[0].text` 保持短小，例如 `User answered: ["Python","TypeScript"]`。

## 交互行为

- 无 `options` 时直接使用 Pi 原生 `ctx.ui.input()`。
- TUI 中的单选和多选共用一个 `ctx.ui.custom()` 组件，避免在选择器与输入框之间反复切换。
- 每个选择菜单自带「✎ 自定义」。模型提供的明确“其他／自行填写”类重复选项会被过滤；若过滤后没有预设选项，则直接退化为自由输入。
- 单选默认用 ↑/↓ 移动、Enter 确认；Space 不选择预设项。
- 多选默认用 ↑/↓ 移动、Space 勾选/取消、Enter 提交。
- Esc 取消整题。选择移动、确认、取消以及自定义输入提交均通过 Pi 注入的 `KeybindingsManager` 匹配，因此用户重映射 `tui.select.*` / `tui.input.submit` 后仍然生效。
- 自定义答案与预设选择互斥。进入自定义输入后提交只返回自定义文本；离开自定义行会恢复之前的多选勾选，并保留草稿。
- 自定义文本直接编辑在该选项行内，复用 Pi TUI 的 `Input`，支持 Unicode、光标移动、退格、粘贴和撤销。
- RPC/ACP 等非 TUI 交互环境使用 Pi 原生 `select/input`。多选通过重复选择完成勾选，再显式提交。
- `AbortSignal` 会传给原生对话框，并可立即关闭自定义 TUI，避免采纳过期回答。
- `executionMode: "sequential"` 由 Pi 负责工具调用串行化；扩展自身不维护第二套调用队列。

## 展示与安全

扩展注册 `renderCall` 和 `renderResult`，原生 Pi 历史记录会显示问题、展开后的选项、最终答案或取消状态。用户与模型提供的文本在渲染前会去除终端控制序列，避免把 ANSI/控制字节直接写入界面。

扩展本身不会调用模型、修改系统提示词、访问网络或读写项目文件。工具使用 `exposure: "model-only"`，仅供模型直接调用。

## 依赖策略

运行要求 Node.js ≥ 22.19。开发与测试基线使用：

- `@earendil-works/pi-coding-agent 1.6.1`
- `@earendil-works/pi-tui 1.6.1`
- `typebox 1.3.27`
- `TypeScript 7.0.2`
- `@types/node 22.19.19`

`pi-coding-agent`、`pi-tui` 和 `typebox` 属于 Pi 宿主提供的包，因此发布清单中以 `peerDependencies: "*"` 声明；开发依赖则固定到当前验证版本，保证本仓库测试环境可复现。

## 验证

```bash
npm ci
npm run verify
npm pack --dry-run
```

测试覆盖参数校验、自由输入、单选、多选、自定义答案、重复选项过滤、取消与中止、无 UI / RPC 行为、TUI 尺寸与输入细节、键位重映射、结果渲染、真实 Pi 扩展加载器以及 CLI 离线启动。自动测试不会调用 LLM。

需要人工交互验收时，可在项目目录运行：

```bash
pi --no-extensions -e .
```

然后分别验证自由输入、单选、多选、自定义输入和取消行为。

## 结果示例

多选成功：

```json
{
  "status": "answered",
  "question": "选择语言？",
  "mode": "multi",
  "answers": ["Python", "TypeScript"]
}
```

用户取消：

```json
{
  "status": "cancelled",
  "question": "选择语言？",
  "mode": "multi",
  "answers": [],
  "reason": "dismissed"
}
```

参数无效时返回 `status: "invalid"` 并设置 `isError: true`；无交互能力或 UI 异常时返回 `status: "unavailable"`。所有这些状态都不会推断或补造用户答案。
