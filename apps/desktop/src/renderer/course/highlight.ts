import { createHighlighterCoreSync } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';
import githubLight from 'shiki/themes/github-light.mjs';
import githubDark from 'shiki/themes/github-dark.mjs';
import python from 'shiki/langs/python.mjs';
import shell from 'shiki/langs/shellscript.mjs';
import javascript from 'shiki/langs/javascript.mjs';
import typescript from 'shiki/langs/typescript.mjs';
import json from 'shiki/langs/json.mjs';
import sql from 'shiki/langs/sql.mjs';
import r from 'shiki/langs/r.mjs';
import yaml from 'shiki/langs/yaml.mjs';

const highlighter = createHighlighterCoreSync({
  engine: createJavaScriptRegexEngine(),
  langs: [python, shell, javascript, typescript, json, sql, r, yaml],
  themes: [githubLight, githubDark],
});

const aliases: Record<string, string> = {
  py: 'python',
  sh: 'shellscript',
  bash: 'shellscript',
  zsh: 'shellscript',
  shell: 'shellscript',
  js: 'javascript',
  ts: 'typescript',
  yml: 'yaml',
};

export function highlight(code: string, lang: string, dark = false) {
  const resolved = aliases[lang] ?? lang;
  if (!highlighter.getLoadedLanguages().includes(resolved)) return;
  return highlighter.codeToTokens(code, {
    lang: resolved,
    theme: dark ? 'github-dark' : 'github-light',
  }).tokens;
}
