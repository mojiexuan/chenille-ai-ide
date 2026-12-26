# 升级上游 VS Code

[CHENILLE_UPSTREAM.json](CHENILLE_UPSTREAM.json) 是基线和改动范围的唯一清单。当前开发基线为 [VS Code 1.151.1](https://github.com/microsoft/vscode/tree/1.151.1)，标签为 `vendor-1.151.1`，升级前的本地备份为 `backup/main-pre-1.151.1` 和 `pre-1.151.1`。Chenille 的发布版本由 `src/vs/chenille/common/config.ts` 单独管理。

| 清单字段 | 用途 |
| --- | --- |
| `sourceCommit` | 微软发布标签指向的原始提交 |
| `tree` | 官方源码的 Git 树，包含全部受控文件、文件模式、符号链接和 LFS 指针 |
| `commit` | 本仓库的纯上游快照，父提交为上一次纯上游快照 |
| `tag` | 指向本地快照的带注释标签 |

每次升级把新快照合并进 Chenille。合并提交的第二个父提交保留纯上游历史，Git 可以用上一次快照作为三方合并基线。即使 CI 没有拉取标签，只要有完整提交历史就能校验。

## 隔离约定

- 自研业务逻辑放在 `src/vs/chenille/**`。优先使用官方 Agent、Tool、Contribution、Action 等扩展点。上游只保留必要的注册、导入或小范围条件判断，并加上 Chenille 标记。
- `allowedUpstreamChanges` 逐个登记挂钩、品牌和构建文件。每项必须有实际差异、理由和可识别标记。移除失效挂钩时也要移除对应条目。不要为通过检查而扩大通配范围或抬高行数上限。
- `owned` 和 `allowedNewPaths` 只豁免新增文件。修改上游已存在文件、删除文件、改变文件类型、超出行数或未登记的新文件都会触发检查。修改钩子必须同时检查代码行为，行数不能证明功能正常。
- 配置或版本改动后运行 `node scripts/chenille/check-isolation.mjs`。临时比对其他基线可用 `--base <git-ref>`，最终验证时去掉覆盖参数和 `CHENILLE_BASE`。

## 导入新版本

以下示例使用 PowerShell。先确认工作区干净，当前隔离检查通过。将版本换成目标稳定版，在微软发布页独立核对 SHA，尤其注意区分补丁版和预览版。

```powershell
git status --short --branch
node scripts/chenille/check-isolation.mjs
$version = '<新版本>'
$sha = '<微软发布的 40 位提交 SHA>'
git ls-remote https://github.com/microsoft/vscode.git "refs/tags/$version"
git switch main
git branch "backup/main-pre-$version"
git tag "pre-$version"
git switch -c "upgrade/$version"
node scripts/chenille/import-upstream.mjs $version $sha
```

导入工具只在本地创建快照和标签。它在临时裸仓库中核对发布版本与 SHA，直接复制 Git 树，保持工作区和索引不变。保存它输出的 JSON，合并后用于替换清单的 `upstream` 对象。工具不会覆盖已有标签。

```powershell
$old = (Get-Content CHENILLE_UPSTREAM.json -Raw -Encoding UTF8 | ConvertFrom-Json).upstream.commit
git diff --stat $old HEAD -- . ':!src/vs/chenille' ':!extensions/chenille-*'
$env:GIT_LFS_SKIP_SMUDGE = '1'
git -c core.longpaths=true merge --no-ff --no-commit "vendor-$version"
git diff --name-only --diff-filter=U
```

逐个处理冲突，核对自动合并的挂钩并按路径暂存。更新清单、README 的开发基线和工具链说明。历史发布行保持不变。如需放弃尚未提交的合并，可运行 `git merge --abort`。若之前设置过 LFS 环境变量，完成后恢复原值。

## 兼容性核对

| 范围 | 核对内容 |
| --- | --- |
| 桌面启动 | 保留语言包初始化、主进程 IPC、工作台贡献和 Agents 窗口贡献。默认中文应尊重用户显式指定的语言。 |
| Chat | 验证默认 Chenille Agent、免登录设置、模型选择、图片粘贴、拖拽、编辑器附件、工具调用与内联补全。 |
| Sessions | 检查 `workbench/services/sessions` 和 `workbench/contrib/sessions` 的类型、队列、会话定位、菜单及本地提供者。 |
| 产品与打包 | 保留品牌标识、Open VSX、主题、中文扩展、SCM 提交消息、媒体复制和安装向导资源。内置调试扩展应跟随上游版本与校验值。 |
| 模型依赖 | 保留 OpenAI、Anthropic、Google SDK 的生产依赖。上游仅开发时需要的依赖也可能由 Chenille 在打包后动态加载。 |

## 安装与验证

按新基线的 `.nvmrc` 和 `package.json` 的 `packageManager` 选择工具链。从 npm 迁移时先备份旧依赖目录。保留上游 pnpm 锁文件起点，重新生成并审查 Chenille 的增量。若修改了应用图标，再运行 `node scripts/chenille/generate-app-icons.mjs`。

```powershell
pnpm install --lockfile-only --no-frozen-lockfile --ignore-scripts
git diff "vendor-$version" -- package.json pnpm-lock.yaml
pnpm install --frozen-lockfile
node --test scripts/chenille/*.test.mjs
node scripts/chenille/check-isolation.mjs
pnpm run typecheck-client
pnpm run valid-layers-check
pnpm run build-fast
.\scripts\code.bat
```

对有改动的源码运行 `pnpm run oxlint <文件列表>`，并通过 `scripts\test.bat --run <测试文件>` 运行相关测试。使用独立配置目录验证主窗口和 Agents 窗口。最后检查暂存区和挂钩，确认所有新增文件都已纳入提交。

```powershell
git diff --cached --stat "vendor-$version"
git diff --cached --check "vendor-$version"
node scripts/chenille/check-isolation.mjs
git commit -m "chore: upgrade VS Code to $version"
git switch main
git merge --ff-only "upgrade/$version"
```

### 中文语言包与发布验证

将内置简体中文包的版本和 `engines.vscode` 与基线同步。比较新旧桌面构建的 `nls.metadata.json`，按模块和键核对新增项及原文发生变化的项。同步检查内置扩展的 `package.nls.json` 和 `l10n` 资源。译文仅维护在 `extensions/chenille-language-pack-zh-hans/`，启动时的语言包注册和升级逻辑放在 `src/vs/chenille/`。

在带 `--nls` 的桌面构建生成 `out-build/nls.metadata.json` 后运行以下检查。第二条命令直接验证 Windows x64 成品，其他平台传入对应的 `resources/app` 目录。检查覆盖语言包版本、扩展翻译文件、桌面消息键、占位符、图标、设置引用和命令链接。仍需人工核对原文含义变化。

```powershell
node scripts/chenille/check-language-pack.mjs
node scripts/chenille/check-language-pack.mjs ../VSCode-win32-x64/resources/app
```

保留升级分支和备份供回退。发布时同步推送主分支及对应的 vendor 标签。不要压缩合并或变基丢掉纯上游父提交，否则后续升级和 CI 无法通过清单找到基线。
