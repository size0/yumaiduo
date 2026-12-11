# 通用 Agent 底座验证

验证日期：2026-11-08（北京时间）。仅本地实验台，未部署。

- 改动前基线：36/36 项测试通过。
- 最终回归：48/48 项测试通过，包含 12 项新增内核测试；日志：`../output/core-tests.log`。
- 内核覆盖率：行 99.55%，分支 91.14%，函数 91.84%；日志：`../output/core-coverage.log`。
- `npm run build`、构建产物 `node --check`、`git diff --check` 均通过；构建日志：`../output/core-build.log`。
- 离线 demo：两轮工具结果 42、50，会话成功提交。该模式为脚本模拟。
- 真实 DeepSeek demo：两轮各调用模型 2 次、本地 add 工具 1 次；第一轮工具参数 `{a:12,b:30}` 返回 42，第二轮 `{a:42,b:8}` 返回 50。Token 分别为 836、887；日志：`../output/core-live-smoke.log`。未调用票务平台。
- Chromium 浏览器兼容性：使用构建后的 Worker、独立本地 19921 端口和模拟模型，完成准备快照、Workflow/Agent 双侧回答与导出；导出包含 run_id 和内核 trace。两侧模型调用各 2 次，工具调用分别为 3、1；页面无脚本错误。导出：`../output/core-browser-export.json`；截图：`../output/core-browser.png`。测试服务与浏览器已关闭。

手工检查：内核不导入票务模块；工具须服务端显式注册；密钥仅进入模型请求头；错误不回显上游正文；取消传播至 fetch/reader/handler signal；失败轮次不提交会话；无自动重试。原有 handler、ticketing、workflow 中开始任务前已有的改动保留。

当前限制：内存会话；未接闲鱼、持久化或业务交易。真实模型验证只证明通用工具循环与上下文链路，不代表电影票客服验收。取消不能回滚已发生的外部副作用。
