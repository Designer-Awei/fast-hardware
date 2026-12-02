# Fast Hardware

<div align="center">

![Fast Hardware Logo](assets/icon.png)

**一个智能化的硬件开发辅助桌面应用程序**

*集成AI智能助手，帮助硬件项目新手解决选型、电路搭建、固件编写和编程等问题*

[🇨🇳 中文](README.md) | [🇺🇸 English](README_EN.md)

[![Version](https://img.shields.io/badge/version-0.2.8-blue.svg)](https://github.com/Designer-Awei/fast-hardware/releases)
[![Electron](https://img.shields.io/badge/Electron-27.0.0-47848F.svg)](https://electronjs.org/)
[![Node.js](https://img.shields.io/badge/Node.js-16+-339933.svg)](https://nodejs.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)
[![Platform](https://img.shields.io/badge/platform-Windows%2064--bit-blue.svg)](https://github.com/Designer-Awei/fast-hardware/releases)

</div>

---

## 📖 目录

- [🚀 核心功能](#-核心功能)
- [✨ 最新特性](#-最新特性)
- [📁 项目结构](#-项目结构)
- [🛠️ 快速开始](#️-快速开始)
- [🌟 跨平台特性](#-跨平台特性)
- [📦 构建和打包](#-构建和打包)
- [📚 相关文档](#-相关文档)
- [🤝 贡献](#-贡献)
- [📄 许可证](#-许可证)

## 🚀 核心功能

### ✅ 元件设计器系统
可视化元件设计工具，支持自定义元件形状和引脚布局，智能尺寸调整和双向同步。

### ✅ 元件库管理系统
内置标准元件库和自定义元件库，支持元件预览、搜索和复用。

### ✅ 窗口尺寸记忆
自动保存和恢复窗口尺寸、位置，支持最大化状态，专业桌面应用体验。

### ✅ 元件管理功能
提供可视化元件管理界面，支持批量选择和删除操作，提升元件库维护效率。

### ✅ 电路设计画布
可视化电路设计界面，支持元件拖拽和连线，实时同步到JSON数据，完整的项目导入导出功能。

### 🎯 LLM智能助手 (全新功能)
基于官方 OpenAI SDK 支持多服务商兼容接入（默认小米 MiMo，支持 DeepSeek、通义千问、智谱、Kimi、MiniMax、OpenRouter、OpenAI、Ollama 及自定义服务商），提供智能对话界面，支持 markdown 渲染、代码块高亮、嵌套列表等高级功能，帮助用户解决电路设计和编程问题。

#### ✅ 已完成功能
- **Skills Agent 主流程**: 对话统一走多轮 skills agent loop，支持按需调用 `scheme_design_skill`、`completion_suggestion_skill`、`wiring_edit_skill` 与 `web_search_exa`
- **联网检索与引用**: 实时问题可触发联网检索，答案支持参考链接展示与外部打开
- **技能进度可视化**: 聊天区支持阶段进度与耗时展示，长耗时技能（如方案设计/检索）可观测性更好
- **Markdown 与代码块渲染**: 支持标题/列表/代码块语法高亮、复制按钮、长代码滚动与样式统一
- **项目会话隔离**: 聊天上下文按项目标签隔离，切换项目可恢复对应会话与草稿状态

### 🚧 LLM智能助手 (规划中)
自然语言交互，智能推荐硬件方案，自动生成电路设计。

## ✨ 最新特性

### 👤 账号与个人中心
- **邮箱注册/登录与登出**: 完整接入 Supabase Auth，支持基础账号体系闭环
- **OAuth 登录**: 提供第三方登录入口，支持浏览器授权回调到应用会话
- **30天保持登录**: 支持记住登录态与到期清理策略
- **账号资料编辑**: 支持昵称修改、头像上传、角色与登录来源展示

### 📦 我的项目与云端备份
- **本地项目聚合视图**: 个人中心展示本地项目卡片与状态信息
- **云端备份能力**: 完整账号下支持上传/更新备份、撤销备份、从云端将 **`project.bundle.json`** 反序列化恢复到本地（与集市同一格式）；**免费版（`free`）** 禁用备份上传/恢复及集市发布、按编号检索共享备份
- **项目编号复用**: `project_key` 贯穿备份与共享，完整账号支持一键复制与按编号复刻共享备份
- **发布状态可视化**: 卡片显示未发布/待审核/已发布/已拒绝状态

### 🛒 创客集市闭环
- **发布与待审流程**: 项目可发布到创客集市进入待审核队列
- **审核通过/拒绝**: 管理员可审核并写入结果（含拒绝态）
- **列表检索与互动**: 已发布列表支持搜索、排序、点赞、收藏、复刻
- **超管删除能力**: `super_admin` 支持删除已发布项目并清理关联数据

### ⚡ 性能与体验优化
- **首屏缓存秒开**: “我的项目/创客集市”优先读取本地摘要缓存立即渲染
- **静默同步策略**: 会话内按策略后台拉新，减少不必要全量请求
- **增量刷新**: 列表与卡片交互优先局部 patch，降低整页重绘与闪烁

## 📁 项目结构

```
fast-hardware/
├── 📁 assets/                    # 资源文件和图标
│   ├── icon.png                  # Linux平台图标
│   ├── icon.ico                  # Windows平台图标
│   ├── icon.icns                 # macOS平台图标
│   ├── icon_*.png                # 多尺寸PNG图标 (16x16-1024x1024)
│   └── README.md                 # 图标说明文档
├── 📁 data/                      # 数据文件目录
│   ├── 📁 system-components/     # 系统级元件库
│   │   ├── 📁 standard/          # 标准元件库 (std-*)
│   │   └── 📁 custom/            # 自定义元件库 (ctm-*)
│   └── 📁 projects/              # 用户项目目录
├── 📁 scripts/                   # 前端脚本（含 chat.js、circuit-skills-engine.js、skills-progress-bus.js 等）
├── 📁 styles/                    # 样式文件
├── 📁 dist/                      # 构建输出目录 (打包后生成)
│   ├── Fast-Hardware-Setup-<version>.exe    # Windows安装程序
│   ├── Fast Hardware-<version>-win.zip      # Windows绿色版
│   └── win-unpacked/                    # 未打包版本
├── 📄 main.js                    # Electron主进程
├── 📄 index.html                 # 主界面
├── 📄 package.json               # 项目配置
└── 📄 README.md                  # 项目说明
```

### 📊 技术栈

- **前端框架**: Electron 27.0.0 + HTML5 + CSS3 + JavaScript ES6
- **AI集成**: 官方 OpenAI SDK 多服务商架构（默认小米 MiMo，支持自定义 BaseURL + API Key 及自动拉取模型列表）
- **Markdown渲染**: marked.js (业界标准markdown解析引擎)
- **画布渲染**: HTML5 Canvas API
- **数据存储**: JSON文件系统 + 本地配置持久化
- **跨平台**: Windows/macOS/Linux 全平台支持

## 🛠️ 快速开始

### 📋 系统要求
- **操作系统**: Windows 10/11 (64位)
- **Node.js**: ≥ 16.0.0 (开发环境)
- **npm**: ≥ 7.0.0 (开发环境)
- **内存**: 建议 4GB 以上
- **存储空间**: 200MB 可用空间
- **AI功能**: 任一 OpenAI 兼容服务商 API 密钥（如小米 MiMo / DeepSeek / 通义千问等，可选，用于智能助手功能）

### 🚀 快速启动

```bash
# 1. 克隆项目
git clone https://github.com/Designer-Awei/fast-hardware.git
cd fast-hardware

# 2. 安装依赖
npm install

# 3. 启动开发
npm run dev
```

### 🎯 主要命令
- `npm run dev` - 开发模式 (热重载)
- `npm run build` - 构建应用
- `npm run sync-version` - 按 `package.json` 的 `version` 同步展示用版本字符串
- `npm run check-platform` - 环境检测

### 🤖 AI功能配置 (可选)

1. **获取API密钥**
   - 前往 [小米 MiMo 开放平台](https://platform.xiaomimimo.com/)（或其他 OpenAI 兼容服务商）获取 API 密钥

2. **配置AI模型服务**
   - 启动应用后，在「系统设置 → AI 模型服务」中选择服务商并配置接口地址与密钥
   - 支持连接测试、自动同步模型列表及安全本地存储

3. **使用智能助手**
   - 在聊天区与AI助手对话
   - 支持markdown渲染、代码高亮等高级功能
   - 可以询问电路设计、编程等问题

## 🌟 平台特性

### 🎯 **Windows 64位专业优化**

本项目专门针对现代64位Windows系统进行深度优化：

- **64位架构**: 充分利用现代硬件性能，提升运行速度
- **专业安装程序**: NSIS安装包，支持自定义安装路径
- **完整用户体验**: 桌面快捷方式、开始菜单集成、优雅卸载
- **数据保护**: 智能卸载机制，保护用户项目数据
- **UTF-8支持**: 完美支持中文界面和文件路径

## 📦 构建和打包

### 构建命令
```bash
# 开发构建
npm run build

# 生成分发包
npm run dist

# 仅清理构建输出目录
npm run clean:dist
```

> 说明：`npm run dist` 现在会在打包前自动清空 `dist/` 目录，避免旧版本安装包与新版本产物混在一起。

### 版本号维护（推荐流程）

1. 修改根目录 `package.json` 中的 **`version`**（Electron / npm 与安装包 `${version}` 均以此为准）。
2. 执行 **`npm run sync-version`** 同步展示用文案；或直接执行 **`npm run dist`**（会在清理 `dist/` 之前自动执行同步）。
3. **`0-Change-Log.md`** 仍需手动补充本次发布的变更条目。

### 分发文件说明

#### 🎯 **Windows (64位专用)**
- **`Fast-Hardware-Setup-<version>.exe`** - **专业安装程序**
  - ✅ 自定义安装路径选择
  - ✅ 自动创建桌面快捷方式
  - ✅ 自动创建开始菜单快捷方式
  - ✅ 完整的卸载程序
  - ✅ 内置完整元件库和示例项目
  - ✅ 保护用户数据（卸载时不删除）

- **`win-unpacked/`** - **绿色版本**
  - 📦 无需安装，可直接运行 `Fast Hardware.exe`
  - 🚀 适合快速部署和测试
  - 🐛 适合开发调试
  - 💾 包含完整元件库数据

### 📋 系统要求
- **操作系统**: Windows 10/11 (64位)
- **内存**: 建议 4GB 以上
- **存储空间**: 200MB 可用空间

### 🚀 安装指南
1. 下载 `Fast-Hardware-Setup-<version>.exe`
2. 双击运行安装程序
3. 选择安装位置（可自定义）
4. 按照提示完成安装
5. 从桌面或开始菜单启动应用

## 📚 相关文档

- **[0-Change-Log.md](0-Change-Log.md)** - 完整更新日志和开发记录
- **[PRD.md](PRD.md)** - 产品需求文档和技术架构
- **[3-skills_prd.md](feature-prd/3-skills_prd.md)** - Skills 驱动的 LLM 工作流重构规范
- **[data/README.md](data/README.md)** - 数据结构和元件库说明
- **[小米 MiMo 开放平台](https://platform.xiaomimimo.com/)** - 默认推荐 AI 服务提供商官方文档

## 🤝 贡献

欢迎提交 Issue 和 Pull Request！

- 🐛 [问题反馈](https://github.com/Designer-Awei/fast-hardware/issues)
- 💡 [功能建议](https://github.com/Designer-Awei/fast-hardware/discussions)

## 📄 许可证

MIT License

Copyright (c) 2025 Fast Hardware Team

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
