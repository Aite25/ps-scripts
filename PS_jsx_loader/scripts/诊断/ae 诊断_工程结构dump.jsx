// ===========================================================================
// ae 诊断_工程结构 dump
// ---------------------------------------------------------------------------
// 目的：把当前 AE 工程的【合成树 + 每个合成的图层 + 图层源】原样导出成文本，
//       用来核对 ae 08 说的"根合成只有 2 层"到底是怎么回事。
//
// 用法（在 After Effects 里）：
//   文件 > 脚本 > 运行脚本文件…  选本文件
//   跑完会弹窗告诉你输出路径。
//
// 输出：%TEMP%\ae_结构dump.txt
//       （同时会在工程文件旁边留一份，如果工程已保存）
// ===========================================================================

(function () {

var OUT = [];
function p(s) { try { OUT.push("" + s); } catch (e) {} }

function safeName(it) {
    try { return "" + it.name; } catch (e) { return "?"; }
}

p("===== AE 工程结构 dump =====");
p("时间：" + (new Date()).toString());
p("");
try {
    if (!app.project) { p("★ 没有打开的工程"); throw new Error("NO_PROJECT"); }
} catch (eP) {
    alert("没有打开的 AE 工程。");
    return;
}
try { p("工程文件：" + (app.project.file ? app.project.file.fsName : "（未保存）")); } catch (eF) {}
try { p("工程条目数：" + app.project.numItems); } catch (eN) {}
p("");

var nComp = 0, nFoot = 0, nFolder = 0;

/* 递归列一个容器（rootFolder 或 FolderItem）*/
function dumpFolder(folder, depth) {
    var pad = "";
    for (var d = 0; d < depth; d++) pad += "  ";
    var cnt = 0;
    try { cnt = folder.numItems; } catch (e0) { cnt = 0; }
    for (var i = 1; i <= cnt; i++) {
        var it = null;
        try { it = folder.item(i); } catch (e1) { continue; }
        if (!it) continue;

        if (it instanceof FolderItem) {
            nFolder++;
            p(pad + "[文件夹] " + safeName(it));
            dumpFolder(it, depth + 1);
            continue;
        }

        if (it instanceof CompItem) {
            nComp++;
            var nL = 0;
            try { nL = it.numLayers; } catch (e2) { nL = 0; }
            p(pad + "[合成] " + safeName(it) + "　层数=" + nL +
              "　尺寸=" + (function () { try { return it.width + "x" + it.height; } catch (e) { return "?"; } })());
            for (var k = 1; k <= nL; k++) {
                var L = null;
                try { L = it.layer(k); } catch (e3) { continue; }
                if (!L) continue;
                var sTxt = "（无源）";
                try {
                    var s = L.source;
                    if (s) {
                        if (s instanceof CompItem) sTxt = "合成「" + safeName(s) + "」（" + s.numLayers + " 层）";
                        else sTxt = "素材「" + safeName(s) + "」";
                    }
                } catch (e4) { sTxt = "（读源失败）"; }
                var vis = "";
                try { vis = (L.enabled === false) ? "　[关灯]" : ""; } catch (e5) {}
                p(pad + "    " + k + ". " + safeName(L) + "　源=" + sTxt + vis);
            }
            continue;
        }

        nFoot++;
        p(pad + "[素材] " + safeName(it));
    }
}

try {
    dumpFolder(app.project.rootFolder, 0);
} catch (eD) {
    p("★ 遍历出错：" + eD);
}

p("");
p("===== 汇总 =====");
p("合成 " + nComp + " 个，文件夹 " + nFolder + " 个，素材 " + nFoot + " 个");
p("");

/* 特别标出：含 __AE_ 开头图层的合成（根合成的特征）*/
p("===== 含 __AE_ 图层的合成 =====");
try {
    (function rec(folder) {
        for (var i = 1; i <= folder.numItems; i++) {
            var it = null;
            try { it = folder.item(i); } catch (e0) { continue; }
            if (!it) continue;
            if (it instanceof FolderItem) { rec(it); continue; }
            if (!(it instanceof CompItem)) continue;
            var hits = [];
            for (var k = 1; k <= it.numLayers; k++) {
                var L = null;
                try { L = it.layer(k); } catch (e1) { continue; }
                var nm = "";
                try { nm = "" + L.name; } catch (e2) { nm = ""; }
                if (nm.length >= 6 && nm.substring(0, 6) === "__AE_") {
                    var srcN = "";
                    try { srcN = L.source ? ("" + L.source.name) : ""; } catch (e3) {}
                    hits.push(k + ". " + nm + "（源=" + srcN + "）");
                }
            }
            if (hits.length) {
                p("  「" + safeName(it) + "」(" + it.numLayers + " 层)：" + hits.join("；"));
            }
        }
    })(app.project.rootFolder);
} catch (eAE) {
    p("  ★ 出错：" + eAE);
}

var txt = OUT.join("\n");

/* 写到 TEMP */
var outPath = "";
try {
    var f = File(Folder.temp.fsName + "/ae_结构dump.txt");
    f.encoding = "UTF-8";
    if (f.open("w")) {
        try { f.write(txt + "\n"); } finally { try { f.close(); } catch (eC) {} }
        outPath = f.fsName;
    }
} catch (eW) {}

/* 再写一份到工程旁边（如果工程已保存）*/
try {
    if (app.project.file && app.project.file.parent) {
        var f2 = File(app.project.file.parent.fsName + "/ae_结构dump.txt");
        f2.encoding = "UTF-8";
        if (f2.open("w")) { try { f2.write(txt + "\n"); } finally { try { f2.close(); } catch (eC2) {} } }
    }
} catch (eW2) {}

alert("已导出 AE 工程结构。\n\n" +
      (outPath ? ("文件：\n" + outPath) : "（写 TEMP 失败，请看弹窗内容）") +
      "\n\n合成 " + nComp + " 个，文件夹 " + nFolder + " 个，素材 " + nFoot + " 个");

})();
