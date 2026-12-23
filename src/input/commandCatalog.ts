import {
  COMMAND_DELIMS,
  COMMAND_SIGNATURES,
  POSTFIX_MODIFIER_COMMANDS,
} from "../parser/commandTable";

/**
 * Compact standard MathJax / AMS math command catalog grouped by semantics.
 * Combined with parser command tables (`COMMAND_SIGNATURES`, `COMMAND_DELIMS`,
 * `POSTFIX_MODIFIER_COMMANDS`) and rule-harvested commands at compile time.
 */
const STANDARD_MATH_COMMAND_GROUPS: readonly string[] = [
  // Structure, math styles, spacing & formatting declarations
  "left right middle begin end big Big bigg Bigg bigl bigr bigm Bigl Bigr Bigm biggl biggr biggm Biggl Biggr Biggm " +
    "displaystyle textstyle scriptstyle scriptscriptstyle " +
    "quad qquad space enspace thinspace medspace thickspace negthinspace hfill newline linebreak allowbreak " +
    "notag nonumber tag label ref eqref " +
    "textsf texttt textsc textsl textnormal mathscr mathop mathbin mathrel mathord mathopen mathclose mathpunct mathinner " +
    "operatornamewithlimits not bcancel xcancel cancelto sout colorbox fcolorbox hphantom vphantom smash strut mathstrut " +
    "rlap llap clap mathrlap mathllap mathclap sideset " +
    "dddot ddddot check acute grave breve mathring widecheck overbracket underbracket overparen underparen " +
    "overleftarrow overrightarrow overleftrightarrow underleftarrow underrightarrow underleftrightarrow",

  // Greek letters & variants
  "alpha beta gamma Gamma delta Delta varepsilon epsilon zeta eta theta Theta vartheta iota kappa varkappa " +
    "lambda Lambda mu nu xi Xi pi Pi varpi rho varrho sigma Sigma varsigma tau upsilon Upsilon " +
    "varphi Phi phi chi psi Psi omega Omega",

  // Standard functions & operators
  "sin sinh cos cosh tan tanh cot coth sec sech csc csch arcsin arccos arctan " +
    "ln log lg exp lim limsup liminf varliminf varlimsup varinjlim varprojlim " +
    "sup inf max min arg deg det dim gcd hom ker Pr bmod pmod pod mod",

  // Big operators, calculus & special math letters
  "sum prod coprod int iint iiint iiiint idotsint oint oiint oiiint " +
    "bigcup bigcap bigsqcup bigvee bigwedge bigoplus bigotimes bigodot biguplus " +
    "infty partial nabla emptyset varnothing ell hbar imath jmath wp Re Im " +
    "aleph beth gimel daleth prime backprime surd checkmark complement eth mho",

  // Binary ops, relations, sets, logic, dots & misc symbols
  "cup cap setminus smallsetminus uplus sqcap sqcup vee wedge pm mp times div cdot cdotp " +
    "cdots dots dotsb dotsc dotsi dotsm dotso ldots vdots ddots " +
    "circ bigcirc bullet star ast oplus otimes odot wr amalg " +
    "circledast circledcirc circleddash circledS circledR boxdot boxminus boxplus boxtimes " +
    "divideontimes ltimes rtimes leftthreetimes rightthreetimes curlyvee curlywedge veebar barwedge doublebarwedge dotplus centerdot " +
    "angle parallel nparallel perp top bot land lor lnot neg therefore because forall exists nexists " +
    "in notin ni subseteq supseteq subset subsetneq supset supsetneq nsubseteq nsupseteq " +
    "subseteqq supseteqq subsetneqq supsetneqq nsubseteqq nsupseteqq varsubsetneq varsupsetneq varsubsetneqq varsupsetneqq Subset Supset Cap Cup " +
    "sqsubset sqsubseteq sqsupset sqsupseteq prec preceq succ succeq " +
    "precsim succsim preccurlyeq succcurlyeq precapprox succapprox precneqq succneqq precnapprox succnapprox precnsim succnsim nprec nsucc npreceq nsucceq " +
    "le leq leqslant ge geq geqslant ll gg lll ggg llless gggtr mid nmid shortmid shortparallel nshortmid nshortparallel " +
    "leqq geqq lneq gneq lneqq gneqq lvertneqq gvertneqq lnapprox gnapprox lnsim gnsim nleq ngeq nleqslant ngeqslant nleqq ngeqq nless ngtr " +
    "lesssim gtrsim lessapprox gtrapprox lesseqgtr gtreqless lesseqqgtr gtreqqless lessgtr gtrless eqslantless eqslantgtr curlyeqprec curlyeqsucc " +
    "ne neq approx approxeq sim simeq backsim backsimeq thicksim thickapprox eqsim cong ncong nsim equiv triangleq propto asymp " +
    "doteq doteqdot Doteq fallingdotseq risingdotseq circeq eqcirc bumpeq Bumpeq " +
    "models vdash vDash Vdash Vvdash nvdash nvDash nVdash nVDash dashv bowtie smile frown smallsmile smallfrown between pitchfork backepsilon " +
    "dagger ddagger triangle triangledown triangleleft triangleright trianglelefteq trianglerighteq " +
    "ntriangleleft ntriangleright ntrianglelefteq ntrianglerighteq vartriangle vartriangleleft vartriangleright " +
    "bigtriangleup bigtriangledown blacktriangle blacktriangledown blacktriangleleft blacktriangleright " +
    "square blacksquare diamond lozenge clubsuit diamondsuit heartsuit spadesuit flat natural sharp intercal",

  // Arrows & harpoons
  "to gets rightarrow rightharpoonup rightharpoondown leftarrow leftharpoonup leftharpoondown leftrightarrow " +
    "Rightarrow Leftarrow Leftrightarrow implies impliedby iff mapsto longmapsto leadsto " +
    "longleftarrow longrightarrow longleftrightarrow Longleftarrow Longrightarrow Longleftrightarrow " +
    "hookrightarrow hookleftarrow nearrow searrow swarrow nwarrow " +
    "rightleftharpoons leftrightharpoons twoheadrightarrow twoheadleftarrow " +
    "leftarrowtail rightarrowtail rightsquigarrow leftrightsquigarrow " +
    "circlearrowleft circlearrowright curvarrowleft curvarrowright curvearrowleft curvearrowright looparrowleft looparrowright " +
    "rightrightarrows leftleftarrows leftrightarrows rightleftarrows upuparrows downdownarrows " +
    "upharpoonleft upharpoonright downharpoonleft downharpoonright Lleftarrow Rrightarrow " +
    "dashleftarrow dashrightarrow Lsh Rsh multimap " +
    "nleftarrow nrightarrow nLeftarrow nRightarrow nleftrightarrow nLeftrightarrow " +
    "xLeftrightarrow xhookleftarrow xhookrightarrow xmapsto xtwoheadleftarrow xtwoheadrightarrow " +
    "xleftharpoondown xleftharpoonup xrightharpoondown xrightharpoonup xrightleftharpoons xleftrightharpoons xlongequal " +
    "uparrow downarrow updownarrow Uparrow Downarrow Updownarrow",
];

const LATEX_CMD_WITH_BS_RE = /(\\+)([a-zA-Z]+)/g;

function buildCatalog(): { commands: Set<string>; prefixes: Set<string> } {
  const commands = new Set<string>();

  for (const group of STANDARD_MATH_COMMAND_GROUPS) {
    for (const name of group.split(/\s+/)) {
      if (name) commands.add(`\\${name}`);
    }
  }

  for (const cmd of COMMAND_SIGNATURES.keys()) commands.add(cmd);
  for (const cmd of COMMAND_DELIMS) commands.add(cmd);
  for (const cmd of POSTFIX_MODIFIER_COMMANDS) commands.add(cmd);

  const prefixes = new Set<string>();
  for (const cmd of commands) {
    if (!cmd.startsWith("\\") || cmd.length < 2) continue;
    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue;
    for (let len = 2; len <= cmd.length; len++) {
      prefixes.add(cmd.slice(0, len));
    }
  }

  return { commands, prefixes };
}

const CATALOG = buildCatalog();

export const KNOWN_COMMANDS: ReadonlySet<string> = CATALOG.commands;
export const KNOWN_COMMAND_PREFIXES: ReadonlySet<string> = CATALOG.prefixes;

export function isKnownCommand(cmd: string): boolean {
  return KNOWN_COMMANDS.has(cmd);
}

export function isCommandPrefix(prefix: string): boolean {
  return KNOWN_COMMAND_PREFIXES.has(prefix);
}

/**
 * Extracts all alphabetical LaTeX control words (`\foo`) appearing in `text`
 * that are preceded by an odd number of backslashes (ignoring `\\foo` / `\\\\foo`).
 */
export function extractLatexCommands(text: string): string[] {
  const out: string[] = [];
  LATEX_CMD_WITH_BS_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = LATEX_CMD_WITH_BS_RE.exec(text)) !== null) {
    if (match[1].length % 2 === 1) {
      out.push(`\\${match[2]}`);
    }
  }
  return out;
}

export interface CommandLookup {
  readonly hasExtras: boolean;
  readonly isKnownCommand: (cmd: string) => boolean;
  readonly isCommandPrefix: (prefix: string) => boolean;
}

/**
 * Creates a command/prefix lookup combining the built-in static catalog with
 * any extra commands harvested from compiled user rules.
 */
export function createCommandLookup(extraCommands?: Iterable<string>): CommandLookup {
  if (!extraCommands) {
    return { hasExtras: false, isKnownCommand, isCommandPrefix };
  }

  let extraSet: Set<string> | null = null;
  let extraPrefixes: Set<string> | null = null;

  for (const cmd of extraCommands) {
    if (KNOWN_COMMANDS.has(cmd)) continue;
    if (!/^\\[a-zA-Z]+$/.test(cmd)) continue;
    if (!extraSet) {
      extraSet = new Set<string>();
      extraPrefixes = new Set<string>();
    }
    extraSet.add(cmd);
    for (let len = 2; len <= cmd.length; len++) {
      extraPrefixes!.add(cmd.slice(0, len));
    }
  }

  if (!extraSet || !extraPrefixes) {
    return { hasExtras: false, isKnownCommand, isCommandPrefix };
  }

  const cmds = extraSet;
  const prefs = extraPrefixes;
  return {
    hasExtras: true,
    isKnownCommand: (cmd: string) => KNOWN_COMMANDS.has(cmd) || cmds.has(cmd),
    isCommandPrefix: (prefix: string) => KNOWN_COMMAND_PREFIXES.has(prefix) || prefs.has(prefix),
  };
}
