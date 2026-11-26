# pi-ask-user

[English](README.md) | [简体中文](README.zh-CN.md)

一个轻量的 [Pi](https://github.com/earendil-works/pi) 提问扩展，仅注册 `ask_user_question` 工具，支持自由输入、单选和多选，并尽量缩小模型侧工具 Schema。

## 安装

```bash
pi install npm:@hfrancisla/pi-ask-user
```

重启 Pi 或执行 `/reload`。请先卸载其他注册 `ask_user_question` 的扩展，避免工具名冲突。要求 Node.js >=22.19；开发与测试基线为 Pi 1.6.1。

## 使用

模型调用时提供 `question`，可选传入 `options`、`multiSelect`：

`{"question":"使用哪个数据库？","options":["PostgreSQL","SQLite"]}`

- 不传 `options` 为自由输入；`multiSelect: true` 为多选。
- 终端使用 **↑/↓** 移动、**Space** 勾选多选、**Enter** 提交、**Esc** 取消。
- 选项中始终有「自定义」一行，直接输入即可；自定义答案与预设选项互斥，移回预设选项后可恢复原勾选，草稿仍保留。
- RPC/ACP 回退到 Pi 原生输入界面；取消、无 UI 和无效参数均有明确状态。
- 每次工具调用只询问一道题。`details.answers` 直接保存当前答案字符串数组；取消、无交互和参数错误时为空数组。

扩展不会自行调用模型、修改系统提示词或访问网络。交互细节与结果协议见[设计说明](docs/DESIGN.zh-CN.md)。

## 开发

```bash
npm ci
npm run verify       # 类型检查 + 测试
npm pack --dry-run   # 检查发布文件
```

## 发布

版本：**0.1.0**，使用公开的 `@hfrancisla` npm 包：

```bash
npm publish --access public
```

MIT 协议，详见 [LICENSE](LICENSE)。
