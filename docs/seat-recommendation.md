# 座位推荐与座位图

> 买家看到的那句「6排6、5、4座，3张共 97.38 元」和下面那张座位图，
> 都是由**同一份座位表**算出来、画出来的。
> 相关文件：`public/seat-map.js`（111 行，推荐算法 + SVG 渲染）、`offer-image.mjs`（方案 → 图）、`customer.mjs`（调用时机）。

---

## 一、整条链路

```
万达接口返回该场次全部座位
    │  seats: [{seat_id, row, column, coordx, coordy, status, type, wplus_only, ...}]
    ▼
createSeatMap(座位结果, 买家需求, 影院)          public/seat-map.js:8
    │  ① 校验座位表是否完整可用
    │  ② 推断"哪边是银幕"（前排）
    │  ③ 按需求生成推荐方案 A/B/C
    ▼
seat_map = { seats, options[{label,seat_ids,names,quantity,total}], status }
    │
    ├─→ 核价：quote_selected_seats / quote_wanda_inquiry   → 每个方案的真实价格
    └─→ 出图：offerImage(offer, map)                       offer-image.mjs:39
              → renderSeatMapSvg(map)                       public/seat-map.js:74
              → business('rasterize', {svg}) → PNG
              → commands(type='image') 发给买家
```

---

## 二、座位表校验（不可用就不推荐）

`createSeatMap` 先做完整性检查，任一不满足就只返回空方案（`map.status !== 'verified'` 时不生成推荐）：

```
· 每个座位都要有合法坐标（0 ≤ coordx/coordy ≤ 300）
· 坐标 (x,y) 不能重复（防止同一位置两个座位）
· seat_id 唯一且非空
· 有效座位数 == 接口返回总数
```

不完整时宁可“查不到”，也不会给出错误推荐。

---

## 三、推荐算法（逐条）

### 1. 推断排数方向（哪边是前排）

```
按 y 坐标分组 → 每行取排号 → 判断排号是否随 y 递增/递减
递增 → front = min_y；递减 → front = max_y
推不出来 → 不推荐
```

### 2. 推断座位间距（pitch）

```
统计同一行相邻座位的 x 差值，取出现次数最多的值作为 pitch
```

用于判断“是不是真的连座”（防止跨过道）。

### 3. 生成候选组

对每一行、每个起点，取 `quantity` 个连续座位，必须同时满足：

```
· 张数合法：1 ≤ quantity ≤ 6
· 都是同一个区（同一次查询的座位表）
· 座位可售：status === 1
· 座位类型正常：type === 1（非过道/非设备位）
· 连座：相邻座位 x 差 ≈ pitch（跨过道不算连座）
· 会员座偏好：request.seat_preference !== 'any' 时，必须 wplus_only（会员座）
· 买家指定排：request.requested_row 存在时，只保留该排
```

### 4. 打分与排序

```
score = |组内平均 x - 场次中心 x| + |该行 y - 场次中心 y| * 0.2
```

即：**越靠近影厅中心越好**，行方向权重低（0.2），列方向权重高。

排序：score 升序 → 排号靠前 → 座位靠左。

### 5. 分配 A/B/C 并去重

```
按排序结果依次取名 A、B、C…
· 已被前面方案占用的座位跳过
· 最多生成到没有可用组为止
```

### 6. 买家说了座位怎么办

```
request.selected_seats 非空（买家文字说 / 截图明确选座）
→ 不再推荐，直接把买家座位作为方案（label = 'selected'）
```

这就是为什么有时候看不到 A/B/C，只看到“6排15座，1张”。

---

## 四、方案里都存了什么

```javascript
map.options = [{
  label: 'A',
  seat_ids: ['...','...','...'],   // 万达座位ID（出票用）
  names:   ['6排6座','6排5座','6排4座'],
  quantity: 3,
  total_price_cents: null,          // 核价后填
}]
```

核价后每个 option 会带上：

```
quote: { unit_price_cents, total_price_cents, status:'quoted',
         selected_seats:[{seat_id,name,ordinary_member_verified}] }
```

---

## 五、座位图（发出去的那张图）

### 生成条件（`offerImage`）

```
· offer.provider === 'wanda'
· 座位表 status === 'verified' 且未过期（expires_at）
· 每个方案的 seat_ids 数量 == names 数量 == quantity
· 每个 seat_id 都能在座位表里找到同名座位
```

不满足就不出图（只发文字），避免画错位置。

### 图里有什么

```
renderSeatMapSvg(map):
· 每排每座（可售/已售不同颜色）
· 推荐座位高亮（options 或 selected_ids）
· 会员座单独标识
· 价格信息（若 price_only）
```

### 两种模式

| 模式 | 场景 | 图里显示 |
|---|---|---|
| 方案模式 | 推荐 A/B/C | 每个方案用不同标记，下方列出 A/B/C |
| 已选模式 | 买家已指定座位 | 只高亮那几个座位 |

### 发送

```javascript
// service.mjs
if (result.image) {
  const png = await business(identity, 'rasterize', { svg: result.image.svg });
  parts.push({ type:'image', body:{...delivery, png: png.png} });
}
```

文字（报价）+ 图片（座位图）作为两条命令一起发。

---

## 六、常见问题

| 现象 | 原因 |
|---|---|
| 没有 A/B/C，只有“selected” | 买家已明确座位，或截图明确选座 |
| 没有座位图，只有文字 | 座位表未通过校验 / 过期 / 座位ID对不上 |
| 推荐出来的是边角位 | 座位表坐标异常，或该场次中心区域已售 |
| 推荐没有会员座 | `seat_preference` 不为 any 且该排无会员座 |
| 换了张图推荐变了 | 座位表是实时的，售出会改变推荐 |

---

## 七、修改建议

| 想改 | 改哪里 |
|---|---|
| 推荐偏好（靠中间/靠前/会员座） | `public/seat-map.js` 的 score 公式 |
| 最大张数（现在 6） | `createSeatMap` 里 `quantity > 6` 判断 |
| 是否强制会员座 | 需求里的 `seat_preference` |
| 图的样式/配色 | `renderSeatMapSvg` |
| 是否出图 | `offer-image.mjs` 的 `offerImage` 条件 |

注意：座位推荐只影响“推荐哪个”，**不影响价格与出票**——价格来自核价，出票用 `seat_ids`。
