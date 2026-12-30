# PDF.js 定制和升级检查

阅读器基于 [Mozilla PDF.js 6.5.438](https://github.com/mozilla/pdf.js/releases/tag/v6.5.438) 的通用发行包，构建号为 `0a4153349`。使用的压缩包为 `pdfjs-6.5.438-dist.zip`，SHA-256 为 `fcbe9ba21d9911843e3502adc178a7f549a524a4055f887bedc942e5490c6ba1`。

[完整补丁](../patches/pdfjs.patch) 记录相对上游的全部四处文件改动。扩展运行时直接加载仓库内的文件。安装时不需要打补丁。资源筛选、翻译、定位与本地存储逻辑由扩展维护。

| 相对 `vendor/pdfjs/` 的路径 | 集成点 | 回归检查 |
| --- | --- | --- |
| `build/pdf.mjs` | 本地批注的占位记录、编辑器 ID、文字框位置、恢复成功和失败事件、编辑通知、双击与数学字体标记 | 同页多条批注，恢复期间保存、重开、删除和撤销，连续拖选 |
| `build/pdf.worker.mjs` | 输出 TeX 字体信息，保留原文字符流 | 搜索与复制原文，公式的上下标、特殊符号及分数 |
| `web/viewer.html` | 接入阅读器样式、脚本、工具栏、浮窗模板、对照面板与无障碍提示 | 按钮焦点、收起、缩放、分栏、缓存导航 |
| `web/viewer.mjs` | 文本层收尾节点、批注排序时保留焦点、未保存提醒与扩展内文档事件 | 快速选区、卡片按钮、已保存与未保存的退出行为 |

## 同版本重建

从上游发行包解压出原版 `build/` 和 `web/`，放到独立工作目录下的 `vendor/pdfjs/`。将补丁复制到该目录的 `patches/` 下，在工作目录根部运行以下命令。

```sh
git apply --check --directory=vendor/pdfjs patches/pdfjs.patch
git apply --directory=vendor/pdfjs patches/pdfjs.patch
```

在本仓库运行 `node --test tests/pdfjs.test.mjs`。测试将四个定制文件复制到临时目录，反向应用补丁，逐文件校验上游 SHA-256，避免遗漏补丁范围之外的修改。测试不修改工作区，也不访问网络。

## 升级时的核对顺序

1. 获取目标版本官方通用发行包，在独立目录记录版本、构建号和原版校验值。逐项检查上表中的行为。优先使用上游已支持的接口。
2. 核对编辑器创建、存储与卸载顺序。恢复期间必须保留一份可序列化记录，只有确认新编辑器进入存储后才移除占位。恢复失败时保留原记录并提示。真实用户删除仍应生效。核对 `pdfselannotationschanged`、`pdfselannotationrestored`、`pdfselannotationrestorefailed` 与 `annotations.js` 一致。
3. 审核四个文件的差异，重新生成补丁及测试内的上游校验值。保留发行许可，检查 worker、字体、页面模板和本地化资源是否匹配。
4. 执行 [开发与测试](../README.md#开发与测试) 中的单元测试和浏览器回归。另用实际 PDF 检查划词、单页对照、原表与原式、批注编辑及重开，确认阅读位置与高亮对应。
