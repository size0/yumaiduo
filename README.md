# 鱼麦多闲鱼代买 Agent（完整源码）

一套 Agent 运行时同时服务闲鱼与拼多多，平台差异只在适配层。

## 目录

| 目录 | 说明 |
| --- | --- |
| `runtime-app/` | Agent 运行时（Node ESM）。对话、核价、绑定、改价、出票、账本 |
| `runtime-app/business/` | 业务能力（价格记忆、账本、python 桥接） |
| `console/` | 管理控制台（订单/报价/成本/利润） |
| `console/public/web/` | 前端页面与脚本 |
| `plugin/` | 鱼麦多插件（webhook 接收、平台接口适配、发消息） |

## 运行形态

```
插件(4100) ← webhook ← 鱼麦多平台
   ↓
运行时(19921) ← 控制台(19922)
   ↓
业务能力(python) + 平台接口
```

## 部署要点

- 运行时与插件是独立进程，改 JS 需重启；改 python 不需要重启
- 上线前先跑 `deploy-baseline` 比对，避免覆盖他人改动
- 数据目录（`data/`）、备份、依赖（`node_modules`）不在仓库内

## 环境变量

见各目录内 `*.example`；生产使用 systemd 的 `EnvironmentFile`，不提交仓库。
