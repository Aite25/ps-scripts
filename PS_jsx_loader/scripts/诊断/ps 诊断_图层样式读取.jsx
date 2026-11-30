/* ps 诊断_图层样式读取.jsx
 *
 * 目的：查清「装饰-光点」这个文件夹到底有没有图层样式，
 *       以及 ps 07 读出来的东西是从哪一层来的。
 *
 * 用法：在 PS 里跑本脚本（面板里点，或 文件 > 脚本 > 浏览）
 * 结果：%TEMP%\ps_样式诊断.txt
 */

#target photoshop

(function () {
    var doc = app.activeDocument;
    var T = charIDToTypeID, S = stringIDToTypeID, C = charIDToTypeID;

    function sid(s) { try { return stringIDToTypeID(s); } catch (e) { return false; } }
    function cid(s) { try { return charIDToTypeID(s); } catch (e) { return false; } }
    function getId(L) { try { return L.id; } catch (e) { return -1; } }

    /* 按 id 取图层描述符 */
    /* ★ 两段式（和 ps 07 的 descOf 一致）：
       先 Prpr/null，失败再直接按 id 取整个图层描述符。
       实测：这套 PS 上第一段会返回 null，必须靠第二段兜底。 */
    function descOfId(id) {
        try {
            var ref = new ActionReference();
            ref.putProperty(cid("Prpr"), cid("null"));
            ref.putIdentifier(cid("Lyr "), id);
            var d1 = executeActionGet(ref);
            if (d1 && d1.count > 0) return d1;
        } catch (e1) {}
        try {
            var r2 = new ActionReference();
            r2.putIdentifier(cid("Lyr "), id);
            return executeActionGet(r2);
        } catch (e2) { return null; }
    }

    var out = [];
    function L2(s) { out.push("" + s); }

    L2("=== 图层样式诊断 ===");
    L2("时间: " + (new Date()).toString());
    L2("文档: " + doc.name + "   图层数: " + doc.layers.length);
    try { L2("当前活动图层: " + doc.activeLayer.name + "  id=" + doc.activeLayer.id); } catch (e0) {}
    L2("");

    /* 把 Lefx 里的 9 种效果逐个列出来：enabled / present */
    var EFFECT_KEYS = ["dropShadowMulti", "innerShadowMulti", "outerGlow", "innerGlow",
                       "bevelEmboss", "chromeFX", "solidFill", "gradientFill", "frameFXMulti"];

    function dumpEffects(d, indent) {
        var k = sid("layerEffects");
        if (k === false || !d.hasKey(k)) {
            L2(indent + "没有 layerEffects 键");
            return false;
        }
        var fx = d.getObjectValue(k);
        L2(indent + "有 layerEffects 键，内容：");
        for (var i = 0; i < EFFECT_KEYS.length; i++) {
            var ek = sid(EFFECT_KEYS[i]);
            if (ek === false || !fx.hasKey(ek)) continue;
            var line = indent + "  · " + EFFECT_KEYS[i];
            try {
                var v = fx.getObjectValue(ek);
                var en = "?", pre = "?";
                try { var sk = sid("enabled"); if (sk !== false && v.hasKey(sk)) en = v.getBoolean(sk); } catch (e1) {}
                try { var pk = sid("present"); if (pk !== false && v.hasKey(pk)) pre = v.getBoolean(pk); } catch (e2) {}
                line += "  enabled=" + en + "  present=" + pre;
                /* 颜色和透明度，帮助判断是不是"白色 100%" 这种 */
                try {
                    var ck = sid("color");
                    if (ck !== false && v.hasKey(ck)) {
                        var c = v.getObjectValue(ck);
                        var r = c.getDouble(sid("red")), gg = c.getDouble(sid("grain")), b = c.getDouble(sid("blue"));
                        line += "  color=" + Math.round(r) + "," + Math.round(gg) + "," + Math.round(b);
                    }
                } catch (e3) {}
                try {
                    var ok = sid("opacity");
                    if (ok !== false && v.hasKey(ok)) line += "  opacity=" + v.getInteger(ok);
                } catch (e4) {}
            } catch (eAll) { line += "  (读不出 " + eAll + ")"; }
            L2(line);
        }
        return true;
    }

    /* 按 id 处理一层 */
    function inspect(id, label) {
        L2("--- " + label);
        var d = descOfId(id);
        if (!d) { L2("    ✗ 拿不到描述符（id=" + id + "）"); return; }
        try { L2("    id=" + id + "  name=" + d.getString(sid("name"))); } catch (e1) { L2("    id=" + id + "  (名字读不出)"); }
        dumpEffects(d, "    ");
        L2("");
    }

    /* 找到 埃塔-精一 */
    function findLayer(layers, name) {
        for (var i = 0; i < layers.length; i++) {
            if (layers[i].name === name) return layers[i];
        }
        return null;
    }

    var eta = findLayer(doc.layers, "埃塔-精一");
    if (!eta) { L2("✗ 顶层找不到「埃塔-精一」"); writeOut(); return; }
    inspect(eta.id, "埃塔-精一（顶层组）");

    var bg = findLayer(eta.layers, "背景");
    if (!bg) { L2("✗ 「埃塔-精一」里找不到「背景」"); }
    else {
        inspect(bg.id, "背景（组）");
        var zd = findLayer(bg.layers, "装饰-光点");
        if (!zd) { L2("✗ 「背景」里找不到「装饰-光点」"); }
        else {
            inspect(zd.id, "装饰-光点（★ 本次重点）");

            /* 它自己是不是组？子层有没有样式 */
            L2("--- 装饰-光点 的子层 ---");
            try {
                if (zd.typename === "LayerSet") {
                    for (var j = 0; j < zd.layers.length; j++) {
                        var ch = zd.layers[j];
                        L2("  子层 " + (j + 1) + ": " + ch.name + "  id=" + ch.id + "  type=" + ch.typename);
                        var cd = descOfId(ch.id);
                        if (cd) dumpEffects(cd, "      ");
                    }
                } else {
                    L2("  （它不是组，是 " + zd.typename + "）");
                }
            } catch (e2) { L2("  读子层出错: " + e2); }

            /* 再看一眼"背景"下面所有层的样式情况，找出谁有白色光晕+白色叠加 */
            L2("");
            L2("--- 「背景」直接子层的样式一览（找谁有 outerGlow+solidFill）---");
            try {
                for (var k = 0; k < bg.layers.length; k++) {
                    var one = bg.layers[k];
                    var od = descOfId(one.id);
                    var summary = "";
                    if (od) {
                        var lk = sid("layerEffects");
                        if (lk !== false && od.hasKey(lk)) {
                            var fx2 = od.getObjectValue(lk);
                            var names = [];
                            for (var m = 0; m < EFFECT_KEYS.length; m++) {
                                var ek2 = sid(EFFECT_KEYS[m]);
                                if (ek2 === false || !fx2.hasKey(ek2)) continue;
                                try {
                                    var vv = fx2.getObjectValue(ek2);
                                    var sk2 = sid("enabled");
                                    var p2 = sid("present");
                                    var en2 = (sk2 !== false && vv.hasKey(sk2)) ? vv.getBoolean(sk2) : false;
                                    var pre2 = (p2 !== false && vv.hasKey(p2)) ? vv.getBoolean(p2) : false;
                                    if (en2 || pre2) names.push(EFFECT_KEYS[m] + "(en=" + en2 + ",pre=" + pre2 + ")");
                                } catch (e3) {}
                            }
                            summary = names.length ? names.join(" ") : "（空 Lefx）";
                        } else summary = "无样式";
                    }
                    L2("  " + (k + 1) + ". " + one.name + "  id=" + one.id + "  -> " + summary);
                }
            } catch (e4) { L2("  出错: " + e4); }
        }
    }

    function writeOut() {
        try {
            var f = new File(Folder.temp.fsName + "/ps_样式诊断.txt");
            f.encoding = "UTF-8";
            f.open("w");
            f.write(out.join("\r\n"));
            f.close();
            alert("诊断完成。\n结果写到：\n" + f.fsName);
        } catch (e) { alert("写文件失败：" + e + "\n\n" + out.join("\n")); }
    }

    writeOut();
})();
