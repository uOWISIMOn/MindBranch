# MindBranch

## Windows 一键启动

双击项目根目录的 `Start MindBranch.cmd`。它会同时启动后端和 Web 前端，并在服务就绪后自动打开浏览器。首次运行还会自动安装项目依赖并从 `.env.example` 创建 `.env`；关闭启动窗口即可停止两个服务。

如果电脑尚未安装 Node.js，启动器会先通过 Windows Package Manager 安装 Node.js LTS。安装完成后，再双击一次启动器。

MindBranch 是一个本地优先的 AI 阅读与分支对话工作区。它通过 OpenAI Responses API 提供流式回答，让用户在长回答中直接选择文本、记录批注，并把批注立即或分组处理为可继续追问的子会话。

## MVP 功能

- 多会话与流式回答
- 回答右侧保留完整目录；分支导航目录由 AI 精简并持久化缓存
- 新内容只在目录显示未读高亮，阅读扫过后自动取消，不强制滚动页面
- 选择回答文字后创建批注
- `记住`、`不懂`、`质疑`、`关联` 四种可多选标签
- 可只保存纯高亮，也可输入自由批注
- 批注显示在对应回答右侧
- 红、橙、黄、绿、蓝五个显式处理组；蓝色后再次点击回到未分组
- 批注处理会立即请求 API，并可在生成过程中停止
- 批注回答默认短回答，也可选择中回答或长回答
- 同组批注合并生成一条子会话，不同颜色分别生成
- 主工作区与子会话在桌面端左右并排，并采用相同的对话、目录和批注结构
- 每个主/子窗口独立保存阅读位置；目录和批注列表也各自独立滚动
- 子回答的问题右侧显示其来源批注，可点击返回主回答原位置
- Markdown、HTML 与 KaTeX 数学公式渲染
- 会话分支树与回答目录联动
- 已完成会话移入回收站，可恢复
- 所有业务数据持久化为 CSV

关键词足迹网络暂不属于当前 MVP。

## 环境要求

- Node.js 22 或更高版本
- npm 10 或更高版本
- OpenAI API Key；只体验流程时可使用模拟模式

Windows PowerShell 如果禁止执行 `npm.ps1`，请使用本文中的 `npm.cmd`。

## 启动

```powershell
npm.cmd install
Copy-Item .env.example .env
```

编辑 `.env`：

```dotenv
OPENAI_API_KEY=你的_API_Key
OPENAI_MODEL=gpt-5.5
OPENAI_OUTLINE_MODEL=gpt-5.4-mini
OPENAI_MOCK=false
```

没有 API Key 时可以设置：

```dotenv
OPENAI_MOCK=true
```

启动开发环境：

```powershell
npm.cmd run dev
```

浏览器访问 <http://localhost:5173>。Vite 提供前端热更新，本地 API 服务运行在 <http://127.0.0.1:8787>。

## 构建与验证

```powershell
npm.cmd run test
npm.cmd run build
npm.cmd audit
```

构建后运行：

```powershell
npm.cmd start
```

访问 <http://127.0.0.1:8787>。

## CSV 数据

应用首次启动时在 `data/` 创建：

- `conversations.csv`：根会话、子会话、父级锚点和回收站状态
- `messages.csv`：用户与 AI 消息
- `annotations.csv`：选区、上下文、标签、颜色组和处理状态
- `annotation_jobs.csv`：批注处理任务和取消状态
- `job_annotations.csv`：任务与批注的多对多关系
- `compact_outlines.csv`：AI 精简后的分支目录缓存

CSV 写入使用跨进程文件锁、唯一临时文件、Windows 占用重试和复制回退，并在写入前生成 `.bak` 备份。`.env`、运行数据和备份默认不会提交到 Git。

## 取消语义

- `queued`：API 尚未调用，可以撤回。
- `running`：终止流式请求，已经生成的部分可作为未完成子会话保留。
- `completed`：不能撤销 API 处理，只能把会话移入回收站。

## 项目结构

```text
src/
  client/       React 阅读、批注和分支工作区
  server/       Fastify、本地 CSV 和 OpenAI 集成
  shared/       前后端共享领域类型
```

OpenAI API Key 只由本地 Node 服务读取，不会返回浏览器。
