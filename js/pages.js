/* pages.js — 页面管理：多页、缩略图、多选与拖拽排序 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* 保证当前页 id 在撤销 / 重做后始终指向一个存在的页面。
     preferredId 若存在则用它，否则回落到首页 —— 避免状态栏出现
     「第 0 / N 页」以及页面列表没有任何高亮。 */
  function ensureCurrentPage(doc, preferredId) {
    if (preferredId && App.model.findPage(doc, preferredId)) {
      App.state.currentPageId = preferredId;
      return;
    }
    App.state.currentPageId = doc.pages[0] ? doc.pages[0].id : null;
  }

  /* 供其它模块（撤销导入、统一的变更通知）复用 */
  App.ensureCurrentPage = ensureCurrentPage;

  /* ---------- 页面管理 ---------- */

  App.addPage = function () {
    var doc = App.state.doc;
    var page = App.model.createPage('页面 ' + (doc.pages.length + 1));
    var index = doc.pages.indexOf(App.currentPage());
    var insertAt = index >= 0 ? index + 1 : doc.pages.length;
    var prevPageId = App.state.currentPageId;

    App.history.execute({
      label: '新建页面',
      apply: function () {
        doc.pages.splice(insertAt, 0, page);
        App.state.currentPageId = page.id;
      },
      revert: function () {
        var i = doc.pages.indexOf(page);
        if (i >= 0) doc.pages.splice(i, 1);
        /* 撤销新建后当前页若仍指向被移除的新页，回退到之前的页面 */
        ensureCurrentPage(doc, App.state.currentPageId === page.id ? prevPageId : App.state.currentPageId);
      }
    });

    App.state.currentPageId = page.id;
    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已新建页面');
  };

  App.removePage = function (pageId) {
    var doc = App.state.doc;
    if (doc.pages.length <= 1) {
      App.toast('至少保留一个页面', true);
      return;
    }
    var page = App.model.findPage(doc, pageId);
    if (!page) return;
    var index = doc.pages.indexOf(page);
    var prevPageId = App.state.currentPageId;

    App.history.execute({
      label: '删除页面',
      apply: function () {
        var i = doc.pages.indexOf(page);
        if (i >= 0) doc.pages.splice(i, 1);
        if (App.state.currentPageId === pageId) {
          App.state.currentPageId = doc.pages[Math.max(0, i - 1)].id;
        }
        ensureCurrentPage(doc, App.state.currentPageId);
      },
      revert: function () {
        doc.pages.splice(index, 0, page);
        ensureCurrentPage(doc, prevPageId);
      }
    });

    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除页面');
  };

  App.renamePage = function (pageId, name) {
    var page = App.model.findPage(App.state.doc, pageId);
    if (!page) return;
    var old = page.name;
    if (old === name) return;
    App.history.execute({
      label: '重命名页面',
      apply: function () {
        page.name = name;
      },
      revert: function () {
        page.name = old;
      }
    });
    App.onDocumentChanged();
  };

  App.switchPage = function (pageId) {
    if (App.state.currentPageId === pageId) return;
    App.state.currentPageId = pageId;
    App.state.selection = [];
    App.overlay.closeEditor();
    App.render.overlay.marquee = null;
    App.render.overlay.guides = [];
    App.onDocumentChanged();
  };

  /* ---------- 页面列表渲染 ---------- */

  function renderThumb(canvasEl, page) {
    var ctx = canvasEl.getContext('2d');
    var rect = canvasEl.getBoundingClientRect();
    var w = Math.max(1, Math.round(rect.width));
    var h = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(2, global.devicePixelRatio || 1);
    canvasEl.width = w * dpr;
    canvasEl.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = App.render.canvasBackground();
    ctx.fillRect(0, 0, w, h);

    var ids = page.elements.map(function (e) {
      return e.id;
    });
    var box = App.model.boundsOf(page, ids);
    if (!box || !box.w || !box.h) return;

    var scale = Math.min(w / box.w, h / box.h) * 0.92;
    ctx.save();
    ctx.translate((w - box.w * scale) / 2 - box.x * scale, (h - box.h * scale) / 2 - box.y * scale);
    ctx.scale(scale, scale);
    App.render.drawPageTo(ctx, page, { scale: 1, offsetX: 0, offsetY: 0 });
    ctx.restore();
  }

  /* 供草稿库面板复用的页面缩略图渲染 */
  App.renderThumb = renderThumb;

  /* ---------- 页面列表：多选 + 长按拖拽排序 ---------- */

  var pageSelection = [];        /* 多选模式下选中的页面 id */
  var multiSelectMode = false;
  var dragState = null;          /* 拖拽排序状态 */

  App.pageSelection = function () {
    return pageSelection.slice();
  };

  App.isMultiSelectMode = function () {
    return multiSelectMode;
  };

  App.setMultiSelectMode = function (on) {
    multiSelectMode = !!on;
    if (!multiSelectMode) pageSelection = [];
    var panel = document.querySelector('.page-panel');
    if (panel) panel.classList.toggle('is-multi', multiSelectMode);
    var btn = document.querySelector('[data-action="page-select-mode"]');
    if (btn) btn.setAttribute('aria-pressed', multiSelectMode ? 'true' : 'false');
    updatePageBatchBar();
    renderPageStrip();
  };

  App.togglePageSelected = function (pageId, additive) {
    var idx = pageSelection.indexOf(pageId);
    if (idx >= 0) {
      /* 已选中 → 取消选中 */
      pageSelection.splice(idx, 1);
    } else {
      /* 未选中 → 加入。additive 为真时保留已有选中，
         否则先清空（用于「只选这一个」的语义）。 */
      if (!additive) pageSelection = [];
      pageSelection.push(pageId);
    }
    updatePageBatchBar();
    renderPageStrip();
  };

  function updatePageBatchBar() {
    if (!App.el.pageBatch) return;
    var n = pageSelection.length;
    if (App.el.pageBatchCount) App.el.pageBatchCount.textContent = '已选 ' + n + ' 页';
    App.el.pageBatch.hidden = !multiSelectMode || n === 0;
  }

  /* 删除所选页面 */
  App.deleteSelectedPages = function () {
    if (!pageSelection.length) {
      App.toast('请先选择要删除的页面');
      return;
    }
    var doc = App.state.doc;
    var prevPageId = App.state.currentPageId;
    var ids = pageSelection.slice();
    var removed = ids.map(function (id) {
      var i = doc.pages.findIndex(function (p) {
        return p.id === id;
      });
      return i >= 0 ? { page: doc.pages[i], index: i } : null;
    }).filter(Boolean).sort(function (a, b) {
      return a.index - b.index;
    });

    if (!removed.length) return;
    if (doc.pages.length - removed.length < 1) {
      App.toast('至少保留一个页面', true);
      return;
    }

    App.history.execute({
      label: '删除 ' + removed.length + ' 个页面',
      apply: function () {
        doc.pages = doc.pages.filter(function (p) {
          return ids.indexOf(p.id) === -1;
        });
        ensureCurrentPage(doc, ids.indexOf(App.state.currentPageId) >= 0 ? null : App.state.currentPageId);
      },
      revert: function () {
        removed.forEach(function (r) {
          doc.pages.splice(Math.min(r.index, doc.pages.length), 0, r.page);
        });
        ensureCurrentPage(doc, prevPageId);
      }
    });

    pageSelection = [];
    updatePageBatchBar();
    App.state.selection = [];
    App.onDocumentChanged();
    App.toast('已删除 ' + removed.length + ' 个页面');
  };

  /* 导出所选页面为独立文件：先选择格式（JSON 草稿 / SVG 矢量图） */
  App.exportSelectedPages = function () {
    if (!pageSelection.length) {
      App.toast('请先选择要导出的页面');
      return;
    }
    var doc = App.state.doc;
    var pages = pageSelection.map(function (id) {
      return App.model.findPage(doc, id);
    }).filter(Boolean);

    if (!pages.length) return;

    App.dialog.choose({
      title: '导出所选页面',
      message: '共 ' + pages.length + ' 个页面，每个页面会导出为独立文件。选择导出格式：',
      width: '440px',
      actions: [
        { label: 'JSON 草稿', value: 'json', primary: true },
        { label: 'SVG 矢量图', value: 'svg' }
      ]
    }).then(function (format) {
      if (!format) return;
      pages.forEach(function (page, i) {
        /* 稍作延时，避免浏览器拦截连续下载 */
        setTimeout(function () {
          if (format === 'svg') App.exporter.exportSVGForPage(page);
          else App.exporter.exportJSONForPage(page);
        }, i * 150);
      });
      App.toast('正在导出 ' + pages.length + ' 个 ' + (format === 'svg' ? 'SVG' : 'JSON') + ' 文件');
    });
  };

  /* 调整页面顺序 */
  App.reorderPages = function (fromId, toIndex) {
    var doc = App.state.doc;
    var fromIndex = doc.pages.findIndex(function (p) {
      return p.id === fromId;
    });
    if (fromIndex < 0) return;
    var before = doc.pages.slice();
    var moved = doc.pages.splice(fromIndex, 1)[0];
    var target = Math.max(0, Math.min(doc.pages.length, toIndex));
    doc.pages.splice(target, 0, moved);
    var after = doc.pages.slice();

    App.history.execute({
      label: '调整页面顺序',
      apply: function () {
        doc.pages = after.slice();
      },
      revert: function () {
        doc.pages = before.slice();
      }
    });
    App.onDocumentChanged();
  };

  /* ---------- 拖拽排序实现 ---------- */

  function beginPageDrag(pageId, startX, startY, thumbEl) {
    dragState = { pageId: pageId, startX: startX, startY: startY, thumb: thumbEl, moved: false, ghost: null, targetIndex: -1 };
    App.el.pageStrip.classList.add('is-dragging');
    thumbEl.classList.add('is-dragging');
  }

  function updatePageDrag(x, y) {
    if (!dragState) return;
    var ghost = dragState.ghost;
    if (!ghost) {
      ghost = document.createElement('div');
      ghost.className = 'page-drag-ghost';
      var src = dragState.thumb;
      ghost.style.width = src.offsetWidth + 'px';
      ghost.style.height = src.offsetHeight + 'px';
      var canvasEl = src.querySelector('canvas');
      if (canvasEl) {
        var clone = document.createElement('canvas');
        clone.width = canvasEl.width;
        clone.height = canvasEl.height;
        try {
          clone.getContext('2d').drawImage(canvasEl, 0, 0);
        } catch (err) {
          /* 忽略绘制异常 */
        }
        ghost.appendChild(clone);
      }
      document.body.appendChild(ghost);
      dragState.ghost = ghost;
    }
    ghost.style.left = x + 'px';
    ghost.style.top = y + 'px';

    /* 找到插入位置 */
    var thumbs = Array.prototype.slice.call(App.el.pageStrip.querySelectorAll('.page-thumb'));
    var targetIndex = thumbs.length;
    for (var i = 0; i < thumbs.length; i++) {
      var r = thumbs[i].getBoundingClientRect();
      if (y < r.top + r.height / 2) {
        targetIndex = i;
        break;
      }
    }
    if (targetIndex !== dragState.targetIndex) {
      dragState.targetIndex = targetIndex;
      thumbs.forEach(function (t, i) {
        t.classList.toggle('is-drop-target', i === targetIndex);
      });
    }
  }

  function endPageDrag() {
    if (!dragState) return;
    var state = dragState;
    dragState = null;
    App.el.pageStrip.classList.remove('is-dragging');
    if (state.thumb) state.thumb.classList.remove('is-dragging');
    if (state.ghost && state.ghost.parentNode) state.ghost.parentNode.removeChild(state.ghost);
    Array.prototype.forEach.call(App.el.pageStrip.querySelectorAll('.page-thumb'), function (t) {
      t.classList.remove('is-drop-target');
    });
    if (state.moved && state.targetIndex >= 0) {
      App.reorderPages(state.pageId, state.targetIndex);
    }
  }

  function renderPageStrip() {
    if (!App.el.pageStrip) return;    var doc = App.state.doc;
    var existing = App.el.pageStrip.querySelectorAll('.page-thumb');
    var wanted = doc.pages.length;

    /* 数量或页面 id 变化时重建结构。
       缩略图的事件闭包捕获了创建时的页面对象，文档整体替换后必须重建，
       否则选中 / 切换会作用在已不存在的页面上。 */
    var rebuild = existing.length !== wanted;
    if (!rebuild) {
      for (var i = 0; i < wanted; i++) {
        if (existing[i].dataset.pageId !== doc.pages[i].id) {
          rebuild = true;
          break;
        }
      }
    }
    if (rebuild) {
      App.el.pageStrip.innerHTML = '';
      doc.pages.forEach(function (page, index) {
        var thumb = document.createElement('div');
        thumb.className = 'page-thumb';
        thumb.setAttribute('role', 'option');
        thumb.dataset.pageId = page.id;
        thumb.tabIndex = 0;

        var idx = document.createElement('span');
        idx.className = 'page-thumb-index';
        idx.textContent = String(index + 1);
        thumb.appendChild(idx);

        var canvasEl = document.createElement('canvas');
        canvasEl.setAttribute('aria-hidden', 'true');
        thumb.appendChild(canvasEl);

        var name = document.createElement('span');
        name.className = 'page-thumb-name';
        name.textContent = page.name;
        name.title = '双击重命名';
        thumb.appendChild(name);

        var check = document.createElement('span');
        check.className = 'page-thumb-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = '✓';
        thumb.appendChild(check);

        var actions = document.createElement('div');
        actions.className = 'page-thumb-actions';
        var del = document.createElement('button');
        del.type = 'button';
        del.className = 'tb-btn tb-btn-danger';
        del.setAttribute('aria-label', '删除页面 ' + page.name);
        del.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 4h4M6 7l1 13h10l1-13M10 11v6M14 11v6"></path></svg>';
        del.addEventListener('click', function (e) {
          e.stopPropagation();
          App.removePage(page.id);
        });
        actions.appendChild(del);
        thumb.appendChild(actions);

        /* 点击：多选模式下切换选中，否则切换当前页 */
        thumb.addEventListener('click', function (e) {
          if (dragState && dragState.moved) return;
          if (multiSelectMode) {
            /* 多选模式下始终累加切换，便于逐个勾选 */
            App.togglePageSelected(page.id, true);
          } else {
            App.switchPage(page.id);
          }
        });

        /* 长按拖拽排序：pointerdown 起计时，移动超过阈值即判定为拖拽。
           move/up 监听挂在 document 上 —— 若只挂在缩略图上，
           指针移出缩略图后 pointermove 将不再触发，拖拽会中断。 */
        var pressTimer = null;
        var downX = 0;
        var downY = 0;

        function onDocMove(e) {
          if (pressTimer) {
            var dist = Math.hypot(e.clientX - downX, e.clientY - downY);
            if (dist > 8) {
              clearTimeout(pressTimer);
              pressTimer = null;
            }
          }
          if (dragState && dragState.pageId === page.id) {
            dragState.moved = true;
            updatePageDrag(e.clientX, e.clientY);
            e.preventDefault();
          }
        }

        function onDocUp(e) {
          document.removeEventListener('pointermove', onDocMove);
          document.removeEventListener('pointerup', onDocUp);
          document.removeEventListener('pointercancel', onDocUp);
          if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
          }
          if (dragState && dragState.pageId === page.id) {
            e.preventDefault();
            endPageDrag();
          }
        }

        thumb.addEventListener('pointerdown', function (e) {
          if (e.button !== 0) return;
          downX = e.clientX;
          downY = e.clientY;
          document.addEventListener('pointermove', onDocMove);
          document.addEventListener('pointerup', onDocUp);
          document.addEventListener('pointercancel', onDocUp);
          pressTimer = setTimeout(function () {
            pressTimer = null;
            beginPageDrag(page.id, downX, downY, thumb);
            if (navigator.vibrate) navigator.vibrate(15);
          }, 420);
        });

        function cancelPress() {
          if (pressTimer) {
            clearTimeout(pressTimer);
            pressTimer = null;
          }
          document.removeEventListener('pointermove', onDocMove);
          document.removeEventListener('pointerup', onDocUp);
          document.removeEventListener('pointercancel', onDocUp);
        }

        thumb.addEventListener('pointercancel', function () {
          cancelPress();
          endPageDrag();
        });

        thumb.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            if (multiSelectMode) App.togglePageSelected(page.id, e.ctrlKey || e.metaKey);
            else App.switchPage(page.id);
          }
          /* 键盘排序：Alt+上下移动当前页 */
          if (e.altKey && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
            e.preventDefault();
            var idx = doc.pages.findIndex(function (p) {
              return p.id === page.id;
            });
            var to = e.key === 'ArrowUp' ? idx - 1 : idx + 1;
            if (to >= 0 && to < doc.pages.length) App.reorderPages(page.id, to);
          }
        });
        name.addEventListener('dblclick', function (e) {
          e.stopPropagation();
          name.contentEditable = 'true';
          name.focus();
          document.execCommand('selectAll');
        });
        name.addEventListener('blur', function () {
          if (name.contentEditable === 'true') {
            name.contentEditable = 'false';
            var v = name.textContent.trim();
            if (v) App.renamePage(page.id, v);
            else name.textContent = page.name;
          }
        });
        name.addEventListener('keydown', function (e) {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.preventDefault();
            name.blur();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            name.textContent = page.name;
            name.blur();
          }
        });

        App.el.pageStrip.appendChild(thumb);
      });
    }

    /* 更新状态与缩略图 */
    var thumbs = App.el.pageStrip.querySelectorAll('.page-thumb');
    Array.prototype.forEach.call(thumbs, function (thumb, index) {
      var page = doc.pages[index];
      if (!page) return;
      var isCurrent = page.id === App.state.currentPageId;
      var isChecked = pageSelection.indexOf(page.id) >= 0;
      thumb.setAttribute('aria-selected', isChecked ? 'true' : 'false');
      thumb.classList.toggle('is-checked', isChecked);
      /* 多选模式下，当前页用另一种视觉标记（左侧竖条） */
      thumb.style.boxShadow = isChecked
        ? '0 0 0 1px var(--color-primary)'
        : (isCurrent ? '0 0 0 1px var(--color-primary)' : '');
      var nameEl = thumb.querySelector('.page-thumb-name');
      if (nameEl && nameEl.contentEditable !== 'true' && nameEl.textContent !== page.name) {
        nameEl.textContent = page.name;
      }
      var idxEl = thumb.querySelector('.page-thumb-index');
      if (idxEl) idxEl.textContent = String(index + 1);
      var canvasEl = thumb.querySelector('canvas');
      if (canvasEl) renderThumb(canvasEl, page);
    });

    updatePageBatchBar();
  }

  /* 供设置模块在主题变化时重绘缩略图 */
  App.renderPageStrip = renderPageStrip;

})(window);
