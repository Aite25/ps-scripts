// ===========================================================================
// ae 图层样式_给选中图层 —— 给 AE 里选中的图层加「图层样式」
// ---------------------------------------------------------------------------
// 【怎么用】
//   1. 在 AE 里打开合成，选中要加样式的图层（可以多选）
//   2. 跑本脚本（File > Scripts > 运行脚本文件，或从面板启动）
//   3. 勾要的样式、填颜色/数值，点「应用到选中图层」
//
//   勾选框：
//     投影、颜色叠加（PS 里叫“颜色填充/颜色叠加”）、斜面和浮雕、外发光、描边
//   另外单独一勾「高斯模糊」：AE 的图层样式里【没有模糊】这一项，
//   所以那一勾加的是真的 Gaussian Blur 效果（在效果控件里能看到）。
//
// 【参数不够用怎么办】
//   AE 自己的样式参数面板没法用脚本弹出来。要更细的参数（混合模式、高光色、
//   技术/方向……）就改 ae_lib 图层样式.jsx 里 PRESETS 的数值，或者直接调
//     AELayerStyles.apply(layer, "bevelEmboss", { technique:2, direction:2, ... });
//
// 【静默/批处理】
//   先设 $.global.AE_LS_CONFIG 再跑，就不弹窗，跑完把结果写进
//   $.global.AE_LS_RESULT。格式：
//     $.global.AE_LS_CONFIG = {
//         items: [{ key:"dropShadow", params:{ size:20, distance:8, color:"#000000" } }],
//         blur: 8            // 可选
//     };
//   这条路径也是给 MCP/命令桥验证用的（弹窗会把命令桥卡住）。
// ===========================================================================

(function () {

    /* 库的绝对路径（换位置只改这一行） */
    var LIB_PATH = "C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/AE工具/ae_lib 图层样式.jsx";
    var LIB_NAME = "ae_lib 图层样式.jsx";

    /* ---------------- 1) 加载库 ----------------
     * ★ 只能认 $.global.AELayerStyles：evalFile 是在【调用者作用域】里跑，
     *   库里的 var 只活在本函数里，别的函数根本看不见（会抛一句看不懂的
     *   "Object of type Error found where a Number, Array..."）。
     * ------------------------------------------------------------------ */
    function loadLib() {
        try { if ($.global.AELayerStyles) return $.global.AELayerStyles; } catch (e0) {}

        var candidates = [LIB_PATH];
        try {
            var self = File(decodeURI("" + $.fileName));
            if (self && self.parent) candidates.push(self.parent.fsName + "/" + LIB_NAME);
        } catch (eSelf) {}
        candidates.push("C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/AE工具/" + LIB_NAME);

        for (var i = 0; i < candidates.length; i++) {
            try {
                var f = File(candidates[i]);
                if (!f || !f.exists) continue;
                $.evalFile(f);
                try { if ($.global.AELayerStyles) return $.global.AELayerStyles; } catch (e1) {}
                if (typeof AELayerStyles !== "undefined") {
                    try { $.global.AELayerStyles = AELayerStyles; } catch (e2) {}
                    return AELayerStyles;
                }
            } catch (e) {}
        }
        return null;
    }

    /* ---------------- 2) 取图层 ---------------- */
    function activeComp() {
        try {
            var c = app.project.activeItem;
            if (c && c instanceof CompItem) return c;
        } catch (e) {}
        return null;
    }

    function selectedLayers(comp) {
        var out = [];
        for (var i = 1; i <= comp.numLayers; i++) {
            var l = null;
            try { l = comp.layer(i); } catch (e) { continue; }
            if (l && l.selected) out.push(l);
        }
        return out;
    }

    /* ---------------- 3) 跑 ---------------- */
    function makeRun(LS) {
        return function (layers, items, blurAmount) {
            var rep = LS.applyToLayers(layers, items);
            var lines = rep.lines.slice(0);

            if (blurAmount !== null && blurAmount !== undefined && blurAmount > 0) {
                for (var i = 0; i < layers.length; i++) {
                    var b = LS.blur(layers[i], blurAmount);
                    if (b.ok) lines.push("  ✔ 高斯模糊（效果）  " + b.applied.join("  "));
                    else { rep.ok = false; lines.push("  ✘ 高斯模糊：" + b.errors.join(" / ")); }
                }
            }

            /* 读回一遍：证明真的写进去了（不是"设完就算"） */
            lines.push("");
            lines.push("读回：");
            for (var j = 0; j < layers.length; j++) lines.push("  " + LS.stateLine(layers[j]));

            return { ok: rep.ok, text: lines.join("\n") };
        };
    }

    function toNumber(s, dflt) {
        var n = parseFloat("" + s);
        if (isNaN(n)) return dflt;
        return n;
    }

    function buildItemsFromUI(c) {
        var items = [];
        var color = c.color;
        if (c.shadow) items.push({ key: "dropShadow", params: { size: c.size, distance: c.distance, angle: 120, opacity: 55, color: "#000000" } });
        if (c.fill) items.push({ key: "solidFill", params: { color: color, opacity: c.opacity } });
        if (c.bevel) items.push({ key: "bevelEmboss", params: { size: Math.max(1, Math.round(c.size / 2)), depth: 150, soften: 2, angle: 120, altitude: 30 } });
        if (c.glow) items.push({ key: "outerGlow", params: { size: c.size, opacity: c.opacity, color: color } });
        if (c.stroke) items.push({ key: "frameFX", params: { size: Math.max(1, Math.round(c.size / 6)), opacity: c.opacity, color: color, position: 1 } });
        return items;
    }

    /* ---------------- 4) 入口 ---------------- */
    var cfg = null;
    try { cfg = $.global.AE_LS_CONFIG; } catch (eCfg) { cfg = null; }

    var LS = loadLib();
    if (!LS) {
        var msg = "找不到库文件：\n" + LIB_PATH + "\n\n请确认路径没变。";
        try { $.global.AE_LS_RESULT = "ERR " + msg; } catch (e0) {}
        if (!cfg) alert(msg);
        return;
    }
    var run = makeRun(LS);

    var comp = activeComp();
    if (!comp) {
        var m2 = "当前没有打开的合成。\n先在项目里双击一个合成，选中要处理的图层，再跑本脚本。";
        try { $.global.AE_LS_RESULT = "ERR " + m2; } catch (e1) {}
        if (!cfg) alert(m2);
        return;
    }

    var layers = selectedLayers(comp);
    if (!layers.length) {
        var m3 = "没有选中图层。\n在时间线里选中一个或多个图层再跑。";
        try { $.global.AE_LS_RESULT = "ERR " + m3; } catch (e2) {}
        if (!cfg) alert(m3);
        return;
    }

    /* ---- 无界面模式 ---- */
    if (cfg) {
        var items0 = cfg.items ? cfg.items : [];
        var out0 = run(layers, items0, cfg.blur);
        try { $.global.AE_LS_RESULT = (out0.ok ? "OK\n" : "FAIL\n") + out0.text; } catch (e3) {}
        return;
    }

    /* ---- 有界面 ---- */
    var w = new Window("dialog", "给选中图层加图层样式");
    w.orientation = "column";
    w.alignChildren = ["fill", "top"];

    var head = w.add("statictext", undefined, "合成：" + comp.name + "　　选中 " + layers.length + " 个图层");
    try {
        head.graphics.foregroundColor = head.graphics.newPen(head.graphics.PenType.SOLID_COLOR, [0.55, 0.55, 0.55, 1], 1);
    } catch (ePen) { /* 只是变灰，画不出来就算了 */ }

    var p1 = w.add("panel", undefined, "要加的样式");
    p1.orientation = "column";
    p1.alignChildren = ["left", "top"];
    var cbShadow = p1.add("checkbox", undefined, "投影");
    var cbFill = p1.add("checkbox", undefined, "颜色叠加（颜色填充）");
    var cbBevel = p1.add("checkbox", undefined, "斜面和浮雕");
    var cbGlow = p1.add("checkbox", undefined, "外发光");
    var cbStroke = p1.add("checkbox", undefined, "描边");
    cbShadow.value = true;
    cbFill.value = true;
    cbBevel.value = true;

    var p2 = w.add("panel", undefined, "参数");
    p2.orientation = "column";
    p2.alignChildren = ["left", "top"];

    function row(parent, label, value, width) {
        var g = parent.add("group");
        g.add("statictext", undefined, label).preferredSize.width = 110;
        var e = g.add("edittext", undefined, value);
        e.characters = width;
        return e;
    }

    var etColor = row(p2, "颜色 #", "#FF3B30", 9);
    var etOpacity = row(p2, "不透明度 0-100", "100", 6);
    var etSize = row(p2, "大小/模糊 0-100", "20", 6);
    var etDist = row(p2, "投影距离", "8", 6);

    var p3 = w.add("panel", undefined, "另外");
    p3.orientation = "column";
    p3.alignChildren = ["left", "top"];
    var cbBlur = p3.add("checkbox", undefined, "加高斯模糊（真·效果，不是图层样式）");
    var etBlur = row(p3, "模糊半径", "8", 6);

    var bar = w.add("group");
    bar.alignment = ["right", "top"];
    var btnCancel = bar.add("button", undefined, "关闭", { name: "cancel" });
    var btnOk = bar.add("button", undefined, "应用到选中图层", { name: "ok" });

    /* 界面自检用：设 $.global.AE_LS_UI_TEST = true 时只把界面搭出来、不开窗，
       用来验证"控件都建得起来"（弹真窗会把 MCP 命令桥卡住）。 */
    var uiTest = false;
    try { uiTest = ($.global.AE_LS_UI_TEST === true); } catch (eUT) { uiTest = false; }
    if (uiTest) {
        try { w.layout.layout(true); } catch (eLay) {}
        try { w.close(); } catch (eCl) {}
        try { $.global.AE_LS_RESULT = "UI_OK 控件已建成"; } catch (eRes) {}
        return;
    }

    btnOk.onClick = function () {
        var c = {
            shadow: cbShadow.value === true,
            fill: cbFill.value === true,
            bevel: cbBevel.value === true,
            glow: cbGlow.value === true,
            stroke: cbStroke.value === true,
            color: "" + etColor.text,
            opacity: toNumber(etOpacity.text, 100),
            size: toNumber(etSize.text, 20),
            distance: toNumber(etDist.text, 8)
        };
        var items = buildItemsFromUI(c);
        var blurAmount = (cbBlur.value === true) ? toNumber(etBlur.text, 8) : 0;

        if (!items.length && !(blurAmount > 0)) {
            alert("一个样式都没勾。");
            return;
        }

        var out = run(layers, items, blurAmount);
        try { $.global.AE_LS_LAST = out.text; } catch (e4) {}

        w.close();

        /* 成功不弹窗（用户嫌打断），失败才报 */
        if (!out.ok) alert("有项目没成功：\n\n" + out.text);
    };

    w.show();
})();
