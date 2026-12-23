// Delete only detached helper comps. Imported references can be reused on replay.
function AE_releaseBlendIfComp(c) {
    if (!(c instanceof CompItem) || c.comment!=="AE08 Blend If backdrop" || c.usedIn.length) return;
    var children=[], seen={};
    for(var i=1;i<=c.numLayers;i++) {
        var src=c.layer(i).source;
        if(src instanceof CompItem && src.comment==="AE08 Blend If backdrop" && !seen[src.id]) {
            children.push(src);seen[src.id]=true;
        }
    }
    c.remove();
    for(var j=0;j<children.length;j++) if(isValid(children[j])) AE_releaseBlendIfComp(children[j]);
}
function AE_staticBlendIf(jsonFile,name) {
    var f=File(jsonFile.fsName.replace(/\.json$/i,"")+"_BlendIf/"+name);
    if(!f.exists) throw Error("找不到静态颜色带遮罩："+f.fsName);
    for(var i=1;i<=app.project.numItems;i++){
        var it=app.project.item(i);
        if(it instanceof FootageItem && it.file && it.file.fsName===f.fsName){it.mainSource.reload();return it;}
    }
    return app.project.importFile(new ImportOptions(f));
}
// AE ignores a matte's own track matte when sampling it directly. Render the
// two coverages over black inside a precomp before sampling its luminance.
function AE_combineMattes(comp, color, upstream, type, tag, made, added) {
    var idx=color.index, srcIdx=upstream.index;
    var inner=comp.duplicate();made.push(inner);inner.comment="AE08 Blend If backdrop";
    inner.name="__AE_双遮罩_"+tag.split(" ").pop();
    var mask=inner.layer(idx),src=inner.layer(srcIdx);
    var keep={}, keepContext=false;
    function externalRefs(group){
        for(var k=1;k<=group.numProperties;k++){
            var prop=group.property(k);
            if(prop.propertyType!==PropertyType.PROPERTY){if(externalRefs(prop))return true;}
            else if((prop.canSetExpression && prop.expressionEnabled) ||
                prop.propertyValueType===PropertyValueType.LAYER_INDEX && prop.value) return true;
        }
        return false;
    }
    function retain(l){
        if(!l || keep[l.id])return;
        keep[l.id]=true;
        if(l.threeDLayer || externalRefs(l))keepContext=true;
        retain(l.parent);retain(l.trackMatteLayer);
    }
    retain(mask);retain(src);
    for(var i=inner.numLayers;i>=1;i--){
        var l=inner.layer(i);l.locked=false;
        if(!keepContext && !keep[l.id]){l.remove();continue;}
        if(l.solo)l.solo=false;
        l.enabled=false;if(l.hasAudio && l.audioEnabled)l.audioEnabled=false;
    }
    mask.enabled=true;mask.setTrackMatte(src,type);src.enabled=false;
    var black=inner.layers.addSolid([0,0,0],"遮罩黑底",comp.width,comp.height,comp.pixelAspect,comp.duration);
    black.moveToEnd();
    var out=comp.layers.add(inner);added.push(out);out.moveBefore(color);out.comment=tag;
    var link=out.property("ADBE Effect Parade").addProperty("ADBE Layer Control");
    link.name="AE08 原遮罩 "+Number(type);link.property(1).setValue(upstream.index);
    out.enabled=false;return out;
}
function AE_readOriginalMatte(comp, carrier) {
    var fx=carrier.property("ADBE Effect Parade");
    for(var i=1;fx && i<=fx.numProperties;i++){
        var m=/^AE08 原遮罩 (\d+)$/.exec(fx.property(i).name);
        if(m){var idx=fx.property(i).property(1).value;
            if(!idx)throw Error("原轨道遮罩引用失效");
            var types=[TrackMatteType.ALPHA,TrackMatteType.ALPHA_INVERTED,TrackMatteType.LUMA,TrackMatteType.LUMA_INVERTED];
            for(var j=0;j<types.length;j++)if(Number(types[j])===Number(m[1]))return {layer:comp.layer(idx),type:types[j]};
        }
    }
    return null;
}
function AE_restoreBlendIf(scope, rows, report, jsonFile) {
    if (!scope || scope.restoreBlendIf === false || !rows) return true;
    var ok = true;
    for (var i = 0; i < rows.length; i++) {
        var rec = rows[i], comp = scope.root, layer = null, matte = null;
        var created=[], added=[], previous=[], oldType, upstream=null, upstreamType, upstreamEnabled, owned=false;
        var old = null, oldEnabled = false, tag = "AE08 Blend If " + rec.id;
        try {
            var parents=[];
            for (var j = 0; j < rec.path.length; j++) {
                var part = rec.path[j], hits = [];
                for (var n = 1; n <= comp.numLayers; n++)
                    if (comp.layer(n).name === part.name) hits.push(comp.layer(n));
                if (hits.length !== part.total) throw Error("同名层数量不匹配：" + part.name);
                layer = hits[part.ordinal-1];
                if (!layer.enabled) break;
                if (j+1 < rec.path.length) {
                    if (!(layer.source instanceof CompItem)) throw Error("找不到子合成：" + part.name);
                    parents.push(layer);comp = layer.source;
                }
            }
            if (layer && !layer.enabled) continue;
            var gray = null;
            for (var k = 0; k < rec.ranges.length; k++) {
                var r = rec.ranges[k];
                if (r.srcBlackMin || r.srcBlackMax || r.srcWhiteMin !== 255 || r.srcWhiteMax !== 255)
                    throw Error("暂不支持本图层滑块");
                if (r.destBlackMin || r.destBlackMax || r.destWhiteMin !== 255 || r.desaturate !== 255) {
                    if (r.channel !== "gray") throw Error("暂不支持独立颜色通道");
                    gray = r;
                }
            }
            if (!gray) continue;
            old = layer.trackMatteLayer;
            owned = old && old.comment === tag;
            if (old) {
                oldType=layer.trackMatteType;
                oldEnabled=old.enabled;
                if (!owned) {upstream=old;upstreamType=oldType;}
                else if (old.trackMatteLayer) {upstream=old.trackMatteLayer;upstreamType=old.trackMatteType;}
            }
            if (!rec.staticMatte) throw Error("缺少静态颜色带遮罩，请用新版 PS07 重新导出 JSON 和遮罩素材");
            var step="混合颜色带（静态）";
            if (owned && AE_skipFinishedStep(layer,step)) continue;
            {
                // Earlier track-matte steps can reconnect the original matte on replay.
                for(var oi=1;oi<=comp.numLayers;oi++){
                    var ol=comp.layer(oi);
                    if(ol!==old && (ol.comment===tag || ol.comment===tag+" component" || ol.comment===tag+" threshold")) {
                        previous.push(ol);
                        if (owned && ol.comment===tag+" threshold" && ol.trackMatteLayer) {
                            upstream=ol.trackMatteLayer;upstreamType=ol.trackMatteType;
                        }
                    }
                }
            }
            if(owned){
                var saved=AE_readOriginalMatte(comp,old);
                for(var si=0;!saved && si<previous.length;si++)saved=AE_readOriginalMatte(comp,previous[si]);
                if(saved){upstream=saved.layer;upstreamType=saved.type;}
            }
            if (upstream) upstreamEnabled=upstream.enabled;
            var still=AE_staticBlendIf(jsonFile,rec.staticMatte);
            var center=[still.width/2,still.height/2];
            for(var pi=0;pi<parents.length;pi++) center=parents[pi].compPointToSource(center);
            matte=comp.layers.add(still);
            matte.property("ADBE Transform Group").property("ADBE Position").setValue(center);
            matte.moveBefore(layer);matte.comment=tag;matte.name="__AE_静态颜色带_"+rec.id;
            layer.setTrackMatte(matte,TrackMatteType.LUMA);
            matte.enabled=false;
            if(upstream){
                var dual=AE_combineMattes(comp,matte,upstream,upstreamType,tag,created,added);
                layer.setTrackMatte(dual,TrackMatteType.LUMA);
                dual.enabled=false;matte.remove();matte=dual;added.pop();
                upstream.enabled=upstreamEnabled;
            }
            AE_finishStep(layer,step);
            for(var oi=0;oi<previous.length;oi++){
                var detached=previous[oi].source;previous[oi].remove();AE_releaseBlendIfComp(detached);
            }
            if (owned) {
                var previousSource=old.source;
                old.remove();
                AE_releaseBlendIfComp(previousSource);
            }
            if(upstream) report.push("  保留原轨道遮罩："+upstream.name+" → "+matte.name+" → "+layer.name);
            report.push("  ✔ 还原混合颜色带："+comp.name+" / "+layer.name);
        } catch (err) {
            for(var ai=added.length-1;ai>=0;ai--)added[ai].remove();
            if (old && layer && layer.trackMatteLayer!==old) {
                layer.setTrackMatte(old,oldType);old.enabled=oldEnabled;
            }
            if (matte) {
                if (layer && layer.trackMatteLayer === matte) {
                    if (old) {layer.setTrackMatte(old,oldType);old.enabled=oldEnabled;}
                    else layer.removeTrackMatte();
                }
                matte.remove();
            }
            if(upstream) upstream.enabled=upstreamEnabled;
            for(var ci=created.length-1;ci>=0;ci--)if(created[ci].usedIn.length===0)created[ci].remove();
            ok=false;report.push("  混合颜色带未还原："+rec.path[rec.path.length-1].name+" · "+String(err)+" (line "+err.line+")");
        }
    }
    return ok;
}

// ===========================================================================
// AE 共用引擎：读 ps 07 生成的 JSON，对 AE 工程做操作
// ===========================================================================
// 【这不是给人直接双击跑的入口】它被 批量流程\ae 08 应用AE指令JSON.jsx 用
// $.evalFile 加载，调用其中的全局入口 AEHandoffRun()。
//
// ===================== 当前方案（v2，按用户要求改的） =====================
//   对每个 clipAboveFolder 段：
//     ① 关掉 __AE_jsonCopies 这个合成的【眼睛】
//        （在父合成里把引用它的那一层 enabled = false）
//     ② 把副本层从 __AE_jsonCopies 里【复制】到目标合成
//        · 目标合成 = JSON 里 folder.containerChain 那条"图层结构路径"所指的合成
//          （★ 不用合成名字定位 —— 合成可以重名，工程里就有两个「名字」合成）
//        · 落点位置用 index 计算（★ 减去被 AE 丢掉的剪贴蒙版图层）
//        · 复制过去后【还原成 PS 里的原名】（去掉 __AE_ 前缀）
//     ③ 给副本设【alpha 遮罩】，遮罩层 = JSON 里写的那个"文件夹合成"
//        （不再使用 Preserve Underlying Transparency）
//
//   ★ 全程包在【一个】AE 撤销组里（app.beginUndoGroup / endUndoGroup），
//     跑完 Ctrl+Z 一次全撤。
//
// ===================== AE 与 PS 的 index 差异（用户指出） =====================
//   AE 导入 psd/psb 时会【无视剪贴蒙版图层】，所以 AE 里的图层 index 跟
//   PS 里的 index 对不上。JSON 里同时给了 psIndexInContainer 和
//   换算后的 aeIndexInContainer，本脚本优先用后者。
// ===========================================================================

/* ===================== 全局入口（入口脚本调用它） ===================== */
/* ===================== 报告即时落盘 ===================== */
/* 踩过的坑（两道）：
 *   ① 报告原来是在 AE_Apply 最后才整体写文件 -> 中途失败就什么都没留下。
 *      改成"边跑边写"。
 *   ② 但 ExtendScript 的 File.write 是【缓冲】的 —— 只有 close() 才真正落盘。
 *      实测：脚本卡在最后的 alert 上时，报告文件是【0 字节且被占用】，
 *      等于还是读不到任何内容。
 *   所以现在改成：每写一行就"打开(追加) -> 写 -> 关闭"，立刻落盘。
 *   文件很小（百来行），这点开销可以忽略。
 */
/* ===================== 报告即时落盘（双路径，防被占用） ===================== */
/* 踩过的坑（两道）：
 *   ① 报告原来是在 AE_Apply 最后才整体写文件 -> 中途失败就什么都没留下。改成"边跑边写"。
 *   ② ExtendScript 的 File.write 是【缓冲】的，只有 close() 才落盘。
 *      实测卡在弹窗上时报告是 0 字节且被占用。改成每行"开-写-关"，立刻落盘。
 *   ③ close() 没放 finally -> write 一抛错句柄泄漏 -> 文件被 AE 一直占用。
 *      实测：某次运行报告只有 2 字节（只写进一个空行），其余全被占用挡住。
 *      close 一律放 finally；并且加【双路径兜底】：
 *        主路径写不进去（被锁/权限/路径异常）就自动切到 %TEMP% 里同名文件继续写，
 *        并在报告里说明切到了哪里。
 */
/* ===================== 报告即时落盘（全新文件名 + 双写，防被占用） ===================== */
/* 踩过的坑（三道）：
 *   ① 报告原来在 AE_Apply 最后才整体写 -> 中途失败就什么都没留下。改成"边跑边写"。
 *   ② ExtendScript 的 File.write 是【缓冲】的，只有 close() 才落盘。改成每行"开-写-关"。
 *   ③ close() 没放 finally -> write 一抛错句柄泄漏 -> 文件被 AE 一直占用。
 *      close 一律放 finally。
 *   ④ ★ 即使这样，实测仍有两次运行的报告只有【2 字节】（只写进一个空行），
 *      而且 %TEMP% 兜底文件也没生成 —— 说明那个文件名已被 AE 里更早的泄漏句柄
 *      "幽灵占用"，新建同名文件时句柄错乱，open 报成功但数据不知去向。
 *   => 所以现在【每次运行都用带时间戳的全新文件名】作为主报告（绝不可能被预先占用），
 *      同时【尽力】再写一份到 JSON 旁边（方便查看）。弹窗里会把两个路径都列出来。
 */
var AE_RPT = { path: "", path2: "", stamp: "" };

function AE_rptStamp() {
    var d = new Date();
    function p2(n) { return (n < 10 ? "0" : "") + n; }
    return "" + d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + "_" +
           p2(d.getHours()) + p2(d.getMinutes()) + p2(d.getSeconds());
}

/* 往指定路径追加一行；成功返回 true */
function AE_rptWriteTo(path, s) {
    if (!path) return false;
    var rf = null;
    try {
        rf = File(path);
        rf.encoding = "UTF-8";
        if (!rf.open("a")) return false;
        var okW = true;
        try { rf.write(s + "\n"); } catch (eW) { okW = false; }
        finally { try { rf.close(); } catch (eC) {} }
        return okW;
    } catch (e) {
        try { if (rf) rf.close(); } catch (e2) {}
        return false;
    }
}

/* 建一个空文件（能建就返回 true） */
function AE_rptTouch(path) {
    var rf = null;
    try {
        rf = File(path);
        rf.encoding = "UTF-8";
        if (!rf.open("w")) { try { rf.close(); } catch (e0) {} return false; }
        try { rf.write(""); } catch (eW) {} finally { try { rf.close(); } catch (eC) {} }
        return true;
    } catch (e) { try { if (rf) rf.close(); } catch (e2) {} return false; }
}

function AE_rptOpen(jsonFile) {
    var base = jsonFile ? ("" + jsonFile.name).replace(/\.json$/i, "") : "ae08";
    AE_RPT.stamp = AE_rptStamp();
    /* ★ 报告一律写在【JSON 同目录】，和 _ae.json 放一起 —— 不再写桌面。
       文件名固定（同名覆盖），所以同一个 PSD 反复跑只会有最新一份。
       JSON 目录拿不到才退回 %TEMP%。 */
    var __dir = "";
    if (jsonFile && jsonFile.parent) { try { __dir = jsonFile.parent.fsName; } catch (eD0) { __dir = ""; } }
    if (!__dir) { try { __dir = Folder.temp.fsName; } catch (eD1) { __dir = ""; } }
    AE_RPT.path = __dir + "/" + base + "_ae08报告.txt";
    /* 不再写第二份（以前桌面一份 + JSON 旁一份，重复且要找两处） */
    AE_RPT.path2 = "";

    var ok1 = AE_rptTouch(AE_RPT.path);

    AE_rptWrite("===== ae 08 应用AE指令JSON 报告 =====");
    AE_rptWrite("时间：" + (new Date()).toString());
    AE_rptWrite("JSON：" + (jsonFile ? jsonFile.fsName : "?"));
    AE_rptWrite("报告：" + AE_RPT.path + (ok1 ? "" : "　★ 建文件失败"));
    AE_rptWrite("");
}

function AE_rptWrite(s) {
    /* ★ 只写主报告（每行双写两份太慢）。
       次报告（JSON 旁边那份）在收尾时【整体写一次】即可。 */
    AE_rptWriteTo(AE_RPT.path, s);
}

function AE_rptClose() {
    /* 每行都即时落盘且句柄即时释放，这里不留任何打开的句柄。 */
    AE_rptWrite("（报告已即时落盘；文件句柄已释放，不会被 AE 占用）");
    AE_rptWrite("主报告路径：" + AE_RPT.path);
}

function AE_mkReport() {
    var arr = [];
    return {
        push: function (s) { arr.push(s); AE_rptWrite("  " + s); return arr.length; },
        join: function (sep) { return arr.join(sep); },
        toString: function () { return arr.join("\n"); }
    };
}

/* ==========================================================================
 * ★ 从工程里读出 JSON 路径（ps 07 写进镜像根的隐藏文字层「__AE_JSON」）
 * --------------------------------------------------------------------------
 * 为什么用文字层：图层名有长度限制，完整路径常常上百字符；文字层的
 *   textItem.contents 没有这个限制，而且 PS 文字层导入 AE 后仍是文字层，
 *   脚本能直接读 textDocument.text。
 *
 * 找不到就返回 null，调用方再弹"选择 _ae.json"的对话框。
 * ========================================================================== */
function AE_textOf(layer) {
    if (!layer) return "";
    var td = null;
    try { td = layer.property("ADBE Text Properties").property("ADBE Text Document").value; }
    catch (e0) { return ""; }
    if (!td) return "";
    try {
        var t = "" + td.text;
        return t;
    } catch (e1) {}
    try { return "" + td; } catch (e2) {}
    return "";
}

function AE_findJsonInProject(report) {
    var hit = null;
    var LIMIT = 4000, visits = 0;
    (function rec(f, depth) {
        if (hit || depth > 20) return;
        for (var i = 1; i <= f.numItems && !hit; i++) {
            var it = f.item(i);
            if (it instanceof FolderItem) { rec(it, depth + 1); continue; }
            if (!(it instanceof CompItem)) continue;
            for (var k = 1; k <= it.numLayers; k++) {
                if (visits++ > LIMIT) return;
                var L = null;
                try { L = it.layer(k); } catch (e0) { continue; }
                var nm = "";
                try { nm = "" + L.name; } catch (e1) { continue; }
                if (nm.indexOf("__AE_JSON") !== 0) continue;
                var txt = AE_textOf(L);
                if (!txt) continue;
                /* 文字里可能带换行/空白，取第一个像路径的东西 */
                txt = ("" + txt).replace(/^\s+|\s+$/g, "");
                var nl = txt.indexOf("\n");
                if (nl > 0) txt = txt.substring(0, nl);
                txt = txt.replace(/^\s+|\s+$/g, "");
                if (!txt) continue;
                var ff = null;
                try { ff = File(txt); } catch (e2) { ff = null; }
                if (ff && ff.exists) {
                    hit = { file: ff, how: "工程里的「" + nm + "」文字层（合成「" + it.name + "」）" };
                    if (report) report.push("  ✔ 从工程里读到 JSON 路径：" + txt);
                    return;
                }
                if (report) report.push("  · 「" + nm + "」里写的路径不存在：" + txt);
            }
        }
    })(app.project.rootFolder, 0);
    if (!hit && report) report.push("  · 工程里没有找到「__AE_JSON」文字层（或里面路径无效）");
    return hit;
}

/* ★ 从工程里收集所有「__AE_JSON」文字层 —— 一个 PSD 一份 JSON，可能有多份 */
function AE_findAllJsonInProject(report) {
    var out = [];
    var seen = {};
    var LIMIT = 8000, visits = 0;
    (function rec(f, depth) {
        if (depth > 20) return;
        for (var i = 1; i <= f.numItems; i++) {
            var it = f.item(i);
            if (it instanceof FolderItem) { rec(it, depth + 1); continue; }
            if (!(it instanceof CompItem)) continue;
            for (var k = 1; k <= it.numLayers; k++) {
                if (visits++ > LIMIT) return;
                var L = null;
                try { L = it.layer(k); } catch (e0) { continue; }
                var nm = "";
                try { nm = "" + L.name; } catch (e1) { continue; }
                if (nm.indexOf("__AE_JSON") !== 0) continue;
                var txt = AE_textOf(L);
                if (!txt) continue;
                txt = ("" + txt).replace(/^\s+|\s+$/g, "");
                var nl = txt.indexOf("\n");
                if (nl > 0) txt = txt.substring(0, nl);
                txt = txt.replace(/^\s+|\s+$/g, "");
                if (!txt || seen[txt]) continue;
                seen[txt] = 1;
                var ff = null;
                try { ff = File(txt); } catch (e2) { ff = null; }
                if (ff && ff.exists) {
                    out.push({ file: ff, how: "工程里的「" + nm + "」文字层（合成「" + it.name + "」）" });
                } else {
                    if (report) report.push("  · 文字层「" + nm + "」里的路径不存在：" + txt);
                }
            }
        }
    })(app.project.rootFolder, 0);
    return out;
}

var AE_jobScope = null;
var AE_doneLabel = "AE08 已处理";
// The structure layer is reserved for import status. AE can also display
// source composition markers on its layer; count coincident copies only once.
function AE_completionCount(scope) {
    var layerMarks = scope.marker;
    var count = layerMarks.numKeys;
    if (count >= 2 || scope.legacy) return count;
    var source = scope.anchor.source;
    var compMarks = source instanceof CompItem ? source.markerProperty : null;
    if (!compMarks) return count;
    if (compMarks.numKeys >= 2 || !count) return Math.max(count, compMarks.numKeys);
    if (compMarks.numKeys === 1) {
        var projected = scope.anchor.startTime + compMarks.keyTime(1) * scope.anchor.stretch / 100;
        if (Math.abs(projected - layerMarks.keyTime(1)) > 0.00001) count++;
    }
    return count;
}
function AE_markDone(scope, file) {
    if (AE_completionCount(scope)) return;
    var value = new MarkerValue(AE_doneLabel);
    value.setParameters({"AE08.completed":"1", "JSON":file.fsName});
    scope.marker.setValueAtTime(scope.anchor.inPoint, value);
}
// Store individual operations separately so a mask cannot suppress an unfinished style.
function AE_hasStep(layer, step) {
    var prop = layer.property("ADBE Marker");
    for (var i = 1; i <= prop.numKeys; i++)
        if (prop.keyValue(i).getParameters()["AE08.step"] === step) return true;
    return false;
}
function AE_skipFinishedStep(layer, step) {
    return !(AE_jobScope && AE_jobScope.fullReplay) && AE_hasStep(layer, step);
}
function AE_finishStep(layer, step) {
    if (AE_hasStep(layer, step)) return;
    var prop = layer.property("ADBE Marker"), value = new MarkerValue("AE08 已处理 · " + step);
    value.setParameters({"AE08.step":step});
    var t = layer.inPoint, frame = layer.containingComp.frameDuration;
    while (prop.numKeys && Math.abs(prop.keyTime(prop.nearestKeyIndex(t))-t)<0.00001) t += frame;
    prop.setValueAtTime(t,value);
}
function AE_bindJson(file, data, allMatches) {
    var target = file.fsName.toLowerCase(), matches = [];
    function inspect(root, anchor, legacy) {
        var seen = {}, comps = [], textHit = false, fileHit = false;
        function walk(comp) {
            if (seen[comp.id]) return;
            seen[comp.id] = true;
            comps.push(comp);
            for (var k = 1; k <= comp.numLayers; k++) {
                var l = comp.layer(k), source = l.source;
                if (l.name.indexOf("__AE_JSON") === 0) {
                    var txt = AE_textOf(l).replace(/^\s+|\s+$/g, "");
                    if (txt && File(txt).fsName.toLowerCase() === target) textHit = true;
                }
                if (source instanceof CompItem && source.comment !== "AE08 Blend If backdrop") walk(source);
                else if (source instanceof FootageItem && source.file &&
                    source.file.fsName.replace(/\.ps[db]$/i, "_ae.json").toLowerCase() === target) fileHit = true;
            }
        }
        walk(root);
        if (textHit || fileHit) matches.push({root:root, anchor:anchor, legacy:!!legacy, marker:anchor.property("ADBE Marker"),
            comps:{numItems:comps.length, item:function(i){return comps[i-1];}}, seen:seen});
    }
    for (var i = 1; i <= app.project.numItems; i++) {
        var c = app.project.item(i);
        if (!(c instanceof CompItem) || c.comment === "AE08 Blend If backdrop") continue;
        var hasMirror = false, oldPathLayers = [];
        for (var j = 1; j <= c.numLayers; j++) {
            var l = c.layer(j);
            if (l.source instanceof CompItem && (l.source.name === (data.mirrorRootName || "__AE_结构") ||
                l.name === (data.mirrorRootName || "__AE_结构"))) {
                hasMirror = true;
                inspect(c, l, false);
            } else if (data.mirrorCreated === false && l.name === "__AE_JSON") {
                var path = AE_textOf(l).replace(/^\s+|\s+$/g, "");
                if (path ? File(path).fsName.toLowerCase() === target :
                    l.source instanceof FootageItem && l.source.file &&
                    l.source.file.fsName.replace(/\.ps[db]$/i, "_ae.json").toLowerCase() === target)
                    oldPathLayers.push(l);
            }
        }
        if (!hasMirror) for (var n = 0; n < oldPathLayers.length; n++) inspect(c, oldPathLayers[n], true);
    }
    if (allMatches) return matches;
    if (matches.length === 1) return matches[0];
    var selected = [];
    for (var m = 0; m < matches.length; m++) if (app.project.activeItem &&
        matches[m].root.id === app.project.activeItem.id) selected.push(matches[m]);
    if (selected.length === 1) return selected[0];
    throw Error("无法唯一匹配 JSON 对应的 __AE_结构 图层，请打开对应 PSD 的主合成。");
}
function AEHandoffRun(protectRepeat, selectedJobs) {
    var quiet = false;
    try { quiet = !!$.global.AE_HANDOFF_QUIET; } catch (e0) {}

    var explicit = "";
    try { explicit = $.global.AE_HANDOFF_JSON || ""; } catch (e1) {}

    /* ---- 收集要跑的 JSON ---- */
    var jobs = [];
    if (selectedJobs) {
        jobs = selectedJobs;
    } else if (explicit) {
        jobs.push({ file: File(explicit), how: "外部指定" });
    } else {
        var found = [];
        try { found = AE_findAllJsonInProject(null) || []; } catch (ePj) { found = []; }
        if (found.length > 0) {
            for (var i2 = 0; i2 < found.length; i2++) jobs.push(found[i2]);
        } else {
            var fPick = File.openDialog("选择 ps 07 生成的 _ae.json（工程里没找到 __AE_JSON 文字层）", "*.json");
            if (fPick) jobs.push({ file: fPick, how: "手动选择" });
        }
    }

    /* ---- 只保留真的存在的 ---- */
    var real = [];
    for (var j = 0; j < jobs.length; j++) {
        if (jobs[j].file && jobs[j].file.exists) real.push(jobs[j]);
    }

    if (real.length === 0) {
        AE_rptOpen(null);
        AE_rptWrite("★ 没有可用的 JSON");
        AE_rptWrite("  工程里没找到 __AE_JSON 文字层，也没有手动选择文件。");
        AE_rptClose();
        if (!quiet) {
            alert("没有可用的 JSON。\n\n" +
                  "请确认 PSD 是用 ps 07 处理过的 —— 它会往 __AE_结构 里写一个\n" +
                  "名叫 __AE_JSON 的隐藏文字层，里面是 _ae.json 的完整路径。");
        }
        return;
    }

    /* ---- 多份时先说一声 ---- */
    if (real.length > 1 && !quiet) {
        var listTxt = "";
        for (var k1 = 0; k1 < real.length; k1++) listTxt += "\n  " + (k1 + 1) + ". " + AE_baseNameOf(real[k1].file.fsName);
        alert("工程里发现 " + real.length + " 个 JSON，将依次执行：\n" + listTxt);
    }

    /* ---- 依次执行 ---- */
    var okJobs = [], failJobs = [], skippedJobs = [];
    for (var m = 0; m < real.length; m++) {
        var f = real[m].file;
        try { AE_rptOpen(f); } catch (eO) {}
        try {
            AE_rptWrite("JSON 来源：" + real[m].how);
            if (real.length > 1) AE_rptWrite("（本批共 " + real.length + " 份，这是第 " + (m + 1) + " 份）");
            AE_rptWrite("");
        } catch (eW0) {}

        var data = null;
        try { data = AE_ReadJson(f); }
        catch (eR) {
            try { AE_rptWrite("★ 读 JSON 失败：" + String(eR)); } catch (eR2) {}
            try { AE_rptClose(); } catch (eR3) {}
            failJobs.push({ file: f, why: "读 JSON 失败：" + String(eR) });
            continue;
        }

        try { AE_rptWrite("JSON 读取成功，开始应用。"); AE_rptWrite(""); } catch (eW1) {}
        try {
            AE_jobScope = protectRepeat ? (real[m].scope || AE_bindJson(f, data)) : null;
            if (AE_jobScope && !AE_jobScope.forceReplay && AE_completionCount(AE_jobScope) > 0) {
                skippedJobs.push(f);
                AE_rptWrite("已跳过：__AE_结构 上已有 AE08 完成标记。");
            } else {
                if (AE_Apply(data, f) === false) throw Error("部分指令未完成，请检查处理报告。");
                okJobs.push({ file: f });
            }
        } catch (eAll) {
            try {
                AE_rptWrite("");
                AE_rptWrite("★★ AE_Apply 整体出错：" + String(eAll));
                try { AE_rptWrite("   （行 " + eAll.line + "）"); } catch (e3) {}
            } catch (eW2) {}
            failJobs.push({ file: f, why: "AE_Apply 出错：" + String(eAll) });
        }
        AE_jobScope = null;
        try {
            AE_rptWrite("");
            AE_rptWrite("报告结束。" + (AE_RPT.path ? ("　文件：" + AE_RPT.path) : ""));
        } catch (eW3) {}
        try { AE_rptClose(); } catch (eC) {}
    }

    /* ---- 收尾汇总 ---- */
    if (!quiet) {
        var msg = "ae 08 完成：" + okJobs.length + " 份成功" +
                  (failJobs.length ? ("，" + failJobs.length + " 份失败") : "") + "。\n";
        if (skippedJobs.length) msg += "已有标记，跳过 " + skippedJobs.length + " 份。单选 __AE_结构 图层可强制重跑。\n";
        for (var o1 = 0; o1 < okJobs.length; o1++) msg += "\n✔ " + AE_baseNameOf(okJobs[o1].file.fsName);
        for (var o2 = 0; o2 < failJobs.length; o2++) {
            msg += "\n✘ " + AE_baseNameOf(failJobs[o2].file.fsName) + "\n   " + failJobs[o2].why;
        }
        if (real.length > 1) msg += "\n\n（每份的报告在各自 JSON 同目录下）";
        try { alert(msg); } catch (eA) {}
    }
}

/* 取文件名（不含目录），用于提示 */
function AE_baseNameOf(p) {
    var s = "" + p;
    var i1 = s.lastIndexOf("/");
    var i2 = s.lastIndexOf("\\");
    var i = (i1 > i2 ? i1 : i2);
    return (i >= 0 ? s.substring(i + 1) : s);
}


/* ===================== 小工具 ===================== */
function AE_has(o, k) { try { return o[k] !== undefined && o[k] !== null; } catch (e) { return false; } }
function AE_S(v, d) { try { return (v === undefined || v === null) ? d : ("" + v); } catch (e) { return d; } }
function AE_N(v, d) { try { var n = Number(v); return isNaN(n) ? d : n; } catch (e) { return d; } }

/* ★★ 按名字找一个工程项（任意类型，【递归】搜索）★★
   踩过的坑：原来只遍历 app.project.rootFolder 的第一层，
   而 AE 导入 psd/psb 时会把所有拆出来的合成/素材放进一个
   「<文档名> Layers」文件夹里 —— 所以 __AE_结构 这类合成
   在根级根本找不到，永远返回 null（引擎报"找不到镜像根（可能没导入）"）。
   现在递归进 FolderItem 里找；优先返回【合成】，其次别的类型。 */
function AE_findItemByName(name, inFolder) {
    if (AE_jobScope && !AE_jobScope.legacy && name === AE_jobScope.anchor.source.name) return AE_jobScope.anchor.source;
    var root = inFolder || (AE_jobScope ? AE_jobScope.comps : app.project.rootFolder);
    var anyHit = null;
    var res = null;
    (function rec(folder, depth) {
        if (res || depth > 20) return;
        for (var i = 1; i <= folder.numItems && !res; i++) {
            var it = folder.item(i);
            if (it.name === name) {
                var isComp = false;
                try { isComp = (it instanceof CompItem); } catch (eC) {}
                if (isComp) { res = it; return; }
                if (!anyHit) anyHit = it;   /* 记下第一个同名项，找不到合成时用它 */
            }
            var isFolder = false;
            try { isFolder = (it instanceof FolderItem); } catch (eF) {}
            if (isFolder) { rec(it, depth + 1); if (res) return; }
        }
    })(root, 0);
    return res ? res : anyHit;
}

/* 在合成里按名字找一层 */
function AE_findLayerInComp(comp, name) {
    if (!comp) return null;
    for (var i = 1; i <= comp.numLayers; i++) {
        var L = null; try { L = comp.layer(i); } catch (e) { continue; }
        if (L && L.name === name) return L;
    }
    return null;
}

/* ★★ 按"镜像链"找到【放副本的那个合成】（用户的新方案）★★
 * ps 07 在文档顶层建了一个镜像文件夹（JSON 里的 mirrorRootName，如 __AE_结构），
 * 里面按原文档的文件夹层级逐层建同名文件夹，副本放在最内层。
 * 导入 AE 后这些文件夹都变成【合成(precomp)】。
 * 所以这里：进 mirrorRoot 合成 → 按 mirrorChain 逐段进入同名 precomp → 拿到最内层合成。
 * ★ 好处：完全不用管原文档里那些重名合成 / 剪贴层的干扰。
 * 返回 { comp: CompItem, logs: [...] } 或 { comp: null, logs: [...] } */
/* 走镜像链 stepCount 段，返回到达的那个合成。
   stepCount = chain.length      -> 最内层（放副本的那个合成，镜像是目标文件夹本身）
   stepCount = chain.length - 1  -> 倒数第二层（包含目标文件夹那一层的合成 = 目标合成）
   这样【目标合成】也能从镜像推出来，完全不依赖原文档的 containerChain。
   镜像的最大价值就在这里：AE 端所有定位都在镜像里完成，不受重名/剪贴层干扰。 */
function AE_walkMirror(mirrorRootName, mirrorChain, stepCount, report) {
    var logs = [];
    if (!mirrorRootName) { logs.push("    （JSON 里没有 mirrorRootName，无法用镜像结构）"); return { comp: null, logs: logs }; }
    var root = AE_findItemByName(mirrorRootName);
    if (!root) {
        logs.push("    ★ 找不到镜像根「" + mirrorRootName + "」");
        logs.push("      可能原因：(1) ps 07 之后没保存 PSD  (2) AE 里没重新导入那份 PSD");
        logs.push("                 (3) 导入时该图层组眼睛关着，被 AE 跳过了");
        return { comp: null, logs: logs };
    }
    var cur = null;
    try { if (root instanceof CompItem) cur = root; } catch (e0) {}
    if (!cur) { logs.push("    ★ 「" + mirrorRootName + "」在 AE 里不是合成"); return { comp: null, logs: logs }; }
    logs.push("    镜像根「" + mirrorRootName + "」（" + cur.numLayers + " 层）");

    var chain = mirrorChain || [];
    if (stepCount === undefined || stepCount === null) stepCount = chain.length;
    if (stepCount > chain.length) stepCount = chain.length;
    if (stepCount < 0) stepCount = 0;
    for (var ci = 0; ci < stepCount; ci++) {
        var want = "" + chain[ci];
        var found = null;
        for (var k = 1; k <= cur.numLayers; k++) {
            var L = null; try { L = cur.layer(k); } catch (e1) { continue; }
            var src = null; try { src = L ? L.source : null; } catch (e2) {}
            if (src && (src instanceof CompItem) && src.name === want) { found = src; break; }
        }
        if (!found) {
            logs.push("    ★ 镜像里走到「" + want + "」时找不到同名合成层");
            return { comp: null, logs: logs };
        }
        cur = found;
        logs.push("    → 镜像进入「" + want + "」（" + cur.numLayers + " 层）");
    }
    logs.push("    ✔ 走到「" + cur.name + "」（" + cur.numLayers + " 层，走了 " + stepCount + " 段）");
    return { comp: cur, logs: logs };
}

/* 兼容旧名字：取最内层（放副本的那个合成） */
function AE_findMirrorLeaf(mirrorRootName, mirrorChain, report) {
    return AE_walkMirror(mirrorRootName, mirrorChain, (mirrorChain ? mirrorChain.length : 0), report);
}

/* ★ 按"图层结构路径"定位目标合成（不用名字，避免重名歧义）
   JSON 里的 folder.containerChain 是从文档根开始的【文件夹名链】，
   例如 ["标题","标题","CN 烟火邀星河","名字","名字"]。
   在 AE 导入的工程里，这些"文件夹"对应一层层【合成(precomp)】。
   做法：先找到主合成（引用 __AE_jsonCopies 的那个），再逐段往里走：
     在当前合成里找一层，它的【源】是个合成、且名字 == 链上的下一段名；
     找到就把 current 换成那个源合成，继续下一段。
   返回 { comp: CompItem, logs: [...], chainUsed: [...] } */
/* ★★ 按"图层结构路径"定位【目标合成】（带回溯搜索 + 终点校验）★★
 * JSON 里的 folder.containerChain 是从文档根开始的【文件夹名链】，
 *   例：["标题","标题","CN 烟火邀星河","名字"]
 * 做法：从主合成开始，逐段在当前合成里找"源是合成、且源的名字 == 链上这一段"的图层；
 *   找到就把 current 换成那个源合成，继续下一段。
 *
 * ★★ 为什么要【回溯】★★
 *   工程里有【重名合成】（实测有两个「标题」、两个「名字」），
 *   所以某一段可能有多个候选图层 —— 只取第一个可能走进死路或走错分支。
 *   这里用递归回溯：所有候选都试一遍，返回【能走到最后】的那条路。
 *
 * ★★ 为什么要【终点校验】★★
 *   走完整条链之后，目标合成里必须存在名为 requireLayerName 的那一层
 *   （= 我们要往上放副本的那个文件夹，例如「名字」）。
 *   校验不过的分支直接剪掉，避免误选到镜像树/别的同名分支。
 *
 * 返回 { comp, logs, chainUsed } 或 { comp: null, logs } */
/* 列出合成里的图层名（诊断用） */
function AE_listLayerNames(comp, max) {
    var out = [];
    try {
        for (var i = 1; i <= comp.numLayers && out.length < (max || 20); i++) {
            var L = null; try { L = comp.layer(i); } catch (e) { continue; }
            var nm = ""; try { nm = "" + L.name; } catch (e2) {}
            out.push(i + "." + nm);
        }
    } catch (e0) {}
    return out.join(" | ");
}

/* ==========================================================================
 * ★★ 处理 folderMask：给"代表文件夹的那一层"设【亮度遮罩 LUMA】★★
 * --------------------------------------------------------------------------
 * 前置：ps 06 已经把文件夹的蒙版提取成一张黑/白图层，
 *       命名 = 文件夹名 + " mask"，放在文件夹正上方、隐藏、不是剪贴蒙版。
 * AE 这边要做的：把代表该文件夹的那一层的【亮度遮罩】设成这张黑白图。
 *
 * 注意：蒙版黑白图在 PS 里是【隐藏】的，AE 导入隐藏的普通图层会变成 enabled=false，
 *       这没关系 —— 亮度遮罩用的就是这种"关着灯的供体层"。
 *       所以这里【不强行打开它的眼睛】（否则黑白图会盖在画面上）。
 * ========================================================================== */
/* ★★ 共用：按 containerChain 定位到"包含某文件夹那一层"的合成与那一层 ★★
 * 返回 { comp, layer, logs } 或 { comp: null, layer: null, logs }
 * 供 folderMask / folderStyles 两种 op 共用。 */
/* ★★★ 同名图层的"第几个实例"—— 解决 5 个「组 2」被当成同一个 ★★★
 * 2026-12-02 事故：主构成线里有 5 个都叫「组 2」的文件夹，各自上方有一张
 *   「组 2 mask N」遮罩。JSON 也正确记了 5 个 op、每个都列了 5 个遮罩候选名。
 *   但 AE 侧是按【名字】找层的 —— 5 个 op 全找到同一个「组 2」、
 *   同一张「组 2 mask 2」→ 遮罩 4/5 永远用不上，另外 4 组根本没配到遮罩。
 *
 * 修法：
 *   · 文件夹：按"同名层里第 N 个"取（N = 该容器里同名层的出现次序，从 0 开始）
 *   · 遮罩：优先取【文件夹层正上方那一层】（ps 06 就是紧贴文件夹上方放的），
 *           名字必须是 "<文件夹名> mask" 或 "<文件夹名> mask N"
 *   · 遮罩再加一份"已用"登记，兜底查找时跳过已经配给别组的
 * ------------------------------------------------------------------------- */
/* ★★★ 跨【同名合成】收集文件夹实例 ★★★
 * 2026-12-02 事故（埃芒加德-精二）：PSD 的「背景」下面有 3 个都叫「主构成线」的组，
 *   每个里面各有 1~2 个「组 2」，一共 5 个。
 *   JSON 里 5 个 op 的 target.id 各不相同（265/257/236/223/215），
 *   但 path 和 containerChain 是【按名字拼的】，5 个完全一样。
 *   AE 侧按名字走：从根合成走 chain 的最后一段「主构成线」时只认【第一个】同名合成
 *   -> 5 个 op 全落在同一个合成里 -> 另外两个合成里的「组 2」永远配不到遮罩。
 *
 * 做法：走 chain 时最后一段【不取第一个】，而是把父容器里所有同名合成全收集起来，
 *       再在每一个里找目标文件夹层，按文档顺序排成实例表：
 *         [背景/主构成线#1 的 组 2, 组 2, 主构成线#2 的 组 2, ...]
 *       op 按出现次序取第 N 个即可（PS 的 scanDoc 和 AE 的层序都是从上到下，顺序一致）。
 * ------------------------------------------------------------------------- */
var AE_FOLDER_INST = {};  /* key = chain键|名字 -> [{comp, layer}, ...] */
var AE_MASK_INST = {};   /* key = 容器键|文件夹名 -> 已用掉几个同名文件夹 */
var AE_MASK_USED = {};   /* key = 合成id|遮罩层名 -> 1 表示已经配出去了 */

function AE_nextMaskInstance(containerKey, nm) {
    var k = containerKey + "|" + nm;
    var v = AE_MASK_INST[k] || 0;
    AE_MASK_INST[k] = v + 1;
    return v;             /* 0 表示第一个 */
}

function AE_findLayerInCompByIndex(comp, name, idx) {
    if (!comp || idx < 0) return null;
    var seen = 0;
    for (var i = 1; i <= comp.numLayers; i++) {
        var L = null;
        try { L = comp.layer(i); } catch (e0) { continue; }
        var lname = "";
        try { lname = "" + L.name; } catch (e1) { continue; }
        if (lname !== name) continue;
        if (seen === idx) return L;
        seen++;
    }
    return null;
}

/* 这一层的名字是不是"名为 folderName 的文件夹"的遮罩黑白图 */
function AE_isMaskForName(maskName, folderName) {
    if (!maskName || !folderName) return false;
    var base = folderName + " mask";
    if (maskName === base) return true;
    if (maskName.indexOf(base) !== 0) return false;
    var rest = maskName.substring(base.length);
    /* 只接受 " 2"、" 3" 这种带空格的序号后缀，避免把「组 2 maskxxx」误认 */
    return (rest.length === 0 || rest.charAt(0) === " ");
}

function AE_collectFolderInstances(chain, nm, report) {
    var out = [];
    if (!chain || chain.length === 0) return out;
    var root = null;
    try { root = AE_findRootComp(); } catch (e0) {}
    if (!root) return out;

    /* 先用 chain 去掉最后一段，走到"父容器"（那一段可能只有一个，没有歧义） */
    var parentChain = chain.slice(0, chain.length - 1);
    var cur = root;
    for (var i = 0; i < parentChain.length; i++) {
        var nxt = null;
        for (var k = 1; k <= cur.numLayers; k++) {
            var L = null;
            try { L = cur.layer(k); } catch (e1) { continue; }
            var s = null;
            try { s = L.source; } catch (e2) { continue; }
            if (!(s instanceof CompItem)) continue;
            var sn = "";
            try { sn = "" + s.name; } catch (e3) { continue; }
            if (sn === parentChain[i]) { nxt = s; break; }
        }
        if (!nxt) return out;
        cur = nxt;
    }

    /* 父容器里所有"源名 == chain 最后一段"的层（可能是好几个同名合成） */
    var lastName = chain[chain.length - 1];
    var comps = [];
    for (var q = 1; q <= cur.numLayers; q++) {
        var L2 = null;
        try { L2 = cur.layer(q); } catch (e4) { continue; }
        var s2 = null;
        try { s2 = L2.source; } catch (e5) { continue; }
        if (!(s2 instanceof CompItem)) continue;
        var sn2 = "";
        try { sn2 = "" + s2.name; } catch (e6) { continue; }
        if (sn2 === lastName) comps.push(s2);
    }
    if (comps.length === 0) comps.push(cur);   /* 兜底：链末就是容器本身 */

    /* 每个同名合成里，按层序收集目标文件夹层 */
    for (var c = 0; c < comps.length; c++) {
        var comp = comps[c];
        for (var m = 1; m <= comp.numLayers; m++) {
            var L3 = null;
            try { L3 = comp.layer(m); } catch (e7) { continue; }
            var ln = "";
            try { ln = "" + L3.name; } catch (e8) { continue; }
            if (ln === nm) out.push({ comp: comp, layer: L3 });
        }
    }
    if (report) {
        report.push("    实例表：同名合成 " + comps.length + " 个，目标层共 " + out.length + " 个");
    }
    return out;
}

function AE_resolveFolderLayer(op, report, nm, instanceIdx) {
    var tgt = op.target || op.folder || {};
    var path = AE_S(tgt.path, "");
    var chain = op.containerChain || (op.folder && op.folder.containerChain) || [];
    if (!chain.length && path) {
        var parts = ("" + path).split(" / ");
        if (parts.length > 0) parts.pop();
        chain = parts;
    }
    report.push("  容器链：" + (chain.length ? chain.join(" → ") : "(空)"));
    var r;
    if (!chain.length && AE_jobScope && (path === nm || op.containerChain instanceof Array)) {
        r = {comp:AE_jobScope.root, logs:["文件夹位于当前 PSD 主合成。"]};
    } else if (!chain.length) {
        report.push("  · 缺少可绑定的根合成，跳过");
        return { comp:null, layer:null };
    } else {
        r = AE_resolveCompByChain(chain, report, nm);
    }
    report.push("  （搜索返回）");
    for (var i = 0; i < r.logs.length; i++) report.push("    " + r.logs[i]);
    if (!r.comp) { report.push("  ★ 定位目标合成失败"); return { comp: null, layer: null }; }
    report.push("  ✔ 目标合成 = 「" + r.comp.name + "」（" + r.comp.numLayers + " 层）");

    var L = null;
    if (typeof instanceIdx === "number" && instanceIdx >= 0) {
        L = AE_findLayerInCompByIndex(r.comp, nm, instanceIdx);
        if (L) report.push("    同名层取第 " + (instanceIdx + 1) + " 个（index=" + L.index + "）");
        else report.push("    · 没有第 " + (instanceIdx + 1) + " 个同名层，退回按名字取第一个");
    }
    if (!L) L = AE_findLayerInComp(r.comp, nm);
    if (!L) {
        report.push("  ★ 在「" + r.comp.name + "」里找不到文件夹层「" + nm + "」");
        report.push("    （该合成里的图层：" + AE_listLayerNames(r.comp, 24) + "）");
        return { comp: r.comp, layer: null };
    }
    report.push("  找到文件夹层「" + nm + "」（index=" + L.index + "，眼睛=" +
                ((function () { try { return L.enabled ? "开" : "关"; } catch (e) { return "?"; } })()) + "）");
    return { comp: r.comp, layer: L };
}

/* ★★ 处理 folderStyles：只有图层样式要还原（没有蒙版）★★
 * 为什么要专门有这个 op：
 *   AE 导入 PSD 时【不会带上图层组(LayerSet)的图层样式】，
 *   所以每个"有样式的文件夹"都必须靠 JSON 记录、在 AE 里重新加上。
 *   踩过的坑：用户报「组 7890」「概率提升原来黑 拷贝」这些嵌套文件夹的样式没被设置，
 *   原因是老逻辑只记录"带蒙版的文件夹"，没蒙版的文件夹样式被整段漏掉。 */
function AE_handleFolderStyles(op, report) {
    var tgt = op.target || op.folder || {};
    var nm = AE_S(tgt.name, "");
    var path = AE_S(tgt.path, "");
    report.push("  目标文件夹：「" + nm + "」" + (path ? ("　路径：" + path) : ""));
    if (!nm) { report.push("  ★ 记录里没有文件夹名，跳过"); return { ok: false, skip: true }; }
    if (!op.layerEffects) { report.push("  · 这条记录里没有图层样式，跳过"); return { ok: false, skip: true }; }

    var fl = AE_resolveFolderLayer(op, report, nm);
    if (!fl.layer) return { ok: false, skip: true };

    report.push("  图层样式：");
    /* ★ 不在这里直接应用 —— 排进队列，等所有图层操作做完再统一加
       （AE 图层样式走异步工作队列，早加容易在关工程时崩） */
    AE_queueStyleTask(nm, op.layerEffects, "文件夹「" + nm + "」（无蒙版）", report,
                      (AE_has(op, "containerChain") ? op.containerChain : null), fl);
    return { ok: true, skip: false };
}

// PS 导入时可能已把像素蒙版乘进素材的透明度。换回未套蒙版的源，避免羽化边缘被遮两次。
function AE_applyLayerMask(op, report) {
    var root = AE_findRootComp(), comp = root, parents = [], target = null;
    var mirror = AE_jobScope ? AE_jobScope.anchor : root.layer("__AE_结构");
    var raw = mirror && mirror.source instanceof CompItem ? mirror.source.layer(op.sourceName) : null;
    if (!raw || !raw.source) throw Error("缺少未套蒙版的素材：" + op.sourceName);
    for (var i = 0; i < op.path.length; i++) {
        var part = op.path[i], ordinal = 0;
        target = null;
        for (var n = 1; n <= comp.numLayers; n++) {
            var candidate = comp.layer(n);
            if (candidate.name === part.name && ++ordinal === part.ordinal) {
                target = candidate;
                break;
            }
        }
        if (!target) throw Error("找不到目标层：" + comp.name + " / " + part.name);
        if (i + 1 < op.path.length) {
            if (!(target.source instanceof CompItem)) throw Error("找不到子合成：" + part.name);
            parents.push(target);
            comp = target.source;
        }
    }
    var matte = comp.layer(op.maskName);
    if (!matte || !target || matte === target) throw Error("缺少同级蒙版：" + op.maskName);
    var step = "图层亮度遮罩", tag = "AE08 Layer Mask " + op.id;
    if (AE_skipFinishedStep(target, step)) return;
    var original = target.source, oldName = target.name, pos = target.transform.position;
    var oldPosition = pos.value, old = target.trackMatteLayer, oldType = target.trackMatteType;
    var wasEnabled = old && old.enabled, created = [], added = [], carrier = matte;
    var replace = original && original.id !== raw.source.id;
    var oldLock = target.locked, maskLock = matte.locked;
    try {
        target.locked = false;
        matte.locked = false;
        if (replace) {
            // 保留图层大小导入时，去掉蒙版可能使素材的中心发生变化。
            var rawPos = raw.transform.position.value;
            var point = mirror.sourcePointToComp([rawPos[0], rawPos[1]]);
            for (var j = 0; j < parents.length; j++) point = parents[j].compPointToSource(point);
            if (pos.numKeys || pos.expressionEnabled || pos.dimensionsSeparated || target.parent || target.threeDLayer)
                throw Error("已有位置动画或父级，无法自动对齐素材：" + oldName);
            target.replaceSource(raw.source, false);
            target.name = oldName;
            var anchor = target.transform.anchorPoint.value, rawAnchor = raw.transform.anchorPoint.value;
            pos.setValue([point[0] + anchor[0] - rawAnchor[0], point[1] + anchor[1] - rawAnchor[1]]);
        }
        if (old && old.index !== matte.index) {
            if (old.comment === tag) carrier = old;
            else if (old.comment.indexOf("AE08 Blend If ") === 0) {
                var saved = AE_readOriginalMatte(comp, old);
                if (!saved || saved.layer.index !== matte.index) throw Error("已有颜色带遮罩无法匹配");
                carrier = old;
            } else {
                // 例如文件夹上方的剪贴层已经有 Alpha 遮罩，保留两种覆盖范围。
                for (var k = 1; k <= comp.numLayers; k++) {
                    var prior = comp.layer(k);
                    if (prior.comment !== tag) continue;
                    var link = AE_readOriginalMatte(comp, prior);
                    if (link && link.layer.index === old.index && link.type === oldType) carrier = prior;
                }
                if (carrier === matte) carrier = AE_combineMattes(comp, matte, old, oldType, tag, created, added);
            }
        }
        if (typeof target.setTrackMatte === "function") target.setTrackMatte(carrier, TrackMatteType.LUMA);
        else {
            carrier.moveBefore(target);
            target.trackMatteType = TrackMatteType.LUMA;
        }
        carrier.enabled = false;
        matte.enabled = false;
        if (target.trackMatteType !== TrackMatteType.LUMA ||
            (typeof target.setTrackMatte === "function" && (!target.trackMatteLayer || target.trackMatteLayer.index !== carrier.index)))
            throw Error("亮度遮罩回读失败：" + oldName);
        AE_finishStep(target, step);
        report.push("  ✔ 图层亮度遮罩：" + comp.name + " / " + oldName + " ← " + carrier.name);
    } catch (err) {
        if (old) target.setTrackMatte(old, oldType);
        else if (target.trackMatteLayer) target.removeTrackMatte();
        if (replace && target.source.id !== original.id) {
            target.replaceSource(original, false);
            target.name = oldName;
            pos.setValue(oldPosition);
        }
        for (var a = added.length-1; a >= 0; a--) added[a].remove();
        for (var c = created.length-1; c >= 0; c--) AE_releaseBlendIfComp(created[c]);
        throw err;
    } finally {
        if (old && old.index !== carrier.index && old.enabled !== wasEnabled) old.enabled = wasEnabled;
        target.locked = oldLock;
        matte.locked = maskLock;
    }
}

function AE_handleFolderMask(op, report) {
    var tgt = op.target || {};
    var nm = AE_S(tgt.name, "");
    var path = AE_S(tgt.path, "");
    report.push("  目标文件夹：「" + nm + "」" + (path ? ("　路径：" + path) : ""));
    if (!nm) { report.push("  ★ 记录里没有文件夹名，跳过"); return { ok: false, skip: true }; }

    /* ★ 先算"这是该容器里第几个同名的文件夹"（从 0 开始），
       5 个「组 2」靠它区分开，否则全被当成同一个层。 */
    var __chainKey = "";
    try {
        var __ch = op.containerChain || [];
        __chainKey = __ch.join("/");
    } catch (eCK) { __chainKey = ""; }
    var __instIdx = AE_nextMaskInstance(__chainKey, nm);

    /* ★ 优先用"跨同名合成的实例表"：把「背景」下所有叫「主构成线」的合成里的
       「组 2」按顺序排成一张表，第 N 个 op 取第 N 个实例。
       这样即使 PSD 里有好几个同名组、JSON 的 path 撞车，也能一个一个配到。 */
    var __instKey = __chainKey + "|" + nm;
    var __instList = AE_FOLDER_INST[__instKey];
    if (!__instList) {
        try { __instList = AE_collectFolderInstances(op.containerChain, nm, report); }
        catch (eIL) { __instList = []; }
        AE_FOLDER_INST[__instKey] = __instList;
    }
    var fl = null;
    if (__instList && __instIdx >= 0 && __instIdx < __instList.length) {
        var __one = __instList[__instIdx];
        fl = { comp: __one.comp, layer: __one.layer };
        report.push("  按实例表定位：第 " + (__instIdx + 1) + "/" + __instList.length +
                    " 个 -> 合成「" + __one.comp.name + "」第 " + __one.layer.index + " 层");
    } else if (__instList && __instIdx >= __instList.length) {
        report.push("  · 实例表只有 " + __instList.length + " 个，没有第 " + (__instIdx + 1) + " 个（JSON 的 op 比实际多），跳过");
        return { ok: false, skip: true };
    }

    /* 实例表没覆盖到时，退回老的按链解析 */
    if (!fl) {
        /* ①②③ 定位合成与文件夹层（与 folderStyles 共用同一个解析器） */
        fl = AE_resolveFolderLayer(op, report, nm, __instIdx);
    }
    if (!fl.layer) return { ok: false, skip: true };
    var comp = fl.comp;
    var folderLayer = fl.layer;

    if (AE_skipFinishedStep(folderLayer,"亮度遮罩")) {
        var previous = null;
        try { previous=folderLayer.trackMatteLayer; } catch (ignored) {}
        if (previous) AE_MASK_USED[""+comp.id+"|"+previous.name] = 1;
        return {ok:true, comp:comp, folderLayer:folderLayer};
    }
    /* ④ 找蒙版黑白图 */
    var cands = op.maskLayerNames || [];
    if (!cands.length) cands = [nm + " mask"];
    report.push("  蒙版图层候选：" + cands.join(" / "));
    var maskLayer = null, maskName = "";

    /* ★★ 首选：文件夹层【正上方】那一层，名字是 "<文件夹名> mask…" ★★
     * 这是唯一能准确配对的依据 —— ps 06 就是把遮罩紧贴文件夹上方放的。
     * 不这样做的话，5 个「组 2」会全配到同一张遮罩上（2026-12-02 踩到）。 */
    try {
        if (folderLayer.index > 1) {
            var __above = comp.layer(folderLayer.index - 1);
            var __an = "";
            try { __an = "" + __above.name; } catch (eAB) { __an = ""; }
            var __usedKey0 = "" + comp.id + "|" + __an;
            if (AE_isMaskForName(__an, nm) && !AE_MASK_USED[__usedKey0]) {
                maskLayer = __above;
                maskName = __an;
                report.push("  ✔ 用【正上方那一层】当遮罩：" + __an);
            } else if (__an) {
                report.push("  · 正上方是「" + __an + "」，不是本文件夹的遮罩，改用候选查找");
            }
        }
    } catch (eAbove) { report.push("  （看正上方那层出错：" + eAbove + "）"); }

    /* 兜底：按候选名找，但跳过已经配给别组的遮罩 */
    for (var c = 0; c < cands.length && !maskLayer; c++) {
        var __try = AE_findLayerInComp(comp, cands[c]);
        if (!__try) continue;
        var __uk = "" + comp.id + "|" + cands[c];
        if (AE_MASK_USED[__uk]) { report.push("    · 遮罩「" + cands[c] + "」已配给别的组，跳过"); continue; }
        maskLayer = __try;
        maskName = cands[c];
    }
    if (!maskLayer) {
        report.push("  ★ 在「" + comp.name + "」里找不到蒙版黑白图（ps 06 生成的那张）");
        report.push("    （该合成里的图层：" + AE_listLayerNames(comp, 20) + "）");
        report.push("    【请确认】① 跑过 ps 06 了吗　② ps 07 跑完后保存 PSD 并重新导入 AE 了吗");
        return { ok: false, skip: true };
    }
    try { AE_MASK_USED["" + comp.id + "|" + maskName] = 1; } catch (eMU) {}
    report.push("  ✔ 找到蒙版黑白图「" + maskName + "」（index=" + maskLayer.index + "，眼睛=" +
                ((function () { try { return maskLayer.enabled ? "开" : "关"; } catch (e) { return "?"; } })()) + "）");

    /* ⑤ 设【亮度遮罩 LUMA】 */
    var ok = false;
    try {
        if (typeof folderLayer.setTrackMatte === "function") {
            folderLayer.setTrackMatte(maskLayer, TrackMatteType.LUMA);
            ok = true;
            report.push("  ✔ 已用 setTrackMatte 把「" + maskName + "」设为「" + nm + "」的【亮度遮罩 LUMA】");
        }
    } catch (eSTM) {
        report.push("    （setTrackMatte 失败：" + eSTM + "，退回旧办法）");
    }
    if (!ok) {
        try {
            maskLayer.moveBefore(folderLayer);
            folderLayer.trackMatteType = TrackMatteType.LUMA;
            ok = true;
            report.push("  ✔ 已用旧办法（把蒙版层移到文件夹层正上方）设好【亮度遮罩 LUMA】");
        } catch (eOld) {
            report.push("  ✗ 设亮度遮罩失败：" + eOld);
        }
    }
    /* ⑥ 确认结果（不强行改眼睛：黑白图要保持关灯，否则会盖在画面上） */
    if (ok) {
        var tm = "";
        try { tm = "" + folderLayer.trackMatteType; } catch (eT) {}
        report.push("    复查：文件夹层 trackMatteType = " + tm);
        report.push("    （蒙版黑白图保持原样不点亮，亮度遮罩用的就是关灯的供体层）");
    }
    if (ok) {
        ok = folderLayer.trackMatteType === TrackMatteType.LUMA;
        if (ok && typeof folderLayer.setTrackMatte === "function")
            ok = folderLayer.trackMatteLayer && folderLayer.trackMatteLayer.index === maskLayer.index;
        if (ok) AE_finishStep(folderLayer,"亮度遮罩");
    }
    return { ok: ok, skip: !ok, comp: comp, folderLayer: folderLayer };
}

function AE_resolveCompByChain(chain, report, requireLayerName) {
    var logs = [];
    if (!chain || chain.length === 0) { logs.push("    （containerChain 为空，无法按结构定位）"); return { comp: null, logs: logs }; }

    /* ---- 找根合成（引用 __AE_结构 / __AE_jsonCopies 的那个）---- */
    var mainComp = AE_findRootComp();
    if (!mainComp) { logs.push("    ★ 找不到根合成"); return { comp: null, logs: logs }; }
    logs.push("    根合成 = 「" + mainComp.name + "」（" + mainComp.numLayers + " 层）");

    /* ★★★ chain 第一段要不要跳过，必须先看根合成里有没有这一层 ★★★
     *
     * 两种真实情况（都出现过）：
     *   A. 根合成里【有】一层，其源是名叫 chain[0] 的合成
     *      例：PSD 顶层有个组叫「埃塔-精一」，导入后根合成有 layer2 src=comp:埃塔-精一(15)
     *      -> 这一段必须【走进去】，不能跳（跳过就永远找不到里面的「星星」）
     *   B. 根合成里【没有】这一层，chain[0] 只是"文档名"
     *      -> 跳过它，从 chain[1] 开始找
     *
     * 以前的写法只看"根合成名与 chain[0] 互为前缀"，遇到情况 A 会误跳
     * （「埃塔-精一_已处理」以「埃塔-精一」开头），于是 21 项全部走不通。
     * 现在改成"先探测有没有这一层"，以事实为准。 */
    if (chain.length > 1) {
        var __c0 = "" + chain[0];
        var __hasFirst = false;
        try {
            for (var __k = 1; __k <= mainComp.numLayers; __k++) {
                var __L = null, __s = null;
                try { __L = mainComp.layer(__k); } catch (eCL1) { continue; }
                try { __s = __L ? __L.source : null; } catch (eCL2) { __s = null; }
                if (!__s) continue;
                if (!(__s instanceof CompItem)) continue;
                var __sn = "";
                try { __sn = "" + __s.name; } catch (eCL3) { __sn = ""; }
                if (__sn === __c0) { __hasFirst = true; break; }
            }
        } catch (eCL0) { __hasFirst = false; }

        if (!__hasFirst) {
            logs.push("    （根合成里没有「" + __c0 + "」这一层，当作文档名跳过）");
            chain = chain.slice(1);
        } else {
            logs.push("    （根合成里有「" + __c0 + "」，照样走进去）");
        }
    }

    /* ---- 带回溯的搜索 ---- */
    /* ★★ 访问次数上限：防止在"重名合成很多"的工程里回溯组合爆炸 ★★
       踩过的坑：用户那边出现过"没有弹窗、报告文件被锁住、0 字节"——
       表现就是脚本卡死不动。回溯搜索没有上限时，复杂工程可能指数级展开。
       超过上限就放弃搜索（返回 null，走后面的兜底逻辑），绝不把 AE 卡住。 */
    var MAX_VISITS = 4000;
    var visits = 0;
    var overLimit = false;
    var triedPaths = 0;
    function search(cur, idx, used) {
        visits++;
        if (visits > MAX_VISITS) { overLimit = true; return null; }
        if (idx >= chain.length) {
            triedPaths++;
            /* 终点校验：目标合成里必须有 requireLayerName 那一层 */
            if (requireLayerName) {
                var hasIt = (AE_findLayerInComp(cur, requireLayerName) !== null);
                if (!hasIt) return null;
            }
            return cur;
        }
        var want = "" + chain[idx];
        for (var k = 1; k <= cur.numLayers; k++) {
            if (overLimit) return null;
            var L = null; try { L = cur.layer(k); } catch (e1) { continue; }
            var src = null; try { src = L ? L.source : null; } catch (e2) {}
            var isComp = false; try { isComp = (src instanceof CompItem); } catch (e3) {}
            if (!isComp) continue;
            var sname = ""; try { sname = "" + src.name; } catch (e4) { continue; }
            if (sname !== want) continue;
            /* 防止自引用死循环 */
            var seen = false;
            for (var u = 0; u < used.length; u++) { if (used[u] === src) { seen = true; break; } }
            if (seen) continue;
            var used2 = used.slice(0);
            used2.push(src);
            logs.push("      → 进入「" + sname + "」（" + src.numLayers + " 层）" +
                      ((k > 1 || idx > 0) ? "" : ""));
            var got = search(src, idx + 1, used2);
            if (got) return got;
        }
        return null;
    }

    var found = search(mainComp, 0, [mainComp]);
    logs.push("    共试了 " + triedPaths + " 条能走到终点的路径" + (requireLayerName ? ("，要求终点合成里有「" + requireLayerName + "」层") : "") +
              "　（访问 " + visits + " 个节点" + (overLimit ? "，★已触发上限 " + MAX_VISITS + " 提前退出" : "") + "）");
    if (!found) {
        logs.push("    ★ 走不通（可能是重名分支都不满足终点校验，或结构对不上）");
        return { comp: null, logs: logs };
    }
    logs.push("    ✔ 目标合成 = 「" + found.name + "」（" + found.numLayers + " 层）");
    return { comp: found, logs: logs };
}

/* ===================== 读 JSON ===================== */
/* Some ExtendScript sessions have no global JSON object. Parse JSON as data. */
function AE_parseHandoffJson(text) {
    text = text.replace(/^\uFEFF/, "");
    if (typeof JSON !== "undefined" && typeof JSON.parse === "function") { try { return JSON.parse(text); } catch (nativeParseError) {} }
    var token = /\s*(?:"((?:[^"\\\x00-\x1f]|\\(?:["\\\/bfnrt]|u[0-9a-fA-F]{4}))*)"|(-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)|(true|false|null)|([\[\]{},:]))/g;
    var kind, val, pos=0;
    function bad() { throw Error("JSON 格式错误，位置 "+pos); }
    function next() {
        if(pos===text.length){kind="end";return;}
        token.lastIndex=pos;
        var m=token.exec(text);
        if(!m || m.index!==pos){if(/^\s*$/.test(text.substr(pos))){kind="end";return;}bad();}
        pos=token.lastIndex;
        var t=m[0].replace(/^\s+/,""),c=t.charAt(0);
        if(c==='"'){
            kind="string";
            val=t.substring(1,t.length-1).replace(/\\(u[0-9a-fA-F]{4}|.)/g,function(_,e){
                if(e.charAt(0)==="u")return String.fromCharCode(parseInt(e.substr(1),16));
                var esc={b:"\b",f:"\f",n:"\n",r:"\r",t:"\t"};
                return esc.hasOwnProperty(e)?esc[e]:e;
            });
        }else if(t==="true" || t==="false" || t==="null" || /^[-\d]/.test(t)){
            kind="literal"; if(t==="true")val=true; else if(t==="false")val=false; else if(t==="null")val=null; else val=Number(t);
        }else kind=t;
    }
    function value(){
        var result,key;
        if(kind==="literal"||kind==="string"){result=val;next();return result;}
        var object=kind==="{",close=object?"}":"]";
        if(!object && kind!=="[")bad();
        result=object?{}:[];next();
        if(kind!==close)while(true){
            if(object){if(kind!=="string")bad();key=val;if(key==="__proto__")bad();next();if(kind!==":")bad();next();result[key]=value();}
            else result.push(value());
            if(kind!==",")break;
            next();
        }
        if(kind!==close)bad();next();return result;
    }
    next();var result=value();if(kind!=="end")bad();return result;
}

function AE_ReadJson(f) {
    if (!f || !f.exists) throw new Error("JSON 文件不存在");
    f.encoding = "UTF-8";
    if (!f.open("r")) throw new Error("打不开 JSON：" + f.fsName);
    var txt = f.read();
    f.close();
    return AE_parseHandoffJson(txt);
}

/* ===================== ① 关掉 __AE_jsonCopies 合成的眼睛 ===================== */
/* __AE_jsonCopies 在 AE 里是个 precomp，它被某个父合成的一层引用着。
   关掉那一层（enabled=false）就等于"关掉这个合成的眼睛"。 */
function AE_hideCopiesBox(boxName, report) {
    if (AE_jobScope) {
        if (!AE_jobScope.forceReplay && AE_completionCount(AE_jobScope)) return true;
        AE_jobScope.anchor.enabled = false;
        return AE_jobScope.anchor.enabled === false;
    }
    if (!boxName) { report.push("  · JSON 里没有 copyFolderName，跳过"); return false; }
    var box = AE_findItemByName(boxName);
    if (!box) { report.push("  · 找不到工程项「" + boxName + "」，跳过关眼睛"); return false; }

    var shut = 0;
    (function rec(folder) {
        for (var i = 1; i <= folder.numItems; i++) {
            var it = folder.item(i);
            if (it instanceof CompItem) {
                for (var k = 1; k <= it.numLayers; k++) {
                    var L = null; try { L = it.layer(k); } catch (e1) { continue; }
                    var isRef = false;
                    try { isRef = (L && L.source === box); } catch (e2) {}
                    if (!isRef) continue;
                    try {
                        L.enabled = false;
                        shut++;
                        report.push("  ✔ 已关掉「" + it.name + "」里引用「" + boxName + "」的那一层（第 " + k + " 层）");
                    } catch (e3) { report.push("  ✗ 关「" + it.name + "」第 " + k + " 层失败：" + e3); }
                }
            } else if (it instanceof FolderItem) rec(it);
        }
    })(AE_jobScope ? AE_jobScope.comps : app.project.rootFolder);

    if (shut === 0) report.push("  · 没有任何合成引用「" + boxName + "」，无需关眼睛");
    return shut > 0;
}

/* ===================== ② 把副本复制进目标合成 ===================== */
/* 复制的是 __AE_jsonCopies 合成【内部】的那一层。
   AE 里跨合成复制层用 Layer.copyToComp()（脚本 API 就这一个）。
   ★ 复制过去后还原成 PS 里的原名。 */
function AE_copyOneIntoComp(srcComp, srcName, origName, targetComp, report) {
    var srcLayer = AE_findLayerInComp(srcComp, srcName);
    if (!srcLayer) { report.push("  ★ 在「" + srcComp.name + "」里找不到副本层「" + srcName + "」，跳过"); return null; }

    /* ★★★ 幂等守卫：已经复制过就不再复制 ★★★
     * 场景：第一次跑时图层样式命令没就绪 -> 用户被弹框跳过样式 -> 加完样式后重跑 ae08。
     * 若不检查，重跑会把副本再复制一遍（合成里出现两个「图层 21」）。
     * 判据：副本层的来源合成名（如「__AE_图层 21」）在目标合成里已经有了，就认为复制过。
     * 用 srcName（而不是 origName）最准 —— 改名之后 .source.name 仍然是那个 __AE_ 名字。 */
    /* ★ 按【来源合成名】找，不能按图层名找 ——
       第一次复制后那层已经改名成 PS 里的原名（如「图层 21」），
       而 srcName 是「__AE_图层 21」；按名字找永远找不到，就会重复复制（踩过）。 */
    var dup = null;
    try {
        for (var dq = 1; dq <= targetComp.numLayers; dq++) {
            var dl = null;
            try { dl = targetComp.layer(dq); } catch (eDL) { continue; }
            if (AE_hasStep(dl,"剪贴："+srcName) || (dl.comment || "").indexOf("\nAE08.copy="+srcName+"\n") >= 0) { dup=dl; break; }
            var ds = null;
            try { ds = dl.source; } catch (eDS) { continue; }
            if (!ds) continue;
            var dsn = "";
            try { dsn = "" + ds.name; } catch (eDN) { continue; }
            if (dsn === srcName || (srcLayer.source && ds.id === srcLayer.source.id && (dl.name === origName || AE_hasStep(dl,"剪贴："+srcName)))) { dup = dl; break; }
        }
    } catch (eDup) { dup = null; }
    if (dup) {
        report.push("  · 「" + srcName + "」已经复制过（目标合成本来就有），跳过复制");
        if (AE_skipFinishedStep(dup,"剪贴："+srcName)) return dup;
        try { if (("" + dup.name) !== origName) dup.name = origName; } catch (eDup2) {}
        try { dup.enabled = true; } catch (eDup3) {}
        return dup;
    }

    /* ★★ 不能依赖 copyToComp() 的返回值 ★★
       实测：这个 AE 版本里 copyToComp() 返回 undefined（虽然复制成功了），
       原来直接判断返回值 -> 误报"复制返回空"，整段跳过。
       改成：记录复制前后的图层数，用"新层总是在最上面（index=1）"来定位新层。 */
    var beforeCount = targetComp.numLayers;
    var retVal = undefined, errMsg = "";
    try { retVal = srcLayer.copyToComp(targetComp); }
    catch (eCp) { errMsg = "" + eCp; }

    if (errMsg) { report.push("  ✗ copyToComp 抛错（" + srcName + "）：" + errMsg); return null; }

    var afterCount = targetComp.numLayers;
    var added = afterCount - beforeCount;

    /* 找新层：优先用返回值（如果这个版本有）；否则用图层数变化 + index=1 */
    var newLayer = null;
    try { if (retVal) newLayer = retVal; } catch (eR) {}
    if (!newLayer && added > 0) {
        /* AE 把 copyToComp 复制出来的层放在最上面 */
        try { newLayer = targetComp.layer(1); } catch (e1) {}
    }

    if (!newLayer) {
        report.push("  ✗ 复制「" + srcName + "」失败：图层数 " + beforeCount + " -> " + afterCount +
                    "（变更 " + added + "），也拿不到新层" + (retVal === undefined ? "；copyToComp 返回值是 undefined" : ""));
        return null;
    }

    /* 改名（还原成 PS 里的原名）+ 移到最上面（保证顺序由调用方统一摆） */
    newLayer.comment = (newLayer.comment || "") + "\nAE08.copy="+srcName+"\n";
    try { newLayer.name = origName; } catch (eNm) {}
    try { if (newLayer.index !== 1) newLayer.moveToBeginning(); } catch (eMv) {}

    /* ★ 打开眼睛：ps 07 复制出来的副本层在 PS 里是关灯的（保证 PS 画面不变），
       到 AE 里是要用的，所以这里必须 enabled = true（用户反馈过"没打开眼睛"）。 */
    var enOK = false;
    try { newLayer.enabled = true; enOK = (newLayer.enabled === true); } catch (eEn) {}
    if (!enOK) report.push("    （⚠ 「" + origName + "」打开眼睛失败）");

    report.push("  · 「" + origName + "」已复制进「" + targetComp.name + "」（图层数 " +
                beforeCount + " -> " + afterCount + "，index=" + newLayer.index + "）");
    return newLayer;
}

/* ===================== ③ 给副本设 alpha 遮罩 ===================== */
/* 遮罩层 = JSON 里写的那个"文件夹合成"（"名字"那一层的源）。
   AE 的规则：遮罩层必须紧挨在目标层【上面】，目标层 trackMatteType = ALPHA。
   做法：把"名字"文件夹那一层【复制一份】放到副本层上面当遮罩源。
   ★ 注意：AE 会自动把遮罩层（matte）的 enabled 设为 false —— 这是 Track Matte
     的正常行为，不是把合成关掉了。 */
/* ===================== ③ 给副本设 alpha 遮罩 ===================== */
/* 遮罩源 = 目标合成里的文件夹层（folderLayer），也就是原文档那个"名字"合成。
 *
 * ★★ 优先用 AE 的 setTrackMatte()（AE 2021 之后有）★★
 *   它可以把【任意同级图层】直接设成遮罩，不需要"遮罩层紧挨在目标层上面"，
 *   所以【不用再复制一份遮罩源层】—— 直接拿目标合成里那个「名字」层当遮罩即可。
 *   （用户指出：AE 2021 之后可以直接把 alpha 遮罩设成任意同级图层。）
 *
 * 拿不到 setTrackMatte 时（老版本 AE），退回旧办法：
 *   复制一份遮罩源层、放到副本层【上面】，再设 trackMatteType = ALPHA。 */
function AE_applyAlphaMatte(targetComp, folderLayer, copyNames, report, matteSrcLayer, exactLayers) {
    if (!targetComp || !folderLayer) { report.push("  · 缺少目标合成或文件夹层，跳过设遮罩"); return 0; }
    var useLayer = matteSrcLayer ? matteSrcLayer : folderLayer;
    var matteSource = null;
    try { matteSource = useLayer.source; } catch (e0) {}
    if (!matteSource) {
        report.push("  · 「" + useLayer.name + "」没有源合成，无法做 alpha 遮罩源，跳过");
        return 0;
    }

    /* 检测这个 AE 版本有没有 setTrackMatte */
    var hasSetTM = false;
    try {
        if (targetComp.numLayers > 0) {
            hasSetTM = (typeof targetComp.layer(1).setTrackMatte === "function");
        }
    } catch (eT) {}
    report.push("    （这个 AE 版本 " + (hasSetTM ? "支持" : "不支持") + " setTrackMatte，用" +
                (hasSetTM ? "直接指定同级图层当遮罩" : "旧办法：复制遮罩源层放到上面") + "）");

    var done = 0;
    for (var i = 0; i < copyNames.length; i++) {
        var nm = copyNames[i];
        var L = exactLayers ? exactLayers[i] : AE_findLayerInComp(targetComp, nm);
        if (!L) { report.push("  ★ 找不到刚复制进来的「" + nm + "」，跳过设遮罩"); continue; }

        /* ---- 首选：setTrackMatte(folderLayer, ALPHA) ---- */
        if (hasSetTM) {
            try {
                L.setTrackMatte(useLayer, TrackMatteType.ALPHA);
                /* ★★ AE 设完 track matte 会把【遮罩层自己】的眼睛关掉 ★★
                   （用户反馈："被设置成遮罩的那个图层的眼睛没有被打开"）。
                   但用 setTrackMatte 这套新机制时，遮罩层是可以同时显示内容的，
                   所以这里【强制把遮罩层的眼睛打开】并回读确认。 */
                var mvOK = false, mvErr = "";
                try {
                    useLayer.enabled = true;
                    mvOK = (useLayer.enabled === true);
                } catch (eMvE) { mvErr = "" + eMvE; }
                /* 有时刚设完 matte 立刻改会被 AE 覆盖，隔一层再确认一次 */
                if (!mvOK) {
                    try { useLayer.enabled = true; mvOK = (useLayer.enabled === true); } catch (eMvE2) { mvErr = "" + eMvE2; }
                }
                done++;
                report.push("  ✔ 「" + nm + "」已用 setTrackMatte 直接把「" + useLayer.name +
                            "」设为 alpha 遮罩（图层数不变，没有多余副本）");
                report.push("     遮罩层「" + useLayer.name + "」眼睛=" + (mvOK ? "已打开" : ("★仍关着" + (mvErr ? ("（" + mvErr + "）") : ""))));
                continue;
            } catch (eSTM) {
                report.push("    （setTrackMatte 失败：" + eSTM + "，退回旧办法）");
            }
        }

        /* ---- 退回：复制遮罩源层放到副本上面 ---- */
        try {
            var beforeN = targetComp.numLayers;
            var retM = undefined;
            try { retM = useLayer.duplicate(); } catch (eDup) { report.push("  ✗ duplicate 抛错：" + eDup); continue; }
            var afterN = targetComp.numLayers;
            var matteLayer = null;
            try { if (retM) matteLayer = retM; } catch (eR) {}
            if (!matteLayer && afterN > beforeN) { try { matteLayer = targetComp.layer(1); } catch (e1) {} }
            if (!matteLayer) {
                report.push("  ✗ 给「" + nm + "」设遮罩失败：复制遮罩源层拿不到新层（图层数 " + beforeN + " -> " + afterN + "）");
                continue;
            }
            try { matteLayer.moveBefore(L); } catch (eMv2) { report.push("    （遮罩层 moveBefore 失败：" + eMv2 + "）"); }
            try { matteLayer.name = "__matte_" + nm; } catch (eNm2) {}
            L.trackMatteType = TrackMatteType.ALPHA;
            done++;
            report.push("  ✔ 「" + nm + "」已设 alpha 遮罩（旧办法），遮罩层 = 复制自「" + matteSource.name +
                        "」的「" + matteLayer.name + "」");
        } catch (eM) {
            report.push("  ✗ 给「" + nm + "」设 alpha 遮罩失败：" + eM);
        }
    }
    /* ★ 收尾再统一确认一次：把遮罩源层的眼睛打开（防止中途被 AE 覆盖回去） */
    if (hasSetTM && useLayer) {
        try {
            if (useLayer.enabled !== true) {
                useLayer.enabled = true;
                report.push("    （收尾复查：遮罩层「" + useLayer.name + "」眼睛已重新打开）");
            }
        } catch (eFix) {}
    }
    return done;
}

/* ★★ 全工程搜"名字相等的图层"（最终兜底）★★
   用途：镜像结构因为各种原因找不到时（比如 AE 导入的是没保存的旧 PSD、
   或者隐藏的图层组被 AE 跳过），直接在全工程的每个合成里按名字找副本层。
   找到就返回 { comp, layer }，找不到返回 null。 */
function AE_findLayerAnywhereDeep(name) {
    if (!name) return null;
    var res = null;
    (function rec(folder, depth) {
        if (res || depth > 20) return;
        for (var i = 1; i <= folder.numItems && !res; i++) {
            var it = folder.item(i);
            if (it instanceof CompItem) {
                for (var k = 1; k <= it.numLayers; k++) {
                    var L = null; try { L = it.layer(k); } catch (e1) { continue; }
                    if (L && L.name === name) { res = { comp: it, layer: L }; return; }
                }
            } else if (it instanceof FolderItem) { rec(it, depth + 1); if (res) return; }
        }
    })(AE_jobScope ? AE_jobScope.comps : app.project.rootFolder, 0);
    return res;
}

/* 在某个合成里找"遮罩源文件夹副本"那一层。
   ps 07 给这类副本加了标识符前缀（JSON: mirrorMaskPrefix，默认 __AE_遮罩_），
   所以优先按前缀找；找不到再退回"任意一个源是合成的层"。 */
function AE_findCompLayer(comp, namePrefix) {
    if (!comp) return null;
    var firstCompLayer = null;
    for (var i = 1; i <= comp.numLayers; i++) {
        var L = null; try { L = comp.layer(i); } catch (e) { continue; }
        var src = null; try { src = L ? L.source : null; } catch (e2) {}
        if (!src) continue;
        var isComp = false; try { isComp = (src instanceof CompItem); } catch (e3) {}
        if (!isComp) continue;
        if (!firstCompLayer) firstCompLayer = L;
        /* ★ 优先返回名字带标识符前缀的那一层 */
        if (namePrefix) {
            try { if (("" + L.name).indexOf(namePrefix) === 0) return L; } catch (e4) {}
        }
    }
    return firstCompLayer;
}

/* ===================== 操作 3：还原文件夹的图层样式 ===================== */
/* ps 07 把文件夹的 PS layerEffects 描述符序列化进了 JSON（op.layerEffects）。
 * 这里在 AE 里把它还原成效果。
 *
 * ★ 关键：PS 里的【文件夹】在 AE 里是一个【合成(precomp)】，合成本身不能加效果；
 *   真正能加效果的是【父合成里引用这个合成的那一层】。
 *   所以先找到“代表这个文件夹的图层”（源是名为 nm 的合成），再往它上面加效果。 */

/* PS 效果键 -> AE 效果候选名（同名效果在不同 AE 版本里名字可能不同，逐个试） */
var AE_FX_MAP = [
    { ps: "dropShadow",   names: ["Drop Shadow", "ADBE Drop Shadow", "投影"], cn: "投影" },
    { ps: "innerShadow",  names: ["Inner Shadow", "ADBE Inner Shadow", "内阴影"], cn: "内阴影" },
        /* ★ 这台 AE 没有图层样式版的外发光（canAddProperty 全 false），
       所以最后两条用 AE 原生的「投影」来模拟（距离设 0 = 四周均匀发光）。 */
    { ps: "outerGlow",    names: ["Outer Glow", "ADBE Outer Glow", "外发光", "Drop Shadow", "ADBE Drop Shadow"],
      cn: "外发光", asShadow: true },
    { ps: "innerGlow",    names: ["Inner Glow", "ADBE Inner Glow", "内发光"], cn: "内发光" },
    { ps: "bevelEmboss",  names: ["Bevel and Emboss", "Bevel Alpha", "ADBE Bevel Alpha", "斜面和浮雕"], cn: "斜面和浮雕" },
    { ps: "satin",        names: ["Satin", "ADBE Satin", "光泽"], cn: "光泽" },
    { ps: "colorOverlay", names: ["Color Overlay", "颜色叠加"], cn: "颜色叠加" },
    { ps: "solidFill",    names: ["Color Overlay", "ADBE Color Overlay", "颜色叠加"], cn: "颜色叠加" },
    { ps: "gradientFill", names: ["Gradient Overlay", "ADBE Gradient Overlay", "渐变叠加"], cn: "渐变叠加" },
    { ps: "patternFill",  names: ["Pattern Overlay", "ADBE Pattern Overlay", "图案叠加"], cn: "图案叠加" },
    { ps: "stroke",       names: ["Stroke", "描边"],            cn: "描边" },
    /* ★ PS 里"描边"的键其实是 frameFX（frameFXMulti），单独列一条 */
    { ps: "frameFX",      names: ["Stroke", "ADBE Stroke", "描边"], cn: "描边(frameFX)" },
    { ps: "satinMulti",   names: ["Satin", "光泽"],             cn: "光泽" },
    { ps: "bevelEmbossMulti", names: ["Bevel and Emboss", "Bevel Alpha"], cn: "斜面和浮雕" },
    /* scale 不是效果（是图层样式的整体缩放），不映射，会进"已忽略"列表 */
];

/* ★★★ 找【PSD 导入出来的根合成】★★★
 *
 * 以前的做法：先找引用 __AE_jsonCopies 的合成，否则用"图层最多"的合成。
 * 两个都不行：
 *   ① ps 07 收尾会把 __AE_jsonCopies 删掉（副本搬进 __AE_结构 后它就空了），
 *      所以这个中转文件夹在导入 AE 的过程中【根本不存在】；
 *   ② "图层最多"会选中某个子合成（实测选中了「背景」33 层），
 *      从它往下走当然找不到目标 —— 于是 21 项全部"定位目标合成失败"。
 *
 * 现在按这个顺序找：
 *   1. 引用 __AE_jsonCopies 的合成（老版本 ps 07 可能留下它）
 *   2. 引用 __AE_结构 的合成   ← 这个最可靠：ps 07 一定会建镜像根
 *   3. 图层最多的合成（最后的兜底，只在前面都找不到时用）
 *
 * 命中多个时取图层最多的那个（根合成通常层数最多）。 */
function AE_findRootComp() {
    if (AE_jobScope) return AE_jobScope.root;
    var ANCHORS = ["__AE_jsonCopies", "__AE_结构"];
    var best = null, bestN = -1;
    var byAnchor = null, byAnchorN = -1;

    (function rec(folder) {
        for (var i = 1; i <= folder.numItems; i++) {
            var it = null;
            try { it = folder.item(i); } catch (eIt) { continue; }
            if (!it) continue;

            if (it instanceof FolderItem) { rec(it); continue; }
            if (!(it instanceof CompItem)) continue;

            var nL = 0;
            try { nL = it.numLayers; } catch (eNL) { nL = 0; }
            if (nL > bestN) { bestN = nL; best = it; }

            /* 这一层里有没有引用镜像根 / 副本中转的图层 */
            var hit = false;
            for (var k = 1; k <= nL && !hit; k++) {
                var L = null, s = null;
                try { L = it.layer(k); } catch (eL) { continue; }
                try { s = L ? L.source : null; } catch (eS) { s = null; }
                if (!s) continue;
                var sname = "";
                try { sname = "" + s.name; } catch (eSN) { sname = ""; }
                for (var a = 0; a < ANCHORS.length; a++) {
                    if (sname === ANCHORS[a]) { hit = true; break; }
                }
            }
            if (hit && nL > byAnchorN) { byAnchorN = nL; byAnchor = it; }
        }
    })(app.project.rootFolder);

    if (byAnchor) return byAnchor;
    return best;
}

/* 兼容旧调用点：主合成就是根合成 */
function AE_findMainComp() {
    return AE_findRootComp();
}

/* ★★ 在【主合成往下】的结构里找"代表名为 nm 的文件夹"的那一层 ★★
 * 为什么从主合成走：镜像树里的合成同名（__AE_ 开头的只是根，里面子层也叫「名字」等），
 *   全工程搜会误命中镜像里的层。从主合成 DFS 就不会进镜像（镜像根那一层的源是 __AE_结构，
 *   不是我们要找的文件夹名）。
 * 跳过图层名以 __AE_ 开头的层。 */
function AE_findFxTarget(nm, rootComp) {
    if (!nm) return null;
    var root = rootComp ? rootComp : AE_findMainComp();
    if (!root) return null;

    /* ★★ 也要有访问上限 + 路径去重，否则同样的合成图可能被指数级重复展开 ★★
       （和 AE_resolveCompByChain 一样的原因：用户那边出现过脚本卡死。） */
    var res = null;
    var fxVisits = 0;
    var FX_MAX = 4000;
    (function rec(comp, depth, path) {
        if (res || depth > 20) return;
        fxVisits++;
        if (fxVisits > FX_MAX) return;
        for (var k = 1; k <= comp.numLayers; k++) {
            if (res || fxVisits > FX_MAX) return;
            var L = null; try { L = comp.layer(k); } catch (e1) { continue; }
            var ln = ""; try { ln = "" + L.name; } catch (e2) {}
            if (ln.indexOf("__AE_") === 0) continue;          /* 跳过镜像相关层 */
            var src = null; try { src = L ? L.source : null; } catch (e3) {}
            var isComp = false; try { isComp = (src instanceof CompItem); } catch (e4) {}
            if (!isComp) continue;
            var sn = ""; try { sn = "" + src.name; } catch (e5) {}
            if (sn === nm) { res = { comp: comp, layer: L, how: "主合成结构里，源是这个合成" }; return; }
            /* 同一条路径上不重复进入（防止环） */
            var seen = false;
            for (var p = 0; p < path.length; p++) { if (path[p] === src) { seen = true; break; } }
            if (seen) continue;
            var path2 = path.slice(0);
            path2.push(src);
            rec(src, depth + 1, path2);
            if (res) return;
        }
    })(root, 0, [root]);
    if (res) return res;
    /* 退回：全工程按图层名找（跳过 __AE_ 开头） */
    var hit = AE_findLayerAnywhereDeep(nm);
    if (hit && ("" + hit.layer.name).indexOf("__AE_") !== 0) {
        return { comp: hit.comp, layer: hit.layer, how: "全工程按图层名找到" };
    }
    return null;
}


/* 把 PS 描述符里的参数尽量映射到 AE 效果的属性上（按名字，去空格小写比较） */
function AE_applyFxParams(ef, one, report) {
    if (!one || typeof one !== "object") return;
    for (var i = 1; i <= ef.numProperties; i++) {
        var p = null;
        try { p = ef.property(i); } catch (e) { continue; }
        if (!p) continue;
        var pn = "";
        try { pn = "" + p.name; } catch (e2) { continue; }
        if (!pn) continue;
        var val = undefined;
        if (one[pn] !== undefined) val = one[pn];
        else {
            var flat = pn.replace(/\s+/g, "").toLowerCase();
            for (var k in one) {
                if (!one.hasOwnProperty(k)) continue;
                if (("" + k).replace(/\s+/g, "").toLowerCase() === flat) { val = one[k]; break; }
            }
        }
        if (val === undefined || val === null) continue;
        var num = null;
        if (typeof val === "object" && val.value !== undefined) num = AE_N(val.value, null);
        else if (typeof val === "number") num = val;
        else if (typeof val === "string") { var n0 = parseFloat(val); if (!isNaN(n0)) num = n0; }
        if (num === null) continue;
        try { p.setValue(num); } catch (e3) {}
    }
}

/* 把 PS 的样式键归一化：去掉末尾的 "Multi"（PS 里"多个实例"的格式）
   例：dropShadowMulti -> dropShadow，solidFillMulti -> solidFill */
function AE_normFxKey(k) {
    var s = "" + k;
    if (s.length > 5 && s.substring(s.length - 5) === "Multi") s = s.substring(0, s.length - 5);
    return s;
}
/* 按归一化后的键在 AE_FX_MAP 里查 */
function AE_fxMapLookup(normKey) {
    for (var i = 0; i < AE_FX_MAP.length; i++) {
        if (AE_FX_MAP[i].ps === normKey) return AE_FX_MAP[i];
    }
    return null;
}
/* multi 形式的值是数组；取第一个 enabled 的（没有就取第一个对象） */
/* ==========================================================================
 * 读一个样式实例的"眼睛"状态（跟 ps 07 那边的 fxEyeOf 是对应关系）
 * --------------------------------------------------------------------------
 * PS 图层样式里每个效果都有自己的勾选框（= 眼睛）。没勾的效果，PS 也会写一整块
 * 默认值进描述符（present=false / enabled=false），所以：
 *   · 光看"键存不存在"判断不出来它到底加没加；
 *   · 必须看 enabled / present 这两个字段。
 * JSON 里这两项 ps 07 已经导出了（见 06 明河卡池图_ae.json：
 *   outerGlow 是 {"enabled":true,"present":true}（加了），
 *   dropShadowMulti 等是 [{"enabled":false,"present":false}]（没加））。
 *
 * 返回：
 *   on         —— 有没有 enabled=true（= PS 里勾上了）
 *   sawEnabled —— 有没有真的读到 enabled 字段（读不到就别据此跳过，免得误杀）
 *   present    —— true / false / null（字段没有）
 * ========================================================================== */
function AE_fxEyeOf(v) {
    var res = { on: false, sawEnabled: false, present: null };
    try {
        if (v === null || v === undefined) return res;
        if (v instanceof Array) {
            for (var q = 0; q < v.length; q++) {
                var e = v[q];
                if (!e || typeof e !== "object") continue;
                if (typeof e.enabled === "boolean") {
                    res.sawEnabled = true;
                    if (e.enabled === true) res.on = true;
                }
                if (typeof e.present === "boolean") res.present = e.present;
                if (res.on) break;
            }
            return res;
        }
        if (typeof v === "object") {
            if (typeof v.enabled === "boolean") { res.sawEnabled = true; res.on = (v.enabled === true); }
            if (typeof v.present === "boolean") res.present = v.present;
        }
    } catch (e) {}
    return res;
}

function AE_pickFxInstance(one) {
    var v = one;
    try { if (v instanceof Array) {
        var pick = null;
        for (var q = 0; q < v.length; q++) {
            if (!v[q] || typeof v[q] !== "object") continue;
            if (pick === null) pick = v[q];
            if (v[q].enabled === true) { pick = v[q]; break; }
        }
        v = pick;
    } } catch (eA) {}
    return v;
}

/* 列出目标图层【已有】的效果名（用于判断 AE 是否已经从 PSD 导入了样式） */
function AE_listEffects(L) {
    var names = [];
    try {
        var grp = L.Effects;
        for (var i = 1; i <= grp.numProperties; i++) {
            var e = null;
            try { e = grp.property(i); } catch (e1) { continue; }
            var n = ""; try { n = "" + e.name; } catch (e2) {}
            if (n) names.push(n);
        }
    } catch (e0) {}
    return names;
}

/* ★★ 开关：是否尝试还原图层样式 ★★
 * 踩过的坑：这台 AE 上 layer.Effects.addProperty("Outer Glow") 会【卡死】
 *   （不抛错、不返回、无弹窗，报告停在那一行）。为免它拖死整轮流程，
 *   这里留一个开关；如果你只想先把"复制 + 遮罩"跑完，把 AE_TRY_FX 改成 false。
 */
var AE_TRY_FX = true;    /* ★ 已恢复：实测 executeCommand(9004) 在 activeItem 正确时能生效 */

/* ★★ 是否尝试「用菜单命令加真正的图层样式」★★
 * 默认【关】。原因（用户目视确认 + 报告）：
 *   executeCommand(9000~9008)（图层 > 图层样式）在这台 AE 上执行了但完全不生效，
 *   图层上既没有外发光、也没有「图层样式」这一组。
 *   同样的代码只在 13:50 偶然生效过一次，无法稳定复现（AE 菜单状态问题）。
 *   所以默认跳过这条没用的路（也省时间），直接走原生效果替代。
 * 想再试试就改成 true。 */
var AE_TRY_LAYER_STYLES = true;   /* ★ 用图层样式（能成功的那版逻辑），功能优先 */

/* ★★ 是否允许"用 AE 原生投影 + 距离 0 模拟外发光"的替代方案 ★★
 * 默认【关】。理由（13:44 / 13:45 两次报告踩过）：
 *   真正的图层样式命令 executeCommand(9002) 其实一直是有效的
 *   （13:2x 那次用户确认过参数：不透明度 94、杂色 2、扩展 6、大小 90、范围 49、抖动 0），
 *   但 "canSetEnabled" 这个信号读出来总是 false —— 于是被判"没生效"，
 *   又多做了一遍替代的"投影"，结果画面上看到的反而是错的那个效果。
 * 所以：默认不做替代；只有确认 AE 根本加不了图层样式时，才手动打开这个开关。 */
/* ★★ 是否用 AE 原生效果替代 PS 的图层样式 ★★
 * 默认【开】：真正的图层样式加不上（见 AE_TRY_LAYER_STYLES 的说明），
 * 所以用原生「投影 + 距离 0」近似外发光。用户已同意这个替代。 */
var AE_ALLOW_SHADOW_FALLBACK = false;  /* ★ 不做原生替代，避免叠出错误效果 */

/* ★★ 是否打印"ADBE Layer Styles 属性树"（诊断用）★★
 * 默认【关】。理由（13:50:28 报告踩过）：
 *   dump 会逐项读子属性的 .value，读到第 5 项（outerGlow/color，颜色属性）之后
 *   报告文件就断了 —— 同时之后【样式 2/2 完全没执行】。
 *   AE 的图层样式属性里有些值不能随便读（颜色等），拿它当调试输出有崩溃风险。
 *   而且这个 dump 的使命已经完成：真实属性名都拿到了
 *   （outerGlow/blur、outerGlow/chokeMatte、outerGlow/inputRange、outerGlow/shadingNoise）。
 * 需要时再手动改成 true。 */
var AE_DUMP_LS_TREE = false;

/* 安全地"探测能不能加这个效果" —— 只用 canAddProperty，不直接 addProperty
 * （addProperty 对不认识的名字可能弹模态框/卡死，canAddProperty 只返回布尔） */
function AE_canAddFx(grp, name, report) {
    var can = null;
    report.push("      [探测] canAddProperty(\"" + name + "\") …");
    try {
        if (typeof grp.canAddProperty === "function") {
            can = grp.canAddProperty(name);
        } else {
            can = null;
            report.push("      [探测]   （这个 AE 版本没有 canAddProperty，无法预判）");
        }
    } catch (eCan) {
        report.push("      [探测]   抛错：" + eCan);
        can = false;
    }
    if (can !== null) report.push("      [探测]   = " + can);
    return can;
}

/* ★★ 把"外发光"用 AE 原生的「投影」效果模拟 ★★
 * 背景（探针实测）：
 *   这台 AE 上 canAddProperty("Outer Glow") / ("ADBE Outer Glow") / ("外发光")
 *   全部返回 false —— 没有"图层样式版"的效果可加（之前 addProperty 直接卡死就是这个原因）。
 *   所以改用 AE 老牌原生效果「投影 Drop Shadow」：
 *     距离 = 0  ->  阴影不再偏移，而是从图层四周均匀扩散 = 外发光
 *     柔和度 = PS 的 blur，不透明度 = PS 的 opacity，颜色 = PS 的 color
 *   用户已确认：替代即可，不要求效果完全一样。
 */

/* 把 JSON 里的值转成数字（PS 描述符里数值常是字符串，例如 "94"） */
function AE_numOf(v, d) {
    if (v === undefined || v === null) return d;
    if (typeof v === "object" && v.value !== undefined) return AE_N(v.value, d);
    if (typeof v === "number") return v;
    var n = parseFloat("" + v);
    return isNaN(n) ? d : n;
}

/* 在效果上按候选属性名设值 */
function AE_setFxProp(ef, names, val, label, report) {
    for (var i = 0; i < names.length; i++) {
        try {
            var p = ef.property(names[i]);
            if (p) {
                p.setValue(val);
                report.push("        " + label + " = " + val + "（属性名：" + names[i] + "）");
                return true;
            }
        } catch (e) { /* 换下一个名字 */ }
    }
    report.push("        ⚠ " + label + " 设不上（试过 " + names.join(" / ") + "）");
    return false;
}

/* 把 PS 的 outerGlow 参数套到 AE 的「投影」上（距离固定 0） */
function AE_setGlowAsShadow(ef, one, report) {
    var blur = AE_numOf(one.blur, 20);
    var op = AE_numOf(one.opacity, 75);
    AE_setFxProp(ef, ["Distance", "距离"], 0, "距离(0=当外发光用)", report);
    AE_setFxProp(ef, ["Softness", "柔和度"], blur, "柔和度(PS blur)", report);
    AE_setFxProp(ef, ["Opacity", "不透明度"], op, "不透明度(PS opacity)", report);
    var col = one.color;
    if (col && typeof col === "object") {
        /* PS 的颜色键是 red / grain(其实是绿) / blue，0-255 -> AE 要 0-1 的数组 */
        var rgb = [AE_N(col.red, 255) / 255, AE_N(col.grain, 255) / 255, AE_N(col.blue, 255) / 255];
        AE_setFxProp(ef, ["Shadow Color", "阴影颜色"], rgb, "颜色(PS color)", report);
    }
}

/* ==========================================================================
 * ★★ 图层样式：用【菜单命令 ID】应用（AE 不能用 addProperty 添加）★★
 * --------------------------------------------------------------------------
 * 权威依据：https://qiita.com/TimeToEdit/items/0f4aa8dbc0b70abc9b8f
 *   1. 每个图层其实已经有图层样式组：layer.property("ADBE Layer Styles")
 *      但默认是"隐藏且未启用"，canSetEnabled 返回 false。
 *   2. property("ADBE Layer Styles").addProperty("frameFX/enabled") 会直接报错 —— 加不了。
 *      （这也解释了为什么 canAddProperty("Outer Glow") 全是 false）
 *   3. ★ 正解：用菜单命令
 *        layer.selected = true;
 *        app.executeCommand(app.findMenuCommandId("外发光"));
 *   4. 参数用 matchName 设（官方文档 Layer Styles Match Names）：
 *        layer.property("ADBE Layer Styles").property("outerGlow/blur").setValue(90)
 * ========================================================================== */

/* PS 样式键 -> { AE 图层样式的本地化菜单名候选, 参数 matchName 前缀 } */
var AE_LS_MAP = [
    /* ★ cmdId：实测拿到的菜单命令 ID（findMenuCommandId 不可靠，优先用写死的） */
    { ps: "outerGlow",    prefix: "outerGlow",    cn: "外发光", cmdId: 9002,
      menu: ["外发光", "Outer Glow", "光彩 (外側)", "光彩(外側)"] },
    { ps: "dropShadow",   prefix: "dropShadow",   cn: "投影", cmdId: 9000,
      menu: ["投影", "Drop Shadow", "ドロップシャドウ"] },
    { ps: "innerShadow",  prefix: "innerShadow",  cn: "内阴影", cmdId: 9001,
      menu: ["内阴影", "Inner Shadow"] },
    { ps: "innerGlow",    prefix: "innerGlow",    cn: "内发光", cmdId: 9003,
      menu: ["内发光", "Inner Glow"] },
    { ps: "bevelEmboss",  prefix: "bevelEmboss",  cn: "斜面和浮雕", cmdId: 9004,
      menu: ["斜面和浮雕", "Bevel and Emboss"] },
    { ps: "satin",        prefix: "chromeFX",     cn: "光泽", cmdId: 9005,
      menu: ["光泽", "Satin"] },
    { ps: "solidFill",    prefix: "solidFill",    cn: "颜色叠加", cmdId: 9006,
      menu: ["颜色叠加", "Color Overlay"] },
    { ps: "gradientFill", prefix: "gradientFill", cn: "渐变叠加", cmdId: 9007,
      menu: ["渐变叠加", "Gradient Overlay"] },
    { ps: "patternFill",  prefix: "patternFill",  cn: "图案叠加", cmdId: 0,
      menu: ["图案叠加", "Pattern Overlay"] },
    { ps: "frameFX",      prefix: "frameFX",      cn: "描边", cmdId: 9008,
      menu: ["描边", "Stroke"] }
];
function AE_lsLookup(normKey) {
    for (var i = 0; i < AE_LS_MAP.length; i++) { if (AE_LS_MAP[i].ps === normKey) return AE_LS_MAP[i]; }
    return null;
}

/* 查某个本地化菜单名的命令 ID；找不到返回 -1 */
function AE_menuCmdId(name, report) {
    try {
        if (typeof app.findMenuCommandId !== "function") {
            report.push("      （此 AE 版本没有 findMenuCommandId，无法按名字找菜单命令）");
            return -1;
        }
        var id = app.findMenuCommandId(name);
        if (id === undefined || id === null) return -1;
        id = parseInt(id, 10);
        if (isNaN(id) || id <= 0) return -1;
        return id;
    } catch (e) { return -1; }
}

/* 只选中目标层（先清掉同合成里其它层的选择） */
function AE_selectOnly(comp, layer, report) {
    var cleared = 0;
    try {
        for (var i = 1; i <= comp.numLayers; i++) {
            try {
                var L = comp.layer(i);
                if (L.selected) { L.selected = false; cleared++; }
            } catch (e0) {}
        }
    } catch (e1) {}
    try { layer.selected = true; } catch (e2) { report.push("      ⚠ 选不中目标层：" + e2); return false; }
    var ok = false;
    try { ok = (layer.selected === true); } catch (e3) {}
    if (!ok) report.push("      ⚠ 目标层选中状态没生效");
    return ok;
}

/* ★ 应用一个图层样式：按本地化菜单名找命令 ID 并执行 ★ */
/* ==========================================================================
 * ★★ 判断某个图层样式当前是否"已应用/已启用" ★★
 * --------------------------------------------------------------------------
 * 踩过的坑（13:44:05 报告）：
 *   上一版用 g.value === true 判断，结果【永远判为没生效】——
 *   因为 "xxx/enabled" 这个组的 .value 实测是 undefined（属性树 dump 里就是 undefined），
 *   于是明明 executeCommand(9002) 成功了（13:23 那次真加上了外发光、参数也对），
 *   却被判为失败 -> 又多做了一遍"投影 + 距离 0"的替代效果。
 *
 * 可靠判据：canSetEnabled（见教程 https://qiita.com/TimeToEdit/items/0f4aa8dbc0b70abc9b8f
 *   「属性が有効に出来るかは canSetEnabled で確認出来ます」—— 未启用时返回 false）。
 *   这里把三个信号都读出来写进报告，判断优先级：
 *     canSetEnabled === true      -> 已应用
 *     value === true / "1"        -> 已应用
 *     canSetEnabled === false     -> 没应用
 *     其它（读不到）              -> 未知（按"已应用"处理，避免重复叠加替代效果）
 * ========================================================================== */
function AE_styleState(layer, prefix, report) {
    var g = null;
    try { g = AE_findLsGroup(layer, prefix); } catch (e0) {}
    if (!g) {
        if (report) report.push("        样式状态：★ 找不到样式组「" + prefix + "」");
        return "unknown";
    }
    var v = "n/a", can = "n/a", n = "n/a";
    try { v = "" + g.g.value; } catch (e1) {}
    try { can = "" + g.g.canSetEnabled; } catch (e2) {}
    try { n = "" + g.g.numProperties; } catch (e3) {}
    if (report) {
        report.push("        样式状态：value=" + v + "　canSetEnabled=" + can + "　numProperties=" + n +
                    "　（组：" + g.how + "）");
    }
    if (can === "true") return "on";
    if (v === "true" || v === "1") return "on";
    if (can === "false") return "off";
    return "unknown";
}

/* 兼容旧调用：只要不是明确"没应用"，都当作成功（避免重复叠加替代效果） */
function AE_isStyleOn(layer, prefix) {
    var st = AE_styleState(layer, prefix, null);
    return (st === "on" || st === "unknown");
}


/* ★ 应用一个图层样式：按本地化菜单名找命令 ID 并执行
 * ★★ 故意【先不开查看器】★★
 *   踩过的坑：脚本跑过之后，AE 在 File > New > New Project（关闭工程）时崩溃，
 *   日志是 <BEE_WorkQueue> PreCloseProject end —— 属于"关工程时还有没结算的 UI/渲染任务"。
 *   而 openInViewer() 会【打开一个查看器】，工程关闭时查看器拆卸正好走这个队列。
 *   参考教程的示例也只是 `layer.selected = true; app.executeCommand(id);`，并没有开查看器。
 *   所以：先不开查看器试一次；只有确实没生效，才开查看器再试一次。 */

/* ★★ AE 界面预热 ★★
 * 实测（13:58:39 报告）：AE 里【一个合成都没打开】时（activeItem=null），
 *   即使 openInViewer 把目标合成变成了 activeItem，
 *   图层样式菜单命令 executeCommand(9002) 也不生效（canSetEnabled 一直 false），
 *   而且之后对未启用的样式套参数会把 AE 搞崩。
 *   而 13:50:28 那次成功，正是因为一开始就有合成开着（activeItem=「06 明河卡池图」）。 */

function AE_warmUpViewer(report) {
    var act = null;
    try { act = app.project.activeItem; } catch (e0) {}
    if (act) {
        report.push("  （界面预热：已有活动合成「" + act.name + "」，不用预热）");
        return true;
    }
    report.push("  （界面预热：当前【没有任何合成打开】—— 先打开主合成，否则图层样式菜单命令不生效）");
    var main = null;
    try { main = AE_findMainComp(); } catch (e1) {}
    if (!main) { report.push("    ★ 找不到主合成，无法预热"); return false; }
    report.push("    打开主合成「" + main.name + "」…");
    try { main.openInViewer(); } catch (eV) { report.push("    openInViewer 抛错：" + eV); }
    try { $.sleep(700); } catch (eS) {}
    var act2 = null;
    try { act2 = app.project.activeItem; } catch (e2) {}
    report.push("    预热后 activeItem = " + (act2 ? ("「" + act2.name + "」") : "(null)"));
    return !!act2;
}

/* 执行一次"应用图层样式"的菜单命令。
 * ★★ 不拿 canSetEnabled 判成败 ★★
 *   回到 13:50 那次【成功】的行为：命令执行了就往下走，成败由后面
 *   "套参数 + 回读"来验证（参数能设上、回读对得上 => 样式确实应用了）。
 *   踩过的坑：拿 canSetEnabled 判定，会在某些 AE 状态下误判成"没生效"
 *   （用户目视确认过：既没外发光也没图层样式组），于是又叠一层替代效果，
 *   画面上看到的反而是错的那个。 */
function AE_tryStyleCmd(comp, layer, prefix, id, how, report) {
    report.push("      [菜单]   正在 executeCommand(" + id + ")（" + how + "）…");
    try {
        app.executeCommand(id);
    } catch (eC) {
        report.push("      [菜单]   抛错：" + eC);
        return false;
    }
    report.push("      [菜单]   执行完毕");
    try { AE_styleState(layer, prefix, report); } catch (eSt) {}

    /* ★★★ 必须验证：命令执行不抛错 ≠ 样式真的加上了 ★★★
     *   实测（AE 24.6.2）：
     *     · 空工程里新建合成 + 纯色层 -> executeCommand(9004) 后 enabled 变 true ✔
     *     · 一旦工程里加载了 PSD（200+ 项），同一命令执行完 enabled 仍是 false ✘
     *       （activeItem 已确认是目标合成、图层已确认选中、timeline 已由用户手动打开）
     *   所以这里读 enabled，没启用就返回 false，让上层如实报"需手动加"，
     *   而不是像以前那样写一句"✔ 已应用"骗自己。 */
    var __en = false;
    try {
        var __ls = layer.property("ADBE Layer Styles");
        for (var __g = 1; __g <= __ls.numProperties; __g++) {
            var __gg = null;
            try { __gg = __ls.property(__g); } catch (eGG) { continue; }
            var __mn = "";
            try { __mn = "" + __gg.matchName; } catch (eGM) { continue; }
            if (__mn.indexOf(prefix) !== 0) continue;
            try { __en = (__gg.enabled === true); } catch (eGE) { __en = false; }
            break;
        }
    } catch (eLS) {}

    if (!__en) {
        report.push("      [菜单]   ★ 命令执行了但样式【没有启用】（canSetEnabled 仍为 false）");
        report.push("      [菜单]   → 这个 AE 环境下菜单命令不生效，请在 AE 里手动加这个样式");
        return false;
    }
    report.push("      [菜单]   ✔ 已确认样式启用（enabled=true）");
    return true;
}

var AE_STYLE_PRESET_DIR = File($.fileName).parent.fsName;
var AE_STYLE_PRESETS = {solidFill:"AE08ColorOverlay.ffx", outerGlow:"AE08OuterGlow.ffx", dropShadow:"AE08DropShadow.ffx", frameFX:"AE08Stroke.ffx", bevelEmboss:"AE08BevelEmboss.ffx"};
function AE_applyLayerStyle(comp, layer, m, report) {
    var active = AE_makeActive(comp, layer, report);
    if (!active.active || !active.selected) return false;
    var seen = {};
    function attempt(id, label) {
        if (!(id > 0) || seen[id]) return false;
        seen[id] = true;
        return AE_tryStyleCmd(comp, layer, m.prefix, id, label, report);
    }
    // 与 DalimaoShortcuts 相同：选中真实目标后先按英文名取命令，立即执行。
    var names = [m.menu[1], m.menu[0]].concat(m.menu.slice(2));
    for (var i = 0; i < names.length; i++) {
        if (attempt(AE_menuCmdId(names[i], report), names[i])) return true;
    }
    if (attempt(m.cmdId, m.cn + " 固定 ID")) return true;
    var presetName = AE_STYLE_PRESETS[m.prefix];
    if (!presetName) return false;
    var preset = File(AE_STYLE_PRESET_DIR + "/" + presetName);
    try {
        if (!preset.exists || comp.selectedLayers.length !== 1 ||
            comp.selectedLayers[0].index !== layer.index) return false;
        layer.applyPreset(preset);
        var group = layer.property("ADBE Layer Styles").property(m.prefix + "/enabled");
        report.push("      原生"+m.cn+"预设已应用；enabled=" + group.enabled);
        return group.enabled === true;
    } catch (e) { report.push("      "+m.cn+"预设失败：" + String(e)); return false; }

}




/* ★ 把"图层样式菜单名 -> 命令 ID"的探测结果全部列出来。
 * 好处：即使应用失败，报告里也能看到【你这台 AE 里这些图层样式到底叫什么名字】，
 * 方便我按实际名字修正（中文版 / 英文版 / 日文版菜单名都不一样）。 */
var AE_MENU_DUMPED = false;   /* 菜单名探测只做一次（很慢） */
function AE_dumpLsMenuIds(report) {
    if (AE_MENU_DUMPED) { report.push("    （菜单名探测已做过，跳过）"); return; }
    AE_MENU_DUMPED = true;
    report.push("    【图层样式菜单名探测】（看 ID 是否 > 0）");
    for (var i = 0; i < AE_LS_MAP.length; i++) {
        var m = AE_LS_MAP[i];
        var out = [];
        for (var j = 0; j < m.menu.length; j++) {
            var id = AE_menuCmdId(m.menu[j], { push: function () {} });
            out.push(m.menu[j] + "=" + (id > 0 ? id : "找不到"));
        out.push("【实测ID=" + (m.cmdId ? m.cmdId : "无") + "】");
        }
        report.push("      " + m.cn + "： " + out.join("　"));
    }
}

/* ★ 最后手段：用 AE 原生「投影」+ 距离 0 模拟外发光（用户已同意这个替代） */
function AE_glowViaShadowFallback(layer, one, report) {
    /* ★ 先用实测命令 ID（Drop Shadow = 9000），findMenuCommandId 只当兜底 ——
       理由同 AE_applyLayerStyle：findMenuCommandId 不可靠，实测 ID 才稳。 */
    var ids = [9000];
    var nm2 = AE_menuCmdId("Drop Shadow", report);
    if (nm2 > 0 && nm2 !== 9000) ids.push(nm2);
    var nm3 = AE_menuCmdId("投影", report);
    if (nm3 > 0 && nm3 !== 9000 && nm3 !== nm2) ids.push(nm3);
    for (var i = 0; i < ids.length; i++) {
        var id = ids[i];
        report.push("      [回退] 用「投影」(ID=" + id + ") + 距离 0 模拟外发光");
        try { app.executeCommand(id); } catch (eC) { report.push("      [回退] 执行失败：" + eC); continue; }
        try { AE_setGlowAsShadowLite(layer, one, report); } catch (eP) {}
        return true;
    }
    report.push("      [回退] 所有候选 ID 都执行失败");
    return false;
}

/* 把"外发光"的参数套到「投影」上：AE 图层样式的 matchName 是 dropShadow/xxx */
function AE_setGlowAsShadowLite(layer, one, report) {
    var ls = null;
    try { ls = layer.property("ADBE Layer Styles"); } catch (eL) {}
    if (!ls) { report.push("        ⚠ 拿不到 ADBE Layer Styles 组"); return; }
    function set(suffix, val, label) {
        var aeNames = [];
        for (var q = 0; q < AE_LS_PARAMS.length; q++) { if (AE_LS_PARAMS[q].suffix === suffix) aeNames = AE_LS_PARAMS[q].ae; }
        var f = AE_findLsProp(layer, "dropShadow", suffix, aeNames, report, label);
        if (!f) { report.push("        · " + label + " 属性不存在"); return; }
        try { f.p.setValue(val); report.push("        ✔ " + label + " = " + val + "　(" + f.how + ")"); }
        catch (e) { report.push("        ⚠ " + label + " 设不上：" + e); }
    }
    var blur = AE_numOf(one.blur, 20);
    var op = AE_numOf(one.opacity, 75);
    set("distance", 0, "距离(0=当外发光用)");
    set("blur", blur, "大小(PS blur)");
    set("opacity", op, "不透明度(PS opacity)");
    var col = one.color;
    if (col && typeof col === "object") {
        var rgb = [AE_N(col.red, 255) / 255, AE_N(col.grain, 255) / 255, AE_N(col.blue, 255) / 255];
        set("color", rgb, "颜色(PS color)");
    }
}

/* ==========================================================================
 * ★★ 图层样式参数：映射表 + 健壮设值 ★★
 * --------------------------------------------------------------------------
 * 探针事实（13:18:21 报告）：
 *   · 用菜单命令添加图层样式【成功】（Outer Glow -> ID 9002）
 *   · 但 ls.property("outerGlow/blur") 全部"属性不存在" -> 参数设不上
 *     （AE 里这些属性的实际 matchName / 存取路径和官方文档表里写的形式不完全一致）
 * 用户要求：只改 AE 和 PS【同名】的参数；名字相似的就映射一下。
 *
 * 做法：
 *   1. 先把 layer.property("ADBE Layer Styles") 的【属性树】整个打进报告
 *      （每项的 index / name / matchName / value）—— 这样一眼能看出真实名字
 *   2. 设值时按三重顺序找目标属性：
 *        ① matchName 直接取：ls.property("outerGlow/blur")
 *        ② 嵌套取：          ls.property("outerGlow").property("blur")
 *        ③ 遍历属性树，按 matchName 或【显示名】匹配（英文名 + 中文名都给）
 *   3. 参数映射表（PS 键 -> matchName 后缀 + AE 显示名候选）
 * ========================================================================== */

var AE_LS_PARAMS = [
    { ps: "blur",              suffix: "blur",              ae: ["Size", "大小"],                      cn: "大小" },
    { ps: "opacity",           suffix: "opacity",           ae: ["Opacity", "不透明度"],                cn: "不透明度" },
    { ps: "noise",             suffix: "noise",             ae: ["Noise", "杂色"],                     cn: "杂色" },
    { ps: "chokeMatte",        suffix: "chokeMatte",        ae: ["Spread", "Choke", "扩展", "收缩"],    cn: "扩展/收缩" },
    { ps: "distance",          suffix: "distance",          ae: ["Distance", "距离"],                  cn: "距离" },
    { ps: "size",              suffix: "size",              ae: ["Size", "大小"],                      cn: "大小" },
    { ps: "localLightingAngle",suffix: "localLightingAngle",ae: ["Angle", "角度"],                     cn: "角度" },
    { ps: "highlightOpacity", suffix: "highlightOpacity", ae: ["Highlight Opacity"], cn: "Highlight Opacity" },
    { ps: "shadowOpacity", suffix: "shadowOpacity", ae: ["Shadow Opacity"], cn: "Shadow Opacity" },
    { ps: "localLightingAltitude", suffix: "localLightingAltitude", ae: ["Altitude"], cn: "Altitude" },
    { ps: "strengthRatio",     suffix: "strengthRatio",     ae: ["Depth", "深度"],                     cn: "深度" },
    { ps: "softness",          suffix: "softness",          ae: ["Soften", "柔化"],                    cn: "柔化" },
    { ps: "inputRange",        suffix: "inputRange",        ae: ["Range", "范围"],                     cn: "范围" },
    { ps: "shadingNoise",      suffix: "shadingNoise",      ae: ["Jitter", "抖动"],                    cn: "抖动" },
    { ps: "angle",             suffix: "angle",             ae: ["Angle", "角度"],                     cn: "角度" },
    { ps: "gradientSmoothness",suffix: "gradientSmoothness",ae: ["Gradient Smoothness", "渐变平滑度"],   cn: "渐变平滑度" },
    { ps: "scale",             suffix: "scale",             ae: ["Scale", "缩放"],                     cn: "缩放" },
    { ps: "reverse",           suffix: "reverse",           ae: ["Reverse", "反向"],                   cn: "反向" }
];



/* 拿到某个图层样式的【组】（例如 Outer Glow）。
 * 关键事实（13:23:06 报告）：layer.property("ADBE Layer Styles") 下面只有 11 项，
 * 每一项都是 "xxx/enabled" 这个【组】；真正的参数（Opacity/Size/Spread...）
 * 是这些组的【子属性】。所以必须先拿到组，再在组里找参数。 */
function AE_findLsGroup(layer, prefix) {
    var ls = null;
    try { ls = layer.property("ADBE Layer Styles"); } catch (e0) {}
    if (!ls) return null;
    /* ① matchName 形式 prefix/enabled */
    try { var g1 = ls.property(prefix + "/enabled"); if (g1) return { g: g1, how: prefix + "/enabled" }; } catch (e1) {}
    /* ② 直接 prefix */
    try { var g2 = ls.property(prefix); if (g2) return { g: g2, how: prefix }; } catch (e2) {}
    /* ③ 遍历 11 项，按 matchName 前缀匹配 */
    var n = 0; try { n = ls.numProperties; } catch (e3) {}
    for (var i = 1; i <= n; i++) {
        var p = null; try { p = ls.property(i); } catch (e4) { continue; }
        var mn = ""; try { mn = "" + p.matchName; } catch (e5) {}
        if (mn === prefix + "/enabled" || mn === prefix || mn.indexOf(prefix + "/") === 0) {
            return { g: p, how: "遍历 matchName=" + mn };
        }
    }
    return null;
}

/* 打印 ADBE Layer Styles 的属性树。
 * ★★ 安全约束（13:26:41 报告踩过）★★
 *   不能展开【未启用】的样式组的子属性 —— 那些样式是"隐藏且未启用"状态
 *   （canSetEnabled=false），读它的子属性会让 AE 崩溃/卡死。
 *   实测：展开 [2] Drop Shadow 的子属性到第二个就断了，整轮脚本没了下文，
 *         结果参数一条都没设上、AE 里全变默认值。
 * 所以：
 *   · 顶层 11 项的名字/matchName 总是可以打印（安全）
 *   · 子属性【只展开 onlyPrefix 指定的那一个样式组】
 *     （也就是我们刚用菜单命令应用过、确认已启用的那个）
 */
function AE_dumpLsTree(layer, report, onlyPrefix) {
    var ls = null;
    try { ls = layer.property("ADBE Layer Styles"); } catch (e0) {}
    if (!ls) { report.push("      【属性树】拿不到 ADBE Layer Styles 组"); return; }
    var n = -1;
    try { n = ls.numProperties; } catch (e1) {}
    report.push("      【ADBE Layer Styles 属性树】共 " + n + " 项" +
                (onlyPrefix ? ("（只展开 " + onlyPrefix + " 组的子属性，其它组不碰）") : "（只列名字，不展开子属性）"));
    for (var i = 1; i <= n; i++) {
        var p = null;
        try { p = ls.property(i); } catch (e2) { continue; }
        var nm = "", mn = "";
        try { nm = "" + p.name; } catch (e3) {}
        try { mn = "" + p.matchName; } catch (e4) {}
        report.push("        [" + i + "] " + nm + "　matchName=" + mn);

        /* ★ 只展开我们关心的那个样式组（已确认启用，读子属性安全） */
        if (!onlyPrefix) continue;
        if (mn.indexOf(onlyPrefix + "/") !== 0 && mn !== onlyPrefix) continue;
        var n2 = 0;
        try { n2 = p.numProperties; } catch (e6) { continue; }
        for (var j = 1; j <= n2; j++) {
            var c = null;
            try { c = p.property(j); } catch (e7) { continue; }
            var cn2 = "", cmn = "", cv = "";
            try { cn2 = "" + c.name; } catch (e8) {}
            try { cmn = "" + c.matchName; } catch (e9) {}
            try { cv = "" + c.value; } catch (e10) { cv = "(组)"; }
            report.push("             · " + cn2 + "　matchName=" + cmn + "　value=" + cv);
        }
    }
}


/* 在某个图层样式【组】里找目标参数：
 *   ① 组内直接按 suffix 取        grp.property("blur")
 *   ② 组内按 prefix/suffix 取     grp.property("outerGlow/blur")
 *   ③ 遍历组内子属性，按 matchName 或【显示名】匹配（英文名 + 中文名都给）
 */
function AE_findLsProp(layer, prefix, suffix, aeNames, report, label) {
    var gi = AE_findLsGroup(layer, prefix);
    if (!gi) return null;
    var grp = gi.g;

    try { var p1 = grp.property(suffix); if (p1) return { p: p1, how: gi.how + " -> " + suffix }; } catch (e1) {}
    try { var p2 = grp.property(prefix + "/" + suffix); if (p2) return { p: p2, how: gi.how + " -> " + prefix + "/" + suffix }; } catch (e2) {}

    var n = 0; try { n = grp.numProperties; } catch (e3) {}
    var seen = [];
    for (var i = 1; i <= n; i++) {
        var p = null; try { p = grp.property(i); } catch (e4) { continue; }
        var mn = "", nm = "";
        try { mn = "" + p.matchName; } catch (e5) {}
        try { nm = "" + p.name; } catch (e6) {}
        seen.push(nm + "/" + mn);
        /* matchName 命中：等于 suffix、等于 prefix/suffix、或以 /suffix 结尾 */
        if (mn === suffix || mn === prefix + "/" + suffix ||
            (mn.length > suffix.length && mn.substring(mn.length - suffix.length - 1) === "/" + suffix)) {
            return { p: p, how: gi.how + " -> 遍历 matchName=" + mn };
        }
        for (var d = 0; d < aeNames.length; d++) {
            if (nm === aeNames[d]) return { p: p, how: gi.how + " -> 遍历 名字=" + nm };
        }
    }
    /* 把组里到底有哪些子属性写出来，方便下一轮精确映射 */
    if (report) report.push("        · 「" + label + "」在组「" + prefix + "」里没找到；组内子属性有：" + seen.join(" | "));
    return null;
}

/* 设图层样式的参数：只设 PS 和 AE 都有的（名字同名或近似映射） */
function AE_setLsParams(layer, prefix, one, report) {
    var ls = null;
    try { ls = layer.property("ADBE Layer Styles"); } catch (eL) {}
    if (!ls) { report.push("        ⚠ 拿不到「ADBE Layer Styles」组，参数没法设"); return 0; }

    var ok = 0, tried = 0, miss = [];
    for (var i = 0; i < AE_LS_PARAMS.length; i++) {
        var it = AE_LS_PARAMS[i];
        if (!AE_has(one, it.ps)) continue;              /* PS 里没有这个参数的就不动 */
        var v = AE_numOf(one[it.ps], null);
        if (v === null) continue;
        tried++;
        var found = AE_findLsProp(layer, prefix, it.suffix, it.ae, report, it.cn);
        if (!found) { miss.push(it.cn + "(" + it.ps + ")"); continue; }
        try {
            found.p.setValue(v);
            /* ★ 立刻回读 —— 这才是"样式真的应用上了"的可靠证据 */
            var back = "?";
            try { back = "" + found.p.value; } catch (eBk) {}
            var match = (Math.abs(parseFloat(back) - v) < 0.01);
            ok++;
            report.push("        " + (match ? "✔" : "⚠") + " " + it.cn + " 设置 " + v + "　回读 " + back +
                        (match ? "　✔对得上" : "　★对不上") + "（" + found.how + "）");
            if (!match) miss.push(it.cn + "(回读不一致)");
        } catch (eS) {
            report.push("        ⚠ " + it.cn + " 设不上：" + eS);
            miss.push(it.cn + "(" + it.ps + ")");
        }
    }
    /* 颜色单独处理（AE 要 0-1 的三元数组） */
    var colorKeys = ["color", "highlightColor", "shadowColor"];
    for (var ck = 0; ck < colorKeys.length; ck++) {
        var key = colorKeys[ck];
        if (!AE_has(one, key) || !one[key] || typeof one[key] !== "object") continue;
        tried++;
        var col = one[key];
        var rgb = [AE_N(col.red, 255) / 255, AE_N(col.grain, 255) / 255, AE_N(col.blue, 255) / 255];
        var ci = AE_findLsProp(layer, prefix, key, key === "color" ? ["Color", "颜色"] : [key], report, "颜色");
        if (ci) {
            try { if (ci.p.value.length === 4) rgb.push(1); ci.p.setValue(rgb); ok++; report.push("        ✔ 颜色 = " + rgb.join(",") + "（" + ci.how + "）"); }
            catch (eC2) { report.push("        ⚠ 颜色设不上：" + eC2); miss.push("颜色"); }
        } else {
            miss.push("颜色");
        }
    }
    report.push("        参数小结：PS 有 " + tried + " 项 -> 设成功 " + ok + " 项" +
                (miss.length ? ("；没设上的：" + miss.join("、")) : ""));
    return ok;
}

/* ★★★ 按 containerChain 精确定位"样式目标层" ★★★
 * --------------------------------------------------------------------------
 * 为什么需要它（2026-11-30 事故）：
 *   PSD 里有两个都叫「装饰-光点」的文件夹 ——
 *     埃塔-精一 / 装饰-光点            （直接子文件夹）
 *     埃塔-精一 / 背景 / 装饰-光点      （JSON 里记的是这个）
 *   而 AE_findFxTarget() 是"从主合成深度优先、按名字取第一个匹配"，
 *   于是命中了上面那个，把外层发光和颜色叠加加到了【错的图层】上，
 *   AE 合成看起来就和 PSD 不一样了。
 *
 * 做法：沿着 containerChain 一段段往下走（每段只认"源名 == 这一段名"的层），
 *       走到容器合成后，再在【那个合成里】找名字等于 nm 的文件夹层。
 *       找不到就返回 null，让调用方退回旧的全工程搜索。
 * -------------------------------------------------------------------------- */
function AE_findFxTargetByChain(chain, nm) {
    if (!chain || chain.length === 0 || !nm) return null;
    var root = null;
    try { root = AE_findRootComp(); } catch (e0) {}
    if (!root) return null;

    function findBySourceName(comp, name) {
        for (var k = 1; k <= comp.numLayers; k++) {
            var L = null;
            try { L = comp.layer(k); } catch (e1) { continue; }
            var s = null;
            try { s = L.source; } catch (e2) { continue; }
            if (!(s instanceof CompItem)) continue;
            var sn = "";
            try { sn = "" + s.name; } catch (e3) { continue; }
            if (sn === name) return L;
        }
        return null;
    }

    /* ★ containerChain 的最后一段有时【就是目标文件夹自己】（PSD 里文件夹本来就在
       那条路径上），有时是它的父级 —— 实测两种都存在：
         星星      链 ["埃塔-精一","星星"]，目标「星星」 -> 最后一段 == 目标，容器取前面
         装饰-光点 链 ["埃塔-精一","背景"]，目标「装饰-光点」 -> 最后一段 != 目标，容器就是它
       不判断的话会把「星星」当成容器再往里钻一层，加到星星合成内部那个同名层上。 */
    var walk = chain.slice(0);
    if (walk.length > 0 && walk[walk.length - 1] === nm) walk.pop();

    var cur = root;
    for (var i = 0; i < walk.length; i++) {
        var lay = findBySourceName(cur, walk[i]);
        if (!lay) {
            /* chain[0] 有时候是"文档名"而不是合成名，这时跳过它继续 */
            if (i === 0) continue;
            return null;
        }
        var nxt = null;
        try { nxt = lay.source; } catch (e4) {}
        if (!(nxt instanceof CompItem)) return null;
        cur = nxt;
    }

    var hit = null;
    for (var q = 1; q <= cur.numLayers; q++) {
        var L2 = null;
        try { L2 = cur.layer(q); } catch (e5) { continue; }
        var s2 = null;
        try { s2 = L2.source; } catch (e6) { continue; }
        if (!(s2 instanceof CompItem)) continue;
        var sn2 = "";
        try { sn2 = "" + s2.name; } catch (e7) { continue; }
        if (sn2 === nm) { hit = L2; break; }
    }
    if (!hit) return null;
    return {
        comp: cur,
        layer: hit,
        how: "按 containerChain 精确定位（" + walk.join(" → ") + " → " + nm + "，" +
             "共 " + cur.numLayers + " 层的容器里找到）"
    };
}

/* ==========================================================================
 * ★★ 图层样式统一【最后】应用 ★★
 * --------------------------------------------------------------------------
 * 为什么不能一边做图层操作一边加样式：
 *   AE 2021+ 的图层样式是走 AE 自己的【异步工作队列】(BEE_WorkQueue) 的。
 *   用户实测：脚本跑过之后，在 AE 里执行 File > New > New Project（= 关闭工程）时
 *   AE 崩溃，日志最后一条是：
 *       <...> <BEE_WorkQueue> <5> BEE_WorkQueue_PreCloseProject end
 *   这就是"工程关闭时工作队列里还有没结算的图层样式任务"的典型表现。
 *   所以：加样式的动作要【排在所有图层操作之后】，并且尽量少、尽量晚。
 *
 * 做法：各分支只把任务排进队列（记文件夹名 + 样式描述符），
 *       等所有 op 处理完，再由 AE_flushStyleTasks() 统一应用。
 * ========================================================================== */
var AE_STYLE_TASKS = [];
/* ★ 本次运行里"PS 里眼睛关着、按需求跳过"的效果总数（队列开始时清零） */
var AE_FX_EYE_OFF = 0;

function AE_queueStyleTask(name, effects, label, report, chain, resolved) {
    if (!effects) return;
    /* ★ chain 一定要带上：2026-11-30 的事故就是排队时丢了 containerChain，
       导致「装饰-光点」按名字撞到了同名但没样式的那个层上。 */
    AE_STYLE_TASKS.push({ name: name, effects: effects, label: label, resolved:resolved, chain: chain || null });
    report.push("  （图层样式已排入队列，稍后统一应用：" + label + "）");
}

/* ★★★ 样式菜单命令"就绪自检" ★★★
 * 实测（2026-11-30，两次复现）：刚启动的 AE 里 app.executeCommand(9000~9008)
 * 全部无效 —— 不抛错，但 canSetEnabled 一直是 false，一个样式都加不上；
 * 同一台机器、同一个 AE，某些时刻又完全正常。空工程、10 次重试、重启 AE 都不解决。
 *
 * 所以动真的之前，先在一个临时合成 + 纯色层上试一次：
 *   ✔ 成功 -> 后面几个样式大概率都能成
 *   ✘ 失败 -> 报告里明说"AE 命令未就绪"，别让用户对着 0 个成功猜。
 * -------------------------------------------------------------------------- */
function AE_flushStyleTasks(report) {
    var n = AE_STYLE_TASKS.length;
    report.push("");
    if (n === 0) { report.push("===== 图层样式：没有需要应用的 =====\n"); return 0; }
    report.push("===== 统一应用图层样式（" + n + " 项；放在所有图层操作之后，降低 AE 崩溃风险）=====");
    var ok = 0;
    AE_FX_EYE_OFF = 0;         /* 队列开始，重新计数 */
    for (var i = 0; i < n; i++) {
        var t = AE_STYLE_TASKS[i];
        report.push("【样式 " + (i + 1) + "/" + n + "】" + t.label);
        try {
            if (AE_restoreLayerEffects({ layerEffects: t.effects, folder: { name: t.name },
                                         containerChain: t.chain, resolved:t.resolved }, report)) ok++;
        } catch (e) {
            report.push("  ⚠ 这一项出错：" + String(e));
        }
        report.push("");
    }
    report.push("  图层样式小结：队列 " + n + " 项，成功 " + ok + " 项" +
                 (AE_FX_EYE_OFF > 0 ? ("；PS 里眼睛关着、按需求跳过的效果 " + AE_FX_EYE_OFF + " 个") : ""));
    report.push("");
    return ok;
}

/* ==========================================================================
 * ★★ 把某个合成弄成"活动合成"，并选中目标层 ★★
 * --------------------------------------------------------------------------
 * 为什么必须确认 app.project.activeItem：
 *   AE 的「图层 > 图层样式」菜单命令（app.executeCommand(9002) 等）
 *   只作用于【活动合成(activeItem) 里选中的图层】。
 *
 * 踩过的坑（13:45:57 报告 + 用户目视）：
 *   · AE_restoreLayerEffects 里调了 comp.openInViewer() 并报告"✔ 已 openInViewer"，
 *     但用户看到【目标合成的 timeline 页签根本没打开】；
 *   · 结果 executeCommand(9002) 执行完之后读状态是 canSetEnabled=false（= 没生效），
 *     两个文件夹的图层样式一个都没设上（只有后面的替代方案加了投影）。
 *   · 而 13:23:06 那次真能设置成功，是因为用户当时【手动打开着那个合成】。
 *   => 所以：openInViewer 返回不代表 activeItem 变了，必须【读 activeItem 确认】。
 *
 * 做法：openInViewer -> 反复读 app.project.activeItem 直到它等于目标合成（最多 8 次）
 *       -> 再只选中目标层 -> 把每一步的实际结果写进报告。
 * ========================================================================== */
function AE_makeActive(comp, layer, report) {
    var act = null;
    try { act = app.project.activeItem; } catch (e0) {}
    report.push("      [激活] 当前 activeItem = " + (act ? ("「" + act.name + "」") : "(null)"));

    if (act !== comp) {
        try { comp.openInViewer(); } catch (eV) { report.push("      [激活] openInViewer 抛错：" + eV); }
    }

    var tries = 0;
    while (tries < 8) {
        try { act = app.project.activeItem; } catch (e1) {}
        if (act === comp) break;
        try { comp.openInViewer(); } catch (eV2) {}
        tries++;
    }
    var isTarget = false;
    try { isTarget = (act === comp); } catch (e2) {}
    report.push("      [激活] 重试 " + tries + " 次后 activeItem = " + (act ? ("「" + act.name + "」") : "(null)") +
                (isTarget ? "　✔ 已是目标合成" : "　★★ 仍不是目标合成（图层样式菜单命令会作用不到！）"));

    AE_selectOnly(comp, layer, report);
    var selOK = false;
    try { selOK = (layer.selected === true); } catch (e3) {}
    report.push("      [激活] 目标层「" + (function () { try { return layer.name; } catch (e) { return "?"; } })() +
                "」选中=" + (selOK ? "是" : "★否"));
    return { active: isTarget, selected: selOK };
}

/* ★★ 用 AE 原生效果替代 PS 的图层样式 ★★
 * --------------------------------------------------------------------------
 * 为什么必须走这条路（用户目视确认 + 报告）：
 *   · executeCommand(9000~9008)（图层 > 图层样式 的菜单命令）在这台 AE 上
 *     执行了但【完全不生效】：用户检查发现图层上既没有外发光、也没有"图层样式"这一组。
 *   · canSetEnabled 读出 false 是【正确的】，不是误判。
 *   · 同样的代码在 13:50 那次偶然生效过一次，但无法稳定复现（AE 菜单状态问题）。
 *   => 所以改用【真正的 AE 原生效果】来近似：
 *        PS 外发光 -> AE 原生「投影 Drop Shadow」，【距离 = 0】
 *        （距离 0 时阴影不偏移，从四周均匀扩散 = 外发光）
 *
 * ★ 必须用 matchName "ADBE Drop Shadow"，不能用显示名 "Drop Shadow"：
 *   显示名会和"图层样式里的投影"撞名（那个 canAddProperty 返回 false）。
 */
function AE_nativeGlowFallback(layer, one, report) {
    var can = null;
    try { can = layer.Effects.canAddProperty("ADBE Drop Shadow"); } catch (eC) {}
    report.push("      [替代] canAddProperty(\"ADBE Drop Shadow\") = " + can);

    var ef = null;
    try { ef = layer.Effects.addProperty("ADBE Drop Shadow"); }
    catch (eA) { report.push("      [替代] ✗ 添加失败：" + eA); return false; }
    if (!ef) {
        /* 退一步：试显示名 */
        try { ef = layer.Effects.addProperty("Drop Shadow"); } catch (eA2) {}
        if (!ef) { report.push("      [替代] ✗ 添加返回空"); return false; }
    }
    report.push("      [替代] ✔ 已给「" + (function () { try { return layer.name; } catch (e) { return "?"; } })() +
                "」添加 AE 原生「投影」效果");

    /* 按"外发光"的语义套参数：距离 0 是关键 */
    AE_setFxProp(ef, ["Distance", "距离"], 0, "距离(0=当外发光用)", report);
    AE_setFxProp(ef, ["Softness", "柔和度"], AE_numOf(one.blur, 20), "柔和度(PS blur)", report);
    AE_setFxProp(ef, ["Opacity", "不透明度"], AE_numOf(one.opacity, 75), "不透明度(PS opacity)", report);
    var col = one.color;
    if (col && typeof col === "object") {
        var rgb = [AE_N(col.red, 255) / 255, AE_N(col.grain, 255) / 255, AE_N(col.blue, 255) / 255];
        AE_setFxProp(ef, ["Shadow Color", "阴影颜色"], rgb, "颜色(PS color)", report);
    }
    /* 回读验证 —— 这才是"效果真的加上了"的可靠证据 */
    try {
        var dv = ef.property("Distance").value;
        var sv = ef.property("Softness").value;
        var ov = ef.property("Opacity").value;
        report.push("      [替代] 回读：距离=" + dv + "　柔和度=" + sv + "　不透明度=" + ov +
                    (Math.abs(parseFloat("" + dv)) < 0.01 ? "　✔ 距离确实是 0" : "　★ 距离不是 0"));
    } catch (eR) { report.push("      [替代] 回读失败：" + eR); }
    report.push("      [替代] 说明：这不是 PS 的图层样式，是 AE 原生效果近似（视觉接近外发光）");
    return true;
}

function AE_restoreLayerEffects(op, report) {
    if (!AE_TRY_FX) { report.push("  · 已用开关关闭图层样式还原（AE_TRY_FX=false），跳过"); return false; }
    if (!AE_has(op, "layerEffects") || !op.layerEffects) { report.push("  · 没有图层样式记录，跳过"); return false; }
    var nm = AE_S((op.target && op.target.name) ? op.target.name : ((op.folder && op.folder.name) ? op.folder.name : ""), "");
    if (!nm) { report.push("  · 样式记录里没有目标名字，跳过"); return false; }

    /* ★ 先按 JSON 里记的 containerChain 精确找（避免同名文件夹串台），
       失败再退回"全工程按名字搜索"。 */
    var chain = AE_has(op, "containerChain") ? op.containerChain : null;
    var hit = op.resolved || null;
    if (hit) hit.how = "已定位的文件夹层";
    if (!hit && chain && chain.length > 0) {
        report.push("    正在按 containerChain 精确定位（" + chain.join(" → ") + " → " + nm + "）…");
        hit = AE_findFxTargetByChain(chain, nm);
        if (hit) report.push("      ✔ 精确命中");
        else report.push("      · 链上没有完全对上的，退回全工程搜索");
    }
    if (!hit) {
        report.push("    正在查找代表文件夹「" + nm + "」的图层（主合成往下搜索，有访问上限）…");
        hit = AE_findFxTarget(nm);
        report.push("    查找结束。");
    }
    if (!hit) { report.push("  ★ 找不到代表文件夹「" + nm + "」的图层，无法还原样式"); return false; }
    report.push("    样式目标：合成「" + hit.comp.name + "」里的图层「" + hit.layer.name + "」（" + hit.how + "）");

    if (op.layerEffects.masterFXSwitch === false) {
        var styles=hit.layer.property("ADBE Layer Styles");
        for(var rawKey in op.layerEffects){
            var match=AE_lsLookup(AE_normFxKey(rawKey));
            if(!match)continue;
            var group=styles.property(match.prefix+"/enabled");
            if(group && group.enabled && group.canSetEnabled)group.enabled=false;
        }
        report.push("  PS 图层样式总开关已关闭："+nm);
        return true;
    }
    if (AE_skipFinishedStep(hit.layer,"图层样式")) return true;
    var existing = AE_listEffects(hit.layer);
    report.push("    该图层已有 " + existing.length + " 个效果" + (existing.length ? ("：" + existing.join(" | ")) : ""));

    /* ★★ 硬性前提：先把合成打开成【活动合成】并选中目标层 ★★
       踩过的坑（13:38:26 报告）：全新启动的 AE 里没有合成在查看器中打开时，
       app.findMenuCommandId() 对【所有】图层样式名字都返回"找不到"
       （连之前明明能拿到的 "Outer Glow"=9002 都找不到）。
       原因：AE 的"图层 > 图层样式"这些菜单命令只对【活动合成里选中的图层】可用，
             没有活动合成时它们是禁用状态，findMenuCommandId 就查不到。
       所以：先 openInViewer()，再只选中目标层，然后才做菜单名探测与执行。 */
    report.push("    正在把合成「" + hit.comp.name + "」弄成活动合成并选中目标层…");
    var act2 = AE_makeActive(hit.comp, hit.layer, report);
    if (!act2.active) {
        report.push("    ★★ 目标合成没能成为活动合成 —— 图层样式菜单命令会作用不到，");
        report.push("       请检查 AE 里是否把查看器【锁定】到别的合成了（查看器下方的锁图标），");
        report.push("       或者先手动点开一次「" + hit.comp.name + "」的 timeline 页签再跑。");
    }



    var fx = op.layerEffects;
    var keys = [];
    for (var kk in fx) { if (fx.hasOwnProperty(kk)) keys.push(kk); }
    /* ★ 把每个样式键的"眼睛"状态记下来（用户要求：把 PS 里的显示状态记录下来）。
       开 = PS 里勾上了，会在 AE 里还原；关 = PS 里眼睛是关的，跳过；
       无 = 样式里根本没有这个效果（PS 也会写一整块默认值，别被键名骗了）。 */
    var eyeLine = [];
    for (var e1 = 0; e1 < keys.length; e1++) {
        var eo = AE_fxEyeOf(fx[keys[e1]]);
        eyeLine.push(keys[e1] + "=" + (eo.on ? "开" : ((eo.present === false) ? "无" : (eo.sawEnabled ? "关" : "?"))));
    }
    report.push("    JSON 里的样式键（眼睛状态）：" + eyeLine.join("　"));
    report.push("      （开 = PS 里勾上了，会还原；关 = PS 里眼睛是关的，跳过；无 = 样式里没这个效果）");

    var okCnt = 0, required = 0, tried = 0, unmatched = [];
    for (var i = 0; i < keys.length; i++) {
        var raw = keys[i];
        var norm = AE_normFxKey(raw);
        var m = AE_lsLookup(norm);
        if (!m) { unmatched.push(raw); continue; }
        tried++;

        var one = AE_pickFxInstance(fx[raw]);
        if (!one || typeof one !== "object") { report.push("    · " + m.cn + "（" + raw + "）：没有可用实例，跳过"); continue; }

        /* ★★ 只还原 PS 里【眼睛是开的】效果 ★★
           用户明确要求：有的 PS 效果眼睛是关掉的，08 不用添加这个图层样式。
           判断依据是描述符里的 enabled（= 图层样式对话框里的勾选框）；
           present === false 表示"样式里根本没这个效果"，同样跳过。
           ★ 读不到 enabled 字段时【不跳过】（sawEnabled=false）—— 宁可多还原，
             也不能因为字段缺失就把用户的样式悄悄丢掉。 */
        var eye = AE_fxEyeOf(fx[raw]);
        if (eye.sawEnabled && !eye.on) {
            report.push("    · " + m.cn + "（" + raw + "）：★ PS 里眼睛是关的（没勾上），跳过 —— 不在 AE 里加这个样式");
            AE_FX_EYE_OFF++;
            continue;
        }
        if (eye.present === false && !eye.on) {
            report.push("    · " + m.cn + "（" + raw + "）：样式里没有这个效果（present=false），跳过");
            AE_FX_EYE_OFF++;
            continue;
        }

        report.push("    ── " + m.cn + "（" + raw + "）");
        required++;
        var applied = false;
        if (AE_TRY_LAYER_STYLES) {
            applied = AE_applyLayerStyle(hit.comp, hit.layer, m, report);
        } else {
            report.push("      （已跳过【用菜单命令加图层样式】这条路：AE_TRY_LAYER_STYLES=false，");
            report.push("        实测这台 AE 的图层样式菜单命令执行了但不生效）");
        }
        if (!applied && AE_ALLOW_SHADOW_FALLBACK) {
            if (m.ps === "outerGlow") {
                report.push("      ↪ 改用替代方案：AE 原生「投影」+ 距离 0 近似外发光");
                try {
                    if (AE_nativeGlowFallback(hit.layer, one, report)) {
                        report.push("    ✔ " + m.cn + " 已用【替代方案】完成（原生投影，视觉接近）");
                        okCnt++;
                        report.push("");
                        continue;
                    }
                } catch (eFb) { report.push("      [替代] 出错：" + eFb); }
                report.push("    ✗ " + m.cn + "：替代方案也没成功");
            } else {
                report.push("    · " + m.cn + "：暂时没有对应的原生效果替代（目前只实现了外发光）");
            }
            report.push("");
            continue;
        }
        if (!applied) {
            report.push("    ✗ " + m.cn + "：菜单命令方式没成功（找不到该图层样式的菜单命令）");
            /* ★ 替代方案默认【不做】—— 见文件顶部 AE_ALLOW_SHADOW_FALLBACK 的说明。
               踩过的坑：拿 canSetEnabled 误判成"没生效"，于是又叠了一层投影，
               结果 AE 里看到的是错的那个效果，而真正的图层样式其实应该已经加上了。 */
            if (!AE_ALLOW_SHADOW_FALLBACK) {
                report.push("    · 已跳过替代方案（AE_ALLOW_SHADOW_FALLBACK=false，避免叠加错误效果）");
                report.push("      真正的图层样式命令已经执行过，成败请看上面『参数回读』那几行。");
                continue;
            }
            if (m.ps === "outerGlow") {
                report.push("    ↪ 改用替代方案：AE 原生「投影」+ 距离 0 模拟外发光");
                try {
                    if (AE_glowViaShadowFallback(hit.layer, one, report)) {
                        report.push("    ✔ " + m.cn + " 已用替代方案完成（视觉接近，不是真正的图层样式版）");
                        okCnt++;
                    } else {
                        report.push("    ✗ 替代方案也没成功");
                    }
                } catch (eFb) { report.push("    ✗ 替代方案出错：" + eFb); }
            }
            continue;
        }
        report.push("    ✔ " + m.cn + " 的图层样式已应用");
        /* ★ 顺序很关键：先设参数，再打印属性树。
           因为打印属性树有可能让 AE 崩（碰未启用的样式组），
           先设参数能保证即使打印崩了，参数也已经生效。 */
        /* ★★ 套参数之前先确认样式真的应用上了 ★★
           踩过的坑（13:58:39 报告）：样式没应用上（canSetEnabled=false）时还去 setValue，
           报告正好断在"正在套参数"这一行 —— 对未启用的图层样式设参数会让 AE 崩。 */
        /* ★ 不再用 canSetEnabled 拦着 —— 直接套参数。
           理由：13:50 那次【成功】就是"命令执行完直接套参数 + 回读"验证的；
           而 canSetEnabled 在某些 AE 状态下会误判，导致明明能设的参数被跳过。
           真正的验证在下面：回读参数值，对得上就说明样式确实应用了。 */
        report.push("      正在套参数（先拿到 " + m.prefix + " 样式组，再在组里找参数）…");
        try { AE_setLsParams(hit.layer, m.prefix, one, report); } catch (eP) { report.push("        ⚠ 套参数出错：" + eP); }
        if (AE_DUMP_LS_TREE) {
            report.push("      正在读 " + m.prefix + " 组的属性树（只展开这一组）…");
            try { AE_dumpLsTree(hit.layer, report, m.prefix); } catch (eT) { report.push("      （属性树打印失败：" + eT + "）"); }
        } else {
            report.push("      （属性树 dump 已关闭：它有崩溃风险，且真实属性名已经拿到）");
        }
        okCnt++;
    }
    if (unmatched.length > 0) report.push("    （这些键没有对应效果，已忽略：" + unmatched.join(", ") + "）");
    report.push("  " + (okCnt > 0 ? "✔" : "⚠") + " 文件夹「" + nm + "」样式：试了 " + tried + " 个样式，应用了 " + okCnt + " 个");
    if (okCnt === required && required > 0) AE_finishStep(hit.layer,"图层样式");
    return okCnt === required;
}





/* ===================== 主流程：应用 JSON ===================== */
/* ===================== 主流程：应用 JSON ===================== */
/* Read the RGB/8 layer records only. Channel data is never decoded. */
function AE_readAdjustmentTree(file) {
    file.encoding = "BINARY";
    if (!file.open("r")) throw Error(file.error);
    var pos = 0, start = -1, buf = "", limit = file.length;
    function take(n) {
        if (pos + n > limit || n < 0) throw Error("图层记录越界");
        if (pos < start || pos + n > start + buf.length) {
            if (!file.seek(pos)) throw Error("无法定位图层记录");
            start = pos;
            buf = file.read(Math.min(Math.max(16384, n), limit-pos));
        }
        var value = buf.substr(pos-start, n);
        if (value.length !== n) throw Error("图层记录不完整");
        pos += n;
        return value;
    }
    function num(n) {
        var v = 0, s = take(n);
        for (var i = 0; i < n; i++) v = v*256 + s.charCodeAt(i);
        return v;
    }
    function skip(n) { if (n<0 || pos+n>limit) throw Error("无效区块"); pos += n; }
    function unicode() {
        var count=num(4), s="";
        if(count>32768) throw Error("无效名称长度");
        for(var i=0;i<count;i++) s+=String.fromCharCode(num(2));
        return s.replace(/\x00+$/g,"");
    }
    function gradient(end) {
        var version=num(2), reverse=num(1); skip(1);
        if(version!==1 && version!==3) return null;
        var method=version===3?take(4):"Clsc";
        unicode();
        var count=num(2), stops=[];
        if(count<2 || count>256 || pos+count*20>end) return null;
        for(var i=0;i<count;i++){
            var at=num(4)/4096, mid=num(4), mode=num(2);
            var rgb=[num(2)/65535,num(2)/65535,num(2)/65535,1];skip(4);
            if(mid!==50 || mode!==0 || at<0 || at>1) return null;
            stops.push({at:reverse?1-at:at,color:rgb});
        }
        if(reverse) stops.reverse();
        var alpha=num(2);
        if(pos+alpha*10+8>end) return null;
        for(i=0;i<alpha;i++){skip(8);if(num(2)!==255)return null;}
        skip(6);
        if(num(2)!==0)return null;
        stops.method=method;
        return stops;
    }
    try {
        if(take(4)!=="8BPS")return null;
        var version=num(2),wide=version===2?8:4;
        if(version!==1 && version!==2)return null;
        skip(16); if(num(2)!==8 || num(2)!==3)return null;
        skip(num(4));skip(num(4));
        var outer=num(wide), sectionEnd=pos+outer;
        if(!outer || sectionEnd>limit)return null;
        var length=num(wide),end=pos+length;
        if(!length || end>sectionEnd)return null;
        limit=end;
        var count=num(2);if(count>32767)count=65536-count;
        var records=[];
        for(var k=0;k<count;k++){
            skip(16);skip(num(2)*(2+wide));skip(4);var blend=take(4),opacity=num(1);
            var clipped=num(1)!==0, visible=(num(1)&2)===0;skip(1);
            var extra=num(4),last=pos+extra,maskSize=num(4),maskEnd=pos+maskSize,plainMask=!maskSize;
            if(maskSize>=18){
                var mt=num(4),ml=num(4),mb=num(4),mr=num(4),defaultAlpha=num(1),flags=num(1);
                plainMask=(flags&2)!==0 || ((mt===mb || ml===mr) && defaultAlpha===255);
            }
            pos=maskEnd;skip(num(4));
            var n=num(1),name=take(n);skip((4-(n+1)%4)%4);
            var rec={name:name,visible:visible,clipped:clipped,section:0,blend:blend,opacity:opacity,groupClips:true,plainMask:plainMask};
            while(pos+12<=last){
                var sig=take(4),key=take(4);
                if(sig!=="8BIM" && sig!=="8B64")break;
                var longKey=/^(LMsk|Lr16|Lr32|Layr|Mt16|Mt32|Mtrn|Alph|FMsk|lnk2|FEid|FXid|PxSD)$/;
                var size=num(version===2 && longKey.test(key)?8:4),next=pos+size;
                if(next>last)throw Error("无效图层属性 "+key);
                if ((key==="artb" || key==="artd" || key==="abdd") && size<=1048576) {
                    // Descriptor key length, key, integer type, and white-background enum value.
                    var descriptor=take(size);
                    var board=AE_decodeBoardColor(descriptor);
                    if(board)rec.boardColor=board;
                }
                if(key==="luni")rec.name=unicode();
                if(key==="lyid" && size===4)rec.psId=num(4);
                if(key==="lsct" || key==="lsdk"){rec.section=num(4);if(size>=12 && take(4)==="8BIM")rec.blend=take(4);}
                if(key==="clbl" && size)rec.groupClips=num(1)!==0;
                if(key==="vmsk" || key==="vsms")rec.plainMask=false;
                if(key==="grdm")rec.stops=gradient(next);
                pos=next;
            }
            pos=last;records.push(rec);
        }
        var root={children:[]}, stack=[root];
        for(k=records.length-1;k>=0;k--){
            var r=records[k];
            if(r.section===3){if(stack.length<=1)throw Error("无效组结构");stack.pop();continue;}
            stack[stack.length-1].children.push(r);
            if(r.section===1||r.section===2){r.children=[];stack.push(r);}
        }
        if(stack.length!==1)throw Error("不完整组结构");
        return root;
    } finally {file.close();}
}
function AE_restoreHueAdjustments(root, entries, report) {
    var complete = true;
    for (var i=0;i<entries.length;i++) {
        var entry=entries[i], path=entry.path, comp=root, layer=null;
        if (!path || !path.length || entry.type!=="hueSaturation") continue;
        for (var n=0;n<path.length;n++) {
            layer=null;
            if (!(comp instanceof CompItem)) break;
            for (var j=1;j<=comp.numLayers;j++) {
                var candidate=comp.layer(j);
                if (candidate.name!==path[n]) continue;
                if (layer) {layer=null;break;}
                layer=candidate;
            }
            if (!layer) break;
            if (n+1<path.length) comp=layer.source;
        }
        if (!layer || !layer.adjustmentLayer) {
            report.push("  调整层未匹配："+path.join(" / "));
            continue;
        }
        if (AE_skipFinishedStep(layer,"色相饱和度")) continue;
        var settings=entry.settings, list=settings.adjustment;
        if (!list || list.length!==1 || list[0].channel || list[0].localRange) {
            report.push("  保留导入效果：分色通道尚未还原 "+path.join(" / "));
            continue;
        }
        var a=list[0], colorize=settings.colorize===true;
        if(typeof a.hue!=="number"||typeof a.saturation!=="number"||typeof a.lightness!=="number")continue;
        var fx=layer.property("ADBE Effect Parade"), effect=fx.property("ADBE HUE SATURATION");
        var added=false,props=[],old=[];
        try {
            if(!effect){effect=fx.addProperty("ADBE HUE SATURATION");added=true;}
            var keys=colorize?["0007","0008","0009","0010"]:["0007","0004","0005","0006"];
            var values=[colorize?1:0,a.hue,a.saturation,a.lightness];
            for(var k=0;k<keys.length;k++){
                var prop=effect.property("ADBE HUE SATURATION-"+keys[k]);
                if(!prop||prop.numKeys||prop.expressionEnabled)throw Error("目标参数不可覆盖");
                props.push(prop);old.push(prop.value);
            }
            for(k=0;k<props.length;k++){
                props[k].setValue(values[k]);
                if(Math.abs(props[k].value-values[k])>0.001)throw Error("参数回读不一致");
            }
            AE_finishStep(layer,"色相饱和度");
            report.push("  ✔ 色相/饱和度 "+path.join(" / ")+" = "+values.slice(1).join(", "));
        }catch(err){
            if(added)effect.remove();
            else for(var z=props.length-1;z>=0;z--){try{if(props[z].value!==old[z])props[z].setValue(old[z]);}catch(ignore){}}
            complete=false;report.push("  ⚠ 色相/饱和度 "+path.join(" / ")+"："+err);
        }
    }
    return complete;
}

function AE_clipComposite(comp,base) {
    if(!base)return null;
    for(var i=1;i<=comp.numLayers;i++){
        var w=comp.layer(i);
        if(w.comment==="AE08:clip-composite:"+base.id && w.source instanceof CompItem)return w;
    }
    return null;
}
function AE_isolateGradientClips(comp,base,report) {
    if(AE_clipComposite(comp,base) || !(base.source instanceof CompItem) || base.parent || base.threeDLayer ||
       !base.enabled || !base.hasTrackMatte || base.trackMatteType!==TrackMatteType.LUMA ||
       base.blendingMode!==BlendingMode.NORMAL || base.transform.opacity.value!==100)return;
    var clips=[],hasGradient=false,i;
    for(i=base.index-1;i>=1;i--){
        var l=comp.layer(i);
        if(!l.hasTrackMatte || l.trackMatteLayer.id!==base.id)break;
        if(l.parent || l.threeDLayer)return;
        clips.push(l);
        if(l.adjustmentLayer && AE_hasStep(l,"渐变映射"))hasGradient=true;
    }
    if(!hasGradient)return;
    for(i=1;i<=comp.numLayers;i++){
        var other=comp.layer(i);
        for(var j=0;j<clips.length;j++){
            if(other.parent && other.parent.id===clips[j].id)return;
            if(other.hasTrackMatte && other.trackMatteLayer.id===clips[j].id)return;
        }
    }
    var inner=base.duplicate();inner.name=base.name;inner.removeTrackMatte();inner.enabled=true;
    var shift=inner.property("ADBE Effect Parade").addProperty("ADBE Shift Channels");
    shift.property(1).setValue(9); // Full On: apply the original alpha once on the wrapper.
    var indices=[inner.index];
    for(i=0;i<clips.length;i++){clips[i].removeTrackMatte();indices.push(clips[i].index);}
    indices.sort(function(a,b){return a-b;});
    var nested=comp.layers.precompose(indices,base.name+" 颜色剪贴",true);
    var wrap=comp.layer(indices[0]);wrap.comment="AE08:clip-composite:"+base.id;
    wrap.setTrackMatte(base,TrackMatteType.ALPHA);base.enabled=false;
    report.push("  ✔ 剪贴调整在组内计算，合并后应用基底遮罩："+nested.name);
}
function AE_gradientLuminance(fx) {
    var levels=fx.property("ADBE Easy Levels2");
    if(!levels || fx.property("AE08 渐变输入亮度"))return;
    var at=levels.propertyIndex, mono=fx.addProperty("ADBE Tint");
    mono.name="AE08 渐变输入亮度";mono.moveTo(at);
}
var AE_gradientPreset = File(File($.fileName).parent.fsName+"/AE08GradientCurves.ffx");
function AE_curveWord(n) { return String.fromCharCode((n>>8)&255,n&255); }
function AE_gradientRGB(stops,t) {
    var k=1;
    while(k<stops.length && t>stops[k].at)k++;
    if(k===stops.length)return stops[k-1].color;
    var a=stops[k-1],b=stops[k],u=Math.max(0,Math.min(1,(t-a.at)/(b.at-a.at || 1))),rgb=[];
    for(var c=0;c<3;c++)rgb[c]=a.color[c]+u*(b.color[c]-a.color[c]);
    return rgb;
}
// Select the 16 editable knots supported by AE Curves against the full 256-level response.
function AE_gradientKnots(values) {
    var points=[0,255];
    while(points.length<16){
        var worst=0,next=-1;
        for(var c=0;c<3;c++){
            var z=[0],u=[0],j;
            for(j=1;j<points.length-1;j++){
                var a=points[j-1],b=points[j],d=points[j+1],h=d-a,w=(b-a)/h,q=w*z[j-1]+2;
                z[j]=(w-1)/q;
                u[j]=(6*((values[d][c]-values[b][c])/(d-b)-(values[b][c]-values[a][c])/(b-a))/h-w*u[j-1])/q;
            }
            z[points.length-1]=0;
            for(j=points.length-2;j>=0;j--)z[j]=z[j]*z[j+1]+u[j];
            for(j=1;j<points.length;j++){
                var lo=points[j-1],hi=points[j],span=hi-lo;
                for(var x=lo+1;x<hi;x++){
                    var t=(x-lo)/span,v=1-t;
                    var estimate=v*values[lo][c]+t*values[hi][c]+((v*v*v-v)*z[j-1]+(t*t*t-t)*z[j])*span*span/6;
                    var err=Math.abs(Math.max(0,Math.min(255,estimate))-values[x][c]);
                    if(err>worst){worst=err;next=x;}
                }
            }
        }
        if(next<0 || worst<0.5)break;
        points.push(next);points.sort(function(a,b){return a-b;});
    }
    return points;
}
function AE_gradientCurveFile(stops, sample) {
    var src=AE_gradientPreset;src.encoding="BINARY";
    if(!src.open("r"))throw Error("无法读取渐变曲线预设");
    var blob;try{blob=src.read();}finally{src.close();}
    var at=blob.indexOf("aRbsaRbp")+12;
    if(at<12 || blob.length<at+1644)throw Error("渐变曲线预设格式错误");
    var tables="",controls="",values=[],i,c;
    var measured=typeof sample==="string" && /^[0-9a-fA-F]{1536}$/.test(sample);
    for(i=0;i<256;i++){
        var row=[],rgb=measured?null:AE_gradientRGB(stops,i/255);
        for(c=0;c<3;c++)row.push(measured?parseInt(sample.substr(6*i+2*c,2),16):Math.round(255*rgb[c]));
        values.push(row);
    }
    var points=AE_gradientKnots(values);
    for(c=0;c<5;c++){
        var identity=c===0||c===4, xy="",ps=identity?[0,255]:points;
        for(i=0;i<256;i++)tables+=String.fromCharCode(identity?i:values[i][c-1]);
        for(i=0;i<16;i++){
            var x=i<ps.length?ps[i]:0;
            xy+=AE_curveWord(x)+AE_curveWord(identity?x:values[x][c-1]);
        }
        controls+=xy+AE_curveWord(0)+AE_curveWord(ps.length)+AE_curveWord(65535)+AE_curveWord(65535);
    }
    var data=blob.substr(0,at+4)+tables+controls+blob.substr(at+1644);
    var hash=0;
    for(i=0;i<data.length;i++)hash=((hash<<5)-hash+data.charCodeAt(i))|0;
    var dir=Folder(Folder.temp.fsName+"/AE08-gradient-presets");
    if(!dir.exists && !dir.create())throw Error("无法创建渐变预设缓存目录");
    var name="gradient-"+(hash>>>0).toString(16)+".ffx", cached=File(dir.fsName+"/"+name);
    if(cached.exists){
        cached.encoding="BINARY";
        if(!cached.open("r"))throw Error("无法读取缓存曲线");
        try{if(cached.read()===data)return cached;}finally{cached.close();}
        name=""; // A hash collision must not replace a preset used by another layer.
    }
    var temp=File(dir.fsName+"/write-"+new Date().getTime()+"-"+Math.floor(Math.random()*1e8)+".ffx");
    temp.encoding="BINARY";if(!temp.open("w"))throw Error("无法创建曲线预设");
    try{if(!temp.write(data))throw Error("无法写入曲线预设");}finally{temp.close();}
    if(name && !cached.exists && temp.rename(name))return File(dir.fsName+"/"+name);
    return temp;
}
function AE_setMultiGradient(layer,rec,report) {
    var key="多色标渐变映射", tag="AE08 渐变 RGB 曲线", mono="AE08 渐变输入亮度";
    if(AE_skipFinishedStep(layer,key))return;
    var c=layer.containingComp, fx=layer.property("ADBE Effect Parade");
    var managed=AE_hasStep(layer,key) && layer.source && layer.source.mainSource instanceof SolidSource;
    var oldName=layer.name, nativeLayer=layer, file=null, source=null, committed=false;
    if(!managed){
        // Replacing an animated or masked PSD carrier would discard authored work.
        if(!rec.plainMask || layer.mask.numProperties || layer.parent || layer.threeDLayer ||
           layer.timeRemapEnabled || AE_hasAnimatedTransform(layer) ||
           fx.numProperties || layer.locked){
            report.push("  ⚠ 保留含蒙版、动画或现有效果的调整层，请手动复核："+c.name+" / "+oldName);
            return false;
        }
    }
    try{
        if(!managed){
            nativeLayer=c.layers.addSolid([1,1,1],oldName,c.width,c.height,c.pixelAspect,c.duration);
            source=nativeLayer.source;
            nativeLayer.comment=layer.comment;
            nativeLayer.moveBefore(layer);
            nativeLayer.startTime=layer.startTime;nativeLayer.inPoint=layer.inPoint;nativeLayer.outPoint=layer.outPoint;
            nativeLayer.adjustmentLayer=true;nativeLayer.blendingMode=layer.blendingMode;
            nativeLayer.transform.opacity.setValue(layer.transform.opacity.value);
            if(layer.hasTrackMatte){
                var matte=layer.trackMatteLayer,visible=matte.enabled;
                nativeLayer.setTrackMatte(matte,layer.trackMatteType);matte.enabled=visible;
            }
        }
        var active=AE_makeActive(c,nativeLayer,report);
        if(!active.active||!active.selected||c.selectedLayers.length!==1)throw Error("无法选中渐变调整层");
        fx=nativeLayer.property("ADBE Effect Parade");
        var before=fx.numProperties;
        file=AE_gradientCurveFile(rec.stops,rec.response);
        nativeLayer.applyPreset(file);
        if(fx.numProperties!==before+1 || fx.property(before+1).matchName!=="ADBE CurvesCustom")throw Error("曲线添加失败");
        var oldCurve=fx.property(tag),oldIndex=oldCurve?oldCurve.propertyIndex:0;
        if(!fx.property(mono)){
            fx.addProperty("ADBE Tint").moveTo(1);
            fx.property(1).name=mono;
            if(oldIndex)oldIndex++;
        }
        if(oldIndex)fx.property(oldIndex).remove();
        fx.property(fx.numProperties).name=tag;
        // The native adjustment samples the stack within the imported clipping comp.
        AE_finishStep(nativeLayer,key);
        if(!managed){
            nativeLayer.enabled=layer.enabled;
            layer.name="__AE_原始调整 "+oldName;layer.enabled=false;
            nativeLayer.name=oldName;
        }
        committed=true;
        report.push("  ✔ "+c.name+" / "+oldName+"："+rec.stops.length+" 个色标，AE 原生调整层");
        return true;
    }finally{
        // The host can resolve the preset after applyPreset returns.
        if(!committed && !managed && nativeLayer!==layer){nativeLayer.remove();if(source && !source.usedIn.length)source.remove();}
    }
}
function AE_hasAnimatedTransform(layer){
    var transform=layer.property("ADBE Transform Group");
    for(var i=1;i<=transform.numProperties;i++){var p=transform.property(i);if(p.numKeys || p.expressionEnabled)return true;}
    return false;
}
// AE wraps Photoshop clipping stacks in an extra comp named after the base layer.
function AE_restoreMultiGradients(node,comp,report,seen,samples) {
    var records=node.children,complete=true;
    for(var i=0;i<records.length;i++){
        var r=records[i];if(/^__AE_|^__对比/.test(r.name))continue;
        var layer=AE_findLayerInComp(comp,r.name);
        if(r.children && layer && layer.source instanceof CompItem){if(!AE_restoreMultiGradients(r,layer.source,report,seen,samples))complete=false;continue;}
        if(!r.stops)continue;
        if(layer && AE_skipFinishedStep(layer,"渐变映射"))continue;
        var owner=comp,baseIndex=i+1;
        while(baseIndex<records.length && records[baseIndex].clipped)baseIndex++;
        if(r.clipped && !layer && baseIndex<records.length){
            var base=AE_findLayerInComp(comp,records[baseIndex].name);
            var wrap=AE_clipComposite(comp,base);
            if(wrap)owner=wrap.source;
            else if(base && base.source instanceof CompItem)owner=base.source;
        }
        var ordinal=0;
        for(var prev=i-1;prev>=0;prev--){
            if(owner!==comp && !records[prev].clipped)break;
            if(records[prev].name===r.name && records[prev].stops)ordinal++;
        }
        var matches=[];
        for(var n=1;n<=owner.numLayers;n++)if(owner.layer(n).name===r.name && owner.layer(n).adjustmentLayer)matches.push(owner.layer(n));
        layer=matches[ordinal];
        if(!layer){complete=false;report.push("  ⚠ 未定位渐变调整层："+comp.name+" / "+r.name);continue;}
        if(AE_skipFinishedStep(layer,"渐变映射"))continue;
        if(samples && r.psId)r.response=samples[String(r.psId)];
        if(!seen[layer.id]){if(AE_setMultiGradient(layer,r,report)===false)complete=false;seen[layer.id]=true;}
    }
    return complete;
}
function AE_restoreAdjustmentRendering(data,report) {
    if(!data.doc || !data.doc.name || !data.doc.path)return;
    var file=File(data.doc.path+"/"+data.doc.name);
    if(!file.exists){report.push("调整层复核跳过：源文件无法读取。");return;}
    var root=AE_findRootComp(),tree=AE_readAdjustmentTree(file);
    if(!root || !tree)return;
    if (!data.artboardColorVersion) AE_applyBoardBackgrounds(root,AE_boardsFromTree(tree),report);
    function visit(node,comp){
        var names={}, refs={}, i;
        for(i=1;i<=comp.numLayers;i++){var l=comp.layer(i),key="$"+l.name;refs[key]=refs[key]?null:l;names[key]=(names[key]||0)+1;}
        for(i=0;i<node.children.length;i++){
            var r=node.children[i],k="$"+r.name,layer=refs[k];
            if(!layer && r.clipped){
                for(var n=i+1;n<node.children.length;n++)if(!node.children[n].clipped){
                    var wrapper=AE_clipComposite(comp,refs["$"+node.children[n].name]);
                    if(wrapper){layer=AE_findLayerInComp(wrapper.source,r.name);if(layer)names[k]=1;}
                    break;
                }
            }
            if(!r.visible || !layer || names[k]!==1 || !layer.enabled || /^__AE_|^__对比/.test(r.name))continue;
            if(r.children && layer.source instanceof CompItem){
                // A visible clipping chain over an invisible base contributes no pixels.
                var hiddenBase=false,active=false,hasClips=false;
                for(var j=r.children.length-1;j>=0;j--){var child=r.children[j];
                    if(!child.clipped)hiddenBase=!child.visible;
                    if(child.visible){if(child.clipped&&hiddenBase)hasClips=true;else active=true;}
                }
                if(hasClips&&!active){if(AE_skipFinishedStep(layer,"隐藏剪贴组"))continue;layer.enabled=false;AE_finishStep(layer,"隐藏剪贴组");report.push("  ✔ 隐藏基底的剪贴组："+comp.name+" / "+r.name);continue;}
                visit(r,layer.source);
            } else if(r.stops && r.stops.length<=3 && layer.adjustmentLayer){
                var fx=layer.property("ADBE Effect Parade");
                var ownedGradient=AE_skipFinishedStep(layer,"渐变映射");
                if(ownedGradient && fx) AE_gradientLuminance(fx);
                if(AE_skipFinishedStep(layer,"渐变映射") || !fx || (fx.numProperties && !ownedGradient))continue;
                var stops=r.stops,a=stops[0],b=stops[stops.length-1],span=b.at-a.at;
                if(span<=0)continue;
                var gamma=1;
                if(stops.length===3)gamma=Math.log((stops[1].at-a.at)/span)/Math.log(0.5);
                if(!(gamma>=0.1 && gamma<=10))continue;
                var added=0;
                try{
                    if(a.at!==0||b.at!==1||gamma!==1){
                        var levels=ownedGradient && fx.property("ADBE Easy Levels2");
                        if(!levels){levels=fx.addProperty("ADBE Easy Levels2");added++;}
                        levels.property(3).setValue(a.at);levels.property(4).setValue(b.at);levels.property(5).setValue(gamma);
                    }
                    var tintType=stops.length===2?"ADBE Tint":"ADBE Tritone";
                    var tint=null;
                    if(ownedGradient)for(var ti=1;ti<=fx.numProperties;ti++){var candidate=fx.property(ti);if(candidate.matchName===tintType && candidate.name!=="AE08 渐变输入亮度"){tint=candidate;break;}}
                    if(!tint){tint=fx.addProperty(tintType);added++;}
                    if(stops.length===2){tint.property(1).setValue(a.color);tint.property(2).setValue(b.color);}
                    else{tint.property(1).setValue(b.color);tint.property(2).setValue(stops[1].color);tint.property(3).setValue(a.color);}
                    AE_gradientLuminance(fx);
                    AE_finishStep(layer,"渐变映射");
                    report.push("  ✔ AE 原生渐变映射近似："+comp.name+" / "+r.name);
                }catch(err){while(added-->0)fx.property(fx.numProperties).remove();throw err;}
            }
        }
        for(i=0;i<node.children.length;i++){
            var baseRec=node.children[i],target=refs["$"+baseRec.name];
            if(target && baseRec.children && baseRec.visible && baseRec.groupClips &&
               baseRec.opacity===255 && (baseRec.blend==="pass" || baseRec.blend==="norm"))
                AE_isolateGradientClips(comp,target,report);
        }
    }
    visit(tree,root);
    if(!AE_restoreMultiGradients(tree,root,report,{},data.gradientSamples))throw Error("部分多色标渐变尚未还原，详见报告");
}

// Photoshop artboard descriptor, big-endian integer and IEEE 754 RGB components.
function AE_decodeBoardColor(bytes) {
    var key="\x00\x00\x00\x16artboardBackgroundTypelong", at=bytes.indexOf(key);
    if(at<0)return null;
    var kind=bytes.substr(at+key.length,4);
    if(kind==="\x00\x00\x00\x01")return {background:"white"};
    if(kind==="\x00\x00\x00\x02")return {background:"black"};
    if(kind==="\x00\x00\x00\x03")return {background:"transparent"};
    if(kind!=="\x00\x00\x00\x04")return null;
    var color=bytes.indexOf("Clr Objc"), pos=bytes.indexOf("RGBC",color);
    if(color<0 || pos<0)return null;
    var keys=["Rd  ","Grn ","Bl  "], rgb=[];
    for(var i=0;i<3;i++){
        var tag="\x00\x00\x00\x00"+keys[i]+"doub", start=bytes.indexOf(tag,pos);
        if(start<0)return null;
        start+=tag.length;
        if(start+8>bytes.length)return null;
        var hi=bytes.charCodeAt(start),lo=bytes.charCodeAt(start+1);
        var exponent=(hi&127)*16+(lo>>4),mantissa=lo&15;
        for(var j=2;j<8;j++)mantissa=mantissa*256+bytes.charCodeAt(start+j);
        var value=exponent===0?0:(1+mantissa/4503599627370496)*Math.pow(2,exponent-1023);
        if(hi>=128 || !(value>=0 && value<=255.001))return null;
        rgb.push(Math.min(255,value));
    }
    return {background:"custom",rgb:rgb};
}
function AE_boardsFromTree(tree) {
    var boards=[];
    for(var i=0;tree && i<tree.children.length;i++){
        var node=tree.children[i];
        if(node.children && node.boardColor)
            boards.push({name:node.name,background:node.boardColor.background,rgb:node.boardColor.rgb});
    }
    return boards;
}
function AE_applyBoardBackgrounds(root, boards, report) {
    if(!root || !boards)return;
    for(var i=0;i<boards.length;i++){
        var entry=boards[i],kind=entry.background,rgb=entry.rgb,j;
        if(kind==="white")rgb=[255,255,255];
        else if(kind==="black")rgb=[0,0,0];
        else if(kind!=="custom" && kind!=="transparent")continue;
        var matches=[];
        for(j=1;j<=root.numLayers;j++){
            var layer=root.layer(j);
            if(layer.name===entry.name && layer.source instanceof CompItem)matches.push(layer.source);
        }
        if(matches.length!==1){report.push("画板未唯一匹配："+entry.name);continue;}
        var board=matches[0],backing=null;
        for(j=1;j<=board.numLayers;j++){
            var l=board.layer(j);
            if(l.comment==="PS07:artboard-background" || AE_hasStep(l,"画板白底")){backing=l;break;}
        }
        if(kind==="transparent"){if(backing)backing.enabled=false;continue;}
        if(!rgb || rgb.length!==3)continue;
        var color=[],valid=true;
        for(j=0;j<3;j++){
            if(typeof rgb[j]!=="number" || !(rgb[j]>=0 && rgb[j]<=255.001)){valid=false;break;}
            color.push(Math.min(255,rgb[j])/255);
        }
        if(!valid)continue;
        var name=kind==="white"?"PS 画板白底":"PS 画板底色";
        if(backing){
            var solid=backing.source && backing.source.mainSource;
            if(!(solid instanceof SolidSource))continue;
            var old=solid.color,changed=false;
            for(j=0;j<3;j++)if(Math.abs(old[j]-color[j])>0.00001)changed=true;
            if(changed){
                var replacement=board.layers.addSolid(color,name,board.width,board.height,board.pixelAspect,board.duration);
                try{backing.replaceSource(replacement.source,false);}finally{replacement.remove();}
                backing.name=name;
            }
            backing.enabled=true;
        }else{
            backing=board.layers.addSolid(color,name,board.width,board.height,board.pixelAspect,board.duration);
            backing.comment="PS07:artboard-background";backing.moveToEnd();AE_finishStep(backing,"画板底色");
        }
        report.push("  ✔ 画板底色："+board.name+" RGB "+rgb.join(", "));
    }
}
function AE_groupDivideClips(comp, base, clips) {
    var indices = [], members = {}, baseName = base.name, first = base.index;
    if (base.parent || base.hasTrackMatte) throw Error("划分基底已有外部父级或遮罩");
    for (var i = 0; i < clips.length; i++) {
        var l = clips[i];
        if (!l || l.parent || !l.hasTrackMatte || l.trackMatteLayer.index !== base.index)
            throw Error("剪贴层依赖不完整");
        indices.push(l.index);
        members[l.index] = true;
        first = Math.min(first, l.index);
    }
    indices.push(base.index);
    members[base.index] = true;
    indices.sort(function(a,b){return a-b;});
    if (base.index-first+1 !== indices.length) throw Error("剪贴链内含其他图层");
    for (i=1; i<=comp.numLayers; i++) {
        if (members[i]) continue;
        var other=comp.layer(i);
        if ((other.parent && members[other.parent.index]) ||
            (other.hasTrackMatte && members[other.trackMatteLayer.index]))
            throw Error("剪贴链被外部图层引用");
    }
    var nested=comp.layers.precompose(indices, baseName+" 剪贴合成", true);
    nested.layer(indices.length).blendingMode=BlendingMode.NORMAL;
    var wrapper=comp.layer(first);
    wrapper.blendingMode=BlendingMode.DIVIDE;
    return wrapper;
}

function AE_Apply(data, f) {
    if (AE_jobScope) AE_jobScope.fullReplay = AE_jobScope.forceReplay === true;
    var divideChains=[];
    var report = AE_mkReport();   /* push 的同时即时写进报告文件 */
    var log = [];
    function L2(s) { log.push(s); }

    L2("===== AE 应用 ps 07 指令（v2）=====");
    try { if (AE_RPT.path) L2("★ 本次报告会写到：" + AE_RPT.path); } catch (eP0) {}
    if (AE_jobScope && AE_jobScope.fullReplay) L2("选中 __AE_结构：全量执行，复用已有产物。");
    L2("JSON：" + (f ? f.fsName : "?"));
    /* ★ 明确报出"读的是哪个 JSON、内容对不对" —— 避免"AE 读了旧 JSON"这类排查困难 */
    try {
        if (f) {
            var __mod = "";
            try { __mod = "" + f.modified; } catch (eM) {}
            L2("  修改时间：" + __mod);
        }
    } catch (eM2) {}
    try {
        L2("  JSON 关键字段检查：");
        L2("    mirrorRootName = " + (data.mirrorRootName ? ("「" + data.mirrorRootName + "」") : "★ 没有（可能是旧版 JSON）"));
        L2("    ops = " + ((data.ops && data.ops.length) ? data.ops.length : 0) + " 个");
        if (data.ops && data.ops.length > 0) {
            for (var __oi = 0; __oi < data.ops.length; __oi++) {
                var __op = data.ops[__oi];
                L2("      op" + (__oi + 1) + " kind=" + AE_S(__op.kind, "?") +
                   "　mirrorChain=" + (__op.mirrorChain && __op.mirrorChain.length ? ("[" + __op.mirrorChain.join(" / ") + "]") : "★ 没有") +
                   "　folder.containerChain=" + (__op.folder && __op.folder.containerChain && __op.folder.containerChain.length
                                                   ? ("[" + __op.folder.containerChain.join(" / ") + "]") : "★ 没有"));
            }
        }
    } catch (eChk) { L2("    （字段检查出错：" + eChk + "）"); }
    var doc = data.doc || {};
    L2("文档：" + AE_S(doc.name, "?") + "　" + AE_S(doc.width, "?") + "x" + AE_S(doc.height, "?"));

    /* ★★★ 样式命令闸门：放在【任何图层操作之前、撤销组之前】★★★
     * 自检不过就问用户：强行执行 / 取消。
     * 取消 = 直接 return，一行都不改（工程保持原样）。 */
    /* ★ 样式命令闸门已经挪到 AEHandoffRun（整批只弹一次），这里不再判断。 */

    /* ★ 每跑一份 JSON 都要清空样式队列 —— 否则上一份的任务会串到这一份来。 */
    AE_STYLE_TASKS = [];
    AE_FX_EYE_OFF = 0;
    /* ★ 同名实例计数器 / 遮罩使用登记，每份 JSON 都要清（否则上一份的序号会串过来） */
    try { AE_MASK_INST = {}; AE_MASK_USED = {}; AE_FOLDER_INST = {}; } catch (eMI) {}
    try { AE_MENU_DUMPED = false; } catch (eMD) {}

    /* ★ 整个操作包进【一个】撤销组 */
    var undoOpened = false;
    try { app.beginUndoGroup("应用 ps 07 指令 JSON（ae 08）"); undoOpened = true; }
    catch (eU) { L2("⚠ beginUndoGroup 失败（仍然继续）：" + eU); }

    var boxName = AE_S(data.copyFolderName, "__AE_jsonCopies");
    var ops = data.ops || [];
    var complete = true;
    var nHide = 0, nCopy = 0, nMatte = 0, nFx = 0, nSkip = 0;

    try {
        /* ---------- ① 先关掉 __AE_jsonCopies 的眼睛 ---------- */
        report.push("【① 关闭副本容器 __AE_jsonCopies 的眼睛】");
        /* ★ 现在要关的是【镜像根】那个合成（ps 07 已经把 __AE_jsonCopies 清掉了）。
           用 mirrorRootName；没有才退回 copyFolderName。 */
        var hideTarget = AE_S(data.mirrorRootName, "") || boxName;
        report.push("  （要关的容器：" + hideTarget + "）");
        report.push("  （正在全工程找引用它的图层）…");
        if (AE_hideCopiesBox(hideTarget, report)) nHide++;
        report.push("  （找完了）");
        report.push("");

        /* ---------- 逐段处理 ---------- */
        for (var i = 0; i < ops.length; i++) {
            var op = ops[i];
            var kind = AE_S(op.kind, "");
            report.push("【" + (i + 1) + "/" + ops.length + "】" + kind);

            /* ---------- kind = folderStyles：只还原文件夹的图层样式（没有蒙版） ---------- */
            /* ---------- kind = folderStyles：只还原文件夹的图层样式（没有蒙版） ---------- */
            if (kind === "folderStyles") {
                var fs2 = null;
                try { fs2 = AE_handleFolderStyles(op, report); } catch (eFS) { report.push("  ★ folderStyles 处理出错：" + eFS); }
                if (!fs2 || !fs2.ok) complete = false;   /* 样式在最后统一应用，这里只排队列 */
                report.push("");
                continue;
            }

            /* ---------- kind = folderMask：给文件夹层设亮度遮罩 ---------- */
            if (kind === "layerMask") {
                try {
                    AE_applyLayerMask(op, report);
                    nMatte++;
                } catch (maskError) {
                    report.push("  ★ 普通图层蒙版失败：" + op.maskName + " · " + String(maskError) + " 行 " + String(maskError.line));
                    complete = false;
                    nSkip++;
                }
                continue;
            }

            if (kind === "folderMask") {
                var fm = null;
                var m = op.mask || {};
                var maskOff = (m.user || m.vector) && (!m.user || m.userEnabled === false) && (!m.vector || m.vectorEnabled === false);
                if (maskOff) { fm={ok:true}; report.push("  PS 文件夹蒙版已关闭，保留关闭状态"); }
                else try { fm = AE_handleFolderMask(op, report); } catch (eFM) { report.push("  ★ folderMask 处理出错：" + eFM); }
                if (fm && fm.ok) { if (!maskOff) nMatte++; } else { nSkip++; complete = false; }
                /* 文件夹自己的图层样式 -> 排进队列（最后统一应用） */
                if (op.layerEffects && fm && fm.ok) {
                    AE_queueStyleTask(AE_S((op.target || {}).name, ""), op.layerEffects,
                                      "文件夹「" + AE_S((op.target || {}).name, "") + "」（带蒙版）", report,
                                      (AE_has(op, "containerChain") ? op.containerChain : null));
                }
                report.push("");
                continue;
            }

            if (kind !== "clipAboveFolder") {
                report.push("  · 暂不支持的操作类型，跳过");
                complete = false; nSkip++;
                report.push("");
                continue;
            }

            var folder = op.folder || {};
            var chain = folder.containerChain || [];
            report.push("  目标结构路径：" + (chain.length ? chain.join(" → ") : "(空)"));
            report.push("  PS index=" + AE_S(folder.psIndexInContainer, "?") +
                        "　换算后 AE index=" + AE_S(folder.aeIndexInContainer, "?") +
                        "　（容器里剪贴层 " + AE_S(folder.clipCountInContainer, "?") + " 个，" +
                        "文件夹下方的 " + AE_S(folder.clipCountBelowFolder, "?") + " 个）");
            if (folder.containerLayersTopDown && folder.containerLayersTopDown.length) {
                report.push("  PS 容器图层（从上到下）：" + folder.containerLayersTopDown.join(" | "));
            }

            /* ★★ 定位【目标合成】★★
               ★ 必须走【原文档的 containerChain】（从主合成一层层进去），
                 因为镜像树里的合成本身也是同名的 —— 用镜像链会走到
                 【镜像自己的合成】里，把副本放进那个隐藏的镜像树里（踩过的坑）。
               镜像只负责【提供副本】，不负责"目标在哪"。 */
            var targetComp = null;
            var fallbackSrcComp = null;   /* 兜底命中的合成（既是目标合成、也是副本来源） */
            if (chain && chain.length > 0) {
                report.push("  【目标合成】按原文档 containerChain 走 " + chain.length + " 段：");
                report.push("    （正在回溯搜索目标合成，最多访问 4000 个节点）…");
                var r = AE_resolveCompByChain(chain, report, AE_S(folder.name, ""));
                report.push("    （搜索返回）");
                for (var lr = 0; lr < r.logs.length; lr++) report.push("    " + r.logs[lr]);
                targetComp = r.comp;
                if (!targetComp && folder.sourceBlendMode==="BlendMode.DIVIDE")
                    targetComp=AE_resolveCompByChain(chain,report,folder.name+" 剪贴合成").comp;
            } else {
                report.push("  · JSON 里没有 folder.containerChain，无法定位目标合成");
            }
            /* ★★ 最终兜底：镜像和 containerChain 都推不出来时，
               直接全工程搜副本层（JSON 里 copies[].name），用它们所在的合成当来源。 */
            if (!targetComp) {
                report.push("  · 镜像与原结构都推不出目标合成，改用【全工程搜副本层】兜底…");
                var __c0 = (op.copies && op.copies.length) ? AE_S(op.copies[0].name, "") : "";
                var __hit0 = AE_findLayerAnywhereDeep(__c0);
                if (__hit0) {
                    report.push("    ✔ 在全工程里找到了「" + __c0 + "」，它在合成「" + __hit0.comp.name + "」（" + __hit0.comp.numLayers + " 层）");
                    /* 那个合成就是"放副本的合成"；目标合成 = 它，副本来源也是它 */
                    targetComp = __hit0.comp;
                    fallbackSrcComp = __hit0.comp;
                }
            }
            if (!targetComp) {
                report.push("  ★ 定位目标合成失败，跳过这一段");
                report.push("    【请检查这三件事】");
                report.push("      (1) ps 07 跑完之后，PS 里【保存过 PSD】了吗？");
                report.push("          （没保存的话，AE 导入的还是旧文件，里面没有镜像树）");
                report.push("      (2) 在 AE 里【重新导入】过那份 PSD 了吗？");
                report.push("          （用旧的导入项也不会有镜像树）");
                report.push("      (3) AE 项目里有没有名为「" + (AE_S(data.mirrorRootName, "") || "?") + "」的合成？");
                report.push("          （在项目面板的「<文档名> Layers」文件夹里找找；");
                report.push("            如果没有，可能是导入时这个图层组眼睛关着、被 AE 跳过了）");
                complete = false; nSkip++; report.push(""); continue;
            }

            /* 在目标合成里找"名字"文件夹对应的那一层 */
            var folderName = AE_S(folder.name, "");
            var wrappedAlready=false;
            var folderLayer = AE_findLayerInComp(targetComp, folderName);
            var colorGroup=AE_clipComposite(targetComp,folderLayer);
            if(colorGroup){targetComp=colorGroup.source;folderLayer=AE_findLayerInComp(targetComp,folderName);}
            if (!folderLayer && folder.sourceBlendMode==="BlendMode.DIVIDE") {
                var wrapper=AE_findLayerInComp(targetComp,folderName+" 剪贴合成");
                if (wrapper && wrapper.source instanceof CompItem && (wrapper.blendingMode==BlendingMode.DIVIDE || AE_hasStep(wrapper,"划分剪贴组"))) {
                    if(AE_jobScope && AE_jobScope.fullReplay) wrapper.blendingMode=BlendingMode.DIVIDE;
                    targetComp=wrapper.source; folderLayer=AE_findLayerInComp(targetComp,folderName); wrappedAlready=true;
                }
            }
            if (!folderLayer) {
                report.push("  ★ 在「" + targetComp.name + "」里找不到「" + folderName + "」层，跳过");
                complete = false; nSkip++; report.push(""); continue;
            }
            report.push("  找到文件夹层「" + folderName + "」（index=" + folderLayer.index + "）");

            /* ★★ 副本来源（用户的新方案：优先用镜像结构）★★
               镜像结构 = ps 07 在文档顶层建的文件夹（JSON: mirrorRootName），
               结构跟原 PS 文档的文件夹层级一样，副本放在最内层。
               导入 AE 后每层都是 precomp，所以按 mirrorChain 走进去即可。 */
            var mirrorRootName = AE_S(data.mirrorRootName, "");
            var mirrorChain = op.mirrorChain || [];
            var srcComp = fallbackSrcComp;      /* ★ 兜底已经找到就用它 */
            if (srcComp) report.push("  · 副本来源用兜底命中的合成「" + srcComp.name + "」");
            if (!srcComp && mirrorRootName) {
                var mres = AE_findMirrorLeaf(mirrorRootName, mirrorChain, report);
                for (var mrl = 0; mrl < mres.logs.length; mrl++) report.push(mres.logs[mrl]);
                srcComp = mres.comp;
            }
            if (!srcComp) {
                /* 退回旧方案：平铺的 __AE_jsonCopies 合成 */
                report.push("  · 镜像结构不可用，退回用「" + boxName + "」");
                var box = AE_findItemByName(boxName);
                try { if (box instanceof CompItem) srcComp = box; } catch (eB) {}
            }
            if (!srcComp) { report.push("  ★ 找不到任何副本来源（镜像和 " + boxName + " 都没有）"); complete = false; nSkip++; report.push(""); continue; }
            report.push("  副本来源合成 = 「" + srcComp.name + "」（" + srcComp.numLayers + " 层）");

            /* ★ ② 把副本复制进去（按 orderTopDown 的顺序，从上到下依次复制） */
            var copies = op.copies || [];
            var madeNames = [], pending = [], valid = [], locked = [];
            var madeLayers = [];
            /* ★ 先全部复制进来（copyToComp 会把新层放到最上面） */
            for (var c = 0; c < copies.length; c++) {
                var one = copies[c];
                var srcName = AE_S(one.name, "");
                var origName = AE_S(one.originalName, AE_S(one.sourceName, srcName));
                var nl = AE_copyOneIntoComp(srcComp, srcName, origName, targetComp, report);
                if (nl) {
                    madeLayers[c] = nl;
                    locked[c] = AE_skipFinishedStep(nl,"剪贴："+srcName);
                    if (locked[c]) continue;
                    nCopy++; valid[c] = true; pending.push(c); madeNames.push(origName);

                    /* ★★★ 还原不透明度：只能走 transform.opacity ★★★
                     *   实测（AE 24.6.2，本工程）：
                     *     · layer.opacity     → 一读就【硬崩】脚本，报
                     *       "Object of type Error found where a Number, Array, or Property is needed"
                     *     · layer.blendMode   → undefined
                     *     · transform.opacity → 正常，setValue(v) 可写（实测 100 -> 52）
                     *   所以只碰 transform.opacity，绝不读 layer.opacity。 */
                    var __op = (one.sourceOpacity === undefined || one.sourceOpacity === null)
                               ? null : Number(one.sourceOpacity);
                    if (__op !== null && !isNaN(__op) && __op >= 0 && __op <= 100) {
                        try {
                            var __opProp = nl.transform.opacity;
                            __opProp.setValue(__op);
                            var __opBack = __opProp.value;
                            report.push("    ✔ 不透明度 = " + (Math.round(__opBack * 10) / 10) +
                                        (Math.abs(__opBack - __op) < 0.5 ? "" : "（★ 回读 " + __op + " 对不上）") +
                                        "（" + origName + "）");
                        } catch (eOp) {
                            complete = false; valid[c] = false; report.push("    ⚠ 设不透明度失败（" + origName + "）：" + eOp);
                        }
                    }

                    var modeName = String(one.sourceBlendMode || "").replace(/^BlendMode[.]/, "");
                    if (modeName) {
                        var aliases = { SOFTLIGHT: "SOFT_LIGHT", HARDLIGHT: "HARD_LIGHT", VIVIDLIGHT: "VIVID_LIGHT",
                            LINEARLIGHT: "LINEAR_LIGHT", PINLIGHT: "PIN_LIGHT", HARDMIX: "HARD_MIX",
                            COLORBURN: "COLOR_BURN", COLORDODGE: "COLOR_DODGE", LINEARBURN: "LINEAR_BURN",
                            LINEARDODGE: "ADD", DARKERCOLOR: "DARKER_COLOR", LIGHTERCOLOR: "LIGHTER_COLOR",
                            COLORBLEND: "COLOR", EXCLUSION: "EXCLUSION" };
                        try {
                            var mode = BlendingMode[aliases[modeName] || modeName];
                            if (mode === undefined) throw Error(modeName);
                            nl.blendingMode = mode;
                            if (nl.blendingMode != mode) throw Error("回读不一致");
                            report.push("    ✔ 混合模式 " + modeName + "（" + origName + "）");
                        } catch (blendError) {
                            valid[c] = false;
                            complete = false;
                            report.push("    ⚠ 无法设置混合模式 " + modeName + "（" + origName + "）：" + String(blendError));
                        }
                    }
                } else { nSkip++; complete = false; }
            }
            /* ★★★ 摆放：插到【文件夹层正上方】，而不是一律移到最顶 ★★★
             *   以前是统一 moveToBeginning()，结果永远落在 index=1，
             *   而 JSON 算出来的是 index=3（文件夹上面还有「图层 22」）—— 位置全错。
             *   正确做法：用 moveBefore(folderLayer) 把副本插到文件夹层上方；
             *   按 orderTopDown 从小到大依次插到同一基底之前（最后插的最靠近基底），
             *   最终顺序就和 PS/JSON 一致。
             *   moveBefore 不支持时退回 moveToBeginning（至少不丢层）。 */
            try {
                var order = [];
                for (var oc = 0; oc < copies.length; oc++) {
                    var oi = AE_N(copies[oc].orderTopDown, oc);
                    order.push({ i: oc, o: oi });
                }
                for (var oa = 0; oa < order.length; oa++) {
                    for (var ob = oa + 1; ob < order.length; ob++) {
                        if (order[ob].o < order[oa].o) { var tmpO = order[oa]; order[oa] = order[ob]; order[ob] = tmpO; }
                    }
                }
                var nextClip = folderLayer;
                for (var ok = order.length-1; ok >= 0; ok--) {
                    var ly = madeLayers[order[ok].i];
                    if (!ly) continue;
                    if (locked[order[ok].i]) {nextClip=ly;continue;}
                    var destination = nextClip;
                    nextClip = ly;
                    var placed = false;
                    try {
                        if (typeof ly.moveBefore === "function" && folderLayer) {
                            ly.moveBefore(destination);
                            placed = true;
                        }
                    } catch (eMvB) { placed = false; }
                    if (!placed) {
                        try { if (ly.index !== 1) ly.moveToBeginning(); } catch (eMvT) {valid[order[ok].i]=false;complete=false;}
                    }
                }
                for (var om = 0; om < madeLayers.length; om++) {
                    if (madeLayers[om]) report.push("  ✔ 「" + madeLayers[om].name + "」最终 index=" + madeLayers[om].index +
                                                    "（文件夹层 index=" + (folderLayer ? folderLayer.index : "?") + "）");
                }
            } catch (eOrd) { report.push("  ⚠ 摆放顺序时出错：" + eOrd); }

            /* 关于 index 的说明：JSON 里给的 aeIndexInContainer 已经减掉了
               被 AE 丢掉的剪贴层；这里因为要保证多层顺序，统一用"移到最上面"
               的方式摆放，效果等同于让副本都位于目标层之上。 */
            if (madeNames.length > 0) {
                /* ★ 遮罩源 = 【目标合成里的文件夹层】（= 原文档那个 名字 合成）。
                   镜像里没有遮罩源文件夹副本（PS 侧做不到，探针已证明），
                   所以这里传 null，让 AE_applyAlphaMatte 用 folderLayer 自己那份源。 */
                var matteCount = 0;
                for (var pc=0;pc<pending.length;pc++) {
                    var ix=pending[pc], clip=madeLayers[ix];
                    if (colorGroup || AE_applyAlphaMatte(targetComp,folderLayer,[clip.name],report,null,[clip])) {
                        matteCount++;
                        if(valid[ix]) AE_finishStep(clip,"剪贴："+copies[ix].name);
                    }
                }
                if (matteCount !== madeNames.length) complete = false;
                nMatte += matteCount;
                }
            if (!wrappedAlready && madeLayers.length === copies.length && copies.length && folder.sourceBlendMode === "BlendMode.DIVIDE" &&
                    folder.blendClipped !== false)
                    divideChains.push({comp:targetComp,base:folderLayer,clips:madeLayers});

            /* ★★ 文件夹的图层样式 ★★
               ps 07 现在给的是 folderStyles 数组（文件夹链上每一层 + 目标文件夹，
               谁有样式就收谁），这里逐条还原。 */
            if (op.folderStyles && op.folderStyles.length > 0) {
                report.push("  图层样式：" + op.folderStyles.length + " 个文件夹有样式（排入队列）");
                for (var fs = 0; fs < op.folderStyles.length; fs++) {
                    var ent = op.folderStyles[fs];
                    AE_queueStyleTask(AE_S(ent.name, ""), ent.layerEffects,
                                      "文件夹「" + AE_S(ent.name, "") + "」（" + AE_S(ent.path, "") + "）", report,
                                   (AE_has(op, "containerChain") ? op.containerChain : null));
                }
            } else if (AE_has(op, "layerEffects") && op.layerEffects) {
                /* 兼容旧 JSON（单个 layerEffects） */
                AE_queueStyleTask(AE_S(folder.name, ""), op.layerEffects,
                                  "文件夹「" + AE_S(folder.name, "") + "」（旧格式）", report,
                                  (AE_has(op, "containerChain") ? op.containerChain : null));
            } else {
                report.push("  （JSON 里没有文件夹样式记录）");
            }

            report.push("");
        }
        /* ★★ 所有图层操作做完之后，再统一应用图层样式 ★★
           原因：AE 的图层样式走异步工作队列（BEE_WorkQueue），
           如果在做其它图层操作的中途加样式、或者没结算就关工程，
           AE 会在 BEE_WorkQueue_PreCloseProject 处崩溃（用户实测）。 */
        try { AE_applyBoardBackgrounds(AE_findRootComp(),data.artboards,report); if (data.adjustmentLayers && !AE_restoreHueAdjustments(AE_findRootComp(),data.adjustmentLayers,report)) complete=false; AE_restoreAdjustmentRendering(data, report); } catch (adjError) { complete = false; report.push("调整层复核失败："+adjError); }
        try { nFx += AE_flushStyleTasks(report); } catch (eFl) { complete = false; report.push("  ⚠ 样式统一应用出错：" + eFl); }

        for (var dc=0;dc<divideChains.length;dc++) {
            var task=divideChains[dc];
            try { var wrapped=AE_groupDivideClips(task.comp,task.base,task.clips);AE_finishStep(wrapped,"划分剪贴组");report.push("  ✔ 剪贴合成整体划分："+wrapped.name); }
            catch(err){complete=false;report.push("  ⚠ 划分剪贴合成未完成："+String(err));}
        }
        if (!AE_restoreBlendIf(AE_jobScope, data.blendIfLayers, report, f)) complete = false;
        if (nFx < AE_STYLE_TASKS.length || !nHide) complete = false;
        if (AE_jobScope && complete) AE_markDone(AE_jobScope, f);

        /* ★ 收尾：取消所有图层选择，让 AE 回到干净状态（降低关工程崩溃风险） */
        try {
            var __deselected = 0;
            for (var __ci = 0; __ci < ops.length; __ci++) {
                var __tc = null;
                try { __tc = app.project.activeItem; } catch (eA2) {}
                if (!__tc || !(__tc instanceof CompItem)) break;
                for (var __li = 1; __li <= __tc.numLayers; __li++) {
                    try { if (__tc.layer(__li).selected) { __tc.layer(__li).selected = false; __deselected++; } } catch (eD2) {}
                }
                break;
            }
            report.push("  （收尾：取消了 " + __deselected + " 个图层的选择）");
        } catch (eDe) {}
    } catch (eAll) {
        complete = false;
        report.push("★ 处理过程中出错：" + String(eAll));
        try { if (eAll.line) report.push("  （行 " + eAll.line + "）"); } catch (eL) {}
    } finally {
        /* ★★ 无论如何都要关掉撤销组 ★★
           踩过的坑：脚本中途崩溃时如果没关，AE 会一直停在一个"打开的撤销组"里，
           之后连 File > New > New Project 都会崩（用户实测崩了好几次）。 */
        if (undoOpened) {
            try { app.endUndoGroup(); report.push("✔ 已结束撤销组 —— 按 Ctrl+Z 一次可全撤"); }
            catch (eE) { report.push("⚠ endUndoGroup 失败：" + eE); }
        }
    }

    report.push("");
    report.push("===== 汇总 =====");
    report.push("  关副本容器眼睛 " + (nHide ? "成功" : "未成功") +
                "；复制进目标合成 " + nCopy + " 个；设置轨道遮罩 " + nMatte + " 个" +
                "；还原图层样式 " + nFx + " 个；跳过 " + nSkip + " 个");
    report.push("");
    report.push("===== ⚠ 防崩溃提醒（重要）=====");
    report.push("  AE 的图层样式属于它自己的【异步工作队列】(BEE_WorkQueue)。");
    report.push("  实测过：脚本跑过之后，直接做 File > New > New Project（关闭工程）");
    report.push("  会让 AE 崩在 <BEE_WorkQueue> PreCloseProject —— 队列里还有没结算的任务。");
    report.push("  规避办法：");
    report.push("    1) 跑完 ae 08 之后，先 Ctrl+S 保存工程，再做别的事；");
    report.push("    2) 如果要新建工程，【先关掉 AE 再重开】，不要直接 New Project；");
    report.push("    3) 如果本次运行中途失败/崩溃过，工程状态可能已经不对，");
    report.push("       请【强制退出 AE 再重开】（别试图正常关闭那个工程）。");
    report.push("    4) 如果这样还是崩，把引擎顶部的 AE_TRY_FX 改成 false（不做图层样式），");
    report.push("       先保证复制+遮罩那部分能稳定用。");
    /* 报告已经在每一步即时写进文件了（AE_rptWrite / AE_mkReport），
       这里只把开头的关键字段区补进文件，然后弹窗给用户看。 */
    /* ★★ 收尾：把完整报告【整体重写】一次 ★★
       踩过的坑（13:50:28）：逐行写入中途失效了，报告文件缺了【样式 2/2】、小结、汇总
       这一大段尾巴（但内存里的数组是全的，所以弹窗是完整的）。
       这里在最后整体重写一遍，保证"正常跑完"的情况下文件是完整的。 */
    try {
        var __full = log.join("\n") + "\n\n" + report.join("\n") + "\n";
        var __paths = [AE_RPT.path, AE_RPT.path2];
        for (var __pi = 0; __pi < __paths.length; __pi++) {
            if (!__paths[__pi]) continue;
            var __all = null;
            try {
                __all = File(__paths[__pi]);
                __all.encoding = "UTF-8";
                if (__all.open("w")) {
                    try { __all.write(__full); } catch (eW3) {} finally { try { __all.close(); } catch (eC3) {} }
                } else { try { __all.close(); } catch (eC5) {} }
            } catch (eA3) { try { if (__all) __all.close(); } catch (eC4) {} }
        }
    } catch (eRW) {}

    var msg = log.join("\n") + "\n\n" + report.join("\n");
    msg += "\n\n报告文件（主，一定可读）：\n" + AE_RPT.path;
    if (AE_RPT.path2) msg += "\n\n报告文件（次，JSON 旁边）：\n" + AE_RPT.path2;
    /* ★ 静默模式（批量 ae 09）不弹窗，靠报告文件汇总 */
    if (!($.global.AE_HANDOFF_QUIET)) { try { alert(msg); } catch (eA) {} }
    return AE_jobScope ? complete : true;

}
