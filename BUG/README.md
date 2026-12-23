# Struct-LaTeX 极简架构重构修复路线图（10 批总览）

- **来源基线**：[BUG.md](../BUG.md)（审计基线 `ce1b1ea` / 对抗复核提交 `0f065aa`，共 **82 项**确认缺陷：12 High / 42 Medium / 28 Low）
- **设计理念**：**少补丁、极简抽象、删除优先、允许大规模重构**。用结构性统一代替点状 `if` 补丁，把 82 项缺陷收敛为 **10 批单一职责架构重构**（`BUG_1.md` ~ `BUG_10.md`，较原 16 批补丁方案压缩 37.5% 批次切换成本，并顺势把全部超过 300 行红线的核心文件拆瘦达标）。
- **拆分记注**：原 `S-22` 包含 3 个无关子项，按职责拆为 `S-22a`（工具脚本，归 [BUG_1.md](BUG_1.md)）与 `S-22b`（浮层 `z-index`，归 [BUG_9.md](BUG_9.md)）；原 ID 总量仍严格等于 **82 项**（无遗漏、无重复）。

---

## 一、从「打补丁」到「极简重构」的六大架构收口

本路线图拒绝在旧代码上层层叠 `if`，而是围绕 6 个高杠杆重构把同类 Bug 连根拔起：

1. **解析层统一 `Slot.mode: SlotMode` 与真线性迭代引擎（[BUG_2.md](BUG_2.md)）**
   - 删除 `Slot` 上并存的双可选布尔字段 `textMode?` / `raw?`，统一改为必选 `mode: SlotMode`（`"math" | "text" | "raw"`）并在构建期向下继承 `"text"`，从类型系统根除 `P-05`、`I-02` 一类的语义漂移；以显式栈 + 分组栈重构匹配与遍历，一次消除 `P-01` 栈溢出与 `P-04` 退化。
2. **编辑器横切护栏单一真源（[BUG_3.md](BUG_3.md) + [BUG_5.md](BUG_5.md)）**
   - 沉淀统一的 `didSyntaxTreeChange(...)`、`isImeComposing(...)` 与带熔断态的 `MathRegionScanResult`，彻底终结全仓 4~5 处手写条件漂移（`E-01`、`VE-07`、`I-13`、`VE-02`、`E-08`、`E-06`、`E-07`）；`mathJaxCacheCore` 禁止负缓存 `<mjx-merror>`（`E-04`）。
3. **输入规则唯一真源与预览复用执行引擎（[BUG_4.md](BUG_4.md)）**
   - `previewEvaluator` 删除独立正则执行分支，直接复用 `ruleEngine` 守卫管线（`I-10`）；校验入口统一执行字段 Schema 与正则安全守卫（`S-11`、`I-14`）；命令词典与 `RuleHelpers` 单一真源并贯通触发器（`I-01`、`I-12`）。
4. **可视化纯模型引入「单一视觉投影层（IR）」（[BUG_6.md](BUG_6.md)）**
   - 建立统一 `planVisualSlot` 投影与单点 Token 安全分类器，使 `renderTexBuilder` / `caretModel` / `selectionOps` 退化为薄消费者（三文件全部瘦身至 ≤300 行），从构造上消灭三层 marker 漂移、空槽占位缺失与 `\middle|` 失配（`VM-01`、`VM-03`~`VM-06`、`VM-10`~`VM-12`）。
5. **可视化 CM6 去除 DOM 反查，重构单源焦点状态机与单点缩放坐标系（[BUG_7.md](BUG_7.md) ~ [BUG_9.md](BUG_9.md)）**
   - 废弃 `querySelector(".sl-visual-proxy")` 反查，由 `VisualMathRuntime` 直接持有存活会话并在 `destroy()` 优先摘类退场；`Keymap.Scope` 绑定 `Window` 归属；拆瘦 498 行的 `visualWidgetSession` 与 417 行的 `visualMathInteractions` 并全链路统一代次令牌（`VE-01`、`E-03`、`VE-03`~`VE-06`、`VE-13`、`VE-16`、`VE-19`）；
   - `proxyInputProtocol` 改为严格 `inputType` 白名单，`Mod+X` 改为写入确认后删选区（`VE-02`、`VE-08`、`VE-09`、`VE-11`、`E-08`）；
   - 在 `measureVisualGeometry` 单点归一化 CSS `transform: scale`，顺手拆瘦 467 行的 `geometryMap`（`VE-10`、`VE-12`、`VE-14`、`VE-15`、`VE-18`、`S-22b`）。
6. **设置页共享指针拖拽原语与事务化草稿协调（[BUG_10.md](BUG_10.md)）**
   - 抽象共享 `bindSinglePointerDrag`（强制 `pointerId` 锁 + 外部 `cancel()`）同时取代 `ruleDragSort` 与 `inlineColorPicker` 重复拖拽代码；`ListDraftCoordinator` 改为写盘确认后再清 `pendingDraft`；统一预览代次与组件销毁清理（`S-03`~`S-10`、`S-16`~`S-19`）。

---

## 二、依赖关系图

```mermaid
flowchart TD
    B1["BUG_1: 基建门禁、原子锁与 CDP 探针 (2H/4M/2.5L)"]
    B2["BUG_2: 解析层 SlotMode、语法与线性迭代引擎 (1H/6M/2L)"]
    B3["BUG_3: 编辑器核心原语、去负缓存与刷新基座 (0H/3M/4L)"]
    B4["BUG_4: 输入纯引擎: 唯一真源、Schema与预览复用 (2H/3M/5L)"]
    B5["BUG_5: CM6 键盘、修饰键、Chord 与 IME 路由 (1H/3M/1L)"]
    B6["BUG_6: 可视化纯模型: 单一视觉投影层 IR 与选区 (1H/7M/3L)"]
    B7["BUG_7: 可视化 CM6(一): 焦点状态机与异步代次 (1H/6M/2L)"]
    B8["BUG_8: 可视化 CM6(二): 代理白名单、IME与剪贴板 (1H/3M/1L)"]
    B9["BUG_9: 可视化 CM6(三): 归一化缩放几何与触控 (0H/2M/3.5L)"]
    B10["BUG_10: 设置页: 共享拖拽原语、事务存储与布局 (3H/5M/4L)"]

    B1 --> B2
    B2 --> B3
    B2 --> B4
    B3 --> B4
    B3 --> B5
    B4 --> B5
    B2 --> B6
    B3 --> B7
    B6 --> B7
    B5 --> B8
    B7 --> B8
    B6 --> B9
    B7 --> B9
    B3 -.可提前独立交付.-> B10
    B4 -.Schema与预览联动.-> B10
    B9 --> B10
```

> **紧急插队说明**：若移动端设置行错位（`S-03`）、拖拽全局锁死（`S-04`）或草稿写盘丢失（`S-05`）需优先发版，[BUG_10.md](BUG_10.md) 在完成 `BUG_1` 与 `BUG_3`（推荐连带 `BUG_4`）后可**独立提前交付**，不依赖可视化重构（`BUG_6`~`BUG_9`）。

---

## 三、10 批重构排期总表

| 批次 | 文件 | 所属阶段 | 包含 Bug ID | 条目数 | H / M / L | 强前置依赖 | 核心重构目标 |
| ---: | --- | --- | --- | ---: | :---: | --- | --- |
| 1 | [BUG_1.md](BUG_1.md) | Phase 1 基建 | `S-01`, `S-02`, `S-12`, `S-13`, `S-14`, `S-15`, `S-20`, `S-21`, `S-22a` | 8.5 | 2 / 4 / 2.5 | 无 | 严格 Lint 门禁、原子锁、Schema 参数解析、安全 CDP 探针 |
| 2 | [BUG_2.md](BUG_2.md) | Phase 2 解析层 | `P-01`, `P-02`, `P-03`, `P-04`, `P-05`, `P-06`, `P-07`, `P-08`(含`VM-09`), `P-09` | 9 | 1 / 6 / 2 | `BUG_1` | 统一 `Slot.mode: SlotMode`、`%` 注释、`*` 签名、线性显式栈迭代 |
| 3 | [BUG_3.md](BUG_3.md) | Phase 3 编辑器底座 | `E-01`, `VE-07`, `E-02`, `E-04`, `E-05`, `E-06`, `E-07` | 7 | 0 / 3 / 4 | `BUG_2` | 公共 `syntaxTree`/IME 守卫、带熔断态扫描、MathJax 去负缓存 |
| 4 | [BUG_4.md](BUG_4.md) | Phase 4 智能输入 | `I-01`, `I-02`, `I-04`, `I-05`, `I-08`, `I-10`, `I-11`, `I-12`, `I-14`, `S-11` | 10 | 2 / 3 / 5 | `BUG_2`, `BUG_3` | 唯一命令真源、入口 Schema/安全守卫、`previewEvaluator` 复用引擎 |
| 5 | [BUG_5.md](BUG_5.md) | Phase 4 智能输入 | `I-03`, `I-06`, `I-07`, `I-09`, `I-13` | 5 | 1 / 3 / 1 | `BUG_3`, `BUG_4` | 统一键盘/修饰键/Chord 守卫预检与 IME preedit 替换路由 |
| 6 | [BUG_6.md](BUG_6.md) | Phase 5 可视化模型 | `VM-01`, `VM-02`, `VM-03`, `VM-04`, `VM-05`, `VM-06`, `VM-07`, `VM-08`, `VM-10`, `VM-11`, `VM-12` | 11 | 1 / 7 / 3 | `BUG_2` | 单一视觉投影层（IR）消灭三层漂移、拆瘦 3 文件 + Fuzz 不变量 |
| 7 | [BUG_7.md](BUG_7.md) | Phase 6 可视化 CM6 | `VE-01`, `E-03`(含`VE-17`), `VE-03`, `VE-04`, `VE-05`, `VE-06`, `VE-13`, `VE-16`, `VE-19` | 9 | 1 / 6 / 2 | `BUG_3`, `BUG_6` | 去 DOM 反查焦点状态机、per-Window Scope、异步代次与拆瘦 2 文件 |
| 8 | [BUG_8.md](BUG_8.md) | Phase 6 可视化 CM6 | `VE-02`, `VE-08`, `VE-09`, `VE-11`, `E-08` | 5 | 1 / 3 / 1 | `BUG_5`, `BUG_7` | 代理输入白名单协议、统一 IME 守卫、写后删事务剪切与动态命令名 |
| 9 | [BUG_9.md](BUG_9.md) | Phase 6 可视化 CM6 | `VE-10`, `VE-12`, `VE-14`, `VE-15`, `VE-18`, `S-22b` | 5.5 | 0 / 2 / 3.5 | `BUG_6`, `BUG_7` | `measureVisualGeometry` 单点缩放归一（拆瘦）、`visualViewport` 与胶囊 |
| 10 | [BUG_10.md](BUG_10.md) | Phase 7 设置与样式 | `S-03`, `S-04`, `S-05`, `S-06`, `S-07`, `S-08`, `S-09`, `S-10`, `S-16`, `S-17`, `S-18`, `S-19` | 12 | 3 / 5 / 4 | `BUG_3`, `BUG_4`（可提前） | 共享 `bindSinglePointerDrag`、事务化草稿、预览代次与移动端 Grid |
| **合计** | **10 批** | **7 阶段** | **82 项（无遗漏/无重复）** | **82** | **12 / 42 / 28** | — | 全仓极简重构 |

---

## 四、82 项全量 ID 反查索引

| 模块 | ID → 所属批次 |
| --- | --- |
| **解析层（9 项）** | `P-01`→[BUG_2](BUG_2.md) · `P-02`→[BUG_2](BUG_2.md) · `P-03`→[BUG_2](BUG_2.md) · `P-04`→[BUG_2](BUG_2.md) · `P-05`→[BUG_2](BUG_2.md) · `P-06`→[BUG_2](BUG_2.md) · `P-07`→[BUG_2](BUG_2.md) · `P-08`(含原`VM-09`)→[BUG_2](BUG_2.md) · `P-09`→[BUG_2](BUG_2.md) |
| **输入引擎（14 项）** | `I-01`→[BUG_4](BUG_4.md) · `I-02`→[BUG_4](BUG_4.md) · `I-03`→[BUG_5](BUG_5.md) · `I-04`→[BUG_4](BUG_4.md) · `I-05`→[BUG_4](BUG_4.md) · `I-06`→[BUG_5](BUG_5.md) · `I-07`→[BUG_5](BUG_5.md) · `I-08`→[BUG_4](BUG_4.md) · `I-09`→[BUG_5](BUG_5.md) · `I-10`→[BUG_4](BUG_4.md) · `I-11`→[BUG_4](BUG_4.md) · `I-12`→[BUG_4](BUG_4.md) · `I-13`→[BUG_5](BUG_5.md) · `I-14`→[BUG_4](BUG_4.md) |
| **编辑器核心（8 项）** | `E-01`→[BUG_3](BUG_3.md) · `E-02`→[BUG_3](BUG_3.md) · `E-03`(含原`VE-17`)→[BUG_7](BUG_7.md) · `E-04`→[BUG_3](BUG_3.md) · `E-05`→[BUG_3](BUG_3.md) · `E-06`→[BUG_3](BUG_3.md) · `E-07`→[BUG_3](BUG_3.md) · `E-08`→[BUG_8](BUG_8.md) |
| **可视化纯模型（11 项）** | `VM-01`→[BUG_6](BUG_6.md) · `VM-02`→[BUG_6](BUG_6.md) · `VM-03`→[BUG_6](BUG_6.md) · `VM-04`→[BUG_6](BUG_6.md) · `VM-05`→[BUG_6](BUG_6.md) · `VM-06`→[BUG_6](BUG_6.md) · `VM-07`→[BUG_6](BUG_6.md) · `VM-08`→[BUG_6](BUG_6.md) · `VM-10`→[BUG_6](BUG_6.md) · `VM-11`→[BUG_6](BUG_6.md) · `VM-12`→[BUG_6](BUG_6.md) |
| **可视化 CM6（18 项）** | `VE-01`→[BUG_7](BUG_7.md) · `VE-02`→[BUG_8](BUG_8.md) · `VE-03`→[BUG_7](BUG_7.md) · `VE-04`→[BUG_7](BUG_7.md) · `VE-05`→[BUG_7](BUG_7.md) · `VE-06`→[BUG_7](BUG_7.md) · `VE-07`→[BUG_3](BUG_3.md) · `VE-08`→[BUG_8](BUG_8.md) · `VE-09`→[BUG_8](BUG_8.md) · `VE-10`→[BUG_9](BUG_9.md) · `VE-11`→[BUG_8](BUG_8.md) · `VE-12`→[BUG_9](BUG_9.md) · `VE-13`→[BUG_7](BUG_7.md) · `VE-14`→[BUG_9](BUG_9.md) · `VE-15`→[BUG_9](BUG_9.md) · `VE-16`→[BUG_7](BUG_7.md) · `VE-18`→[BUG_9](BUG_9.md) · `VE-19`→[BUG_7](BUG_7.md) |
| **设置/样式/工具（22 项）** | `S-01`→[BUG_1](BUG_1.md) · `S-02`→[BUG_1](BUG_1.md) · `S-03`→[BUG_10](BUG_10.md) · `S-04`→[BUG_10](BUG_10.md) · `S-05`→[BUG_10](BUG_10.md) · `S-06`→[BUG_10](BUG_10.md) · `S-07`→[BUG_10](BUG_10.md) · `S-08`→[BUG_10](BUG_10.md) · `S-09`→[BUG_10](BUG_10.md) · `S-10`→[BUG_10](BUG_10.md) · `S-11`→[BUG_4](BUG_4.md) · `S-12`→[BUG_1](BUG_1.md) · `S-13`→[BUG_1](BUG_1.md) · `S-14`→[BUG_1](BUG_1.md) · `S-15`→[BUG_1](BUG_1.md) · `S-16`→[BUG_10](BUG_10.md) · `S-17`→[BUG_10](BUG_10.md) · `S-18`→[BUG_10](BUG_10.md) · `S-19`→[BUG_10](BUG_10.md) · `S-20`→[BUG_1](BUG_1.md) · `S-21`→[BUG_1](BUG_1.md) · `S-22a`→[BUG_1](BUG_1.md) / `S-22b`→[BUG_9](BUG_9.md) |

---

## 五、全仓重构公约（每批开工前必读）

- **立项与双轨版本**：每批正式编码前，先按 [GEMINI.md](../GEMINI.md) 规范落盘 `PLAN/PLAN_<n>.md`；凡改动插件产物（`src/`、`styles.css`）的批次（`BUG_2` ~ `BUG_10`），提交前将 `src/settings/settingAboutAndSpecial.ts` 的 `BUILD_TAG` 递增 1，绝不自动升级发布版本号 `version`。
- **删除优先与规模红线**：重构必须删除被取代的旧字段、旧分支与重复函数，严禁保留 `_old` / `_v2` 兼容壳；单文件目标 ≤300 行、单函数目标 ≤120 行；严禁引入 `DOMParser`、`importNode`、`document.createElement`、`innerHTML` 或未公开 Obsidian 配置 API。
- **验收闭环**：每批完成须达到 `npm run typecheck`、`npm test`、`npm run lint`、`npm run build` 全绿，默认执行 `node tools/gemini-console/call.mjs verify deploy=true` 部署至 `TestObsidian`，并跑通该批指定的真机 CDP 回归验证与不变量测试。
