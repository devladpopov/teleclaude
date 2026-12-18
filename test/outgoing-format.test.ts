import { describe, expect, test } from "bun:test";
import { formatOutgoing, outgoingFormatOptions, pipeTablesToCode, replaceQuotes } from "../src/outgoing-format";

const ch = (...c: number[]) => String.fromCodePoint(...c);
const EM = ch(0x2014), ROCKET = ch(0x1f680), CHECK = ch(0x2705);
const LG = ch(0xab), RG = ch(0xbb), LOW = ch(0x201e), LC = ch(0x201c), RC = ch(0x201d);

describe("pipeTablesToCode", () => {
  test("a pipe table becomes an aligned code block without the separator row", () => {
    const out = pipeTablesToCode("Intro\n| a | bb |\n|---|---|\n| **ccc** | d |\nEnd");
    expect(out).toBe("Intro\n```\na    bb\nccc  d\n```\nEnd");
  });
  test("a single pipe line stays as it is", () => {
    expect(pipeTablesToCode("| just one |")).toBe("| just one |");
  });
  test("tables inside fences stay, also when the fence opens mid-line", () => {
    const fenced = "```\n| a | b |\n| c | d |\n```";
    expect(pipeTablesToCode(fenced)).toBe(fenced);
    const mid = "Here: ```\n| a | b |\n|---|---|\n| c | d |\n```\nafter";
    expect(pipeTablesToCode(mid)).toBe(mid);
    const inlineFence = "see ```x``` here\n| a | b |\n|---|---|\n| c | d |";
    expect(pipeTablesToCode(inlineFence)).toBe("see ```x``` here\n```\na  b\nc  d\n```");
  });
  test("pipes inside inline code are not cell separators", () => {
    expect(pipeTablesToCode("| cmd | n |\n|---|---|\n| `x|y` | 1 |")).toBe("```\ncmd    n\n`x|y`  1\n```");
  });
  test("ragged rows are padded", () => {
    expect(pipeTablesToCode("| a | b | c |\n|---|---|---|\n| d |")).toBe("```\na  b  c\nd\n```");
  });
});

describe("replaceQuotes", () => {
  test("guillemets and curly double quotes become straight quotes", () => {
    expect(replaceQuotes(`${LG}x${RG} ${LOW}y${LC} ${LC}z${RC}`)).toBe('"x" "y" "z"');
  });
  test("apostrophes and single curly quotes are kept", () => {
    const t = `don${ch(0x2019)}t ${ch(0x2018)}a${ch(0x2019)}`;
    expect(replaceQuotes(t)).toBe(t);
  });
});

describe("formatOutgoing", () => {
  test("code, inline code, URLs and paths are never touched", () => {
    const src = [
      "```", `say ${LG}a${RG}`, "```",
      `Run \`echo ${LC}x${RC}\` then open https://example.com/${LG}a${RG}/x`,
      String.raw`Path C:\work\${LG}a${RG}.txt and /srv/${LC}b${RC}/c.log`,
      "Unclosed:", "```", `z ${LG}w${RG}`,
    ].join("\n");
    expect(formatOutgoing(src)).toBe(src);
  });
  test("prose: only quotes change; emoji, dashes and spacing stay", () => {
    const src = `Ready ${ROCKET} ${EM} ${LG}ok${RG}!  ${CHECK}\r\n next`;
    expect(formatOutgoing(src)).toBe(`Ready ${ROCKET} ${EM} "ok"!  ${CHECK}\n next`);
  });
  test("quotes inside table cells are straightened too", () => {
    expect(formatOutgoing(`| a | ${LG}q${RG} |\n|---|---|\n| c | d |`)).toBe('```\na  "q"\nc  d\n```');
    expect(formatOutgoing(`| a | ${LG}q${RG} |\n|---|---|\n| c | d |`, { quotes: false })).toBe(`\`\`\`\na  ${LG}q${RG}\nc  d\n\`\`\``);
  });
  test("each rule can be turned off", () => {
    const src = `| a | b |\n|---|---|\n| c | d |\nHi ${LG}q${RG}`;
    expect(formatOutgoing(src, { tables: false, quotes: false })).toBe(src);
    expect(formatOutgoing(src, { tables: false })).toBe(`| a | b |\n|---|---|\n| c | d |\nHi "q"`);
    expect(formatOutgoing(src, { quotes: false })).toBe(`\`\`\`\na  b\nc  d\n\`\`\`\nHi ${LG}q${RG}`);
  });
  test("text without tables or special quotes is returned unchanged", () => {
    const src = "Plain text, with `code` and  two spaces.\n\n- list\n";
    expect(formatOutgoing(src)).toBe(src);
  });
  test("empty text and a text with NUL survive", () => {
    expect(formatOutgoing("")).toBe("");
    expect(formatOutgoing(`a\u0000b ${LG}q${RG} \u00000\u0000`)).toBe(`a\u0000b "q" \u00000\u0000`);
  });
  test("long inputs stay fast", () => {
    const line = Array.from({ length: 20000 }, (_, i) => `w${i} ${LG}q${RG} |`).join(" ");
    const t0 = Date.now();
    formatOutgoing(line + "\n" + "| a | b |\n".repeat(3000));
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("outgoingFormatOptions (settings)", () => {
  test("off unless enabled", () => {
    expect(outgoingFormatOptions(undefined)).toBeNull();
    expect(outgoingFormatOptions({})).toBeNull();
    expect(outgoingFormatOptions({ enabled: false })).toBeNull();
  });
  test("enabled turns both rules on, single rules can be switched off", () => {
    expect(outgoingFormatOptions({ enabled: true })).toEqual({ tables: true, quotes: true });
    expect(outgoingFormatOptions({ enabled: true, quotes: false })).toEqual({ tables: true, quotes: false });
  });
});

describe("regressions (Fable review 18.12)", () => {
  test("adjacent pipe lines without a separator row are not a table", () => {
    const src = "|x| + |y|\n|a| - |b|";
    expect(pipeTablesToCode(src)).toBe(src);
    expect(pipeTablesToCode("||\n||")).toBe("||\n||");
  });
  test("lone ** in a cell is kept, paired **bold** is unwrapped", () => {
    expect(pipeTablesToCode("| expr | v |\n|---|---|\n| 2**3 | **8** |\n| **kwargs | x |"))
      .toBe("```\nexpr      v\n2**3      8\n**kwargs  x\n```");
  });
  test("single-dash and aligned GFM separators are dropped", () => {
    expect(pipeTablesToCode("| a | b | c |\n|:-|:-:|-:|\n| 1 | 2 | 3 |")).toBe("```\na  b  c\n1  2  3\n```");
  });
  test("a data row of dashes below the separator is kept", () => {
    expect(pipeTablesToCode("| a | b |\n|---|---|\n| -- | --- |")).toBe("```\na   b\n--  ---\n```");
  });
  test("escaped \\| is a literal pipe in a cell", () => {
    expect(pipeTablesToCode("| op | m |\n|---|---|\n| a \\| b | or |")).toBe("```\nop     m\na | b  or\n```");
  });
  test("enabled must be the boolean true", () => {
    expect(outgoingFormatOptions({ enabled: "false" as unknown as boolean })).toBeNull();
  });
});

describe("regressions (review 18.12, #3)", () => {
  const LG2 = String.fromCodePoint(0xab), RG2 = String.fromCodePoint(0xbb), RC2 = String.fromCodePoint(0x201d), LC2 = String.fromCodePoint(0x201c);
  test("** inside inline code and lone ** pairs in a cell are kept", () => {
    expect(pipeTablesToCode("| f | g |\n|---|---|\n| `x**2 + y**2` | `**k**` |\n| x**2 + y**2 | **b** c 2**3 |"))
      .toBe("```\nf              g\n`x**2 + y**2`  `**k**`\nx**2 + y**2    **b** c 2**3\n```");
  });
  test("only a whole-cell **bold** is unwrapped", () => {
    expect(pipeTablesToCode("| **A** vs **B** | **Total** |\n|---|---|\n| 1 | 2 |"))
      .toBe("```\n**A** vs **B**  Total\n1               2\n```");
  });
  test("a closing quote after a URL or path is straightened too", () => {
    expect(formatOutgoing(`${LG2}https://x.com/a${RG2} and ${LC2}https://x.com${RC2}`)).toBe('"https://x.com/a" and "https://x.com"');
    expect(formatOutgoing(`${LG2}C:\\Users\\x${RG2}`)).toBe('"C:\\Users\\x"');
    expect(formatOutgoing(`${LG2}вход/выход/отмена${RG2}`)).toBe('"вход/выход/отмена"');
  });
  test("long adversarial separator and cell input stays fast", () => {
    const t0 = Date.now();
    pipeTablesToCode("| a |\n" + " ".repeat(100_000) + "|x");
    pipeTablesToCode("| a |\n|---|\n| " + "**a ".repeat(40_000) + " |");
    pipeTablesToCode("| a |\n|" + " ".repeat(100_000) + "-" + " ".repeat(100_000) + "|");
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe("regressions (review 18.12, #4)", () => {
  const LG3 = String.fromCodePoint(0xab), RG3 = String.fromCodePoint(0xbb);
  test("a fence right after inline code still protects the block, like the renderer", () => {
    const src = "`x```\n" + LG3 + "q" + RG3 + "\n```";
    expect(formatOutgoing(src)).toBe(src);
  });
  test("a header row with ``` inside is not turned into a table", () => {
    const src = "| ```x``` | b |\n|---|---|\n| 1 | 2 |";
    expect(pipeTablesToCode(src)).toBe(src);
  });
});
