# claude—vv

> 本地 Claude Code 桌面聊天窗口 —— 无边框、可换壁纸、显示花费、切换模型、技能/提示词面板

一个基于 Electron 的轻量桌面壳，调用你本机的 [Claude Code](https://code.claude.com/) CLI 来对话。
界面简约、支持壁纸背景（图片 / 动态视频），把"和 Claude 聊天"变成普通聊天软件的样子。

> ⚠️ 本项目只是本地 Claude Code CLI 的图形界面，不是 Anthropic 官方产品；需要你自己安装 Claude Code CLI 并准备模型 API Key（或使用官方账号）。

## 功能

- **无边框聊天窗口**：没有系统标题栏，面板 / 输入框 / 气泡全部无边框设计；右上角自带最小化 / 最大化 / 关闭
- **聊天**：调用本机 `claude` CLI（`-p --output-format stream-json`），流式输出、多轮对话（`--resume`）、停止生成、Markdown 渲染；**支持上传图片 / 直接粘贴截图**；**消息右键菜单**（↩ 回复 / ⧉ 复制 / 🗑 删除）
- **俏皮状态 + 查看详情**：生成中只显示一句调皮的状态（如「claude 正在偷偷翻你的小本本…」，会随工具调用变化并轮播）；模型、耗时、工具调用、参数摘要和每个工具的**完整输出**都收在「查看详情」里，默认折叠
- **花费统计（左下角）**：不逐条打扰，只显示「本次会话」和「累计花费」人民币金额；读取 [CC Switch](https://github.com/farion1231/cc-switch) 记录的**真实账单**（正确区分缓存 token、按你实际用的 API 计价），不再是估算；设置里「查询余额」自动去 DeepSeek 查真实余额；累计花费优先用「累计充值总额 − 真实余额」算（最准、不漏单），花费改为**自己读 Claude 日志算**（含缓存 token，不依赖 CC Switch 记账），查不到时退回 CC Switch 记录
- **模型切换（右下角）**：读取 CC Switch 的供应商配置，列出可用模型（如 DeepSeek 的 `deepseek-flash[1m]` / `deepseek-v4-pro[1m]`），按子进程环境变量注入，不改动 `~/.claude/settings.json`
- **壁纸背景（设置）**：本地图片或视频（包括 Wallpaper Engine 的 `.mp4` / `.webm`），可调背景透明度 / 模糊 / 暗化遮罩 / 对话栏不透明度；默认无膜（背景 100% 清晰），对话栏 25% 透明
- **会话管理**：分为「★ 主对话」和「次对话」——始终有一个主对话，其他话题放次对话；默认接着当前对话继续聊；支持合并多个会话、删除、设为「主对话」
- **同步 Claude Code 历史对话**：自动扫描 `~/.claude/projects/*/*.jsonl`，把历史会话导入左侧列表（带「历史」标记），点开可看、也能 `--resume` 续聊；删除过的历史会话会记住不再导入
- **技能 / 提示词面板**：扫描 `~/.claude/skills`、插件市场与内置 skills；列出 `~/.claude/commands` 自定义提示词和 Claude Code 内置斜杠命令，点击插入输入框
- **新手引导（4 步向导）**：第一次打开自动弹出，一步步教安装 Claude Code CLI、获取 API Key（推荐 DeepSeek）、填进设置并检测
- **系统托盘 & 关闭确认**：启动后右下角有托盘图标，点击重新显示窗口、右键退出；点 ✕ 首次弹出「最小化到托盘 / 直接关闭 + 下次不再询问」，可在设置里改
- **自动沿用现有配置**：默认读取 `~/.claude/settings.json`（CC Switch 切的供应商直接生效）；也可以在设置里手动填 API 地址 / Key / 模型

## 下载安装

到 [Releases](../../releases/latest) 下载 `claude-vv-setup-<版本>.exe`（Windows x64），双击安装即可。安装后第一次打开会自动弹出 4 步新手指南。

## 环境要求

- Windows 10 / 11（其他平台未测试）
- [Node.js](https://nodejs.org/)（用于运行和打包）
- 本机已安装 Claude Code CLI（`npm install -g @anthropic-ai/claude-code` 或官方安装方式），程序会自动在 `~/.local/bin/` 和 `PATH` 里查找
- 一个模型 API 账号（推荐 [DeepSeek](https://platform.deepseek.com/) 的 API Key，便宜；或使用 Claude 官方账号 / CC Switch 管理的供应商）

## 运行（源码）

```bash
npm install
npm start
```

首次启动会弹出新手指南，按提示配置即可；也可以点左下角「🧭 新手指南」再次查看。

## 打包 Windows 安装包

```bash
set CSC_IDENTITY_AUTO_DISCOVERY=false
set ELECTRON_BUILDER_BINARIES_MIRROR=https://npmmirror.com/mirrors/electron-builder-binaries/
npm run dist
```

产物在 `dist\claude-vv-setup-<版本>.exe` 和 `dist\win-unpacked\`（免安装版）。

## 使用说明

- **工作目录**：默认用户主目录 `~`；同步的历史会话沿用原会话的 cwd
- **权限模式**：子进程以 `bypassPermissions` 运行（工具调用不弹窗，和 Claude Code 的 bypass 模式一致）；如想更保守可改 `main.js` 里的 `--permission-mode`
- **数据保存**：`%APPDATA%\claude-vv\store.json`（开发版与安装版共用）
- **费用计算**：读取 `~/.cc-switch/model-pricing.json` 的价格表算 USD 再乘汇率（默认 7.2）；找不到价格的模型用 CLI 返回的 `total_cost_usd` 兜底
- **换壁纸**：设置 → 背景类型选「图片」或「视频（动态壁纸）」→ 选择本地文件 → 拖透明度/模糊/暗化/对话栏不透明度 → 保存

## 目录结构

```
claude-vv/
├─ main.js              # Electron 主进程：窗口、托盘、IPC、调用 claude CLI、价格计算、技能扫描、模型/历史同步
├─ preload.js           # contextBridge 暴露 window.vv
├─ src/
│  ├─ index.html        # 界面结构
│  ├─ styles.css        # 深色简约 + 无边框样式
│  ├─ renderer.js       # 会话、消息、背景、设置、费用、模型、历史同步、新手指南
│  └─ assets/icon.png   # 应用图标
├─ build/               # 图标（ico / png / 托盘 / 源 SVG）
├─ package.json
└─ README.md
```

## 许可

[MIT](./LICENSE)

图标为原创绘制（基于个人参考照片的 Q 版形象 + Claude 风格橙色星芒点缀）。
