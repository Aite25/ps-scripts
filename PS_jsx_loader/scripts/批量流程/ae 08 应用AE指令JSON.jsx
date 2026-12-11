// ===========================================================================
// ae 08 应用AE指令JSON
// ---------------------------------------------------------------------------
// 【最简入口】：只做一件事 —— 定位导入 PSD 对应的 _ae.json，然后交给引擎处理。
//
// 标准用法（一步到位，不依赖任何目录枚举）：
//   1. 引擎路径已写死在下面的 ENGINE_PATH 里（通常不用改）
//   2. 引擎的完整路径填在下面的 ENGINE_PATH（默认值就是正确路径，通常不用改）
//   3. 以后直接跑本脚本即可
//
// 手动导入 PS 文件的流程：
//   文件 > 导入 > 文件 -> 选 psd/psb
//     Import Kind: Composition - Retain Layer Sizes
//     勾上 Editable Layer Styles
//   然后跑本脚本，自动读取路径文字层或同目录的 <原名>_ae.json
//
// ★ 为什么不"自动找引擎"：实测某些 AE 环境下 getFiles() 返回的 .name 是
//   URL 编码的（ae_lib%20%E5%BC%95%E6%93%8E_...），中文匹配永远失败，
//   于是报"找不到引擎文件"。所以这里【写死完整路径】+【直接试 File().exists】，
//   完全不用 getFiles()。
// ===========================================================================

(function () {

/* ==========================================================================
 * ★ 引擎路径：写死在这里最可靠（引擎换位置只改这一行）
 * ========================================================================== */
// 尝试还原 Photoshop 灰色「下一图层」混合颜色带。false 可关闭本次处理。
var RESTORE_BLEND_IF = true;
var ENGINE_PATH = "C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/批量流程/ae_lib 引擎_应用AE指令.jsx";
var ENGINE_NAME = "ae_lib 引擎_应用AE指令.jsx";

/* ---------------- 1) 选 JSON ---------------- */
var jsonPath = "";
try {
    if (typeof arguments !== "undefined" && arguments && arguments.length > 0 && arguments[0]) {
        jsonPath = "" + arguments[0];
    }
} catch (eArg) {}

// 优先限定在当前合成及其预合成内；多个候选时交给用户选择。
function locateJobs(project) {
    if (!project) return [];
    var visited = {}, hits = {}, files = [];
    function add(file) {
        if (!file || !file.exists) return;
        var k = file.fsName.toLowerCase();
        if (!hits[k]) { hits[k] = true; files.push(file); }
    }
    function visit(item) {
        if (!item || visited[item.id]) return;
        visited[item.id] = true;
        if (item instanceof CompItem) {
            for (var j = 1; j <= item.numLayers; j++) {
                var layer = item.layer(j);
                if (layer.name.indexOf("__AE_JSON") === 0) {
                    try {
                        var value = layer.property("ADBE Text Properties").property("ADBE Text Document").value;
                        var text = value.text.replace(/^\s+|\s+$/g, "");
                        if (text) add(File(text));
                    } catch (ignored) {}
                }
                var source = null;
                try { source = layer.source; } catch (ignoredSource) {}
                visit(source);
            }
        } else if (item instanceof FootageItem) {
            var f = item.file;
            if (f && /\.ps[db]$/i.test(f.fsName))
                add(File(f.fsName.replace(/\.ps[db]$/i, "_ae.json")));
        }
    }
    for (var i = 1; i <= project.numItems; i++) visit(project.item(i));
    return files;
}

function chooseJobs(jobs, comp, layers) {
    for (var k = 0; k < layers.length; k++) {
        var layer = layers[k], match = null;
        for (var j = 0; j < jobs.length; j++) {
            var scope = jobs[j].scope;
            if (!scope.legacy && scope.root.id === comp.id && scope.anchor.index === layer.index) {
                match = jobs[j];
                break;
            }
        }
        if (match || layer.name === "__AE_结构" || (layer.source && layer.source.name === "__AE_结构")) {
            if (layers.length !== 1) throw Error("强制重跑时，请只选中一个 __AE_结构 图层。");
            if (!match) throw Error("选中的结构层无法匹配 JSON，请检查路径。");
            match.scope.forceReplay = true;
            return [match];
        }
    }
    var pending = [], i;
    for (i = 0; i < jobs.length; i++) if (jobs[i].count === 0) pending.push(jobs[i]);
    if (pending.length <= 1) return pending;
    var w = new Window("dialog", "AE08 · 选择要处理的 PSD / PSB");
    w.alignChildren = "fill";
    w.add("statictext", undefined, "仅处理勾选的主合成。已有完成标记的合成会跳过。");
    var page = 0, size = 8, rows = [], nav = w.add("group");
    var prev = nav.add("button", undefined, "上一页"), info = nav.add("statictext", undefined, "000 / 000");
    var next = nav.add("button", undefined, "下一页");
    for (i = 0; i < jobs.length; i++) jobs[i].checked = jobs[i].count === 0;
    for (i = 0; i < Math.min(size, jobs.length); i++) {
        var box = w.add("checkbox", undefined, "");
        box.preferredSize.width = 480;
        box.onClick = function () { jobs[this.jobIndex].checked = this.value; };
        rows.push(box);
    }
    function draw() {
        for (var r = 0; r < rows.length; r++) {
            var index = page * size + r, b = rows[r], job = jobs[index];
            b.visible = !!job;
            if (!job) continue;
            b.jobIndex = index;
            b.text = job.scope.root.name + "  [ID " + job.scope.root.id + "]  ·  " +
                (job.count ? "已完成，跳过" : "增量处理");
            b.helpTip = job.file.fsName;
            b.value = job.checked;
            b.enabled = job.count === 0;
        }
        prev.enabled = page > 0;
        next.enabled = (page+1)*size < jobs.length;
        info.text = (page+1) + " / " + Math.ceil(jobs.length/size);
    }
    prev.onClick = function () { page--; draw(); };
    next.onClick = function () { page++; draw(); };
    var buttons = w.add("group");
    buttons.alignment = "right";
    buttons.add("button", undefined, "处理所选", {name:"ok"});
    buttons.add("button", undefined, "取消", {name:"cancel"});
    draw();
    if (w.show() !== 1) return [];
    var selected = [];
    for (i = 0; i < pending.length; i++) if (pending[i].checked) selected.push(pending[i]);
    return selected;
}

/* ---------------- 2) 找引擎（不用 getFiles） ---------------- */
function tryFile(p) {
    try { var f = File(p); return (f && f.exists) ? f : null; } catch (e) { return null; }
}

var eng = tryFile(ENGINE_PATH);
var engPath = ENGINE_PATH;

if (!eng) {
    /* 退一步：按"脚本自己所在目录"和几个已知目录，直接拼完整文件名试。
       ★ 不枚举目录 —— 绕开 getFiles() 的 URL 编码问题。 */
    var dirs = [];
    try { var self = File($.fileName); if (self && self.parent) dirs.push(self.parent.fsName); } catch (eS1) {}
    try {
        var self2 = File(decodeURI("" + $.fileName));
        if (self2 && self2.parent) dirs.push(self2.parent.fsName);
    } catch (eS2) {}
    dirs.push("C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/批量流程");
    dirs.push("C:/Program Files (x86)/Common Files/Adobe/CEP/extensions/PS_jsx_loader/scripts/诊断");

    for (var i = 0; i < dirs.length; i++) {
        if (!dirs[i]) continue;
        var c = tryFile(dirs[i] + "/" + ENGINE_NAME);
        if (c) { eng = c; engPath = c.fsName; break; }
    }
}

if (!eng) {
    var triedList = "  1. " + ENGINE_PATH + "\n";
    triedList += "  2. <脚本所在目录>/" + ENGINE_NAME + "\n";
    triedList += "  3. C:/.../scripts/批量流程/" + ENGINE_NAME + "\n";
    triedList += "  4. C:/.../scripts/诊断/" + ENGINE_NAME + "\n";
    alert("找不到引擎文件。\n\n我试过这些路径：\n" + triedList + "\n" +
          "$.fileName = " + $.fileName + "\n\n" +
          "请确认 " + ENGINE_NAME + " 在哪里，\n" +
          "然后把它的完整路径填到本脚本开头的 ENGINE_PATH 那一行。");
    return;
}

/* ---------------- 3) 加载引擎 ---------------- */


try {
    $.evalFile(eng);
} catch (eEval) {
    alert("加载引擎失败：\n" + engPath + "\n\n" + eEval);
    return;
}

/* ---------------- 4) 跑 ---------------- */
try {
    var previousJson = $.global.AE_HANDOFF_JSON;
    var previousQuiet = $.global.AE_HANDOFF_QUIET;
    $.global.AE_HANDOFF_QUIET = true;
    var comp = app.project.activeItem;
    var layers = comp instanceof CompItem ? comp.selectedLayers : [];
    var files = jsonPath ? [File(jsonPath)] : locateJobs(app.project);
    if (!files.length) {
        var picked = File.openDialog("选择 PSD / PSB 对应的 _ae.json", "*.json");
        if (!picked) return;
        files.push(picked);
    }
    var jobs = [], owners = {};
    for (var i = 0; i < files.length; i++) {
        var file = files[i], data = AE_ReadJson(file);
        var scopes = AE_bindJson(file, data, true);
        for (var j = 0; j < scopes.length; j++) {
            var scope = scopes[j], id = scope.root.id;
            if (owners[id]) throw Error("主合成匹配到多个结构层或 JSON，请检查：" + scope.root.name);
            owners[id] = true;
            jobs.push({file:file, scope:scope, count:AE_completionCount(scope), how:"工程主合成 " + scope.root.name});
        }
    }
    if (!jobs.length) throw Error("没有找到与 JSON 对应的 __AE_结构 主合成。");
    var selected = chooseJobs(jobs, comp, layers);
    for (var a = 0; a < selected.length; a++) {
        for (var b = 0; b < jobs.length; b++) {
            if (selected[a] === jobs[b]) continue;
            var seen = selected[a].scope.seen, other = jobs[b].scope.seen;
            for (var key in seen) if (other[key])
                throw Error("两个主合成共用预合成，无法独立处理：" + selected[a].scope.root.name + " / " + jobs[b].scope.root.name);
        }
    }
    if (selected.length) {
        for (var n=0;n<selected.length;n++) selected[n].scope.restoreBlendIf = RESTORE_BLEND_IF;
        AEHandoffRun(true, selected);
    }
} catch (eRun) {
    alert("执行失败：\n" + String(eRun));
} finally {
    $.global.AE_HANDOFF_JSON = previousJson;
    $.global.AE_HANDOFF_QUIET = previousQuiet;
}

})();
