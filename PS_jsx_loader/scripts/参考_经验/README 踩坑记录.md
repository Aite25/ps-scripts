# 踩坑记录 —— 只写「不能这么做」

> **成功的写法不用看文档 —— 直接看 `scripts\` 里的代码就行。**
> 本文记录的是**试过但不行**的做法、**实际的报错**、以及**为什么不行**。
>
> 目的：让下一个 agent（或我自己换电脑后）**不要重走这些弯路**。
> 环境：Photoshop 2023 (24.x) / After Effects 2024 / Windows / CEP 面板。

---

## 一、烘焙（烤像素）

### ✗ `layer.rasterize()` —— 会把图毁掉

```js
layer.rasterize(RasterizeType.SHAPELAYER);    // 对"纯色填充层"在这台 PS 上直接失败
layer.rasterize(RasterizeType.FILLCONTENT);   // 兜底"成功"了，但结果是错的
```

**实测结果**：`FILLCONTENT` 只把**填充色**变成像素，**矢量蒙版原封不动留着**
→ 画面变成「整幅纯色 + 一个矢量蒙版」
→ 差值最深 **90/255**、非零像素 **372 万** —— 图彻底废了。

**教训**：兜底链不能随便往下掉。掉到 `FILLCONTENT` 是"看似成功、结果错"
—— 比直接报错更危险，因为日志里全是 ✔。

### ✗ 对 `LayerSet` 调 `.rasterize()`

**文件夹没有 `rasterize()`** —— 组上的矢量蒙版**做不到**烘焙。
只能在统计里报出来，别想着处理。

### ✗ 烘焙后还原 `opacity` / `fillOpacity`

合并已经把不透明度算进像素了，再还原一次 = **乘两遍**
（50% 的层会变成 25%）。

**只还原**：`blendMode` / `name` / `visible` / `grouped`。

---

## 二、图层对象与序号

### ✗ 在整棵文档树里按 `itemIndex` 找图层

```js
function layerByIndex(root, index) {
    for (...) { if (L.itemIndex === index) return L;   // ✗ 撞号
                if (isSet) recurse... }
}
```

**`itemIndex` 是"该层在**父级**里的序号"** —— 不同文件夹会有相同的序号，
递归查找会**先命中别的文件夹里的层**。

**实际后果**（本项目真实踩到）：
合并后名字被改成**别的图层**的名字 ✗、混合模式也是别人的 ✗。

✗ 表现：日志里 `主要图层：「 矢量智能对象 拷贝」` —— 那是**上面那层**，
不是基底 ✗。

### ✗ 以为 `itemIndex` 越大越靠下

**实际是越大越靠上**：

```
itemIndex=21   「矢量智能对象 拷贝」   ← 上面的剪贴层
itemIndex=20   「 endfield」          ← 下面的基底
```

→ **"最下面那层（基底）= `itemIndex` 最小"**。

这个方向极容易搞反，我第一次就写反了（取 max），结果名字改成了上面那层。

### ✗ 合并/删除图层后继续用旧的图层对象

```js
var a = doc.layers[0], b = doc.layers[1];
a.merge();
b.name;      // ✗ 返回 "?"（悬空引用）
b.merge();   // ✗ 报「命令"选择"当前不可用」
```

**表现**：日志里出现 `应用层「?」` ✗ —— 名字变成问号就是对象失效了。

**✔ 正确**：先做纯数据快照（`id` / `name` / `grouped`），
每步 `findById(doc, id)` 现查。

### ✗ `ActionReference.getIdentifier()` 取图层 id

```js
var lst = desc.getList(stringIDToTypeID("targetLayers"));
lst.getReference(i).getIdentifier();   // ✗ 返回 -1
```

**对 `targetLayers` 完全不可用**。只能拿 `getIndex()`（父级内序号）。

---

## 三、选区与合并（最惨的一块）

### ✗ 用 ActionManager 的 `slct` 建多层选区 —— 5 种写法全失败

目标：选 id `[20, 21]`，期望 `targetLayers.count === 2`。

| # | 写法 | 实际结果 |
|---|---|---|
| A | `putEnumerated("Lyr ","Ordn","Trgt")` + `putReference("null")` + `putList("Lyr ",list)` | **只选中 1 层**（列表被静默忽略） |
| D | 同 A，目标改 `putEnumerated("Dcmn",...)`（文档） | **只选中 1 层** |
| E | `putClass("Dcmn")` + `putList("Lyr ",list)` | ✗ `命令"选择"当前不可用` |
| F | `putClass("Lyr ")` + `putList("Lyr ",list)` | ✗ `命令"选择"当前不可用` |
| B | `putList("null", list)`（无目标引用） | ✗ `命令"选择"当前不可用` |

**跨场景完全一致**：顶层图层 ✗、文件夹内图层 ✗、剪贴层+基底 ✗ —— 结果一模一样。
→ **与"是否在文件夹里""是不是剪贴层""是不是智能对象"全都无关**。

**结论**：这个环境下 **脚本建不出多层选区**，多选只能由人手完成（Ctrl+点击）。

**直接后果**：**"脚本自动分组并合并多组"这个需求无法在纯脚本里实现**。

### ✗ `ActionReference.putList` —— 方法根本不存在

```js
var ref = new ActionReference();
ref.putList(charIDToTypeID("Lyr "), list);   // ✗ 运行时：ref.putList 不是函数
```

**`putList` 只在 `ActionDescriptor` 上有。**
`ActionReference` 可用的只有 `putIdentifier / putIndex / putName / putEnumerated / putProperty / putClass / putOffset`。

**这个错误特别坑**：它在第一个测试就抛错 -> 被 `runScript` 静默吞掉
-> 表现为「点了完全没反应、也没日志」✗。

### ✗ 空描述符调 `Mrg2`（想当"合并向下"）

```js
executeAction(charIDToTypeID("Mrg2"), new ActionDescriptor(), DialogModes.NO);
```

在**没有真实多选**的情况下 ✗ → `命令"合并图层"当前不可用`。

**`Mrg2` 的语义**：
- **人手已选 ≥2 层** -> 合并图层 ✔
- **只选中 1 层** -> 报错 ✗（合并图层至少 2 层）
- **选中单个 `LayerSet`** -> 合并组 ✔

### ✗ `ArtLayer.merge()` 做"逐层合并" —— 会吞掉无关图层

实测（选中 4 组、每组 2 层）：

```
—— 组1 ——  L.merge() 成功
   · 结果层 id(1791) 不是应用层 id(1790)      ← 没保留下面那层，生成了新层
—— 组2 ——  ★ 应用层 id=1788 已经不存在
—— 组3 ——  ★ 应用层 id=1786 已经不存在
—— 组4 ——  ★ 应用层 id=1390 已经不存在
```

**一次 `merge()` 把 6 个无关图层也吃掉了** —— 它**不是**"只并下面那一层"。

→ 这是"多组一次处理"最终失败的**直接原因**，也是最反直觉的一条。

### ✗ 用"`itemIndex` 连续"给剪贴组分组

两个剪贴组在面板里**本来就相邻、序号也连续** ✗
→ 会被错误地并成一组 → 全合成一个图层 ✗。

**✔ 判据只能是 `layer.grouped`**：
`true` = 剪贴层（在上面）；`false` = 应用层（一组到此结束）。

---

## 四、智能对象与对话框

### ✗ 只设 `executeAction` 的 `DialogModes.NO`

```js
executeAction(cT("Mrg2"), new ActionDescriptor(), DialogModes.NO);   // 不够
```

**ExtendScript 的方法**（`layer.merge()` / `layerSet.merge()`）看的是
**`app.displayDialogs`**，不是 `executeAction` 的第三个参数。

**症状**：智能对象参与合并 -> PS 弹"栅格化确认框" -> 脚本里没人点 ->
操作被取消 -> 报 **`用户取消了操作`** ✗。

**✔ 正确**：

```js
var prev = app.displayDialogs;
app.displayDialogs = DialogModes.NO;
try { ...合并... } finally { if (prev !== null) app.displayDialogs = prev; }
```

### ✗ 主动 `rasterize` 智能对象"以防万一"

没必要，而且**会破坏剪贴关系**。合并时 PS 自己会处理。

---

## 五、`suspendHistory`

### ✗ 在 IIFE 里直接传 `"main()"`

```js
(function () {
    function main() { ... }
    doc.suspendHistory("名字", "main()");   // ✗ 全局作用域找不到 main
})();
```

**`suspendHistory` 的第二个参数是【在全局作用域执行】的字符串** —— IIFE 里的函数它看不到。

**症状**：`suspendHistory` 抛错 -> 被 `catch` 捕获 -> 于是"退路"又跑了一遍 `main()`
-> **操作做了两遍**（日志里出现重复的剪贴链）。

**✔ 正确**：`$.global.PSJSX_HOOK = main;` 然后传 `"PSJSX_HOOK()"`。

### ✗ `catch` 里重跑 `main()`

`suspendHistory` 抛错**可能来自内部的 main** ✗ —— 重跑等于**把操作做两遍**
（合并会多吞一层 ✗）。

**✔ 正确**：只有错误信息里明确含 `suspendHistory` 才重试，否则当成真失败。

---

## 六、面板（CEP `index.html`）

### ✗ 用 `location.href = url + "?r=" + Date.now()` 重载面板

```js
location.href = base + "?r=" + Date.now();   // ✗ 面板直接白屏
```

**CEP 加载的是 `file://` 地址** —— 给它拼 query 会让页面**打不开** ✗：

- 面板变**空白**
- **连那个 ⟳ 按钮也没了** -> 只能重启 PS 才恢复

**✗ 也不能**：`location.reload()`（CEP 里拿到的还是缓存那份，点了跟没点一样 ✗）。

**✔ 正确**：就地重建（清状态 -> `loadButtons()`），
或者用「热重载」按钮（注入新的 `<style>`/`<script>` ✗ 不导航 ✗）。

**⚠️ 但"就地重建"加载不了改过的 `index.html`** ✗ ——
新增 HTML 元素时必须**关掉面板再打开**（窗口 > 扩展功能）。

### ✗ 拖拽预览：把蓝框插进 `#btn-container`

```js
container.insertBefore(indicator, row);   // ✗ 抛 NotFoundError
```

**脚本行不是 `#btn-container` 的直接子节点** —— 层级是：

```
#btn-container > .folder-sec > .sec-body > .btn-row
```

`insertBefore` 抛 `NotFoundError` ✗ -> 被外层 `try/catch` 吞掉 ✗ ->
**完全没有预览**（但拖放本身还能工作 ✗）✔ —— 表现为"落点对、就是不显示蓝框"。

### ✗ 每次 `dragover` 都重建蓝框/高亮

`dragover` 频率极高（鼠标一动一次）✗。每次删除+重插一个**普通流里的 22px 元素** ->
整列上下跳 26px ✗ -> 配合 `getBoundingClientRect()` 的**强制重排** ->
浏览器真的会把中间帧画出来 -> **肉眼可见的疯狂闪烁** ✗。

**✔ 正确**：把预览状态算成一个值，**只在值变化时**才写 DOM ✗。

### ✗ 落点判定读取"会被自己推动的布局"

蓝框插入会推走内容 26px ✗ -> "光标下面是哪一行/哪个文件夹"每帧都在变 ✗ ->
目标在相邻两块之间**反复横跳** ✗ -> 闪烁。

**✔ 正确**：拖拽开始时**冻结几何**，判定只用「光标位置 + 冻结坐标」（纯函数 ✗）。

### ✗ 判定分散在行 handler 里

文件夹标题行有自己的 handler ✗、脚本行有自己的 handler ✗、**两者之间的空隙没人管** ✗
-> 光标在边界来回压就闪 ✗。

**✔ 正确**：统一在**容器级** `dragover` 判定，覆盖"标题行 / 空隙 / 脚本行"。

### ✗ 预览用一套数据、落点用另一套

预览用冻结几何、`drop` 里却用实时 `getBoundingClientRect()`
-> **"蓝框显示在上面，松手却落在下面"** ✗。

### ✗ 每帧调 `document.elementFromPoint()`

`dragover` 里调它会**强制布局 + 做命中测试** ✗ —— 是能踩到的最贵的一步。
**先用缓存的数据判断"要不要处理"，不需要就立即 return** ✗。

### ✗ 每帧调 `scrollParent()`（内部是 `getComputedStyle` 遍历）

拖拽期间缓存滚动容器和视口高度即可 ✗。

### ✗ 展开文件夹时行宽变化

滚动条"按需出现" ✗ -> 占了 10px -> 行宽在展开那一刻变化 ✗。

**✔ 正确**：给根元素强制 `overflow-y: scroll`（永远预留滚动条位置 ✗）。

### ✗ 面板里"跨文件夹移动脚本"

面板只改**显示顺序**（`localStorage`），**不会挪磁盘文件** ✗ ->
下一次重绘就按文件路径归位 -> 看起来像"没反应"✗。

**✔ 正确**：同文件夹内重排；跨文件夹直接不给预览、松手不动。

### ⚠️ 面板缓存 `index.html` 在内存里

改完 `index.html` 后，**点 ⟳ 没用** ✗ —— 必须用「热重载」或重开面板。

---

## 七、AE 端

### ✗ 一次性导入多个 PSD 再统一应用指令

`ae_lib 引擎`**纯按名字**定位合成/图层 ✗：

```js
folder.item(i).name === name
```

→ 多个 PSD 有同名图层组时会生成重名合成 ✗ -> AE 自动改名成 `名字 2` ✗ ->
JSON 里写的是 `名字` -> **永远对不上** ✗；
即使没改名，也会把 **A 的样式应用到 B 的合成**上 ✗。

**✔ 正确**：**导入一个 -> 立刻应用 -> 再下一个**（串行 ✗）。

### ✗ 逐文件弹窗（批量调用）

引擎结尾有 `alert(汇总)` ✗ -> 批量 N 个文件就是 **N 个模态框** ✗ -> 没法用。

**✔ 正确**：加 `$.global.AE_HANDOFF_QUIET` 静默开关（同时把主报告从桌面改到 `%TEMP%` ✗，
否则桌面会被 N 个报告堆满 ✗）。

---

## 八、窗口定位

### ✗ 用 vbs / PowerShell 探测屏幕

每次 `.show()` 都可能重启探测 ✗ -> **PS 疯狂闪烁** ✗。

**✔ 正确**：**只读一个手工写的文件** `%TEMP%\psjsx_screen_manual.txt`（`left,top,width,height`）。
没有这个文件就按系统默认位置 ✗ —— 不做任何探测。

### ✗ 指望 `alert()` / `confirm()` 定位

它们是**系统对话框** ✗ —— 位置**改不了** ✗，永远在主屏 ✗。
要定位就必须用 `new Window("dialog")` 自绘 ✗。

### ✗ 所有弹窗都用同一个纵向位置

批量的**运行器进度条**（ps 00 / ps 00_single）和**子步骤进度条**会**互相盖住** ✗。

**✔ 正确**：分层 —— 运行器上 1/3 ✗、子步骤下 1/3 ✗、独立工具靠右偏上 ✗。

---

## 九、编码与语法

### ✗ ES6 语法 / `JSON.*` / 数组高阶方法

ExtendScript 是 **ES3** ✗：

```
const / let / 箭头 / class / 模板字符串   ✗
JSON.parse / JSON.stringify             ✗
arr.forEach / map / filter / some / indexOf  ✗
str.trim()                              ✗
```

**替代**：`for` 循环、手写 `contains`/`trim`、用 `$.global` 传对象。

### ⚠️ 编码必须 UTF-8 **无 BOM** + CRLF

和项目里现有 `.jsx` 保持一致 ✗（有 BOM 可能被 ExtendScript 当内容 ✗）。

---

## 十、调试

### ✗ 假设"设置生效了"

本项目的最大教训 ✗：我一直**以为** `slct` 选上了 2 层 ✗ ——
加了 `targetLayers.count` 自检才发现**一直是 1 层** ✗。
后面的所有失败（合并图层不可用 / 只合了一个 / 名字错 ✗）**都源于这个没验证的假设** ✗。

**✔ 正确**：看不到的现象一律"**读回**"验证 ——
选了几层读 `targetLayers.count` ✗、合并了几层比对 id 集合 ✗、设置生效没设完立刻读 ✗。

### ✗ 靠 `console.log` 调试

CEP 面板的 `console` 看不到 ✗。一切诊断必须**写文件**或**弹窗**。

### ✗ 没有顶层 `try/catch`

CEP 的 `runScript` 会**静默吞掉异常** ✗ -> 表现为"点了没反应" ✗，
连日志都没有 ✗（本项目实际发生过：`ref.putList 不是函数` 就是这样被吞的 ✗）。

**✔ 正确**：顶层 `try/catch` + **行号** + 弹窗 + 写日志；
复杂脚本再加**启动探针**（一进来就写 `%TEMP%\xxx_probe.txt`）✗ ——
能区分"没跑起来"和"跑起来后中断"✗。

### ⚠️ PS 那句报错的真面目

> **"发生了常规 Photoshop 错误。该功能可能无法在这个版本的 Photoshop 中使用。"**

**几乎从来不是版本问题** ✗。实测它对应过：

- `slct` / `Mrg2` 的**参数构造错误**
- `Mrg2` 在 **<2 层**时被调用
- **空 `ActionDescriptor`** 执行 `Mrg2`
- **图层对象已失效**

**排查顺序**：查参数 ✗ → 查对象是否有效 ✗ —— 别去怀疑 PS 版本 ✗。

---

## 十一、其它零碎

### ✗ 往桌面写文件

用户明确要求**不要**。备份/临时产物一律放 `%TEMP%`。

### ✗ 在 `Program Files` 下新建文件

需要管理员权限 ✗。能**改**已有文件 ✗，**不能新建** ✗ -> 备份要放 `%TEMP%`。

### ✗ 以为 `ps 07` 的 JSON 文件名是 `_ae指令.json`

实际是 **`<文档名>_ae.json`**（输出到**文档同级**）✗。

### ⚠️ `node --check` 不认 `.jsx` 扩展名

要复制成 `.js` 再 check ✗。
另外 `#target photoshop` 这行会让 Node 报语法错 ✗ —— 校验前先**剥掉所有以 `#` 开头的行** ✗。

---

## 十二、一句话总结每条

| 坑 | 一句话 |
|---|---|
| `rasterize()` | 会毁图，用空对象合并 |
| `itemIndex` | 越大越靠上，且只在父级内有效 |
| 图层对象 | 操作后失效，用 id 快照 + 现查 |
| `slct` 多选 | 这个环境建不出来，只能人手选 |
| `putList` | 只在 `ActionDescriptor` 上 |
| `ArtLayer.merge()` | 会吞掉无关层，别用 |
| 分组 | 只认 `grouped`，不认序号连续 |
| 智能对象 | 要关 `app.displayDialogs` |
| `suspendHistory` | 入口必须挂 `$.global`，失败别重跑 |
| 面板重载 | 不要导航，会白屏 |
| 拖拽预览 | 父节点要对、状态没变就别动 DOM、判定要用冻结几何 |
| AE 多文件 | 必须串行导入 |
| 窗口位置 | 读手册文件，不做探测；分三层 |
| 报错信息 | "可能不支持此版本" = 参数错了 |
| 调试 | 先读回验证，别靠假设 |

---

## 十三、蒙版：图层合并 vs 文件夹合并（重要区分）

### 结论速查

| 蒙版类型 | 「合并图层」（多选多个 ArtLayer） | 「合并组」（选中一个 LayerSet） |
|---|---|---|
| 无蒙版 | ✔ | ✔ |
| **像素蒙版**（图层蒙版） | ✔ | ✔ 应该也没问题 |
| **矢量蒙版** | ✔ **PS 自己会光栅化** | ✗ **必失败** |

### ✗ 「合并组」遇到矢量蒙版 = 内部错误

实测（文件夹 组 7872，带矢量蒙版）：

`
第 1 步：拍平文件夹（只选文件夹 -> Mrg2）…
  Mrg2 拍平失败：错误: … - 不能完成命令，因为程序错误。
  退路 merge() 也失败：错误: 内部错误
★ 拍平文件夹失败（Mrg2 与 merge() 都没成）
`

**同期实测**：换成**无蒙版**的文件夹，同一段代码 ✔ 成功。
→ 蒙版（尤其矢量蒙版）就是分水岭。

**为什么**：

- **「合并图层」** 只需把 A 层像素合成到 B 层上 → 蒙版在合成时被应用 ✔ → **不需要单独处理蒙版**
- **「合并组」** 要把整组的【显示结果】烤成一层 → 组上的蒙版**必须先烘焙** ✗
  - 像素蒙版能烘 ✔
  - **矢量蒙版烘不了** ✗ → 内部错误

### ✔ 「合并图层」对两种蒙版都正常

实测（endfield，**自带图层蒙版**，上方是**矢量智能对象**剪贴层）：

`
主要图层（itemIndex 最小 = 最下面 = 剪贴蒙版依附的基底）：「 endfield」　itemIndex=20
选区共 2 层，将执行合并（= Ctrl+E）
  OK 合并执行成功
  OK 名字已还原：「 endfield」
  OK 混合模式已还原：BlendMode.NORMAL
`

→ **带蒙版的图层 + 智能对象剪贴层，合并完全正常** ✔

### 怎么判断文件夹有没有蒙版、是哪种

**⚠️ layer.layerMask 属性不可靠** —— 对带蒙版的 LayerSet 也可能返回 alse（实测）。

**✔ 用描述符读**：

`js
var ref = new ActionReference();
ref.putEnumerated(charIDToTypeID("Lyr "), charIDToTypeID("Ordn"), charIDToTypeID("Trgt"));
var d = executeActionGet(ref);

var hasPixelMask  = d.hasKey(stringIDToTypeID("hasUserMask"));    // 像素蒙版
var hasVectorMask = d.hasKey(stringIDToTypeID("hasVectorMask"));  // ★ 矢量蒙版
`

**实测输出**（出问题的那个文件夹）：

`
layerMask 是否存在：false
  描述符里：hasUserMask=true　hasVectorMask=true     ← 有矢量蒙版
`

### ✗ 矢量蒙版无法载入为选区

想用"蒙版 → 选区 → 通道 → 载回"的套路（给合并后的图层重建蒙版）时：

`
--- 把蒙版载入为选区（setd / fsel / Chnl / Msk ）---
  ★ 失败：… 命令"设置"当前不可用。
`

**两个原因叠加**：

1. 那次调用里 
ull 指向了 Chnl/Chnl/fsel ✗ —— 应该是 Chnl/Chnl/Msk 
2. 更根本的：**矢量蒙版不是像素通道**，**载不进选区** ✗

→ **"存通道再还原蒙版"这条路只适用于像素蒙版** ✗

### 处理建议

| 情况 | 做法 |
|---|---|
| 图层合并 + 任意蒙版 | **直接用** ✔（无需特殊处理） |
| 文件夹合并 + 无蒙版 / 像素蒙版 | 正常合并 ✔ |
| 文件夹合并 + **矢量蒙版** | **做不到** ✗。要么手动先删/处理蒙版，要么接受放弃这个文件夹 |

**给脚本的忠告**：检测到 hasVectorMask 时，**尽早给出明确提示并中止** ✗ ——
不要让它冲到 Mrg2 去报「内部错误 / 程序错误」（那是误导性的报错 ✗）。

---

## 十四、★ 终极结论：带蒙版的文件夹怎么合并

### 实测：手动多选 + Mrg2 可以合并带【矢量蒙版】的文件夹 ✔

选区：**带矢量蒙版的文件夹（组 7872）+ 它上方的 2 个剪贴层**（3 层）

`
选区：读出 3 项，targetLayers 计数 3
主要图层（最下面那个）：「组 7872」　itemIndex=57
选区共 3 层，将执行合并（= Ctrl+E）
  OK 合并执行成功
  OK 名字已还原：「组 7872」
  · 原模式是【穿透】—— 结果是普通图层，保持【正常】（符合预期）
`

**✔ 合并成功，名字与混合模式都正确还原。**

### 为什么这样就绕过去了

| 操作 | PS 实际执行 | 带矢量蒙版 |
|---|---|---|
| 只选文件夹 → Mrg2 | **「合并组」** | ✗ 内部错误 / 命令不可用 |
| **多选（文件夹 + 别的层）→ Mrg2** | **「合并图层」** | ✔ **成功** |

**「合并图层」不需要烘焙"组的显示结果"** ✔ —— 它只是把这些对象合成一层 ✗
→ 蒙版在合成过程中被正常应用 ✗ → 不触发"合并组"对矢量蒙版的限制 ✔ ✔

### 所以正确的工作流程

`
想要合并"文件夹 + 上方剪贴层"（不管有没有蒙版）：

1. 图层面板里手动多选：
     · 那个文件夹
     · 它上方要一起合并的剪贴层
   （≥2 层，面板里多行高亮）
2. 跑 ps 连同上方图层合并.jsx
3. 结果：
     合成一层
     名字 = 该文件夹的名字
     混合模式 = 该文件夹的混合模式（穿透 → 正常）
`

### 关于 ps 合并文件夹及其上方剪贴层.jsx

**这个脚本对带蒙版的文件夹用不了** ✗ —— 因为它"只选文件夹"✗ 就执行 Mrg2 ✗，
走的是**「合并组」**那条路 ✗ ✔

**建议**：

- **无蒙版文件夹** → 它仍可用 ✔（省一次手动多选 ✗）
- **有蒙版文件夹** → **改用 ps 连同上方图层合并** ✔（手动多选 ✗）
- 不要在它里面加重试/兜底 ✗ —— 重试会增加 LayerSet.merge() ✗、逐层 merge() ✗ 这些**更危险**的路径 ✗
  （后者会吞掉无关图层 ✗，见第八章）

### 一句话

> **带蒙版的文件夹：手动多选（文件夹 + 上方剪贴层）+ ps 连同上方图层合并 ✔**
> **不要试图用"合并组"那条路** ✗（矢量蒙版会卡死它 ✗）

---

## 十五、★★★ 更正：脚本【可以】建多层选区 ★★★

**前面第二/三章的结论（slct 五种写法全失败 → 脚本无法多选）是错的** ✗
**正确写法来自用户笔记，实测可用** ✔

### ✔ 正确写法：一次 slct，同一 ActionReference 上连续 putIndex，并带 MkVs=false

`js
function selectManyInOneCall(indexList) {          // indexList = itemIndex 数组
    var desc = new ActionDescriptor();
    var ref = new ActionReference();
    for (var i = 0; i < indexList.length; i++) {
        ref.putIndex(charIDToTypeID("Lyr "), indexList[i]);   // ★ 同一个 ref 连续 putIndex
    }
    desc.putReference(charIDToTypeID("null"), ref);
    desc.putBoolean(charIDToTypeID("MkVs"), false);           // ★ 必须带
    executeAction(charIDToTypeID("slct"), desc, DialogModes.NO);   // ★ 只调用一次
}
`

**实测**：传 2 个 index -> 	argetLayers.count === 2 ✔

### ✗ 之前为什么全失败

| 我试过的 | 为什么不行 |
|---|---|
| ActionList + putReference + desc.putList("Lyr ", list) | 只选中 1 层（列表被忽略） |
| desc.putList("null", list) | 命令"选择"当前不可用 |
| putClass("Lyr ") / putClass("Dcmn") | 命令"选择"当前不可用 |
| **每层调一次 slct（每次 1 个 putIndex）** | **后一次替换前一次** -> 永远 1 层 |

**关键区别**：**一次调用里放多个 putIndex** ✔ vs **多次调用** ✗

### ★ 配套技巧：只选一个对象时，"造"一个空图层凑数

**场景**：只有一个文件夹（上方没有剪贴层）✗ 且它带矢量蒙版 ✗
-> Mrg2 会走「合并组」-> 「程序错误」

**解法**：**建一个空图层，和文件夹一起选中（2 个对象）** -> 走「合并图层」✔

`js
var emptyL = doc.artLayers.add();
emptyL.move(base, ElementPlacement.PLACEBEFORE);   // ★ 放到文件夹正上方
`

### ⚠ 这一路的三个连环坑（都踩了）

| # | 坑 | 现象 |
|---|---|---|
| 1 | **move(base, PLACEAFTER)** | 落在"组内容之后"-> itemIndex 差 6 层，不在旁边 ✗ |
| 2 | **rtLayers.add() 直接建** | 永远加到**文档根** -> 深层嵌套的文件夹旁边根本没有它 ✗（实测 itemIndex=111 ✗） |
| 3 | **建完图层后 itemIndex 会变** ✗ | 必须**重新读** ase.itemIndex，否则 putIndex 指到别的层 ✗ |
| 4 | **剪贴链重算把空层丢了** ✗ | 重算只收 grouped===true，空层不是剪贴层 ✗ -> 必须**手动补回去** ✔ |

### ✔ 最终可用的完整流程（ps 连同上方图层合并_自动选层.jsx）

`
只选中一个文件夹或图层
 ① 读选区 -> 拿 itemIndex
 ② 找上方剪贴链（grouped===true 且序号连续）
 ③ 若链为空 -> 建空图层 + move(PLACEBEFORE) 到基底上方
 ④ 重新读 base.itemIndex（新建图层会改变序号 ✗）
 ⑤ 补回空图层到 chainIdx
 ⑥ deselect -> selectManyInOneCall([base, ...chain])   ← 一次 slct ✔
 ⑦ 校验 countSelection() === 期望层数（不一致就中止 ✗ 不动图层）
 ⑧ Mrg2 合并
 ⑨ 还原名字/混合模式（穿透 -> 正常）
`

**实测结果**：带矢量蒙版的文件夹 **合并成功** ✔
名字恢复为文件夹名 ✔、混合模式（穿透 -> 正常）✔

### 对前面章节的影响

- 第二章「getIdentifier() 返回 -1」**仍然成立** ✔（用 getIndex()/itemIndex ✔）
- 第三章「5 种写法全失败」**只对那 5 种写法成立** ✔ —— **第六种（本章）可用** ✔
- **"只能人手多选"这个结论作废** ✗ —— 脚本可以 ✔

---

## 十六、⚠ 「合并选中的多个图层」不能用 ctiveLayer.merge()

### ✗ 常见但错误的写法

`js
var selectedLayers = getSelectedLayers();
if (selectedLayers.length > 1) {
    var mergedLayer = doc.activeLayer.merge();   // ★ 错 ✗
}
`

**网上和笔记里常这么写** ✗ —— **但 ctiveLayer.merge() 不是"合并选中的多个图层"** ✗ ✔

### 实测后果

选中 4 组、每组 2 层，对其中一组调 merge()：

`
—— 组1 ——  L.merge() 成功
   · 结果层 id(1791) 不是应用层 id(1790)      ← 没保留下面那层
—— 组2 ——  ★ 应用层 id=1788 已经不存在        ← 被一起吞掉了
—— 组3 ——  ★ 应用层 id=1786 已经不存在
—— 组4 ——  ★ 应用层 id=1390 已经不存在
`

**一次 merge() 吃掉了 6 个无关图层** ✗ ✔

### ✔ 正确写法

`js
/* 「合并图层」= Ctrl+E，作用在【现有选区】上 */
executeAction(charIDToTypeID("Mrg2"), new ActionDescriptor(), DialogModes.NO);
`

**前提**：选区里必须 ≥2 个对象 ✗（否则报「命令"合并图层"当前不可用」）

### 判断标准

| 想做的事 | 用什么 |
|---|---|
| 合并 **选中的多个** 图层 | executeAction("Mrg2") ✔ |
| 合并 **一个组**（拍平文件夹） | Mrg2（选中该 LayerSet ✗）或 layerSet.merge() |
| 把 **某一层** 并进它下面那层 | **没有安全 API** ✗ —— ArtLayer.merge() 很危险 ✗ |

**结论**：**凡是想"合并多个图层"，一律走 Mrg2 + 真实选区** ✔
"逐层 merge 向下" 这条路在本项目已被证否 ✗ ✔

---

## 十七、AE 侧：图层样式与属性的实测结论（已更正）

> 这一章之前的版本写错过一次：当时在一个**被崩溃污染**的 AE 会话里测，得出"`layer.opacity` 不能读、`setValue` 不能用"的错误结论。
> 重启 AE 后重测，结论如下——**都是可以用的**，前提是会话干净、且满足各自的前提条件。

### ✔ `layer.opacity` 可以读写

```js
layer.opacity = 52.16;          // 写，OK
var v = layer.opacity;          // 读，OK（干净会话里）
// 另一条更稳的路：layer.transform.opacity.value / .setValue(v)
```

### ✔ 加图层样式：`app.executeCommand(9004)` —— 但必须先让目标合成成为 activeItem

```js
/* ✗ 错：只 openInViewer() 不确认 activeItem */
comp.openInViewer();
app.executeCommand(9004);      // 执行了，但 enabled 仍是 false，白做

/* ✔ 对：反复确认 activeItem 就是目标合成 */
var tries = 0;
while (tries < 10) {
    var act = null;
    try { act = app.project.activeItem; } catch (e) {}
    if (act === comp) break;
    try { comp.openInViewer(); } catch (e2) {}
    $.sleep(300);
    tries++;
}
/* 还要只选中目标层 */
for (var i = 1; i <= comp.numLayers; i++) comp.layer(i).selected = false;
layer.selected = true;

app.executeCommand(9004);      // 斜面和浮雕
/* 验证：样式组的 enabled / canSetEnabled 会变成 true */
```

**实测**（19:12，临时合成 + 纯色层）：

```
openInViewer 前 activeItem = (null)
重试 1 次后 activeItem = __active_test   是目标=true
加之前 enabled=false  canSetEnabled=false
executeCommand(9004) ... executed
加之后 enabled=true   canSetEnabled=true      ← 真加上了
```

菜单命令 ID（本机实测可用）：

| 效果 | ID |
|---|---|
| 投影 Drop Shadow | 9000 |
| 内阴影 Inner Shadow | 9001 |
| 内发光 Inner Glow | 9003 |
| **斜面和浮雕 Bevel and Emboss** | **9004** |
| 光泽 Satin | 9005 |
| 颜色叠加 Color Overlay | 9006 |
| 渐变叠加 Gradient Overlay | 9007 |
| 描边 Stroke | 9008 |

### ✔ 设样式参数：`setValue()` 可以，前提是样式已经 enabled

```js
/* ✗ 在 enabled=false 的样式组上 setValue —— 这才是那个 "Object of type Error ..." 的来源 */
if (grp.enabled !== true) return;   // 先拦掉

grp.property("bevelEmboss/blur").setValue(26);            // 大小
grp.property("bevelEmboss/strengthRatio").setValue(168);  // 深度
grp.property("bevelEmboss/softness").setValue(0);         // 柔化
grp.property("bevelEmboss/localLightingAngle").setValue(90);      // 角度
grp.property("bevelEmboss/localLightingAltitude").setValue(30);   // 高度
grp.property("bevelEmboss/highlightOpacity").setValue(50);
grp.property("bevelEmboss/shadowOpacity").setValue(25);
grp.property("bevelEmboss/highlightColor").setValue([1, 1, 1]);
grp.property("bevelEmboss/shadowColor").setValue([0, 0, 0]);
```

### ✗ 仍然不能用：`app.findMenuCommandId()`

调用它会让脚本**无声中断**（不是抛异常，`try/catch` 抓不到，之后一行都不执行）。
所以样式命令只能**写死 ID**，不能靠菜单名查。

### ⚠ 一个必须知道的副作用：桥命令出错会"毒化"会话

用 CEP 桥（`ae-mcp-commands` 文件队列）驱动 AE 时，如果脚本中途抛错，桥开的 `app.beginUndoGroup()` 就没关——
之后**任何写操作**都会报 `Object of type Error found where a Number, Array, or Property is needed`，
**读操作还能用**。遇到这种情况只能重启 AE。

所以：**批量跑用 AE 自己的「文件 > 脚本 > 运行脚本文件」，别用桥**；桥只适合做只读探查。

---

## 十八、★ 那个"看不懂的报错"到底是什么

`
Error: Object of type Error found where a Number, Array, or Property is needed
`

这句话**不是** AE 图层样式坏了，也**不是**属性不可读。它是 ExtendScript **编译期解析不到某个名字**时报的错 —— 而且**连 try/catch 都抓不住**，脚本会直接停掉。

### 最常踩的成因：$.evalFile 的作用域

AE 里 $.evalFile() 是在**调用者的作用域**里跑的：

`js
// ✗ 这样写，库里的 var 只活成"加载它的那个函数"的局部变量
function loadIt() { $.evalFile(File(lib)); }   // AELayerStyles 出了这个函数就没了
loadIt();
AELayerStyles.apply(...);   // -> "Object of type Error found where ..."

// ✔ 库里必须自己挂到 $.global
try { $.global.AELayerStyles = AELayerStyles; } catch (e) {}
`

**排查口诀**：看到这句话，先怀疑"某个名字在当前位置不存在"，不要怀疑 AE 的 API。

---

## 十九、AE 图层样式：能用，但有个"预热"现象

### 结论：pp.executeCommand(9000~9008) 是可以用的

`js
9000 投影 / 9001 内阴影 / 9002 外发光 / 9003 内发光 / 9004 斜面和浮雕
9005 光泽 / 9006 颜色叠加 / 9007 渐变叠加 / 9008 描边
`

前提三条：

1. 目标合成是 pp.project.activeItem（openInViewer() 之后要**读回来确认**）
2. 目标图层是该合成里**唯一选中**的层（先全部 selected=false，再单独置 true）
3. **AE 的命令注册表已经"预热"过**

### ⚠ 预热现象（2026-11-30 实测，别忽略）

- 某个时刻起，executeCommand **全部无效**：空工程、新建合成、新建纯色层、10 次重试（每次隔 700ms）+ 2.5 秒初始等待，enabled 始终 alse
- **不是**时序问题、**不是**桥的问题（直接从 AE 菜单跑脚本同样失败）、**重启 AE 也没恢复**
- 后来用 AE工具\ae_lib 图层样式.jsx 的 AELayerStyles.apply() 走了一遍 —— **第一次就成功**，之后所有 executeCommand 立刻恢复正常
- 同一天里还出现过一次"莫名其妙成功一次"（19:12:57），脚本与失败版本逐字相同

**处理办法**：样式统一走 AE工具\ae_lib 图层样式.jsx，不要自己写 executeCommand。

`js
$.evalFile(File(".../AE工具/ae_lib 图层样式.jsx"));
var res = AELayerStyles.apply(layer, "bevelEmboss", {
    size: 26, depth: 168, soften: 0, angle: 90, altitude: 30,
    highlightOpacity: 50, shadowOpacity: 25
});
// res.ok / res.via（"已开启" | "属性" | "菜单命令"）/ res.applied / res.errors
`

它已经把上面三条前提、3 次重试、参数别名、颜色 #RRGGBB -> [r,g,b,a]、
选中状态保存/恢复、回读验证全做掉了。

### 参数只能"样式已启用"之后再设

canSetEnabled=false 时对参数 setValue 会崩。顺序必须是：

`
先让样式 enabled=true  →  再 setValue 参数  →  回读确认
`

### 一个反直觉的坑：executeCommand 会把参数重置成默认值

实测：投影 size 设成 30 之后再跑一次 9000，size 变回 5。
所以**已经开着的样式绝不能再跑命令**，pply() 里是靠 grp.enabled === true 提前返回挡住的。

---

## 二十、PSD 导入别用脚本

pp.project.importFile(io) 导入 100MB+ 的多层 PSD 会直接失败（报上面那句看不懂的错，items 不变），
大概率是弹了导入选项对话框把脚本卡住。

**用手动导入**：文件 > 导入 > 文件… → 导入种类选「合成 - 保留图层大小」。

---

## 二十一、★ 图层样式命令"时灵时不灵"—— 目前只能这么对付

这是 2026-11-30 折腾最久的一个坑。**先给结论：这不是代码问题，也不是"必须先预热"，而是 AE 会话的问题，成因尚未定位。**
> ✅ **2026-12-02 已查清**：真正的成因是「图层样式子菜单是懒加载的」。
> 详细机制、两条绕过办法（.ffx 预设 / Win32 划开菜单）见
> **《AE 图层样式初始化绕过.md》**（同目录）。
> 一句话：**不需要加样式，只要让「图层 > 图层样式」子菜单显示过一次**，executeCommand 就全都能用。

### 证据（同一天，同一台机器，同一份代码）

| 时间 | 场景 | 结果 |
|---|---|---|
| 19:43–19:45 | 另一路会话，桥，**全新合成 + 全新图层，第一条命令** | ✔ 9000 直接成功，连试 3 个冷启动全成 |
| 19:35 | 重启电脑后，从 AE 菜单直接跑脚本 | ✘ |
| 19:44 | 桥，items=3 的近空工程 | ✘ 9004 重试 10 次全败 |
| 20:11 | 桥，跑 ae08 | ✘ 5 个样式全败 |
| 20:25 | 桥，同一会话 | ✔ 9000~9008 九个全成 |

**同一个会话，10 分钟内从"全败"变成"全成"。**

### 已排除的原因

- ✗ 不是桥：从 AE 菜单跑脚本同样失败过
- ✗ 不是 ae08：干净 AE 里不跑 ae08 一样失败过
- ✗ 不是时序：重试 10 次（间隔 700ms）、初始等待 2.5 秒都试过
- ✗ 不是重启：重启 AE、重启电脑都没解决
- ✗ 不是 activeItem：失败时报告里一直是"✔ 已是目标合成"
- ✗ 不是图层类型：纯色层和预合成层都试过
- ✗ 不是"必须先手动加一次样式"：另一路会话在全新工程里第一条命令就成功，从没手动加过

### 现在的应对办法（不要指望它一定成）

1. **引擎里加了就绪自检** AE_primeStyleCommands：动真格之前先在临时合成上试一次，
   失败就在报告里明写"★★ 样式命令自检失败"，不再让你对着 5 个 0 猜。
2. **失败时的补救顺序**（按实测有效度排）：
   - 在 AE 界面里手动给任意一层加一次图层样式（哪怕马上撤销）
   - 或者手动跑一次 AE工具/ae 图层样式_给选中图层.jsx
   - 再重跑 ae08
3. **跑之前把 AE 切到前台**，别让它在后台。

### 给后来者的建议

如果再做这块，**别花时间在代码里找原因**——先把上面那张表里的场景一个个复现，
确认"这次会话是热的还是冷的"，再决定是改代码还是改操作流程。
判断冷热最快的方法：建一个临时合成 + 纯色层，执行一次 9000，读 enabled。

---
### 补充：两次对照实验（2026-11-30 20:17 / 20:31）

用**逐字相同**的探针脚本做了前后对照，结论：**手动用过一次菜单之后，命令立刻恢复**（2/2 复现）。

`
手动加样式之前：投影组 enabled=false canSetEnabled=false
                executeCommand(9000) → enabled=false        ✘
用户手动给「星星」加一次斜面和浮雕
手动加样式之后：投影组 enabled=false canSetEnabled=false
                executeCommand(9000) → enabled=true canSet=true   ★★ 成功
`

同一会话、同一脚本、相隔不到 1 分钟。

所以**当前可用的操作流程**是：

`
打开 AE → 随便选一层，手动加一次图层样式（加完可以撤销）→ 再跑 ae08
`

⚠ **一处仍然对不上的证据**：另一路会话 19:43 曾在"全新合成 + 全新图层"上
连续 3 次冷启动成功，而当时没有记录到手动加样式的动作。所以上面这条
"需要手动一次"只能算**当前最可靠的经验做法**，不能算已经搞清机理。
如果哪天又出现"手动加了还是不行"，先按 §21 开头那张表把场景记下来再查。

---
## 二十二、containerChain 的语义不统一（必须两边都兜住）

ps 07 写进 JSON 的 containerChain，**有时含目标文件夹自己，有时不含**：

| 目标 | containerChain | 含义 |
|---|---|---|
| 星星 | ["埃塔-精一","星星"] | **含**自己（最后一段 == 目标名） |
| 装饰-光点 | ["埃塔-精一","背景"] | **不含**自己（最后一段是父级） |

所以 AE 侧解析时必须先判断：

`js
var walk = chain.slice(0);
if (walk.length > 0 && walk[walk.length - 1] === nm) walk.pop();   // 最后一段就是目标，容器取前面
// 用 walk 一层层下沉，走到容器后再在【那个合成里】找名字 == nm 的层
`

不判断的后果：星星 会被当成容器再往里钻一层，
样式加到 **星星合成内部**那个也叫「星星」的层上 —— 用户看到的是"样式加错位置、画面变了"。

### 另一个必须注意的：样式记录可能在任意 kind 的 op 上

layerEffects 不只出现在 kind === "folderStyles" 的 op 上，
olderMask 的 op 也会带（	ri_02、组 188 就是这样）。
遍历时应该按「**有 layerEffects 就算**」来收集，而不是按 kind 过滤。

---

## 二十三、批处理里 ps 07 的 JSON 会落在【源目录】、用【源名字】

### 现象

ps 00 跑完，输出目录里有 猛钳-精一_已处理.psd，但**没有** 猛钳-精一_已处理_ae.json。
JSON 跑去哪了？在**源目录**：seperate psd\猛钳-精一_ae.json。

### 原因：批处理的顺序

`
ps 00 主循环
  ├─ runStep(... ps 07 ...)   ← 此刻文档还是【打开的源文件】
  │     ps 07 用 DOC.path + DOC.name 算 JSON 路径
  │     → seperate psd\猛钳-精一_ae.json      （源目录 + 源名字）
  ├─ saveDoc(doc, file)
  │     doc.saveAs(<输出目录>/<源名>_已处理.psb)  ← 这里才换目录、加后缀
  │     （PhotoshopSaveOptions 是 PSD 格式，PS 会把扩展名改回 .psd）
  └─ doc.close()
`

两处不一致：**目录**（源 vs 输出）+ **文件名**（少 _已处理）。

**别怀疑是 ps 07 改坏了** —— 它一直就是"写到文档同级"，只是批处理让"文档同级"在写的那一刻还是源目录。

### 判定证据（很快能查）

- JSON 里的 doc.name 是**源名字**（猛钳-精一.psd，不是 猛钳-精一_已处理.psd）
- JSON 的修改时间比输出 PSD **早 1 秒左右**
- 源目录里能同时找到 N 个 _ae.json，正好对应 N 个源 PSD

### 修复（2026-12-02 已实施）

ps 00 在**跑步骤之前**把目标路径塞进全局：

`js
$.global.PSJSX_AE_JSON_TARGET = outFolderFor(file) + "/" + 源名 + OPTIONS.suffix + "_ae.json";
`

ps 07 优先用它：

`js
var __targetOverride = $.global.PSJSX_AE_JSON_TARGET || "";
if (__targetOverride) dest = File(__targetOverride);
else dest = File(baseDir + "/" + DOC.name去扩展 + "_ae.json");   // 手动单跑时的老逻辑
`

要点：
- 名字规则必须和 destFor() 一致（<源名><后缀>_ae.json），否则还是对不上
- unStep 用 $.evalFile，同一个引擎，$.global 能传过去
- **覆盖模式**（saveMode=overwrite）不设这全局，让 ps 07 按老办法写到源文件旁边
- 每份文件跑完清掉这个全局，别污染下一次（尤其是之后手动单跑）

好处：__AE_JSON 文字层里写的路径也一起对了，不会出现"JSON 搬走了、文字层还指着旧位置"。

### 旧数据的补救

把源目录的 <源名>_ae.json **复制**（别移动）到输出目录、改名 <源名><后缀>_ae.json 即可。
注意别覆盖输出目录里已有的 —— 若已有但比结果 PSD 还旧，那份也可能已经过期，建议对它单独重跑一次 ps 07。

---

## 二十四、ps 06 会攒出「组 2 mask 2 / 3 / 4 / 5」，并且可能把遮罩建错容器（待修）

> 2026-12-02 只读排查，**代码暂未修改**（用户要求先专注 AE 侧，等以后处理别的 PSD 时再修+验证）。

### 现象

1. 同一个文件夹反复跑 ps 06 之后，遮罩层越来越多：组 2 mask、组 2 mask 2、组 2 mask 3…
2. 其中一张跑到了【文档顶层】（AE 里看是主合成里孤零零一层，旁边没有任何 组 2），
   而它本该在 背景 / 主构成线 里、紧贴那个 组 2 上方。

### 根因一：防重复的判断用"完全相等"，而它自己会改名（已确认）

`js
// L422  alreadyHasMaskLayer(folderId, folderName)
var want = folderName + OPTIONS.suffix;          // "组 2 mask"
for (...) {
    if (getId(list[i]) === folderId) return false;
    if (safeName(list[i]) === want) return true; // ← 只认【完全相等】
}
`

可是 ps 06 自己在遇到同名层时会改名成 组 2 mask 2（L287-289 
ameInUse → uniqueLayerName）。
于是**第二次跑的时候**，正上方那张叫 组 2 mask 2，和 组 2 mask 不相等 → 判定"没有" → 再造一张 ✗✗

这就是 mask 2 / 3 / 4 / 5 越攒越多的原因。

**修法（建议）**：把这里改成前缀匹配 —— 和 ae08 里 AE_isMaskForName 一样：
名字等于 <文件夹名> mask，或以 <文件夹名> mask  开头（后面必须跟空格），都算"已经有了"。

### 根因二：遮罩落到了错误容器（怀疑，未完全确认）

ps 06 建层用的是：

`js
// L464 makeMaskLayerAbove：先 selectById(文件夹) → DOM.artLayers.add()
// 依赖"Photoshop 把新层建在活动图层所在容器、紧贴活动图层上方"
`

前提是"活动图层确实等于那个文件夹"。如果 selectById 名义上成功、但活动图层其实落在了别处
（同名文件夹、或选择落在了文档根），新层就会建在**文档根** ✗ —— 实测那张 组 2 mask 2 就躺在
主合成 埃芒加德-精二 的第 2 层，旁边没有任何 组 2。

**修法（建议）**：
1. 建完之后**核验父级**：maskLayer.parent 必须和 olderLayer.parent 是同一个对象（或同一个 id），
   不是就 move 进正确容器；移动失败则计入失败，别静默留着
2. selectById 之后**回读** pp.activeDocument.activeLayer.id === folderId，不等就重选/报错
   （ae08 的 AE_makeActive 就是这套思路，可以照抄）

### 顺带

- ps 06 的日志里已经有"已存在同名图层，改为「组 2 mask 2」"这种提示，说明改名是**预期行为**，
  所以防重复判断也必须按前缀来，两者要配套
- 真正干净的做法还有一个可选方案：开头先清掉**本脚本上次留下**的遮罩层
  （名字匹配 <文件夹名> mask / <文件夹名> mask N + 紧贴文件夹上方 + 关灯），
  再重新生成。但误删风险要评估，先不做。
