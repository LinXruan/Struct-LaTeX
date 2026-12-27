# PLAN 101 — 统一多行闭合定界符换行保护与可视化停靠点/选区空白等价区间模型

日期：2026-12-27

## 1. 需求与根因

针对用户反馈的所见即所得 `\begin{cases}` 光标左偏问题与 GitHub Issue #5（`\begin{align}` 光标左偏 + `Backspace` 吃掉 `\end{align}` 前换行导致源码粘连成 `&12345678\end{align}`），排查出同一链路上的两层底层根因及多项同类连锁问题：

1. **解析层闭合换行保护仅覆及根级 `$$`，未覆盖多行环境/括号闭合定界符**：
   - `src/parser/builder.ts` 中 `protectFinalNewline` 仅在 `frame.parent === undefined && i + 1 === frame.endIdx` 时生效；进入 `\begin{cases}\n...\n\end{cases}`、`\begin{align}\n...\n\end{align}`、`\begin{bmatrix}\n...\n\end{bmatrix}` 等内部槽位后，最后一个实体会直接吸收闭合定界符 `\end{...}` 所在行的前导 `\n`（及闭合行缩进）。
   - 连锁后果：
     - Issue #5：`&123456789|\n\end{align}` 按 `Backspace` 时 `9.to` 包含 `\n`，触发结构化删除把 `9\n` 一并删掉，源码塌成 `&12345678\end{align}`；选中末字符删除同样吃掉 `\n`。
     - 空多行环境（如 `\begin{align}\n\n\end{align}`）：`bracketBuilders.ts` 中 `createSlotDraft` 将全部 `\n\n` 跳入 `slot.bodyFrom`，导致点击占位符或 `Tab` 步入后光标落到 `\begin{align}\n\n|\end{align}`，键入内容直接与 `\end{align}` 粘连并多出空行。
     - 非空多行环境末尾点击/`Tab` 落点在 `\n` 之后，续打或按 `Enter` 会把新内容/新 `\\` 落到 `\end{align}` 同行。
2. **视觉层停靠点与选区边界采用「单点纯数值最近距离」，未建模数学模式不可见空白等价区间**：
   - 即使保护了多行闭合 `\n`，凡光标停留在对象尾随空格 `[obj.coreTo, obj.to]`、槽位前导空白 `[slot.openCoreTo, slot.bodyFrom)`、不可见修饰符（`\limits` / `\color{...}` / `\hline`）或注释间隔内的场景，仍会全面触发偏左错位与交互故障：
     - **大量内置规则首字符即偏左**：行内压平的 `\begin{cases} c| \end{cases}`、`mb22`/`mata`/`dmat` 首格 `c| & `、`lm=` `x| \to `、`;<`/`flr`/`cel`/`nrm`/`lv2`/`nvp` `\langle x| \rangle` 等；
     - **选区替换立即偏左**：`$x + y$` 选中 `x` 键入 `a` 后 `resolveSelectionReplaceSpan` 保留分隔空格形成 `$a| + y$`，光标立刻渲染为 `#a + y`，续打渲染为 `ab#c + y`；
     - **多空白字符严格偏左**：若尾随空白长度 ≥2（如 `c|  & `、`c|  \n`），左侧距离 `1` 严格小于右侧距离 `≥2`，单纯将 `<` 改为 `<=` 亦无法修复；
     - **前导空白越界吸附**：`(|  )` 吸附到左括号外 `#( )`，`\frac{a}{|   }` 吸附回分子 `a#`；
     - **不可见修饰符与注释误吸附**：`\sum|\limits_{i}^{n}` 吸附到 `#\sum`，`a % c\n |b` 吸附到 `b#`；
     - **连锁键盘/选区异常**：`VisualNavigator.moveHorizontal` 按 `offset > relPos` 查找导致空 `cases`/`mb22` 及 `c| ` 处 `ArrowRight` 空转吞键；`selectionCommands.ts` 的 `findNearestBoundaryIdx` 平局左偏导致 `Shift+←` 越级选整块或一次选两字、`Shift+→` 向右反选；`selectionModel.ts` 的 `findContainerPath` 漏判 `[openCoreTo, bodyFrom)` 前导空白；`deleteResolver.ts` 的 `resolveForwardStructuralDelete` 在 `$a| + y$` 处无法跨过不可见空格删除 `+`。

---

## 2. 目标语义与方案

遵循「纯粹对象与零特例」「分层解耦」「单一真相源」「单文件 ≤300 行」原则，从解析层与视觉/选区层协同根治：

### 2.1 解析层：统一非文本容器闭合行换行保护（零特例）
- **`src/parser/objectFactory.ts`**：抽离共享纯函数 `resolveTrailingSpaceEnd(tok, protectFinalNewline)` 与 `hasLineBreakInSlice(text, len)`，统一保护任意闭合定界符（`$$`/`\]`/`\end{...}`/`}`/`)` 等）所在行的最后一个 `\r\n`/`\n`/`\r` 及同行缩进，同时继续允许前驱实体吸收更早的同行空格与内部换行（如 `\\\n|\n\end{align}` 退格仍整块删掉 `\\\n` 并完好保留 `\n\end{align}`）；单行容器无 `\n`/`\r`，行为 100% 保持不变。
- **`src/parser/builder.ts`**：`protectFinalNewline` 统一推广为 `i + 1 === frame.endIdx`（所有非文本模式容器均一致受保护）。
- **`src/parser/types.ts` & `src/parser/bracketBuilders.ts`**：
  - `Slot` 新增可选字段 `closeFrom?: number`，记录受保护闭合行换行起点（无闭合换行时缺省/等于 `bodyTo`），保证 `bodyTo..closeTo` 对闭合 token 的切片（`renderTexBuilder`、`rainbowResolver`、`autoDelimResolver`、`visualTreeModel`）零改动。
  - `createSlotDraft` 对数学模式槽位：
    - 非空槽位：若 `closeIdx - 1` 为 `whitespace` 且 `resolveTrailingSpaceEnd` 截断位置 `< closeTok.from`，写入 `closeFrom`；
    - 空槽位（仅含空白且截断位置前缀自身仍含换行，即存在 ≥2 个换行，如 `\begin{cases}\n\n\end{cases}`、`\begin{align}\n  \n\end{align}`）：`bodyFrom = closeFrom = protectedEnd`，使空多行环境默认停靠在独立空行上，彻底消除点击/`Tab` 进入后与 `\end{...}` 粘连；单换行空槽（如 `\begin{cases}\n\end{cases}`）仍落在 `\n` 后，避免粘连到 `\begin{...}` 头行。
- **`src/parser/jumpResolver.ts`**：闭合段与槽间段统一以 `slot.closeFrom ?? slot.bodyTo` 作为 `coreFrom`，使 `rightSingle`/`leftSingle`/`rightMulti`/`leftMulti` 与 `CaretStop[]` 在所有多行环境与多行命令槽位中保持 100% 严格对称。
- **`src/parser/deleteResolver.ts`**：`resolveForwardStructuralDelete` 在数学模式中识别 `slot.openCoreTo .. (slot.closeFrom ?? slot.bodyTo)` 槽内有效区，保护闭合换行区间 `[closeFrom, bodyTo]`，并在光标位于数学模式纯空白（无注释/定界符）前时自然删除紧随其后的可见对象（如 `$a| + y$` 按 `Delete` 删除 `+ `，保留 `\sin |b` 必需分隔空格；槽尾/块尾仍安全 `block`）。
- **`src/input/contextBuilder.ts`**：`findDeepestSlot` 对数学槽位下界兼容 `slot.openCoreTo`，确保前导空白处上下文槽位判定准确。

### 2.2 视觉停靠点与选区层：等价覆盖区间 `[rangeFrom, rangeTo]`
- **`src/visual/caretModel.ts`**：
  - `CaretStop` 新增可选字段 `rangeFrom?: number`、`rangeTo?: number`，声明该视觉停靠点所覆盖的等价源码偏移闭区间：
    - 槽位/单元首停靠点与空占位停靠点：左边界覆盖至前导空白起点（根级 `0`、槽首 `slot.openCoreTo`、分隔符后单元 `prevSep.coreTo`），右边界在空单元时覆盖至单元尾边界（`separatorAfter.coreFrom` 或槽尾 `slot.bodyTo` / 根尾 `source.length`）；
    - 对象后停靠点：`rangeFrom = obj.coreTo`，`rangeTo` 覆盖尾随空白 `obj.to`、紧随的不可见修饰符（`advanceInvisibleStop` 同步推进 `offset` 与 `rangeTo` 并保留原 `rangeFrom`）、以及至下一可见项 `coreFrom` 或容器尾部（含受保护闭合换行、注释间隔）的不可见区间；
    - 文本模式槽位保持逐字符/逐空格精确点语义（仅不可见修饰符与空文本槽扩展区间）。
  - `findCaretStopIndex(stops, relPos)`：先检查精确 `stop.offset === relPos`，其次匹配 `relPos ∈ [rangeFrom, rangeTo]`，仅在落于全部等价区间之外（如手写语法中间 `x_|{1}`）时回退原最近距离策略。
- **`src/editor/visual/visualNavigation.ts`**：
  - `moveHorizontal` 当 `relPos` 命中当前 `curStop` 的等价区间 `[rangeFrom, rangeTo]` 时，直接按 `stops[curIdx + dir]` 步进（越界则水平退出公式），彻底消除空 `cases`/`mb22` 与 `c| ` 处的 `ArrowRight` 空转吞键；
  - `handleShiftNavigation` 中 `Shift+↑/↓` 在空选区起步时将 `anchor` 规范化至 `stops[curIdx].offset`，避免从 `a| + y` 竖向框选误裹入左侧 `a`。
- **`src/visual/selectionModel.ts` & `src/visual/selectionCommands.ts`**：
  - `SelectableUnit` 新增 `coreTo: number`（附加不可见修饰符时保持宿主 `coreTo`，仅推进 `to`）；
  - `findContainerPath` 对数学槽位以 `slot.openCoreTo` 作为下界，正确识别前导空白位于槽内；
  - `stepStructuralSelection` 通过 `findUnitBoundaryIdx(units, boundaries, offset)` 将落于 `[unit.coreTo, unit.to]` 的光标正确归属至右边界 `i + 1`，且空选区起步时将锚点规范化到对应边界，彻底根治 `Shift+←/→` 错选两字、越级选整块与向右反选；`resolveShiftHomeEnd` 同步在空选区起步时对齐 `stops[curIdx].offset`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_101~200/PLAN_101~110/PLAN_101.md`：本计划文档。

### 修改
- `src/parser/types.ts`：`Slot` 增加可选 `closeFrom?: number`。
- `src/parser/objectFactory.ts`：导出共享 `resolveTrailingSpaceEnd` 与 `hasLineBreakInRange`。
- `src/parser/builder.ts`：复用共享 `resolveTrailingSpaceEnd`，将 `protectFinalNewline` 推广至所有非文本容器闭合前（`i + 1 === frame.endIdx`）。
- `src/parser/bracketBuilders.ts`：`createSlotDraft` 为非空/空多行数学槽位计算受保护的 `closeFrom` / `bodyFrom`。
- `src/parser/jumpResolver.ts`：闭合段与槽间段采用 `slot.closeFrom ?? slot.bodyTo`。
- `src/parser/deleteResolver.ts`：`resolveForwardStructuralDelete` 支持受保护闭合换行守卫与数学模式纯空白前向跨越。
- `src/input/contextBuilder.ts`：`findDeepestSlot` 兼容数学槽位前导空白 `openCoreTo`。
- `src/visual/caretModel.ts`：`CaretStop` 增加等价区间 `[rangeFrom, rangeTo]`，`CaretStopCollector` 完整维护覆盖区间，`findCaretStopIndex` 优先按区间命中。
- `src/visual/selectionModel.ts`：`SelectableUnit` 增加 `coreTo`，`findContainerPath` 数学槽下界改为 `openCoreTo`。
- `src/visual/selectionCommands.ts`：引入 `findUnitBoundaryIdx` 与空选区起步边界规范化，修复 `stepStructuralSelection` 与 `resolveShiftHomeEnd`。
- `src/editor/visual/visualNavigation.ts`：`moveHorizontal` 基于停靠点等价区间按索引步进，`Shift+↑/↓` 空选区起步锚点对齐。
- `sources/REQUIREMENT.md`：同步更新统一空白模型中多行闭合换行保护描述。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 递增至 `"186"`。
- 单测与回归剧本更新：`tests/parser/structuralDelete.test.ts`、`tests/parser/structuralJump.test.ts`、`tests/visual/caretModel.test.ts`、`tests/visual/selectionModel.test.ts`、`tests/visual/visualInputAndKeyboard.test.ts`、`tests/visual/visualFuzzInvariants.test.ts`、`tools/obs-debug/scenarios/visual-math.json`（修正矩阵第 4 格原粘连 `4\end{bmatrix}` 断言为整洁 `4\n\end{bmatrix}`）。

### 删除
- 无。

---

## 4. 验证方式

1. **单元测试与模糊不变式**：
   - `structuralDelete.test.ts`：验证 Issue #5（`\begin{align}\n&123456789|\n\end{align}` 退格保留 `\n\end{align}`、`\begin{align}\n&123\\\n|\n\end{align}` 退格删 `\\\n` 保留 `\n\end{align}`、空多行 `\begin{align}\n|\n\end{align}` 整体删、选区删末字保留 `\n\end{align}`、前向 `Delete` 在 `$a| + y$`/`\lim\limits_{x| \to }`/`\sin| + b` 正确删除并保护闭合行与注释）。
   - `structuralJump.test.ts`：验证多行 `\begin{cases}`/`\begin{align}`/`\begin{bmatrix}`/`\frac{\n a\n}{\n b\n}` 四向跳转严格互逆且停靠于 `y|\n\end{...}`；空 `\begin{align}\n\n\end{align}` 步入落于独立空行。
   - `caretModel.test.ts`：验证 `\begin{cases}`（块级/行内/多空白）、`mb22`、`lm=`、`\langle x| \rangle`、`$a| + y$`、`(|  )`、`\frac{a}{|   }`、`\sum|\limits`、`a % c\n |b` 全部精确命中目标停靠点，并验证原有 `x_{1}` 等全部回归用例通过。
   - `selectionModel.test.ts` & `visualInputAndKeyboard.test.ts`：验证 `ArrowLeft`/`ArrowRight` 无吞键、`Shift+←/→/Home/End` 在尾随空白与空矩阵首格精确选中单对象、`Home`/`End` 行为正确。
   - `visualFuzzInvariants.test.ts`：在 350+ 随机公式上新增 `CaretStop` 等价区间单调、无越界、覆盖自身 `offset` 不变式校验。
2. **全量门禁与部署**：运行 `node tools/gemini-console/call.mjs verify deploy=true`（`typecheck`、`test`、`lint` 零新增告警、`build` 并部署至 `TestObsidian`）。
3. **真机 CDP 回归与专项实测**：
   - 跑完 `smoke.json`、`visual-math.json`、`editing-core.json`、`extreme-containers.json` 全套回归剧本；
   - 真机专项实测：
     1. 块级与行内通过 `cases` 打出 `\begin{cases}|\end{cases}` 后连续键入 `c`、`ab`，测量 `.sl-visual-caret` 的真实像素横坐标严格位于末字符右侧；
     2. 完整复现 Issue #5：`\begin{align}\n&\n\end{align}` 键入 `123456789` → `Enter` → `&98765` → 连按 `Backspace` 回删至 `&12345678`，验证全程光标坐标始终在末字符右侧且底层源码严格保持 `\begin{align}\n&12345678\n\end{align}`；
     3. 实测 `mb22` 首格输入 + `ArrowRight`、`lm=` 输入、`$x + y$` 选中 `x` 键入 `a` 替换，验证零偏左、零吞键、控制台零报错；
   - 清理测试沙盒，确认仓库与测试库均无临时残留。

---

## 5. 回退方案

所有改动为解析与视觉停靠点纯逻辑收敛，不变更 `data.json` / `rules.json` / `trigger.json` 数据结构；若需回退可直接撤回上述文件改动并删除 `PLAN_101.md`。
