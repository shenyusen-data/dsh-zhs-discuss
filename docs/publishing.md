# 公开仓库前的检查

[返回使用说明](../README.md)

## 仓库内容

只从独立的发布目录准备仓库。保留用户脚本、README、`docs/`、`tests/`、`.github/ISSUE_TEMPLATE/`、`.gitignore` 和两个 npm 清单。测试与文档只使用虚构题目和模拟界面。

1. 确认文件没有真实课程链接、课程与题目编号、账号、私人路径、聊天记录、口令或真实答题内容。不要把浏览器配置、题库、个人笔记、抓包文件、旧压缩包或真实课程截图放进仓库。
2. 在本机核对 Git 提交署名和邮箱。需要隐藏邮箱时，使用 [GitHub 提供的 noreply 地址](https://docs.github.com/zh/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address)，并查看[阻止泄露个人邮箱的推送](https://docs.github.com/zh/account-and-profile/how-tos/email-preferences/blocking-command-line-pushes-that-expose-your-personal-email-address)。[Git 提交名可以单独为仓库设置](https://docs.github.com/zh/get-started/git-basics/setting-your-username-in-git)。仓库所有者、提交者及个人主页仍可能展示身份。
3. 确认有权公开全部内容，并按自己的意愿决定授权协议。参考项目所选协议不会自动替本项目作出选择。
4. 按[测试说明](../tests/README.md)在本地复测。检查脚本头、`package.json` 和锁文件的版本一致。不要把测试产生的浏览器目录或控制台输出作为发布附件。

如果已经在独立目录初始化了 Git，可以在本机检查以下内容。检查输出本身也无需公开。

```sh
git status --short --untracked-files=all
git diff --cached --name-only
git diff --cached
git diff --cached --check
```

`.gitignore` 不会隐藏已经跟踪的文件。沿用旧仓库时还需要检查历史提交和附件。发现曾公开的凭据应先停用或轮换。不要直接复用包含个人资料的旧目录或其 Git 历史。

## 发行版

发布时可将 `dsh-zhs-discuss.user.js` 作为单文件下载，并保留相同的脚本名和命名空间，便于用户更新。版本说明请列出行为变化、已验证的测试环境和未验证的真实场景。明确区分模拟发布与真实网站发布。
