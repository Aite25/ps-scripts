#target photoshop
/* --------------------------------------------------------------------------
 * 作用域隔离：本脚本会被批处理用 $.evalFile 依次加载，若直接暴露全局变量，
 * 会把上一个脚本的 OPTIONS / RESULT / plog 等覆盖掉（实测会让批处理直接报错）。
 * 所以整段包进立即执行函数，对外不留任何全局名。
 * -------------------------------------------------------------------------- */
(function () {

/* ==========================================================================
 * 解锁所有图层（保持显示状态）
 * --------------------------------------------------------------------------
 * ★ 关键修复
 *   旧版有一行 `layer.visible = visi;`（把可见性写回原值）。
 *   在 Photoshop 里"写 visible"会被当成"切换可见性"来处理：剪贴蒙版图层
 *   会跟着它的基底一起变 → 表现就是"剪贴蒙版的显示状态随主图层切换而切换"。
 *   解锁属性在隐藏状态下照样能改，所以本脚本【绝不碰任何图层的 visible】。
 *
 * ★ 本版新增
 *   · 运行前选项面板（可勾选"建差值对比图层"、可记住选择）
 *   · 全文可见性快照 → 收尾逐个校验，被改过的立即还原并报告
 *   · 差值对比图层：最顶层盖印 + 混合模式=差值 + 直方图自检（全黑=一个像素都没动）
 *
 * ★ 顺便对外提供 unlockInside(groupLayer)：解锁某个图层组内部所有图层，
 *   给"文件夹里有未解锁图层导致整组删不掉"的脚本用。
 * ========================================================================== */

var OPTIONS = {
    makeDiffLayer: true,
    askOptions: true,
    rememberOptions: true,
    diffName: "__对比 01-解锁前(差值)"
};

var PREF_NAME = "ps_解锁所有图层_选项.txt";
var DOC = null;
var SNAP = null;
var RESULT = { unlocked: 0, lockedLeft: 0, blocked: [], eyesFixed: [], diffMade: false, diffWhy: "", diffBase: null };



/* ------------------------------ 进度条（非模态，跑完自动关） ------------------------------ */
var PB = { win: null, bar: null, txt: null, n: 0, total: 1 };

function pbOpen(title, total) {
    if (typeof Window === "undefined") return;
    try {
        PB.win = new Window("palette", title);
        PB.win.orientation = "column";
        PB.win.alignChildren = "fill";
        PB.txt = PB.win.add("statictext", undefined, "准备中…");
        PB.bar = PB.win.add("progressbar", undefined, 0, (total > 0 ? total : 1));
        try { PB.bar.preferredSize.width = 340; } catch (eW) {}
        try { PB.win.preferredSize.width = 360; } catch (eW2) {}
        try { placeWindowOnHostScreen(PB.win); } catch (ePL) {}
        PB.win.show();
        PB.total = (total > 0 ? total : 1);
        PB.n = 0;
    } catch (e) { PB.win = null; }
}

function pbStep(msg) {
    if (!PB.win) return;
    PB.n++;
    try {
        PB.bar.value = (PB.n > PB.total ? PB.total : PB.n);
        PB.txt.text = msg;
        PB.win.update();
    } catch (e) {}
}

function pbClose() {
    if (!PB.win) return;
    try { PB.win.close(); } catch (e) {}
    PB.win = null;
}

function countAll(container) {
    var n = 0;
    walk(container, function (L) { n++; });
    return n;
}
/* ------------------------------ 主流程 ------------------------------ */
/* ---------- 批处理模式 ----------
 * 批处理脚本会先设 $.global.PSJSX_BATCH = true 再 $.evalFile 本脚本。
 * 这时不弹任何需要人点的窗口，脚本只干活、只写日志。 */
/* ★★ 把窗口放到指定屏幕 + 分上下两层（Windows 默认会把弹窗丢到主屏，而且会互相盖住）★★
 * 实现在同目录的「_共享 窗口位置.jsx」里，【不做任何探测】—— 只读手工写的
 *     %TEMP%\psjsx_screen_manual.txt   内容：left,top,width,height
 * 这里只负责按需加载一次并调用。
 *
 * ★ 分两层（解决"ps 00_single 的进度条被子步骤的进度条盖住"）：
 *     普通窗口居中；批处理整体进度在中心上方，步骤进度在下方。
 * ★ 拿不到屏幕设置就返回 false，窗口按系统默认位置显示 —— 绝不影响弹窗本身。 */
function placeWindowOnHostScreen(w, isRunner) {
    try {
        if (!$.global.PSJSX_placeWindow || !$.global.PSJSX_placeWindow.centersHostV2) {
            var p = null;
            try {
                var raw = "" + $.fileName;
                var here = null;
                try { here = File(raw); } catch (eA) { here = null; }
                if (!here || !here.exists) { try { here = File(decodeURI(raw)); } catch (eB) { here = null; } }
                if (here && here.parent) p = here.parent.fsName + "/_共享 窗口位置.jsx";
            } catch (e0) { p = null; }
            if (p) {
                var f = File(p);
                if (f.exists) { try { $.evalFile(f); } catch (eE) {} }
            }
        }
        if (typeof $.global.PSJSX_placeWindow === "function") return $.global.PSJSX_placeWindow(w, isRunner === true);
    } catch (e) {}
    return false;
}


function batchOn() {
    try { return ($.global.PSJSX_BATCH === true); } catch (e) { return false; }
}

/* ★★ 步骤结果标记（供 ps 00 批处理判断这一步成功还是失败）★★
   为什么需要：$.evalFile 只会在"抛出异常"时报错；但步骤脚本多半自己把异常
   捕获了（不让批处理中断），于是 ps 00 无法知道这一步到底成没成。
   做法：启动成功先写 "OK"，之后若出错再覆盖成 "FAIL|原因"。
   ps 00 在每步前后读这个文件，就能判断并把失败步骤记进汇总。
   只在批处理模式写（单跑时不产生垃圾文件）。 */
function stepMarkPath() {
    try { return Folder.temp.fsName + "/psjsx_step_result.txt"; } catch (e) { return ""; }
}
function stepMark(text) {
    if (!batchOn()) return;
    try {
        var p = stepMarkPath();
        if (!p) return;
        var f = File(p);
        f.open("w");
        f.write(text + "\n");
        f.close();
    } catch (e) {}
}



/* 运行前：把所有"脚本生成的对比层"（以 __对比 开头）的眼睛关掉 */
function hideCompareLayers() {
    var n = 0;
    walk(DOC, function (L) {
        var nm = "";
        try { nm = L.name; } catch (e) { return; }
        if (nm && nm.length >= 4 && nm.substring(0, 4) === "__对比") {
            try { if (L.visible !== false) { L.visible = false; n++; } } catch (e2) {}
        }
    });
    return n;
}

function main() {
    if (app.documents.length === 0) { alert("没有打开的文档。"); return; }
    DOC = app.activeDocument;

    loadPrefs();
    if (OPTIONS.askOptions && !askDialog()) return;
    stepMark("OK");   // ★ 先记成功；出错时会被覆盖成 FAIL
    savePrefs();

    pbOpen("解锁所有图层", countAll(DOC));

    var history = DOC.activeHistoryState;
    var snapshot = null, autoExpand = false;
    var failure = null, started = false, finished = false;
    var previous = $.global.PSJSX_RUN01;
    try {
        var layout = readLayout();
        autoExpand = layout.count && artboardSettings().options.getBoolean(sid("autoExpandEnabled"));
        if (autoExpand) setAutoExpand(false);
        // 画板越界时，直接撤销到原历史状态也会触发自动扩展。
        if (layout.outside) snapshot = saveCanvasSnapshot();
        $.global.PSJSX_RUN01 = function () {
            try {
                started = true;
                runProtected(layout);
                finished = true;
            } catch (err) { failure = err; }
        };
        DOC.suspendHistory("PS01 解锁所有图层并保持画布", "$.global.PSJSX_RUN01()");
        if (failure) throw failure;
        if (!finished) throw Error("PS01 未能完成");
        if (autoExpand) setAutoExpand(true);
        if (readLayout().signature !== layout.signature)
            throw Error("画布尺寸或画板位置发生变化");
    } catch (err) {
        // 必须在 suspendHistory 结束后回退，才会同时撤销自动扩展与图层修改。
        app.activeDocument = DOC;
        try {
            if (started) DOC.activeHistoryState = snapshot || history;
        } finally {
            if (autoExpand) setAutoExpand(true);
        }
        if (layout && readLayout().signature !== layout.signature)
            throw Error("PS01 回退后画板校验失败：" + cleanMsg(err));
        throw Error("PS01 已回退：" + cleanMsg(err));
    } finally {
        $.global.PSJSX_RUN01 = previous;
        pbClose();
    }
    // 删除当前激活的快照会让 PS 再次扩展画布，故失败回退时保留它。
    if (snapshot) removeCanvasSnapshot(snapshot.name);
    showResult();
}

function saveCanvasSnapshot() {
    var name = "PS01 解锁前 " + new Date().getTime();
    var desc = new ActionDescriptor(), ref = new ActionReference();
    ref.putClass(sid("snapshotClass"));
    desc.putReference(sid("null"), ref);
    ref = new ActionReference();
    ref.putProperty(sid("historyState"), sid("currentHistoryState"));
    desc.putReference(sid("from"), ref);
    desc.putString(sid("name"), name);
    executeAction(sid("make"), desc, DialogModes.NO);
    return DOC.historyStates.getByName(name);
}

function removeCanvasSnapshot(name) {
    var desc = new ActionDescriptor(), ref = new ActionReference();
    ref.putName(sid("snapshotClass"), name);
    desc.putReference(sid("null"), ref);
    executeAction(sid("delete"), desc, DialogModes.NO);
}

function readLayout() {
    var visibleBoards = [], count = 0, outside = false;
    var geometry = [DOC.width.as("px"), DOC.height.as("px")];
    for (var i = 0; i < DOC.layers.length; i++) {
        var layer = DOC.layers[i];
        if (!isGroup(layer)) continue;
        var ref = new ActionReference();
        ref.putIdentifier(sid("layer"), layer.id);
        var desc = executeActionGet(ref);
        if (!desc.hasKey(sid("artboard"))) continue;
        var rect = desc.getObjectValue(sid("artboard")).getObjectValue(sid("artboardRect"));
        geometry.push(layer.id, layer.visible, rect.getDouble(sid("left")), rect.getDouble(sid("top")),
                      rect.getDouble(sid("right")), rect.getDouble(sid("bottom")));
        if (rect.getDouble(sid("left")) < 0 || rect.getDouble(sid("top")) < 0 ||
            rect.getDouble(sid("right")) > geometry[0] || rect.getDouble(sid("bottom")) > geometry[1])
            outside = true;
        count++;
        if (layer.visible) visibleBoards.push(layer);
    }
    return {signature:geometry.join("|"), boards:visibleBoards, count:count, outside:outside};
}

function artboardSettings() {
    var ref = new ActionReference();
    ref.putProperty(sid("property"), sid("artboards"));
    ref.putEnumerated(sid("document"), sid("ordinal"), sid("targetEnum"));
    return {ref:ref, options:executeActionGet(ref).getObjectValue(sid("artboards"))};
}

function setAutoExpand(enabled) {
    var settings = artboardSettings();
    settings.options.putBoolean(sid("autoExpandEnabled"), enabled);
    var command = new ActionDescriptor();
    command.putReference(sid("null"), settings.ref);
    command.putObject(sid("to"), sid("artboards"), settings.options);
    executeAction(sid("set"), command, DialogModes.NO);
    if (artboardSettings().options.getBoolean(sid("autoExpandEnabled")) !== enabled)
        throw Error("无法设置画板自动扩展");
}

function runProtected(layout) {
    // 即使不建对比层，解锁画布外的隐藏图层也可能触发 Photoshop 自动扩展。
    var comparisons = [];
    clearOldDiff();
    hideCompareLayers();
    SNAP = snapshotEyes();
    if (OPTIONS.makeDiffLayer && !diffSkipped()) comparisons = makeDiff(layout);
    doUnlock();
    RESULT.eyesFixed = verifyEyes(SNAP);
    if (RESULT.eyesFixed.length) throw Error("图层显示状态发生变化：" + RESULT.eyesFixed.slice(0, 5).join(" / "));
    if (comparisons.length) {
        for (var i = 0; i < comparisons.length; i++) comparisons[i].visible = true;
        RESULT.diffBase = readHist();
        for (var j = 0; j < comparisons.length; j++) comparisons[j].visible = false;
        RESULT.diffMade = true;
    }
}

function doUnlock() {
    RESULT.unlocked = 0;
    RESULT.lockedLeft = 0;
    RESULT.blocked = [];
    unlockAll(DOC.layers);
}

/* ------------------------------ 解锁 ------------------------------ */
function unlockAll(layers) {
    for (var i = 0; i < layers.length; i++) {
        var L = layers[i];
        var hadLock = false;
        try { hadLock = (L.allLocked === true); } catch (eA) { hadLock = false; }

        // ★ 只改锁定属性，绝不写 L.visible
        try {
            if (hadLock) { L.allLocked = false; }
            try { if (L.protectTransparency) L.protectTransparency = false; } catch (e1) {}
            try { if (L.protectPosition) L.protectPosition = false; } catch (e2) {}
            try { if (L.protectComposite) L.protectComposite = false; } catch (e3) {}
            if (hadLock) RESULT.unlocked++;
        } catch (e4) {
            RESULT.blocked.push(safeName(L));
        }

        try { if (L.allLocked === true) RESULT.lockedLeft++; } catch (e5) {}

        pbStep("解锁 " + safeName(L));
        if (isGroup(L)) unlockAll(L.layers);
    }
}

/* 供外部脚本调用：解锁图层组内部所有图层，返回解锁个数 */
function unlockInside(groupLayer) {
    if (!groupLayer) return 0;
    var n = 0;
    try {
        for (var i = 0; i < groupLayer.layers.length; i++) {
            var L = groupLayer.layers[i];
            try {
                if (L.allLocked) { L.allLocked = false; n++; }
                try { if (L.protectTransparency) L.protectTransparency = false; } catch (e1) {}
                try { if (L.protectPosition) L.protectPosition = false; } catch (e2) {}
                try { if (L.protectComposite) L.protectComposite = false; } catch (e3) {}
            } catch (e4) {}
            if (isGroup(L)) n += unlockInside(L);
        }
    } catch (e5) {}
    return n;
}

/* ------------------------------ 可见性快照 / 校验 ------------------------------ */
function snapshotEyes() {
    var map = {};
    walk(DOC, function (L) {
        var id = getId(L);
        if (id >= 0) { try { map[id] = (L.visible !== false); } catch (e) {} }
    });
    return map;
}

/* 只检查、不写回（★ 关键：绝不写 L.visible —— 写它会被 PS 当成"切换可见性"，
   反而会影响别的图层/剪贴链的显示状态）。这里只把不一致记录下来报告。 */
function verifyEyes(snap) {
    var diff = [];
    if (!snap) return diff;
    walk(DOC, function (L) {
        var id = getId(L);
        if (id < 0 || snap[id] === undefined) return;
        var cur = true;
        try { cur = (L.visible !== false); } catch (e) { return; }
        if (cur !== snap[id]) {
            diff.push(safeName(L) + "（原本 " + (snap[id] ? "显示" : "隐藏") + "，现在 " + (cur ? "显示" : "隐藏") + "）");
        }
    });
    return diff;
}

/* ------------------------------ 差值对比图层 ------------------------------ */


function clearOldDiff() {
    try {
        var L = findByName(DOC, OPTIONS.diffName);
        var guard = 0;
        while (L && guard < 20) { try { L.remove(); } catch (e) {} L = findByName(DOC, OPTIONS.diffName); guard++; }
    } catch (e2) {}
}

function readHist() {
    try {
        var h = DOC.histogram;
        var nonZero = 0, maxIdx = 0;
        for (var i = 1; i < h.length; i++) { if (h[i] > 0) { nonZero += h[i]; maxIdx = i; } }
        return { nonZero: nonZero, maxIdx: maxIdx };
    } catch (e) { return null; }
}

/* ------------------------------ 选项面板 ------------------------------ */
function askDialog() {
    if (batchOn()) return true;
    if (typeof Window === "undefined") return true;        // 模拟测试环境跳过 UI
    var w = new Window("dialog", "解锁所有图层 —— 选项");
    w.orientation = "column";
    w.alignChildren = "left";

    var g1 = w.add("panel", undefined, "对比图层（用来验证解锁有没有改变画面）");
    g1.orientation = "column";
    g1.alignChildren = "left";
    var cbDiff = g1.add("checkbox", undefined, "先在最顶层盖印一层「" + OPTIONS.diffName + "」（混合模式=差值）");
    cbDiff.value = !!OPTIONS.makeDiffLayer;
    g1.add("statictext", undefined, "全黑 = 这次解锁一个像素都没改动；有亮处 = 有改动（要查）。");

    var g2 = w.add("panel", undefined, "说明");
    g2.orientation = "column";
    g2.alignChildren = "left";
    g2.add("statictext", undefined, "· 只改锁定属性，不碰任何图层的显示/隐藏开关。");
    g2.add("statictext", undefined, "· 收尾会校验全文显示状态，被改过的立即还原并报告。");
    g2.add("statictext", undefined, "· 全程包在一个历史步骤里，Ctrl+Z 可整段撤回。");

    var cbRem = w.add("checkbox", undefined, "记住我的选择（下次自动带上）");
    cbRem.value = !!OPTIONS.rememberOptions;

    var gB = w.add("group");
    gB.alignment = "right";
    gB.add("button", undefined, "开始", { name: "ok" });
    gB.add("button", undefined, "取消", { name: "cancel" });

    try { placeWindowOnHostScreen(w); } catch (ePL) {}
    if (w.show() !== 1) return false;

    OPTIONS.makeDiffLayer = (cbDiff.value === true);
    OPTIONS.rememberOptions = (cbRem.value === true);
    return true;
}

/* ------------------------------ 结果窗口 ------------------------------ */
function showResult() {
    if (batchOn()) return;
    if (typeof Window === "undefined") return;
    var msg = "解锁完成：处理了 " + RESULT.unlocked + " 个有锁定属性的图层";
    if (RESULT.lockedLeft > 0) msg += "\n⚠ 还有 " + RESULT.lockedLeft + " 个图层仍显示为锁定";
    if (RESULT.blocked.length > 0) msg += "\n⚠ 有 " + RESULT.blocked.length + " 个图层解锁时报错：" + RESULT.blocked.slice(0, 5).join(" / ");
    msg += "\n✔ 显示状态校验：所有图层与开始前完全一致";
    if (RESULT.diffMade) {
        msg += "\n\n最顶层已建「" + OPTIONS.diffName + "」（差值）";
        if (RESULT.diffBase) {
            msg += (RESULT.diffBase.nonZero === 0)
                ? "\n差值自检：画面纯黑 → 解锁没有改变任何像素 ✔"
                : "\n差值自检：非黑 " + RESULT.diffBase.nonZero + " 个，最深 " + RESULT.diffBase.maxIdx + "/255（请检查差值层）";
        }
    } else if (OPTIONS.makeDiffLayer) {
        msg += "\n\n⚠ 对比图层没建成：" + RESULT.diffWhy;
    }
    if (batchOn()) return;   // ★ 批处理模式绝不弹窗
    try { alert(msg); } catch (eA2) {}
}

/* ------------------------------ 工具 ------------------------------ */
function isGroup(L) {
    try { return (L.typename === "LayerSet"); } catch (e) { return false; }
}

function getId(L) {
    try { return L.id; } catch (e) { return -1; }
}

function safeName(L) {
    try { return L.name; } catch (e) { return "?"; }
}

function byId(id) {
    var found = null;
    if (id < 0) return null;
    walk(DOC, function (L) { if (found === null && getId(L) === id) { found = L; } });
    return found;
}

function findByName(container, nm) {
    var found = null;
    try {
        for (var i = 0; i < container.layers.length; i++) {
            var L = container.layers[i];
            if (safeName(L) === nm) { found = L; break; }
            if (isGroup(L)) { var inner = findByName(L, nm); if (inner) { found = inner; break; } }
        }
    } catch (e) {}
    return found;
}

function walk(container, fn) {
    try {
        var list = container.layers;
        for (var i = 0; i < list.length; i++) {
            var L = list[i];
            fn(L);
            if (isGroup(L)) walk(L, fn);
        }
    } catch (e) {}
}

function selectLayer(L) {
    try { DOC.activeLayer = L; } catch (e) {}
}

function sid(name) {
    try { return stringIDToTypeID(name); } catch (e) { return false; }
}

function cleanMsg(s) {
    try { return ("" + s).replace(/[\r\n]+/g, " ").substring(0, 160); } catch (e) { return "" + s; }
}

/* ★ 建对比层之前的判断（比 batchOn() 细一层）
 * --------------------------------------------------------------------------
 *   · 手动单独跑某个步骤（batchOn()=false）            -> 建
 *   · ps 00_single（只处理【当前这一个】文件）          -> 建
 *       （它会把 $.global.PSJSX_DIFF_OK 设成 true —— 单文件就是拿来盯对比层的）
 *   · ps 00 整文件夹批处理（几百个文件）                -> 不建
 *       （建几百个全屏差值层，白占内存，事后还得清）
 *
 * ★ 踩过的坑：原来这里写的是 `if (batchOn()) return;`，
 *   而 ps 00_single 也会把 batchOn() 打开（为了让子脚本不弹窗），
 *   结果【单文件跑完整条流水线，一个对比层都没有】——
 *   用户就是因为这个来提需求的。所以把"静默"和"建不建对比层"拆成两件事。 */
function diffSkipped() {
    if (!batchOn()) return false;
    try { if ($.global.PSJSX_DIFF_OK === true) return false; } catch (e) {}
    return true;
}


function makeDiff(layout) {
    var made = [];
    if (layout.count && !layout.boards.length) {
        RESULT.diffWhy = "没有可见画板";
        return made;
    }
    var merged = DOC.duplicate("PS01 临时合成", true);
    try {
        var targets = layout.count ? layout.boards : [DOC];
        for (var i = 0; i < targets.length; i++) {
            var target = targets[i];
            app.activeDocument = merged;
            var layer = layout.count && target.layers.length
                ? merged.activeLayer.duplicate(target.layers[0], ElementPlacement.PLACEBEFORE)
                : merged.activeLayer.duplicate(target, ElementPlacement.PLACEATBEGINNING);
            app.activeDocument = DOC;
            if (!layer || layer.id !== target.layers[0].id)
                throw Error("对比层未出现在目标最上方：" + target.name);
            layer.name = OPTIONS.diffName;
            layer.blendMode = BlendMode.DIFFERENCE;
            layer.visible = false;
            made.push(layer);
        }
    } finally {
        merged.close(SaveOptions.DONOTSAVECHANGES);
        app.activeDocument = DOC;
    }
    return made;
}

/* ------------------------------ 选项记忆 ------------------------------ */
function prefFile() {
    try { return File(Folder.userData + "/" + PREF_NAME); } catch (e) { return null; }
}

function loadPrefs() {
    var f = prefFile();
    if (!f || !f.exists) return;
    try {
        f.open("r");
        var txt = f.read();
        f.close();
        var lines = txt.split("\n");
        for (var i = 0; i < lines.length; i++) {
            var kv = lines[i].split("=");
            if (kv.length < 2) continue;
            var k = kv[0].replace(/^\s+|\s+$/g, "");
            var v = kv[1].replace(/^\s+|\s+$/g, "");
            if (k === "makeDiffLayer") OPTIONS.makeDiffLayer = (v === "1" || v === "true");
            if (k === "rememberOptions") OPTIONS.rememberOptions = (v === "1" || v === "true");
        }
    } catch (e) {}
}

function savePrefs() {
    if (!OPTIONS.rememberOptions) return;
    var f = prefFile();
    if (!f) return;
    try {
        f.open("w");
        f.write("makeDiffLayer=" + (OPTIONS.makeDiffLayer ? "1" : "0") + "\n");
        f.write("rememberOptions=1\n");
        f.close();
    } catch (e) {}
}
/* 诊断：证明脚本确实被调用过（面板出错会静默吞异常，这样至少能看出走到哪一步） */
try {
    var __mk = File(Folder.temp.fsName + "/psjsx_01_started.txt");
    __mk.open("w");
    __mk.write("started " + (new Date()).toString() + "\n");
    __mk.close();
} catch (eMk) {}

try {
    main();
} catch (eMain) {
    stepMark("FAIL|" + cleanMsg(eMain));
    try {
        var __ln = ""; try { __ln = eMain.line; } catch (eL) {}
        var __fn = ""; try { __fn = eMain.fileName; } catch (eF) {}
        if (!batchOn()) alert("ps 01 运行出错：\n" + eMain + "\n行号: " + __ln + "\n文件: " + __fn);
    } catch (eAl) {}
}
})();
