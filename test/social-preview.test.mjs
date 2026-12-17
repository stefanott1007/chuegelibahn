import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";

const previewImage = "https://waldspielwinti.ch/bilder/kinder-spielen.jpg";

for (const [path, canonical] of [
  ["index.html", "https://waldspielwinti.ch/"],
  ["spenden.html", "https://waldspielwinti.ch/spenden.html"],
]) {
  test(`Social share preview for ${path}`, async () => {
    const html = await readFile(new URL("../" + path, import.meta.url), "utf8");
    assert.match(html, /property="og:title" content="[^"]+"/);
    assert.match(html, /property="og:description" content="[^"]+"/);
    assert.ok(html.includes(`property="og:url" content="${canonical}"`));
    assert.ok(html.includes(`rel="canonical" href="${canonical}"`));
    assert.ok(html.includes(`property="og:image" content="${previewImage}"`));
    assert.match(html, /name="twitter:card" content="summary_large_image"/);
  });
}

test("Share preview uses the existing local project image", async () => {
  const image = await readFile(new URL("../bilder/kinder-spielen.jpg", import.meta.url));
  assert.ok(image.length > 20000, "image is unexpectedly small");
  assert.equal(image[0], 0xff);
  assert.equal(image[1], 0xd8);
});
