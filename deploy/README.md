# 部署基线

`MANIFEST.md5` 记录生成时刻生产目录中每个受管文件的 md5。
`agent-deploy.sh` 用它防止多个会话互相覆盖：

```bash
bash agent-deploy.sh snapshot                       # 重新生成基线
bash agent-deploy.sh check <生产文件> <新文件>       # 只看是否冲突
bash agent-deploy.sh deploy <生产文件> <新文件> ...  # 冲突则整体中止
bash agent-deploy.sh deploy --force ...             # 确认覆盖
```

受管范围：`runtime/*.mjs|*.py`、`business/*.mjs`、`business/python/application/*.py`、
`console-server.mjs`、`public/web/*.js`。

部署成功后脚本会自动刷新基线，并写入 `deploy.log`。
