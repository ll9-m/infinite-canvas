/* app.js — 应用装配：状态、命令、工具条、页面列表、属性面板、快捷键接线 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- 全局状态 ---------- */

  App.state = {
    doc: null,
    drafts: [],          /* 草稿库：数量不设上限 */
    draftId: null,       /* 当前草稿 id */
    currentPageId: null,
    selection: [],
    selectionFromDraw: false, /* 当前选中是否来自「刚画完自动选中」 */
    group: null,          /* 组合：被冻结在一起的一组元素 id */
    anchorEdit: null,     /* 锚点编辑：正在编辑锚点的形状 id */
    activeTool: 'select',
    penType: 'hard',
    penColor: '#7C3AED',
    penWidth: 4,
    shapeKind: 'rect',
    shapeFill: 'rgba(124,58,237,0.16)',
    pendingImagePos: null,
    toolbarStyle: 'bar',
    gridOn: true,
    snapOn: true,
    minimapOn: false,
    theme: 'dark'
  };


  App.el = {};   /* DOM 引用（各模块共用） */
  var toastTimer = null;

  /* ---------- 工具函数 ---------- */

  App.fileStamp = function () {
    var d = new Date();
    function p(n) {
      return String(n).padStart(2, '0');
    }
    return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + '-' + p(d.getHours()) + p(d.getMinutes());
  };

  App.toast = function (message, isError) {
    if (!App.el.toast) return;
    App.el.toast.textContent = message;
    App.el.toast.classList.toggle('is-error', !!isError);
    App.el.toast.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      App.el.toast.hidden = true;
    }, isError ? 6000 : 2600);
  };

  App.setStatusError = function (message) {
    if (App.el.stSave) {
      App.el.stSave.textContent = message;
      App.el.stSave.style.color = 'var(--color-danger)';
    }
  };

  /* ---------- 变更通知 ---------- */

  App.onViewportChanged = function () {
    App.render.request();
    App.overlay.sync();
    App.minimap.refresh();
    App.updateZoomUI();
  };

  App.onSelectionChanged = function () {
    App.render.request();
    App.overlay.sync();
    /* 面板结构不变时只更新数值，避免重建 DOM 导致输入框失焦 */
    App.syncInspector();
    App.updateStatus();
  };

  /* 几何变化（拖动 / 缩放过程中的中间态）：
     只刷新渲染与面板数值，不重建面板 DOM，避免输入框失焦与多余历史记录 */
  App.onGeometryChanged = function () {
    App.syncConnectorEndpoints();
    App.render.request();
    App.overlay.sync();
    App.updateInspectorValues();
  };

  App.onDocumentChanged = function () {
    /* 撤销 / 导入 / 删除页面后当前页 id 可能指向已不存在的页面（状态栏会显示「第 0 页」），
       在这里统一校正，不必逐个命令补。 */
    if (App.state.doc && App.ensureCurrentPage) {
      App.ensureCurrentPage(App.state.doc, App.state.currentPageId);
    }
    /* 撤销/重做可能使选中的对象失效，先清理无效选中，
       避免属性面板与几何计算拿到空引用。 */
    pruneSelection();
    /* 组合成员被删除 / 撤销后同步清理，避免选中集里混入已不存在的对象 */
    if (App.interaction.pruneGroup) App.interaction.pruneGroup();
    App.syncConnectorEndpoints();
    App.render.request();
    App.overlay.sync();
    App.minimap.refresh();
    /* 面板结构不变时只更新数值，避免重建 DOM 导致输入框失焦 */
    App.syncInspector();
    App.updateStatus();
    App.renderPageStrip();

    /* 当前文档可能被整体替换（新草稿 / 导入）：写回当前草稿条目。
       这只是内存同步，草稿库的复制 / 导出 / 缩略图都依赖它，与是否自动保存无关。 */
    App.draft.syncDoc();

    /* 自动保存可在设置中关闭 */
    if (!App.settings || App.settings.get('autoSave')) {
      /* 整库保存：草稿数量不设上限，全部草稿一起落盘 */
      App.storage.scheduleSave(function () {
        return App.draft.payload();
      });
    }
  };

  /* 移除当前页中已不存在的选中 id */
  function pruneSelection() {
    if (!App.state.selection.length) return;
    var page = App.currentPage();
    if (!page) {
      App.state.selection = [];
      return;
    }
    App.state.selection = App.state.selection.filter(function (id) {
      return !!App.model.findInPage(page, id);
    });
  }

  /* ---------- 命令 ---------- */

  function currentPage() {
    return App.model.currentPage(App.state.doc, App.state.currentPageId);
  }

  App.currentPage = currentPage;
  /* ---------- 拖拽图片 / 粘贴 ---------- */

  function bindGlobalEvents() {
    App.el.stage.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
    });
    App.el.stage.addEventListener('drop', function (e) {
      e.preventDefault();
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      var svgFiles = [];
      var jsonFiles = [];
      for (var i = 0; i < files.length; i++) {
        var f = files[i];
        if (/^image\/svg\+xml$/i.test(f.type) || /\.svg$/i.test(f.name)) {
          svgFiles.push(f);
        } else if (/^image\//.test(f.type)) {
          App.insertImageFile(f);
        } else if (/json$/i.test(f.name)) {
          jsonFiles.push(f);
        }
      }
      if (svgFiles.length) {
        App.svgImport.importFiles(svgFiles, App.currentPage()).then(function (res) {
          App.onDocumentChanged();
          App.toast(res.imported ? '已导入 ' + res.imported + ' 个 SVG 文件' : (res.errors[0] || 'SVG 导入失败'),
            res.imported === 0);
        });
      }
      if (jsonFiles.length) App.importJSONFiles(jsonFiles);
    });

    document.addEventListener('paste', function (e) {
      var target = e.target;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) {
        return;
      }
      var items = e.clipboardData && e.clipboardData.items;
      if (!items) return;
      for (var i = 0; i < items.length; i++) {
        if (items[i].type && items[i].type.indexOf('image/') === 0) {
          var file = items[i].getAsFile();
          if (file) {
            e.preventDefault();
            App.insertImageFile(file);
            return;
          }
        }
      }
    });

    global.addEventListener('resize', function () {
      App.render.resize();
      App.overlay.sync();
    });

    /* 画布容器尺寸变化时同步 backing store。
       若 CSS 尺寸与 canvas.width/height 不一致，画面会被拉伸，
       导致「按下位置」与实际绘制坐标错位。 */
    if (typeof global.ResizeObserver === 'function' && App.el.stage) {
      var resizeObserver = new global.ResizeObserver(function () {
        App.render.resize();
        App.overlay.sync();
      });
      resizeObserver.observe(App.el.stage);
    }
  }

  /* ---------- 启动 ---------- */

  App.init = function () {
    App.el.canvas = App.$('canvas');
    App.el.stage = App.$('stage');
    App.el.workspace = App.$('workspace');
    App.el.overlay = App.$('overlay');
    App.el.pageStrip = App.$('page-strip');
    App.el.inspector = App.$('inspector');
    App.el.toast = App.$('toast');
    App.el.zoomInput = App.$('zoom-input');
    App.el.stPages = App.$('st-pages');
    App.el.stSelection = App.$('st-selection');
    App.el.stZoom = App.$('st-zoom');
    App.el.stSave = App.$('st-save');
    App.el.stageHint = App.$('stage-hint');
    App.el.jsonInput = App.$('json-input');
    App.el.svgInput = App.$('svg-input');
    App.el.imageInput = App.$('image-input');
    App.el.pageBatch = App.$('page-batch');
    App.el.pageBatchCount = App.$('page-batch-count');
    App.el.minimap = App.$('minimap');
    App.el.radialToolbar = App.$('radial-toolbar');
    App.el.stInspector = App.$('st-inspector');
    App.el.draftSwitch = App.$('draft-switch');
    App.el.draftName = App.$('draft-name');

    /* 草稿库：等存储后端就绪后再恢复（IndexedDB / 本地文件夹需要异步） */

    App.render.init(App.el.canvas);
    App.overlay.init(App.el.overlay);
    App.tools.init(App.el.canvas);
    App.keyboard.init();
    App.minimap.init(App.$('minimap-canvas'));
    App.tooltip.init();

    /* 草稿库数据稍后由 storage.init() 恢复；先用空文档占位，
       避免异步恢复期间有模块访问到 null 文档 */
    App.state.doc = App.model.createDoc();
    App.state.currentPageId = App.state.doc.pages[0].id;

    /* 设置：应用已保存的偏好（主题 / 工具栏样式 / 面板收起等） */
    App.settings.applyAll();
    /* 恢复画笔与形状偏好（在生成工具条之前，控件要按这些值初始化） */
    App.settings.syncToolState();
    App.setToolbarStyle(App.settings.get('toolbarStyle'));
    App.radialToolbar.init();

    App.overlay.setChangeHandler(function (id, value, original) {
      var e = App.model.findElement(App.state.doc, id);
      if (!e) return;
      /* 实时预览已改写了 e.text，撤销需回到打开编辑框时的原始内容 */
      var old = original !== undefined ? original : App.overlay.originalText();
      if (old === value) {
        App.onDocumentChanged();
        return;
      }
      App.history.execute({
        label: '编辑内容',
        apply: function () {
          e.text = value;
        },
        revert: function () {
          e.text = old;
        }
      });
      App.onDocumentChanged();
    });

    /* 编辑过程中的实时预览：只更新渲染与缩略图，不写历史、不落盘，
       待提交（回车或失焦）时再生成一条完整的撤销记录。 */
    App.onEditorPreview = function (id, text) {
      App.render.request();
      App.renderPageStrip();
    };

    App.renderToolbar();
    App.bindToolbar();
    if (App.applyZoomLimits) App.applyZoomLimits();
    App.initInspector();
    bindGlobalEvents();

    App.storage.onStatus = function (text, isError) {
      if (!App.el.stSave) return;
      App.el.stSave.textContent = text;
      App.el.stSave.style.color = isError ? 'var(--color-danger)' : '';
    };

    /* 离线缓存：注册 Service Worker（需安全上下文，不可用时静默跳过） */
    if (App.pwa) {
      App.pwa.register();
      App.pwa.startupCheck();
    }

    /* 存储后端就绪 → 恢复草稿库 → 首次渲染 */
    App.storage.init().then(function () {
      App.draft.init();
      App.setTool('select');
      App.updateHint();
      App.onDocumentChanged();
      App.updateHistoryUI();
      App.render.resize();

      /* 首帧后隐藏提示条 */
      setTimeout(function () {
        if (App.el.stageHint) App.el.stageHint.hidden = true;
      }, 4000);
    }).catch(function (err) {
      App.toast('存储初始化失败：' + (err && err.message ? err.message : '未知错误'), true);
      App.draft.init();
      App.setTool('select');
      App.updateHint();
      App.onDocumentChanged();
      App.render.resize();
    });
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', App.init);
  } else {
    App.init();
  }
})(window);
