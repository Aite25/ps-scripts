// ===========================================================================
// ae 诊断_图层样式自检 —— 不碰你的工程，新建一个临时合成，把图层样式的
// 功能全跑一遍，然后【读回】参数、导一张 PNG，最后删掉临时合成。
// ---------------------------------------------------------------------------
// 【什么时候用】
//   · 改完 ae_lib 图层样式.jsx 之后，跑一遍确认没改坏
//   · 想让 Agent/别人看"到底设成功没有"，把报告和 PNG 甩过去
//
// 【输出】
//   %TEMP%\ae_ls_selftest.txt    报告（最后一行是 PASS 或 FAIL）
//   %TEMP%\ae_ls_selftest.png    临时合成的画面（能直接看到投影/浮雕/描边）
//
// 【注意】
//   临时合成名字是 "___ls_自检"，跑完会删。要是脚本中途挂了没删，
//   在项目面板里手动删掉就行。
// ===========================================================================

(function () {

    var LIB_PATH = "C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/AE工具/ae_lib 图层样式.jsx";
    var COMP_NAME = "___ls_自检";
    var PNG_PATH = "";
    var TXT_PATH = "";
    try { PNG_PATH = Folder.temp.fsName + "/ae_ls_selftest.png"; } catch (eP) { PNG_PATH = ""; }
    try { TXT_PATH = Folder.temp.fsName + "/ae_ls_selftest.txt"; } catch (eT) { TXT_PATH = ""; }

    var lines = [];
    var fails = 0;

    function L(s) { lines.push("" + s); }
    function ok(cond, msg) {
        if (cond) { L("  ✔ " + msg); }
        else { fails++; L("  ✘ " + msg); }
        return cond;
    }

    /* ---------- 加载库 ---------- */
    /* ★ 只认 $.global.AELayerStyles：evalFile 在【调用者作用域】里跑，
       库里的 var 只会活成"加载它的那个作用域"的局部变量。 */
    var LS = null;
    try { LS = $.global.AELayerStyles; } catch (eG) { LS = null; }
    if (!LS) {
        try { $.evalFile(File(LIB_PATH)); } catch (eLib) {}
        try { LS = $.global.AELayerStyles; } catch (eG2) { LS = null; }
    }
    if (!LS) {
        return "FAIL 加载不了库：" + LIB_PATH;
    }

    /* ---------- 建临时合成 ---------- */
    var comp = null;
    try {
        comp = app.project.items.addComp(COMP_NAME, 640, 360, 1, 2, 25);
        comp.bgColor = [0.12, 0.12, 0.12];
        comp.openInViewer();
        $.sleep(600);

        var plate = comp.layers.addSolid([0.18, 0.22, 0.30], "底板", 460, 200, 1);
        plate.property("Transform").property("Position").setValue([320, 180]);

        var txt = comp.layers.addText("图层样式");
        var srcProp = txt.property("Source Text");
        var td = srcProp.value;
        td.fontSize = 72;
        td.fillColor = [0.95, 0.95, 0.95];
        td.applyFill = true;
        try { td.justification = ParagraphJustification.CENTER_JUSTIFY; } catch (eJ) {}
        srcProp.setValue(td);
        txt.property("Transform").property("Position").setValue([320, 180]);
        $.sleep(300);

        L("=== 图层样式自检 ===");
        L("AE " + app.version + "　临时合成 " + COMP_NAME + "（640×360）");
        L("");

        /* ---------- 1) 加四个样式 ---------- */
        L("1) 加样式（投影 / 颜色叠加 / 斜面和浮雕 / 描边）");
        var r1 = LS.apply(txt, "dropShadow", { size: 24, distance: 10, angle: 120, opacity: 60, color: "#000000" });
        ok(r1.ok, "投影 " + (r1.ok ? "（" + r1.via + "） " + r1.applied.join(" ") : r1.errors.join(" / ")));

        var r2 = LS.apply(txt, "solidFill", { color: "#FF8A00", opacity: 100 });
        ok(r2.ok, "颜色叠加 " + (r2.ok ? "（" + r2.via + "） " + r2.applied.join(" ") : r2.errors.join(" / ")));

        var r3 = LS.apply(txt, "bevelEmboss", { size: 12, depth: 150, soften: 1, angle: 120, altitude: 30 });
        ok(r3.ok, "斜面和浮雕 " + (r3.ok ? "（" + r3.via + "） " + r3.applied.join(" ") : r3.errors.join(" / ")));

        var r4 = LS.apply(txt, "frameFX", { size: 4, color: "#FFFFFF", opacity: 100, position: 1 });
        ok(r4.ok, "描边 " + (r4.ok ? "（" + r4.via + "） " + r4.applied.join(" ") : r4.errors.join(" / ")));

        L("");

        /* ---------- 2) 读回 ---------- */
        L("2) 读回状态（不信『设完就算』）");
        var st = LS.list(txt);
        ok(st.dropShadow === true, "投影 enabled=" + st.dropShadow);
        ok(st.solidFill === true, "颜色叠加 enabled=" + st.solidFill);
        ok(st.bevelEmboss === true, "斜面和浮雕 enabled=" + st.bevelEmboss);
        ok(st.frameFX === true, "描边 enabled=" + st.frameFX);
        ok(st.outerGlow === false, "外发光 没开（应该是 false）= " + st.outerGlow);
        L("");

        /* ---------- 3) 参数真的写进去了吗 ---------- */
        L("3) 参数读回");
        var ls = txt.property("ADBE Layer Styles");
        function grpOf(pfx) {
            for (var g = 1; g <= ls.numProperties; g++) {
                var gg = ls.property(g);
                if (("" + gg.matchName).indexOf(pfx + "/") === 0) return gg;
            }
            return null;
        }
        function valOf(pfx, suffix) {
            var grp = grpOf(pfx);
            if (!grp) return null;
            for (var p = 1; p <= grp.numProperties; p++) {
                var ch = grp.property(p);
                if (("" + ch.matchName) === pfx + "/" + suffix) return ch.value;
            }
            return null;
        }

        ok(Math.abs(valOf("dropShadow", "blur") - 24) < 0.01, "投影 size = " + valOf("dropShadow", "blur") + "（要 24）");
        ok(Math.abs(valOf("dropShadow", "distance") - 10) < 0.01, "投影 distance = " + valOf("dropShadow", "distance") + "（要 10）");
        var cHex = LS.colorToHex(valOf("solidFill", "color"));
        ok(cHex === "#FF8A00", "颜色叠加颜色 = " + cHex + "（要 #FF8A00）");
        ok(Math.abs(valOf("bevelEmboss", "strengthRatio") - 150) < 0.01, "浮雕 depth = " + valOf("bevelEmboss", "strengthRatio") + "（要 150）");
        ok(Math.abs(valOf("frameFX", "size") - 4) < 0.01, "描边 size = " + valOf("frameFX", "size") + "（要 4）");
        L("");

        /* ---------- 4) 再 apply 一次不改参数（防止命令重置） ---------- */
        L("4) 重复 apply 不重置参数");
        var r5 = LS.apply(txt, "dropShadow", { size: 24, distance: 10 });
        ok(r5.ok, "再 apply 一次投影 ok（" + r5.via + "）");
        ok(Math.abs(valOf("dropShadow", "blur") - 24) < 0.01, "投影 size 还是 " + valOf("dropShadow", "blur") + "（没被重置成 5）");
        L("");

        /* ---------- 5) 关掉一个 ---------- */
        L("5) 关掉样式");
        var r6 = LS.remove(txt, "frameFX");
        ok(r6.ok, "关描边 ok");
        ok(LS.list(txt).frameFX === false, "读回 描边 enabled=false");
        var r6b = LS.apply(txt, "frameFX", { size: 4, color: "#FFFFFF" });
        ok(r6b.ok, "再开回来 ok（" + r6b.via + "）");
        L("");

        /* ---------- 6) 真·模糊 ---------- */
        L("6) 高斯模糊（效果，不是样式）");
        var r7 = LS.blur(txt, 6);
        ok(r7.ok, "加高斯模糊 " + (r7.ok ? r7.applied.join(" ") : r7.errors.join(" / ")));
        ok(LS.hasBlur(txt) === true, "读回 有高斯模糊");
        L("");

        /* ---------- 7) 另一个图层：整层颜色叠加 ---------- */
        L("7) 底板也加一层（验证多图层）");
        var r8 = LS.apply(plate, "dropShadow", { size: 40, distance: 0, opacity: 80, color: "#000000" });
        ok(r8.ok, "底板投影 " + (r8.ok ? r8.applied.join(" ") : r8.errors.join(" / ")));
        L("");

        /* ---------- 8) 导图 ---------- */
        L("8) 导一张画面");
        var pngOk = false;
        try {
            if (PNG_PATH) {
                comp.saveFrameToPng(0, File(PNG_PATH));
                /* ★ 实测：saveFrameToPng 是【异步落盘】的，刚调完立刻 exists 还是 false。
                   所以要等一会儿再判，最多等 3 秒。 */
                var pf = null;
                for (var pw = 0; pw < 30; pw++) {
                    $.sleep(100);
                    pf = File(PNG_PATH);
                    if (pf.exists && pf.length > 0) { pngOk = true; break; }
                }
                ok(pngOk, "PNG：" + PNG_PATH + (pngOk ? "（" + Math.round(pf.length / 1024) + " KB）" : "（等 3 秒还是没生成）"));
            }
        } catch (ePng) {
            ok(false, "导图失败：" + ePng);
        }
        L("");

        L("汇总：" + (fails === 0 ? "PASS" : "FAIL（" + fails + " 项没通过）"));
    } catch (eAll) {
        fails++;
        L("★整体出错：" + eAll);
        try { L("  行号 " + eAll.line); } catch (eLine) {}
    } finally {
        /* 删临时合成（PNG 已落盘，不受影响） */
        try {
            if (comp) { comp.remove(); L("（临时合成已删）"); }
        } catch (eRm) {
            L("（临时合成没删掉，手动删 " + COMP_NAME + "）");
        }
    }

    var text = lines.join("\n");

    /* 报告落盘 */
    try {
        if (TXT_PATH) {
            var f = File(TXT_PATH);
            f.encoding = "UTF-8";
            if (f.open("w")) { f.write(text); f.close(); }
        }
    } catch (eW) {}

    return text;
})();
