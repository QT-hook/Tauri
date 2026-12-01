import { readFile, writeFile } from "node:fs/promises";

const [version, output, ...entries] = process.argv.slice(2);
if (!version || !output || !entries.length || entries.length % 3 !== 0) {
  throw new Error("Usage: bun scripts/update-manifest.ts VERSION OUTPUT PLATFORM HTTPS_URL SIGNATURE_FILE [PLATFORM HTTPS_URL SIGNATURE_FILE ...]");
}

const platforms: Record<string, { url: string; signature: string }> = Object.create(null);
for (let index = 0; index < entries.length; index += 3) {
  const [platform, url, signatureFile] = entries.slice(index, index + 3);
  if (Object.hasOwn(platforms, platform)) throw new Error(`Duplicate platform ${platform}`);
  if (new URL(url).protocol !== "https:") throw new Error(`HTTPS is required for ${platform}`);
  const signature = (await readFile(signatureFile, "utf8")).trim();
  if (!signature) throw new Error(`Empty signature for ${platform}`);
  platforms[platform] = { url, signature };
}

await writeFile(output, `${JSON.stringify({ version, pub_date: new Date().toISOString(), platforms }, null, 2)}\n`);
