// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 Quiet Robot LLC
import { test } from "node:test";
import assert from "node:assert/strict";
import { markdownToEmailHtml, markdownToText, renderMarkdown, safeUrl } from "../src/markdown.ts";

test("markdown: formats what Kip writes", () => {
  const out = renderMarkdown("I've drafted it.\n\n- **50-gallon:** $1,850 plus $75, so **$1,925**.\n- *Tankless:* $3,900\n\n1. one\n2. two");
  assert.match(out, /<p>I&#39;ve drafted it\.<\/p>/);
  assert.match(out, /<ul><li><strong>50-gallon:<\/strong> \$1,850 plus \$75, so <strong>\$1,925<\/strong>\.<\/li><li><em>Tankless:<\/em> \$3,900<\/li><\/ul>/);
  assert.match(out, /<ol><li>one<\/li><li>two<\/li><\/ol>/);
  assert.match(renderMarkdown("| Item | Price |\n|---|--:|\n| Tank | $1,850 |"), /<table><thead><tr><th>Item<\/th><th align="right">Price<\/th><\/tr><\/thead><tbody><tr><td>Tank<\/td><td align="right">\$1,850<\/td><\/tr><\/tbody><\/table>/);
  assert.equal(renderMarkdown("snake_case_name and 2*3*4"), "<p>snake_case_name and 2*3*4</p>");
});

test("markdown: never passes HTML or scripts through", () => {
  const evil = [
    `<script>alert(1)</script>`,
    `<img src=x onerror=alert(1)>`,
    `[click](javascript:alert(1))`,
    `[click](JaVaScRiPt:alert(1))`,
    `[x](data:text/html;base64,PHNjcmlwdD4=)`,
    `**<b onmouseover=alert(1)>hi</b>**`,
    "`<script>`",
    `[a](https://example.com/" onmouseover="alert(1))`,
    `<a href="https://evil.example">x</a>`,
    `> <iframe src="https://evil.example"></iframe>`,
    `| <svg onload=alert(1)> | b |\n|---|---|\n| c | d |`,
    `![x](https://e.example/a.png" onerror="alert(1))`,
    `[**x**](https://e.example/\`"onclick="y)`,
  ];
  for (const e of evil) {
    const out = renderMarkdown(e);
    assert.doesNotMatch(out, /<(script|img|iframe|svg|b )/i, e);
    assert.doesNotMatch(out, /href="(?!https?:|mailto:)/i, e);
    assert.doesNotMatch(out, /<[^>]*\son\w+=/i, e); // only inside a real tag would it run
  }
  assert.equal(safeUrl("https://bank.example@evil.example/"), null);
  assert.equal(safeUrl("file:///etc/passwd"), null);
});

test("markdown: remote images are never loaded", () => {
  const out = renderMarkdown("Hi ![logo](https://tracker.example/open.gif?id=42) there");
  assert.doesNotMatch(out, /<img/i);
  assert.doesNotMatch(out, /tracker\.example\/open/);
  assert.match(out, /Image not shown: logo \(from tracker\.example\)/);
  assert.doesNotMatch(markdownToEmailHtml("![x](https://t.example/p.gif)"), /<img|t\.example\/p/);
});

test("markdown: links are safe and show where they go", () => {
  const out = renderMarkdown("Pay at [our site](https://pay.example/inv/1) or https://maple.example.");
  assert.match(out, /<a href="https:\/\/pay\.example\/inv\/1" rel="noopener noreferrer nofollow" target="_blank">our site<\/a> <span class="link-host">\(pay\.example\)<\/span>/);
  assert.match(out, /<a href="https:\/\/maple\.example\/"[^>]*>https:\/\/maple\.example<\/a>\./);
});

test("markdown: the email's plain part matches the formatted one", () => {
  const md = "Hi Paula,\n\n- **50-gallon:** $1,925\n- Tankless: [details](https://maple.example/t)\n\nThanks,\nMaple Street";
  assert.equal(markdownToText(md), "Hi Paula,\n\n- 50-gallon: $1,925\n- Tankless: details (https://maple.example/t)\n\nThanks,\nMaple Street");
  const html = markdownToEmailHtml(md, { intro: "On Monday, Paula wrote:", text: "<b>Can you</b> **quote**?" });
  assert.match(html, /<strong>50-gallon:<\/strong>/);
  assert.match(html, /&lt;b&gt;Can you&lt;\/b&gt; \*\*quote\*\*\?/); // their words stay as written
  assert.doesNotMatch(html, /class=/);
});
