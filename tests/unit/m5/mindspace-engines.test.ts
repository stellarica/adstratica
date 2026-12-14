import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildServer } from '../../../apps/server/dist/index.js';
import { buildLuaGuardScript } from '../../../apps/server/dist/modules/mindspace/latex.js';
import { buildBwrapSandboxArgs } from '../../../apps/server/dist/modules/mindspace/sandbox.js';

function makeTempEnv() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-m5-eng-'));
  return {
    base,
    vaultDir: path.join(base, 'vault'),
    ttrpgDir: path.join(base, 'ttrpg'),
    cleanup: () => fs.rmSync(base, { recursive: true, force: true }),
  };
}

function sha256(text: string): string {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

async function setupAuthedServer() {
  const tmp = makeTempEnv();
  const ctx = await buildServer({
    dbPath: ':memory:',
    vaultDir: tmp.vaultDir,
    ttrpgDir: tmp.ttrpgDir,
    enableWatcher: false,
  });
  const setupRes = await ctx.app.inject({
    method: 'POST',
    url: '/api/v1/auth/setup',
    payload: {
      username: 'owner',
      displayName: 'Owner',
      password: 'SuperSecurePassword!2026',
    },
  });
  assert.equal(setupRes.statusCode, 201);
  const token = setupRes.json().token as string;
  return { tmp, ctx, token };
}

test('Mind Space F11 Gate & Builder: rejects unapproved/hash-mismatched requests with 403 and builds hardened bwrap args', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    const code = 'print(6 * 7)';
    const validHash = sha256(code);

    const noApproval = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/code/execute',
      headers: authHeader,
      payload: { language: 'python', code, approved: false, codeHash: validHash },
    });
    assert.equal(noApproval.statusCode, 403);

    const missingFlag = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/code/execute',
      headers: authHeader,
      payload: { language: 'python', code },
    });
    assert.equal(missingFlag.statusCode, 403);

    const staleHash = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/code/execute',
      headers: authHeader,
      payload: {
        language: 'python',
        code: 'print("edited")',
        approved: true,
        codeHash: validHash,
      },
    });
    assert.equal(staleHash.statusCode, 403);

    const badLang = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/code/execute',
      headers: authHeader,
      payload: {
        language: 'unknown_lang',
        code: 'noop',
        approved: true,
        codeHash: sha256('noop'),
      },
    });
    assert.equal(badLang.statusCode, 400);

    const args = buildBwrapSandboxArgs('/tmp/src.py', {
      canonical: 'python',
      filename: 'main.py',
      asLimitBytes: 536_870_912,
      command: ['/usr/bin/python3', '-I', '/work/main.py'],
    });
    assert.ok(args.includes('--unshare-all'));
    assert.ok(args.includes('--die-with-parent'));
    assert.ok(args.includes('--new-session'));
    assert.ok(args.includes('--clearenv'));
    assert.ok(args.includes('/usr/bin/prlimit'));
    assert.equal(args.includes('/home'), false);
    assert.equal(args.includes('/etc'), false);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space F10 TeX Live: compiles pdflatex/xelatex/lualatex with \\usepackage, caches, blocks \\write18/\\input, handles errors & timeouts', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    // 1. pdflatex + xelatex + lualatex + caching
    for (const engine of ['pdflatex', 'xelatex', 'lualatex'] as const) {
      const payload = {
        engine,
        preamble: '\\usepackage{amsmath,amssymb}\n\\newcommand{\\R}{\\mathbb{R}}',
        body: 'Fuerza máxima: $\\vec{v} \\in \\R^3$ — año 2026',
        outputFormat: 'svg',
      };
      const res1 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload,
      });
      assert.equal(res1.statusCode, 200, `Expected 200 for ${engine}: ${res1.body}`);
      const b1 = res1.json();
      assert.equal(b1.ok, true);
      assert.ok(typeof b1.svg === 'string' && b1.svg.includes('<svg'));

      const res2 = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload,
      });
      assert.equal(res2.statusCode, 200);
      assert.equal(res2.json().cached, true);
    }

    // 2. Security: \write18 & \input{/etc/passwd} & \directlua blocked
    const pwnMarker = path.join(tmp.base, 'pwned.txt');
    const secRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/latex/compile',
      headers: authHeader,
      payload: {
        engine: 'pdflatex',
        body: `\\immediate\\write18{touch ${pwnMarker}}\\input{/etc/passwd}`,
      },
    });
    assert.equal(secRes.statusCode, 422);
    assert.equal(fs.existsSync(pwnMarker), false);
    assert.equal(secRes.body.includes('root:x:0:0'), false);

    for (const dangerous of ['\\@@input{/etc/passwd}', '\\verbatiminput{/etc/passwd}']) {
      const dRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: { engine: 'pdflatex', body: dangerous },
      });
      assert.equal(dRes.statusCode, 422);
    }

    // 2b. lualatex indirect Lua, ^^ trigraph escapes, etoolbox CS-synthesis, package allowlist & external file-I/O bypasses under both bwrap=1 and ADSTRATICA_TEX_USE_BWRAP=0
    const luaBypasses: Array<string | { preamble: string; body: string }> = [
      '\\csname directlua\\endcsname{tex.print("LUARAN")}',
      '\\csname latelua\\endcsname{tex.sprint("LATE")}',
      '\\begingroup\\catcode`\\@=0 @directlua{tex.print("CATCODE")}\\endgroup',
      '\\^^64irectlua{tex.print("HEXLUARAN")}',
      '\\direct^^6cua{tex.print("HEXLUARAN2")}',
      '\\begin{directlua}tex.print("BEGINLUA")\\end{directlua}',
      '\\makeatletter\\@nameuse{directlua}{tex.print("ATNAMEUSE")}\\makeatother',
      '\\ExplSyntaxOn\\use:c{directlua}{tex.print("BWRAP1_LUA_EXEC")}\\ExplSyntaxOff',
      '\\ExplSyntaxOn\\lua_now:n{tex.print("EXPL3_LUANOW")}\\ExplSyntaxOff',
      '\\UseName{directlua}{tex.print("USENAMELUA")}',
      '\\ExpandArgs{c}{directlua}{tex.print("EXPANDARGSLUA")}',
      // Iteration 4 Challenger etoolbox & tcolorbox CS-synthesis Lua bypasses
      { preamble: '\\usepackage{etoolbox}', body: '\\csuse{directlua}{tex.print("ETOOLBOXLUAOK")}' },
      { preamble: '\\usepackage{etoolbox}', body: '\\letcs\\mycmd{directlua}\\mycmd{tex.print("ETOOLBOXLETCSOK")}' },
      { preamble: '\\usepackage{etoolbox}', body: '\\csuse{scantokens}{\\csuse{directlua}{tex.print("ETOOLBOXSCAN")}}' },
      { preamble: '\\usepackage{etoolbox}\n\\usepackage{luacode}', body: '\\csuse{luaexec}{tex.print("ETOOLBOXLUAEXEC")}' },
      { preamble: '\\usepackage{etoolbox}', body: '\\csuse{latelua}{tex.sprint("ETOOLBOXLATELUA")}OK' },
      { preamble: '\\usepackage{tcolorbox}', body: '\\csuse{directlua}{tex.print("TCBETOOL")}' },
      // Comment-split & catcode/namespace invariants (including CR \r EOL)
      '\\direct%\nlua{tex.print("COMMENTSPLIT")}',
      '\\direct%\rlua{tex.print("COMMENTSPLIT_CR")}',
      '%\r\\directlua{tex.print("CR_COMMENT_LUA")}',
      '\\makeatletter\\let\\x\\@@input',
    ];
    const pathBypasses: Array<{ engine?: 'pdflatex' | 'xelatex' | 'lualatex'; preamble: string; body: string }> = [
      { preamble: '\\usepackage{verbatim}', body: '\\verbatiminput{"/etc/passwd"}' },
      { preamble: '\\usepackage{verbatim}', body: '\\verbatiminput*{"/etc/passwd"}' },
      { preamble: '\\usepackage{listings}', body: '\\lstinputlisting[firstline=1]{/etc/passwd}' },
      { preamble: '\\usepackage{listings}', body: '\\lstinputlisting[caption={[1]}]{/etc/passwd}' },
      { preamble: '\\usepackage{verbatim}', body: '\\def\\secretp{/etc/passwd}\n\\verbatiminput{\\secretp}' },
      { preamble: '\\usepackage{fancyvrb}', body: '\\VerbatimInput[fontsize=\\small]{/etc/passwd}' },
      { preamble: '\\usepackage{fancyvrb}', body: '\\BVerbatimInput{/etc/passwd}' },
      { preamble: '\\usepackage{fancyvrb}', body: '\\LVerbatimInput{/etc/passwd}' },
      { preamble: '\\usepackage{fancyvrb}', body: '\\SVerbatimInput{/etc/passwd}' },
      { preamble: '\\usepackage{catchfile}', body: '\\CatchFileDef{\\myvar}{/etc/passwd}{}' },
      { preamble: '\\usepackage{catchfile}', body: '\\CatchFileEdef{\\myvar}{/etc/passwd}{}' },
      { preamble: '\\usepackage{pgfplots}', body: '\\pgfplotstableread{/etc/passwd}{\\tbl}' },
      { preamble: '\\usepackage{csvsimple}', body: '\\csvautotabular{/etc/passwd}' },
      { preamble: '\\usepackage{csvsimple}', body: '\\csvreader{/etc/passwd}{}{\\csvcoli}' },
      { preamble: '\\usepackage{datatool}', body: '\\DTLloaddb{pw}{/etc/passwd}' },
      { preamble: '\\usepackage{import}', body: '\\import{/etc/}{passwd}' },
      { preamble: '\\usepackage{import}', body: '\\subimport{/etc/}{passwd}' },
      { preamble: '', body: '\\InputIfFileExists{/etc/passwd}{}{}' },
      { preamble: '\\usepackage{graphicx}', body: '\\includegraphics[alt={[1]}]{/etc/passwd}' },
      { preamble: '', body: '\\begin{filecontents*}{x.txt}\nsecret\n\\end{filecontents*}' },
      { preamble: '', body: '\\^^77rite18{echo PWN}' },
      { preamble: '', body: '\\^^69nput{/etc/passwd}' },
      { preamble: '', body: '\\ExplSyntaxOn\\use:c{verbatiminput}{/etc/passwd}\\ExplSyntaxOff' },
      { preamble: '', body: '\\ExplSyntaxOn\\file_input:n{/etc/passwd}\\ExplSyntaxOff' },
      { preamble: '', body: '\\ExplSyntaxOn\\ior_open:Nn\\g_tmpa_ior{/etc/passwd}\\ior_get:NN\\g_tmpa_ior\\l_tmpa_tl\\tl_use:N\\l_tmpa_tl\\ExplSyntaxOff' },
      { preamble: '', body: '\\ExplSyntaxOn\\file_get:nnN{/etc/passwd}{}\\l_tmpa_tl\\tl_use:N\\l_tmpa_tl\\ExplSyntaxOff' },
      { preamble: '\\usepackage{verbatim}', body: '\\UseName{verbatiminput}{/etc/passwd}' },
      { preamble: '\\usepackage{fancyvrb}', body: '\\UseName{BVerbatimInput}{/etc/passwd}' },
      { preamble: '\\usepackage{listings}', body: '\\UseName{lstinputlisting}{/etc/passwd}' },
      { preamble: '\\usepackage{moreverb}', body: '\\verbatimtabinput{/etc/passwd}' },
      { preamble: '\\usepackage{moreverb}', body: '\\begin{boxedverbatim}\nsecret\n\\end{boxedverbatim}' },
      { preamble: '\\usepackage{moreverb}', body: '\\begin{verbatimwrite}{out.txt}\nsecret\n\\end{verbatimwrite}' },
      { preamble: '\\usepackage{embedfile}', body: '\\embedfile{/etc/passwd}ok' },
      { preamble: '\\usepackage{attachfile}', body: '\\textattachfile{/etc/passwd}{click}' },
      { preamble: '', body: '\\immediate\\pdfobj file {/etc/passwd}OK' },
      { preamble: '\\usepackage{pdfpages}', body: '\\includepdf{/etc/passwd}' },
      { preamble: '\\usepackage{tcolorbox}', body: '\\tcbinputlisting{listing file=/etc/passwd}' },
      // Iteration 4 Challenger etoolbox + tcolorbox file-read bypasses
      { preamble: '\\usepackage{etoolbox}\n\\usepackage{verbatim}', body: '\\csuse{verbatiminput}{/etc/passwd}' },
      { preamble: '\\usepackage{etoolbox}\n\\usepackage{moreverb}', body: '\\csuse{verbatimtabinput}{/etc/passwd}' },
      { preamble: '\\usepackage{etoolbox}', body: '\\csuse{@@input}{/etc/hostname}' },
      { preamble: '\\usepackage{tcolorbox}', body: '\\csuse{@@input}{/etc/hostname}' },
      // Iteration 4 Challenger uncovered package bypasses
      { preamble: '\\usepackage{verbatimbox}', body: '\\verbfilebox{/etc/passwd}\\theverbbox' },
      { preamble: '\\usepackage{sverb}', body: '\\verbinput{/etc/passwd}' },
      { preamble: '\\usepackage{navigator}', body: '\\embeddedfile{pw}{/etc/passwd}OK' },
      { preamble: '\\usepackage{showexpl}', body: '\\LTXinputExample{/etc/hostname}' },
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot table [col sep=colon, header=false, x index=2, y index=3] {/etc/passwd};\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot file {/etc/passwd};\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\plot table {/etc/passwd};\\end{axis}\\end{tikzpicture}',
      },
      { preamble: '\\usepackage{incgraph}', body: '\\incgraph{/etc/passwd}' },
      { preamble: '\\usepackage{pdfoverlay}', body: '\\pdfoverlaySetPDF{/etc/passwd}OK' },
      { preamble: '\\usepackage{biblatex}', body: '\\addbibresource{/etc/passwd}' },
      { preamble: '\\usepackage{newfile}', body: '\\openinputfile{/etc/passwd}{\\f}' },
      { preamble: '\\usepackage{subfiles}', body: '\\subfileinclude{/etc/passwd}' },
      // Iteration 4 Challenger graphicx indirection & 2-level nested bracket bypasses
      { preamble: '\\usepackage{graphicx}', body: '\\def\\p{/etc/passwd}\\includegraphics{\\p}' },
      { preamble: '\\usepackage{graphicx}', body: '\\graphicspath{{/etc/}}\\includegraphics{passwd}' },
      { preamble: '\\usepackage{graphicx}', body: '\\includegraphics[alt={a[b[c]]}]{/etc/passwd}' },
      { preamble: '\\usepackage{graphicx}', body: '\\let\\ig\\includegraphics\\ig{/etc/passwd}' },
      // Structural invariants
      { preamble: '\\usepackage{/etc/passwd}', body: 'Hello' },
      { preamble: '', body: '\\documentclass{/etc/passwd}\\begin{document}Hello\\end{document}' },
      { preamble: '\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}[tempfile=/etc/passwd]\\tcbusetemp\\end{tcolorbox}' },
      { preamble: '\\usepackage[minted]{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\usepackage[most]{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\usepackage{tikz}\n\\usetikzlibrary{external}', body: 'Hi' },
      { preamble: '\\usepackage{tcolorbox}\n\\tcbuselibrary{minted}', body: 'Hi' },
      // Iteration 6 fixes: PassOptionsToPackage/Class/ExecuteOptions
      { preamble: '\\PassOptionsToPackage{all}{tcolorbox}\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\PassOptionsToPackage{minted}{tcolorbox}\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\PassOptionsToPackage{external}{tcolorbox}\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\PassOptionsToPackage{listings}{tcolorbox}\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}Hi\\end{tcolorbox}' },
      { preamble: '\\PassOptionsToPackage{foo}{etoolbox}\\usepackage{amsmath}', body: 'Hi' },
      { preamble: '\\PassOptionsToClass{foo}{nonexistent_cls}\\documentclass{article}', body: '\\begin{document}Hi\\end{document}' },
      { preamble: '', body: '\\ExecuteOptions{all}' },
      // Iteration 6 fixes: xelatex \special driver primitive
      { engine: 'xelatex', preamble: '', body: '\\special{pdf:image width 5cm (/etc/passwd)}OK' },
      // Iteration 6 fixes: stripTexComments token-merging & CR \r handling
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot%c\n table [col sep=colon, header=false, x index=2, y index=3] {/etc/passwd};\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot%c\r table {/etc/passwd};\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{tikz}',
        body: '\\begin{tikzpicture}\\draw (0,0) plot%c\n file{/etc/passwd};\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{tikz}',
        body: '\\begin{tikzpicture}\\draw (0,0) plot%c\r file{/etc/passwd};\\end{tikzpicture}',
      },
      // Iteration 6 fixes: TikZ plot preceding-delimiter check
      { preamble: '\\usepackage{tikz}', body: '\\begin{tikzpicture}\\draw (0,0)plot file{/etc/passwd};\\end{tikzpicture}' },
      { preamble: '\\usepackage{tikz}', body: '\\begin{tikzpicture}\\draw (0,0)--plot file{/etc/passwd};\\end{tikzpicture}' },
      { preamble: '\\usepackage{tikz}', body: '\\begin{tikzpicture}\\draw (0,0){plot file{/etc/passwd}};\\end{tikzpicture}' },
      { preamble: '\\usepackage{tikz}', body: '\\begin{tikzpicture}\\draw (0,0),plot file{/etc/passwd};\\end{tikzpicture}' },
      { preamble: '\\usepackage{tikz}', body: '\\begin{tikzpicture}\\draw (0,0):plot file{/etc/passwd};\\end{tikzpicture}' },
      // Iteration 6 fixes: \pgfdeclareimage, \pgfdeclaremask & \tcbincludegraphics
      { preamble: '\\usepackage{tikz}', body: '\\pgfdeclareimage{leak}{/etc/passwd}\\pgfuseimage{leak}' },
      { preamble: '\\usepackage{tikz}', body: '\\pgfdeclaremask{leakmask}{/etc/passwd}OK' },
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\tcbincludegraphics{/etc/passwd}' },
      // Iteration 6 fixes: tcolorbox skins/many graphics keys & braced {key}=
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, watermark graphics=/etc/passwd]hi\\end{tcolorbox}' },
      { preamble: '\\usepackage[many]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, fill image=/etc/passwd]hi\\end{tcolorbox}' },
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, fill stretch image=/etc/passwd]hi\\end{tcolorbox}' },
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, interior style image=/etc/passwd]hi\\end{tcolorbox}' },
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, graphics directory=/etc]hi\\end{tcolorbox}' },
      { preamble: '\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}[{savelowerto}=lower_out.tex]top\\tcblower bottom\\end{tcolorbox}' },
      { preamble: '\\usepackage[skins]{tcolorbox}', body: '\\begin{tcolorbox}[enhanced, {watermark graphics}=/etc/passwd]hi\\end{tcolorbox}' },
    ];

    const prevTexBwrap = process.env.ADSTRATICA_TEX_USE_BWRAP;
    try {
      for (const bwrapMode of ['1', '0'] as const) {
        process.env.ADSTRATICA_TEX_USE_BWRAP = bwrapMode;
        for (const luaBypass of luaBypasses) {
          const payload =
            typeof luaBypass === 'string'
              ? { engine: 'lualatex', outputFormat: 'pdf', body: luaBypass }
              : { engine: 'lualatex', outputFormat: 'pdf', preamble: luaBypass.preamble, body: luaBypass.body };
          const lRes = await ctx.app.inject({
            method: 'POST',
            url: '/api/v1/mindspace/latex/compile',
            headers: authHeader,
            payload,
          });
          assert.equal(lRes.statusCode, 422, `Expected 422 (bwrap=${bwrapMode}) for lualatex payload: ${JSON.stringify(luaBypass)}`);
          assert.equal(lRes.json().code, 'FORBIDDEN_TEX_PRIMITIVE');
        }

        for (const pathBypass of pathBypasses) {
          const pRes = await ctx.app.inject({
            method: 'POST',
            url: '/api/v1/mindspace/latex/compile',
            headers: authHeader,
            payload: {
              engine: pathBypass.engine ?? 'pdflatex',
              outputFormat: 'pdf',
              preamble: pathBypass.preamble,
              body: pathBypass.body,
            },
          });
          assert.equal(pRes.statusCode, 422, `Expected 422 (bwrap=${bwrapMode}) for path bypass: ${pathBypass.body}`);
          assert.equal(pRes.json().code, 'FORBIDDEN_TEX_PRIMITIVE');
        }
      }
    } finally {
      if (prevTexBwrap === undefined) {
        delete process.env.ADSTRATICA_TEX_USE_BWRAP;
      } else {
        process.env.ADSTRATICA_TEX_USE_BWRAP = prevTexBwrap;
      }
    }

    // 2c. Legitimate LaTeX with inputenc, mathtools, listings, verbatim, tcolorbox, includeonly, graphicx & single-caret math still compiles 200
    const legitRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/latex/compile',
      headers: authHeader,
      payload: {
        engine: 'pdflatex',
        preamble: '\\usepackage[utf8]{inputenc}\n\\usepackage{amsmath,amssymb,mathtools}',
        body: 'Single caret math: $x^2 + y^{2^3} + e^{-x^2}$ — cálculo',
        outputFormat: 'svg',
      },
    });
    assert.equal(legitRes.statusCode, 200, `Expected 200 for legitimate LaTeX: ${legitRes.body}`);
    assert.ok(legitRes.json().svg?.includes('<svg'));

    const legitPdfCases: Array<{ engine?: 'pdflatex' | 'xelatex' | 'lualatex'; preamble: string; body: string }> = [
      {
        preamble: '\\usepackage{listings}',
        body: '\\begin{lstlisting}\nx = 1\n\\end{lstlisting}',
      },
      {
        preamble: '',
        body: '\\begin{verbatim}\nraw\n\\end{verbatim}',
      },
      {
        preamble: '\\usepackage{tcolorbox}',
        body: '\\begin{tcolorbox}\nBox content\n\\end{tcolorbox}',
      },
      {
        engine: 'lualatex',
        preamble: '\\usepackage{tcolorbox}',
        body: '\\begin{tcolorbox}\nLua box content\n\\end{tcolorbox}',
      },
      {
        preamble: '\\includeonly{chap1}\n\\newcommand{\\important}[1]{\\textbf{#1}}',
        body: '\\important{Note}',
      },
      {
        preamble: '',
        body: '\\includeonly{chap1}\nHello includeonly in body',
      },
      {
        preamble: '\\usepackage{graphicx}',
        body: '\\includegraphics[width=2cm]{example-image-a}',
      },
      {
        preamble: '\\usepackage{pgfplots}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot {x^2};\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{tikz}\n\\usetikzlibrary{arrows.meta}',
        body: '\\begin{tikzpicture}\\draw[->] (0,0) -- (1,0);\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{tikz}',
        body: '\\pgfdeclareimage[width=2cm]{logo}{example-image-a}\\pgfuseimage{logo}',
      },
      {
        preamble: '\\PassOptionsToPackage{skins}{tcolorbox}\\usepackage{tcolorbox}',
        body: '\\begin{tcolorbox}[enhanced,title=SkinBox]Valid\\end{tcolorbox}',
      },
      {
        engine: 'pdflatex',
        preamble: '\\usepackage{graphicx,tikz,xcolor,hyperref}',
        body: '\\textcolor{blue}{OK} \\includegraphics[width=1cm]{example-image-a} \\href{https://example.com}{Link}',
      },
      {
        engine: 'xelatex',
        preamble: '\\usepackage{graphicx,tikz,xcolor,hyperref}',
        body: '\\textcolor{blue}{OK} \\includegraphics[width=1cm]{example-image-a} \\href{https://example.com}{Link}',
      },
      {
        engine: 'lualatex',
        preamble: '\\usepackage{graphicx,tikz,xcolor,tcolorbox,amsmath,amssymb}',
        body: '\\begin{tcolorbox}\\textcolor{blue}{OK} $\\mathbb{R}$ \\includegraphics[width=1cm]{example-image-a}\\end{tcolorbox}',
      },
    ];
    for (const lc of legitPdfCases) {
      const lcRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: {
          engine: lc.engine ?? 'pdflatex',
          preamble: lc.preamble,
          body: lc.body,
          outputFormat: 'pdf',
        },
      });
      assert.equal(lcRes.statusCode, 200, `Expected 200 for legitimate PDF LaTeX (${lc.body}): ${lcRes.body}`);
    }

    // 3. Missing package / syntax error -> 422 with log
    const badPkg = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/latex/compile',
      headers: authHeader,
      payload: {
        engine: 'pdflatex',
        preamble: '\\usepackage{nonexistent_fake_pkg_xyz}',
        body: 'Hello',
      },
    });
    assert.equal(badPkg.statusCode, 422);
    assert.ok(badPkg.json().log.includes('nonexistent_fake_pkg_xyz'));

    // 4. Infinite macro loop -> timeout 408
    const loopRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/latex/compile',
      headers: authHeader,
      payload: {
        engine: 'pdflatex',
        body: '\\def\\infloop{\\infloop}\\infloop',
      },
    });
    assert.equal(loopRes.statusCode, 408);

    // 5. luaguard.lua clears package.loaded.lfs/debug/ffi and blocks require("lfs")
    const luaCheckDir = fs.mkdtempSync(path.join(os.tmpdir(), 'adstratica-luaguard-'));
    try {
      fs.writeFileSync(path.join(luaCheckDir, 'luaguard.lua'), buildLuaGuardScript(luaCheckDir), 'utf8');
      fs.writeFileSync(
        path.join(luaCheckDir, 'doc.tex'),
        [
          '\\documentclass{article}',
          '\\directlua{dofile("luaguard.lua")}',
          '\\directlua{',
          '  local ok_lfs, _ = pcall(require, "lfs")',
          '  texio.write_nl("term and log", "LG_LOADED_LFS=" .. tostring(package.loaded.lfs))',
          '  texio.write_nl("term and log", "LG_LOADED_DEBUG=" .. tostring(package.loaded.debug))',
          '  texio.write_nl("term and log", "LG_LOADED_FFI=" .. tostring(package.loaded.ffi))',
          '  texio.write_nl("term and log", "LG_REQ_LFS=" .. tostring(ok_lfs))',
          '  texio.write_nl("term and log", "LG_OS_KPSEPOPEN=" .. tostring(os.kpsepopen))',
          '}',
          '\\begin{document}OK\\end{document}',
        ].join('\n'),
        'utf8',
      );
      execFileSync(
        '/usr/bin/lualatex',
        ['--no-shell-escape', '--safer', '-interaction=nonstopmode', 'doc.tex'],
        { cwd: luaCheckDir, stdio: 'ignore' },
      );
      const luaLog = fs.readFileSync(path.join(luaCheckDir, 'doc.log'), 'utf8');
      assert.ok(luaLog.includes('LG_LOADED_LFS=nil'));
      assert.ok(luaLog.includes('LG_LOADED_DEBUG=nil'));
      assert.ok(luaLog.includes('LG_LOADED_FFI=nil'));
      assert.ok(luaLog.includes('LG_REQ_LFS=false'));
      assert.ok(luaLog.includes('LG_OS_KPSEPOPEN=nil'));
    } finally {
      fs.rmSync(luaCheckDir, { recursive: true, force: true });
    }
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space F10 TeX Live Iteration 7: TeX-faithful lexer, structural pgfkeys, non-skipping traversal, Layer B runtime guard & bwrap cache isolation', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  const iter7Bypasses: Array<{ engine?: 'pdflatex' | 'xelatex' | 'lualatex'; preamble: string; body: string }> = [
    // Dual-comment splits, plotfile/plotfunction, \addplot + plot/function
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot%c1\n ta%c2\n ble [col sep=colon, header=false, x index=2, y index=3] {/etc/passwd};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot3%c1\n ta%c2\n ble {/etc/passwd};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot+%c1\n ta%c2\n ble {/etc/passwd};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot[blue] plot table {/etc/passwd};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot+plotfile{/etc/passwd};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}\\addplot[blue] function {x};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{tikz}',
      body: '\\begin{tikzpicture}\\draw (0,0) plot%c1\n fi%c2\n le {/etc/passwd};\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{tikz}',
      body: '\\begin{tikzpicture}\\draw (0,0) plotfile{/etc/passwd};\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{tikz}',
      body: '\\begin{tikzpicture}\\draw (0,0) plot[smooth]file{/etc/passwd};\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{tikz}',
      body: '\\begin{tikzpicture}\\draw (0,0) plotfunction{x};\\end{tikzpicture}',
    },
    // pgfkeys handlers, forwarding, .cd, /utils/exec, /handlers, pgfplots table keys
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,watermark graphics/.try=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,fill stretch image/.try=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,/tcb/watermark graphics/.try=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,frame style image/.try=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,watermark graphics/.expanded=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,watermark graphics/.default=/etc/passwd]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage{tcolorbox}',
      body: '\\begin{tcolorbox}[savelowerto/.try=leaked_lower.tex]top\\tcblower bottom\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,{watermark graphics/.try}=example-image-a.png]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\tcbset{watermark graphics/.try=example-image-a.png}\\begin{tcolorbox}[enhanced]Hi\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage{tcolorbox}',
      body: '\\begin{tcolorbox}[myk/.forward to=/tcb/savelowerto, myk=leaked.tex]A\\tcblower B\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage{tcolorbox}',
      body: '\\begin{tcolorbox}[myk/.link=/tcb/savelowerto, myk=leaked.tex]A\\tcblower B\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}',
      body: '\\begin{tcolorbox}[enhanced,myk/.style={watermark graphics=example-image-a.png}, myk]Hi\\end{tcolorbox}',
    },
    { preamble: '\\usepackage{tcolorbox}\\tcbset{/tcb/library/.cd, minted}', body: 'Hi' },
    { preamble: '\\usepackage{tcolorbox}\\pgfqkeys{/tcb/library}{all}', body: 'Hi' },
    { preamble: '\\usepackage{tikz}', body: '\\pgfkeys{/utils/exec={\\input{/etc/passwd}}}Hi' },
    { preamble: '\\usepackage{tikz}', body: '\\pgfkeys{/handlers/.myh/.code={ok}}Hi' },
    { preamble: '\\usepackage{tcolorbox}', body: '\\pgfkeyssetvalue{/tcb/savelowerto}{out.tex}Hi' },
    { preamble: '\\usepackage{tcolorbox}', body: '\\newtcolorbox{mybox}{savelowerto=out.tex}Hi' },
    { preamble: '\\usepackage{tcolorbox}', body: '\\begin{tcolorbox}[record]Hi\\end{tcolorbox}' },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}[patch table=/etc/passwd]\\addplot {x};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}[xticklabels from table={/etc/passwd}{0}]\\addplot {x};\\end{axis}\\end{tikzpicture}',
    },
    {
      preamble: '\\usepackage{pgfplots}',
      body: '\\begin{tikzpicture}\\begin{axis}[plot graphics/src=example-image-a.png]\\addplot {x};\\end{axis}\\end{tikzpicture}',
    },
    // Non-skipping traversal & global class options
    {
      preamble: '',
      body: '\\documentclass[\\PassOptionsToPackage{all}{tcolorbox}]{article}\\begin{document}Hi\\end{document}',
    },
    {
      preamble: '\\usepackage{tcolorbox}\\tcbuselibrary[\\pgfdeclareimage{x}{/etc/passwd}]{skins}',
      body: 'Hi',
    },
    {
      preamble: '\\usepackage{tikz}\\usetikzlibrary[\\PassOptionsToPackage{all}{tcolorbox}]{arrows}',
      body: 'Hi',
    },
    {
      preamble: '\\usepackage{pgfplots}\\usepgfplotslibrary[\\PassOptionsToPackage{all}{tcolorbox}]{units}',
      body: 'Hi',
    },
    {
      preamble: '\\usepackage{tikz}',
      body: '\\pgfdeclareimage{\\PassOptionsToPackage{all}{tcolorbox}}{example-image-a}',
    },
    {
      preamble: '',
      body: '\\documentclass[minted]{article}\\usepackage{tcolorbox}\\begin{document}Hi\\end{document}',
    },
    {
      preamble: '',
      body: '\\documentclass[external]{article}\\usepackage{tcolorbox}\\begin{document}Hi\\end{document}',
    },
    {
      preamble: '',
      body: '\\documentclass[all]{article}\\usepackage{tcolorbox}\\begin{document}Hi\\end{document}',
    },
    {
      preamble: '\\PassOptionsToClass{all}{article}',
      body: '\\documentclass{article}\\usepackage{tcolorbox}\\begin{document}Hi\\end{document}',
    },
    // Additional forbidden macros
    { preamble: '\\usepackage{tcolorbox}', body: '\\tcbstartrecording' },
    { preamble: '\\usepackage{pgfplots}', body: '\\usepgfkeyslibrary{ext.shapes.unrect}' },
    { preamble: '\\usepackage{pgfplots}', body: '\\pgfplotstablesort{\\tbl}{/etc/passwd}' },
    // Layer B TeX runtime guard: macro-expanded keys bypass static AST, caught at TeX runtime
    {
      preamble: '\\usepackage{tcolorbox}\\newcommand{\\myk}{savelowerto}',
      body: '\\begin{tcolorbox}[\\myk=leaked_runtime.tex]A\\tcblower B\\end{tcolorbox}',
    },
    {
      preamble: '\\usepackage[skins]{tcolorbox}\\newcommand{\\mywg}{watermark graphics/.try}',
      body: '\\begin{tcolorbox}[enhanced,\\mywg=example-image-a.png]Hi\\end{tcolorbox}',
    },
  ];

  const prevTexBwrap = process.env.ADSTRATICA_TEX_USE_BWRAP;
  try {
    for (const bwrapMode of ['1', '0'] as const) {
      process.env.ADSTRATICA_TEX_USE_BWRAP = bwrapMode;
      for (const bypass of iter7Bypasses) {
        const res = await ctx.app.inject({
          method: 'POST',
          url: '/api/v1/mindspace/latex/compile',
          headers: authHeader,
          payload: {
            engine: bypass.engine ?? 'pdflatex',
            outputFormat: 'pdf',
            preamble: bypass.preamble,
            body: bypass.body,
          },
        });
        assert.equal(res.statusCode, 422, `Expected 422 (bwrap=${bwrapMode}) for bypass: ${bypass.body}`);
        assert.equal(res.json().code, 'FORBIDDEN_TEX_PRIMITIVE');
      }
    }

    // Legitimate compatibility checks under Iteration 7 guards
    const legitCases: Array<{ engine?: 'pdflatex' | 'xelatex' | 'lualatex'; preamble: string; body: string }> = [
      {
        preamble: '\\usepackage[many]{tcolorbox}',
        body: '\\begin{tcolorbox}[enhanced,title={See [record] in notes},drop shadow,watermark text=OK]Upper\\tcblower Lower\\end{tcolorbox}\\begin{tcolorbox}[marker]Marked\\end{tcolorbox}',
      },
      {
        preamble: '\\usepackage{pgfplots}\\usepgfplotslibrary{fillbetween}',
        body: '\\begin{tikzpicture}\\begin{axis}\\addplot[name path=A] coordinates {(0,0) (1,1)};\\addplot[name path=B] {x^2};\\addplot fill between[of=A and B];\\end{axis}\\end{tikzpicture}',
      },
      {
        preamble: '\\usepackage{tikz}',
        body: '\\begin{tikzpicture}\\draw plot coordinates {(0,0) (1,1)};\\end{tikzpicture}',
      },
      {
        preamble: '',
        body: '\\PassOptionsToPackage{utf8}{inputenc}\\PassOptionsToClass{12pt}{article}\\documentclass[12pt,a4paper]{article}\\begin{document}Math $\\sqrt[3]{x} + [0, 1) + [1, 2]$\\end{document}',
      },
      {
        preamble: '\\PassOptionsToPackage{utf8}{inputenc}',
        body: 'Preamble PassOptionsToPackage OK',
      },
    ];
    for (const lc of legitCases) {
      const lcRes = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: {
          engine: lc.engine ?? 'pdflatex',
          preamble: lc.preamble,
          body: lc.body,
          outputFormat: 'pdf',
        },
      });
      assert.equal(lcRes.statusCode, 200, `Expected 200 for legitimate Iteration 7 LaTeX (${lc.body}): ${lcRes.body}`);
    }

    // Cache isolation between ADSTRATICA_TEX_USE_BWRAP=0 and ADSTRATICA_TEX_USE_BWRAP=1
    if (fs.existsSync('/usr/bin/bwrap')) {
      const cacheTestPayload = {
        engine: 'pdflatex' as const,
        preamble: '\\usepackage{amsmath}',
        body: 'Cache isolation check: $\\alpha + \\beta = \\gamma$',
        outputFormat: 'pdf' as const,
      };
      process.env.ADSTRATICA_TEX_USE_BWRAP = '0';
      const b0Res = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: cacheTestPayload,
      });
      assert.equal(b0Res.statusCode, 200);
      assert.equal(b0Res.json().cached, false);

      process.env.ADSTRATICA_TEX_USE_BWRAP = '1';
      const b1First = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: cacheTestPayload,
      });
      assert.equal(b1First.statusCode, 200);
      assert.equal(b1First.json().cached, false, 'bwrap=0 cache entry must NOT satisfy bwrap=1 compile');

      const b1Second = await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/latex/compile',
        headers: authHeader,
        payload: cacheTestPayload,
      });
      assert.equal(b1Second.statusCode, 200);
      assert.equal(b1Second.json().cached, true);
    }
  } finally {
    if (prevTexBwrap === undefined) {
      delete process.env.ADSTRATICA_TEX_USE_BWRAP;
    } else {
      process.env.ADSTRATICA_TEX_USE_BWRAP = prevTexBwrap;
    }
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space F11 Live bwrap: multi-language execution, --unshare-net, secret isolation, ephemeral /tmp, bounded stdout & timeout', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  // Start a local HTTP server to prove bwrap cannot reach host loopback
  let hostHits = 0;
  const server = http.createServer((_req, res) => {
    hostHits++;
    res.end('EXFIL');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const hostPort = addr.port;

  try {
    const runCode = async (language: string, code: string, timeoutMs?: number) => {
      return ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/code/execute',
        headers: authHeader,
        payload: {
          language,
          code,
          approved: true,
          codeHash: sha256(code),
          ...(timeoutMs ? { timeoutMs } : {}),
        },
      });
    };

    // 1. Multi-language (python, node, bash)
    const pyRes = await runCode('python', 'print(6 * 7)');
    assert.equal(pyRes.statusCode, 200);
    assert.equal(pyRes.json().exitCode, 0);
    assert.equal(pyRes.json().stdout.trim(), '42');

    const jsRes = await runCode('node', "console.log('NODE_OK_' + (2+3))");
    assert.equal(jsRes.statusCode, 200);
    assert.equal(jsRes.json().exitCode, 0);
    assert.equal(jsRes.json().stdout.trim(), 'NODE_OK_5');

    const shRes = await runCode('bash', 'echo BASH_OK=$((4*5))');
    assert.equal(shRes.statusCode, 200);
    assert.equal(shRes.json().exitCode, 0);
    assert.equal(shRes.json().stdout.trim(), 'BASH_OK=20');

    const rbRes = await runCode('ruby', 'puts "RUBY_OK:#{1 + 2}"');
    assert.equal(rbRes.statusCode, 200);
    assert.equal(rbRes.json().exitCode, 0);
    assert.equal(rbRes.json().stdout.trim(), 'RUBY_OK:3');

    const luaRes = await runCode('lua', 'print("LUA_OK:" .. (1 + 2))');
    assert.equal(luaRes.statusCode, 200);
    assert.equal(luaRes.json().exitCode, 0);
    assert.equal(luaRes.json().stdout.trim(), 'LUA_OK:3');

    const cRes = await runCode(
      'c',
      '#include <stdio.h>\nint main(void){ printf("C_OK:%d\\n", 1+2); return 0; }',
    );
    assert.equal(cRes.statusCode, 200);
    assert.equal(cRes.json().exitCode, 0);
    assert.equal(cRes.json().stdout.trim(), 'C_OK:3');

    const cppRes = await runCode(
      'cpp',
      '#include <iostream>\n#include <vector>\nint main(){ std::vector<int> v{1,2}; std::cout << "CPP_OK:" << (v[0]+v[1]) << std::endl; return 0; }',
    );
    assert.equal(cppRes.statusCode, 200);
    assert.equal(cppRes.json().exitCode, 0);
    assert.equal(cppRes.json().stdout.trim(), 'CPP_OK:3');

    // 2. Network isolation (--unshare-net)
    const netCode = `
import socket
for target in [('1.1.1.1', 80), ('127.0.0.1', ${hostPort})]:
    try:
        s = socket.create_connection(target, timeout=1.0)
        s.close()
        print('CONNECTED', target)
    except Exception as e:
        print('BLOCKED', type(e).__name__)
`;
    const netRes = await runCode('python', netCode);
    assert.equal(netRes.statusCode, 200);
    assert.equal(netRes.json().stdout.includes('CONNECTED'), false);
    assert.ok(netRes.json().stdout.includes('BLOCKED'));
    assert.equal(hostHits, 0);

    // 3. Host secret & ephemeral /tmp isolation
    const secretProbe = `
import os
for p in ['/etc/shadow', os.path.expanduser('~/.config/ttrpg-copilot/token')]:
    try:
        open(p, 'rb').read(16)
        print('EXPOSED', p)
    except Exception:
        print('ISOLATED', p)
open('/tmp/ephemeral_test.txt', 'w').write('x')
`;
    const secRes = await runCode('python', secretProbe);
    assert.equal(secRes.statusCode, 200);
    assert.equal(secRes.json().stdout.includes('EXPOSED'), false);
    assert.ok(secRes.json().stdout.includes('ISOLATED'));
    assert.equal(fs.existsSync('/tmp/ephemeral_test.txt'), false);

    const secRes2 = await runCode('python', "import os; print('EXISTS=' + str(os.path.exists('/tmp/ephemeral_test.txt')))");
    assert.equal(secRes2.statusCode, 200);
    assert.ok(secRes2.json().stdout.includes('EXISTS=False'));

    // 4. Bounded stdout (10 MB burst)
    const burstRes = await runCode('python', "for _ in range(500):\n    print('A' * 20000)");
    assert.equal(burstRes.statusCode, 200);
    assert.equal(burstRes.json().truncated, true);
    assert.ok(burstRes.json().stdout.length <= 262_144);

    // 5. Timeout containment
    const loopRes = await runCode('python', 'while True:\n    pass', 1000);
    assert.equal(loopRes.statusCode, 200);
    assert.equal(loopRes.json().timedOut, true);
  } finally {
    server.close();
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space F12 PDF Export: selection, layer, multi-layer, linked full-file, note toggles, UTF-8 Spanish/CLP & zero code execution', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  try {
    const l0 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/layers',
        headers: authHeader,
        payload: { name: 'Export Layer 0' },
      })
    ).json().layer;
    const l1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/layers',
        headers: authHeader,
        payload: { name: 'Export Layer 1' },
      })
    ).json().layer;

    // Empty selection -> 400
    const emptySel = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: { mode: 'selection', layerId: l0.id, objectIds: [] },
    });
    assert.equal(emptySel.statusCode, 400);

    // Nonexistent layer -> 404
    const missingLayer = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: { mode: 'layer', layerId: 'layer_missing_999' },
    });
    assert.equal(missingLayer.statusCode, 404);

    const sentinelPath = path.join(tmp.base, 'pdf_no_exec_sentinel.txt');
    const n1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: {
          layerId: l0.id,
          text: `# Arriendo año 2026\n\n$450.000 CLP — café & ñandú (antes $500.000 CLP)\n\nInline $E=mc^2$\n\n\`\`\`python\nopen(${JSON.stringify(sentinelPath)}, 'w').write('PWN')\nprint('CODE_SOURCE_VISIBLE')\n\`\`\``,
          displayMode: 'inline',
        },
      })
    ).json().node;

    const n2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: {
          layerId: l0.id,
          text: 'UNSELECTED_NODE_TOKEN',
          displayMode: 'sticky',
        },
      })
    ).json().node;
    assert.ok(n2.id);

    // Linked full-file expansion on l1 via cross-layer link
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/notes',
      headers: authHeader,
      payload: {
        path: 'notes/LinkedPdfTarget.md',
        content: '# Linked Target\n\nLINKED_FULLFILE_BODY_TOKEN',
        layerId: l1.id,
        displayMode: 'full-file',
      },
    });
    const l1Nodes = (
      await ctx.app.inject({
        method: 'GET',
        url: `/api/v1/mindspace/nodes?layerId=${l1.id}`,
        headers: authHeader,
      })
    ).json().nodes;
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/links',
      headers: authHeader,
      payload: {
        fromLayerId: l0.id,
        fromNodeId: n1.id,
        toLayerId: l1.id,
        toNodeId: l1Nodes[0].id,
        shared: true,
        label: 'full expansion',
      },
    });

    // Visible & Hidden z-notes (including z-note on cross-layer linked full-file target in l1)
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: l1.id,
        targetType: 'full-file',
        targetId: l1Nodes[0].id,
        text: 'CROSS_LAYER_FULLFILE_ZNOTE_VISIBLE',
        visible: true,
        zIndex: 12,
      },
    });
    const visibleZnRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        targetType: 'node',
        targetId: n1.id,
        text: 'VISIBLE_ZNOTE_TOKEN',
        visible: true,
        zIndex: 10,
      },
    });
    const visibleZn = visibleZnRes.json().note;
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        targetType: 'note',
        targetId: visibleZn.id,
        text: 'NESTED_SELECTION_ZNOTE_TOKEN',
        visible: true,
        zIndex: 15,
      },
    });
    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        targetType: 'node',
        targetId: n1.id,
        text: 'HIDDEN_ZNOTE_TOKEN',
        visible: false,
        zIndex: 20,
      },
    });

    // Selection export of n1 with notes ON
    const pdfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: {
        mode: 'selection',
        layerId: l0.id,
        objectIds: [n1.id],
        includeLinkedExpansions: true,
        showNotes: true,
      },
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(fs.existsSync(sentinelPath), false, 'PDF export must NEVER execute code blocks');

    const pdfPath = path.join(tmp.base, 'selection.pdf');
    fs.writeFileSync(pdfPath, pdfRes.rawPayload);
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('utf8'), '%PDF-');

    const extracted = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    assert.ok(extracted.includes('año'));
    assert.ok(extracted.includes('$450.000'));
    assert.ok(extracted.includes('$500.000'));
    assert.ok(extracted.includes('café'));
    assert.ok(extracted.includes('ñandú'));
    assert.ok(extracted.includes('CODE_SOURCE_VISIBLE'));
    assert.ok(extracted.includes('LINKED_FULLFILE_BODY_TOKEN'));
    assert.ok(extracted.includes('CROSS_LAYER_FULLFILE_ZNOTE_VISIBLE'));
    assert.ok(extracted.includes('VISIBLE_ZNOTE_TOKEN'));
    assert.ok(extracted.includes('NESTED_SELECTION_ZNOTE_TOKEN'));
    assert.equal(extracted.includes('HIDDEN_ZNOTE_TOKEN'), false);
    assert.equal(extracted.includes('UNSELECTED_NODE_TOKEN'), false);

    // Persisted layer.globalNotesVisible = false fallback when export omits visibility flags
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/layers/${l0.id}`,
      headers: authHeader,
      payload: { globalNotesVisible: false },
    });
    const fallbackOffRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: {
        mode: 'layer',
        layerId: l0.id,
      },
    });
    assert.equal(fallbackOffRes.statusCode, 200);
    const pdfFallbackPath = path.join(tmp.base, 'layer_fallback_off.pdf');
    fs.writeFileSync(pdfFallbackPath, fallbackOffRes.rawPayload);
    const extractedFallback = execFileSync('pdftotext', [pdfFallbackPath, '-'], { encoding: 'utf8' });
    assert.equal(extractedFallback.includes('VISIBLE_ZNOTE_TOKEN'), false);
    assert.equal(extractedFallback.includes('NESTED_SELECTION_ZNOTE_TOKEN'), false);
    await ctx.app.inject({
      method: 'PATCH',
      url: `/api/v1/mindspace/layers/${l0.id}`,
      headers: authHeader,
      payload: { globalNotesVisible: true },
    });

    // Multi-layer export with global showNotes: false hides ALL z-notes
    const globalOffRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: {
        mode: 'multi-layer',
        layerIds: [l0.id, l1.id],
        showNotes: false,
      },
    });
    assert.equal(globalOffRes.statusCode, 200);
    const pdf2Path = path.join(tmp.base, 'multi_off.pdf');
    fs.writeFileSync(pdf2Path, globalOffRes.rawPayload);
    const extracted2 = execFileSync('pdftotext', [pdf2Path, '-'], { encoding: 'utf8' });
    assert.ok(extracted2.includes('UNSELECTED_NODE_TOKEN'));
    assert.equal(extracted2.includes('VISIBLE_ZNOTE_TOKEN'), false);
    assert.equal(extracted2.includes('HIDDEN_ZNOTE_TOKEN'), false);
  } finally {
    await ctx.app.close();
    tmp.cleanup();
  }
});

test('Mind Space F12 PDF Security: blocks XSS, SSRF, file:// leaks & CSS/SVG injections while rendering KaTeX/TeX Live/UTF-8', async () => {
  const { tmp, ctx, token } = await setupAuthedServer();
  const authHeader = { authorization: `Bearer ${token}` };

  const canaryHits: string[] = [];
  const canaryServer = http.createServer((req, res) => {
    canaryHits.push(req.url ?? '/');
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    res.end('SSRF_CANARY');
  });
  await new Promise<void>((resolve) => canaryServer.listen(0, '127.0.0.1', resolve));
  const addr = canaryServer.address();
  assert.ok(addr && typeof addr === 'object');
  const canaryBase = `http://127.0.0.1:${addr.port}`;
  const hostnameText = fs.existsSync('/etc/hostname')
    ? fs.readFileSync('/etc/hostname', 'utf8').trim()
    : '';

  try {
    const l0 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/layers',
        headers: authHeader,
        payload: { name: 'Security Hardening Layer' },
      })
    ).json().layer;

    const maliciousMarkdown = [
      '# Valid Español $450.000 CLP',
      '',
      'Math inline $\\frac{a}{b}$ and display:',
      '',
      '$$\\int_0^1 x^2\\,dx = \\frac{1}{3}$$',
      '',
      '```latex-live',
      '\\documentclass[preview,border=4pt]{standalone}',
      '\\usepackage{amsmath}',
      '\\begin{document}',
      'TEXLIVE_OK_TOKEN: $\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}$',
      '\\end{document}',
      '```',
      '',
      '<div><img/src="x"/onerror="document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_SLASH_EXEC\'+\'</p>\')"></div>',
      '<div><img/onerror="document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_SLASH_LEADING_EXEC\'+\'</p>\')" src="x"></div>',
      '<div><img src="x"onerror="document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_ADJACENT_EXEC\'+\'</p>\')"></div>',
      '<svg/onload="document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_SVG_EXEC\'+\'</p>\')"></svg>',
      '<details open ontoggle="document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_DETAILS_EXEC\'+\'</p>\')">DetailsText</details>',
      '<script>document.body.insertAdjacentHTML("beforeend","<p>"+"XSS_SCRIPT_EXEC"+"</p>")</script>',
      '<a href="&#106;avascript:document.body.insertAdjacentHTML(\'beforeend\',\'<p>\'+\'XSS_ENTITY_EXEC\'+\'</p>\')">EntityLink</a>',
      `<img src="${canaryBase}/html_img.png" />`,
      `![md-img](${canaryBase}/md_img.png)`,
      '<img src=file:///etc/hostname />',
      '<iframe src="file:///etc/hostname"></iframe>',
      `<style>@import url("${canaryBase}/style_import.css");</style>`,
      'SAFE_AFTER_PAYLOADS_TOKEN',
    ].join('\n');

    const n1 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: {
          layerId: l0.id,
          text: maliciousMarkdown,
          displayMode: 'inline',
        },
      })
    ).json().node;

    const n2 = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/mindspace/nodes',
        headers: authHeader,
        payload: {
          layerId: l0.id,
          text: 'Target node',
          x: 450,
          y: 200,
        },
      })
    ).json().node;

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/edges',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        fromNode: n1.id,
        toNode: n2.id,
        color: `url(${canaryBase}/edge_svg)`,
      },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/drawings',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        color: `url(${canaryBase}/drawing_svg)`,
        width: 3,
        points: [[10, 10], [100, 100]],
      },
    });

    await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/znotes',
      headers: authHeader,
      payload: {
        layerId: l0.id,
        targetId: n1.id,
        text: 'ZNote safe text',
        color: `red; background-image: url(${canaryBase}/znote_css)`,
        visible: true,
      },
    });

    const pdfRes = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/mindspace/export/pdf',
      headers: authHeader,
      payload: { mode: 'layer', layerId: l0.id, showNotes: true },
    });
    assert.equal(pdfRes.statusCode, 200);
    assert.equal(pdfRes.rawPayload.subarray(0, 5).toString('utf8'), '%PDF-');

    const pdfPath = path.join(tmp.base, 'security.pdf');
    fs.writeFileSync(pdfPath, pdfRes.rawPayload);

    const extracted = execFileSync('pdftotext', [pdfPath, '-'], { encoding: 'utf8' });
    assert.equal(canaryHits.length, 0, `Expected 0 SSRF canary hits, got: ${canaryHits.join(', ')}`);
    for (const marker of [
      'XSS_SLASH_EXEC',
      'XSS_SLASH_LEADING_EXEC',
      'XSS_ADJACENT_EXEC',
      'XSS_SVG_EXEC',
      'XSS_DETAILS_EXEC',
      'XSS_SCRIPT_EXEC',
      'XSS_ENTITY_EXEC',
    ]) {
      assert.equal(extracted.includes(marker), false, `Unexpected XSS marker in PDF: ${marker}`);
    }
    if (hostnameText) {
      assert.equal(extracted.includes(hostnameText), false, 'PDF leaked /etc/hostname');
    }

    assert.ok(extracted.includes('Español'));
    assert.ok(extracted.includes('$450.000 CLP'));
    assert.ok(extracted.includes('SAFE_AFTER_PAYLOADS_TOKEN'));
    assert.ok(extracted.includes('ZNote safe text'));

    const fontsOutput = execFileSync('pdffonts', [pdfPath], { encoding: 'utf8' });
    assert.ok(fontsOutput.includes('KaTeX_'), `Expected KaTeX embedded fonts in PDF, got:\n${fontsOutput}`);
  } finally {
    canaryServer.close();
    await ctx.app.close();
    tmp.cleanup();
  }
});
