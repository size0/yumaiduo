# 闲鱼 Agent 工具参考

> 工具 = 模型能做的**全部动作**。模型不能写代码、不能直接访问数据库，只能调用下列工具。
> 定义在 `runtime-app/runtime/customer.mjs` 的 `definitions[]`（约 495-520 行），实现在同文件的大 `switch`（520 行之后）。

---

## 一、工具总表（17 个）

| # | 工具 | 作用 | 入参 | 是否改变交易 |
|---|---|---|---|---|
| 1 | `inspect_inquiry_image` | 读本轮询价图（主识别 + 补读） | `supplement_missing?` | 否 |
| 2 | `recognize_screenshot` | 调良票识别当前截图 | — | 否 |
| 3 | `read_image_fallback` | 字段缺失/识别失败时补读原图 | `reason` | 否 |
| 4 | `update_request` | 保存买家需求 | `patchSchema` | 否 |
| 5 | `read_current_request` | 读当前任务/需求/已送达方案/订单 | — | 否 |
| 6 | `merge_inquiry_context` | 新图是补充材料时合并旧上下文 | `context_id, fields[], reason, use_source_image` | 否 |
| 7 | `start_new_inquiry` | 另购：旧单结束后开新询价 | `message_id, reason` | 否 |
| 8 | `map_wanda_cinema` | 影院映射到万达 | `reference?` | 否 |
| 9 | `find_wanda_show` | 查万达影院与场次候选 | — | 否 |
| 10 | `list_wanda_shows` | 按影院 ID 列场次 | — | 否 |
| 11 | `select_wanda_show` | 绑定实际场次 | `showtime_id, reason` | 否 |
| 12 | `query_wanda_seats` | 查实时座位（推荐） | — | 否 |
| 13 | `quote_selected_seats` | 核实座位 W+ 价格并生成报价 | `selected_seats?, map_id?, option?, present_offer?` | 否（只是报价） |
| 14 | `quote_wanda_inquiry` | 一步组合：场次核验+座位+核价 | `showtime_id, reason, recommend_member?` | 否 |
| 15 | `select_map_option` | 买家选 A/B/C 方案后绑定真实座位 | `offer_id, option` | 否 |
| 16 | `prepare_offer` | 把已核实座位/数量/金额存为报价方案 | — | 否 |
| 17 | `confirm_offer` | 记录购买确认（或仅记录选座） | `offer_id, option` | 否（授权依据） |
| 18 | `query_liangpiao` | 良票查询：城市/影院/影片/场次/座位/报价 | `action, keyword?, city_code?, reference?, selected_seats?` | 否 |
| 19 | `read_order` | 只读查当前买家关联订单 | `order_id?` | 否 |
| 20 | `bind_order` | 绑定待付款订单（不改价） | `order_id` | **是**（绑定） |
| 21 | `request_reprice` | 对已绑定订单执行改价 | `offer_id` | **是**（改价） |
| 22 | `suppress_unrelated_reply` | （仅在关闭智能问答时）不回复闲聊 | — | 否 |

> 标"是"的只有两个：`bind_order`、`request_reprice`。其余都是只读或只写本地状态。

---

## 二、典型调用顺序

### A. 截图 → 报价（万达路线，最常见）

```
recognize_screenshot            识别截图（或 inspect_inquiry_image）
update_request                  保存需求（影院/影片/场次/座位/张数）
map_wanda_cinema                影院校验 → 万达影院ID
find_wanda_show                 查场次候选
select_wanda_show               绑定 showtime_id
query_wanda_seats               查实时座位 + 推荐
quote_selected_seats            核价 → 生成报价（可 present_offer 直接发）
```

一步版（Agent 已核对目录时）：

```
quote_wanda_inquiry(showtime_id, reason)   内部完成核验+座位+核价
```

### B. 买家拍下 → 改价

```
read_order                      读订单（确认是待付款）
bind_order                      绑定（写 order_links）
request_reprice                 改价（金额取自报价，服务端复核）
```

买家发「我已拍下，待付款」订单卡时，程序会自动执行后两步（见 `service`/`customer` 的自动化块），模型通常不需要显式调用。

### C. 良票路线（非万达系影院）

```
query_liangpiao(cities)         查城市
query_liangpiao(cinemas)        查影院（得 reference）
query_liangpiao(shows)          查场次
query_liangpiao(seats)          查座位
query_liangpiao(quote)          报价
```

### D. 多方案（A/B/C）

```
quote_selected_seats → 生成带方案的报价并送达
买家选 A
select_map_option(offer_id, 'A')   绑定该方案真实座位
confirm_offer                       购买确认
```

### E. 已付款后买家要再买

```
start_new_inquiry(message_id, reason)   开新询价
→ 回到 A 的流程
```

---

## 三、关键参数说明

### `update_request`（需求补丁）

```
cinema_name   影院名
movie         影片名
date          日期 YYYY-MM-DD
time          时间 HH:mm
hall          影厅
selected_seats 座位数组，如 ["9排21座"]
quantity      张数（正整数）
requested_row 排偏好（买家说"九排"时用）
seat_preference 会员座偏好：member / any
recognition_reference  当前识别结果的引用（可选，用于绑定证据）
```

规则：

- 只保存，不查询
- 买家文字说过的座位视为可核验，可直接保存
- 保存后回读，没写进去会返回 `SEAT_CHANGE_NOT_SAVED`

### `quote_selected_seats`

```
selected_seats  仅可重述"当前已选座位"或"本轮截图明确选座"，不能代买家选座
map_id/option   候选方案核价时传
present_offer   核价成功后直接发送给买家
```

### `query_liangpiao`

```
action: cities | cinemas | movies | shows | seats | quote
keyword / city_code / reference / selected_seats
```

限制：单笔最多 4 张；必须买家明确座位才可报价（`BUYER_SEATS_REQUIRED`）。

### `request_reprice`

```
offer_id   要应用的报价 ID
```

前置（服务端校验，全部满足才执行）：

```
· 报价已送达（status='delivered'）
· 有有效购买确认（purchase_confirmed + offer_id/bound_order_id 匹配）
· 已绑定待付款订单
· 订单未付款、无售后
· 金额与报价一致
· 渠道规则允许（万达店走万达）
```

---

## 四、工具返回的状态约定

```
status: 'success' | 'quoted' | 'verified' | 'candidate' | 'needs_resolution'
      | 'quantity_confirmation' | 'purchase_confirmed' | 'error'
code:   失败时的机器码（见 reading-guide.md 第九节）
summary: 给模型看的一句话说明（多数情况照着它调整即可）
next_actions: 建议的下一步
```

模型应遵循 `summary` / `next_actions`，而不是反复重试同一调用（重复会被 `REPEATED_FAILED_CALL` 拦，除非证据已变化）。

---

## 五、什么情况下不要调用工具

```
· 买家只是闲聊           → 直接回复
· 还没识别出任何信息     → 先识图
· 已付款订单在售后中     → 只核对，不重新报价
· 没有买家明确授权       → 不发报价、不绑单、不改价
```

---

## 六、扩展新工具的建议

1. 在 `definitions[]` 里加 `schema(name, description, paramsSchema)`
2. 在工具 `switch` 里加 `case 'name':{...}`
3. 只做一件事，返回值带上 `status` / `code` / `summary`
4. 涉及交易的必须走 `capabilities.*`（由 service 注入的受控能力），不要直接调平台接口
5. 新工具若会改 state，记得 `await save()` 或依赖框架自动保存
