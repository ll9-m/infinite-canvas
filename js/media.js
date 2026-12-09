/* media.js — 图片插入 */
(function (global) {
  'use strict';

  var App = global.App || (global.App = {});

  /* ---------- 图片插入 ---------- */

  /* 记录待插入位置，图片选择完成后据此落图 */
  function insertImageData(dataUrl, width, height, name) {
    var vp = App.viewport;
    var pos = App.state.pendingImagePos;
    if (!pos) {
      pos = vp.toWorld(vp.width / 2, vp.height / 2);
    }
    App.state.pendingImagePos = null;

    var maxW = 360;
    var ratio = width && height ? width / height : 1;
    var w = Math.min(maxW, width || maxW);
    var h = w / ratio;

    var img = App.model.create('image', {
      x: pos.x - w / 2,
      y: pos.y - h / 2,
      w: w,
      h: h,
      dataUrl: dataUrl,
      name: name || 'image'
    });
    App.addElement(img);
  }

  /* 请求选择图片文件；可选传入期望落图的世界坐标 */
  App.pickImageAt = function (wx, wy) {
    App.state.pendingImagePos = (wx !== undefined && wy !== undefined)
      ? { x: wx, y: wy }
      : null;
    if (App.el.imageInput) App.el.imageInput.click();
  };

  App.insertImageFile = function (file) {
    App.storage.readImageAsDataUrl(file, 2 * 1024 * 1024).then(function (res) {
      insertImageData(res.dataUrl, res.width, res.height, res.name);
      App.toast('已插入图片');
    }).catch(function (err) {
      App.state.pendingImagePos = null;
      App.toast(err.message || '插入图片失败', true);
    });
  };

})(window);
