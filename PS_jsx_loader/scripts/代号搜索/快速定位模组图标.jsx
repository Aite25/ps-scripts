#target photoshop
#include "icon_位置索引.jsxinc"
(function () {
    if (!app.documents.length) { alert("请先打开 " + atlasName); return; }
    var doc = app.activeDocument;
    if (doc.name !== atlasName) { alert("此索引对应 " + atlasName + "，请切换文档后再试。"); return; }
    var input = prompt("输入代号，可用空格或逗号分隔。仅输入前缀会框选该组全部图标。", "");
    if (!input) return;
    var terms = input.toUpperCase().replace(/Α/g,"A").replace(/Β/g,"B").replace(/Δ/g,"D").split(/[\s,，、;；]+/);
    var used = {}, boxes = [], missing = [];
    for (var i=0; i<terms.length; i++) {
        var term = terms[i];
        if (!term) continue;
        var found = false;
        for (var code in iconIndex) {
            if (code !== term && code.split("-")[0] !== term) continue;
            found = true;
            if (used[code]) continue;
            used[code] = true;
            var rows = iconIndex[code];
            for (var j=0; j<rows.length; j++) {
                var row = rows[j];
                try {
                    var ref = new ActionReference();
                    ref.putIdentifier(charIDToTypeID("Lyr "), row[0]);
                    var layer = executeActionGet(ref);
                    var key = stringIDToTypeID("textKey");
                    var label = layer.getObjectValue(key).getString(key);
                    if (label.toUpperCase() !== code.split("-")[0]) throw Error("文字层已改变");
                    var bounds = layer.getObjectValue(stringIDToTypeID("bounds"));
                    var x = Math.round(bounds.getUnitDoubleValue(stringIDToTypeID("left"))) - row[1];
                    var y = Math.round(bounds.getUnitDoubleValue(stringIDToTypeID("top"))) - row[2];
                    boxes.push([[x,y],[x+row[3],y],[x+row[3],y+row[4]],[x,y+row[4]]]);
                } catch (e) { missing.push(code + "：索引对应图层已失效"); }
            }
        }
        if (!found) missing.push(term + "：索引中无此代号");
    }
    var units = app.preferences.rulerUnits;
    try {
        app.preferences.rulerUnits = Units.PIXELS;
        for (var n=0; n<boxes.length; n++)
            doc.selection.select(boxes[n], n ? SelectionType.EXTEND : SelectionType.REPLACE, 0, false);
    } finally { app.preferences.rulerUnits = units; }
    if (missing.length) alert(missing.join("\n"));
})();
