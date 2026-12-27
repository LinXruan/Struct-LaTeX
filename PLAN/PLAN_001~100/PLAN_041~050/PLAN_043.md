# PLAN 43 — 纯视觉模型层（`src/visual/`）公共树抽象与面向对象重构

日期：2026-12-14

## 1. 需求与根因

随着所见即所得数学编辑功能演进，`src/visual/` 下的纯模型层出现三类结构债：

1. **体量偏大与职责混杂**：
   - `selectionModel.ts`（486 行）同时承担「容器单元建模 / LCA 选区归约」与「键盘步进 / Home-End / 渐进全选 / 双击对象选择」两类不同层次的职责；
   - `caretModel.ts`（424 行）把「DOM 标记命名约定、不可见修饰符与环境单元格拆分」和「光标停靠点收集与视觉跳转解析」耦合在同一文件内，导致 `renderTexBuilder.ts`、`selectionModel.ts` 与 `selectionOps.ts` 全部反向依赖 `caretModel.ts`。
2. **跨模块重复逻辑**：
   - 文本槽位 `\text{...}` 的「按空隙切分单字符空格 + 子对象」遍历逻辑在 `caretModel.ts`、`selectionModel.ts`、`renderTexBuilder.ts`、`selectionOps.ts` 中重复实现 4 次；
   - `RAW_FIRST_SLOT_COMMANDS` 的原始首槽判断在 `bracelessNormalizer.ts`、`selectionModel.ts`、`caretModel.ts` 与 `renderTexBuilder.ts` 中重复 4 次。
3. **冗余整树序列化开销**：
   - `visualMathField.ts` 在光标贴近边界、点击公式或进入公式时仅需判定公式是否包含不可安全包裹的 TeX 宏（如 `\over` / `\def`），却不得不反复调用 `buildAnnotatedRenderTex(tree)` 完成整棵树的注解 TeX 字符串拼接后再丢弃结果。

---

## 2. 目标语义与方案

保持 `src/visual/` 零 Obsidian / DOM 依赖与既有对外行为 100% 等价，按功能边界重构为清晰的分层与面向对象实现：

1. **抽离公共视觉树元模型 `src/visual/visualTreeModel.ts`**：
   - 统一收敛 DOM 标记生成（`objectMarker` / `scriptMarker` / `placeholderMarker` / `textSpaceMarker`）、视觉语法谓词（`INVISIBLE_MODIFIER_COMMANDS` / `isInvisibleModifier` / `isAlignBreakWord` / `isEnvSeparator` / `isRawFirstSlotCommand`）、环境单元格切分（`EnvCell` / `splitSeparatedCells`）以及文本槽位段遍历器（`TextSlotSegment` / `collectTextSlotSegments`），彻底消除 4 处重复逻辑，使 `caretModel`、`renderTexBuilder`、`selectionModel`、`selectionOps` 单向依赖 `visualTreeModel`。
2. **面向对象化光标停靠点模型 `src/visual/caretModel.ts`**：
   - 封装 `CaretStopCollector` 类管理宿主/附属簇状态与递归槽位收集，保留简洁入口函数 `collectCaretStops`、`findCaretStopIndex` 与 `resolveVisualJumpTarget`（约 240 行）。
3. **拆分选区核心模型与高层手势命令**：
   - `src/visual/selectionModel.ts`：聚焦「视觉容器树与 LCA 结构选区归约」，封装 `VisualSelectionModel` 类统一构建容器路径、单元边界与后缀宿主回扩（`expandStartToHost`），对外提供 `resolveContainerSpan`、`resolveStructuralSelection`、`getFormulaSelectableSpan`、`isFullFormulaSelection`（约 240 行）；
   - `src/visual/selectionCommands.ts`：承载高层交互选区解析（`stepStructuralSelection`、`resolveShiftHomeEnd`、`resolveVisualSelectAll`、`resolveObjectSelectionAtOffset`）（约 215 行）。
4. **面向对象化注解 TeX 渲染器与轻量可渲染检测 `src/visual/renderTexBuilder.ts`**：
   - 封装 `AnnotatedTexRenderer` 类承载源码上下文与分类型节点渲染方法；
   - 新增 $O(N)$ 零字符串拼接的 `canRenderVisualTree(tree)`（返回是否不含不安全宏），与 `buildAnnotatedRenderTex(tree)` 共享同一判定逻辑，为后续 `visualMathField.ts` 消除冗余序列化铺路。
5. **收口 `selectionOps.ts` 与 `bracelessNormalizer.ts`**：
   - 全面复用 `visualTreeModel.ts` 的 `collectTextSlotSegments`、`isRawFirstSlotCommand` 与标记函数，消除重复片段与反向依赖。
6. **内部版本号迭代**：
   - `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增至 `"140"`。

---

## 3. 文件清单

### 新增
- `PLAN/PLAN_001~100/PLAN_041~050/PLAN_043.md`：本计划文档。
- `src/visual/visualTreeModel.ts`：视觉树公共标记、谓词、单元格拆分与文本槽位分段模型。
- `src/visual/selectionCommands.ts`：结构化选区步进、Shift+Home/End、渐进全选与语义对象点选解析器。

### 修改
- `src/visual/caretModel.ts`：引入 `CaretStopCollector` 类并迁移公共树辅助至 `visualTreeModel.ts`。
- `src/visual/selectionModel.ts`：重构为 `VisualSelectionModel` 容器/LCA 核心模块，移出高层手势命令。
- `src/visual/renderTexBuilder.ts`：重构为 `AnnotatedTexRenderer` 类并新增 `canRenderVisualTree`。
- `src/visual/selectionOps.ts`、`src/visual/bracelessNormalizer.ts`：复用 `visualTreeModel.ts` 消除重复逻辑。
- `src/editor/visual/visualInputBridge.ts`、`src/editor/visual/visualSelectionOverlay.ts`：同步选区高层命令导入路径至 `selectionCommands.ts`。
- `src/settings/settingAboutAndSpecial.ts`：`BUILD_TAG` 更新为 `"140"`。
- `tests/visual/selectionModel.test.ts`、`tests/visual/renderTexBuilder.test.ts`：同步导入并补充 `canRenderVisualTree` 与 `visualTreeModel` 单测。

### 删除（被取代旧逻辑）
- `caretModel.ts` / `selectionModel.ts` / `renderTexBuilder.ts` / `selectionOps.ts` 中重复的文本槽空格遍历与 `isRawFirstSlot` 判断；
- `selectionModel.ts` 中原有的高层选区手势函数（已迁移至 `selectionCommands.ts`，不保留兼容重导出壳）。

---

## 4. 验证方式

1. `npm run typecheck`、`npm test`、`npm run build` 全部通过，`eslint` 无新增报错/警告；
2. 确认 `src/visual/` 下所有文件均控制在 300 行以内且全库无废弃导入残留；
3. 新增单测验证 `canRenderVisualTree`、`collectTextSlotSegments` 及 `VisualSelectionModel` / `selectionCommands` 完整行为。

---

## 5. 回退方案

- 本次仅涉及 `src/visual/` 纯逻辑内部结构重组，不改动持久化配置与编辑器事务语义；如需回退，直接 `git checkout` 至 `139_pl_42` 并重新构建即可。
