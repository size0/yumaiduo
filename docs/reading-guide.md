# 闲鱼代买 Agent 阅读指南

> 给新写的 Agent 参考用。按本文顺序读，能在 1-2 天内理解这套系统的全部关键设计。
> 所有行号对应本仓库当前版本（2026-12-12）。

---

## 一、这套系统在做什么

一句话：**买家在闲鱼发一张电影选座截图，Agent 识别影片/影院/场次/座位，从万达（或良票）渠道取实时价格，报给买家，买家拍下后自动绑定订单并改价，买家付款后出票、发取票码。**

关键约束：

- 报价必须来自真实查询（万达 W+ 会员价 / 良票），不能估算
- 改价必须先有「已送达报价 + 有效的购买意愿 + 已绑定待付款订单」
- 钱和履约的安全校验由**程序**负责；理解买家、判断意图由**模型**负责

---

## 二、架构与进程

```
闲鱼/拼多多/淘宝
      │ webhook
      ▼
插件 ticket-agent-plugin (4100)     闲鱼接入、平台接口、发消息、执行改价/发货
      │ /internal/agent/events · claim · receipt
      ▼
运行时 customer-agent-runtime (19921)  对话、工具循环、核价、绑定、账本
      │ business(action, args)
      ▼
业务层 Python (backend_bridge.py)      定价规则、账本、成本利润
      │
      ▼
SQLite: agent.sqlite（会话/事件/命令/订单） + customer-agent-ledger.sqlite3（账本）
```

控制台 `agent-console (19922)` 只读展示订单/报价/成本/利润，另提供人工绑定操作。

---

## 三、数据模型（先看这 6 张表）

| 表 | 作用 | 关键字段 |
|---|---|---|
| `sessions` | 每个买家一个会话 | `scope`、`identity`（platform/tenant/shop/buyer/chat）、`state`（JSON 状态机）、`human` |
| `events` | 入站消息/事件 | `status`（queued/running/completed/failed/merged/superseded）、`body.message` |
| `commands` | 出站动作（发消息/改价/发货） | `type`、`status`、`body`、`receipt`（回执含失败码） |
| `order_facts` | 平台订单事实 | `order_id`、`body.status`、`amount_cents`、`paid` |
| `order_links` | 订单 ↔ 操作（绑定的核心） | `scope`、`order_id`、`operation_id` |
| `ledger_sync` | 账本发布进度 | `generation`（变更版本）、`synced`（已发布版本） |

`state`（JSON）里最重要的字段：

```
request        买家需求：cinema_name / movie / date / time / selected_seats / quantity
recognition    良票识别结果：match_level、cinema、seats、ocr
mapping        万达影院映射：wanda_cinema_id / wanda_cinema_name
verified_show  已核实的万达场次：showtime_id / cinema_id / start_time_ms
seat_result    最近一次座位查询结果（含可售列表）
offers[]       报价：offer_id、options[]（label/names/seat_ids/total_price_cents）、status
confirmation   购买确认：purchase_confirmed / offer_id / option / bound_order_id
bound_order    已绑定的待付款订单
alternative_selection  多方案时买家选了哪个
operations[]   改价/发货等操作记录
```

---

## 四、一条消息的完整生命周期

```
1. 买家发消息
   插件 webhook → POST /internal/agent/events
   运行时写入 events(status=queued)，返回 202

2. 运行时领取
   service.mjs 的定时器 processOne()（每 250ms）取一条 queued 事件
   → 置 running → 加载/创建 session

3. 进入一轮对话
   customer.mjs  runCustomerTurn()
   3.1 组提示词 buildCustomerPolicy(state, config)     ← 行为准则都在这
   3.2 注册工具 definitions[] + tools.execute()          ← 动作空间
   3.3 模型循环 runAgent(...)：模型决定调哪个工具
   3.4 工具执行 → 更新 state → 继续循环或产出回复

4. 产出回复
   写 commands(type=text/image, status=pending)
   → 发送前授权复核（authorize）→ 插件执行 → 回执 receipt(succeeded/failed)

5. 后续动作
   买家拍下 → 订单卡(submitted_order) → bind_order → request_reprice
   买家付款 → payment review → 出票任务 → 发取票码
   全程：ledger_sync 定期把状态发布成账本快照
```

---

## 五、文件地图

### 第一层：整体流程（先读这三个，约 2600 行）

| 文件 | 行数 | 关键位置 | 读这里能学到 |
|---|---|---|---|
| `runtime-app/runtime/service.mjs` | 2137 | `createRuntimeService`(121)、`readOrder`(300)、`syncOne`(≈523)、定时器(2117-2125) | HTTP 端点、事件处理、命令发送与授权、账本发布、出票轮询 |
| `plugin/server.mjs` | 325 | 定时器区(38-66, 257-262) | 闲鱼侧轮询：消息、付款、订单、回执分别怎么拉 |
| `plugin/customer-agent-bridge.mjs` | 185 | `claim`/`receipt`/`order-events`(160) | 插件与运行时的协议、事件转发条件 |

### 第二层：核心业务（必读，约 2100 行）

| 文件 | 行数 | 关键位置 | 读这里能学到 |
|---|---|---|---|
| `runtime-app/runtime/customer.mjs` | 1444 | `newCustomerState`(66)、`applyCustomerRequestPatch`(114)、`pricesFor`(150)、`buildCustomerPolicy`(186)、`runCustomerTurn`(215)、工具定义(495-520)、工具实现(520-1150)、改价/绑单分支(≈1100-1180) | **整个 Agent 的大脑**：提示词、工具集、核价/确认/绑单/改价全流程、所有限制 |
| `runtime-app/runtime/store.mjs` | 439 | 建表语句 | 数据模型、会话序列化、账本快照生成 |
| `runtime-app/runtime/channel-purchase.mjs` | 241 | 付款核验逻辑 | 付款金额比对、重复付款、状态判断 |

### 第三层：交易关键链路（按需）

| 文件 | 行数 | 作用 |
|---|---|---|
| `runtime-app/runtime/cinema-anchor.mjs` | 315 | 影院识别、城市校验、识别冲突处理 |
| `runtime-app/runtime/order-card-confirmation.mjs` | 139 | 「我已拍下」订单卡 → 购买确认、备选方案 |
| `runtime-app/runtime/submitted-order-binding.mjs` | 41 | 拍下后绑单的授权条件（同一轮、官方读取证明等） |
| `runtime-app/runtime/paid-order-anchor.mjs` | 37 | 付款后按金额自动绑定订单↔报价 |
| `runtime-app/runtime/quote-send-history.mjs` | 80 | 报价发送前的授权复核（上下文是否变化、人工是否优先） |
| `runtime-app/runtime/human-terms-boundary.mjs` | 79 | 人工就价格表过态时让位 |
| `runtime-app/runtime/inquiry-probe-policy.mjs` | 54 | W+ 价探针（核价前置） |
| `runtime-app/runtime/ledger.mjs` | 142 | 账本快照组装（订单/报价/操作） |
| `plugin/reprice.mjs` | 254 | 闲鱼改价实现（调平台接口 + 回读） |
| `plugin/order-event.mjs` | 122 | 订单读取（官方接口 + 证据链） |
| `plugin/execute-command.mjs` | 38 | 命令执行入口 |

### 第四层：话术与展示

| 文件 | 行数 | 作用 |
|---|---|---|
| `runtime-app/runtime/delivery.mjs` | 20 | 报价文本格式 |
| `runtime-app/runtime/customer-facing-reply.mjs` | 90 | 对买家的话术规则 |
| `console/public/web/records-pages.js` | - | 记录页（订单/报价/成本/利润） |

---

## 六、九个必须理解的概念

### 1. 事件 → 命令 → 回执

```
events（进）→ 运行时 → commands（出）→ 插件执行 → receipt（结果）
```

任何“发出去的东西”都是 command，状态：`pending → running → succeeded/failed/cancelled`。
失败原因在 `receipt.diagnostic` 里（如 `authorization_code`）。

### 2. 工具循环（模型的动作空间）

模型不是自由写代码，只能调注册的工具。工具在 `customer.mjs` 的 `definitions[]`（约 495-520 行）定义，实现是同一文件里的大 `switch`（520 行之后）。

主要工具：

```
识图      recognize_screenshot / inspect_inquiry_image / read_image_fallback
影院      map_wanda_cinema / find_wanda_show / list_wanda_shows / select_wanda_show
座位      query_wanda_seats
核价      quote_selected_seats / quote_wanda_inquiry / query_liangpiao
方案      prepare_offer / select_map_option
确认      confirm_offer
订单      read_order / bind_order / request_reprice
需求      update_request / read_current_request / start_new_inquiry
其他      suppress_unrelated_reply
```

### 3. 核价三件套（万达路线必须按顺序）

```
1. 影院映射  map_wanda_cinema   → wanda_cinema_id
2. 场次绑定  select_wanda_show  → showtime_id
3. 座位与价  query_wanda_seats → quote_selected_seats → 报价
```

缺任何一环都出不了价：价格和座位都挂在 `showtime_id` 上。

### 4. 探针（probe）

W+ 会员活动价需要通过“探针”请求价格，探针有状态：
`pending / unknown / price_ready / resolved / failed / cancelled`。
其他探针 pending 不再永久阻断报价（只等“本请求自己的探针”）。

### 5. 购买确认（confirmation）

```
state.confirmation = {
  purchase_confirmed, offer_id, option, bound_order_id,
  confirmation_mode, message_id
}
```

建立方式：买家明确说买/拍下/要求改价 → `confirm_offer`（内部会校验购买证据）。
买家明确反悔 → 清空，不会被后续消息恢复。

### 6. 绑单（order_links）

**绑定是交易的起点**：没有 `order_links`，就没有“这笔订单对应哪份报价”，也就无法改价、无法算利润。

绑定的三条路径：

```
1. bind_order 工具（买家拍下卡片时）
2. 付款后按金额自动绑定（paid-order-anchor.mjs）
3. 人工在控制台绑定
```

### 7. 改价授权（request_reprice）

```
前置：已送达报价 + 有效购买确认 + 已绑定待付款订单 + 金额一致 + 未付款
执行：插件 orders.changePrice(order_id, {priceFee})
回读：读订单确认金额已变
```

### 8. 账本快照（ledger）

每轮结束把 `state` 组装成快照发布到账本库，控制台读的就是它。
发布是异步的（250ms 一次），积压时会滞后——**看到数据旧，先查 `ledger_sync` 的 `generation/synced`**。

### 9. 守卫错误码（系统在哪些地方拦人）

常见码与含义：

```
EXPLICIT_SEATS_REQUIRED        报价座位与需求不一致
BUYER_SEATS_REQUIRED           没有明确座位（良票）
SCREENSHOT_CITY_UNVERIFIED     截图影院名截断且城市未定
CINEMA_DIRECTORY_CONFLICT      影院目录与需求不一致
CINEMA_CONFLICT_ORDER_REVIEW   影院冲突（现在只提示，不锁会话）
INQUIRY_EVIDENCE_REFERENCE_INVALID  识别引用不对应当前任务
ALTERNATIVE_SELECTION_REQUIRED 多方案未选择（单方案已放宽）
PURCHASE_CONFIRMATION_REQUIRED 缺少有效购买确认
OFFER_NOT_CONFIRMABLE          报价未送达
AFTER_SALE_REVIEW_REQUIRED     已付款/售后中不许重新报价
ORDER_OBSERVATION_ONLY         绑单必须发生在订单卡那一轮
QUOTE_SEND_CONTEXT_CHANGED     报价发送前上下文变了
MANUAL_TERMS_PRIORITY          人工话术优先
NEWER_BUYER_MESSAGE            买家又发了消息（已放宽：不再作废报价）
REPEATED_FAILED_CALL           相同参数重复失败（已放宽：证据变化可重试）
PROBE_CLEANUP_PENDING          旧探针未清理
```

---

## 七、想改行为，改哪里

| 想改什么 | 改哪里 |
|---|---|
| Agent 行为准则/口吻/边界 | `customer.mjs` 的 `buildCustomerPolicy`(186) |
| 能调哪些工具、工具参数 | `customer.mjs` 的 `definitions[]`(495-520) |
| 某个工具的具体逻辑 | `customer.mjs` 工具 switch（520 行以后） |
| 影院识别/城市校验 | `cinema-anchor.mjs` |
| 报价发送前是否允许 | `quote-send-history.mjs` |
| 人工优先逻辑 | `human-terms-boundary.mjs` |
| 绑单条件 | `submitted-order-binding.mjs` / `paid-order-anchor.mjs` |
| 改价怎么调平台 | `plugin/reprice.mjs` |
| 对买家的话术 | `customer-facing-reply.mjs` / `delivery.mjs` |
| 定价规则 | 控制台「报价规则」页（存配置，运行时读 `shop_rule_engine`） |

---

## 八、迁移到新 Agent 的建议顺序

```
第 1 步：最小闭环
  webhook 收消息 → 存事件 → 调模型 → 发回复
  参考：plugin/server.mjs 的轮询 + service.mjs 的 processOne

第 2 步：状态与命令
  会话状态机（sessions.state）+ 出站命令（commands）+ 回执
  参考：store.mjs、service.mjs 的 receipt 处理

第 3 步：工具化业务能力
  把“查影院/查场次/查座位/核价/确认/绑单/改价”做成工具
  参考：customer.mjs 的 definitions + switch

第 4 步：加交易保护
  金额一致、报价送达、已付款不改价、授权复核
  参考：channel-purchase.mjs、quote-send-history.mjs

第 5 步：账本与运营
  快照发布、成本利润、控制台
  参考：ledger.mjs、store.mjs 的 ledgerSnapshot
```

**先做第 1-2 步跑通链路，再加第 3 步的业务工具，最后补第 4-5 步。** 不要一开始就把所有守卫抄过去——先让正常流程能走完。

---

## 九、常见坑（都是实际踩过的）

```
1. 改了 JS 必须重启运行时；改 Python 不用重启
2. 运行时有约 1-3 分钟启动时间（数据库大时更久），启动期间不回消息
3. 账本发布有滞后，控制台看到的不是实时数据
4. 报价、绑单、改价是两条不同的链路：报价成功 ≠ 能改价
5. 多方案报价（A/B/C）会要求买家先选，否则绑单被拒
6. 订单卡「我已拍下」只在那一轮可以绑单，错过需要重开
7. 会话里只要出现过人工价格表态，自动报价会被让位（同一次询价内）
8. 一键重启全部服务会导致“回复延迟/丢消息”，上线挑低峰
```

---

## 十、快速定位问题

```
谁在处理这个买家？
  SELECT scope FROM sessions WHERE identity LIKE '%buyer_id%';

他这轮做了什么？
  SELECT datetime(at/1000,'unixepoch','+8 hours'), json_extract(event,'$.type'), json_extract(event,'$.name'),
         json_extract(event,'$.result.status'), json_extract(event,'$.result.code')
  FROM trace WHERE scope=? ORDER BY at DESC LIMIT 20;

卡在哪条限制？
  SELECT json_extract(receipt,'$.code'), json_extract(receipt,'$.diagnostic.authorization_code')
  FROM commands WHERE status='failed' AND created > ...

账本为什么没更新？
  SELECT generation, synced FROM ledger_sync WHERE scope=?;

服务是否活着？
  systemctl is-active ticket-agent-plugin customer-agent-runtime agent-console
```
