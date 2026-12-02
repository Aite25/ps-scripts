# AE 图层样式"首次要手动点一次"到底怎么绕开

> 2026-12-02 从改过的 `ae_lib 引擎_应用AE指令.jsx`（146.9 KB / 2708 行）反向整理。
> 这份文档只记录"它怎么做到的"，不改任何脚本。

---

## 0. 一句话结论

AE 的「图层 > 图层样式」子菜单是**懒加载**的：**在它被显示过一次之前，`app.executeCommand(9000~9008)` 是哑的**（不抛错、不生效）。

所以绕开"手动点一次"只有两条路，改过的 ae08 两条都用上了：

| 路 | 做法 | 位置 |
|---|---|---|
| **A. 不调命令** | 用 `.ffx` 图层样式预设 + `layer.applyPreset()` | `批量流程\AE08ColorOverlay.ffx` + 引擎 L1631 / L1647-1655 |
| **B. 把子菜单"划开"一次** | Win32 消息模拟鼠标**停在**「图层样式」上，让 AE 把子菜单填出来 | `批量流程\_AE初始化样式菜单.py` |

---

## 1. 以前的排查查到哪一步（对照）

2026-11-30 那轮排查，结论只到"现象"：

| 时间 | 场景 | 结果 |
|---|---|---|
| 19:43–19:45 | 另一路会话，桥，全新合成 + 全新图层，第一条命令 | ✔ 9000 直接成功 |
| 19:35 | 重启电脑后，从 AE 菜单跑脚本 | ✘ |
| 19:44 | 桥，近空工程，9004 重试 10 次 | ✘ |
| 20:11 | 桥，跑 ae08 | ✘ 5 个样式全败 |
| 20:25 | 桥，同一会话（用户手动加过一次样式后） | ✔ 9000~9008 九个全成 |

当时把"手动加一次样式"当成触发条件，但解释不了"另一路会话冷启动就成功"。

**现在说得通了**：那个"手动加一次"的真正作用不是"加了个样式"，
而是**在点右键菜单 → 图层样式的过程中，把子菜单显示了一次**，于是命令被注册。
另一路会话"冷启动成功"，多半也是那个会话里菜单已经被打开过。

---

## 2. 根因：子菜单是懒加载的

AE 的「图层样式」下面那 9 项（投影 / 内阴影 / 外发光 / 内发光 / 斜面和浮雕 / 光泽 / 颜色叠加 / 渐变叠加 / 描边）
并不是应用一启动就注册成可执行命令的，而是**跟着菜单一起构建**：

- 子菜单没显示过 → 这些菜单项不存在 → `app.findMenuCommandId("Bevel and Emboss")` 返回 `-1`
- 子菜单显示过 → 菜单项被构建 → 命令 ID（9000~9008）可执行

这也解释了引擎里早就写着的一条注释：

> 全新启动的 AE 里没有合成在查看器中打开时，`app.findMenuCommandId()` 对【所有】图层样式名字都返回"找不到"

以及为什么"重试 / 等待 / 重启 AE / 空工程"全都无效 —— **它们都不会让子菜单被显示**。

---

## 3. 方法 A：`.ffx` 图层样式预设

### 文件

```
C:\Program Files (x86)\Common Files\Adobe\CEP\extensions\PS_jsx_loader\scripts\批量流程\AE08ColorOverlay.ffx
5225 字节
```

### 它是什么

`RIFX` 容器 + `FaFX` 头，是 AE 的**动画/效果预设**格式。文件里能直接读到：

```
FaFXhead ... ADBE Layer Styles ... solidFill ... enabled ... Color Overlay ...
opacity ... ADBE Group End
```

也就是说：这是一个**图层样式预设**（里面装的是 `ADBE Layer Styles → solidFill/enabled`），
不是普通效果预设。

### 代码怎么用

```js
// 引擎 L1631：预设文件就在引擎同目录
var AE_COLOR_PRESET = File(File($.fileName).parent.fsName + "/AE08ColorOverlay.ffx");

// 引擎 L1632-1657：尝试顺序
//   ① 按英文名取菜单命令（findMenuCommandId）
//   ② 按固定 ID（m.cmdId，如 9004）
//   ③ 只有 solidFill 才走预设兜底
if (m.prefix !== "solidFill") return false;
if (!AE_COLOR_PRESET.exists || comp.selectedLayers.length !== 1 ||
    comp.selectedLayers[0].index !== layer.index) return false;
layer.applyPreset(AE_COLOR_PRESET);
var group = layer.property("ADBE Layer Styles").property("solidFill/enabled");
return group.enabled === true;      // 用 enabled 验证，不靠返回值
```

### 为什么这条路彻底绕开了限制

`layer.applyPreset()` 是**直接往图层上写样式**，**不经过菜单命令**，所以跟子菜单有没有被构建毫无关系。

### 怎么做一个自己的 `.ffx`

1. 在 AE 里手动给某个图层加上要的图层样式（比如斜面和浮雕，参数先随便）
2. 选中该图层 → 菜单「动画 > 保存动画预设…」（或「效果和预设」面板右下角保存）
3. 存成 `AE08Bevel.ffx`，放到引擎同目录
4. 代码里照 A 的路子加一段：`layer.applyPreset(File(引擎目录 + "/AE08Bevel.ffx"))`
5. **预设不含"目标参数"**，所以 applyPreset 之后仍要用 `setValue` 把参数改成 JSON 里的值

### 限制

- **一种样式一个文件**（不能一个预设覆盖 9 种；除非保存时是"整套样式"一起存的）
- 预设是**本机文件**，换机器要一起带过去（已在仓库里，没问题）
- `applyPreset` 作用于**当前选中的图层**，所以必须保证 `comp.selectedLayers.length === 1` 且就是目标层（代码里检查了）

---

## 4. 方法 B：用 Win32 消息把子菜单"划开"一次

文件：`批量流程\_AE初始化样式菜单.py`（110 行，纯标准库 + ctypes）

**它不选择任何样式命令**，只是让「图层样式」这个子菜单**显示一下**就关掉。
子菜单一旦被填充，后面 `executeCommand` 就全能用了。

### 步骤拆解

```python
# 1) 找 AE 主窗（标题以 "Adobe After Effects" 开头，且有系统菜单）
if title.value.startswith("Adobe After Effects") and u.GetMenu(hwnd): ...

# 2) 在菜单栏里定位「图层」这一项
#    兼容 英文 Layer / 简体 图层 / 繁体 圖層
if name.replace("&","") == "Layer" or "图层" in name or "圖層" in name: break

# 3) 取它的助记键（比如 "Layer" -> l），用 WM_COMMAND 打开这个菜单
key = name.partition("&")[2][:1].lower() or "l"
u.SetForegroundWindow(h)                       # 必须先到前台，否则菜单不弹
u.PostMessageW(h, 0x112, 0xf100, ord(key))     # WM_COMMAND, 0xF100 = 菜单助记键

# 4) 等弹出菜单窗出现（类名 #32768，且属于同一个进程）
if cls.value == "#32768" and pid(hwnd) == ae_pid and u.IsWindowVisible(hwnd): ...

# 5) 用 MN_GETHMENU(0x1E1) 拿到这个弹出菜单的 HMENU
menu = u.SendMessageW(win, 0x1E1, 0, 0)

# 6) 在菜单里找「图层样式」，然后取它的【子菜单】句柄
sub = u.GetSubMenu(u.HMENU(menu), j)

# 7) 关键一步：把鼠标"移到"「图层样式」上（只 hover，不点击）
rect = w.RECT(); u.GetMenuItemRect(None, u.HMENU(menu), j, c.byref(rect))
point = 该矩形的中心 -> u.ScreenToClient(win, point)
xy = (point.y << 16) | (point.x & 0xFFFF)
for msg, state in [(0x200, 0), (0x201, 1), (0x202, 0)]:   # MOUSEMOVE / LBUTTONDOWN / LBUTTONUP
    u.PostMessageW(win, msg, state, xy)

# 8) 验证：子菜单被填充了吗
if u.GetMenuItemCount(w.HMENU(sub)) < 1: raise RuntimeError("submenu was not populated")

# 9) 收尾：关掉菜单
u.PostMessageW(h, 0x1F, 0, 0)                  # WM_CANCELMODE
```

### 几个设计要点（都是踩过才这么写的）

| 做法 | 为什么 |
|---|---|
| 用 `PostMessageW` 而不是 `SendMessageW` | Send 会把调用方阻塞在 AE 的消息循环上 |
| 先 `SetForegroundWindow` | AE 不在前台时菜单根本不弹 |
| 找 popup 用**类名 `#32768` + 同 PID** | 系统级菜单窗口都是这个类，靠 PID 才不会抓错 |
| 用 `MN_GETHMENU (0x1E1)` 拿 HMENU | 弹出菜单没有窗口过程，只能这样取句柄 |
| 只 hover 不选命令 | 选命令等于加样式，会污染工程；hover 已经足以让子菜单构建 |
| 判据是 `GetMenuItemCount(submenu) >= 1` | 这是"子菜单真的被填充了"的直接证据 |
| `--launch` 分离进程 + 状态文件 | 划菜单会阻塞调用方，所以 `Popen(DETACHED_PROCESS)` 后在后台做，结果写进状态文件 |

### 限制

- 窗口标题必须以 `Adobe After Effects` 开头
- 菜单名只匹配了 英 / 简 / 繁 三种（其它语言要加）
- 同一时刻只能有**一个** AE 窗口（代码里 `len(candidates) != 1` 直接报错）
- AE 必须能被切到前台（有其它模态框挡着就失败）
- 失败时只写状态文件，不会自动重试

---

## 5. 两条路怎么选

| | A. `.ffx` 预设 | B. Win32 划开菜单 |
|---|---|---|
| 原理 | 直接写图层样式，不碰菜单 | 让 AE 把菜单构建出来，之后命令可用 |
| 可靠性 | 高（不依赖 UI） | 中（依赖窗口/语言/前台） |
| 批量能力 | 每种样式一个预设文件 | 一次初始化，9 种全覆盖 |
| 参数 | applyPreset 后还要 setValue | 命令 + setValue，跟手动一样 |
| 跨机器 | 预设文件要一起带走 | 只要 AE 版本一致就行 |
| 适合 | 少量固定样式（颜色叠加这种） | 要覆盖全部 9 种样式 |

**现实建议**：B 做一次初始化（一次就够整个会话），A 作为 B 失败时的兜底。
改过的 ae08 就是这么配的：命令优先，`solidFill` 再兜一层预设。

---

## 6. 下次排查这类问题的顺序

1. **先判断"这次会话通不通"**：临时合成 + 纯色层 → `executeCommand(9000)` → 读 `ADBE Layer Styles` 里 `dropShadow/enabled`
   - `true` → 会话热的，直接干活
   - `false` → 会话冷，先做初始化（B），或者走预设（A）
2. **别再把时间花在**：重试次数、`$.sleep` 时长、重启 AE、空工程、`activeItem` 检查 —— 这些在 2026-11-30 已经逐个排除过
3. **`findMenuCommandId` 返回 -1 不等于"这个 AE 没有这个命令"**，而是"子菜单还没被构建"
4. 要做"完全不依赖 UI"的方案，就准备 `.ffx` 预设

---

## 7. 复现"初始化"最简单的手动版

不用那个 py，人手也能做：

```
打开 AE → 点一下顶部菜单「图层」→ 鼠标移到「图层样式」上停一下（让子菜单弹出来）
→ 按 Esc 关掉
→ 之后脚本里的 executeCommand(9000~9008) 就全都能用了
```

**注意：不需要真的加任何样式**，划过即可。这一点以前一直被误解成"必须先手动加一次样式"。
