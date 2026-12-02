# NexFilm 增强版

增强版以官方 v1.2.2 的 `1c52ec7ed426cbd1c69eeea0162b4ec06a2636a6` 为基线，继承 GPL-3.0-only 许可。独立安装包使用 **NexFilm Engine Enhanced** 名称，与原版共用已有资料库。原版重新保存照片时会丢弃这次新增的编辑字段。后续编辑请使用增强版。

## 在冲印界面操作

1. 打开照片后保存胶片范围。在「RAW 镜头校正」中查看 EXIF、匹配状态和可用校正。勾选「使用镜头配置」并应用。机身和镜头支持手选，焦距、光圈和对焦距离可以补填。选择 Lensfun XML 可导入配置，应用时读取所选文件。
2. 在「片基取样」中切到「完整负片」，用吸管或框选取样。即使已裁切或旋转，也可以选择完整画面外的未曝光片基。取样成功后返回正片。锁定可防止再次取样覆盖这个值，恢复自动可清除样本。
3. 在「三段色彩平衡」中选择暗部、中间调或高光。用图上的中心点和左右柄调整范围，也可以直接输入数值。双击曲线恢复当前段。打开「显示影响区域」可看当前段实际使用的权重。调整三组 RGB/CMY 滑块时可以保留原有亮度。
4. 在「同步冲印设置」中选择片基、镜头、三段色彩或胶片范围。精确片基同步要求源照片已锁定，目标照片同卷且可核对相同机身、镜头、焦距、光圈、ISO、快门和镜头校正配置。确认同步前仍需判断翻拍灯板是否一致。

## 实现位置

| 功能 | 代码入口和处理顺序 |
| --- | --- |
| 镜头校正 | `src/lens_correction.rs` 查 Lensfun 配置并在线性源图上校正。预览在制作传输纹理前处理，批量导出和接触印样在正片渲染前处理。畸变和色差合成坐标后做一次重采样。 |
| 片基 | `src/film_base_sample.rs` 在后端线性代理上做区域中位数和有效性检查。`src/commands.rs` 保留自动反相的曝光基准，把采样密度与原有黑点相比，限制每个通道的色偏调整，再平移该通道的黑白端点。旧版兼容路径使用其现有线性 RGB 基准，原生相机路径使用相机 RGB。 |
| 三段校色 | `src/tonal_balance.rs` 和 `ui/main.js` 在点曲线之前处理。Range 横轴是正片 sRGB 线性亮度经 sRGB 编码后映射的 0–100，纵轴是归一化权重百分数。三条平滑权重共用同一亮度，合成对数 RGB 增益。直方图和灰度蒙版取自这个渲染位置。全部滑块为零时旁路。 |
| 保存与同步 | `src/app_state.rs` 为旧记录补默认值。`src/batch_settings.rs` 在同一事务中更新目标照片参数，保留原图。 |
| Windows 打包 | `tauri.enhanced.conf.json` 为独立安装包设置名称和标识。增强版关闭官方更新通道，安装包附带 Lensfun 许可。 |

Lensfun 使用纯 Rust 的 0.7.0 版，附带校准库。源代码和数据许可随包提供。 [Lensfun Rust 实现](https://github.com/vdavid/lensfun-rs)

## 使用边界

- Capture Corrected 平场路径及已应用内嵌 OpcodeList2 的线性 DNG 会停用外部配置。暗角校正需要有效的光圈和对焦距离。
- Lensfun 配置来自数据库插值。近摄翻拍的实际暗角和色差仍需在对应镜头、光圈、对焦距离和灯板上验证。
- 交付测试使用独立资料库、合成负片和公开相机 RAW。真实胶卷的片基取样、整卷色差和 Negative Lab Pro 对照仍需用户自己的翻拍素材。
- Windows 安装包为本地未签名构建。源码按 Windows x64 验证，macOS 构建与运行未在本机验证。

## 复现

在 MSVC x64、Windows SDK、Rust、Node.js 和 WebView2 可用的环境中运行。

```powershell
cargo fmt --check
cargo test --locked --lib
node --test ui/*.test.js
$candidate = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (Test-Path $candidate) { $env:EDGE_PATH = $candidate }
foreach ($test in Get-ChildItem scripts/verify-*.cjs) { node $test.FullName }
cargo tauri build --ci --no-sign --bundles nsis --config tauri.enhanced.conf.json -- --locked
```

实际桌面测试启动独立数据目录，创建两张合成负片。可以传入任意数量的相机 RAW。下面的命令使用本次下载的两张样本。测试报告和样本输出写入 `target/negative-workflow-smoke/`。公开验证样本源自 raw.pixls.us，编号 983 和 2414，许可为 CC0。 [RAW 样本目录](https://raw.pixls.us/)

```powershell
npm.cmd install --prefix target/toolchain/e2e playwright-core
$env:NODE_PATH = "$PWD\target\toolchain\e2e\node_modules"
node scripts/smoke-negative-workflow.cjs target/release/nexfilm_engine.exe target/workflow-check/canon-5d-iv.CR2 target/workflow-check/sony-a7iii.ARW
```

## 验证记录

2026 年 12 月 2 日，在 Windows 11 25H2（26200.9974）上测试最终 NSIS 安装包解出的程序。WebView2 使用 RTX 5060 Ti 和 Direct3D 11。主进程峰值工作集约 987 MiB，未计入 WebView2 子进程。

| 验证项 | 结果 |
| --- | --- |
| 原版 v1.2.2 | 原生构建成功，491 个 Rust 用例通过，31 个跳过。 |
| 增强版 | 499 个 Rust 用例通过，31 个跳过。37 个 Node 用例、19 个前端和浏览器验证脚本通过。 |
| 合成负片 | 裁切和旋转后框选片基，验证锁定、Range 拖动、非零高光 RGB 校色、蒙版、撤销重做、同步和重开。预览与 TIFF 在 5 个采样点的 RGB 最大差为 1/255。 |
| Canon EOS 5D Mark IV | EXIF 仅记录 24–70mm，保留未匹配状态。初次预览 689 ms。6744 × 4502 的 16 位 TIFF 导出 7.18 s。 |
| Sony α7 III | 对 FE 16–35mm F2.8 GM 自动匹配畸变和横向色差配置。应用后代理像素发生变化。初次预览 256 ms。6024 × 4024 的 16 位 TIFF 导出 6.60 s。 |

两张原始 RAW 的 SHA-256 在测试前后相同。用合成均匀场验证了暗角增益方向。表中耗时为本机一次运行。原版与增强版链接时均出现 LibRaw 的 LNK4217 警告，程序和测试链接完成。

- 桌面验收记录为 `target/negative-workflow-smoke/run-tQSDHN/report.json`。
- 第一版 NSIS 安装包的 SHA-256 为 `0F3FF4B1C79AE2AEF0E3C1B2862FAC056060338FA92066FB10E19FA4006C9AF3`。

## 片基和滑条修订

片基取样保留自动反相的曝光基准，只把样本用于色偏微调。校正在自动黑白点的同一密度空间计算，每个通道的平移量最多为该通道密度范围的 4%。原版界面里的「恢复自动」会取消这项修正。

三段色彩平衡现在复用「观感调整」的滑条行。标签在左上，数值在右上，下方为全宽滑条。可点击数值输入，按 Enter 提交。Range 曲线拖动也会同步更新数值。

修订版通过 500 项 Rust 测试、29 项前端单元测试和 Windows 桌面验收。桌面验证覆盖裁切后取样、Range 拖动、右侧数值编辑、撤销重做、两张 RAW 的 16 位 TIFF 导出与重开。合成负片在同一像素的 RGB 从自动的 130 / 168 / 200 调整到手动取样后的 142 / 167 / 189。启用非零校色时，WebGL 预览与 TIFF 的五点最大差仍为 1/255。另用用户截图中的片基 RGB 和密度范围做了回归。截图中的原始负片尚未用于直接复核。

- 桌面验收记录为 `target/negative-workflow-smoke/run-qaDX7r/report.json`。
- 修订版安装包的 SHA-256 为 `8C04D059C2EC9D44D13F6F5D0A460654E6D15A89A3C07F926C16FA0C16B90C7B`。

## 尼康镜头匹配修订

内置 Lensfun 0.7.0 收录 Nikon Z 7II 和 NIKKOR Z MC 105mm f/2.8 VR S。机身匹配现在读取数据库中的原名和别名。应用后可在镜头校正面板看到畸变和横向色差。本次 f/10 的 NEF 缺少对焦距离，暗角校正保持停用。

修订版通过 501 项 Rust 测试和 29 项前端单元测试。实际 Nikon NEF 和 Sony ARW 均自动匹配，应用后预览像素发生变化，原始 RAW 的 SHA-256 一致。Nikon NEF 导出 8288 × 5520 的 16 位 TIFF。

- 桌面验收记录为 `target/negative-workflow-smoke/run-AoQ3ei/report.json`。
- 修订版安装包的 SHA-256 为 `1696E495A7EEA8EE4D75D0E940DF3309F16704B8DA642EE574180B6ACE352BE1`。
