/* exporter.js — 导出：PNG 快照、SVG 矢量、课件 JSON */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});
  var exporter = (App.exporter = {});

  var FONT_STACK = null;

  function fontStack() {
    if (!FONT_STACK) FONT_STACK = App.render.FONT_STACK;
    return FONT_STACK;
  }

  function escapeXml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function pageContentBox(page) {
    var ids = page.elements.map(function (e) {
      return e.id;
    });
    var box = App.model.boundsOf(page, ids);
    if (!box) {
      return { x: 0, y: 0, w: 800, h: 600 };
    }
    return box;
  }

  function padBox(box, pad) {
    return {
      x: box.x - pad,
      y: box.y - pad,
      w: box.w + pad * 2,
      h: box.h + pad * 2
    };
  }

  /* ---------- PNG ---------- */

  exporter.exportPNG = function () {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return;
    var box = padBox(pageContentBox(page), 32);
    var maxDim = 4096;
    var scale = Math.min(4, maxDim / Math.max(box.w, box.h));
    if (!isFinite(scale) || scale <= 0) scale = 1;

    var out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(box.w * scale));
    out.height = Math.max(1, Math.round(box.h * scale));
    var ctx = out.getContext('2d');
    ctx.fillStyle = App.render.canvasBackground();
    ctx.fillRect(0, 0, out.width, out.height);

    ctx.save();
    ctx.setTransform(scale, 0, 0, scale, -box.x * scale, -box.y * scale);
    /* 按图层顺序导出，与画布显示保持一致 */
    var ordered = App.model.sortedElements(page);
    for (var i = 0; i < ordered.length; i++) {
      App.render.drawElement(ctx, ordered[i]);
    }
    ctx.restore();

    out.toBlob(function (blob) {
      if (!blob) {
        App.toast('PNG 导出失败：无法生成图像数据', true);
        return;
      }
      App.storage.download('画布-' + page.name + '-' + App.fileStamp() + '.png', blob);
      App.toast('已导出 PNG（' + out.width + '×' + out.height + '）');
    }, 'image/png');
  };

  /* ---------- SVG ---------- */

  function svgEscapeText(str) {
    return escapeXml(str);
  }

  function inkToPath(el) {
    var pts = el.points || [];
    if (!pts.length) return '';
    if (pts.length === 1) {
      return 'M' + r(pts[0].x) + ' ' + r(pts[0].y) + ' l 0.1 0';
    }
    var d = 'M' + r(pts[0].x) + ' ' + r(pts[0].y);
    for (var i = 0; i < pts.length - 1; i++) {
      var p0 = pts[i - 1] || pts[i];
      var p1 = pts[i];
      var p2 = pts[i + 1];
      var p3 = pts[i + 2] || p2;
      var c1x = p1.x + (p2.x - p0.x) / 6;
      var c1y = p1.y + (p2.y - p0.y) / 6;
      var c2x = p2.x - (p3.x - p1.x) / 6;
      var c2y = p2.y - (p3.y - p1.y) / 6;
      d += ' C' + r(c1x) + ' ' + r(c1y) + ',' + r(c2x) + ' ' + r(c2y) + ',' + r(p2.x) + ' ' + r(p2.y);
    }
    return d;
  }

  function r(n) {
    return Math.round(n * 100) / 100;
  }

  /* 旋转：SVG 里用 transform 绕元素中心旋转 */
  function svgTransform(el) {
    var a = el.angle || 0;
    if (!a) return '';
    var c = App.model.center(el);
    if (!c) return '';
    return ' transform="rotate(' + r(a) + ' ' + r(c.x) + ' ' + r(c.y) + ')"';
  }

  function shapeToSvg(el) {
    var x = r(el.x);
    var y = r(el.y);
    var w = r(el.w);
    var h = r(el.h);
    var fill = el.fill && el.fill !== 'none' ? el.fill : 'none';
    var stroke = el.stroke && el.stroke !== 'none' ? el.stroke : 'none';
    var sw = el.strokeWidth || 2;
    var common = ' fill="' + escapeXml(fill) + '" stroke="' + escapeXml(stroke) + '" stroke-width="' + sw + '"' + svgTransform(el);
    switch (el.kind) {
      case 'ellipse':
        return '<ellipse cx="' + r(el.x + el.w / 2) + '" cy="' + r(el.y + el.h / 2) + '" rx="' + r(Math.abs(el.w / 2)) +
          '" ry="' + r(Math.abs(el.h / 2)) + '"' + common + ' />';
      case 'triangle':
        return '<polygon points="' + r(el.x + el.w / 2) + ',' + r(el.y) + ' ' + r(el.x + el.w) + ',' + r(el.y + el.h) +
          ' ' + r(el.x) + ',' + r(el.y + el.h) + '"' + common + ' />';
      case 'diamond':
        return '<polygon points="' + r(el.x + el.w / 2) + ',' + r(el.y) + ' ' + r(el.x + el.w) + ',' + r(el.y + el.h / 2) +
          ' ' + r(el.x + el.w / 2) + ',' + r(el.y + el.h) + ' ' + r(el.x) + ',' + r(el.y + el.h / 2) + '"' + common + ' />';
      case 'line':
        return '<line x1="' + x + '" y1="' + y + '" x2="' + r(el.x + el.w) + '" y2="' + r(el.y + el.h) +
          '" stroke="' + escapeXml(el.stroke || '#7C3AED') + '" stroke-width="' + sw +
          '" stroke-linecap="round" fill="none" />';
      case 'rect':
      default:
        return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '"' + common + ' />';
    }
  }

  function wrapSvgText(text, maxWidth, fontSize) {
    /* 粗略估算：按字符宽度比例换行（导出端不依赖 canvas 测量） */
    var lines = [];
    var perLine = Math.max(4, Math.floor(maxWidth / (fontSize * 0.62)));
    String(text == null ? '' : text).split('\n').forEach(function (para) {
      if (!para) {
        lines.push('');
        return;
      }
      var line = '';
      for (var i = 0; i < para.length; i++) {
        line += para[i];
        if (line.length >= perLine) {
          lines.push(line);
          line = '';
        }
      }
      if (line) lines.push(line);
    });
    return lines;
  }

  /* 生成指定页面的 SVG 文本 */
  function buildSVG(page) {
    var box = padBox(pageContentBox(page), 32);

    var parts = [];
    parts.push('<?xml version="1.0" encoding="UTF-8"?>');
    parts.push(
      '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="' +
        r(box.w) + '" height="' + r(box.h) + '" viewBox="' + r(box.x) + ' ' + r(box.y) + ' ' + r(box.w) + ' ' + r(box.h) + '">'
    );
    parts.push('<rect x="' + r(box.x) + '" y="' + r(box.y) + '" width="' + r(box.w) + '" height="' + r(box.h) +
      '" fill="' + escapeXml(App.render.canvasBackground()) + '" />');

    App.model.sortedElements(page).forEach(function (el) {
      switch (el.type) {
        case 'ink': {
          var d = inkToPath(el);
          if (!d) break;
          var stroke = svgEscapeText(el.color || '#7C3AED');
          var sw = el.width || 4;
          var extra = '';
          if (el.penType === 'highlighter') {
            extra = ' stroke-opacity="0.35" stroke-linecap="butt"';
            sw = sw * 3;
          } else {
            extra = ' stroke-linecap="round" stroke-linejoin="round"';
          }
          parts.push('<path d="' + d + '" fill="none" stroke="' + stroke + '" stroke-width="' + r(sw) + '"' + extra + svgTransform(el) + ' />');
          break;
        }
        case 'shape':
          parts.push(shapeToSvg(el));
          break;
        case 'connector': {
          var p = App.render.connectorEndpoints(el, page);
          parts.push('<line x1="' + r(p.x1) + '" y1="' + r(p.y1) + '" x2="' + r(p.x2) + '" y2="' + r(p.y2) +
            '" stroke="' + svgEscapeText(el.color || '#8B5CF6') + '" stroke-width="' + (el.strokeWidth || 2) +
            '" stroke-linecap="round" />');
          if (el.style === 'arrow') {
            var angle = Math.atan2(p.y2 - p.y1, p.x2 - p.x1);
            var size = Math.max(8, (el.strokeWidth || 2) * 4);
            var ax = p.x2 - size * Math.cos(angle - Math.PI / 7);
            var ay = p.y2 - size * Math.sin(angle - Math.PI / 7);
            var bx = p.x2 - size * Math.cos(angle + Math.PI / 7);
            var by = p.y2 - size * Math.sin(angle + Math.PI / 7);
            parts.push('<polygon points="' + r(p.x2) + ',' + r(p.y2) + ' ' + r(ax) + ',' + r(ay) + ' ' + r(bx) + ',' + r(by) +
              '" fill="' + svgEscapeText(el.color || '#8B5CF6') + '" />');
          }
          break;
        }
        case 'image':
          if (el.dataUrl) {
            parts.push('<image x="' + r(el.x) + '" y="' + r(el.y) + '" width="' + r(el.w) + '" height="' + r(el.h) +
              '" xlink:href="' + escapeXml(el.dataUrl) + '" preserveAspectRatio="none"' + svgTransform(el) + ' />');
          }
          break;
        case 'text': {
          var fontSize = el.fontSize || 20;
          var lines = wrapSvgText(el.text || '', el.w, fontSize);
          var lh = fontSize * 1.45;
          var blockH = lines.length * lh;
          var startY = el.y + (el.h - blockH) / 2 + lh / 2;
          parts.push('<g font-family="' + escapeXml(fontStack()) + '" font-size="' + fontSize + '" fill="' +
            svgEscapeText(App.render.resolveTextColor(el)) + '" text-anchor="middle"' + svgTransform(el) + '>');
          lines.forEach(function (line, i) {
            parts.push('<text x="' + r(el.x + el.w / 2) + '" y="' + r(startY + i * lh) + '">' +
              svgEscapeText(line) + '</text>');
          });
          parts.push('</g>');
          break;
        }
        case 'note': {
          var nfs = el.fontSize || 16;
          /* data-sewo="note" 标记便签：导入时可还原为便签而非普通矩形 */
          parts.push('<rect x="' + r(el.x) + '" y="' + r(el.y) + '" width="' + r(el.w) + '" height="' + r(el.h) +
            '" rx="6" fill="' + svgEscapeText(el.bg || '#F5D76E') + '" data-sewo="note" />');
          var nlines = wrapSvgText(el.text || '', el.w - 20, nfs);
          var nlh = nfs * 1.45;
          var nblock = nlines.length * nlh;
          var nstartY = el.y + (el.h - nblock) / 2 + nlh / 2;
          parts.push('<g font-family="' + escapeXml(fontStack()) + '" font-size="' + nfs + '" fill="' +
            svgEscapeText(el.color || '#1C1917') + '" text-anchor="middle"' + svgTransform(el) + '>');
          nlines.forEach(function (line, i) {
            parts.push('<text x="' + r(el.x + el.w / 2) + '" y="' + r(nstartY + i * nlh) + '">' +
              svgEscapeText(line) + '</text>');
          });
          parts.push('</g>');
          break;
        }
        case 'mindNode': {
          var mfs = el.fontSize || 15;
          parts.push('<rect x="' + r(el.x) + '" y="' + r(el.y) + '" width="' + r(el.w) + '" height="' + r(el.h) +
            '" rx="8" fill="' + svgEscapeText(el.color || '#7C3AED') + '" />');
          parts.push('<text x="' + r(el.x + el.w / 2) + '" y="' + r(el.y + el.h / 2 + mfs * 0.35) +
            '" font-family="' + escapeXml(fontStack()) + '" font-size="' + mfs + '" font-weight="600" fill="#FFFFFF" text-anchor="middle"' + svgTransform(el) + '>' +
            svgEscapeText(el.text || '') + '</text>');
          break;
        }
        default:
          break;
      }
    });

    parts.push('</svg>');
    return parts.join('\n');
  }

  exporter.exportSVG = function () {
    var page = App.model.currentPage(App.state.doc, App.state.currentPageId);
    if (!page) return;
    exporter.exportSVGForPage(page);
    App.toast('已导出 SVG');
  };

  /* 导出指定页面为 SVG 文件（页面多选批量导出用） */
  exporter.exportSVGForPage = function (page) {
    if (!page) return;
    App.storage.downloadText('画布-' + page.name + '-' + App.fileStamp() + '.svg', buildSVG(page), 'image/svg+xml;charset=utf-8');
  };

  /* ---------- JSON ---------- */

  exporter.exportJSON = function () {
    var doc = App.state.doc;
    var data = App.model.serialize(doc);
    var json = JSON.stringify(data, null, 2);
    App.storage.downloadText('草稿-' + App.fileStamp() + '.json', json, 'application/json;charset=utf-8');
    App.toast('已导出草稿 JSON');
  };

  /* 导出整库：全部草稿打包成一个 JSON 文件（可再导入还原） */
  exporter.exportLibraryJSON = function () {
    if (!App.draft || !App.draft.payload) return;
    var payload = App.draft.payload();
    var out = {
      kind: 'library',
      version: 1,
      app: 'infinite-canvas-prototype',
      exportedAt: new Date().toISOString(),
      activeId: payload.activeId,
      drafts: payload.drafts
    };
    App.storage.downloadText(
      '草稿库-' + App.fileStamp() + '.json',
      JSON.stringify(out, null, 2),
      'application/json;charset=utf-8'
    );
    App.toast('已导出草稿库（' + payload.drafts.length + ' 个草稿）');
  };

  /* 文件名净化：去掉系统不允许的字符 */
  function safeName(name) {
    return String(name || '未命名').replace(/[\\/:*?"<>|]/g, '_').slice(0, 60);
  }

  /* 导出单个草稿（草稿库面板用） */
  exporter.exportDraftJSON = function (entry) {
    if (!entry || !entry.doc) return;
    var data = App.model.serialize(entry.doc);
    App.storage.downloadText(
      '草稿-' + safeName(entry.name) + '-' + App.fileStamp() + '.json',
      JSON.stringify(data, null, 2),
      'application/json;charset=utf-8'
    );
    App.toast('已导出草稿「' + entry.name + '」');
  };

  /* 导出选中的若干草稿为一个草稿库文件（草稿库多选批量导出用） */
  exporter.exportDraftsSubset = function (entries) {
    if (!entries || !entries.length) return;
    var drafts = entries.map(function (d) {
      return {
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        doc: App.model.serialize(d.doc)
      };
    });
    var out = {
      kind: 'library',
      version: 1,
      app: 'infinite-canvas-prototype',
      exportedAt: new Date().toISOString(),
      activeId: drafts[0].id,
      drafts: drafts
    };
    App.storage.downloadText(
      '草稿库-' + drafts.length + '个-' + App.fileStamp() + '.json',
      JSON.stringify(out, null, 2),
      'application/json;charset=utf-8'
    );
    App.toast('已导出 ' + drafts.length + ' 个草稿');
  };

  /* 导出选中的若干草稿为一个草稿库文件（草稿库多选批量导出用） */
  exporter.exportDraftsSubset = function (entries) {
    if (!entries || !entries.length) return;
    var drafts = entries.map(function (d) {
      return {
        id: d.id,
        name: d.name,
        createdAt: d.createdAt,
        updatedAt: d.updatedAt,
        doc: App.model.serialize(d.doc)
      };
    });
    var out = {
      kind: 'library',
      version: 1,
      app: 'infinite-canvas-prototype',
      exportedAt: new Date().toISOString(),
      activeId: drafts[0].id,
      drafts: drafts
    };
    App.storage.downloadText(
      '草稿库-' + drafts.length + '个-' + App.fileStamp() + '.json',
      JSON.stringify(out, null, 2),
      'application/json;charset=utf-8'
    );
    App.toast('已导出 ' + drafts.length + ' 个草稿');
  };

  /* 导出指定页面为单页 JSON 草稿（页面多选批量导出用） */
  exporter.exportJSONForPage = function (page) {
    if (!page) return;
    var doc = App.state.doc;
    var single = {
      version: App.model.SCHEMA_VERSION,
      app: 'infinite-canvas-prototype',
      exportedAt: new Date().toISOString(),
      pages: App.model.serialize(doc).pages.filter(function (p) {
        return p.id === page.id;
      })
    };
    App.storage.downloadText(
      '草稿-' + page.name + '-' + App.fileStamp() + '.json',
      JSON.stringify(single, null, 2),
      'application/json;charset=utf-8'
    );
  };
})(window);
