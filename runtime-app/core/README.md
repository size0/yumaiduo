# 通用 Agent 内核

Node.js 22 / Web Streams，无运行时依赖。核心不包含票务、闲鱼、报价或订单逻辑；现有实验台通过 `plugins/ticketing.mjs` 注册票务工具。Workflow 仍负责自己的固定编排，最终回复复用模型适配器和内核。

## 运行

在项目根目录执行：

```powershell
npm run agent:demo
npm run agent:demo -- --live
npm run test:core
npm test
npm run build
```

默认 demo 是离线脚本，验证执行链。`--live` 使用 `.env.local` 中的 `DEEPSEEK_API_KEY`，默认 `deepseek-flash`，可用 `AGENT_MODEL` 覆盖；只调用本地加法工具，验证两轮真实模型工具调用。它不调用出票平台，也不能证明客服业务效果。

## 接入业务

```javascript
import {AgentSession,createToolRegistry} from './core/agent.mjs';
import {createChatProvider} from './core/chat-provider.mjs';

const tools=createToolRegistry([{name:'example',tools:[{
  definition:{type:'function',function:{
    name:'lookup',description:'查询业务数据',
    parameters:{type:'object',properties:{id:{type:'string'}},
      required:['id'],additionalProperties:false},
  }},
  execute:async({id},{signal})=>readYourData(id,signal),
}]}]);
const session=new AgentSession({
  provider:createChatProvider({apiKey:process.env.DEEPSEEK_API_KEY,
    model:'deepseek-flash',thinking:false}),
  tools,system:'你的业务提示词',
});
const result=await session.send('用户问题',{
  signal:request.signal,
  onEvent:event=>{if(event.type==='delta')sendToClient(event.content);},
});
```

`readYourData`、`request`、`sendToClient` 是接入方实现；可直接运行的示例见 `examples/core-demo.mjs`。每位用户/每段独立会话创建自己的 `AgentSession`，有状态插件也按会话创建，不能跨用户共享。消息可为字符串或原生多模态 content 数组；HTTP 入口负责图片来源、MIME、大小及模型能力校验，现有实验台保留原来的校验。

## 接口与约束

- `runAgent({provider,messages,tools,signal,onEvent,...limits})`：执行单轮用户请求及其工具循环，返回最终消息、完整本轮内部消息、Token、耗时及元数据 trace；失败抛出带 `code` 和 `stats` 的 `AgentError`。不会修改传入消息。
- `AgentSession.send(content,{signal,onEvent})`：完成后才提交用户/助手对话；失败、取消和截断不提交。内部工具结果仅限当次运行，后续涉及实时事实应重新查询。`messages` 返回副本，`clear()` 清空历史并保留系统提示词。同一会话并发请求直接拒绝。
- `createToolRegistry(plugins)`：显式注册服务端工具；重名与不支持的 schema 在启动时拒绝。未知工具、JSON 错误及参数校验失败以工具错误结果回传模型，不执行 handler。handler 异常/超时终止运行。
- 参数 schema 支持 `object/array/string/number/integer/boolean/null`、`properties/required/additionalProperties/items/enum`、数值范围、字符串/数组长度。不是完整 JSON Schema；不支持的关键词直接拒绝。业务权限、资源归属和状态校验必须由 handler 执行。
- provider 实现 `async *stream({messages,tools,signal})`，依次返回 `delta`（`content/reasoning`）及一个最终 `completion`（`message/usage`）。新增供应商只需实现此接口。内置适配器支持 OpenAI 兼容的 Chat Completions SSE；默认 DeepSeek 地址，endpoint/key 仅由服务端配置，不接受买家传入。
- 事件：`run_start/model_start/delta/model_end/tool_start/tool_end/run_end/run_error`。默认 trace 仅含类型、工具名和耗时；实时 `tool_end` 包含参数和结果，业务层决定是否保存/展示。密钥和上游错误正文不会写入内核错误。实验台沿用原有 SSE，并在导出记录中保存 `execution.trace`。

默认最多 5 次模型调用、每次最多 8 个工具调用、整轮 180 秒、单个工具 30 秒。末轮仍要求调用工具时直接失败，不再执行该工具。参数 JSON 最多 10000 字符、工具结果最多 256 Ki 字符、模型流最多 2 MiB。不自动重试，不自动压缩或截断上下文。

停止和超时通过 AbortSignal 传播。handler 必须把 signal 传给下游 I/O；JavaScript 无法强制终止忽略 signal 的第三方任务，更无法回滚已经发生的外部副作用。超时后由业务层核实状态，不应盲目重发交易。

本版会话只在内存中，不提供跨进程持久化、用户鉴权、后台队列或闲鱼连接。进程重启需由接入方恢复会话；实验台继续使用现有浏览器历史。
